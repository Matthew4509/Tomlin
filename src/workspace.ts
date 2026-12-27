// Files: open, edit and save plain text files in one workspace folder the person chooses. Nothing outside the folder is
// touched, nothing is run, nothing is deleted. The plain functions are tested in test/workspace.test.ts.
import { createHash } from 'node:crypto';
import { constants as fsConstants, realpathSync } from 'node:fs';
import { copyFile, lstat, mkdir, open, readdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { writeAtomic } from './atomic.ts';
import { trimBaks } from './bakcopies.ts';
import { isInside } from './isinside.ts';

/** Text files only. */
// Code in more languages (an answer's code block saved from the chat): source files only, nothing Windows runs on a
// double-click (.bat and .cmd are left out; a .ps1 opens in Notepad).
export const TEXT_EXT = new Set(['.md', '.txt', '.html', '.htm', '.css', '.js', '.json', '.csv', '.xml', '.yml', '.yaml', '.ts', '.tsx', '.jsx', '.mjs', '.py', '.php', '.sql', '.toml',
  '.java', '.c', '.h', '.cpp', '.cs', '.go', '.rs', '.rb', '.kt', '.swift', '.vue', '.scss', '.ini', '.sh', '.ps1']);
export const MAX_BYTES = 1 << 20;
const MAX_LISTED = 500;
/** How many files list_files looks at to pick the newest MAX_LISTED: past it the walk stops and says there are more (FILES-S13). */
const MAX_SEEN = 25_000;
/** How many names (files and folders of any kind) list_files reads before it stops and says there are more: a drive of photos holds no text files to count (files audit F14). */
const MAX_VISITED = 200_000;
/** Windows' own folders at the top of a drive: deleted files and restore points, never a chat's to list or read (files audit F14). */
const SYSTEM_DIRS = /^(\$recycle\.bin|system volume information|\$windows\.~bt|\$windows\.~ws)$/i;
// A project three folders deep keeps its specialists' work two deeper (src/folders.ts): clients/acme/site/specialists/writer,
// and a character's pictures three deeper: clients/acme/site/specialists/characters/Ember/card.json (seven parts).
const MAX_DEPTH = 6;
/**
 * The longest path inside the workspace: three folders of a project, its characters folder, a 40-letter card name and
 * a picture's file name fit. Node reads and writes past Windows' old 260-character limit itself.
 */
const MAX_PATH_CHARS = 280;

export interface Entry {
  /** Relative to the workspace, with forward slashes. */
  path: string;
  bytes: number;
  at: string;
  /** Set when it is not a text file (listAll with anyKind): a picture, a .blend file and the like, listed but not read as text. */
  other?: true;
}

/** A relative path inside the workspace, or null when it is not one (absolute, "..", hidden, odd characters, not a text file). */
// Spaces before the dot count too: Windows 10 takes "con .txt" for the console itself (files audit F18).
const RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(\..*)?$/i;
/** Whether this is one of Windows' device names (CON, NUL, COM1 ...), which can never be a file or a folder. */
export const isDeviceName = (name: string): boolean => RESERVED.test(name.trim());

export function cleanPath(input: unknown, mustBeText = true): string | null {
  const raw = String(input ?? '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  // Control characters are refused here too, as is one name over 255 characters (below): Windows refused them with a raw fault (FILES-S7).
  // eslint-disable-next-line no-control-regex
  if (!raw || raw.length > MAX_PATH_CHARS || /[\0-\x1f\x7f<>:"|?*]/.test(raw)) return null;
  const parts = raw.split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || p.startsWith('.') || /[ .]$/.test(p))) return null;
  if (parts.length > MAX_DEPTH + 1 || parts.some(p => p.length > 255)) return null;
  // Windows' device names (CON, AUX, NUL, COM1, LPT1 ...), with or without an extension, are not files: a save made a file
  // that Explorer could not open or delete (found by the flows soak, aux.md and CON.txt).
  if (parts.some(p => RESERVED.test(p) || SYSTEM_DIRS.test(p))) return null;
  if (mustBeText && !TEXT_EXT.has(extname(raw).toLowerCase())) return null;
  return parts.join('/');
}

/**
 * The folder a path really is: a link or junction followed, and a short or device spelling (\\.\C:\..., PROGRA~1) made
 * plain. The part that is not there yet is kept as typed. A network path is left as it is (asking could hold the
 * whole server up while a PC that is off does not answer).
 */
function realFolder(path: string): string {
  const full = resolve(path.replace(/^[\\/]{2}[.?][\\/]/, ''));
  if (full.startsWith('\\\\')) return full;
  for (let probe = full; ; probe = dirname(probe)) {
    try {
      return join(realpathSync.native(probe), relative(probe, full));
    } catch {
      if (dirname(probe) === probe) return full;
    }
  }
}

/** A network folder (\\server\share) or a device's spelling of one (\\?\, \\.\): never a workspace or a models folder. */
export const isNetworkPath = (path: string) => /^[\\/]{2}/.test(path.trim());
export const NETWORK_WHY = 'a network folder (\\\\server\\share) cannot be used: another PC could put files there for this one to run. Choose a folder on a drive of this PC';

/**
 * Why `path` may not be the workspace (null when it may): a network folder, or a folder Windows runs files from or keeps
 * programs in: anything under AppData (Roaming and Local, which hold the Startup folder Windows runs at sign-in),
 * ProgramData (the Startup folder for every user), the Windows folder, or Program Files. The folder as typed and the one
 * it really leads to (through links) are both looked at, by their whole paths, whatever the case of their letters.
 */
export function systemFolderWhy(path: string, env: Record<string, string | undefined> = process.env): string | null {
  if (isNetworkPath(path)) return NETWORK_WHY;
  const real = realFolder(path);
  if (isNetworkPath(real)) return NETWORK_WHY;
  const norm = (p: string) => resolve(p).replace(/[\\/]+$/, '').toLowerCase();
  const typed = [norm(path), norm(real)];
  // The Temp folder (inside Local AppData) is the one place there that Windows runs nothing from by itself.
  const temp = [env.TEMP, env.TMP].filter((t): t is string => !!t && isAbsolute(t)).map(norm);
  const inTemp = (t: string) => temp.some(x => t === x || t.startsWith(`${x}\\`) || t.startsWith(`${x}/`));
  if (typed.every(inTemp)) return null;
  const places: [string | undefined, string][] = [
    [env.APPDATA, 'AppData, where programs keep their own files (Windows runs what is in its Startup folder there at sign-in)'],
    [env.LOCALAPPDATA, 'AppData, where programs keep their own files'],
    [env.ProgramData ?? env.PROGRAMDATA, 'ProgramData, where programs keep their own files (Windows runs what is in its Startup folder there at sign-in)'],
    [env.SystemRoot ?? env.windir ?? env.WINDIR, 'the Windows folder'],
    [env.ProgramFiles ?? env.PROGRAMFILES, 'Program Files'],
    [env['ProgramFiles(x86)'] ?? env['PROGRAMFILES(X86)'], 'Program Files'],
    [env.ProgramW6432 ?? env.PROGRAMW6432, 'Program Files'],
  ];
  for (const [base, name] of places) {
    if (!base || !isAbsolute(base)) continue;
    const b = norm(base);
    if (typed.some(t => t === b || t.startsWith(`${b}\\`) || t.startsWith(`${b}/`))) return `that folder is in ${name}. Choose a folder of your own, such as one in Documents`;
  }
  return null;
}

/**
 * A workspace folder the person typed: '' for the default one, the path when it may be used (absolute, not a drive root,
 * not Windows' own folders, not a network folder, not a folder Windows runs files from: systemFolderWhy), null when not.
 * The quotes Windows' "Copy as path" puts round a path are taken off.
 */
export function cleanFolder(input: unknown): string | null {
  const path = String(input ?? '').trim().replace(/^["“”'](.*)["“”']$/, '$1').trim();
  if (!path) return '';
  const p = path.replace(/\//g, '\\');
  const parts = p.split('\\').filter(Boolean);
  // A name ending in a dot or a space (".." among them) is another folder to Windows than it looks, and \\.\ is a device's way of naming one.
  if (p.startsWith('\\\\.\\') || parts.some(x => /[ .]$/.test(x))) return null;
  const windows = /^[a-z]:\\(windows|program files|program files \(x86\)|programdata)(\\|$)/i;
  if (!isAbsolute(path) || parts.length < 2 || windows.test(p) || /[\0<>"|?*]/.test(path)) return null;
  if (systemFolderWhy(path)) return null;
  // The same again for where it really leads: a link can lead to the top of a drive or to Windows' own folders.
  const real = realFolder(path);
  return windows.test(real) || /^[a-z]:\\?$/i.test(real) ? null : path;
}

/**
 * Whether `folder` is, holds, or sits inside one of `kept` (TOMLIN's own app folder and home folder): Files and
 * job steps must never read the data (your chats) or write over the app's own code there.
 */
export function overlaps(folder: string, kept: string[]): boolean {
  const norm = (p: string) => realFolder(p).replace(/[\\/]+$/, '').toLowerCase();
  const f = norm(folder);
  return kept.map(norm).some(k => f === k || f.startsWith(k + sep) || k.startsWith(f + sep));
}

/** `p` with forward slashes only. */
const slashes = (p: string) => p.split(String.fromCharCode(92)).join('/');

/**
 * `rel` with each part that is a Windows short (8.3) name of something there, such as PRIVAT~1 or MY-PAS~1.TXT, given
 * as that thing's own long name (TL-01 to TL-03: a short name got past every rule that goes by a name: dot folders,
 * password files, a PowerShell profile, and a save left the file under its short name). Links are left as they are
 * (inside() follows them); a part not there yet is kept as typed. Anything that is not a string comes back unchanged.
 */
export async function longRel(root: string, rel: unknown): Promise<unknown> {
  if (typeof rel !== 'string' || !rel.includes('~')) return rel;
  const parts = slashes(rel).split('/');
  let at = root;
  const out: string[] = [];
  for (const [i, part] of parts.entries()) {
    let name = part;
    if (/~\d/.test(part)) {
      const here = join(at, part);
      const look = await lstat(here).catch(() => null);
      if (!look) return [...out, ...parts.slice(i)].join('/');
      if (!look.isSymbolicLink()) {
        let real: string | null = null;
        try {
          real = realpathSync.native(here);
        } catch {
          // Gone between the two looks: kept as typed.
        }
        if (real) name = slashes(real).split('/').pop() || part;
      }
    }
    out.push(name);
    at = join(at, name);
  }
  return out.join('/');
}

/**
 * The full path of a workspace file, checked to stay inside the folder (also through links). Null when it would not.
 * Nor may it lead into a folder Windows runs files from (systemFolderWhy) that the workspace itself is not in: a home
 * folder as the workspace holds AppData, and its "Start Menu" link leads to the Startup folder four names down.
 */
export async function inside(root: string, rel: unknown, mustBeText = true, env: Record<string, string | undefined> = process.env): Promise<string | null> {
  // A short (8.3) name of something there is refused here: read and save give it its long name first (longRel), so the
  // rules that go by a name see the real one; any other caller gets no way past them.
  if (typeof rel === 'string' && /~\d/.test(rel) && (await longRel(root, rel)) !== slashes(rel)) return null;
  const clean = cleanPath(rel, mustBeText);
  if (!clean) return null;
  const base = await realpath(root).catch(() => null);
  if (!base) return null;
  const full = resolve(base, ...clean.split('/'));
  if (!isInside(full, base)) return null;
  // The top of a drive ("D:\") already ends in the separator: a file under it is "D:\x", not "D:\\x".
  const under = base.endsWith(sep) ? base : base + sep;
  const isIn = (real: string) => real === base || real.startsWith(under);
  // The file itself, when it is there: a link to a file outside the workspace is not followed.
  const realFile = await realpath(full).catch(() => null);
  if (realFile && !isIn(realFile)) return null;
  // The nearest folder that exists must itself be inside (a link could point out of the workspace).
  let probe = dirname(full);
  for (;;) {
    const real = await realpath(probe).catch(() => null);
    if (real) {
      if (real !== base && !real.startsWith(under)) return null;
      return real !== base && systemFolderWhy(real, env) && !systemFolderWhy(base, env) ? null : full;
    }
    const up = dirname(probe);
    if (up === probe) return null;
    probe = up;
  }
}

/**
 * Every file in one folder of the workspace, whatever its kind, with no limit on how many (unlike `list`, which is for
 * browsing): its sub-folders, deepest last, and the links in it, which are not followed. Null when it is not a folder here.
 */
export async function filesUnder(root: string, rel: string): Promise<{ files: string[]; folders: string[]; links: string[] } | null> {
  const top = await inside(root, `${rel}/x`, false);
  if (!top) return null;
  const out = { files: [] as string[], folders: [] as string[], links: [] as string[] };
  const walk = async (dir: string, name: string): Promise<void> => {
    for (const d of await readdir(dir, { withFileTypes: true })) {
      const path = `${name}/${d.name}`;
      if (d.isSymbolicLink()) out.links.push(path);
      else if (d.isDirectory()) {
        out.folders.push(path);
        await walk(join(dir, d.name), path);
      } else if (d.isFile()) out.files.push(path);
    }
  };
  try {
    await walk(dirname(top), rel);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT' && !out.files.length && !out.folders.length) return null;
    throw e;
  }
  return out;
}

/** The text files in the workspace, newest first: at most MAX_LISTED, for browsing (use listEvery to find files). */
export async function list(root: string): Promise<Entry[]> {
  return (await listAll(root)).files;
}

/**
 * Every text file the walk sees (up to MAX_SEEN, newest first), not only the newest MAX_LISTED: for a page or a check
 * that looks for files by name (a project's plan, the pages to preview, what a project's specialists handed in), where a
 * code project's 500 newest files left the rest out with no word. `folder`: only that folder, as listAll.
 */
export async function listEvery(root: string, folder = ''): Promise<Entry[]> {
  return (await listAll(root, folder, true)).files;
}

/**
 * The text files in the workspace, newest first, at most MAX_LISTED; `more` is true when there are others past them.
 * `folder`: only that folder of the workspace and the folders in it (paths still from the top); `missing` when it is
 * not a folder there. A model asked about one folder had to pick it out of the whole list, and most counted wrong
 * (tool sweep, 5 Dec 2026).
 */
// `anyKind`: files that are not text are listed too, marked `other` (list_files: a chat folder holding only a render
// read "(empty)", and the model told the person its render had failed). The page's lists keep to text files.
export async function listAll(root: string, folder = '', every = false, anyKind = false): Promise<{ files: Entry[]; more: boolean; missing?: boolean }> {
  const out: Entry[] = [];
  const want = folder.replace(/\\/g, '/').replace(/^(?:\.?\/)+|\/+$/g, '');
  let start = root;
  // Paths are given from where the walk's top is: the folder as named, or its real place when one folder of it is walked
  // (inside() gives that), so a chat folder reached through a junction or subst drive lists paths it can open (CHAT-P2-7).
  let from = root;
  if (want && want !== '.') {
    const probe = await inside(root, `${want}/x`, false);
    const s = probe ? await stat(dirname(probe)).catch(() => null) : null;
    if (!probe || !s?.isDirectory() || want.split('/').some(p => p.startsWith('.') || p === 'node_modules')) return { files: [], more: false, missing: true };
    start = dirname(probe);
    from = await realpath(root).catch(() => root);
  }
  let more = false;
  let visited = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    let names: import('node:fs').Dirent[];
    try {
      names = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of names) {
      if (more) return;
      if (++visited > MAX_VISITED) return void (more = true);
      if (d.name.startsWith('.') || d.name === 'node_modules' || SYSTEM_DIRS.test(d.name)) continue;
      const full = join(dir, d.name);
      if (d.isDirectory()) {
        if (depth < MAX_DEPTH) await walk(full, depth + 1);
      } else if (d.isFile() && (anyKind || TEXT_EXT.has(extname(d.name).toLowerCase()))) {
        // Up to MAX_SEEN are looked at, so the newest MAX_LISTED of them are listed (the first 500 found were not the
        // newest); past it, one more file is enough to say there are more.
        if (out.length >= MAX_SEEN) {
          more = true;
          return;
        }
        const s = await stat(full).catch(() => null);
        if (s) out.push({ path: relative(from, full).split(sep).join('/'), bytes: s.size, at: s.mtime.toISOString(), ...(TEXT_EXT.has(extname(d.name).toLowerCase()) ? {} : { other: true as const }) });
      }
    }
  };
  // Depth is counted from the top, as cleanPath counts it, so nothing is listed that read_file cannot open.
  await walk(start, want && want !== '.' ? want.split('/').filter(Boolean).length : 0);
  const sorted = out.sort((a, b) => b.at.localeCompare(a.at));
  if (every) return { files: sorted, more };
  return { files: sorted.slice(0, MAX_LISTED), more: more || sorted.length > MAX_LISTED };
}

/**
 * How a file's letters are written down: UTF-8 (most files), UTF-16 with its mark at the start (Windows PowerShell 5.1's
 * `>` writes it), the old Windows code ("ANSI", Windows-1252: Excel's CSV, old notes and .ini files), or 'mixed': bytes
 * that are partly UTF-8 and partly not, which no one code reads right. Read as UTF-8 alone, an ANSI file's é and £ came
 * back as "�", and any edit wrote that over every one of them in the whole file (files audit F2, F12).
 */
export type TextCode = 'utf8' | 'utf16le' | 'utf16be' | 'ansi' | 'mixed';

const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const ANSI = new TextDecoder('windows-1252');
/** Each of the 256 bytes as Windows-1252 reads it (every byte its own letter, so a file read so is written back byte for byte). */
const ANSI_BYTE = new Map([...ANSI.decode(Uint8Array.from({ length: 256 }, (_, i) => i))].map((ch, i) => [ch, i]));
/** A UTF-8 letter of two to four bytes, read as single bytes: in an ANSI file such a run is all but never there by chance. */
// Only the runs UTF-8 writes for Western letters and signs: é and the like (C3 xx), the non-breaking space, £ and «
// (C2 xx), Œ and Š (C5 xx), and curly quotes, dashes and € (E2 80 to 82 xx). Any lead byte then any follow byte took
// real ANSI text such as "é« " for mixed (files round 2, P3).
const UTF8_RUN = /[\xc2\xc3\xc5][\x80-\xbf]|\xe2[\x80-\x82][\x80-\xbf]/;

/** A file's bytes as text, and how they were written (TextCode). UTF-8's mark at the start, when there is one, is kept in the text as before. */
export function decodeText(buf: Buffer): { text: string; code: TextCode } {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe && buf.length % 2 === 0) return { text: buf.subarray(2).toString('utf16le'), code: 'utf16le' };
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff && buf.length % 2 === 0) return { text: Buffer.from(buf.subarray(2)).swap16().toString('utf16le'), code: 'utf16be' };
  try {
    return { text: UTF8.decode(buf), code: 'utf8' };
  } catch {
    // Not UTF-8 throughout.
  }
  if (UTF8_RUN.test(buf.toString('latin1'))) return { text: buf.toString('utf8'), code: 'mixed' };
  return { text: ANSI.decode(buf), code: 'ansi' };
}

/** `text` written in `code`, or the first letter that code cannot hold. 'mixed' is never written. */
export function encodeText(text: string, code: TextCode): Buffer | { cannot: string } {
  if (code === 'utf16le') return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  if (code === 'utf16be') return Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, 'utf16le').swap16()]);
  if (code === 'ansi') {
    const out = Buffer.alloc(text.length);
    let n = 0;
    for (const ch of text) {
      const b = ANSI_BYTE.get(ch);
      if (b === undefined) return { cannot: ch };
      out[n++] = b;
    }
    return out.subarray(0, n);
  }
  if (code === 'mixed') return { cannot: '' };
  return Buffer.from(text, 'utf8');
}

/** Said when a file whose bytes are partly UTF-8 and partly not would be saved: no one way of writing it keeps its letters. */
const MIXED_WHY = (path: string) => `Not saved: ${path} is written partly in UTF-8 and partly in another code, so saving it here could garble its letters. Change it in the program that made it.`;

export async function read(root: string, given: unknown): Promise<{ path: string; text: string; code?: TextCode } | { error: string; big?: true }> {
  const rel = await longRel(root, given);
  const full = await inside(root, rel);
  if (!full) return { error: 'That is not a text file in the workspace.' };
  const s = await stat(full).catch(() => null);
  if (!s?.isFile()) return { error: 'There is no such file.' };
  if (s.size > MAX_BYTES) return { error: 'That file is over 1 MB, too big to edit here.', big: true };
  const { text, code } = decodeText(await readFile(full));
  return { path: cleanPath(rel)!, text, ...(code === 'utf8' ? {} : { code }) };
}

/**
 * A PowerShell profile ("profile.ps1", "Microsoft.PowerShell_profile.ps1" and the like): PowerShell runs it each time it
 * opens from Documents\WindowsPowerShell or Documents\PowerShell, and Documents is a usual workspace, so a model told to
 * by a page it read could plant one. Never saved, wherever it is asked for.
 */
export const isProfileScript = (rel: string): boolean => /(^|\/)([\w.-]*_)?profile\.ps1$/i.test(rel);

/**
 * Told each file a save writes, unless the person typed it (`person`): src/modelsaved.ts remembers it, so a command run
 * in that folder later asks first. Set by the server; none in the tests unless they set one.
 */
let onSaved: ((full: string) => void) | null = null;
export const setOnSaved = (fn: ((full: string) => void) | null): void => {
  onSaved = fn;
};

/**
 * What the last save TOMLIN made of each file wrote (a hash, by lower-case full path), for as long as the app runs. A
 * person's save drops the entry. A model's save that finds other text in the file knows the person changed it since.
 */
const lastWritten = new Map<string, string>();
const hashOf = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');

/**
 * Before a model's save overwrites the person's own text, that text is kept as "name.ext.original.bak": the time-stamped
 * copies are trimmed to the newest few, so after many model saves the person's version would otherwise be gone. It is
 * kept when the file holds text TOMLIN did not write last (the person edited it), and on a model's first save of the
 * file since the app started when there is no such copy yet. Never trimmed; the next edit by the person replaces it.
 */
async function keepOriginal(full: string): Promise<void> {
  const k = full.toLowerCase();
  const was = lastWritten.get(k);
  const now = await readFile(full).catch(() => null);
  if (!now || (was !== undefined && hashOf(now) === was)) return;
  const copy = `${full}.original.bak`;
  if (was === undefined && (await stat(copy).then(s => s.isFile(), () => false))) return;
  await copyAside(full, copy).catch(() => undefined);
}

/**
 * The copies of `full` that saves keep beside it, newest first: its .bak, its time-stamped .bak copies and its
 * .original.bak.
 */
async function copiesOf(full: string): Promise<string[]> {
  const name = basename(full).toLowerCase();
  const stamped = (await readdir(dirname(full)).catch(() => [] as string[]))
    .filter(n => n.toLowerCase().startsWith(`${name}.`) && /^\.\d{14}\.bak$/.test(n.slice(name.length).toLowerCase()))
    .sort((a, b) => b.toLowerCase().localeCompare(a.toLowerCase()));
  return [`${full}.bak`, ...stamped.map(n => join(dirname(full), n)), `${full}.original.bak`];
}

/**
 * Undo, pressed under an answer for a file its model changed. `was`: the hash of the file's bytes before that answer
 * first changed it; `now`: after its last change (FileTurn.undoList). Only when the file still holds what the answer
 * left is anything put back, and then the bytes it started from, found by their hash among the copies kept beside it:
 * never simply the .bak, which a later save (the answer's own second one, the person's in Files, another chat's) has
 * moved on (files audit F3: Undo gave the model's first version, or took another chat's work out). Nothing is lost: the
 * file as it is becomes the .bak, and the .bak before it is kept under a time stamp.
 */
export async function undoSave(root: string, rel: unknown, want: { was: string; now: string }): Promise<{ path: string } | { error: string }> {
  const full = await inside(root, rel);
  if (!full) return { error: 'That is not a file in this chat\'s folder.' };
  const path = cleanPath(rel)!;
  const there = await readFile(full).catch(() => null);
  if (!there) return { error: `${path} is not there any more, so nothing was put back.` };
  if (hashOf(there) !== want.now) return { error: `${path} has changed since that answer (by you, another chat or a later answer), so Undo would take those changes out too. Nothing was put back. Its earlier versions are beside it as .bak copies, and in the project's save points.` };
  let before: Buffer | null = null;
  for (const copy of await copiesOf(full)) {
    const b = await readFile(copy).catch(() => null);
    if (b && hashOf(b) === want.was) {
      before = b;
      break;
    }
  }
  if (!before) return { error: `The copy of ${path} from before that answer is gone (only the newest copies are kept), so nothing was put back.` };
  await keepCopies(full, true, true);
  await writeAtomic(full, before);
  lastWritten.delete(full.toLowerCase());
  return { path };
}

/**
 * Before a file is written over: the person's own text kept as .original.bak (a model's save, keepOriginal), the .bak
 * the last save left kept under a time stamp (keepOlder), and the file as it is now made the .bak.
 */
async function keepCopies(full: string, keepOlder: boolean, person: boolean, pin?: string): Promise<void> {
  if (keepOlder && !person) await keepOriginal(full);
  // keepOlder (a model's save): the .bak the last save left is not lost to this one, it is kept under a time stamp.
  if (keepOlder && (await stat(`${full}.bak`).then(s => s.isFile(), () => false))) {
    // Two saves in one second (one answer can hold both) would share a stamp and lose the older copy: the next free
    // second is taken instead, so the stamps stay 14 digits and in order.
    // Later than the newest stamp there too, so a clock set back never makes the new copy the first to be let go.
    let at = Math.max(Date.now(), (await newestStamp(full)) + 1000);
    const stamped = () => `${full}.${new Date(at).toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}.bak`;
    while (await stat(stamped()).then(() => true, () => false)) at += 1000;
    await copyFile(`${full}.bak`, stamped(), fsConstants.COPYFILE_EXCL);
    await trimBaks(full, undefined, pin ? await copiesHolding(full, pin) : undefined);
  }
  await copyAside(full, `${full}.bak`);
}

/** The newest time stamp among `full`'s stamped .bak copies, in ms (0 when none). */
async function newestStamp(full: string): Promise<number> {
  const stamped = (await copiesOf(full)).slice(1, -1);
  const m = stamped.length ? /\.(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)\.bak$/.exec(stamped[0]) : null;
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : 0;
}

/** The names (in lower case) of `full`'s stamped copies whose bytes have this hash: kept by trimBaks (files round 2, F3). */
async function copiesHolding(full: string, hash: string): Promise<Set<string>> {
  const out = new Set<string>();
  for (const copy of (await copiesOf(full)).slice(1, -1)) {
    const b = await readFile(copy).catch(() => null);
    if (b && hashOf(b) === hash) out.add(basename(copy).toLowerCase());
  }
  return out;
}

/**
 * A copy of `full` beside it, written as a new file swapped in (writeAtomic), never through the one there: a .bak that is
 * a hard link to a file outside the folder had that file written over by the next save (files audit F9).
 */
async function copyAside(full: string, copy: string): Promise<void> {
  await writeAtomic(copy, await readFile(full));
}

/** Saves a file (new or changed). The file as it was is kept once as "name.ext.bak" next to it. */
/**
 * `onlyNew`: a new file only (Files' New file): a name already taken is refused, never saved over with an empty file
 * (outside audit DATA-04, 17 Dec 2026).
 */
export async function save(root: string, given: unknown, text: unknown, mayCreate = true, keepOlder = false, person = false, onlyNew = false): Promise<{ path: string; created: boolean } | { error: string }> {
  const r = await saveHashed(root, given, text, mayCreate, keepOlder, person, onlyNew);
  return 'error' in r ? r : { path: r.path, created: r.created };
}

/** save, also giving the hash of the file's bytes before (`was`, when it was there) and after (`now`): for Undo (FileTurn). */
/** `pin`: the hash of a copy never to let go (the answer's start, which its Undo puts back). */
export async function saveHashed(root: string, given: unknown, text: unknown, mayCreate = true, keepOlder = false, person = false, onlyNew = false, pin?: string): Promise<{ path: string; created: boolean; was?: string; now: string } | { error: string }> {
  const rel = await longRel(root, given);
  const full = await inside(root, rel);
  if (!full) return { error: 'Use a plain file name with a text or code ending (.md, .txt, .html, .css, .js, .ts, .py, .php, .sql, .json, .java, .cs, .go and the like), inside the workspace.' };
  if (isProfileScript(cleanPath(rel)!)) return { error: 'A PowerShell profile is not saved here: PowerShell runs it by itself each time it opens. Save the script under another name.' };
  if (typeof text !== 'string') return { error: 'There is no text to save.' };
  if (Buffer.byteLength(text) > MAX_BYTES) return { error: 'That is over 1 MB, too big to save here.' };
  const exists = await stat(full).then(s => s.isFile(), () => false);
  if (!exists && !mayCreate) return { error: 'There is no such file.' };
  if (exists && onlyNew) return { error: `There is already a file called ${cleanPath(rel)}. Open it from the list, or type another name.` };
  // A changed file is written back the way it was written (UTF-8, UTF-16 or the old Windows code), never turned into
  // another: read as UTF-8, an ANSI file's every é became "�" (files audit F2, F12).
  const old = exists ? await readFile(full).catch(() => Buffer.alloc(0)) : null;
  const code = old ? decodeText(old).code : 'utf8';
  if (code === 'mixed') return { error: MIXED_WHY(cleanPath(rel)!) };
  // UTF-8's mark at the start, when the file had one, is put back: a model sends the text without it (files round 2).
  const bom = code === 'utf8' && !!old && old.length >= 3 && old[0] === 0xef && old[1] === 0xbb && old[2] === 0xbf && !text.startsWith('\ufeff');
  const bytes = encodeText(bom ? `\ufeff${text}` : text, code);
  if (!Buffer.isBuffer(bytes)) return { error: `Not saved: ${cleanPath(rel)} is written in the old Windows code (ANSI), which cannot hold "${bytes.cannot}". Leave that letter out, or save the file as UTF-8 in the program that made it.` };
  if (bytes.length > MAX_BYTES) return { error: 'That is over 1 MB, too big to save here.' };
  await mkdir(dirname(full), { recursive: true });
  if (exists) await keepCopies(full, keepOlder, person, pin);
  await writeAtomic(full, bytes);
  if (person) lastWritten.delete(full.toLowerCase());
  else lastWritten.set(full.toLowerCase(), hashOf(bytes));
  if (!person) onSaved?.(full);
  return { path: cleanPath(rel)!, created: !exists, ...(old ? { was: hashOf(old) } : {}), now: hashOf(bytes) };
}

/**
 * Copies the file `from` into the workspace as `rel` (any kind of file), never over one there: a name taken goes to
 * "<name> 2.<ending>", "<name> 3.<ending>" ... The path it got, or null when no name inside the workspace is free. The blog
 * writer's picture went over a same-named file beside the post, with no copy kept (files audit F15).
 */
export async function copyInNew(root: string, rel: string, from: string): Promise<string | null> {
  const ext = extname(rel);
  const stem = rel.slice(0, rel.length - ext.length);
  for (let n = 1; n <= 99; n++) {
    const name = n === 1 ? rel : `${stem} ${n}${ext}`;
    const dest = await inside(root, name, false);
    if (!dest) return null;
    await mkdir(dirname(dest), { recursive: true });
    try {
      await copyFile(from, dest, fsConstants.COPYFILE_EXCL);
      return name;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
  return null;
}

/** The most " 2", " 3" ... names saveNew tries. */
export const MAX_NEW_NAMES = 999;

/**
 * `base` numbered: "<name> <n>.<ending>", its name cut short when the number would make it too long for a file name.
 * Null when it cannot be cut short enough.
 */
function numbered(base: string, n: number): string | null {
  const slash = base.lastIndexOf('/') + 1;
  const ext = extname(base);
  const folder = base.slice(0, slash);
  const tail = ` ${n}${ext}`;
  // 255 is the most a name may have; 25 of it are kept for the copy writeAtomic writes beside it (".<pid>-<hex>.tmp").
  const room = Math.min(255 - 25 - tail.length, MAX_PATH_CHARS - folder.length - tail.length);
  // Never half a character, never a name ending in a space or a dot (cleanPath refuses those).
  const stem = base.slice(slash, base.length - ext.length).slice(0, Math.max(0, room)).replace(/[\uD800-\uDBFF]$/, '').replace(/[ .]+$/, '');
  return stem ? cleanPath(`${folder}${stem}${tail}`) : null;
}

/** Removes a file, tried again while a virus scanner or the indexer holds it (as writeAtomic's swap is). */
async function removeHeld(full: string): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      return await rm(full, { force: true });
    } catch (e) {
      if (i >= 15 || !['EPERM', 'EBUSY', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
      await new Promise(r => setTimeout(r, 40 * i));
    }
  }
}

/**
 * Saves TOMLIN's own new file (a note, a whole chat, a first answer) and never over another: a name already there, of
 * any size or one that cannot be read, is taken, and " 2", " 3" ... goes before the ending instead (the name cut short
 * when the number would make it too long; a numbered name that is a link out of the folder is passed by). The name is
 * claimed by making an empty file only if it is not there, so two saves at once never share one; the words are then
 * written whole or not at all (writeAtomic), and a failed write takes the claim away. A file there with the very same
 * words is this save already made (a second press), and its name comes back. The same checks as save.
 */
export async function saveNew(root: string, given: unknown, text: unknown): Promise<{ path: string; created: boolean } | { error: string }> {
  const base = cleanPath(await longRel(root, given));
  const where = 'Use a plain file name with a text or code ending (.md, .txt, .html, .css, .js, .ts, .py, .php, .sql, .json, .java, .cs, .go and the like), inside the workspace.';
  if (!base) return { error: where };
  if (isProfileScript(base)) return { error: 'A PowerShell profile is not saved here: PowerShell runs it by itself each time it opens. Save the script under another name.' };
  if (typeof text !== 'string') return { error: 'There is no text to save.' };
  if (Buffer.byteLength(text) > MAX_BYTES) return { error: 'That is over 1 MB, too big to save here.' };
  for (let n = 1; n <= MAX_NEW_NAMES; n++) {
    const rel = n === 1 ? base : numbered(base, n);
    // A longer number only makes it longer.
    if (!rel) return { error: 'That name is taken and too long to number.' };
    const full = await inside(root, rel);
    if (!full) {
      if (n === 1) return { error: where };
      continue;
    }
    await mkdir(dirname(full), { recursive: true });
    try {
      await (await open(full, 'wx')).close();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST' && !(await stat(full).then(() => true, () => false))) throw e;
      const there = await stat(full).catch(() => null);
      if (there?.isFile() && there.size === Buffer.byteLength(text) && (await readFile(full, 'utf8').catch(() => null)) === text) return { path: rel, created: false };
      continue;
    }
    try {
      await writeAtomic(full, text);
    } catch (e) {
      await removeHeld(full).catch(() => undefined);
      throw e;
    }
    lastWritten.set(full.toLowerCase(), hashOf(text));
    onSaved?.(full);
    return { path: rel, created: true };
  }
  return { error: `There are already ${MAX_NEW_NAMES} files called ${base} here. Move some, then save again.` };
}
