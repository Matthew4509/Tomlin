// Looking at the disk without holding up the app: everything runs on one thread, so a check that waits on a disk another
// program holds (a virus scanner, a backup, the Windows indexer) would hold every page and link door with it.
import { access } from 'node:fs/promises';

/** Whether a file or folder is there, as existsSync says it (false for any error), without waiting on the thread. */
export const exists = (path: string): Promise<boolean> => access(path).then(() => true, () => false);

/**
 * Runs `check`, a plain (not async) check from elsewhere that asks `ask(key)` about the disk, with every answer found
 * first by `find` off the thread. A run that asks a key not found yet is given `guess` for it, the keys it asked are
 * found, and it runs again, until a run asks nothing new: its answer is the one returned. `check` changes nothing, so
 * the runs before the last are thrown away. A `find` that throws throws again where that key is asked.
 */
export async function foundFirst<T, R>(check: (ask: (key: string) => R) => T, find: (key: string) => Promise<R>, guess: R): Promise<T> {
  const found = new Map<string, { value: R } | { error: unknown }>();
  for (;;) {
    const unknown = new Set<string>();
    let out: T | undefined;
    try {
      out = check(key => {
        const f = found.get(key);
        if (!f) {
          unknown.add(key);
          return guess;
        }
        if ('error' in f) throw f.error;
        return f.value;
      });
    } catch (e) {
      // A run on a guess may go wrong where the real answer would not: only a run on real answers throws.
      if (!unknown.size) throw e;
    }
    if (!unknown.size) return out as T;
    await Promise.all([...unknown].map(async key => {
      try {
        found.set(key, { value: await find(key) });
      } catch (error) {
        found.set(key, { error });
      }
    }));
  }
}
