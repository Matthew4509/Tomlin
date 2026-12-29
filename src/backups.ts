// Backup drives (Model storage, Backups): drives chosen to hold a second copy of models. A backup sits in the drive's
// own models folder, <drive>\TOMLIN\models (chat\ and image\ inside), so it is a model there like any other, and it is
// locked: it can be copied but not deleted or moved off while the drive is a backup drive. A model already in that
// folder is not copied again: it is listed where it is (in place) and locked the same way. A model elsewhere on the
// same physical disk is not copied there at all (a copy on the same disk is not a backup). Beside the models:
// backups.json (the drive's id and what it holds, for TOMLIN) and TOMLIN-backups.txt (the same, to read). Backups
// made before 2.4.3 sat in <drive>\TOMLIN\backups: they are moved into the models folder when the drive is seen.
// A drive is known again by the id in its backups.json, its volume serial number the second check, never its letter.
// The pure parts (room, counts once, quants grouped, One per model, fit, the text file) are tested in
// test/backups.test.ts; the server's side is src/server/backups.ts.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { inFileTurn, readData, readHeld, writeAtomic } from './atomic.ts';
import { plainFault } from './plainfault.ts';
import { gbText } from './bytes.ts';
import { type Wire, receiveRefused } from './carry.ts';
import { DRIVE_PARENT, type MoveFile, type MoveState, copyChecked, freeOn, hashFile, idleMove } from './modelhome.ts';
import { quantOf, stemOf } from './quantfit.ts';

const GB = 2 ** 30;
/** Kept free on a backup drive for the system: never filled. */
export const RESERVE = 5 * GB;
export const BACKUPS_DIR = 'models';
/** Where backups were kept before 2.4.3 ("F:\TOMLIN\backups"). */
export const OLD_BACKUPS_DIR = 'backups';
export const BACKUPS_JSON = 'backups.json';
export const BACKUPS_TEXT = 'TOMLIN-backups.txt';

/** "F:" -> "F:\TOMLIN\models": a backup drive's backups are in its models folder. */
export const backupsDirOf = (drive: string): string => `${drive}\\${DRIVE_PARENT}\\${BACKUPS_DIR}`;

/** One file's place however its path is spelt (slashes, case, dots): two paths with the same key are the same file. Pure. */
export const samePlaceKey = (path: string): string => resolve(path).replace(/\//g, '\\').toLowerCase();

/** Whether `path` is inside folder `dir` (or is it). Pure. */
export const insideOf = (dir: string, path: string): boolean => {
  const d = samePlaceKey(dir).replace(/\\+$/, '');
  const p = samePlaceKey(path);
  return p === d || p.startsWith(`${d}\\`);
};

/**
 * Where a model's file is against a backup drive (`drive`, "E:"): 'in' when it is in that drive's models folder already
 * (listed in place, no copy), 'disk' when it is elsewhere on the same physical disk (another folder, or another
 * partition: `disks` gives each letter's disk serial, '' when Windows did not say), else ''. Pure.
 */
export function placeOn(path: string, drive: string, disks: Record<string, string> = {}): '' | 'in' | 'disk' {
  if (insideOf(backupsDirOf(drive), path)) return 'in';
  const at = /^([a-z]:)/i.exec(resolve(path))?.[1]?.toUpperCase() ?? '';
  if (!at) return '';
  if (at === drive.toUpperCase()) return 'disk';
  const a = disks[at] ?? '';
  const b = disks[drive.toUpperCase()] ?? '';
  return a && b && a === b ? 'disk' : '';
}

/**
 * What Scan for models found for a backup drive, in words: the head ("12 models found, start backup to Archive (D:)?"),
 * then what each part is: to copy (and its size), listed in place, backed up elsewhere, skipped for the same disk, and
 * not fitting. Pure.
 */
export function scanWords(o: { name: string; letter: string; found: number; copy: number; bytes: number; inPlace: number; sides?: number; renamed?: number; sameDisk: number; left: number; elsewhere: number }): string {
  const n = (x: number, one: string) => `${x} ${one}${x === 1 ? '' : 's'}`;
  const head = o.found ? `${n(o.found, 'model')} found, start backup to ${o.name} (${o.letter})?` : `No models found to back up to ${o.name} (${o.letter}).`;
  const parts = [
    o.copy ? `${n(o.copy, 'model')} (${gbText(o.bytes)}) to copy there` : '',
    o.inPlace ? `${n(o.inPlace, 'model')} already in its models folder, locked where ${o.inPlace === 1 ? 'it is' : 'they are'} (nothing copied)` : '',
    o.sides ? `${n(o.sides, 'model')} backed up there already, with side files to add (nothing copied twice)` : '',
    o.renamed ? `${n(o.renamed, 'file')} at the size of a backup's missing file (renamed, perhaps), not locked: put ${o.renamed === 1 ? 'its' : 'their'} name back below` : '',
    o.elsewhere ? `${n(o.elsewhere, 'model')} backed up on another drive already` : '',
    o.sameDisk ? `${n(o.sameDisk, 'model')} elsewhere on its own disk, skipped (a copy on the same disk is not a backup)` : '',
    o.left ? `${n(o.left, 'model')} that ${o.left === 1 ? 'does' : 'do'} not fit (not enough room)` : '',
  ].filter(Boolean);
  return parts.length ? `${head} ${parts.join('; ')}.` : head;
}

// ---- The history: the last backups made on this PC's drives (data/backup-history.json) ----

/** How a backup was started: Auto backups, a new download, Scan for models, by hand, or sent by a linked PC. */
export type HistoryHow = 'auto' | 'download' | 'scan' | 'hand' | 'sent';
/** One backup made: the model, its size and files, the drive (its name and letter then), the PC it came from, when. */
export interface HistoryLine { at: string; name: string; kind: 'chat' | 'image'; bytes: number; files: number; drive: string; letter: string; from: string; how: HistoryHow; inPlace?: true }
/** How many are kept, and shown a page at a time. */
export const HISTORY_MAX = 100;
export const HISTORY_PAGE = 10;

/** A new line first, the list kept to the last 100. Pure. */
export const withHistory = (list: HistoryLine[], line: HistoryLine): HistoryLine[] => [line, ...list].slice(0, HISTORY_MAX);

/** The line of a backup just listed on drive `drive` (its name) at `letter`. Pure. */
export const historyLine = (e: BackupEntry, drive: string, letter: string, how: HistoryHow, at = new Date()): HistoryLine => ({ at: at.toISOString(), name: e.name, kind: e.kind, bytes: e.bytes, files: (e.files ?? []).length, drive, letter, from: e.from, how, ...(e.inPlace ? { inPlace: true as const } : {}) });

/** The file read back: only lines of the shape written, newest first, at most 100 (a damaged file reads as none). Pure. */
export function historyFrom(v: unknown): HistoryLine[] {
  if (!Array.isArray(v)) return [];
  const hows: HistoryHow[] = ['auto', 'download', 'scan', 'hand', 'sent'];
  return v.filter((x): x is HistoryLine => !!x && typeof x === 'object' && typeof x.name === 'string' && typeof x.at === 'string' && !Number.isNaN(Date.parse(x.at)))
    .map(x => ({
      at: x.at, name: String(x.name).slice(0, 200), kind: x.kind === 'image' ? 'image' as const : 'chat' as const,
      bytes: Number(x.bytes) > 0 ? Math.floor(Number(x.bytes)) : 0, files: Number(x.files) > 0 ? Math.floor(Number(x.files)) : 0,
      drive: String(x.drive ?? '').slice(0, 60), letter: String(x.letter ?? '').slice(0, 2), from: String(x.from ?? '').slice(0, 60),
      how: hows.includes(x.how) ? x.how : 'hand' as const, ...(x.inPlace === true ? { inPlace: true as const } : {}),
    }))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, HISTORY_MAX);
}

/** How a backup was started, in words. Pure. */
export const howWords = (h: HistoryLine, pc: string): string => ({ auto: 'Auto backups', download: 'new download', scan: 'Scan for models', hand: 'by hand', sent: `sent by ${h.from || 'a linked PC'}` })[h.how] + (h.how !== 'sent' && h.from && h.from !== pc ? `, from ${h.from}` : '');

/** Said when a model is left out of a backup for being on the backup drive's own disk already. Pure. */
export const sameDiskWhy = (name: string, where: string, drive: string): string => `${name} is in ${where}, on the same disk as ${drive}, so a copy there would not be a backup: it was skipped`;

// ---- The store: this PC's backup drives (data/backup-drives.json) ----

export interface BackupDrive {
  /** Written on the drive too (its backups.json): how it is known again. */
  id: string;
  /** The name given to it ("Archive"). */
  name: string;
  /** Windows' volume serial number ("1A2B3C4D"), '' when Windows gave none. */
  serial: string;
  /** The letter it had when last seen ("F:"). */
  letter: string;
  /** When it was last seen plugged in (ISO). */
  lastSeen: string;
  added: string;
  /** Auto backups (run in a later phase): on or off, and how much of the drive they may fill (bytes; 0: all its room). */
  auto: boolean;
  cap: number;
  /** New downloads: a model that finishes downloading on this PC is backed up to it by itself. Unset: on. */
  downloads?: boolean;
  /** Runners: this PC's runners are kept on it too (src/server/runnerbackup.ts). Unset: on. */
  runners?: boolean;
  /** The physical disk it was made on (src/diskid.ts): its model and its own serial, '' when Windows did not say. */
  disk?: { model: string; serial: string };
}

export interface BackupFile { rel: string; bytes: number; sha256: string }

/** One model backed up on a drive. */
export interface BackupEntry {
  name: string;
  kind: 'chat' | 'image';
  quant: string;
  bytes: number;
  /** The SHA-256 each copy was checked against (Hugging Face's when known, else the bytes read from the original). */
  files: BackupFile[];
  /** True when the check was against Hugging Face's SHA-256 (every file). */
  hf: boolean;
  /** Where it can be got again: "Hugging Face <repo> @ <rev>", "torrent", or "none (only copy)". */
  source: string;
  /** Its folder inside the drive's backups folder ("chat/unsloth/Qwen3-8B-GGUF"). */
  rel: string;
  /** The PC it was copied from, and when. */
  from: string;
  at: string;
  /** The model's id where it came from (a picture model's registry id, the same on every PC), when known. */
  model?: string;
  /** It was in the drive's models folder already and was listed where it is, not copied: locked, but not a second copy. */
  inPlace?: true;
}

/** What a backup drive holds (<drive>\TOMLIN\models\backups.json). */
export interface DriveList {
  id: string;
  name: string;
  list: BackupEntry[];
  /** Lines of its list this TOMLIN cannot read (a newer one's, or damaged): written back as they were, their files taken. */
  other?: unknown[];
}

/** The places inside the backups folder that lines this TOMLIN cannot read name: never written over nor deleted. Pure. */
export function takenOf(l: DriveList | null | undefined): string[] {
  return takenFilesOf(l).map(f => f.rel);
}

/** A file named by a line this TOMLIN cannot read: its place, its size when said, and whether it was found when the list was mended. */
export interface TakenFile { rel: string; bytes: number | null; found: boolean }

/** The line Mend the list makes for files on the drive that no line names (written as a line this TOMLIN cannot read). */
export const isFoundLine = (x: unknown): boolean => !!x && typeof x === 'object' && typeof (x as { found?: unknown }).found === 'string';

/** Every file the lines this TOMLIN cannot read name, each with its size and whether it was found when the list was mended. Pure. */
export function takenFilesOf(l: DriveList | null | undefined): TakenFile[] {
  const out: TakenFile[] = [];
  for (const x of l?.other ?? []) {
    const files = x && typeof x === 'object' ? (x as { files?: unknown }).files : undefined;
    for (const f of Array.isArray(files) ? files : []) {
      if (!f || typeof f !== 'object' || typeof (f as { rel?: unknown }).rel !== 'string') continue;
      const bytes = (f as { bytes?: unknown }).bytes;
      out.push({ rel: (f as { rel: string }).rel, bytes: typeof bytes === 'number' && Number.isFinite(bytes) ? bytes : null, found: isFoundLine(x) });
    }
  }
  return out;
}

/** The files found on the drive when its list was mended (not yet any backup's), for the drive's window. Pure. */
export const foundOf = (l: DriveList | null | undefined): { rel: string; bytes: number }[] => takenFilesOf(l).filter(f => f.found).map(f => ({ rel: f.rel, bytes: f.bytes ?? 0 }));

/** The lines of `other` with the found files at `rels` taken out (a found line left with none goes). Pure. */
export function takeFound(other: unknown[] | undefined, rels: string[]): unknown[] | undefined {
  if (!other) return other;
  const gone = new Set(rels.map(r => r.toLowerCase()));
  const out = other.flatMap(x => {
    if (!isFoundLine(x)) return [x];
    const files = (x as { files?: unknown }).files;
    const left = (Array.isArray(files) ? files : []).filter(f => !(f && typeof f === 'object' && typeof (f as { rel?: unknown }).rel === 'string' && gone.has((f as { rel: string }).rel.toLowerCase())));
    return left.length ? [{ ...(x as object), files: left }] : [];
  });
  return out.length ? out : undefined;
}

/** Said when a backup goes where a found file is (not on the drive's list) that is not that model's. Pure. */
export const foundWhy = (rel: string): string => `${rel} is on this drive but not in its list (found when the list was mended: another PC's backup, perhaps), and it is not this model's file, so nothing was changed. It is shown under "Found on this drive" in the drive's window: delete it there if it is not wanted`;

/** The drives as kept (an unreadable or missing file: none). */
export function drivesFromText(text: string): BackupDrive[] {
  try {
    const j = JSON.parse(text);
    const rows = Array.isArray(j?.drives) ? j.drives : [];
    return rows
      .filter((r: unknown): r is Record<string, unknown> => !!r && typeof r === 'object' && typeof (r as Record<string, unknown>).id === 'string')
      .map((r: Record<string, unknown>) => ({
        id: String(r.id),
        name: String(r.name ?? ''),
        serial: String(r.serial ?? ''),
        letter: String(r.letter ?? ''),
        lastSeen: String(r.lastSeen ?? ''),
        added: String(r.added ?? ''),
        auto: r.auto === true,
        cap: Number(r.cap) > 0 ? Number(r.cap) : 0,
        ...(r.downloads === false ? { downloads: false } : {}),
        ...(r.runners === false ? { runners: false } : {}),
        ...(r.disk && typeof r.disk === 'object' ? { disk: { model: String((r.disk as Record<string, unknown>).model ?? ''), serial: String((r.disk as Record<string, unknown>).serial ?? '') } } : {}),
      }));
  } catch {
    return [];
  }
}

export class BackupStore {
  readonly file: string;
  constructor(file: string) {
    this.file = file;
  }

  /**
   * The drives as kept: none only when the file is not there. One there but unreadable (held past a wait, no access)
   * throws in words, so the next change never saves a short list over it (S4-07: names, caps and Auto were lost).
   */
  async read(): Promise<BackupDrive[]> {
    const text = await readHeld(this.file).catch(e => {
      throw new Error(`The list of backup drives could not be read (${plainFault(e)}), so nothing was changed. Try again in a moment.`);
    });
    return text === null ? [] : drivesFromText(text);
  }

  async write(list: BackupDrive[]): Promise<void> {
    await writeAtomic(this.file, JSON.stringify({ drives: list }, null, 1));
  }
}

/** What each backup drive held when last seen (data/backup-lists.json), so an unplugged drive's models still count. */
export interface KeptList {
  list: BackupEntry[];
  total: number;
  free: number;
  /** Its lines this TOMLIN cannot read, kept too, so Mend the list puts them back. */
  other?: unknown[];
}

/**
 * What each drive held when last seen: {} only when the file is not there. A damaged one is set aside first (src/atomic.ts
 * readData); one there but unreadable throws in words, so keepList never saves one drive's line over all the others (S4-08).
 */
export async function readKeptLists(file: string): Promise<Record<string, KeptList>> {
  return readData<Record<string, KeptList>>(file, {}).catch(e => {
    throw new Error(`What the backup drives held when last seen could not be read (${plainFault(e)}), so nothing was changed. Try again in a moment.`);
  });
}

/**
 * Keeps what a drive holds now; written only when it changed (free space to the nearest GB, so it is not rewritten for
 * every small change). In the file's turn: two drives kept at once never write over each other's line.
 */
export function keepList(file: string, id: string, k: KeptList): Promise<void> {
  return inFileTurn(`kept-lists:${file.toLowerCase()}`, async () => {
    const all = await readKeptLists(file);
    const near = (v: KeptList | undefined) => v && JSON.stringify([v.list, v.other ?? [], v.total, Math.round(v.free / GB)]);
    if (near(all[id]) === near(k)) return;
    await writeAtomic(file, JSON.stringify({ ...all, [id]: k }, null, 1));
  });
}

/**
 * A backup drive as the page shows it at once, before the drive itself is read (GET /api/backups?quick=1): what it held
 * when last read (`was`), its letter's size and free space as Windows last said them (`now`, null when that letter was
 * not in the last reading), and `reading`, so the page says "Loading list…" against it until its own answer comes. With
 * no reading of the drives yet (`anyKnown` false), it is taken as plugged in until it is read. Pure: nothing on the
 * drive is touched, and Windows is not asked.
 */
export function asLastSeen(k: BackupDrive, was: KeptList | undefined, now: { total: number; free: number } | null, anyKnown: boolean) {
  const plugged = !!now || !anyKnown;
  const list = was?.list ?? [];
  const found = was ? foundOf({ id: k.id, name: k.name, list: [], ...(was.other ? { other: was.other } : {}) }) : [];
  const free = now?.free ?? was?.free ?? null;
  return {
    id: k.id, name: k.name, serial: k.serial, disk: k.disk ?? null, kind: null as string | null, letter: k.letter, plugged, lastSeen: k.lastSeen,
    auto: k.auto, cap: k.cap, downloads: k.downloads !== false, runners: k.runners !== false, runnersHeld: null, runnersSaid: '',
    total: now?.total ?? was?.total ?? null, free, room: plugged && free !== null ? roomOf(free) : null,
    ...listBytes(list, found), count: list.length, list, missing: [] as { name: string; files: string[]; differ?: string[] }[], checking: [] as { name: string; file: string }[],
    said: plugged ? '' : `not plugged in, last seen ${k.lastSeen.slice(0, 10) || 'never'}`, damaged: false, found, reading: true as const,
  };
}

export const newDriveId = (): string => randomBytes(6).toString('hex');

/**
 * An entry of a drive's backups.json kept only when it is safe: a name, and files each at a path inside the backups
 * folder (safeRel) with a byte count. The file may come from another PC or be damaged. Pure.
 */
export function entryOk(e: unknown): e is BackupEntry {
  if (!e || typeof e !== 'object') return false;
  const x = e as BackupEntry;
  if (typeof x.name !== 'string') return false;
  if (x.files !== undefined && !Array.isArray(x.files)) return false;
  return (x.files ?? []).every(f => !!f && typeof f === 'object' && safeRel(f.rel) !== null && typeof f.bytes === 'number' && Number.isFinite(f.bytes));
}

/** An entry kept, with a byte count: its own when it has one, else its files' added up. Pure. */
const withBytes = (e: BackupEntry): BackupEntry => (typeof e.bytes === 'number' && Number.isFinite(e.bytes) ? e : { ...e, bytes: (e.files ?? []).reduce((n, f) => n + f.bytes, 0) });

/**
 * A drive's backups.json read (null: none there, or not readable, or its list not a list, which the page and a write
 * both call damaged). Entries that are not safe are kept apart in `other`.
 */
export function driveListFrom(text: string): DriveList | null {
  try {
    // Saved again by hand in Notepad, it can start with a byte-order mark, which JSON.parse refuses: it is skipped.
    const j = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    if (!j || typeof j.id !== 'string' || !j.id || !Array.isArray(j.list)) return null;
    const all: unknown[] = j.list;
    const other = all.filter(e => !entryOk(e));
    return { id: j.id, name: String(j.name ?? ''), list: all.filter(entryOk).map(withBytes), ...(other.length ? { other } : {}) };
  } catch {
    return null;
  }
}

/**
 * Backups made before 2.4.3 (in <drive>\TOMLIN\backups) moved into the drive's models folder, with their list and text
 * file: each file renamed (the same drive, so nothing is copied). Only when nothing is in the way: with no list in the
 * models folder yet and no file of theirs at its place there; else nothing is moved, and why is said. '' when there was
 * nothing to move or it all went. Never outside those two folders.
 */
export async function moveOldBackups(drive: string): Promise<string> {
  const old = `${drive}\\${DRIVE_PARENT}\\${OLD_BACKUPS_DIR}`;
  const there = (p: string) => stat(p).then(() => true, () => false);
  if (!(await there(join(old, BACKUPS_JSON)))) return '';
  return listTurn(drive, async () => {
    const dir = backupsDirOf(drive);
    if (await there(join(dir, BACKUPS_JSON))) return `the backups made before 2.4.3 are still in ${old}, beside a list in ${dir}, so they were left where they are`;
    const files = await filesOn(drive, old);
    const own = (await readdir(old).catch(() => [] as string[])).filter(n => n === BACKUPS_JSON || n === BACKUPS_TEXT || n.startsWith(`${BACKUPS_JSON}.`));
    const all = [...files.map(f => f.rel), ...own];
    const blocked: string[] = [];
    for (const rel of all) if (await there(join(dir, ...rel.split('/')))) blocked.push(rel);
    if (blocked.length) return `the backups made before 2.4.3 are still in ${old}: ${blocked.slice(0, 3).join(', ')}${blocked.length > 3 ? ` and ${blocked.length - 3} more` : ''} ${blocked.length === 1 ? 'is' : 'are'} in ${dir} already, so nothing was moved`;
    // The list goes last: until it is moved, the drive is still read from the old folder's list next time.
    for (const rel of [...files.map(f => f.rel), ...own.filter(n => n !== BACKUPS_JSON), BACKUPS_JSON]) {
      const to = join(dir, ...rel.split('/'));
      await mkdir(dirname(to), { recursive: true });
      await rename(join(old, ...rel.split('/')), to);
    }
    // The old folder is taken away only when nothing is left in it but empty folders.
    const anyFile = async (d: string, depth: number): Promise<boolean> => {
      if (depth > 64) return true;
      for (const e of await readdir(d, { withFileTypes: true }).catch(() => null) ?? []) {
        if (!e.isDirectory() || e.isSymbolicLink() || (await anyFile(join(d, e.name), depth + 1))) return true;
      }
      return false;
    };
    if (!(await anyFile(old, 0))) await rm(old, { recursive: true, force: true }).catch(() => undefined);
    return '';
  });
}

/** A drive's backups.json read for the page: any fault reads as none there (null). Never used before a write. */
export async function readDriveList(drive: string): Promise<DriveList | null> {
  return driveListFrom(await readFile(join(backupsDirOf(drive), BACKUPS_JSON), 'utf8').catch(() => ''));
}

/** How long a write waits for a drive's backups.json held by another program (a scanner, a backup tool) before it gives up. */
export const LIST_HELD_MS = 5000;

/**
 * A drive's backups.json read before it is written (a backup recorded, one deleted, the drive named or added): `list`
 * null when there is none yet (a new list is fine). Held by another program, it is waited for a few seconds; still held,
 * or there but damaged, or not read, `why` says so and nothing may be written or deleted on that drive: a list written
 * from nothing would leave every other backup there unlisted. Lines this version cannot read are passed over, as on the
 * page (RB1).
 */
export async function listToWrite(drive: string, read: (file: string) => Promise<string | null> = f => readHeld(f, LIST_HELD_MS)): Promise<{ list: DriveList | null; why: string; damaged?: true }> {
  let text: string | null;
  try {
    text = await read(join(backupsDirOf(drive), BACKUPS_JSON));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? '';
    if (['EBUSY', 'EPERM', 'EACCES'].includes(code)) return { list: null, why: `the drive's list of backups (${DRIVE_PARENT}\\${BACKUPS_DIR}\\${BACKUPS_JSON}) is held by another program (a virus scanner or a backup tool, perhaps), so nothing was changed on the drive. Try again in a minute` };
    return { list: null, why: `the drive's list of backups (${DRIVE_PARENT}\\${BACKUPS_DIR}\\${BACKUPS_JSON}) could not be read${code ? ` (${code})` : ''}, so nothing was changed on the drive` };
  }
  if (text === null) return { list: null, why: '' };
  const l = driveListFrom(text);
  let listed = false;
  try {
    listed = Array.isArray(JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)?.list);
  } catch {
    // damaged: said below
  }
  if (!l || !listed) return { list: null, damaged: true, why: `the drive's list of backups (${DRIVE_PARENT}\\${BACKUPS_DIR}\\${BACKUPS_JSON}) could not be read (it may be damaged), so nothing was changed on the drive and the backups on it were left as they are. "Mend the list" in that drive's window puts back this PC's last copy of it` };
  return { list: l, why: '' };
}

export async function writeDriveList(drive: string, l: DriveList): Promise<void> {
  await mkdir(backupsDirOf(drive), { recursive: true });
  // Lines it could not read go back in as they came, after its own.
  const { other, ...rest } = l;
  await writeAtomic(join(backupsDirOf(drive), BACKUPS_JSON), JSON.stringify({ ...rest, list: [...l.list, ...(other ?? [])] }, null, 1));
}

// ---- Finding a drive again ----

/** A drive plugged in now: its letter, serial and the id in its backups.json (null: none there). */
/** A drive plugged in now: its letter, volume serial, the id in its backups.json, and its physical disk's serial ('' or absent: not known). */
export interface SeenDrive { drive: string; serial: string; id: string | null; disk?: string }

/**
 * Where a kept backup drive is now (its letter), or null when it is not plugged in. First the drive whose backups.json
 * holds its id (two such: the one whose volume serial and disk serial both match, then either). Else, its file lost, a
 * drive with its volume serial and no backups.json of another drive, and never one on another physical disk (both disk
 * serials known and different: a copy of the partition, not this drive). Its old letter means nothing: a USB drive is
 * E: one day and F: the next, and a new D: is never taken for the old one. Pure.
 */
export function locate(k: Pick<BackupDrive, 'id' | 'serial' | 'disk'>, seen: SeenDrive[]): string | null {
  const disk = k.disk?.serial ?? '';
  const vol = (s: SeenDrive) => !!k.serial && s.serial === k.serial;
  const same = (s: SeenDrive) => !!disk && !!s.disk && s.disk === disk;
  const byId = seen.filter(s => s.id === k.id);
  if (byId.length) return (byId.find(s => vol(s) && same(s)) ?? byId.find(vol) ?? byId.find(same) ?? byId[0]).drive;
  if (!k.serial) return null;
  return seen.find(s => vol(s) && !s.id && !(disk && s.disk && s.disk !== disk))?.drive ?? null;
}

/** Windows' answer (Win32_LogicalDisk as JSON) as volume serials by letter: { "F:": "1A2B3C4D" }. Pure. */
export function serialsFrom(text: string): Record<string, string> {
  let got: unknown;
  try {
    got = JSON.parse(text);
  } catch {
    return {};
  }
  const out: Record<string, string> = {};
  for (const r of (Array.isArray(got) ? got : [got]) as Record<string, unknown>[]) {
    const d = String(r?.d ?? '').toUpperCase();
    const s = String(r?.s ?? '').trim().toUpperCase();
    if (/^[A-Z]:$/.test(d) && s) out[d] = s;
  }
  return out;
}

const SERIALS = 'Get-CimInstance Win32_LogicalDisk | ForEach-Object { [pscustomobject]@{ d = [string]$_.DeviceID; s = [string]$_.VolumeSerialNumber } } | ConvertTo-Json -Compress';

/** This PC's volume serials by letter, asked of Windows (empty when it cannot say). */
export async function volumeSerials(): Promise<Record<string, string>> {
  if (process.platform !== 'win32') return {};
  const exe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const text = await new Promise<string>(done => execFile(exe, ['-NoProfile', '-NonInteractive', '-Command', SERIALS], { windowsHide: true, timeout: 8000, maxBuffer: 1 << 20 }, (_e, out) => done(String(out ?? ''))));
  return serialsFrom(text);
}

// ---- Checks on plug-in ----

/**
 * The files a drive's list names that are not there whole (missing, or not the size written down), by model; `differ`:
 * those of them that are there at another size. A backup made again writes a missing file, but never writes over one
 * that differs, so the page says to delete that backup first instead of offering it again.
 */
export async function missingOn(drive: string, l: DriveList, size: (p: string) => Promise<number> = p => stat(p).then(s => s.size, () => -1)): Promise<{ name: string; files: string[]; differ?: string[] }[]> {
  const out: { name: string; files: string[]; differ?: string[] }[] = [];
  for (const e of l.list) {
    const bad: string[] = [];
    const differ: string[] = [];
    for (const f of e.files ?? []) {
      const got = await size(join(backupsDirOf(drive), ...f.rel.split('/')));
      if (got === f.bytes) continue;
      bad.push(f.rel.split('/').pop()!);
      if (got >= 0) differ.push(f.rel.split('/').pop()!);
    }
    if (bad.length) out.push({ name: e.name, files: bad, ...(differ.length ? { differ } : {}) });
  }
  return out;
}

/** How much later than a backup's line a file there may have been written and still count as untouched (clock steps). */
export const TOUCH_SLACK_MS = 5000;

/** A file a backup names that is there at its size, written after the backup was made, with the SHA-256 written down. */
export interface TouchedFile { name: string; file: string; path: string; bytes: number; mtime: number; sha256: string }

/**
 * The files a drive's list names that are there at the size written down but were written to after the backup was made
 * (their time is later than the line's `at`): their bytes may have changed, so each is hashed against the SHA-256 written
 * down (a size alone never shows bytes changed in place). Only files with a SHA-256 written down.
 */
export async function touchedOn(drive: string, l: DriveList, look: (p: string) => Promise<{ size: number; mtime: number } | null> = p => stat(p).then(s => ({ size: s.size, mtime: s.mtimeMs }), () => null)): Promise<TouchedFile[]> {
  const out: TouchedFile[] = [];
  for (const e of l.list) {
    const made = Date.parse(e.at);
    if (!Number.isFinite(made)) continue;
    for (const f of e.files ?? []) {
      const sha = /^[0-9a-f]{64}$/i.test(f.sha256 ?? '') ? f.sha256.toLowerCase() : '';
      if (!sha) continue;
      const path = join(backupsDirOf(drive), ...f.rel.split('/'));
      const s = await look(path);
      if (!s || s.size !== f.bytes || s.mtime <= made + TOUCH_SLACK_MS) continue;
      out.push({ name: e.name, file: f.rel.split('/').pop()!, path, bytes: f.bytes, mtime: s.mtime, sha256: sha });
    }
  }
  return out;
}

/** What missingOn found, with the files whose bytes were shown changed (their SHA-256 no longer matches) as `changed`. Pure. */
export function withChanged(missing: { name: string; files: string[]; differ?: string[]; changed?: string[] }[], changed: { name: string; file: string }[]): { name: string; files: string[]; differ?: string[]; changed?: string[] }[] {
  const out = missing.map(v => ({ ...v, files: [...v.files] }));
  for (const c of changed) {
    let v = out.find(x => x.name === c.name);
    if (!v) out.push((v = { name: c.name, files: [] }));
    if (!v.files.includes(c.file)) v.files.push(c.file);
    v.changed = [...new Set([...(v.changed ?? []), c.file])];
  }
  return out;
}

/**
 * Forgets what the background hashing remembers (`checks`, by "<samePlaceKey>|<size>|<time>") of files inside folder
 * `dir` that are not in `keep` (the keys of the files touched there now), and those waiting in `queue` too: a file no
 * longer listed, or written to again (another time), is not held on to for as long as TOMLIN runs.
 */
export function dropSums(checks: Map<string, unknown>, queue: { key: string }[], dir: string, keep: Set<string>): void {
  const gone = (key: string) => !keep.has(key) && insideOf(dir, key.split('|')[0]);
  for (const key of [...checks.keys()]) if (gone(key)) checks.delete(key);
  for (let i = queue.length - 1; i >= 0; i--) if (gone(queue[i].key)) queue.splice(i, 1);
}

/**
 * A file on a drive that is not listed, at the size of a backup's file that is missing: perhaps that file renamed. Never
 * locked in place as a model of its own (its name may say nothing); "Put its name back" checks its SHA-256 first. One-file
 * backups only, each missing file matched once; a file there but damaged (`differ`, or `changed` in place) is no rename. Pure.
 */
export function renamedOf<T extends { name: string; bytes: number }, E extends { name: string; files?: { rel: string; bytes: number }[] }>(candidates: T[], list: E[], missing: { name: string; files: string[]; differ?: string[]; changed?: string[] }[]): { m: T; of: E }[] {
  const out: { m: T; of: E }[] = [];
  const used = new Set<string>();
  for (const v of missing) {
    const e = list.find(x => x.name === v.name);
    if (!e || (e.files ?? []).length !== 1 || v.differ?.length || v.changed?.length) continue;
    const f = e.files![0];
    if (!v.files.includes(f.rel.split('/').pop()!)) continue;
    const m = candidates.find(c => c.bytes === f.bytes && !used.has(c.name));
    if (!m) continue;
    used.add(m.name);
    out.push({ m, of: e });
  }
  return out;
}

// ---- Sums for the page (pure) ----

/** What a drive has room for: its free space less the 5 GB kept for the system (never below 0). */
export const roomOf = (free: number, reserve = RESERVE): number => Math.max(0, free - reserve);

/** The key two copies of one file share wherever they are: its name (any case) and size. */
export const onceKey = (m: { name: string; bytes: number }): string => `${m.name.toLowerCase()}|${m.bytes}`;

/**
 * What a drive's backup list adds up to. held: the whole size of every model listed, all its files, copied there or
 * locked where it already was; what the drive card shows. used: the backup room taken, for the Auto backups cap:
 * copied models and found files only, as a model listed in place was on the drive before it was a backup.
 */
export function listBytes(list: { bytes: number; inPlace?: true }[], found: { bytes: number }[] = []): { held: number; used: number } {
  const sum = (xs: { bytes: number }[]) => xs.reduce((n, e) => n + (Number.isFinite(e.bytes) ? e.bytes : 0), 0);
  return { held: sum(list), used: sum(list.filter(e => !e.inPlace)) + sum(found) };
}

/** The same file on several PCs or drives counts once (matched by name and size): each kept once, in order. */
export function countOnce<T extends { name: string; bytes: number }>(items: T[]): { items: T[]; bytes: number } {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const m of items) {
    const k = onceKey(m);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(m);
  }
  return { items: out, bytes: out.reduce((n, m) => n + m.bytes, 0) };
}

/**
 * The models an Auto round leaves without a backup, each once: every one not on a backup drive and not sent to one in
 * this round (`taken`). One refused on a drive (said with its reason) is still left unless it went to another. Pure.
 */
export function autoLeft<T extends { name: string; bytes: number }>(models: T[], taken: ReadonlySet<string>): T[] {
  return countOnce(models.filter(m => !taken.has(onceKey(m)))).items;
}

/** A model's name without its quant ("Qwen3-8B-Q4_K_M" -> "Qwen3-8B"): its quants are grouped under it. */
export const modelOf = (name: string): string => stemOf(name);

/** The quants of each model, grouped under the model (groups and quants in name order; one file once). */
export function groupQuants<T extends { name: string; bytes: number }>(items: T[]): { model: string; quants: T[] }[] {
  const groups = new Map<string, { model: string; quants: T[] }>();
  for (const m of countOnce(items).items) {
    const model = modelOf(m.name);
    const k = model.toLowerCase();
    if (!groups.has(k)) groups.set(k, { model, quants: [] });
    groups.get(k)!.quants.push(m);
  }
  return [...groups.values()].map(g => ({ ...g, quants: g.quants.sort((a, b) => a.name.localeCompare(b.name)) })).sort((a, b) => a.model.localeCompare(b.model));
}

/**
 * "One per model": one quant of each model, the one staff use (`staff`: names, any case), else the largest that fits
 * the room left. Models staff use are picked first. What is on the drive already (`have`) counts as picked and takes no
 * room. A model with no quant that fits is left out. Returns the names picked. Pure.
 */
export function onePerModel<T extends { name: string; bytes: number }>(items: T[], room: number, staff: string[] = [], have: string[] = []): string[] {
  const used = new Set(staff.map(s => s.toLowerCase()));
  const there = new Set(have.map(s => s.toLowerCase()));
  const groups = groupQuants(items);
  const staffOf = (g: { quants: T[] }) => g.quants.find(q => used.has(q.name.toLowerCase()));
  const order = [...groups.filter(g => staffOf(g)), ...groups.filter(g => !staffOf(g))];
  let left = room;
  const out: string[] = [];
  for (const g of order) {
    if (g.quants.some(q => there.has(q.name.toLowerCase()))) continue;
    const s = staffOf(g);
    const pick = s && s.bytes <= left ? s : [...g.quants].sort((a, b) => b.bytes - a.bytes).find(q => q.bytes <= left);
    if (!pick) continue;
    out.push(pick.name);
    left -= pick.bytes;
  }
  return out;
}

/** The fit bar: the ticked models (each file once; those on the drive already take no room) against the room. Pure. */
export function fitOf(selected: { name: string; bytes: number }[], room: number, have: { name: string; bytes: number }[] = []): { bytes: number; room: number; left: number; fits: boolean; why: string } {
  const there = new Set(have.map(onceKey));
  const bytes = countOnce(selected.filter(m => !there.has(onceKey(m)))).bytes;
  const fits = bytes <= room;
  return { bytes, room, left: room - bytes, fits, why: fits ? '' : `The models ticked need ${gbText(bytes)}, and the drive has room for ${gbText(room)} (5 GB is kept free for the system). Untick ${gbText(bytes - room)}.` };
}

// ---- The text file ----

const pad = (n: number) => String(n).padStart(2, '0');
export const dayOf = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;

/** One model's line: name, quant, bytes, SHA-256, source, path on the drive. */
export function textLine(e: BackupEntry, drive: string): string {
  const sums = (e.files ?? []).map(f => f.sha256).filter(Boolean);
  const sha = sums.length ? `${sums.join(' + ')}${e.hf ? ' (Hugging Face)' : ' (as read)'}` : 'not known';
  const path = `${backupsDirOf(drive)}\\${String(e.rel ?? '').split('/').join('\\')}`;
  return `${e.name} | ${e.quant || 'no quant'} | ${(Number(e.bytes) || 0).toLocaleString('en-US')} bytes | SHA-256 ${sha} | ${e.source || 'none (only copy)'} | ${path}`;
}

/** A backup drive's TOMLIN-backups.txt: its header (name, PC and letter, date, count, total), then one line per model. */
export function backupsText(o: { name: string; pc: string; drive: string; list: BackupEntry[]; at: Date }): string {
  const total = o.list.reduce((n, e) => n + (Number(e.bytes) || 0), 0);
  const lines = [
    `TOMLIN backups on ${o.name || 'a backup drive'}`,
    `PC: ${o.pc}, drive ${o.drive}`,
    `Written: ${dayOf(o.at)}`,
    `Models: ${o.list.length}, ${gbText(total)} (${total.toLocaleString('en-US')} bytes)`,
    '',
    'Name | Quant | Bytes | SHA-256 | Source | Path',
    ...[...o.list].sort((a, b) => a.name.localeCompare(b.name)).map(e => textLine(e, o.drive)),
  ];
  return `${lines.join('\r\n')}\r\n`;
}

export async function writeBackupsText(drive: string, text: string): Promise<void> {
  await mkdir(backupsDirOf(drive), { recursive: true });
  await writeAtomic(join(backupsDirOf(drive), BACKUPS_TEXT), text);
}

// ---- A backup copy ----

/** One model to back up: its files (rel inside a models folder: "chat/...", "image/...") and what it is. */
export interface BackupModel {
  name: string;
  kind: 'chat' | 'image';
  files: MoveFile[];
  source: string;
  /** Its id on this PC (a picture model's registry id), kept in its line. */
  id?: string;
}

/**
 * Copies one model's files into the drive's backups folder at their places, each checked (hashed as read, read back,
 * against Hugging Face's SHA-256 when known); the model it was copied from is never touched. A file already there whole
 * (its size) is kept. Never fills the 5 GB kept on the drive. Returns the entry for the drive's list, or why not (a
 * file whose copy failed is deleted there; the others copied stay, and are used by the next try). Before anything is
 * written: refused when the drive's list cannot be read, or holds a different model of this name (clashWhy).
 */
export async function backupModel(m: BackupModel, drive: string, o: { pc: string; state?: MoveState; signal?: AbortSignal; free?: (dir: string) => Promise<number> } = { pc: '' }): Promise<{ entry: BackupEntry | null; why: string }> {
  const s = o.state ?? idleMove();
  const dir = backupsDirOf(drive);
  const free = o.free ?? freeOn;
  const done: BackupFile[] = [];
  const r = await listToWrite(drive);
  if (r.why) return { entry: null, why: r.why };
  const list = r.list?.list ?? [];
  s.now = `${m.name} (checking what the drive holds)`;
  // Each file hashed once at most, whichever check asks first (the same file by any spelling of its path).
  const sums = new Map<string, Promise<string>>();
  const hash = (path: string) => {
    const key = samePlaceKey(path);
    if (!sums.has(key)) sums.set(key, hashFile(path, o.signal));
    return sums.get(key)!;
  };
  let inPlace = m.files.length > 0;
  const clash = await clashWhy(drive, list, { kind: m.kind, name: m.name, files: m.files }, { hash, taken: takenFilesOf(r.list), pre: true, own: true, grow: true }).catch((e: Error) => `the files on the drive could not be checked (${(e.message || String(e)).split('\n')[0].slice(0, 160)}), so nothing was changed`);
  if (o.signal?.aborted) return { entry: null, why: 'it was stopped' };
  if (clash) return { entry: null, why: clash };
  for (const f of m.files) {
    if (o.signal?.aborted) return { entry: null, why: 'it was stopped' };
    const dest = join(dir, ...f.rel.split('/'));
    const file = f.rel.split('/').pop()!;
    // Each step says its own words, never the drive check's above (the page shows the share done beside them).
    s.now = `${file} (checking the file there)`;
    // The model's own file is in the drive's models folder already: listed where it is, never copied onto itself.
    if (f.path && samePlaceKey(f.path) === samePlaceKey(dest)) {
      const want = /^[0-9a-f]{64}$/i.test(f.sha256 ?? '') ? f.sha256!.toLowerCase() : '';
      done.push({ rel: f.rel, bytes: f.bytes, sha256: want || (await hash(f.path)).toLowerCase() });
      s.got += f.bytes;
      continue;
    }
    inPlace = false;
    const there = await stat(dest).then(x => x.size, () => -1);
    // A file there was shown above to be this model's exactly (its SHA-256 matched, B4): kept, never copied over. Any
    // other file there refused the backup before anything was written.
    if (there >= 0) {
      const want = /^[0-9a-f]{64}$/i.test(f.sha256 ?? '') ? f.sha256!.toLowerCase() : '';
      const sum = want || (await hash(f.path)).toLowerCase();
      if (there !== f.bytes || (await hash(dest)).toLowerCase() !== sum) return { entry: null, why: unlistedWhy(f.rel) };
      done.push({ rel: f.rel, bytes: f.bytes, sha256: sum });
      s.got += f.bytes;
      continue;
    }
    await mkdir(join(dest, '..'), { recursive: true });
    s.now = `${file} (copying)`;
    const c = await copyChecked(f, dest, s, free, RESERVE, o.signal);
    if (c.why) return { entry: null, why: c.why };
    done.push({ rel: f.rel, bytes: f.bytes, sha256: (f.sha256 ?? c.sha256).toLowerCase() });
  }
  const rels = m.files.map(f => f.rel.split('/').slice(0, -1).join('/'));
  const entry: BackupEntry = {
    name: m.name,
    kind: m.kind,
    quant: quantOf(m.name),
    bytes: m.files.reduce((n, f) => n + f.bytes, 0),
    files: done,
    hf: m.files.length > 0 && m.files.every(f => /^[0-9a-f]{64}$/i.test(f.sha256 ?? '')),
    source: m.source,
    rel: rels[0] ?? m.kind,
    from: o.pc,
    at: new Date().toISOString(),
    ...(m.id ? { model: m.id } : {}),
    ...(inPlace ? { inPlace: true as const } : {}),
  };
  return { entry, why: '' };
}

/** One file a backup is to put on a drive: its place there, size, the SHA-256 known for it, and its path on this PC when it is here. */
export interface WantFile { rel: string; bytes: number; sha256?: string; path?: string }

const hex = (v: unknown): string => (typeof v === 'string' && /^[0-9a-f]{64}$/i.test(v) ? v.toLowerCase() : '');

/**
 * Why a backup of `m` must not go onto drive `drive`, whose list is `list` ('' when it may): a line of that kind and name
 * whose files are not this model's (other files, other sizes, or both SHA-256s known and different), or a file a line
 * names at a place this backup writes that is not the same file. Two models of one name are never on one drive: a backup
 * would write over the other's files or take its line, and the only copy could be lost. A SHA-256 known on one side only
 * is checked by hashing the other side (`hash`): the file on the drive, or this PC's own file (`path`); neither known, a
 * same size counts as the same model when it comes from another PC (its copy's check proves it), and this PC's own
 * file and the one there are both hashed. Every size is compared before anything is hashed. `taken`: places named by lines this TOMLIN cannot read (P0 same name).
 * `pre` (before anything is written): the drive itself is looked at too, and no file already at a place this backup
 * writes is ever written over unless it is this model's file exactly (its SHA-256 matches), listed or not; with no
 * `hash` (a send's first ask, inside a request) nothing is hashed, and the check after the copy decides. `own`: this
 * PC's own backup of its own model (backupModel, and only it) may put back a file that is simply missing. `grow`: a
 * line of this name may name fewer files than this backup (one made before side files went with their model), each of
 * them this model's: its line is made whole, never a second line.
 */
export async function clashWhy(drive: string, list: BackupEntry[], m: { kind: 'chat' | 'image'; name: string; files: WantFile[] }, o: { hash?: (path: string) => Promise<string>; sizeOf?: (path: string) => Promise<number>; taken?: (string | TakenFile)[]; pre?: boolean; own?: boolean; grow?: boolean } = {}): Promise<string> {
  const dir = backupsDirOf(drive);
  const sizeOf = o.sizeOf ?? (p => stat(p).then(s => s.size, () => -1));
  const sums = new Map<string, Promise<string>>();
  const sumOf = (path: string) => {
    if (!sums.has(path)) sums.set(path, o.hash!(path).then(x => x.toLowerCase()));
    return sums.get(path)!;
  };
  // The same file (its size is the same, checked first): 'differ' when both SHA-256s are known (or found) and differ,
  // 'gone' when the file there is missing or not whole: a backup with a file missing or damaged is never filled in or
  // written over by another backup of that name (delete it first), whatever SHA-256s are known.
  const same = async (w: WantFile, f: BackupFile): Promise<'same' | 'differ' | 'gone'> => {
    let a = hex(w.sha256);
    let b = hex(f.sha256);
    if (o.pre) {
      const at = join(dir, ...f.rel.split('/'));
      const there = await sizeOf(at);
      // The file is simply not there (deleted, or renamed away): this PC's own backup of this same model, shown by its
      // SHA-256 against the one written down, may put it back (backupModel copies only what is not there, and checks
      // the copy). A send or a pull never fills it in (A3c-P1-1), whatever it hashes or is sent: only backupModel says `own`.
      if (there < 0 && b && o.hash && o.own) {
        if (!a && w.path) a = await sumOf(w.path);
        return a && a === b ? 'same' : 'gone';
      }
      if (there !== f.bytes) return 'gone';
      if (a && !b) {
        if (o.hash) b = await sumOf(at);
      } else if (!a && b) {
        // Its SHA-256 not known before it comes (from another PC): the whole file there is not written over, and the
        // copy's check against that PC proves it.
        if (w.path && o.hash) a = await sumOf(w.path);
      } else if (!a && !b && w.path && o.hash) {
        // Neither known, this PC's own file: both read, so a same size alone never counts as the same file.
        a = await sumOf(w.path);
        b = await sumOf(at);
      }
    }
    return !a || !b || a === b ? 'same' : 'differ';
  };
  const base = (rel: string) => rel.split('/').pop()!.toLowerCase();
  const other = `a different model called ${m.name} is already backed up on this drive (its files there are not this model's), so nothing was changed. Delete that backup first to back this one up there`;
  // Each file of this model against the file it meets: in a line of this name (by file name), or at its place in any line.
  const pairs: { w: WantFile; f: BackupFile; of: string; named: boolean; found?: boolean }[] = [];
  for (const x of list.filter(e => e.kind === m.kind && e.name.toLowerCase() === m.name.toLowerCase())) {
    const xs = x.files ?? [];
    // `grow`: a line made before side files went with their model names fewer files, every one of them this model's.
    if (o.grow && xs.length && xs.length < m.files.length) {
      for (const f of xs) {
        const w = m.files.find(y => base(y.rel) === base(f.rel));
        if (!w) return other;
        pairs.push({ w, f, of: x.name, named: true });
      }
      continue;
    }
    if (xs.length !== m.files.length) return other;
    for (const w of m.files) {
      const f = xs.find(y => base(y.rel) === base(w.rel));
      if (!f) return other;
      pairs.push({ w, f, of: x.name, named: true });
    }
  }
  const taken = (o.taken ?? []).map(t => (typeof t === 'string' ? { rel: t, bytes: null, found: false } : t));
  for (const w of m.files) {
    const t = taken.find(x => x.rel.toLowerCase() === w.rel.toLowerCase());
    if (t && !t.found) return `${w.rel.split('/').pop()} is on this drive already as part of a backup this TOMLIN cannot read (made by a newer one, perhaps), so nothing was changed`;
    // A found file that is this model's file exactly (its size, then its SHA-256) is taken over by its line.
    if (t) pairs.push({ w, f: { rel: t.rel, bytes: t.bytes ?? -1, sha256: '' }, of: '', named: false, found: true });
    for (const x of list) {
      const f = (x.files ?? []).find(y => y.rel.toLowerCase() === w.rel.toLowerCase());
      if (f) pairs.push({ w, f, of: x.name, named: false });
    }
  }
  const said = (p: (typeof pairs)[number], r: 'differ' | 'gone') => {
    const file = p.w.rel.split('/').pop();
    if (p.found) return foundWhy(p.w.rel);
    if (r === 'gone') return `the backup of ${p.of} on this drive has ${file} missing or not whole, so it cannot be shown to be this model and nothing was changed. Delete that backup first to back this one up there`;
    return p.named ? other : `${file} is on this drive already as part of the backup of ${p.of}, and it is not the same file, so nothing was changed`;
  };
  // Every size first: nothing is hashed (a split model's part can be 50 GB) while a size already tells them apart.
  for (const p of pairs) if (p.f.bytes !== p.w.bytes) return said(p, 'differ');
  for (const p of pairs) {
    const r = await same(p.w, p.f);
    if (r !== 'same') return said(p, r);
  }
  if (!o.pre) return '';
  // The drive itself: a file at a place this backup writes, listed or not (another PC's backup whose line was lost, or a
  // newer TOMLIN's), is never written over: only this model's file exactly is used again.
  for (const w of m.files) {
    const at = join(dir, ...w.rel.split('/'));
    const size = await sizeOf(at);
    if (size < 0) continue;
    const listed = pairs.find(p => p.w === w && p.f.rel.toLowerCase() === w.rel.toLowerCase());
    const notThis = listed?.found ? foundWhy(w.rel) : listed ? `${w.rel.split('/').pop()} is on this drive already (the backup of ${listed.of}) and is not whole or not this model's file, so nothing was changed. Delete that backup first to back this one up there` : unlistedWhy(w.rel);
    if (size !== w.bytes) return notThis;
    const a = hex(w.sha256) || (w.path && o.hash ? await sumOf(w.path) : '');
    // Neither known (from another PC): it is not written over, and the copy's check against that PC proves it or not.
    if (a && o.hash && (await sumOf(at)) !== a) return notThis;
  }
  return '';
}

/**
 * Said when files already on a drive where a copy goes (`rels`, inside its backups folder) are not the same as the
 * files on `from`: they are never written over, so trying again cannot help until they are dealt with. Pure.
 */
export function occupiedWhy(rels: string[], from: string): string {
  const one = rels.length === 1;
  return `${rels.join(', ')} ${one ? 'is' : 'are'} on this drive already and ${one ? 'is' : 'are'} not the same as the file${one ? '' : 's'} on ${from}, so nothing was changed (${one ? 'it was' : 'they were'} left as ${one ? 'it is' : 'they are'}). It may be another PC's backup or a different model of that name: if it is not wanted, delete it first`;
}

/** Said when a file no line of the drive's list names is where a backup goes and is not that model's. Pure. */
export const unlistedWhy = (rel: string): string => `a file not in this drive's list is at ${rel} and is not this model, so nothing was changed. It may be another PC's backup: Mend the list in the drive's window lists such files under "Found on this drive", where one not wanted can be deleted`;

/**
 * The turn of drive `drive`'s list: each read-change-write of it (a backup recorded, one deleted, the drive named,
 * added or its list mended) runs in it, one at a time, so two at once never leave one of them unlisted.
 */
export const listTurn = <T>(drive: string, job: () => Promise<T>): Promise<T> => inFileTurn(`backups:${drive.toUpperCase()}`, job);

/** Files a backup being made now uses (full path in lower case, how many backups use it): no delete removes them (B5). */
const inUse = new Map<string, number>();
const usePath = (path: string): string => resolve(path).toLowerCase();

/**
 * Marks the files `rels` on drive `drive` as used by a backup being made, from before they are copied (or kept, when
 * already there) until the backup is listed: a delete of another backup that shares one leaves it. Returns the end of
 * that hold (once is enough; more do nothing).
 */
export function useFiles(drive: string, rels: string[]): () => void {
  const keys = rels.map(r => usePath(join(backupsDirOf(drive), ...r.split('/'))));
  for (const k of keys) inUse.set(k, (inUse.get(k) ?? 0) + 1);
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    for (const k of keys) {
      const n = (inUse.get(k) ?? 1) - 1;
      if (n > 0) inUse.set(k, n);
      else inUse.delete(k);
    }
  };
}

/** True while a backup being made uses the file at `path` (useFiles). */
export const fileInUse = (path: string): boolean => inUse.has(usePath(path));

/**
 * A backup made, written in drive `drive`'s list and its text file (in the list's turn). Why not ('' when written): a
 * list not read is never written, and the line of a different model of this name is never taken (`clash`).
 */
export function recordEntry(drive: string, k: { id: string; name: string }, entry: BackupEntry, pc: string, o: { grow?: boolean } = {}): Promise<{ why: string; clash: boolean }> {
  return listTurn(drive, async () => {
    const r = await listToWrite(drive);
    if (r.why) return { why: r.why, clash: false };
    const l = r.list ?? { id: k.id, name: k.name, list: [] as BackupEntry[] };
    // Its SHA-256s are known now (hashed as checked): held against the line of that name, sizes and sums.
    const clash = await clashWhy(drive, l.list, { kind: entry.kind, name: entry.name, files: entry.files ?? [] }, { taken: takenFilesOf(l), grow: o.grow });
    if (clash) return { why: clash, clash: true };
    // Its files found on the drive when the list was mended (shown above to be its own) are its line's now.
    const taken = takeFound(l.other, (entry.files ?? []).map(f => f.rel));
    const { other: _was, ...rest } = l;
    const next = withEntry({ ...rest, ...(taken ? { other: taken } : {}), id: k.id, name: k.name }, entry);
    await writeDriveList(drive, next);
    await writeBackupsText(drive, backupsText({ name: k.name, pc, drive, list: next.list, at: new Date() }));
    return { why: '', clash: false };
  });
}

/** True when a drive's backups.json is there but cannot be read (damaged, or held now): shown with "Mend the list". */
export async function listDamaged(drive: string): Promise<boolean> {
  const text = await readFile(join(backupsDirOf(drive), BACKUPS_JSON), 'utf8').then(t => t, (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : ''));
  return text !== null && !driveListFrom(text);
}

/**
 * Every file inside a drive's backups folder (its place there and size): links and junctions are not followed, nor a
 * folder that leads outside it; its own list, text file, lists kept aside and unfinished copies (.part, .tmp) left out.
 */
export async function filesOn(drive: string, dir = backupsDirOf(drive)): Promise<{ rel: string; bytes: number }[] & { deep: number }> {
  const top = await realpath(dir).catch(() => '');
  // `deep`: folders more than 64 deep, not looked into (said, never passed over in silence).
  const out = Object.assign([] as { rel: string; bytes: number }[], { deep: 0 });
  if (!top) return out;
  const walk = async (sub: string[]): Promise<void> => {
    if (sub.length > 64) {
      out.deep++;
      return;
    }
    const here = join(dir, ...sub);
    const real = await realpath(here).catch(() => '');
    const up = real ? relative(top, real) : '..';
    if (up.startsWith('..') || isAbsolute(up)) return;
    for (const e of await readdir(here, { withFileTypes: true }).catch(() => [])) {
      if (e.isSymbolicLink()) continue;
      const rel = [...sub, e.name];
      if (e.isDirectory()) await walk(rel);
      else if (e.isFile()) {
        if (!sub.length && (e.name === BACKUPS_JSON || e.name === BACKUPS_TEXT || e.name.startsWith(`${BACKUPS_JSON}.`))) continue;
        if (/\.(part|tmp)$/i.test(e.name)) continue;
        out.push({ rel: rel.join('/'), bytes: await stat(join(here, e.name)).then(x => x.size, () => 0) });
      }
    }
  };
  await walk([]);
  return out;
}

/**
 * "Mend the list" of a backup drive whose list cannot be read: the damaged file is kept beside it, as
 * backups.json.damaged-<time>, and in its place go this PC's last copy of that drive's list (`kept`, from
 * data/backup-lists.json, with the lines this TOMLIN cannot read), the lines of the damaged file that can still be read,
 * and one line holding every file on the drive that none of those names (another PC's backups made since, perhaps):
 * kept and written back as a line this TOMLIN cannot read, so no backup writes over or deletes them. With no copy here,
 * or one held now, nothing is changed and it is said. A list that reads has the files on the drive that no line names
 * added to it as found, the same way (so a file a refusal names can be seen and deleted).
 * The backups folder is the drive's models folder: a model this PC lists there (`ordinary`: its place) is never found.
 */
export function mendList(drive: string, k: { id: string; name: string }, kept: KeptList | undefined, pc: string, now = new Date(), ordinary: (rel: string) => boolean = () => false): Promise<{ ok: boolean; said: string }> {
  return listTurn(drive, async () => {
    const r = await listToWrite(drive);
    if (!r.why) {
      if (!r.list) return { ok: false, said: `${k.name} has no list of backups yet, so nothing was changed.` };
      const named = new Set([...r.list.list.flatMap(e => (e.files ?? []).map(f => f.rel)), ...takenOf(r.list)].map(x => x.toLowerCase()));
      const on = await filesOn(drive);
      const found = on.filter(f => !named.has(f.rel.toLowerCase()) && !ordinary(f.rel));
      const deep = on.deep ? ` ${on.deep} folder${on.deep === 1 ? ' was' : 's were'} more than 64 deep and not looked into.` : '';
      if (!found.length) return { ok: false, said: `The list of backups on ${k.name} can be read and names every file there, so nothing was changed.${deep}` };
      const next = { ...r.list, other: [...(r.list.other ?? []), { found: 'when the list was mended', at: now.toISOString(), files: found }] };
      await writeDriveList(drive, next);
      await writeBackupsText(drive, backupsText({ name: k.name, pc, drive, list: next.list, at: now }));
      return { ok: true, said: `${found.length} file${found.length === 1 ? '' : 's'} on ${k.name} that no line names ${found.length === 1 ? 'was' : 'were'} added to its list as found, so no backup writes over or deletes ${found.length === 1 ? 'it' : 'them'}: see "Found on this drive" in its window.${deep}` };
    }
    if (!r.damaged) return { ok: false, said: `${r.why.charAt(0).toUpperCase()}${r.why.slice(1)}.` };
    const list = Array.isArray(kept?.list) ? kept.list.filter(entryOk).map(withBytes) : null;
    if (!list) return { ok: false, said: `This PC has no copy of the list of backups on ${k.name}, so nothing was changed. The backups on it are still there; only their list cannot be read.` };
    const file = join(backupsDirOf(drive), BACKUPS_JSON);
    // What can still be read of the damaged file: its lines, when it holds a list.
    let lines: unknown[] = [];
    try {
      const text = await readFile(file, 'utf8');
      const j = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
      if (Array.isArray(j?.list)) lines = j.list;
    } catch {
      // nothing of it can be read
    }
    const same = (a: BackupEntry, b: BackupEntry) => a.kind === b.kind && a.name.toLowerCase() === b.name.toLowerCase();
    const read = lines.filter(entryOk).map(withBytes).filter(e => !list.some(x => same(x, e)));
    list.push(...read);
    const seen = new Set<string>();
    const other = [...(Array.isArray(kept?.other) ? kept.other : []), ...lines.filter(e => !entryOk(e))].filter(e => {
      const key = JSON.stringify(e);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const named = new Set([...list.flatMap(e => (e.files ?? []).map(f => f.rel)), ...takenOf({ id: k.id, name: k.name, list: [], other })].map(r => r.toLowerCase()));
    const on = await filesOn(drive);
    const found = on.filter(f => !named.has(f.rel.toLowerCase()) && !ordinary(f.rel));
    if (found.length) other.push({ found: 'when the list was mended', at: now.toISOString(), files: found.map(f => ({ rel: f.rel, bytes: f.bytes })) });
    const aside = `${file}.damaged-${now.toISOString().replace(/[:.]/g, '-')}`;
    try {
      await rename(file, aside);
    } catch (e) {
      return { ok: false, said: `The damaged list on ${k.name} could not be kept aside (${((e as Error).message || '').split('\n')[0].slice(0, 160)}), so nothing was changed.` };
    }
    await writeDriveList(drive, { id: k.id, name: k.name, list, ...(other.length ? { other } : {}) });
    await writeBackupsText(drive, backupsText({ name: k.name, pc, drive, list, at: now }));
    const n = (x: number, one: string) => `${x} ${one}${x === 1 ? '' : 's'}`;
    return {
      ok: true,
      said: `The list of backups on ${k.name} was put back from this PC's copy (${n(list.length - read.length, 'backup')}, as last seen here)${read.length ? `, with ${n(read.length, 'more backup')} still readable in the damaged file` : ''}.${found.length ? ` ${n(found.length, 'file')} on the drive that no line names (another PC's backups made since, perhaps) ${found.length === 1 ? 'was' : 'were'} kept in the list as found when it was mended, so no backup writes over or deletes ${found.length === 1 ? 'it' : 'them'}.` : ''} The damaged file was kept beside it as ${basename(aside)}.${on.deep ? ` ${on.deep} folder${on.deep === 1 ? ' was' : 's were'} more than 64 deep and not looked into.` : ''}`,
    };
  });
}

/**
 * A file found on the drive when its list was mended, deleted at the person's word (asked first on the page): never one
 * a line names too (then it only leaves the found line), never outside the drive's backups folder.
 */
export function dropFound(drive: string, k: { id: string; name: string }, rel: string, pc: string): Promise<{ ok: boolean; said: string }> {
  return listTurn(drive, async () => {
    const r = await listToWrite(drive);
    if (r.why) return { ok: false, said: `${r.why.charAt(0).toUpperCase()}${r.why.slice(1)}.` };
    const l = r.list;
    const f = foundOf(l).find(x => x.rel.toLowerCase() === rel.toLowerCase());
    if (!l || !f) return { ok: false, said: `${rel} is not listed as found on ${k.name} any more.` };
    const dir = backupsDirOf(drive);
    const path = join(dir, ...f.rel.split('/'));
    const top = await realpath(dir).catch(() => '');
    const up = top ? relative(top, await realpath(dirname(path)).catch(() => '')) : '..';
    if (f.rel.split('/').some(p => !p || p === '.' || p === '..') || up.startsWith('..') || isAbsolute(up)) return { ok: false, said: `${f.rel} is not inside ${k.name}'s backups folder, so it was not deleted.` };
    const named = new Set([...l.list.flatMap(e => (e.files ?? []).map(x => x.rel)), ...takenFilesOf(l).filter(x => !x.found).map(x => x.rel)].map(x => x.toLowerCase()));
    const keep = named.has(f.rel.toLowerCase());
    if (!keep) await rm(path, { force: true });
    const { other: _was, ...rest } = l;
    const left = takeFound(l.other, [f.rel]);
    await writeDriveList(drive, { ...rest, ...(left ? { other: left } : {}) });
    await writeBackupsText(drive, backupsText({ name: k.name, pc, drive, list: l.list, at: new Date() }));
    return { ok: true, said: keep ? `${f.rel} is part of a backup on ${k.name}, so it was not deleted; it is no longer shown as found.` : `${f.rel} was deleted from ${k.name}.` };
  });
}

/**
 * A refusal trying again cannot help (another model of that name on the drive, or a file in the way that is not this
 * model's): it holds until the drive's list or those files change. Told by its words. Pure.
 */
export const stuckWhy = (why: string): boolean => /on the same disk as [A-Z]:, so a copy there would not be a backup|a different model called |a file not in this drive's list is at |is on this drive already|is on this drive but not in its list|missing or not whole, so it cannot be shown|cannot read \(made by a newer one|not the same as the file/.test(why);

/** What a drive's list and the files at `rels` are now (size and time of each): a refusal holds while this stays the same. */
export async function driveSig(drive: string, rels: string[]): Promise<string> {
  const dir = backupsDirOf(drive);
  const one = (p: string) => stat(p).then(x => `${x.size}:${x.mtimeMs}`, () => '-');
  return (await Promise.all([one(join(dir, BACKUPS_JSON)), ...rels.map(r => one(join(dir, ...r.split('/'))))])).join('|');
}

/**
 * Backups refused for what is on a drive (stuckWhy), remembered per drive and model with what the drive was then
 * (`check`): Auto backups pass them over, with the reason, until that changes, so a 50 GB file is not hashed again
 * every round. Asking for one by hand forgets it and tries again.
 */
export class Refusals {
  private readonly held = new Map<string, { why: string; sig: string; check: () => Promise<string> }>();
  private static key(driveId: string, m: { kind: string; name: string; bytes?: number }): string {
    return `${driveId}|${m.kind}|${m.name.toLowerCase()}|${m.bytes ?? 0}`;
  }
  async remember(driveId: string, m: { kind: string; name: string; bytes?: number }, why: string, check: () => Promise<string>): Promise<void> {
    this.held.set(Refusals.key(driveId, m), { why, sig: await check().catch(() => ''), check });
  }
  forget(driveId: string, m: { kind: string; name: string; bytes?: number }): void {
    this.held.delete(Refusals.key(driveId, m));
  }
  /** Why it was refused, while nothing it depends on has changed ('' when it may be tried again). */
  async still(driveId: string, m: { kind: string; name: string; bytes?: number }): Promise<string> {
    const k = Refusals.key(driveId, m);
    const h = this.held.get(k);
    if (!h) return '';
    if (h.sig && (await h.check().catch(() => '')) === h.sig) return h.why;
    this.held.delete(k);
    return '';
  }
}

/** A drive's list with `e` added (a model backed up again replaces its line). Pure. */
export const withEntry = (l: DriveList, e: BackupEntry): DriveList => ({ ...l, list: [...l.list.filter(x => !(x.name.toLowerCase() === e.name.toLowerCase() && x.kind === e.kind)), e] });

/** Where a model can be got again, in words for its line. Pure. */
export function sourceText(s: { repo?: string; rev?: string; via?: string } | undefined): string {
  if (!s) return 'none (only copy)';
  if (s.via === 'torrent') return s.repo ? `torrent (${s.repo})` : 'torrent';
  if (s.repo) return `Hugging Face ${s.repo}${s.rev ? ` @ ${s.rev}` : ''}`;
  return 'none (only copy)';
}

// ---- Linked PCs (phase 3): what a PC says of its backup drives in its hello, and where a backup is copied from ----

/** One backup on a linked PC's drive, as its hello says it. */
export interface HelloBackup { name: string; kind: 'chat' | 'image'; quant: string; bytes: number; sha256: string; source: string; rel: string; from: string; at: string; file?: string; model?: string; inPlace?: true }

/** One backup drive of a linked PC, as its hello says it (`backupDrives`; absent from an older TOMLIN). */
export interface HelloBackupDrive {
  id: string;
  name: string;
  serial: string;
  /** The physical disk it was made on (src/diskid.ts); an older TOMLIN sends none. */
  disk?: { model: string; serial: string };
  /** The letter it has now, or had when last seen. */
  letter: string;
  plugged: boolean;
  lastSeen: string;
  total: number | null;
  free: number | null;
  auto: boolean;
  cap: number;
  list: HelloBackup[];
  /** Files its list names that are not there whole, by model (`differ`: those there at another size). */
  missing: { name: string; files: string[]; differ?: string[] }[];
  /** The backup copying to it there now, or the last that ended (absent: none since that PC started). */
  copy?: { state: string; now: string; got: number; bytes: number; waiting: string[]; said: string };
  /** Its list is there but cannot be read: "Mend the list" is offered. */
  damaged?: boolean;
  /** Files found on it when its list was mended (no backup's yet). */
  found?: { rel: string; bytes: number }[];
}

/** The tag in `can` of a TOMLIN that takes backups to its drives from a linked PC. */
export const BACKUP_CAN = 'backup-drives';

/** The first TOMLIN whose drives take "Mend the list" (and deleting a found file) asked from a linked PC. */
export const MEND_FROM = '2.3.41';

/** Whether a linked PC of this version mends its drives' lists when asked (an older one answers 400). Pure. */
export function mendsLists(version: unknown): boolean {
  if (typeof version !== 'string' || !/^\d{1,4}(\.\d{1,6}){1,3}$/.test(version)) return false;
  const x = version.split('.').map(Number);
  const y = MEND_FROM.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return true;
}

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);
const isLetter = (v: string) => /^[A-Z]:$/.test(v);

/**
 * A hello's `backupDrives` cleaned (a linked PC's word: kept only in the shapes and sizes expected). Undefined when it
 * sent none (an older TOMLIN, which cannot back up to its drives); [] when it has no backup drive. Pure.
 */
export function cleanBackupDrives(v: unknown): HelloBackupDrive[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out: HelloBackupDrive[] = [];
  for (const raw of v.slice(0, 32)) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const id = str(r.id, 40);
    if (!/^[\w-]{1,40}$/.test(id) || out.some(x => x.id === id)) continue;
    const letter = str(r.letter, 2).toUpperCase();
    const list: HelloBackup[] = (Array.isArray(r.list) ? r.list.slice(0, 2000) : [])
      .filter((e: unknown): e is Record<string, unknown> => !!e && typeof e === 'object' && typeof (e as Record<string, unknown>).name === 'string' && !!(e as Record<string, unknown>).name)
      .map((e: Record<string, unknown>) => ({ name: str(e.name, 200), kind: e.kind === 'image' ? 'image' as const : 'chat' as const, quant: str(e.quant, 40), bytes: num(e.bytes), sha256: /^[0-9a-f]{64}( \+ [0-9a-f]{64})*$/i.test(str(e.sha256, 2000)) ? str(e.sha256, 2000).toLowerCase() : '', source: str(e.source, 300), rel: str(e.rel, 300), from: str(e.from, 60), at: !Number.isNaN(Date.parse(str(e.at, 40))) ? str(e.at, 40) : '', ...(/^[\w .()+,'[\]-]{1,200}$/.test(str(e.file, 200)) ? { file: str(e.file, 200) } : {}), ...(/^[\w./:@+-]{1,200}$/.test(str(e.model, 200)) ? { model: str(e.model, 200) } : {}), ...(e.inPlace === true ? { inPlace: true as const } : {}) }));
    const missing = (Array.isArray(r.missing) ? r.missing.slice(0, 2000) : [])
      .filter((m: unknown): m is Record<string, unknown> => !!m && typeof m === 'object' && typeof (m as Record<string, unknown>).name === 'string')
      .map((m: Record<string, unknown>) => {
        const names = (v: unknown) => (Array.isArray(v) ? v.slice(0, 64) : []).filter((f: unknown): f is string => typeof f === 'string').map(f => f.slice(0, 200));
        const differ = names(m.differ);
        return { name: str(m.name, 200), files: names(m.files), ...(differ.length ? { differ } : {}) };
      });
    const c = r.copy && typeof r.copy === 'object' ? (r.copy as Record<string, unknown>) : null;
    out.push({
      id,
      name: str(r.name, 60) || 'Backup drive',
      serial: /^[0-9A-F]{1,16}$/i.test(str(r.serial, 16)) ? str(r.serial, 16).toUpperCase() : '',
      letter: isLetter(letter) ? letter : '',
      plugged: r.plugged === true && isLetter(letter),
      lastSeen: !Number.isNaN(Date.parse(str(r.lastSeen, 40))) ? str(r.lastSeen, 40) : '',
      total: numOrNull(r.total),
      free: numOrNull(r.free),
      auto: r.auto === true,
      cap: num(r.cap),
      list,
      missing,
      ...(r.damaged === true ? { damaged: true } : {}),
      ...(Array.isArray(r.found) && r.found.length ? { found: r.found.slice(0, 2000).filter((f: unknown): f is Record<string, unknown> => !!f && typeof f === 'object' && typeof (f as Record<string, unknown>).rel === 'string').map(f => ({ rel: str(f.rel, 600), bytes: num(f.bytes) })) } : {}),
      ...(c ? { copy: { state: ['moving', 'done', 'stopped', 'idle'].includes(str(c.state, 10)) ? str(c.state, 10) : 'idle', now: str(c.now, 200), got: num(c.got), bytes: num(c.bytes), waiting: (Array.isArray(c.waiting) ? c.waiting.slice(0, 500) : []).filter((x: unknown): x is string => typeof x === 'string').map(x => x.slice(0, 200)), said: str(c.said, 400) } } : {}),
    });
  }
  return out;
}

/** Why backups to a linked PC's drives cannot be made from here now ('' when they can). Pure. */
export function linkedBackupWhy(p: { name: string; ok: boolean; guest?: boolean; can?: string[]; backupDrives?: HelloBackupDrive[]; allow?: { receive?: boolean } | null }): string {
  if (p.guest) return `You are a guest on "${p.name}": its drives are its owner's.`;
  if (!p.ok) return 'Not answering now.';
  if (!p.backupDrives || !(p.can ?? []).includes(BACKUP_CAN)) return `"${p.name}" runs an older TOMLIN: update it to back up here.`;
  if (p.allow && p.allow.receive === false) return `"${p.name}" does not take models from other PCs now (its owner ticks "Accept models from linked PCs" there).`;
  return '';
}

/** A model's name as a backup names it, from a chat model's file ("Qwen3-8B-Q4_K_M-00001-of-00002.gguf" -> "Qwen3-8B-Q4_K_M"). */
export const chatNameOf = (file: string): string => (file.replace(/\\/g, '/').split('/').pop() ?? '').replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/i, '');

/** Where one copy of a model is: a PC ('here' or a linked PC's id) and the model's id there. */
export interface ModelCopy { pc: string; id: string }

/** One model wherever it is: each PC's copy of the same file counted once (chat: name and size; picture: its id). */
export interface MergedModel { kind: 'chat' | 'image'; name: string; bytes: number; copies: ModelCopy[] }

/** The key one model shares across PCs. */
export const mergeKey = (m: { kind: 'chat' | 'image'; id: string; name: string; bytes: number }): string => (m.kind === 'image' ? `image:${m.id}` : `chat:${onceKey(m)}`);

/**
 * Every PC's models as one list: the same file on several PCs is one model with a copy on each (so it is counted, ticked
 * and backed up once). This PC's ('here') first, then in the order given. Pure.
 */
export function mergeModels(perPc: { pc: string; models: { kind: 'chat' | 'image'; id: string; name: string; bytes: number }[] }[]): MergedModel[] {
  const by = new Map<string, MergedModel>();
  for (const p of [...perPc.filter(x => x.pc === 'here'), ...perPc.filter(x => x.pc !== 'here')]) {
    for (const m of p.models) {
      const k = mergeKey(m);
      const had = by.get(k);
      if (had) {
        if (!had.copies.some(c => c.pc === p.pc)) had.copies.push({ pc: p.pc, id: m.id });
      } else by.set(k, { kind: m.kind, name: m.name, bytes: m.bytes, copies: [{ pc: p.pc, id: m.id }] });
    }
  }
  return [...by.values()];
}

/**
 * Which copy a backup to a drive on PC `to` is made from: the copy on that PC itself (no network), else this PC's
 * (sent from here), else a linked PC that answers and lets its models be copied (`ready`: why not, '' when it can).
 * Null when none can be used. Pure.
 */
export function pickSource(copies: ModelCopy[], to: string, ready: (pc: string) => string = () => ''): ModelCopy | null {
  const same = copies.find(c => c.pc === to);
  if (same) return same;
  const here = copies.find(c => c.pc === 'here');
  if (here) return here;
  return copies.find(c => c.pc !== to && !ready(c.pc)) ?? null;
}

/** A drive's entry as the hello says it: its files' SHA-256 joined, no paths of this PC. Pure. */
export const helloEntry = (e: BackupEntry): HelloBackup => ({
  name: e.name, kind: e.kind, quant: e.quant, bytes: e.bytes, sha256: (e.files ?? []).map(f => f.sha256).filter(Boolean).join(' + '), source: e.source, rel: e.rel, from: e.from, at: e.at,
  ...(e.files?.[0] ? { file: e.files[0].rel.split('/').pop()! } : {}), ...(e.model ? { model: e.model } : {}), ...(e.inPlace ? { inPlace: true as const } : {}),
});

/**
 * A backup as Model storage's map matches it to the model shown in its drive's box: a chat model by its first file's
 * whole place inside the drive's models folder ("chat:chat/pub/x.gguf"), never by its file name alone (another model of
 * that file name in another folder there is not this backup); a picture model by its registry id. Pure.
 */
export const mapKeyOfBackup = (e: { kind: string; name: string; rel: string; file?: string; model?: string }): string =>
  e.kind === 'image' ? `image:${String(e.model || e.name).replace(/\\/g, '/').split('/').pop()!.toLowerCase()}` : `chat:${`${e.rel}/${e.file || `${e.name}.gguf`}`.replace(/\\/g, '/').toLowerCase()}`;

/** A model of the map's drive box, keyed as mapKeyOfBackup (a chat model's id is its place inside the chat folder). Pure. */
export const mapKeyOfModel = (kind: string, id: string): string =>
  kind === 'image' ? `image:${id.replace(/\\/g, '/').split('/').pop()!.toLowerCase()}` : `chat:chat/${id.replace(/\\/g, '/').toLowerCase()}`;

/**
 * A path inside a backups folder as sent between PCs ("chat/x/y.gguf"): kept only when it is one, else null. Each part
 * is a name Windows allows (accents, '#', '&' and the like are), never '.', '..', a reserved character, a control
 * character, a trailing dot or space, or a device name (CON, NUL, COM1 ...). within() in the server still checks that
 * the path stays inside its folder. Pure.
 */
export function safeRel(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 300) return null;
  const parts = v.split('/');
  if (parts.length < 2 || (parts[0] !== 'chat' && parts[0] !== 'image')) return null;
  if (parts.some(p => !p || p.length > 120 || p === '.' || p === '..' || /[<>:"|?*\\\u0000-\u001f]/.test(p) || /[. ]$/.test(p) || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(p))) return null;
  return v;
}

/** Why a linked PC is refused at a backup door ('' when it may go on). Pure. */
export function backupDoorWhy(o: { door: string; name: string; receive: boolean; away: boolean; can: boolean }): { status: number; error: string } | null {
  if (!o.can) return { status: 400, error: `${o.name} cannot keep backups for another PC.` };
  if (o.door === '/worker/backups-text') return null;
  if (!o.receive) return { status: 403, error: `${receiveRefused(o.name)}.` };
  if (o.away) return { status: 503, error: `${o.name} is being used by its owner for now. Try again later.` };
  return null;
}

/** A wire to a linked PC that sends a model into a backup drive's folder there: the copy doors' words, the backup doors' paths. */
export function backupWire(base: Wire, extra: { drive: string; rels: string[]; sums?: Record<string, string> }): Wire {
  const op = (path: string) => (path === '/worker/carry-offer' ? 'offer' : path === '/worker/carry-sum' ? 'sum' : path === '/worker/carry-drop' ? 'drop' : '');
  // The SHA-256s known here (by file name) go with the offer only, so the other PC can refuse a different model of that
  // name before anything is sent (an older TOMLIN there passes them over); never with each piece.
  const { sums, ...rest } = extra;
  return {
    ask: (path, b) => (op(path) ? base.ask('/worker/backups-push', { ...b, ...rest, ...(op(path) === 'offer' && sums && Object.keys(sums).length ? { sums } : {}), op: op(path) }) : Promise.reject(new Error(`${path} is not a backup door.`))),
    getPiece: () => Promise.reject(new Error('a backup is sent, not fetched.')),
    putPiece: (path, b, piece) => (path === '/worker/carry-put' ? base.putPiece('/worker/backups-put', { ...b, ...rest }, piece) : Promise.reject(new Error(`${path} is not a backup door.`))),
  };
}


// ---- Auto backups, marks and warnings (phase 4): pure ----

const TB = 2 ** 40;
/** A size for a line about many models: "1.9 TB" from 1 TB, "13 GB" / "9.5 GB" from 1 GB, else whole MB ("240 MB"). */
export const sizeText = (n: number): string => (n >= TB ? `${(n / TB).toFixed(1)} TB` : n >= GB ? `${(n / GB).toFixed(n >= 10 * GB ? 0 : 1)} GB` : `${Math.max(1, Math.round(Math.max(0, n) / 2 ** 20))} MB`);

/** One model as Auto backups weighs it: every PC's copies counted once (mergeModels). */
export interface AutoModel {
  kind: 'chat' | 'image';
  id: string;
  name: string;
  bytes: number;
  /** The hires that use it (any PC). */
  staff: string[];
  /** Where it can be got again, in words (sourceText; "not known here" for a model seen only on a linked PC). */
  source: string;
  /** How many PCs hold an ordinary copy. */
  copies: number;
  /** When it last answered or drew on any PC (ms), null when never recorded. */
  usedAt: number | null;
}

/** It can be downloaded again (Hugging Face or a torrent); not known counts as not. Pure. */
export const canGetAgain = (source: string): boolean => /^(Hugging Face|torrent)/.test(source);

/**
 * What Auto backups put on one drive, in order: (1) models that cannot be got again and have no other copy, (2) models
 * staff use, one quant each (the quant they use), (3) the rest, most used first. A model backed up already (on any
 * backup drive, `backedUp`: onceKey) is not taken again. Never past the room (the 5 GB kept is out of it already) nor
 * the cap (`cap` bytes in all on the drive, 0: no cap; `used`: what its backups take now). A model that does not fit is
 * passed over and the next tried. `left`: the models with no backup that were not picked. Pure.
 */
export function autoPlan(o: { models: AutoModel[]; backedUp: Set<string>; room: number; cap: number; used: number }): { pick: AutoModel[]; left: AutoModel[]; tiers: Record<string, 1 | 2 | 3> } {
  const limit = Math.min(Math.max(0, o.room), o.cap > 0 ? Math.max(0, o.cap - o.used) : Infinity);
  const cands = countOnce(o.models.filter(m => !o.backedUp.has(onceKey(m)))).items;
  const byUse = (a: AutoModel, b: AutoModel) => (b.usedAt ?? -1) - (a.usedAt ?? -1) || a.name.localeCompare(b.name);
  const tier1 = cands.filter(m => !canGetAgain(m.source) && m.copies <= 1).sort(byUse);
  const rest = cands.filter(m => !tier1.includes(m));
  const tier2: AutoModel[] = [];
  for (const g of groupQuants(rest)) {
    const used = g.quants.filter(q => q.staff.length).sort((a, b) => b.staff.length - a.staff.length || byUse(a, b));
    if (used[0]) tier2.push(used[0]);
  }
  tier2.sort(byUse);
  const tier3 = rest.filter(m => !tier2.includes(m)).sort(byUse);
  const tiers: Record<string, 1 | 2 | 3> = {};
  const pick: AutoModel[] = [];
  let left = limit;
  for (const [n, list] of [[1, tier1], [2, tier2], [3, tier3]] as const) {
    for (const m of list) {
      tiers[onceKey(m)] = n;
      if (m.bytes > left) continue;
      pick.push(m);
      left -= m.bytes;
    }
  }
  return { pick, left: cands.filter(m => !pick.includes(m)), tiers };
}

/** The one warning line for what Auto backups could not fit: "14 models (1.9 TB) have no backup" ('' for none). Pure. */
export function noBackupLine(left: { bytes: number }[]): string {
  if (!left.length) return '';
  const bytes = left.reduce((n, m) => n + m.bytes, 0);
  return `${left.length} model${left.length === 1 ? '' : 's'} (${sizeText(bytes)}) ${left.length === 1 ? 'has' : 'have'} no backup`;
}

/** The buttons of the warning when a backup copy is dragged off its backup drive, in order. */
export const BACKUP_MOVE_BUTTONS = ['Move anyway', 'Copy instead', 'Cancel'] as const;

/**
 * The warning when a backup copy is dragged onto another drive (within the backup drive: none). Move anyway makes it an
 * ordinary copy; `others`: how many other backups of it there are (0: it then has none). Pure.
 */
export function backupMoveText(o: { name: string; pc: string; drive: string; others: number }): string {
  const after = o.others ? `${o.name} keeps ${o.others === 1 ? 'its other backup' : `its ${o.others} other backups`}.` : `${o.name} then has no backup.`;
  return `This copy is a backup (on ${o.pc} ${o.drive}, the backup drive). Moving it takes it off the backup drive: it becomes an ordinary copy, and ${after} Copy instead leaves the backup where it is.`;
}

/** The question before a backup is deleted. Pure. */
export function backupDeleteText(o: { name: string; pc: string; drive: string; others: number }): string {
  if (!o.others) return `This is the only backup of ${o.name}. Delete it anyway?`;
  return `Delete the backup of ${o.name} from ${o.pc} ${o.drive}? ${o.others === 1 ? 'Its other backup stays.' : `Its ${o.others} other backups stay.`}`;
}

/** Said when the last ordinary copy of a model is gone and a backup of it is left. Pure. */
export const onlyCopyText = (o: { name: string; pc: string; drive: string }): string => `The backup of ${o.name} on ${o.pc} ${o.drive} is now the only copy.`;

