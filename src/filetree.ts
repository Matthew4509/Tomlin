// The Files part of the Tools tab (public/filesside.js): the open chat's folder as a tree, one folder read at a time,
// and a look at one file in it (text, or a picture). Read only: nothing is made, changed, run or deleted here.
// The folder is the one the chat's file tools work in (src/server/places.ts chatFilesRoot): its project's folder, a
// folder given to the chat, or its own folder in the workspace. Every path is checked to stay inside it (workspace.ts
// inside, also through links). Names that start with a dot and node_modules are left out, as Files leaves them out.
// A file of keys or passwords is named in the tree but never shown (filetools.ts withheldWhy, as the model is refused).
// Tested in test/filetree.test.ts.
import { open, readdir, realpath, stat } from 'node:fs/promises';
import { extname, join, relative, sep } from 'node:path';
import { withheldWhy } from './filetools.ts';
import { cleanPath, inside, systemFolderWhy, TEXT_EXT } from './workspace.ts';

/** How many names one folder shows: past it the list says how many more there are. */
export const MAX_ENTRIES = 400;
/** How much of a text file is shown. */
export const PEEK_BYTES = 200 * 1024;
/** The biggest picture shown. */
export const MAX_PICTURE = 30 * 1024 * 1024;
/** How many folders and files the newest-files look reads at most, and how deep it goes. */
const MAX_FOLDERS = 2000;
const MAX_FILES = 5000;
const MAX_DEPTH = 6;

/** Pictures shown in the preview, by their ending. Not SVG: a page could run script from one. */
export const PICTURE_TYPES: Record<string, string> = { '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif' };

/** Said for a path the tree cannot take (too deep, too long, or a name Windows keeps), which is not gone. */
export const CANNOT_OPEN = 'TOMLIN cannot open this one here (its name, or how deep it is). Open its folder in File Explorer to see it.';
export const GONE = "That is not in this chat's folder any more. Refresh to read the folder again.";

export interface TreeEntry {
  name: string;
  /** Its path from the chat folder's top, with forward slashes. */
  path: string;
  kind: 'folder' | 'file';
  bytes?: number;
  at?: string;
  /** How the preview shows it: as text, as a picture, or not at all (a file of another kind is only named). */
  view?: 'text' | 'picture' | 'none';
  /** Why the tree cannot open it (a folder Windows runs files from, a name or depth the path rules refuse). */
  shut?: string;
}

const skipped = (name: string) => name.startsWith('.') || name === 'node_modules';
const slash = (p: string) => p.split(sep).join('/');
const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

export function viewOf(name: string): 'text' | 'picture' | 'none' {
  const ext = extname(name).toLowerCase();
  return TEXT_EXT.has(ext) || ext === '.log' ? 'text' : ext in PICTURE_TYPES ? 'picture' : 'none';
}

/** The chat folder as it really is (a link, junction, subst drive or short name followed), so paths are taken from it. */
const realRoot = async (root: string) => (await realpath(root).catch(() => null)) ?? root;

/** The full path of folder `rel` of the chat folder (empty: its top), checked to be inside it, or null. */
async function folderAt(base: string, rel: string): Promise<string | null> {
  const want = rel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!want) return base;
  // The folder itself is checked (not a made-up name in it, which a link of that name could make look outside).
  const full = await inside(base, want, false);
  if (!full) return null;
  // A folder Windows runs programs from (AppData, Program Files ...) is kept out of, unless the chat's folder is one.
  if (systemFolderWhy(full) && !systemFolderWhy(base)) return null;
  const s = await stat(full).catch(() => null);
  return s?.isDirectory() ? full : null;
}

/**
 * One folder of the chat folder: its folders, then its files, each by name. Links are not followed and not listed;
 * `links` says how many were left out. `more` is how many names past MAX_ENTRIES are not shown.
 */
export async function folderList(root: string, rel = ''): Promise<{ path: string; entries: TreeEntry[]; more: number; links: number } | { error: string }> {
  const base = await realRoot(root);
  const dir = await folderAt(base, rel);
  if (!dir) return { error: cleanPath(rel, false) === null && rel ? CANNOT_OPEN : GONE };
  let names: import('node:fs').Dirent[];
  try {
    names = await readdir(dir, { withFileTypes: true });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return { error: code === 'EPERM' || code === 'EACCES' ? 'Windows does not allow reading that folder.' : 'That folder could not be read.' };
  }
  const path = slash(relative(base, dir));
  const at = (name: string) => (path ? `${path}/${name}` : name);
  const baseSystem = systemFolderWhy(base) !== null;
  let links = 0;
  const kept = names.filter(d => {
    if (skipped(d.name)) return false;
    if (d.isSymbolicLink()) return void links++, false;
    return d.isDirectory() || d.isFile();
  });
  // Folders and files take turns up to the limit, so a folder of very many folders still shows some of its files.
  const folders = kept.filter(d => d.isDirectory()).sort(byName);
  const files = kept.filter(d => d.isFile()).sort(byName);
  const fileRoom = Math.min(files.length, Math.max(MAX_ENTRIES - folders.length, MAX_ENTRIES / 4));
  const shown = [...folders.slice(0, MAX_ENTRIES - fileRoom), ...files.slice(0, fileRoom)];
  const entries: TreeEntry[] = [];
  for (const d of shown) {
    const p = at(d.name);
    // A path the tree could not take back (too deep, too long, a name such as CON or one ending in a dot) is named only.
    const openable = cleanPath(p, false) !== null;
    if (d.isDirectory()) {
      const system = !baseSystem && systemFolderWhy(join(dir, d.name)) !== null;
      entries.push({ name: d.name, path: p, kind: 'folder', ...(system ? { shut: 'Windows runs programs from this folder, so TOMLIN keeps out of it.' } : !openable ? { shut: CANNOT_OPEN } : {}) });
      continue;
    }
    const s = await stat(join(dir, d.name)).catch(() => null);
    entries.push({ name: d.name, path: p, kind: 'file', bytes: s?.size ?? 0, at: s?.mtime.toISOString() ?? '', view: viewOf(d.name), ...(!openable ? { shut: CANNOT_OPEN } : {}) });
  }
  return { path, entries, more: kept.length - shown.length, links };
}

/** The full path of file `rel` in the chat folder, checked to be inside it and to be a file, with its size. */
export async function fileAt(root: string, rel: unknown): Promise<{ full: string; path: string; bytes: number; at: string } | null> {
  if (typeof rel !== 'string' || !rel) return null;
  const base = await realRoot(root);
  const full = await inside(base, rel, false);
  if (!full) return null;
  const s = await stat(full).catch(() => null);
  return s?.isFile() ? { full, path: slash(relative(base, full)), bytes: s.size, at: s.mtime.toISOString() } : null;
}

/** Text from a file's first bytes: UTF-16 when it starts with that mark (PowerShell's `>`, Notepad's Unicode), else UTF-8. */
function textOf(got: Buffer, cut: boolean): string | null {
  const le = got[0] === 0xff && got[1] === 0xfe;
  const be = got[0] === 0xfe && got[1] === 0xff;
  if (le || be) {
    const body = Buffer.from(got.subarray(2, got.length - (got.length % 2)));
    if (be) body.swap16();
    return body.toString('utf16le');
  }
  if (got.includes(0)) return null;
  const text = got.toString('utf8').replace(/^\uFEFF/, '');
  // A letter cut in half at the end of the look is dropped, not shown as a broken mark.
  return cut ? text.replace(/\uFFFD+$/, '') : text;
}

type Base = { path: string; bytes: number; at: string };
/**
 * A look at one file: its first PEEK_BYTES as text (`cut` when there is more), or `picture` for a picture the page
 * shows from /api/chat/tree/picture, or why it is not shown (another kind, not text inside, keys or passwords, too big).
 */
export async function peek(root: string, rel: unknown): Promise<(Base & { view: 'text'; text: string; cut: boolean }) | (Base & { view: 'picture' }) | (Base & { view: 'none'; why: string }) | { error: string }> {
  const f = await fileAt(root, rel);
  if (!f) return { error: typeof rel === 'string' && rel && cleanPath(rel, false) === null ? CANNOT_OPEN : GONE };
  const view = viewOf(f.full);
  const base = { path: f.path, bytes: f.bytes, at: f.at };
  const secret = 'This looks like a file of keys or passwords, so it is not shown here. Open its folder to see it.';
  if (withheldWhy(f.path, null)) return { ...base, view: 'none', why: secret };
  if (view === 'picture') return f.bytes > MAX_PICTURE ? { ...base, view: 'none', why: 'This picture is over 30 MB, too big to show here. Open its folder to see it.' } : { ...base, view };
  if (view === 'none') return { ...base, view, why: 'This kind of file is not shown here. Open its folder to use it.' };
  const h = await open(f.full, 'r').catch(() => null);
  if (!h) return { error: 'That file could not be read.' };
  try {
    const buf = Buffer.alloc(Math.min(f.bytes, PEEK_BYTES));
    const { bytesRead } = await h.read(buf, 0, buf.length, 0);
    const cut = f.bytes > bytesRead;
    const text = textOf(buf.subarray(0, bytesRead), cut);
    if (text === null) return { ...base, view: 'none', why: 'This file is not plain text inside, so it is not shown here.' };
    if (withheldWhy(f.path, text)) return { ...base, view: 'none', why: secret };
    return { ...base, view: 'text', text, cut };
  } finally {
    await h.close();
  }
}

/** One newest-files walk per folder at a time: a second ask while one runs gets the same answer. */
const walking = new Map<string, Promise<{ files: TreeEntry[]; more: boolean }>>();

/**
 * The newest files in the chat folder changed since `since` (ms), newest first, at most `max`, for Recent changes in a
 * chat outside a project, which has no save points. Folder by folder from the top (the top's own files first), at most
 * MAX_FOLDERS folders and MAX_FILES files, MAX_DEPTH deep; a folder Windows runs programs from, or one named with $
 * (the Recycle Bin), is left out. `more`: there are other files changed since then that are not listed.
 */
export function newestFiles(root: string, since: number, max = 5): Promise<{ files: TreeEntry[]; more: boolean }> {
  const key = `${root}\n${max}`;
  const running = walking.get(key);
  if (running) return running;
  const walk = (async () => {
    const base = await realRoot(root);
    const baseSystem = systemFolderWhy(base) !== null;
    const out: TreeEntry[] = [];
    let folders = 0;
    let files = 0;
    let queue: { dir: string; depth: number }[] = [{ dir: base, depth: 0 }];
    while (queue.length && folders < MAX_FOLDERS && files < MAX_FILES) {
      const next: typeof queue = [];
      for (const { dir, depth } of queue) {
        if (++folders > MAX_FOLDERS || files >= MAX_FILES) break;
        let names: import('node:fs').Dirent[];
        try {
          names = await readdir(dir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const d of names) {
          if (skipped(d.name) || d.name.startsWith('$') || d.isSymbolicLink()) continue;
          const full = join(dir, d.name);
          if (d.isDirectory()) {
            if (depth < MAX_DEPTH && (baseSystem || systemFolderWhy(full) === null)) next.push({ dir: full, depth: depth + 1 });
          } else if (d.isFile()) {
            if (++files > MAX_FILES) break;
            const path = slash(relative(base, full));
            if (cleanPath(path, false) === null) continue;
            const s = await stat(full).catch(() => null);
            if (s && s.mtimeMs >= since) out.push({ name: d.name, path, kind: 'file', bytes: s.size, at: s.mtime.toISOString(), view: viewOf(d.name) });
          }
        }
      }
      queue = next;
    }
    out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return { files: out.slice(0, max), more: out.length > max };
  })().finally(() => walking.delete(key));
  walking.set(key, walk);
  return walk;
}
