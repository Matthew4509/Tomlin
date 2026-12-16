// A project that works in a folder that already exists on this PC, outside the workspace ("Use an existing folder"). It is
// kept on the project as `external`, an absolute path set only by this PC's owner (or by a guest the owner allowed,
// src/guestpass.ts folders): a plan.json's `folder` can never lead outside the workspace (src/jobs.ts cleanProjectFolder).
// externalWhy is asked when the folder is set and again every time it is used (a link could be swapped meanwhile).
import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, parse, resolve, sep } from 'node:path';
import { NETWORK_WHY, isNetworkPath, overlaps, systemFolderWhy } from './workspace.ts';

/** TOMLIN's own folders (the app and its home): set once at start (src/server/core.ts). */
let kept: string[] = [];
export const setKeptFolders = (folders: string[]) => { kept = folders.filter(Boolean); };

/** What a guest may do with existing folders, from the pass (src/guestpass.ts): off unless the owner turned it on. */
export interface GuestFolders { on: boolean; roots: string[] }

export interface ExternalOptions {
  /** The folders TOMLIN keeps (default: the ones set at start). */
  kept?: string[];
  env?: Record<string, string | undefined>;
  /** The user's profile folder (default: this user's). */
  profile?: string;
  /** Set for a guest: the folder must also be inside one of the owner's allowed folders. The owner passes none. */
  guest?: GuestFolders;
  /**
   * A whole drive may be given (a chat's folder, I5: offered, marked not recommended). The top of a drive is then let
   * through, unless one of TOMLIN's own folders is on it outside the places Windows keeps for programs (those, like
   * AppData and Program Files, stay closed to file tools file by file: src/workspace.ts inside).
   */
  drive?: boolean;
  /** What is given the folder, in the refusal words: 'a project' (default) or 'a chat'. */
  what?: string;
}

/** Whether a path is the top of a drive ("D:", "D:\"). */
export const isDriveRoot = (p: string): boolean => /^[a-z]:[\\/]?$/i.test(String(p).trim());

const norm = (p: string) => resolve(p).replace(/[\\/]+$/, '').toLowerCase();
const within = (child: string, parent: string) => child === parent || child.startsWith(parent + sep) || child.startsWith(`${parent}/`);
const realOf = (p: string): string | null => {
  try {
    return realpathSync.native(p);
  } catch {
    return null;
  }
};

/** Why a spelling of a folder may not be used (checked for the folder as typed and for where it really leads); null when fine. */
function placeWhy(p: string, o: ExternalOptions, led: boolean): string | null {
  const env = o.env ?? process.env;
  const where = led ? 'That folder is a link that leads to' : 'That folder is';
  const n = norm(p);
  if (parse(resolve(p)).root.replace(/[\\/]+$/, '').toLowerCase() === n || /^[a-z]:$/i.test(n)) {
    if (!o.drive) return `${where} the top of a drive, which is too much to give ${o.what ?? 'a project'}. Choose a folder inside it.`;
    // A whole drive: TOMLIN's own folders on it must be ones the file tools are kept out of anyway.
    const open = (o.kept ?? kept).filter(k => overlaps(p, [k]) && !systemFolderWhy(k, env));
    return open.length ? `${where} a drive that holds TOMLIN's own folders (where your chats and the program are kept), so the whole drive cannot be given. Choose a folder on it instead.` : null;
  }
  const windows = /^[a-z]:[\\/](windows|program files|program files \(x86\)|programdata)([\\/]|$)/i;
  const sys = systemFolderWhy(p, env);
  if (windows.test(p) || (sys && !isNetworkPath(p) && /Windows folder|Program Files|ProgramData/.test(sys))) return `${where} in Windows' own folders (Windows, Program Files or ProgramData), which ${o.what ?? 'a project'} must never work in. Choose a folder of your own.`;
  const profile = norm(o.profile ?? env.USERPROFILE ?? homedir());
  if (n === profile || profile.startsWith(n + sep)) return `${where} your user folder itself (or one above it), which holds everything of yours. Choose a folder inside it, such as one in Documents.`;
  const temp = [env.TEMP, env.TMP].filter((t): t is string => !!t && isAbsolute(t)).map(norm);
  if (sys || (!temp.some(t => within(n, t)) && within(n, `${profile}${sep}appdata`))) return `${where} in AppData, where programs keep their own files. Choose a folder of your own.`;
  if (overlaps(p, o.kept ?? kept)) return `${where} (or holds) one of TOMLIN's own folders, where your chats and the program are kept. Choose a folder of your own.`;
  return null;
}

/**
 * The folder a project may work in, or why not in plain words. `folder` is the real path (links followed), the one to
 * work in. Refused: a drive root, Windows, Program Files, ProgramData, the user folder itself and AppData, TOMLIN's own
 * folders, a network folder, a folder that does not exist or is a file, and a link that leads to any of those. A guest's
 * also has to be inside a folder the owner allowed (links followed on both sides).
 */
export function externalWhy(input: unknown, o: ExternalOptions = {}): { folder: string } | { error: string } {
  const raw = String(input ?? '').trim().replace(/^["“”'](.*)["“”']$/, '$1').trim();
  // "D:" alone is the drive's current folder to Windows: a whole drive is always its top, "D:\".
  const typed = o.drive && /^[a-z]:$/i.test(raw) ? `${raw}\\` : raw;
  if (!typed) return { error: 'Type the full path of the folder, such as C:\\Users\\you\\Documents\\Writing.' };
  if (isNetworkPath(typed)) return { error: `That is a network path: ${NETWORK_WHY}.` };
  if (/[\0<>"|?*]/.test(typed) || typed.replace(/\//g, '\\').split('\\').some(x => x === '..' || /[ .]$/.test(x) && x !== '.')) return { error: 'That is not a plain folder path (no < > " | ? *, no "..", no name ending in a dot or space).' };
  if (!isAbsolute(typed) || !/^[a-z]:[\\/]/i.test(typed)) return { error: 'Type the full path starting with a drive letter, such as C:\\Users\\you\\Documents\\Writing.' };
  const why = placeWhy(typed, o, false);
  if (why) return { error: why };
  let isDir = false;
  try {
    isDir = statSync(typed).isDirectory();
  } catch {
    return { error: 'That folder does not exist. Make it first, or check the spelling and the drive letter.' };
  }
  if (!isDir) return { error: 'That is a file, not a folder.' };
  const real = realOf(typed);
  if (!real) return { error: 'That folder could not be opened. Check it in Explorer.' };
  if (isNetworkPath(real)) return { error: `That folder is a link that leads to a network path: ${NETWORK_WHY}.` };
  const there = placeWhy(real, o, norm(real) !== norm(typed));
  if (there) return { error: there };
  if (o.guest) {
    if (!o.guest.on || !o.guest.roots.length) return { error: 'The owner of this PC has not allowed guests to use existing folders.' };
    const r = norm(real);
    const ok = o.guest.roots.some(root => {
      const rr = realOf(root);
      return !!rr && !isNetworkPath(rr) && within(r, norm(rr));
    });
    if (!ok) return { error: 'That folder is not inside one of the folders the owner of this PC allows guests to use.' };
  }
  return { folder: real };
}
