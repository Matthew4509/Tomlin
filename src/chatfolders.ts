// A chat's own folder outside the workspace (I5, folder permissions from a chat): Folder in the chat box gives one
// chat a folder of the person's (the picker or a typed path), or a whole drive (offered, marked not recommended). Its
// file tools then work there in place of the chat's usual folder. Kept in TOMLIN's own data folder as
// { "<chat id>": "C:\full\path" }, never in the chat or the workspace, which a model's file tools could change: only
// this PC's owner sets it (src/server/chat.ts /api/chat/folder). Checked when set and again every time it is used
// (src/externalfolder.ts externalWhy: a link could be swapped meanwhile). Read at start; a change is written at once.
import { readFileSync } from 'node:fs';
import { writeAtomic } from './atomic.ts';
import { externalWhy, isDriveRoot } from './externalfolder.ts';

let file: string | null = null;
let held = new Map<string, string>();

/** Reads the file (none yet is fine); called once at start with the data folder's file, and by tests with their own. */
export function initChatFolders(path: string | null): void {
  file = path;
  held = new Map();
  if (!path) return;
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) for (const [k, v] of Object.entries(raw)) if (/^[\w-]{1,80}$/.test(k) && typeof v === 'string' && v) held.set(k, v);
  } catch {
    // no file yet, or one that is not ours: no chat has a folder of its own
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

/** Sets (path, checked with check()) or clears ('') a chat's folder. */
export async function set(chat: string, path: string): Promise<void> {
  if (path) held.set(chat, path);
  else if (!held.delete(chat)) return;
  if (file) await writeAtomic(file, JSON.stringify(Object.fromEntries(held), null, 2));
}

/** The real folder to work in, checked again now; says in words why not when it cannot be used any more. */
export function use(path: string): string {
  const e = externalWhy(path, { drive: isDriveRoot(path), what: 'a chat' });
  if ('error' in e) throw new Error(`This chat's folder (${path}) cannot be used now: ${e.error} Pick another with Folder in the chat box, or go back to its own folder.`);
  return e.folder;
}

export { isDriveRoot };
