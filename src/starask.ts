// "Enjoying this app? Please give us a star on GitHub": asked on Manage updates only, and only of someone who uses
// TOMLIN: this install has been updated at least once (someone who updates is an active user, not one who has just
// installed it), and it has staff, models and chats of its own. The page itself lets it be put away for good.
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** Kept in the data folder once an update is seen, so it is still known after the older copies are cleared away. */
export const UPDATED_MARK = 'updated-once.txt';

/** How many of each it takes: a hire, a chat model, and a few chats. */
export const STAR_NEEDS = { staff: 1, models: 1, chats: 3 } as const;

/**
 * Whether this install has been updated at least once: the mark in the data folder, or another copy of TOMLIN
 * (tomlin-<version>) beside this one, which only an update leaves (the mark is then written). A copy run from its source
 * folder has none beside it, and says no.
 */
export function updatedBefore(o: { root: string; dataDir: string; list?: (dir: string) => string[]; has?: (file: string) => boolean; mark?: (file: string) => void }): boolean {
  const mark = join(o.dataDir, UPDATED_MARK);
  const has = o.has ?? existsSync;
  if (has(mark)) return true;
  const me = basename(o.root).toLowerCase();
  if (!/^tomlin-\d/.test(me)) return false;
  let names: string[];
  try {
    names = (o.list ?? (dir => readdirSync(dir)))(dirname(o.root));
  } catch {
    return false;
  }
  if (!names.some(n => /^tomlin-\d/i.test(n) && n.toLowerCase() !== me)) return false;
  try {
    (o.mark ?? (file => writeFileSync(file, `${new Date().toISOString()}\r\n`)))(mark);
  } catch {
    // Not written (a full disk): asked again next time, from the copies beside it.
  }
  return true;
}

/** Whether to ask for a star: updated before, with staff, models and chats of its own. */
export function starAsk(f: { updated: boolean; staff: number; models: number; chats: number }): boolean {
  return f.updated && f.staff >= STAR_NEEDS.staff && f.models >= STAR_NEEDS.models && f.chats >= STAR_NEEDS.chats;
}
