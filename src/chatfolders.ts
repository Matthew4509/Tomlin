// A chat's own folder outside the workspace (I5, folder permissions from a chat): Folder in the chat box gives one
// chat a folder of the person's (the picker or a typed path), or a whole drive (offered, marked not recommended). Its
// file tools then work there in place of the chat's usual folder. Kept in TOMLIN's own data folder as
// { "<chat id>": "C:\full\path" }, never in the chat or the workspace, which a model's file tools could change: only
// this PC's owner sets it (src/server/chat.ts /api/chat/folder). Checked when set and again every time it is used
// (src/externalfolder.ts externalWhy: a link could be swapped meanwhile). Read at start; a change is written at once.
import { existsSync, renameSync } from 'node:fs';
import { basename } from 'node:path';
import { inFileTurn, writeAtomic } from './atomic.ts';
import { externalWhy, isDriveRoot } from './externalfolder.ts';
import { readForChangeSync } from './readforchange.ts';
import { plainFault } from './plainfault.ts';

let file: string | null = null;
let held = new Map<string, string>();
// Why the file could not be read ('' when it was, or was not there): no change is written over it until it reads.
let unread = '';

/** Reads the file (none yet is fine); called once at start with the data folder's file, and by tests with their own. */
export function initChatFolders(path: string | null): void {
  file = path;
  held = new Map();
  unread = '';
  if (!path) return;
  let text: string | null;
  try {
    text = readForChangeSync(path);
  } catch (e) {
    // There but not readable now (held, no access): not "no folders", so nothing is written over it until it reads.
    unread = plainFault(e);
    console.error(`${path} could not be read (${unread}); it is left as it is, and no chat's folder is changed until it reads.`);
    return;
  }
  // no file yet: no chat has a folder of its own
  if (text === null) return;
  let raw: unknown;
  try {
    raw = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    raw = undefined;
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw)) if (/^[\w-]{1,80}$/.test(k) && typeof v === 'string' && v) held.set(k, v);
    return;
  }
  // Damaged, or not ours: set aside under a new name before the next change writes a file over it.
  setAsideNow(path);
}

/** Renames a damaged file beside itself ("<file>.damaged-<time>"), as src/atomic.ts setAside does; never throws. */
function setAsideNow(path: string): void {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let keptAs = `${path}.damaged-${stamp}`;
  for (let n = 2; existsSync(keptAs); n++) keptAs = `${path}.damaged-${stamp}-${n}`;
  try {
    renameSync(path, keptAs);
    console.error(`${path} could not be read and was set aside as ${basename(keptAs)}.`);
  } catch (e) {
    // Not renamed (held by another program): no change is written over it this run.
    file = null;
    console.error(`${path} could not be read or set aside (${(e as Error).message}); chat folders set now are not kept.`);
  }
}

/** The folder as it was set for this chat, or null. Not checked: use() checks it. */
export const get = (chat: string): string | null => held.get(chat) ?? null;

/** Whether a folder may be given to a chat (`drive`: the person chose a whole drive), in words when not. */
export const check = (input: unknown, drive: boolean): { folder: string } | { error: string } => externalWhy(input, { drive, what: 'a chat' });

/**
 * A folder typed or picked for a chat, as the page sends it (Folder in the chat box, or with a new chat's first message):
 * null when none was given, else the checked folder or, in words, why not. The same checks and words either way.
 */
export function given(typed: unknown, drive: unknown): { folder: string } | { error: string } | null {
  const t = String(typed ?? '').trim();
  if (!t) return null;
  const whole = drive === true;
  if (!whole && isDriveRoot(t)) return { error: 'That is the top of a drive. To give this chat a whole drive, use "Give it a whole drive" (not recommended). Nothing was changed.' };
  const e = check(t, whole);
  return 'error' in e ? { error: `${e.error} Nothing was changed.` } : e;
}

/**
 * Sets (path, checked with check()) or clears ('') a chat's folder. On the disk first, then in force: a save that fails
 * (a full disk, the file held) changes nothing, now or after a restart (outside audit W-F05). One change at a time, each
 * made from the one before it, so two at once (a chat deleted while another is given a folder) both stay.
 */
export function set(chat: string, path: string): Promise<void> {
  return inFileTurn('chat-folders', async () => {
    // Read again first: once it reads, the folders it holds are kept and this change is made from them.
    if (unread && file) initChatFolders(file);
    if (unread) throw new Error(`The chat folders file in TOMLIN's data folder is there but could not be read (${unread}), so it was left as it is. Nothing was changed: try again in a moment.`);
    const next = new Map(held);
    if (path) {
      if (next.get(chat) === path) return;
      next.set(chat, path);
    } else if (!next.delete(chat)) return;
    if (file) await writeAtomic(file, JSON.stringify(Object.fromEntries(next), null, 2));
    held = next;
  });
}

/** The real folder to work in, checked again now; says in words why not when it cannot be used any more. */
export function use(path: string): string {
  const e = externalWhy(path, { drive: isDriveRoot(path), what: 'a chat' });
  if ('error' in e) throw new Error(`This chat's folder (${path}) cannot be used now: ${e.error} Pick another with Folder in the chat box, or go back to its own folder.`);
  return e.folder;
}

export { isDriveRoot };
