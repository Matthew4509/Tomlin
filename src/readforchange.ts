// The read a change is made from. Only "the file is not there" (ENOENT) reads as no file. Any other fault (a virus
// scanner or a sync app holding it past a short wait, no access, a folder where the file should be, a file too big to
// read here) is not "no file": the change is refused and the file is left as it is, never written over with a fresh one.
// The same rule as src/drivejobs.ts readForChange and src/atomic.ts readHeld (which async JSON and text readers use);
// this file is for the sync readers and for files in a workspace or chat folder (src/workspace.ts read).
import { readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import * as ws from './workspace.ts';
import { plainFault } from './plainfault.ts';

const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES']);

/**
 * The text of `file`, or null when it is not there. A file another program holds is tried again for about a second;
 * still held, or any other fault, and it throws (so nothing is saved over it).
 */
export function readForChangeSync(file: string): string | null {
  for (let i = 1; ; i++) {
    try {
      return readFileSync(file, 'utf8');
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? '';
      if (code === 'ENOENT') return null;
      if (!BUSY.has(code) || i >= 8) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * i);
    }
  }
}

/**
 * A file in a workspace or chat folder, to add to: `text` null when it is not there (a new one is made), its text when
 * it reads. One that is there but cannot be read (over the workspace's 1 MB, a folder of that name, held or refused)
 * gives `error` in words: it was once taken as no file and written over with the new line alone.
 */
export async function wsReadForChange(root: string, rel: string): Promise<{ text: string | null } | { error: string }> {
  const full = await ws.inside(root, rel);
  // Not a place in the folder at all: the save that follows refuses it in its own words.
  if (!full) return { text: null };
  const there = await stat(full).then(() => true, (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? false : e));
  if (there === false) return { text: null };
  if (there !== true) return { error: plainFault(there) };
  try {
    const was = await ws.read(root, rel);
    return 'error' in was ? { error: was.error.replace(/\.$/, '') } : { text: was.text };
  } catch (e) {
    return { error: plainFault(e) };
  }
}
