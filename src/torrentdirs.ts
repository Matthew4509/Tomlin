// Torrents folders: <drive>\TOMLIN\torrents on any drive, made from Model storage ("Setup Torrent folder") and given
// to qBittorrent as its save folder by hand. TOMLIN reads the chat models in it where they are (src/server/core.ts adds
// it to the folders walked; a file qBittorrent is still writing ends ".!qB" and is not a .gguf, so it is never listed),
// and treats every file in it as being seeded: Delete and Move refuse it, with how to stop seeding first.
// Also every file a torrent in qBittorrent holds, wherever it is saved (10 Dec 2026: Get by torrent saves into the models
// folder, and Model storage moved a finished, seeding Qwen 4 file to another PC: the torrent lost it). Asked of
// qBittorrent's Web UI when it runs, else read from its own list of torrents on disk (BT_backup).
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import { resolveHome } from './keep.ts';

/** The torrents folder of a drive ("D:" -> D:\TOMLIN\torrents). */
export const torrentDirOf = (drive: string): string => join(`${drive.toUpperCase()}\\`, 'TOMLIN', 'torrents');

/** The drives (of those given) that have a torrents folder now. */
export function torrentDrives(drives: { drive: string }[], has: (dir: string) => boolean = isDir): string[] {
  return drives.map(x => x.drive.toUpperCase()).filter(dr => /^[A-Z]:$/.test(dr) && has(torrentDirOf(dr)));
}

/** Which drives had a torrents folder when last looked (drive -> yes or no, and when), for torrentDrivesNow. */
const torrentDirsSeen = new Map<string, { has: boolean; at: number }>();
let torrentDirsLooking: Promise<void> | null = null;
/** How long a look at a drive's torrents folder is used before it is looked at again (in the background). */
export const TORRENT_DIRS_MS = 30_000;

/**
 * The same, without waiting on a drive: as last looked, with the drives not looked at lately looked at again in the
 * background (`has`: the look, for tests). For a linked PC's hello: a look on TOMLIN's thread at a disk a big model
 * was loading from waited behind the load's reads, and TOMLIN answered nobody meanwhile. A drive never looked at counts
 * as having none until its first look is in.
 */
export function torrentDrivesNow(drives: { drive: string }[], has: (dir: string) => Promise<boolean> = isDirAsync, now = Date.now(), firstNow?: (dir: string) => boolean): string[] {
  const list = drives.map(x => x.drive.toUpperCase()).filter(dr => /^[A-Z]:$/.test(dr));
  // `firstNow`: a drive never looked at is looked at now, once (the models listing must not miss a torrents folder).
  if (firstNow) for (const dr of list) if (!torrentDirsSeen.has(dr)) torrentDirsSeen.set(dr, { has: firstNow(torrentDirOf(dr)), at: now });
  const due = list.filter(dr => now - (torrentDirsSeen.get(dr)?.at ?? -Infinity) >= TORRENT_DIRS_MS);
  if (due.length && !torrentDirsLooking) {
    torrentDirsLooking = Promise.all(due.map(async dr => {
      const yes = await has(torrentDirOf(dr)).catch(() => false);
      torrentDirsSeen.set(dr, { has: yes, at: Date.now() });
    })).then(() => undefined).finally(() => {
      torrentDirsLooking = null;
    });
  }
  return list.filter(dr => torrentDirsSeen.get(dr)?.has === true);
}

/**
 * The models listing's torrents folders: a drive's first look is made now, later ones are as last looked (read again
 * in the background). Every model path and listing asked for these, with a look at each drive on TOMLIN's thread.
 */
export const torrentDrivesKept = (drives: { drive: string }[]): string[] => torrentDrivesNow(drives, isDirAsync, Date.now(), isDir);

/** The looks kept are dropped (a torrents folder was made; tests). */
export function forgetTorrentDirs(): void {
  torrentDirsSeen.clear();
}

/** Whether a torrents folder lookup in the background is still running (tests). */
export const torrentDirsSettled = (): Promise<void> => torrentDirsLooking ?? Promise.resolve();

async function isDirAsync(dir: string): Promise<boolean> {
  try {
    return (await stat(dir)).isDirectory();
  } catch {
    return false;
  }
}

function isDir(dir: string): boolean {
  try {
    return existsSync(dir) && statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

/** True when `path` is inside a torrents folder (any drive): a file being seeded. */
function inTorrentDir(path: string): boolean {
  const p = resolve(path).toLowerCase();
  const m = /^[a-z]:/.exec(p);
  if (!m) return false;
  return p.startsWith(resolve(torrentDirOf(m[0])).toLowerCase() + sep);
}

/** The files and folders torrents in qBittorrent hold (lower case, whole paths), as last read. */
let held: { files: Set<string>; roots: string[]; at: number } = { files: new Set(), roots: [], at: 0 };
let reading: Promise<void> | null = null;
const HELD_MS = 20_000;
const QB_URL = (process.env.TOMLIN_QBITTORRENT || 'http://127.0.0.1:8080').replace(/\/+$/, '');

/** True when a torrent in qBittorrent holds `path` (as last read: see heldRefresh). */
export function heldByTorrent(path: string): boolean {
  if (Date.now() - held.at > HELD_MS) void heldRefresh();
  const p = resolve(path).toLowerCase();
  return held.files.has(p) || held.roots.some(r => p === r || p.startsWith(r + sep));
}

/** True when TOMLIN must not delete or move `path`: in a torrents folder, or held by a torrent in qBittorrent. */
export function inTorrents(path: string): boolean {
  return inTorrentDir(path) || heldByTorrent(path);
}

/** Reads again what qBittorrent's torrents hold (at most every 20 s unless `now`); never throws. */
export function heldRefresh(now = false): Promise<void> {
  if (!now && Date.now() - held.at < HELD_MS) return Promise.resolve();
  reading ??= (async () => {
    try {
      held = { ...((await heldFromQb()) ?? (await heldFromBackup())), at: Date.now() };
    } catch {
      held = { ...held, at: Date.now() };
    } finally {
      reading = null;
    }
  })();
  return reading;
}

/** From qBittorrent's Web UI: each torrent's files (null when it does not answer). */
export async function heldFromQb(): Promise<{ files: Set<string>; roots: string[] } | null> {
  const get = async <T>(path: string) => {
    const r = await fetch(`${QB_URL}/api/v2/${path}`, { signal: AbortSignal.timeout(3000) });
    if (!r.ok) throw new Error(String(r.status));
    return (await r.json()) as T;
  };
  let list: { hash: string; save_path: string; content_path?: string; name?: string }[];
  try {
    list = await get('torrents/info');
  } catch {
    return null;
  }
  const files = new Set<string>();
  const roots: string[] = [];
  for (const t of list.slice(0, 500)) {
    const fs = await get<{ name: string }[]>(`torrents/files?hash=${encodeURIComponent(t.hash)}`).catch(() => null);
    if (fs) {
      for (const f of fs) files.add(resolve(t.save_path, f.name).toLowerCase());
      continue;
    }
    // Its file list did not answer: what it holds is held whole (its content path, a single file or its own folder),
    // never its save folder itself (a torrent with no subfolder has that as its content path).
    const save = resolve(t.save_path).toLowerCase();
    const content = typeof t.content_path === 'string' && t.content_path ? resolve(t.content_path).toLowerCase() : '';
    if (content && content !== save) roots.push(content);
    else if (!content && typeof t.name === 'string' && t.name && !/[\\/]|^\.\.?$/.test(t.name)) roots.push(resolve(t.save_path, t.name).toLowerCase());
  }
  return { files, roots };
}

/**
 * From qBittorrent's own list on disk (it is not running): each torrent's save folder and name, as a folder held whole;
 * and each of its files, so a torrent added with no subfolder (TOMLIN's own: its files sit directly in the save folder)
 * is held too: the paths qBittorrent renamed them to (mapped_files), and the .torrent's own file list without its top folder.
 */
export async function heldFromBackup(dir = join(process.env.LOCALAPPDATA ?? '', 'qBittorrent', 'BT_backup')): Promise<{ files: Set<string>; roots: string[] }> {
  const roots: string[] = [];
  const files = new Set<string>();
  const names = await readdir(dir).catch(() => [] as string[]);
  for (const n of names.filter(x => x.endsWith('.fastresume')).slice(0, 500)) {
    // A fastresume can be over a GB (a big torrent's piece hashes): only its start is read.
    const resume = await headOf(join(dir, n), 256 * 1024);
    const save = bstr(resume, '9:save_path') || bstr(resume, '12:qBt-savePath');
    if (!save) continue;
    const torrent = await headOf(join(dir, n.replace(/\.fastresume$/, '.torrent')), 8 * 1024 * 1024);
    const name = bstr(resume, '8:qBt-name') || bstr(torrent, '4:name');
    if (name && !/[\\/]|^\.\.?$/.test(name)) roots.push(resolve(save, name).toLowerCase());
    const add = (rel: string[]) => {
      const p = resolve(save, ...rel);
      // Only a path inside the save folder: never one a crafted list would lead outside it.
      if (rel.length && !rel.some(x => !x || /^\.\.?$/.test(x) || /[\\/:]/.test(x)) && p.toLowerCase().startsWith(resolve(save).toLowerCase() + sep)) files.add(p.toLowerCase());
    };
    const mapped = blist(resume, '12:mapped_files');
    for (const m of mapped) if (typeof m === 'string' && m) add(m.split(/[\\/]/));
    for (const f of blist(torrent, '5:files').slice(0, 10_000)) {
      const path = f instanceof Map ? (f.get('path.utf-8') ?? f.get('path')) : null;
      if (Array.isArray(path) && path.every(x => typeof x === 'string')) add(path as string[]);
    }
  }
  return { files, roots };
}

type Bval = string | number | Bval[] | Map<string, Bval>;
/** The bencoded list after `key` (strings as text, dictionaries as maps), or [] when there is none or it is cut off. */
function blist(buf: Buffer, key: string): Bval[] {
  const i = buf.indexOf(key, 0, 'latin1');
  if (i < 0) return [];
  let at = i + Buffer.byteLength(key, 'latin1');
  let steps = 0;
  const val = (depth: number): Bval => {
    if (++steps > 200_000 || depth > 8 || at >= buf.length) throw new Error('bad');
    const c = buf[at];
    if (c === 0x69) {
      const end = buf.indexOf(0x65, at);
      if (end < 0) throw new Error('bad');
      const n = Number(buf.subarray(at + 1, end).toString('latin1'));
      at = end + 1;
      return n;
    }
    if (c === 0x6c || c === 0x64) {
      at++;
      const list: Bval[] = [];
      while (at < buf.length && buf[at] !== 0x65) list.push(val(depth + 1));
      if (at >= buf.length) throw new Error('bad');
      at++;
      if (c === 0x6c) return list;
      const map = new Map<string, Bval>();
      for (let k = 0; k + 1 < list.length; k += 2) map.set(String(list[k]), list[k + 1]);
      return map;
    }
    const colon = buf.indexOf(0x3a, at);
    const len = Number(buf.subarray(at, colon).toString('latin1'));
    if (colon < 0 || colon - at > 10 || !Number.isInteger(len) || len < 0 || colon + 1 + len > buf.length) throw new Error('bad');
    at = colon + 1 + len;
    return buf.subarray(colon + 1, at).toString('utf8');
  };
  try {
    const v = val(0);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

async function headOf(path: string, bytes: number): Promise<Buffer> {
  const f = await open(path, 'r').catch(() => null);
  if (!f) return Buffer.alloc(0);
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await f.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await f.close();
  }
}

/** The text after a bencoded key (`9:save_path` then `<n>:<text>`), or ''. */
export function bstr(buf: Buffer, key: string): string {
  const i = buf.indexOf(key, 0, 'latin1');
  if (i < 0) return '';
  const at = i + Buffer.byteLength(key, 'latin1');
  const m = /^(\d{1,5}):/.exec(buf.subarray(at, at + 7).toString('latin1'));
  if (!m) return '';
  const from = at + m[0].length;
  return buf.subarray(from, from + Number(m[1])).toString('utf8');
}

/** TOMLIN's own torrents list (src/server/torrents.ts), found once. */
let torrentsFile = '';
let unchecked: { key: string; set: Set<string> } = { key: '', set: new Set() };
/**
 * The files of TOMLIN's own torrents that are not yet known good (lower case, whole paths): still being added, fetched or
 * checked against Pirate Face's SHA-256, or failed that check and could not be moved aside. The models list leaves them
 * out (src/models.ts), page open or not. Read again only when the torrents list on disk has changed.
 */
export function uncheckedTorrentFiles(): Set<string> {
  torrentsFile ||= join(resolveHome().data, 'torrents.json');
  let key: string;
  try {
    const st = statSync(torrentsFile);
    key = `${st.mtimeMs}|${st.size}`;
  } catch {
    return new Set();
  }
  if (key === unchecked.key) return unchecked.set;
  const set = new Set<string>();
  try {
    const j = JSON.parse(readFileSync(torrentsFile, 'utf8'));
    for (const x of Array.isArray(j?.list) ? j.list : []) {
      if (typeof x?.dir !== 'string' || !(['adding', 'downloading', 'checking'].includes(x.state) || x.unusable === true)) continue;
      for (const f of Array.isArray(x.files) ? x.files : []) {
        if (typeof f?.path !== 'string') continue;
        // A picture or video model's file is renamed to the top of the save folder (src/server/torrents.ts choose).
        set.add(resolve(x.dir, ...(typeof f.dest === 'string' ? [basename(f.dest)] : f.path.split('/'))).toLowerCase());
      }
    }
  } catch {
    // Unreadable: nothing is held back.
  }
  unchecked = { key, set };
  return set;
}

/** Why a model whose files are `files` cannot be deleted or moved by TOMLIN ('' when no torrent holds it). */
export function seedingWhy(name: string, files: string[]): string {
  const f = files.find(inTorrents);
  if (!f) return '';
  if (!inTorrentDir(f)) return `${name} is held by a torrent in qBittorrent (downloading or seeding from ${f.replace(/[\\/][^\\/]*$/, '')}), so TOMLIN does not delete or move it: the torrent would lose it. In qBittorrent, remove the torrent first (tick "Also remove the files" to delete it), or use qBittorrent's own "Set location" to move it.`;
  return `${name} is in a torrents folder (${f.slice(0, 3)}TOMLIN\\torrents), so it is kept for seeding: TOMLIN does not delete or move it. In qBittorrent, remove the torrent (tick "Also remove the files" to delete it), or use qBittorrent's own "Set location" to move it.`;
}

/** Makes a drive's torrents folder; gives back the folder, or why it could not. */
export function makeTorrentDir(drive: string, fs = ''): { dir: string } | { error: string } {
  if (!/^[A-Z]:$/i.test(drive)) return { error: 'Choose a drive first.' };
  if (/^fat(32|16|12)?$/i.test(fs)) return { error: `${drive} is formatted as ${fs}, which cannot hold a file bigger than 4 GB, and most models are bigger. Use a drive formatted as exFAT or NTFS.` };
  const dir = torrentDirOf(drive);
  try {
    mkdirSync(dir, { recursive: true });
  } catch (e) {
    return { error: `The folder ${dir} could not be made (${((e as Error).message || '').split('\n')[0].slice(0, 160)}). Check the drive is plugged in and not read-only.` };
  }
  torrentDirsSeen.set(drive.toUpperCase(), { has: true, at: Date.now() });
  return { dir };
}
