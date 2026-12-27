// A model file a linked PC sent here that failed the sender's check is set aside in this PC's models folder as
// <name>.failed (src/carry.ts carry-aside), so it is never listed or counted as a copy. Those files are told in the
// hello, so the host's Model storage shows them, and the host may delete one by its name (the door /worker/failed-remove),
// with the same tick and PIN as deleting a model there. Nothing but a file name crosses; only a .failed file found
// directly in the models folder can go.
import { readdir, rm, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';

export interface FailedFile { name: string; bytes: number }

/** At most this many are told: a folder never holds more unless something is wrong, and the hello stays small. */
const MAX_TOLD = 50;

/** A name that can be such a file: a plain file name (no folder), ending in .failed. Pure. */
export function failedName(x: unknown): string {
  if (typeof x !== 'string') return '';
  const name = x.trim().slice(0, 300);
  if (!name || name !== basename(name) || /[\\/:]/.test(name) || name.startsWith('.') || !/\.failed$/i.test(name)) return '';
  return name;
}

/** The <name>.failed files directly in `dir`, each with its size; none when the folder cannot be read. */
export async function failedIn(dir: string): Promise<FailedFile[]> {
  const out: FailedFile[] = [];
  for (const n of await readdir(dir).catch(() => [] as string[])) {
    if (!failedName(n)) continue;
    const s = await stat(join(dir, n)).catch(() => null);
    if (s?.isFile()) out.push({ name: n, bytes: s.size });
    if (out.length >= MAX_TOLD) break;
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

const seen = new Map<string, { at: number; files: FailedFile[]; reading: boolean }>();

/**
 * The list for a hello, as last read (a hello has 3 s and never waits for a disk): read again behind at most every 15 s,
 * and at once after a delete or a set-aside here (`fresh`).
 */
export function failedNow(dir: string, fresh = false): FailedFile[] {
  const s = seen.get(dir) ?? { at: 0, files: [], reading: false };
  seen.set(dir, s);
  if (!s.reading && (fresh || Date.now() - s.at > 15_000)) {
    s.reading = true;
    void failedIn(dir).then(files => {
      s.files = files;
      s.at = Date.now();
    }).finally(() => {
      s.reading = false;
    });
  }
  return s.files;
}

/** A hello's list as the host reads it: names checked, sizes whole numbers. Pure. */
export function cleanFailed(x: unknown): FailedFile[] {
  if (!Array.isArray(x)) return [];
  const out: FailedFile[] = [];
  for (const f of x.slice(0, MAX_TOLD)) {
    const o = (f && typeof f === 'object' ? f : {}) as Record<string, unknown>;
    const name = failedName(o.name);
    const bytes = Number.isSafeInteger(o.bytes) && (o.bytes as number) >= 0 ? (o.bytes as number) : 0;
    if (name) out.push({ name, bytes });
  }
  return out;
}

/** Deletes the set-aside file `name` from `dir` (only one listed there now). Its words are this PC's, "this PC" of itself. */
export async function deleteFailedIn(dir: string, name: unknown): Promise<{ status: number; body: Record<string, unknown> }> {
  const n = failedName(name);
  if (!n) return { status: 400, body: { error: 'Only a file set aside after a failed check (its name ends in .failed) can be deleted this way.' } };
  const f = (await failedIn(dir)).find(x => x.name === n);
  if (!f) return { status: 404, body: { error: `${n} is not in this PC's models folder any more.` } };
  try {
    await rm(join(dir, n), { force: true });
  } catch (e) {
    return { status: 409, body: { error: `${n} could not be deleted: ${(e as Error).message.split('\n')[0].slice(0, 160)}. Nothing was deleted.` } };
  }
  failedNow(dir, true);
  return { status: 200, body: { ok: true, said: `${n} was deleted from this PC.`, bytes: f.bytes } };
}
