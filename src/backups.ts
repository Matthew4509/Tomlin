// Backup drives (Model storage, Backups): drives chosen to hold a second copy of models. A backup is never loaded
// from and never in a model list: it sits in <drive>\TOMLIN\backups (chat\ and image\ inside, the same places as a
// models folder), away from <drive>\TOMLIN\models, so Move, downloads and the model lists never see it. Beside the
// copies: backups.json (the drive's id and what it holds, for TOMLIN) and TOMLIN-backups.txt (the same, to read).
// A drive is known again by the id in its backups.json, its volume serial number the second check, never its letter.
// The pure parts (room, counts once, quants grouped, One per model, fit, the text file) are tested in
// test/backups.test.ts; the server's side is src/server/backups.ts.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { writeAtomic } from './atomic.ts';
import { gbText } from './bytes.ts';
import { type Wire, receiveRefused } from './carry.ts';
import { DRIVE_PARENT, type MoveFile, type MoveState, copyChecked, freeOn, idleMove } from './modelhome.ts';
import { quantOf, stemOf } from './quantfit.ts';

const GB = 2 ** 30;
/** Kept free on a backup drive for the system: never filled. */
export const RESERVE = 5 * GB;
export const BACKUPS_DIR = 'backups';
export const BACKUPS_JSON = 'backups.json';
export const BACKUPS_TEXT = 'TOMLIN-backups.txt';

/** "F:" -> "F:\TOMLIN\backups". */
export const backupsDirOf = (drive: string): string => `${drive}\\${DRIVE_PARENT}\\${BACKUPS_DIR}`;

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
}

/** What a backup drive holds (<drive>\TOMLIN\backups\backups.json). */
export interface DriveList { id: string; name: string; list: BackupEntry[] }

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

  async read(): Promise<BackupDrive[]> {
    return drivesFromText(await readFile(this.file, 'utf8').catch(() => ''));
  }

  async write(list: BackupDrive[]): Promise<void> {
    await writeAtomic(this.file, JSON.stringify({ drives: list }, null, 1));
  }
}

/** What each backup drive held when last seen (data/backup-lists.json), so an unplugged drive's models still count. */
export interface KeptList { list: BackupEntry[]; total: number; free: number }

export async function readKeptLists(file: string): Promise<Record<string, KeptList>> {
  try {
    const j = JSON.parse(await readFile(file, 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch {
    return {};
  }
}

/** Keeps what a drive holds now; written only when it changed (free space to the nearest GB, so it is not rewritten for every small change). */
export async function keepList(file: string, id: string, k: KeptList): Promise<void> {
  const all = await readKeptLists(file);
  const near = (v: KeptList | undefined) => v && JSON.stringify([v.list, v.total, Math.round(v.free / GB)]);
  if (near(all[id]) === near(k)) return;
  await writeAtomic(file, JSON.stringify({ ...all, [id]: k }, null, 1));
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

/** A drive's backups.json read (null: none there, or not readable). Entries that are not safe are left out. */
export function driveListFrom(text: string): DriveList | null {
  try {
    const j = JSON.parse(text);
    if (!j || typeof j.id !== 'string' || !j.id) return null;
    return { id: j.id, name: String(j.name ?? ''), list: Array.isArray(j.list) ? j.list.filter(entryOk).map(withBytes) : [] };
  } catch {
    return null;
  }
}

export async function readDriveList(drive: string): Promise<DriveList | null> {
  return driveListFrom(await readFile(join(backupsDirOf(drive), BACKUPS_JSON), 'utf8').catch(() => ''));
}

export async function writeDriveList(drive: string, l: DriveList): Promise<void> {
  await mkdir(backupsDirOf(drive), { recursive: true });
  await writeAtomic(join(backupsDirOf(drive), BACKUPS_JSON), JSON.stringify(l, null, 1));
}

// ---- Finding a drive again ----

/** A drive plugged in now: its letter, serial and the id in its backups.json (null: none there). */
export interface SeenDrive { drive: string; serial: string; id: string | null }

/**
 * Where a kept backup drive is now (its letter), or null when it is not plugged in: the drive whose backups.json holds
 * its id (two such: the one whose serial matches too), else a drive with its serial and no backups.json of another
 * drive (its file was lost). Its old letter means nothing: a USB drive is E: one day and F: the next. Pure.
 */
export function locate(k: Pick<BackupDrive, 'id' | 'serial'>, seen: SeenDrive[]): string | null {
  const byId = seen.filter(s => s.id === k.id);
  if (byId.length) return (byId.find(s => k.serial && s.serial === k.serial) ?? byId[0]).drive;
  if (!k.serial) return null;
  return seen.find(s => s.serial === k.serial && !s.id)?.drive ?? null;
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

/** The files a drive's list names that are not there whole (missing, or not the size written down), by model. */
export async function missingOn(drive: string, l: DriveList, size: (p: string) => Promise<number> = p => stat(p).then(s => s.size, () => -1)): Promise<{ name: string; files: string[] }[]> {
  const out: { name: string; files: string[] }[] = [];
  for (const e of l.list) {
    const bad: string[] = [];
    for (const f of e.files ?? []) if ((await size(join(backupsDirOf(drive), ...f.rel.split('/')))) !== f.bytes) bad.push(f.rel.split('/').pop()!);
    if (bad.length) out.push({ name: e.name, files: bad });
  }
  return out;
}

// ---- Sums for the page (pure) ----

/** What a drive has room for: its free space less the 5 GB kept for the system (never below 0). */
export const roomOf = (free: number, reserve = RESERVE): number => Math.max(0, free - reserve);

/** The key two copies of one file share wherever they are: its name (any case) and size. */
export const onceKey = (m: { name: string; bytes: number }): string => `${m.name.toLowerCase()}|${m.bytes}`;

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
 * file whose copy failed is deleted there; the others copied stay, and are used by the next try).
 */
export async function backupModel(m: BackupModel, drive: string, o: { pc: string; state?: MoveState; signal?: AbortSignal; free?: (dir: string) => Promise<number> } = { pc: '' }): Promise<{ entry: BackupEntry | null; why: string }> {
  const s = o.state ?? idleMove();
  const dir = backupsDirOf(drive);
  const free = o.free ?? freeOn;
  const done: BackupFile[] = [];
  for (const f of m.files) {
    if (o.signal?.aborted) return { entry: null, why: 'it was stopped' };
    const dest = join(dir, ...f.rel.split('/'));
    s.now = f.rel.split('/').pop()!;
    const there = await stat(dest).then(x => x.size, () => -1);
    if (there === f.bytes) {
      // Copied whole by an earlier try (its check passed then): kept, with the SHA-256 it was checked against.
      const was = (await readDriveList(drive))?.list.flatMap(e => e.files ?? []).find(x => x.rel === f.rel);
      done.push({ rel: f.rel, bytes: f.bytes, sha256: f.sha256 ?? was?.sha256 ?? '' });
      s.got += f.bytes;
      continue;
    }
    await mkdir(join(dest, '..'), { recursive: true });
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
  };
  return { entry, why: '' };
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
export interface HelloBackup { name: string; kind: 'chat' | 'image'; quant: string; bytes: number; sha256: string; source: string; rel: string; from: string; at: string; file?: string; model?: string }

/** One backup drive of a linked PC, as its hello says it (`backupDrives`; absent from an older TOMLIN). */
export interface HelloBackupDrive {
  id: string;
  name: string;
  serial: string;
  /** The letter it has now, or had when last seen. */
  letter: string;
  plugged: boolean;
  lastSeen: string;
  total: number | null;
  free: number | null;
  auto: boolean;
  cap: number;
  list: HelloBackup[];
  /** Files its list names that are not there whole, by model. */
  missing: { name: string; files: string[] }[];
  /** The backup copying to it there now, or the last that ended (absent: none since that PC started). */
  copy?: { state: string; now: string; got: number; bytes: number; waiting: string[]; said: string };
}

/** The tag in `can` of a TOMLIN that takes backups to its drives from a linked PC. */
export const BACKUP_CAN = 'backup-drives';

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
      .map((e: Record<string, unknown>) => ({ name: str(e.name, 200), kind: e.kind === 'image' ? 'image' as const : 'chat' as const, quant: str(e.quant, 40), bytes: num(e.bytes), sha256: /^[0-9a-f]{64}( \+ [0-9a-f]{64})*$/i.test(str(e.sha256, 2000)) ? str(e.sha256, 2000).toLowerCase() : '', source: str(e.source, 300), rel: str(e.rel, 300), from: str(e.from, 60), at: !Number.isNaN(Date.parse(str(e.at, 40))) ? str(e.at, 40) : '', ...(/^[\w .()+,'[\]-]{1,200}$/.test(str(e.file, 200)) ? { file: str(e.file, 200) } : {}), ...(/^[\w./:@+-]{1,200}$/.test(str(e.model, 200)) ? { model: str(e.model, 200) } : {}) }));
    const missing = (Array.isArray(r.missing) ? r.missing.slice(0, 2000) : [])
      .filter((m: unknown): m is Record<string, unknown> => !!m && typeof m === 'object' && typeof (m as Record<string, unknown>).name === 'string')
      .map((m: Record<string, unknown>) => ({ name: str(m.name, 200), files: (Array.isArray(m.files) ? m.files.slice(0, 64) : []).filter((f: unknown): f is string => typeof f === 'string').map(f => f.slice(0, 200)) }));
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
export const helloEntry = (e: BackupEntry): HelloBackup => ({ name: e.name, kind: e.kind, quant: e.quant, bytes: e.bytes, sha256: (e.files ?? []).map(f => f.sha256).filter(Boolean).join(' + '), source: e.source, rel: e.rel, from: e.from, at: e.at, ...(e.files?.[0] ? { file: e.files[0].rel.split('/').pop()! } : {}), ...(e.model ? { model: e.model } : {}) });

/** A path inside a backups folder as sent between PCs ("chat/x/y.gguf"): kept only when it is one, else null. Pure. */
export function safeRel(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 300) return null;
  const parts = v.split('/');
  if (parts.length < 2 || (parts[0] !== 'chat' && parts[0] !== 'image')) return null;
  if (parts.some(p => !p || p === '.' || p === '..' || !/^[\w .()+,'[\]-]{1,120}$/.test(p) || /[. ]$/.test(p))) return null;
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
export function backupWire(base: Wire, extra: { drive: string; rels: string[] }): Wire {
  const op = (path: string) => (path === '/worker/carry-offer' ? 'offer' : path === '/worker/carry-sum' ? 'sum' : path === '/worker/carry-drop' ? 'drop' : '');
  return {
    ask: (path, b) => (op(path) ? base.ask('/worker/backups-push', { ...b, ...extra, op: op(path) }) : Promise.reject(new Error(`${path} is not a backup door.`))),
    getPiece: () => Promise.reject(new Error('a backup is sent, not fetched.')),
    putPiece: (path, b, piece) => (path === '/worker/carry-put' ? base.putPiece('/worker/backups-put', { ...b, ...extra }, piece) : Promise.reject(new Error(`${path} is not a backup door.`))),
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

