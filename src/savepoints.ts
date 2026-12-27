// Save points (PLAN.md F16, step 1): TOMLIN keeps a project folder's history itself, so what an answer changed can be
// seen and put back later. People never type git. The history is the folder's own .git, written with src/gitstore.ts
// (no Git program needed); with Git installed, git, GitHub Desktop and VS Code open it, and `git status` is clean (the
// index is written too, and what is left out is named in .git/info/exclude). Commits are by TOMLIN with a made-up address, never a person.
// A folder that already has its own git is never committed to (it could clash with the person's own work): only a .git
// TOMLIN made itself (it carries the MARK file) is written. Left out: .git, node_modules and the usual build folders,
// what the folder's own .gitignore names (the plain forms), TOMLIN's .bak copies, half-downloaded .part files, and any
// file over MAX_FILE_BYTES (said in `left`). Only text and code files and the specialists' work are kept, never hidden files
// or key files (keptKind), and past MAX_TOTAL_BYTES the biggest files are left out (files audit F4, F5; files round 2).
// The same for a folder inside the person's own git repository (a .git in a folder above it: gitAbove): a history made
// there would be a repository inside theirs.
// Tested in test/savepoints.test.ts.
import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join, resolve, sep } from 'node:path';
import * as clock from './clockguard.ts';
import { SPECIALISTS } from './folders.ts';
import { looksSecret } from './rules.ts';
import { TEXT_EXT } from './workspace.ts';
import { blobIdOfFile, commitFiles, mendedHead, initRepo, inRepoTurn, logOf, readCommit, listTree, safePath, shallowOf, storeBlobFile, trimRepo, type Entry } from './gitstore.ts';
import { notSaved } from './log.ts';

/** In a .git TOMLIN made: the history is TOMLIN's to write. */
export const MARK = 'tomlin-savepoints';
/** In a .git TOMLIN made: save points are turned off for this folder (the history made so far is kept). */
export const OFF = 'tomlin-savepoints-off';
/** A bigger file is left out of the history (a video, a model, a disk image): said in `left`. */
export const MAX_FILE_BYTES = 50 * 2 ** 20;
/** At most this many files are kept in one save point (a folder bigger than this is not a project's own files). */
export const MAX_FILES = 20_000;
/** A file changed this recently before a save point looked is read again at the next one (see savePoint): its time cannot yet tell two writes apart. */
export const FRESH_MS = 3000;
/** Folders never kept: git's own, downloaded packages and the usual build output (all can be made again). */
export const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'out', '.next', '.nuxt', 'target', '__pycache__', '.venv', 'venv', '.cache', 'coverage', '.tomlin-trash']);
/** Files never kept: TOMLIN's one-step undo copies and half-written files. */
const SKIP_FILE = /\.(bak|part|tmp)$|^\.tomlin-write-test$/i;
/**
 * The most bytes one save point keeps in all (files audit F4: one answer's note made a 67 MB second copy of a folder of
 * photos). Past it the biggest files are left out (`capped`), so a project with a few long clips or big tables still has
 * save points for the rest (files round 2: the whole project lost them).
 */
export const MAX_TOTAL_BYTES = 200 * 2 ** 20;

/** Key files by their name: a private key, a certificate store, a password database, a VPN profile (files round 2). */
export const KEY_FILE = /^(?:id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|.*\.(?:pem|key|pfx|p12|keystore|jks|ppk|gpg|asc|kdbx|ovpn))$/i;

/**
 * Whether a save point keeps this file (`path` from the folder's top, with forward slashes). Only what TOMLIN's staff can
 * write, so what an answer changed can be put back: text and code files (the endings the file tools take), and any file
 * in a specialists folder (the artists' pictures, the Videographer's clips). Never the person's photos, PDFs and videos,
 * which TOMLIN never writes (F4); never a hidden file or folder (.env, .ssh) nor a key file by its name (KEY_FILE), which a
 * second copy in a .git would carry wherever the folder goes (files audit F5). A file whose text holds a key is left out
 * by what it holds (savePoint). By name only real key files: reset-password.html, design-tokens.json and data/*.json are
 * a project's own work (files round 2).
 */
export function keptKind(path: string): boolean {
  const parts = path.split('/');
  if (parts.some(p => p.startsWith('.')) || KEY_FILE.test(parts.at(-1) ?? '')) return false;
  return TEXT_EXT.has(extname(path).toLowerCase()) || parts.slice(0, -1).some(p => p.toLowerCase() === SPECIALISTS);
}

// gc.auto 0: git (or GitHub Desktop, VS Code) never packs this history by itself. A packed history is one TOMLIN cannot
// read (src/gitstore.ts reads loose objects only); it is said, never written over (audit 4 Dec 2026, P0-2).
const CONFIG = '[core]\n\trepositoryformatversion = 0\n\tfilemode = false\n\tbare = false\n\tlogallrefupdates = true\n\tautocrlf = false\n\tsymlinks = false\n\tignorecase = true\n[gc]\n\tauto = 0\n';
const EXCLUDE = '# Written by TOMLIN: what its save points leave out.\n';
/** In info/exclude: the lines under this one are written again at each save point (the lines above it are left alone). */
const EXCLUDE_NOW = '# Left out as the folder is now (over 50 MB, or a folder with a history of its own). TOMLIN writes the lines below again at each save point.';
/** What save points always leave out, as git's exclude file names it: SKIP_FILE and SKIP_DIRS. */
const excludeAlways = () => ['*.bak', '*.part', '*.tmp', '.tomlin-write-test', ...[...SKIP_DIRS].filter(d => d !== '.git').map(d => `${d}/`)];

/**
 * git's info/exclude for a history of TOMLIN's, so `git status` is clean: what save points always leave out, then what
 * they leave out now (`now`: files over MAX_FILE_BYTES, and folders with a history of their own as "path/"). Lines a
 * person added above the EXCLUDE_NOW line stay. The folder's own .gitignore is not copied: git reads that itself.
 */
export function excludeText(old: string | null, now: string[]): string {
  const top = (old ?? EXCLUDE).replace(/\r\n/g, '\n').split(`${EXCLUDE_NOW}\n`)[0].replace(/\n*$/, '\n');
  const have = new Set(top.split('\n').map(l => l.trim()));
  const add = excludeAlways().filter(l => !have.has(l));
  // From the top of the folder ("/"), with git's pattern signs written plain.
  const line = (p: string) => `/${p.replace(/[\\*?[\]]/g, '\\$&').replace(/ $/, '\\ ')}`;
  return `${top}${add.length ? `${add.join('\n')}\n` : ''}${EXCLUDE_NOW}\n${kindLines().join('\n')}\n${now.map(line).join('\n')}${now.length ? '\n' : ''}`;
}

/**
 * keptKind as git's exclude lines: everything left out, then folders, text and code files and the specialists' folders
 * taken back in, then hidden files and folders out again, and what is always left out once more (git takes the last
 * line that matches a path, so "!*\/" must not take node_modules back in).
 */
const kindLines = (): string[] => ['*', '!*/', ...[...TEXT_EXT].map(e => `!*${e}`), `!**/${SPECIALISTS}/**`, '.*', ...excludeAlways()];

async function writeExclude(dir: string, now: string[]): Promise<void> {
  const file = join(dir, 'info', 'exclude');
  const old = await readFile(file, 'utf8').catch(() => null);
  const text = excludeText(old, now);
  if (text === old) return;
  await mkdir(join(dir, 'info'), { recursive: true });
  await writeFile(file, text);
}

const exists = (p: string) => lstat(p).then(() => true, () => false);

/** Said when git packed the history (git gc): TOMLIN reads loose objects only, so it keeps no save point over it. */
export const PACKED_WHY = 'This history was packed by git (git gc, or a git program did it), and TOMLIN cannot read a packed history yet, so it keeps no save points here and changes nothing in it. Your earlier save points are safe in git.';

/** Whether git packed the history: a pack file, or the branch kept only in packed-refs. */
async function packed(dir: string): Promise<boolean> {
  const packs = await readdir(join(dir, 'objects', 'pack')).catch(() => [] as string[]);
  if (packs.some(n => n.endsWith('.pack'))) return true;
  return (await exists(join(dir, 'packed-refs'))) && !(await exists(join(dir, 'refs', 'heads', 'main')));
}

/** Said for a folder with a git history that is not TOMLIN's. */
const OWN_WHY = 'This folder has its own git history, so TOMLIN keeps no save points in it.';

/**
 * The folder of the person's own git repository that `root` is inside: the nearest folder above it (up to the top of
 * the drive) with a .git folder, or a .git file (a worktree or a submodule). '' when there is none. A .git TOMLIN made
 * (it has the MARK file) is the save points of a project folder around this one, not the person's git: it is passed
 * over, so a project folder inside another one keeps its own save points as before. Looked up by the folder's path as
 * given and, where a link or junction leads elsewhere, by where it really is. Each step is one folder shorter, so it ends.
 */
export async function gitAbove(root: string): Promise<string> {
  const starts = [resolve(root)];
  const real = await realpath(root).catch(() => '');
  if (real && real !== starts[0]) starts.push(real);
  for (const start of starts) {
    for (let at = start, up = dirname(at); up !== at; at = up, up = dirname(at)) {
      const s = await lstat(join(up, '.git')).catch(() => null);
      if (!s || (s.isDirectory() && (await exists(join(up, '.git', MARK))))) continue;
      return up;
    }
  }
  return '';
}

/** The folder a path really is (links, junctions, short names and a subst drive followed), for comparing two folders. */
async function realFolder(path: string): Promise<string> {
  const real = await realpath(path).catch(() => resolve(path));
  const plain = real.replace(/[\\/]+$/, '') || real;
  return process.platform === 'win32' ? plain.toLowerCase() : plain;
}

/** Whether two paths are the same folder once links and spellings are followed (files audit F6: the guard compared two strings). */
export async function sameFolder(a: string, b: string): Promise<boolean> {
  return (await realFolder(a)) === (await realFolder(b));
}

/** The workspace folder, for placeWhy (set by the server: src/server/core.ts). None in the tests unless they set one. */
let workspaceOf: (() => Promise<string>) | null = null;
export const setWorkspaceOf = (fn: (() => Promise<string>) | null): void => {
  workspaceOf = fn;
};

/**
 * Why no save points go in this folder because of where it is ('' when they may): the top of a drive, the workspace
 * itself, or a folder that holds the workspace (a project in an existing folder above it, Documents say): its history
 * would hold every chat's folder and every project (files audit F6).
 */
async function placeWhy(root: string): Promise<string> {
  const at = await realFolder(root);
  if (dirname(resolve(root)) === resolve(root) || /^[a-z]:$/i.test(at) || at === '/') return 'This folder is the top of a drive, so TOMLIN keeps no save points in it: they would copy the whole drive.';
  const ws = workspaceOf ? await workspaceOf().then(realFolder, () => '') : '';
  if (!ws) return '';
  if (ws === at) return 'This folder is the top of the workspace, so TOMLIN keeps no save points in it: they would hold every other project too.';
  if (ws.startsWith(`${at}${at.endsWith(sep) ? '' : sep}`)) return 'This folder holds the whole workspace, so TOMLIN keeps no save points in it: they would hold every chat\'s folder and every project too.';
  return '';
}

/**
 * Why TOMLIN writes no history in this folder ('' when it may, as far as git goes): it has its own git, or it is inside
 * the person's git repository. A history TOMLIN made in such a folder before this was looked for is left as it is (never
 * deleted, never trimmed) and can still be read (Recent changes, What changed), but takes no new save point, no put back
 * and no on or off: nothing more of TOMLIN's is written inside the person's repository.
 */
export async function noPointsWhy(root: string): Promise<string> {
  const where = await placeWhy(root);
  if (where) return where;
  const mine = await exists(join(root, '.git'));
  if (mine && (await historyOf(root)) === 'own') return OWN_WHY;
  const above = await gitAbove(root);
  if (!above) return '';
  return `This folder is inside a git repository (${above}), so TOMLIN keeps no save points in it.${mine ? ' The save points made here before are kept, and What changed still shows them.' : ''}`;
}

/**
 * What the folder's history is: none yet, TOMLIN's own, TOMLIN's turned off, TOMLIN's but packed by git (read only:
 * never written over), or the person's own git (never written): a .git in the folder that TOMLIN did not make, or none
 * in it and the folder is inside the person's git repository (gitAbove). A history of TOMLIN's inside such a repository
 * is still told as TOMLIN's, so it can be read; what writes asks noPointsWhy first.
 */
export async function historyOf(root: string): Promise<'none' | 'ours' | 'off' | 'packed' | 'own'> {
  const dir = join(root, '.git');
  const s = await lstat(dir).catch(() => null);
  if (!s) return (await gitAbove(root)) ? 'own' : 'none';
  // A .git file (a worktree or submodule) or a link: someone else's.
  if (!s.isDirectory() || s.isSymbolicLink()) return 'own';
  if (!(await exists(join(dir, MARK)))) return 'own';
  if (await packed(dir)) return 'packed';
  return (await exists(join(dir, OFF))) ? 'off' : 'ours';
}

/** A history made before gc.auto 0 was written gets it now, so git never packs it later. */
async function keepUnpacked(dir: string): Promise<void> {
  const file = join(dir, 'config');
  const text = await readFile(file, 'utf8').catch(() => null);
  if (text !== null && !/^\s*auto\s*=\s*0\s*$/m.test(text)) await writeFile(file, `${text.replace(/\n?$/, '\n')}[gc]\n\tauto = 0\n`);
}

/** Turns save points off (or on again) for a folder whose history is TOMLIN's. False for the person's own git. */
export async function setOff(root: string, off: boolean): Promise<boolean> {
  const was = await historyOf(root);
  // noPointsWhy: inside the person's git, or a drive's top, the workspace or a folder holding it (no .git made there).
  if (was === 'own' || was === 'packed' || (await noPointsWhy(root))) return false;
  const dir = join(root, '.git');
  if (was === 'none') await startHistory(dir);
  if (off) await writeFile(join(dir, OFF), 'Save points are off for this folder. Delete this file, or turn them on in TOMLIN, to keep them again.\n');
  else await rm(join(dir, OFF), { force: true });
  return true;
}

async function startHistory(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  // The config first: initRepo writes a bare one only when there is none, and this folder has its files beside it.
  if (!(await exists(join(dir, 'config')))) await writeFile(join(dir, 'config'), CONFIG);
  await initRepo(dir);
  await mkdir(join(dir, 'info'), { recursive: true });
  if (!(await exists(join(dir, 'info', 'exclude')))) await writeFile(join(dir, 'info', 'exclude'), excludeText(null, []));
  await writeFile(join(dir, 'description'), 'Save points kept by TOMLIN.\n');
  await writeFile(join(dir, MARK), 'This history is kept by TOMLIN: a save point after each answer that changed files here.\n');
}

// ---- The folder's own .gitignore, in its plain forms ----

/** A test for paths the folder's .gitignore leaves out. Plain forms only: names, *.ext, folder/, /from/the/top. A "!" line is not read. */
export function ignoreTest(text: string): (path: string, isDir: boolean) => boolean {
  const rules: { re: RegExp; dirOnly: boolean; anchored: boolean }[] = [];
  for (let line of text.split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    const dirOnly = line.endsWith('/');
    if (dirOnly) line = line.slice(0, -1);
    const anchored = line.includes('/');
    line = line.replace(/^\//, '');
    if (!line) continue;
    const body = line.split('**').map(part => part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')).join('.*');
    rules.push({ re: new RegExp(`^${body}$`, 'i'), dirOnly, anchored });
  }
  return (path, isDir) => rules.some(r => (!r.dirOnly || isDir) && (r.anchored ? r.re.test(path) : r.re.test(path.slice(path.lastIndexOf('/') + 1))));
}

// ---- The files a save point keeps ----

export interface KeptFile { path: string; full: string; bytes: number; mtimeMs: number; ctimeMs: number }

/**
 * The files a save point keeps, sorted by path as git sorts them, and those left out for their size. `tracked`: the
 * files in the last save point; one the folder's .gitignore names later is kept all the same, as git keeps a file it
 * already tracks (else its newer text was in no save point, and Put back wrote the old one over it: audit P0-1).
 */
export async function filesToKeep(root: string, tracked: Set<string> = new Set()): Promise<{ files: KeptFile[]; left: string[]; own: string[]; more: boolean; capped: string[]; withheld: string[] }> {
  const ignored = ignoreTest(await readFile(join(root, '.gitignore'), 'utf8').catch(() => ''));
  const files: KeptFile[] = [];
  const left: string[] = [];
  /** Folders with a history of their own, left to it. */
  const own: string[] = [];
  /** Key files by their name (KEY_FILE): left out, and named to git so `git status` stays clean. */
  const withheld: string[] = [];
  let more = false;
  let total = 0;
  const walk = async (dir: string, rel: string): Promise<void> => {
    const names = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const n of names) {
      if (files.length >= MAX_FILES) return void (more = true);
      const path = rel ? `${rel}/${n.name}` : n.name;
      if (/[\u0000-\u001f\\]/.test(n.name)) continue;
      if (n.isDirectory()) {
        // A folder with a history of its own (another project's save points, or the person's own git) is its own.
        // One .gitignore names is still read for the files kept in a save point before (as git keeps a tracked file).
        // A hidden folder (.ssh, .private, .git) is never kept (F5).
        const under = `${path}/`;
        if (n.name.startsWith('.') || SKIP_DIRS.has(n.name.toLowerCase()) || (ignored(path, true) && ![...tracked].some(p => p.startsWith(under)))) continue;
        if (await exists(join(dir, n.name, '.git'))) own.push(path);
        else await walk(join(dir, n.name), path);
      } else if (n.isFile() && !SKIP_FILE.test(n.name) && !keptKind(path)) {
        if (!path.split('/').some(p => p.startsWith('.')) && KEY_FILE.test(n.name)) withheld.push(path);
      } else if (n.isFile() && !SKIP_FILE.test(n.name) && (!ignored(path, false) || tracked.has(path))) {
        const s = await stat(join(dir, n.name)).catch(() => null);
        if (!s) continue;
        if (s.size > MAX_FILE_BYTES) left.push(path);
        else {
          total += s.size;
          files.push({ path, full: join(dir, n.name), bytes: s.size, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs });
        }
      }
    }
  };
  await walk(root, '');
  // Past the most a save point keeps: the biggest go first, named in `capped` (a file the same size: by its path).
  const capped: string[] = [];
  if (total > MAX_TOTAL_BYTES) {
    const bySize = [...files].sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
    const out = new Set<string>();
    for (const f of bySize) {
      if (total <= MAX_TOTAL_BYTES) break;
      out.add(f.path);
      capped.push(f.path);
      total -= f.bytes;
    }
    files.splice(0, files.length, ...files.filter(f => !out.has(f.path)));
  }
  files.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)));
  return { files, left, own, more, capped, withheld };
}

// ---- Git's index, so `git status` in the folder says nothing changed ----

interface IndexRow { path: string; id: string; bytes: number; mtimeMs: number }

/** The rows of an index this module wrote (version 2): path, id, size and time. Empty when there is none or it cannot be read. */
export async function readIndex(dir: string): Promise<Map<string, IndexRow>> {
  const out = new Map<string, IndexRow>();
  const buf = await readFile(join(dir, 'index')).catch(() => null);
  if (!buf || buf.length < 12 || buf.toString('latin1', 0, 4) !== 'DIRC' || buf.readUInt32BE(4) !== 2) return out;
  const count = buf.readUInt32BE(8);
  let at = 12;
  for (let i = 0; i < count && at + 62 <= buf.length; i++) {
    const mtimeMs = buf.readUInt32BE(at + 8) * 1000 + Math.floor(buf.readUInt32BE(at + 12) / 1e6);
    const bytes = buf.readUInt32BE(at + 36);
    const id = buf.toString('hex', at + 40, at + 60);
    const nul = buf.indexOf(0, at + 62);
    if (nul < 0) break;
    const path = buf.toString('utf8', at + 62, nul);
    out.set(path, { path, id, bytes, mtimeMs });
    at += Math.ceil((62 + (nul - at - 62) + 1) / 8) * 8;
  }
  return out;
}

/** Writes git's index (version 2) for these files, whole or not at all. Times and sizes are the files' own. */
export async function writeIndex(dir: string, rows: (KeptFile & { id: string })[]): Promise<void> {
  const parts: Buffer[] = [];
  const head = Buffer.alloc(12);
  head.write('DIRC', 0, 'latin1');
  head.writeUInt32BE(2, 4);
  head.writeUInt32BE(rows.length, 8);
  parts.push(head);
  const secs = (ms: number) => Math.floor(ms / 1000) >>> 0;
  const nanos = (ms: number) => Math.floor((ms - Math.floor(ms / 1000) * 1000) * 1e6) >>> 0;
  for (const r of rows) {
    const name = Buffer.from(r.path);
    const len = Math.ceil((62 + name.length + 1) / 8) * 8;
    const e = Buffer.alloc(len);
    e.writeUInt32BE(secs(r.ctimeMs), 0);
    e.writeUInt32BE(nanos(r.ctimeMs), 4);
    e.writeUInt32BE(secs(r.mtimeMs), 8);
    e.writeUInt32BE(nanos(r.mtimeMs), 12);
    // dev, ino: 0 (Git for Windows keeps none); mode: a plain file; uid, gid: 0.
    e.writeUInt32BE(0o100644, 24);
    e.writeUInt32BE(r.bytes >>> 0, 36);
    Buffer.from(r.id, 'hex').copy(e, 40);
    e.writeUInt16BE(Math.min(name.length, 0xfff), 60);
    name.copy(e, 62);
    parts.push(e);
  }
  const body = Buffer.concat(parts);
  const sum = createHash('sha1').update(body).digest();
  const tmp = join(dir, `index.${process.pid}.tmp`);
  await writeFile(tmp, Buffer.concat([body, sum]));
  await rename(tmp, join(dir, 'index'));
}

// ---- A save point ----

export interface Saved {
  /** A commit was made (false: nothing changed since the last one, or the folder is not TOMLIN's to write). */
  made: boolean;
  /** Why none was made, in words ('' when one was, or nothing had changed). */
  why: string;
  /** This was the folder's first save point: its history started now (said once, under the answer). */
  started: boolean;
  /** The commit (the newest one when nothing changed). */
  id?: string;
  /** Files in it, and the paths changed since the one before (new, changed or gone). */
  files: number;
  changed: string[];
  /** Left out for their size (over MAX_FILE_BYTES). */
  left: string[];
  /** Left out so the save point stays under MAX_TOTAL_BYTES: the biggest files. */
  capped: string[];
  /** Left out as key files by their name, or as text that holds a key or a password. */
  withheld: string[];
  /** Could not be read (open in another program): their last kept text is in this save point. */
  busy: string[];
  /**
   * Could not be read for another reason (the disk full, access refused, gone while it was read), each with that reason
   * in words: their last kept text is in this save point. Never said as "open in another program" (files audit F13).
   */
  unread: string[];
}

/**
 * Makes a save point of the folder `root`: every file it keeps, as a commit on its own history, named `message`.
 * Never writes into a folder with its own git, nor one whose save points are off. Runs one at a time per folder.
 */
export function savePoint(root: string, message: string | ((changed: string[]) => string), now = Date.now()): Promise<Saved> {
  const dir = join(root, '.git');
  return inRepoTurn(`${dir}#savepoint`, async (): Promise<Saved> => {
    const none = (why: string): Saved => ({ made: false, why, started: false, files: 0, changed: [], left: [], capped: [], withheld: [], busy: [], unread: [] });
    const was = await historyOf(root);
    const stop = await noPointsWhy(root);
    if (stop) return none(stop);
    if (was === 'packed') return none(PACKED_WHY);
    if (was === 'off') return none('Save points are off for this folder.');
    const tooMany = (w: { more: boolean }) => (w.more ? `This folder has more than ${MAX_FILES.toLocaleString('en-GB')} files, so TOMLIN keeps no save points in it.` : '');
    // A new history: the folder is walked first, so one too big to keep is left with no .git at all (files audit F6).
    const lookedFirst = Date.now();
    const first = was === 'none' ? await filesToKeep(root) : null;
    if (first && tooMany(first)) return none(tooMany(first));
    if (was === 'none') await startHistory(dir);
    else await keepUnpacked(dir);
    // The last save point first: its files stay kept even if .gitignore names them now.
    const before = await mendedHead(dir);
    const old = new Map<string, string>();
    if (before) for (const e of await listTree(dir, (await readCommit(dir, before)).tree).catch(() => [] as Entry[])) old.set(e.path, e.id);
    const looked = first ? lookedFirst : Date.now();
    const { files, left, own, more, capped, withheld } = first ?? (await filesToKeep(root, new Set(old.keys())));
    if (tooMany({ more })) return none(tooMany({ more }));
    // A file unchanged since the last save point (same size and time) is not read again, and its kept object is read in
    // full at most once a day (storeBlobFile `unchanged`); a put back checks every object it writes out.
    const known = await readIndex(dir);
    const rows: (KeptFile & { id: string })[] = [];
    // Open in another program (Windows will not let it be read): its last kept text stays in this save point, and the
    // index says "look again" (time 0), so git shows it changed. One locked file no longer stops the whole save point.
    const busy: string[] = [];
    const unread: string[] = [];
    /** Text that looks like it holds a key or a password (as read_file withholds it): never copied into the history (F5). */
    const secret: string[] = [];
    for (const f of files) {
      const k = known.get(f.path);
      let id = k && k.bytes === f.bytes && k.mtimeMs === Math.floor(f.mtimeMs) ? k.id : '';
      if (!id && f.bytes <= DIFF_MAX_BYTES && TEXT_EXT.has(extname(f.path).toLowerCase())) {
        const text = await readFile(f.full, 'utf8').catch(() => null);
        if (text !== null && looksSecret(text)) {
          secret.push(f.path);
          continue;
        }
      }
      try {
        const unchanged = !!id;
        if (!id) id = (await blobIdOfFile(f.full)).id;
        // Stored as read; a file changed between the two reads is read again at the next save point.
        if (!(await storeBlobFile(dir, f.full, id, unchanged))) {
          id = (await blobIdOfFile(f.full)).id;
          if (!(await storeBlobFile(dir, f.full, id))) throw new Error('it changed while it was read');
        }
        // Changed moments before this look (or dated ahead): written again at once with the same size, it would carry
        // the same file time (Windows stamps files by a clock that ticks every 1 to 16 ms, some USB drives every 2 s),
        // and the next save point would take it for unchanged. So its time is not kept: it is read again next time.
        rows.push(f.mtimeMs > looked - FRESH_MS ? { ...f, id, mtimeMs: 0, ctimeMs: 0 } : { ...f, id });
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code ?? '';
        if (code === 'EBUSY' || code === 'EPERM') busy.push(f.path);
        else unread.push(`${f.path} (${readFault(e)})`);
        const was = old.get(f.path);
        if (was) rows.push({ ...f, id: was, mtimeMs: 0, ctimeMs: 0 });
      }
    }
    const entries: Entry[] = rows.map(r => ({ path: r.path, id: r.id }));
    const kept = new Set(rows.map(r => r.path));
    const changed = [...entries.filter(e => old.get(e.path) !== e.id).map(e => e.path), ...[...old.keys()].filter(p => !kept.has(p))];
    const c = await commitFiles(dir, entries, typeof message === 'function' ? message(changed) : message, now);
    await writeIndex(dir, rows);
    // git is told what was left out, so `git status` shows nothing of it (audit 4 Dec 2026, P2-1). Never a fault of the save point.
    await writeExclude(dir, [...left, ...capped, ...secret, ...withheld, ...own.map(p => `${p}/`)]).catch(notSaved('savepoint', 'exclude'));
    return { made: !c.same, why: '', started: was === 'none', id: c.id, files: rows.length, changed: c.same ? [] : changed, left, capped, withheld: [...withheld, ...secret].sort(), busy, unread };
  });
}

/**
 * Save points are kept 3 days at most, the same rule as a finished answer a linked PC keeps for this PC (src/outbox.ts).
 * The newest one is always kept, however old: it is the folder as it is now, the start for the next What changed.
 */
export const KEEP_MS = 3 * 86_400_000;
/** Said for the oldest save point kept once older ones went: what it changed is not known any more. */
export const CUT_WHY = 'What this save point changed is not known any more: the one before it was older than 3 days and has gone (save points are kept 3 days). Newer ones can still be put back.';
/** Whether the save points before `id` were let go (trimSavePoints): it is the oldest kept, with nothing to compare. */
const isCut = async (dir: string, id: string): Promise<boolean> => (await shallowOf(dir)).has(id);

/**
 * Lets go of save points older than KEEP_MS in a history TOMLIN keeps (never the person's own git, never a packed one),
 * with src/gitstore.ts trimRepo: git's own "shallow" file marks the cut first, then what no kept save point needs is
 * deleted. Gives how many save points went. Never throws.
 */
export async function trimSavePoints(root: string, now = Date.now()): Promise<number> {
  try {
    const state = await historyOf(root);
    if ((state !== 'ours' && state !== 'off') || (await gitAbove(root))) return 0;
    const dir = join(root, '.git');
    const log = await logOf(dir, 100_000, true);
    if (!log.length) return 0;
    // Judged by a clock that cannot have jumped ahead (src/clockguard.ts): one look with the clock a year ahead let go of
    // every save point but the newest, for good.
    const sure = clock.judgeNow(now);
    const recent = log.filter(c => sure - c.at <= KEEP_MS);
    const oldest = recent.length ? recent[recent.length - 1] : log[0];
    if (oldest.id === log[log.length - 1].id) return 0;
    return (await trimRepo(dir, { keep: log.length, oldest: oldest.id, now: sure })).commits;
  } catch {
    return 0;
  }
}

/**
 * The save point after an answer that saved files in a project folder, said under the answer only when there is
 * something to say: the history started now (once per folder), files left out for their size, or a fault. Never throws.
 * `how`: the answer was a Continue or a handoff (said in the save point's name).
 */
export function afterAnswer(root: string, person: string, chat: string, saved: string[], how: AnswerHow = ''): Promise<{ said: string; id: string; none?: string }> {
  return afterSaved(root, files => savePointName(person, chat, files, how), saved, 'answer');
}

/**
 * The save point after a project's step saved its files in the project folder ("Job 'Site', step 2: 4 files"), so a
 * step's files are not taken for the next answer's work. The same rules as afterAnswer (off, the person's own git, a
 * packed history: none). Never throws.
 */
export function afterStep(root: string, job: string, step: number, saved: string[]): Promise<{ said: string; id: string; none?: string }> {
  return afterSaved(root, files => stepPointName(job, step, files), saved, 'step');
}

/** afterAnswer and afterStep: the save point named by `name` (given how many files were saved), and what to say of it. */
async function afterSaved(root: string, name: (files: number) => string, saved: string[], what: 'answer' | 'step'): Promise<{ said: string; id: string; none?: string }> {
  try {
    // The answer's own files by name; anything else changed since the last save point (by hand, another program, a
    // time save points were off) is named on its own line, so it is not taken for this answer's work (audit P1-1).
    const mine = new Set(saved.map(p => p.replace(/\\/g, '/').replace(/^\.\//, '')));
    const s = await savePoint(root, changed => {
      const others = changed.filter(p => !mine.has(p));
      const head = name(mine.size);
      return others.length ? `${head}\n\nAlso changed since the last save point, not by this ${what}: ${others.slice(0, 20).join(', ')}${others.length > 20 ? ` and ${others.length - 20} more` : ''}.` : head;
    });
    // No save point here, and so no What changed under the answer: why, for the chat to say once (noPointSaid).
    if (s.made) await trimSavePoints(root);
    if (!s.made && s.why && s.why !== PACKED_WHY) return { said: '', id: '', none: s.why };
    // A file left out for its size is said the first time only, not under every answer while it is there (P2-8).
    const saidFile = join(root, '.git', LEFT_SAID);
    const saidBefore = new Set((await readFile(saidFile, 'utf8').catch(() => '')).split('\n').filter(Boolean));
    // The same for the files left out to stay under the cap and the key files left out (files round 2): once each.
    const outNow = [...s.left, ...s.capped, ...s.withheld];
    const fresh = (l: string[]) => (s.made || s.started ? l.filter(p => !saidBefore.has(p)) : []);
    const [big, cut, keys] = [fresh(s.left), fresh(s.capped), fresh(s.withheld)];
    if (s.made || s.started) {
      if (outNow.length && (big.length || cut.length || keys.length || saidBefore.size !== outNow.length)) await writeFile(saidFile, `${outNow.join('\n')}\n`).catch(notSaved('savepoint', saidFile));
      else if (!outNow.length && saidBefore.size) await rm(saidFile, { force: true }).catch(() => undefined);
    }
    const few = (l: string[]) => `${l.slice(0, 3).join(', ')}${l.length > 3 ? ` and ${l.length - 3} more` : ''}`;
    const left = (big.length ? ` Left out of it for their size (over ${MAX_FILE_BYTES / 2 ** 20} MB): ${few(big)}.` : '')
      + (cut.length ? ` Left out of it so it stays under ${MAX_TOTAL_BYTES / 2 ** 20} MB (the biggest files): ${few(cut)}.` : '')
      + (keys.length ? ` Left out of it as files of keys or passwords: ${few(keys)}.` : '')
      + (s.busy.length ? ` Open in another program, so their last saved text is kept instead: ${s.busy.slice(0, 3).join(', ')}${s.busy.length > 3 ? ` and ${s.busy.length - 3} more` : ''}.` : '')
      + (s.unread.length ? ` Could not be read, so their last saved text is kept instead: ${s.unread.slice(0, 3).join(', ')}${s.unread.length > 3 ? ` and ${s.unread.length - 3} more` : ''}.` : '');
    if (!s.made && s.why && s.why === PACKED_WHY) return { said: s.why, id: '' };
    // The answer's own save point (What changed under it): only when this answer made one.
    const id = s.made && s.id ? s.id : '';
    if (s.started) return { said: `TOMLIN keeps a history of this project's files from now on (a hidden .git folder in it), with a save point after each answer that changes them, so a change can be put back. It keeps the text and code files and the specialists' work, never the folder's other files (photos, PDFs, videos), hidden files or files of keys and passwords.${left}`, id };
    return { said: s.made ? left.trim() : '', id };
  } catch (e) {
    return { said: `No save point was kept for this ${what} (${((e as Error).message || String(e)).split('\n')[0].slice(0, 160)}).`, id: '' };
  }
}

/** Why a file could not be read, in words (files audit F13). */
function readFault(e: unknown): string {
  const code = (e as NodeJS.ErrnoException).code ?? '';
  const words: Record<string, string> = { ENOSPC: 'the disk is full', EACCES: 'Windows refused access to it', ENOENT: 'it went while it was read', EIO: 'the disk could not read it', EMFILE: 'too many files open' };
  return words[code] ?? (((e as Error).message || String(e)).split('\n')[0].replace(/^E[A-Z]+:\s*/, '').slice(0, 80) || 'it could not be read');
}

/** In a .git TOMLIN made: the files left out for their size that an answer has been told of already (one a line). */
const LEFT_SAID = 'tomlin-left-said';

const toldNone = new Set<string>();
/**
 * Under an answer that saved files but got no save point (save points off, or the folder has its own git): why there is
 * no What changed, said once in a chat ('' after that) until TOMLIN starts again. `why`: afterAnswer's `none`.
 */
export function noPointSaid(chatId: string, why: string): string {
  const key = `${chatId}\n${why}`;
  if (!why || toldNone.has(key)) return '';
  if (toldNone.size > 2000) toldNone.clear();
  toldNone.add(key);
  return `No What changed under this answer. ${why}${/are off/.test(why) ? ' Keep save points, on the project\'s page, turns them on again.' : ''}`;
}

// ---- What changed (PLAN F16 step 2): read only ----

/** One line of a file's change: kept as it was (' '), new ('+'), gone ('-'), or a run of unchanged lines not shown ('…'). */
export interface DiffLine { kind: ' ' | '+' | '-' | '…'; text: string }

/** Lines compared one by one up to this many cells (old lines × new lines, after the same start and end are set aside). */
const DIFF_CELLS = 4_000_000;
/** Unchanged lines shown around a change. */
const CONTEXT = 3;

/**
 * The lines of `before` and `after` as kept, new and gone, with long unchanged runs folded to "… N unchanged lines".
 * The same start and end are set aside first; the middle is compared by longest common lines when it is small enough,
 * and otherwise shown as all gone then all new (still right, only less exact).
 */
export function diffLines(before: string, after: string): DiffLine[] {
  // A text's lines: the line break at the end closes the last line, it does not start an empty one. Each side on its
  // own, so a file with no line break at the end shows no line that is not there (audit 4 Dec 2026, P2-2).
  const linesOf = (t: string) => {
    const l = t.replace(/\r\n/g, '\n').split('\n');
    if (l.at(-1) === '') l.pop();
    return l;
  };
  const a = linesOf(before);
  const b = linesOf(after);
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const am = a.slice(s, a.length - e);
  const bm = b.slice(s, b.length - e);
  const mid: DiffLine[] = [];
  if (am.length * bm.length <= DIFF_CELLS) {
    // Longest common lines, from the end, then walked from the start.
    const w = bm.length + 1;
    const L = new Uint32Array((am.length + 1) * w);
    for (let i = am.length - 1; i >= 0; i--) for (let j = bm.length - 1; j >= 0; j--) L[i * w + j] = am[i] === bm[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
    let i = 0;
    let j = 0;
    while (i < am.length || j < bm.length) {
      if (i < am.length && j < bm.length && am[i] === bm[j]) mid.push({ kind: ' ', text: am[i++] }), j++;
      // A gone line before a new one, when either keeps as many lines in common.
      else if (i < am.length && (j >= bm.length || L[(i + 1) * w + j] >= L[i * w + j + 1])) mid.push({ kind: '-', text: am[i++] });
      else mid.push({ kind: '+', text: bm[j++] });
    }
  } else {
    for (const t of am) mid.push({ kind: '-', text: t });
    for (const t of bm) mid.push({ kind: '+', text: t });
  }
  const all: DiffLine[] = [...a.slice(0, s).map(text => ({ kind: ' ' as const, text })), ...mid, ...a.slice(a.length - e).map(text => ({ kind: ' ' as const, text }))];
  // Fold unchanged runs: CONTEXT lines kept next to each change.
  const out: DiffLine[] = [];
  for (let k = 0; k < all.length;) {
    if (all[k].kind !== ' ') {
      out.push(all[k++]);
      continue;
    }
    let end = k;
    while (end < all.length && all[end].kind === ' ') end++;
    const keepHead = k === 0 ? 0 : CONTEXT;
    const keepTail = end === all.length ? 0 : CONTEXT;
    if (end - k > keepHead + keepTail + 1) {
      out.push(...all.slice(k, k + keepHead), { kind: '…', text: `${end - k - keepHead - keepTail} unchanged lines` }, ...all.slice(end - keepTail, end));
    } else out.push(...all.slice(k, end));
    k = end;
  }
  return out;
}

/** A file shown line by line up to this size; a bigger one, or one that is not text, is named only. */
export const DIFF_MAX_BYTES = 1024 * 1024;

export interface FileChange {
  path: string;
  /** 'left': not in this save point, but still in the folder and in none since (too big now, or left out): not removed. */
  kind: 'new' | 'changed' | 'gone' | 'left';
  /** Its lines, when it is text and not too big. */
  lines?: DiffLine[];
  /** Why there are no lines ('' when there are). */
  why: string;
}

export interface Change {
  id: string;
  at: number;
  message: string;
  /** The save point before it, or null for the first one (every file then is new). */
  parent: string | null;
  /** An answer's save point (true), or one of the person's own: a put back, or the files as they were before one. */
  answer: boolean;
  files: FileChange[];
}

/**
 * Whether a save point's name is an answer's ("Rosa, chat 'Blog': 2 files", a Continue or a handoff too), not a put
 * back's ("You: put back …") nor a project step's ("Job 'Site', step 2: 4 files"): those are "that save point".
 */
export function isAnswerPoint(message: string): boolean {
  if (/^[^,':\n]{1,60}: (?:put back |the files as they were before putting back)/.test(message)) return false;
  const head = message.split('\n')[0];
  // A person named like a job ("Job 'x', chat 'Blog': 1 file") is still an answer: the chat form is looked for first.
  if (/, chat '.*'(?: \((?:Continue|handoff)\))?: \d+ files?$/.test(head)) return true;
  return !/^Job '.*', step \d+: \d+ files?$/.test(head);
}

const isText = (buf: Buffer) => !buf.subarray(0, 8000).includes(0);

/**
 * The most lines What changed sends for one file, and for one save point in all: a first save point of 309 files sent
 * every line of each, 17 MB in one answer for the page to draw (stress test FILES-S23, 5 Dec 2026). The rest is named.
 */
export const LINES_PER_FILE = 2000;
export const LINES_PER_POINT = 20_000;

/** What save point `id` changed against the one before it: each file new, changed or gone, line by line where it can be (up to the caps above). */
export async function changesAt(root: string, id: string, caps: { file?: number; point?: number } = {}): Promise<Change> {
  const perFile = caps.file ?? LINES_PER_FILE;
  const perPoint = caps.point ?? LINES_PER_POINT;
  let left = perPoint;
  const dir = join(root, '.git');
  const state = await historyOf(root);
  if (state === 'none') throw new Error('This folder has no save points yet.');
  if (state === 'own') throw new Error('This folder has its own git history, so TOMLIN shows no save points in it: use your own git tools.');
  if (state === 'packed') throw new Error(PACKED_WHY);
  const { readObject, blobSize } = await import('./gitstore.ts');
  const stillThere = await stillInFolder(root);
  const c = await readCommit(dir, id);
  if (await isCut(dir, c.id)) throw new Error(CUT_WHY);
  const now = new Map((await listTree(dir, c.tree)).map(e => [e.path, e.id]));
  const was = new Map(c.parent ? (await listTree(dir, (await readCommit(dir, c.parent)).tree).catch(() => [] as Entry[])).map(e => [e.path, e.id]) : []);
  const text = async (blob: string | undefined): Promise<string | null | false> => {
    if (!blob) return '';
    if ((await blobSize(dir, blob)) > DIFF_MAX_BYTES) return null;
    const { content } = await readObject(dir, blob);
    return isText(content) ? content.toString('utf8') : false;
  };
  const files: FileChange[] = [];
  const paths = [...new Set([...now.keys(), ...was.keys()])].filter(p => now.get(p) !== was.get(p)).sort();
  for (const path of paths) {
    if (!safePath(path)) {
      files.push({ path: path.slice(0, 120), kind: 'changed', why: 'Not a name a file in this folder can have: it is not shown, and Put back never writes it.' });
      continue;
    }
    const kind = !was.has(path) ? 'new' : !now.has(path) ? (await stillThere(path) ? 'left' : 'gone') : 'changed';
    if (kind === 'left') {
      files.push({ path, kind, why: 'Still in the folder, but no longer kept in save points (over 50 MB now, or left out): Put back leaves it as it is.' });
      continue;
    }
    const [before, after] = [await text(was.get(path)), await text(now.get(path))];
    if (before === null || after === null) files.push({ path, kind, why: `Over ${DIFF_MAX_BYTES / 2 ** 20} MB: not shown line by line.` });
    else if (before === false || after === false) files.push({ path, kind, why: 'Not a text file: not shown line by line.' });
    else if (left <= 0) files.push({ path, kind, why: `Not shown line by line: this save point changed more than ${perPoint.toLocaleString('en-GB')} lines, so only the files before it in the list are.` });
    else {
      let lines = diffLines(before, after);
      const cap = Math.min(perFile, left);
      // The count of the rest takes the last place, so a file never sends more than the cap.
      if (lines.length > cap) lines = [...lines.slice(0, cap - 1), { kind: '…', text: `${(lines.length - cap + 1).toLocaleString('en-GB')} more lines, not shown` }];
      left -= lines.length;
      if (lines.some(l => l.kind === '+' || l.kind === '-')) files.push({ path, kind, lines, why: '' });
      else files.push({ path, kind, why: kind === 'changed' ? 'Only its line breaks changed (at the end of lines, or of the file): every line reads the same.' : 'An empty file.' });
    }
  }
  return { id: c.id, at: c.at, message: c.message, parent: c.parent, answer: isAnswerPoint(c.message), files };
}

/**
 * Whether a path is in the folder now but in no save point from here on: in the newest save point it is not, yet the
 * file is there (grown past 50 MB, or left out). Such a file is never "removed", and Put back never writes over it.
 */
async function stillInFolder(root: string): Promise<(path: string) => Promise<boolean>> {
  const dir = join(root, '.git');
  const head = await mendedHead(dir);
  const kept = new Set(head ? (await listTree(dir, (await readCommit(dir, head)).tree).catch(() => [] as Entry[])).map(e => e.path) : []);
  return async path => !kept.has(path) && (await lstat(join(root, ...path.split('/'))).then(s => s.isFile(), () => false));
}

// ---- Put back (PLAN F16 step 4) ----

/**
 * Puts the files save point `id` changed (all of them, or only `only`) back as they were in the save point before it:
 * a changed or removed file gets its earlier text again, a file it made new is taken away. Undoable both ways: a save
 * point of the folder as it is now is made first (so nothing changed since, even by hand, is lost), and another after,
 * named for the put back. Only in a history TOMLIN keeps and has on.
 * Never written over (audit 4 Dec 2026): a file the save point before could not keep (over 50 MB, left out), as its
 * newer text would be in no save point; a folder where a file was. A write that fails (the file open elsewhere) is said
 * by name and the rest go on; the save point after is made all the same. Put backs of one folder run one at a time.
 */
/**
 * Whether `dir` (or, when it is not there yet, the nearest folder above it that is) is truly inside `realRoot` once
 * every link and junction on the way is followed. False when it leads elsewhere, or cannot be read.
 */
async function insideReal(realRoot: string, dir: string): Promise<boolean> {
  for (let at = dir; ; ) {
    const real = await realpath(at).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : false));
    if (real === false) return false;
    if (real !== null) {
      const fold = (s: string) => (process.platform === 'win32' ? s.toLowerCase() : s);
      const r = fold(realRoot);
      const x = fold(real);
      return x === r || x.startsWith(r.endsWith('\\') || r.endsWith('/') ? r : `${r}${process.platform === 'win32' ? '\\' : '/'}`);
    }
    const up = dirname(at);
    if (up === at) return false;
    at = up;
  }
}

export function putBack(root: string, id: string, only: string[] | null, person = 'You'): Promise<{ done: string[]; said: string }> {
  const dir = join(root, '.git');
  return inRepoTurn(`${dir}#putback`, async () => {
    const was = await historyOf(root);
    if (was === 'own') throw new Error('This folder has its own git history: put files back with your own git tools.');
    if (was === 'packed') throw new Error(PACKED_WHY);
    // A put back makes save points (before and after): none are made inside the person's repository, so none here.
    const stop = await noPointsWhy(root);
    if (stop) throw new Error(`${stop} A put back makes save points too, so nothing is put back here.`);
    if (was !== 'ours') throw new Error(was === 'off' ? 'Save points are off for this folder, so nothing can be put back here.' : 'This folder has no save points yet.');
    const { blobToFile } = await import('./gitstore.ts');
    const c = await readCommit(dir, id);
    // Nothing before it to put back to: every file would look new and be taken away.
    if (await isCut(dir, c.id)) throw new Error(CUT_WHY);
    const now = new Map((await listTree(dir, c.tree)).map(e => [e.path, e.id]));
    const before = new Map(c.parent ? (await listTree(dir, (await readCommit(dir, c.parent)).tree)).map(e => [e.path, e.id]) : []);
    const changed = [...new Set([...now.keys(), ...before.keys()])].filter(p => now.get(p) !== before.get(p));
    const paths = only ? changed.filter(p => only.includes(p)) : changed;
    if (!paths.length) throw new Error(only ? 'That file was not changed in this save point.' : 'This save point changed no file.');
    // Refused (a folder grown past MAX_FILES, say): the files as they are now would be kept nowhere, so a put back
    // would overwrite unsaved work and could not be undone. Nothing is touched (outside audit C1, 17 Dec 2026).
    const safe = await savePoint(root, `${person}: the files as they were before putting back`);
    if (!safe.made && safe.why) throw new Error(`${safe.why} A put back first keeps the files as they are now, so nothing is put back here.`);
    // What that save point kept: a file in the folder that is not in it has its newest text nowhere else.
    const kept = await stillInFolder(root);
    const done: string[] = [];
    const leftAlone: string[] = [];
    const failed: string[] = [];
    const realRoot = await realpath(root).catch(() => resolve(root));
    for (const p of paths) {
      // A name in the history that no file of this folder can have (.git/hooks/..., a "name:stream", ".."): a hand-made
      // history that carries TOMLIN's mark is never let write it (files audit F17).
      if (!safePath(p)) {
        failed.push(`${p.slice(0, 120)} (not a name a file in this folder can have, so it was not touched)`);
        continue;
      }
      const full = join(root, ...p.split('/'));
      // A folder on the way that is now a link (a junction) to somewhere else: never written or removed through it
      // (stress test FILES-S31, 5 Dec 2026). Save points never follow links when they read, so neither does a put back.
      if (!(await insideReal(realRoot, dirname(full)))) {
        failed.push(`${p} (a folder on its way now leads outside this folder, so it was not touched)`);
        continue;
      }
      const there = await lstat(full).catch(() => null);
      if (there?.isDirectory() || (there && (await kept(p)))) {
        leftAlone.push(p);
        continue;
      }
      try {
        const blob = before.get(p);
        if (blob) await blobToFile(dir, blob, full);
        else await rm(full, { force: true });
        done.push(p);
      } catch (e) {
        // blobToFile removes its own temp file; "<file>.part" is not ours to delete (outside audit C3, 17 Dec 2026).
        failed.push(`${p} (${((e as Error).message || '').split('\n')[0].replace(/^E[A-Z]+:\s*/, '').slice(0, 80)})`);
      }
    }
    const what = done.length === 1 ? done[0] : `${done.length} files`;
    // Named for the save point put back, without the name that one quoted in its turn (names piled up: P2-3).
    const of = c.message.split('\n')[0].replace(/ as before "[\s\S]*$/, '').slice(0, 80);
    if (done.length) await savePoint(root, `${person}: put back ${what} as before "${of}"`);
    const notes = [
      leftAlone.length ? `Left as ${leftAlone.length === 1 ? 'it is' : 'they are'}: ${leftAlone.join(', ')} (no save point holds ${leftAlone.length === 1 ? 'its' : 'their'} newer text: too big or left out, or a folder is there now).` : '',
      failed.length ? `Not put back: ${failed.join('; ')}. Close the program that has it open, then press Put back again.` : '',
    ].filter(Boolean).join(' ');
    if (!done.length) return { done, said: `Nothing was put back. ${notes}`.trim() };
    // "that answer" only for an answer's save point (P2-3); a file that was new in it is taken away, and said so (P2-6).
    const that = isAnswerPoint(c.message) ? 'that answer' : 'that save point';
    const back = done.filter(p => before.has(p));
    const away = done.filter(p => !before.has(p));
    const named = (l: string[]) => (l.length === 1 ? l[0] : `${l.length} files`);
    const words = [
      back.length ? `Put back ${named(back)} as ${back.length === 1 ? 'it was' : 'they were'} before ${that}.` : '',
      away.length ? `Took away ${named(away)}: ${away.length === 1 ? 'it was' : 'they were'} new in ${that}.` : '',
    ].filter(Boolean).join(' ');
    return { done, said: `${words} This is a save point too, so it can be put back in its turn.${notes ? ` ${notes}` : ''}` };
  });
}

/**
 * Recent changes (PLAN F16 step 3): the folder's newest save points, newest first (at most `max`), each with who and
 * where (its name), when, and the files it changed (new, changed or gone). No lines: What changed reads those for one.
 */
export async function recentChanges(root: string, max = 20): Promise<{ id: string; at: number; message: string; files: { path: string; kind: 'new' | 'changed' | 'gone' | 'left' }[] }[]> {
  const state = await historyOf(root);
  // Never the person's own git history: only one TOMLIN keeps is read (audit 4 Dec 2026, P2-11).
  if (state !== 'ours' && state !== 'off') return [];
  const dir = join(root, '.git');
  const stillThere = await stillInFolder(root);
  const { logOf } = await import('./gitstore.ts');
  const treeOf = async (tree: string) => new Map((await listTree(dir, tree).catch(() => [] as Entry[])).map(e => [e.path, e.id]));
  const log = await logOf(dir, max + 1, true);
  const cut = await shallowOf(dir);
  const out = [];
  for (const [i, c] of log.slice(0, max).entries()) {
    // The oldest kept once older ones went (trimSavePoints): what it changed is not known, so it is not listed.
    if (cut.has(c.id)) break;
    const now = await treeOf(c.tree);
    // The one before is the next in the log; the oldest kept one is read by its id.
    const parent = log[i + 1]?.id === c.parent ? log[i + 1] : c.parent ? await readCommit(dir, c.parent).catch(() => null) : null;
    const was = parent ? await treeOf(parent.tree) : new Map<string, string>();
    const files: { path: string; kind: 'new' | 'changed' | 'gone' | 'left' }[] = [];
    for (const path of [...new Set([...now.keys(), ...was.keys()])].filter(p => now.get(p) !== was.get(p)).sort()) {
      files.push({ path, kind: !was.has(path) ? 'new' : !now.has(path) ? (await stillThere(path) ? 'left' : 'gone') : 'changed' });
    }
    out.push({ id: c.id, at: c.at, message: c.message, files });
  }
  return out;
}

/** The folder's save points, newest first (at most `max`), each with how many files it changed. */
export async function savePoints(root: string, max = 30): Promise<{ id: string; at: number; message: string }[]> {
  const state = await historyOf(root);
  if (state !== 'ours' && state !== 'off') return [];
  const { logOf } = await import('./gitstore.ts');
  return (await logOf(join(root, '.git'), max, true)).map(c => ({ id: c.id, at: c.at, message: c.message }));
}

/** How an answer came: a plain message (''), Continue on a cut answer, or the handoff of a chat grown large. */
export type AnswerHow = '' | 'Continue' | 'handoff';

const one = (s: string, n: number) => s.replace(/\s+/g, ' ').trim().slice(0, n);

/**
 * A save point's name: who, in which chat, and how many files ("Rosa, chat 'Blog intro': 3 files"); a Continue or a
 * handoff says so ("Rosa, chat 'Blog intro' (Continue): 3 files").
 */
export function savePointName(person: string, chat: string, files: number, how: AnswerHow = ''): string {
  return `${one(person, 60) || 'TOMLIN'}, chat '${one(chat, 80) || 'untitled'}'${how ? ` (${how})` : ''}: ${files} file${files === 1 ? '' : 's'}`;
}

/** A project step's save point: which project, which step (from 1), and how many files ("Job 'Site', step 2: 4 files"). */
export function stepPointName(job: string, step: number, files: number): string {
  return `Job '${one(job, 80) || 'untitled'}', step ${step}: ${files} file${files === 1 ? '' : 's'}`;
}
