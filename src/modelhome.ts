// Where models are kept. By default that is models/ in the home (on the drive Windows is on); a person with a small
// C: drive can choose another folder (D:, a USB drive), and downloads then go there. The choice is one small file in
// the home, models-home.txt: its first line is the chosen folder (empty: the usual one), and the lines after it are
// folders used before, which are still read where they are until their models are moved (moveModels). A model that is
// loaded is never moved: it is named, and the rest carry on. Also here: this PC's drives with their free space, for
// the list of models by drive and for the "that drive is full, another has room" words.
// The server's side is src/server/modelhome.ts; tested in test/modelhome.test.ts.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, lstatSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rename, rm, stat, statfs, unlink } from 'node:fs/promises';
import { dirname, join, parse, relative, resolve, sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { writeAtomicSync } from './atomic.ts';
import { type DiskId, diskIdsKnown, diskProbe } from './diskid.ts';
import { diskHashFile } from './diskread.ts';
import { gbText } from './bytes.ts';
import { notSaved } from './log.ts';

const GB = 2 ** 30;
const same = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase();

/** Kept free on a drive after a download or a move: 2 GB, as copies, restore points and backups keep (it was 0.5 GB). */
export const SPARE = 2 * GB;

/**
 * TOMLIN's own folders on a drive sit under one parent folder, <drive>\TOMLIN, never loose at the top of the drive:
 * <drive>\TOMLIN\models for models kept on that drive, and <drive>\TOMLIN\Model store for the Model store (src/dlqueue.ts).
 */
export const DRIVE_PARENT = 'TOMLIN';
/** The models folder TOMLIN makes on a drive: "D:" -> "D:\TOMLIN\models". */
export const driveModelsDir = (drive: string): string => `${drive}\\${DRIVE_PARENT}\\models`;

/** The drive a path is on: "C:" for a drive letter, "\\pc\share" for a network folder. */
export function driveOf(path: string): string {
  const root = parse(resolve(path)).root.replace(/[\\/]+$/, '');
  return /^[a-z]:$/i.test(root) ? root.toUpperCase() : root;
}

/** A whole drive (D:\) or a whole network share: a folder on it is asked for instead. */
export function wholeDrive(dir: string): boolean {
  return /^[a-z]:[\\/]?$/i.test(dir) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+[\\/]?$/.test(dir);
}

/** The choice of where models are kept (models-home.txt). `usual`: models/ in the home. */
export class ModelsHome {
  readonly usual: string;
  private file: string;

  constructor(file: string, usual: string) {
    this.file = file;
    this.usual = usual;
  }

  private read(): { dir: string | null; earlier: string[] } {
    let lines: string[];
    try {
      lines = readFileSync(this.file, 'utf8').split(/\r?\n/).map(l => l.trim().replace(/^"|"$/g, ''));
    } catch {
      return { dir: null, earlier: [] };
    }
    const dir = lines[0] && !same(lines[0], this.usual) ? lines[0] : null;
    const earlier: string[] = [];
    for (const l of lines.slice(1)) {
      if (!l || same(l, this.usual) || (dir && same(l, dir)) || earlier.some(e => same(e, l))) continue;
      earlier.push(l);
    }
    return { dir, earlier };
  }

  private write(dir: string | null, earlier: string[]): void {
    if (!dir && !earlier.length) return rmSync(this.file, { force: true });
    // Whole or not at all: a full disk never leaves the choice empty (models would be looked for in the wrong folder).
    writeAtomicSync(this.file, `${[dir ?? '', ...earlier].join('\r\n')}\r\n`);
  }

  /** The folder chosen, or null while the usual one is used. */
  chosen(): string | null {
    return this.read().dir;
  }

  /** Where models are kept now: downloads go here (chat/, image/ and helpers/ inside it). */
  dir(): string {
    return this.read().dir ?? this.usual;
  }

  /** The chosen folder, when it is not there now (its drive is unplugged, or came back under another letter). */
  missing(): string | null {
    const dir = this.read().dir;
    if (!dir) return null;
    try {
      if (statSync(dir).isDirectory()) return null;
    } catch {
      // not there
    }
    return dir;
  }

  /** The folders used before (the usual one too, once another is chosen): their models are still used where they are. */
  others(): string[] {
    const r = this.read();
    return [...(r.dir ? [this.usual] : []), ...r.earlier];
  }

  /** Keeps models in `dir` from now on (null: the usual folder again). The folder used until now stays read. */
  set(dir: string | null): void {
    const r = this.read();
    const now = dir && !same(dir, this.usual) ? dir : null;
    const earlier = [...r.earlier, ...(r.dir ? [r.dir] : [])].filter((e, i, all) => !(now && same(e, now)) && all.findIndex(x => same(x, e)) === i);
    this.write(now, earlier);
    // A found folder chosen by the owner is an ordinary choice from now on: later, Move may offer to empty it.
    const found = this.found();
    if (now && found.some(f => same(f, now))) writeAtomicSync(this.foundFile(), `${found.filter(f => !same(f, now)).join('\r\n')}\r\n`);
  }

  /**
   * Folders read where they are, as folders used before: each drive's own TOMLIN\models that holds models but this file
   * does not name (this PC set up again on a new C:, or a drive brought from another PC). Each once; the ones added.
   */
  adopt(dirs: string[]): string[] {
    const r = this.read();
    const known = [this.usual, ...(r.dir ? [r.dir] : []), ...r.earlier];
    const added: string[] = [];
    for (const d of dirs) if (d && !known.some(k => same(k, d)) && !added.some(a => same(a, d))) added.push(d);
    if (!added.length) return added;
    this.write(r.dir, [...r.earlier, ...added]);
    // Named apart (models-found.txt beside this file): found, not left behind, so Move does not offer to bring them in.
    const found = this.found();
    writeAtomicSync(this.foundFile(), `${[...found, ...added.filter(a => !found.some(f => same(f, a)))].join('\r\n')}\r\n`);
    return added;
  }

  private foundFile(): string {
    return join(dirname(this.file), 'models-found.txt');
  }

  /** The folders adopt added: read where they are, never offered to Move. */
  found(): string[] {
    try {
      return readFileSync(this.foundFile(), 'utf8').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    } catch {
      return [];
    }
  }

  /** The folders used before whose models Move brings into the chosen one: others() without the found drive folders. */
  movable(): string[] {
    const found = this.found();
    return this.others().filter(d => !found.some(f => same(f, d)));
  }

  /** A folder used before that holds no model any more is not read again. */
  forget(dir: string): void {
    const r = this.read();
    this.write(r.dir, r.earlier.filter(e => !same(e, dir)));
  }
}

// ---- This PC's drives ----

export interface Drive {
  /** "C:" */
  drive: string;
  /** The name Windows shows for it ("New Volume"), when it has one. */
  label: string;
  /** A drive Windows calls removable (a USB stick; a USB hard disk can read as a fixed drive). */
  removable: boolean;
  /** How it is formatted ("NTFS", "exFAT", "FAT32"); '' when not known. */
  fs: string;
  free: number;
  total: number;
}

/** What Windows' Get-Volume answered (as JSON), as drives: only those with a letter and a size. */
export function drivesFrom(text: string): Drive[] {
  let got: unknown;
  try {
    got = JSON.parse(text);
  } catch {
    return [];
  }
  const rows = (Array.isArray(got) ? got : [got]).filter((r): r is Record<string, unknown> => !!r && typeof r === 'object');
  return rows
    .map(r => ({ drive: `${String(r.d ?? '').toUpperCase()}:`, label: String(r.l ?? ''), removable: String(r.t ?? '') === 'Removable', fs: String(r.x ?? ''), free: Number(r.f) || 0, total: Number(r.s) || 0 }))
    .filter(d => /^[A-Z]:$/.test(d.drive) && d.total > 0)
    .sort((a, b) => a.drive.localeCompare(b.drive));
}

const VOLUMES = 'Get-Volume | Where-Object DriveLetter | ForEach-Object { [pscustomobject]@{ d = [string]$_.DriveLetter; l = [string]$_.FileSystemLabel; t = [string]$_.DriveType; x = [string]$_.FileSystem; s = [double]$_.Size; f = [double]$_.SizeRemaining } } | ConvertTo-Json -Compress';
let drivesKept: { at: number; list: Drive[]; full: number } | null = null;
/**
 * The next asking reads the drives again (a folder was chosen, models were moved). The list as last read is still what
 * answers without waiting until then: emptied, a linked PC asking for one of its drives meanwhile was told this PC had
 * no such drive (the Z820's E:, while a big copy ran there).
 */
export function forgetDrives(): void {
  if (drivesKept) drivesKept = { ...drivesKept, at: 0, full: 0 };
}

/**
 * How one drive is read on its own (tests give their own): its size and free space, the letters Windows has (fsutil),
 * and how long a drive's answer is waited for. A drive that is slow to answer (a busy disk) is not taken as gone.
 */
export const driveProbe = {
  stat: (drive: string) => statfs(`${drive}\\`),
  letters: (): Promise<Set<string> | null> => lettersNow(),
  waitMs: 4000,
};

/** One drive read now: its size and free space, 'gone' when it is not there, 'slow' when it did not answer in time. */
export async function statDrive(drive: string): Promise<{ free: number; total: number } | 'gone' | 'slow'> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<'slow'>(done => (timer = setTimeout(() => done('slow'), driveProbe.waitMs)));
  try {
    const read = Promise.resolve()
      .then(() => driveProbe.stat(drive))
      .then(s => (s && s.blocks > 0 ? { free: s.bavail * s.bsize, total: s.blocks * s.bsize } : ('gone' as const)), () => 'gone' as const);
    return await Promise.race([read, slow]);
  } finally {
    clearTimeout(timer);
  }
}

const byLetter = (list: Drive[]): Drive[] => [...list].sort((a, b) => a.drive.localeCompare(b.drive));

/**
 * A new reading of the drives, with any drive the last reading had and this one left out put back while that drive still
 * answers (or is only slow to): Windows' list can come back short or not at all when a disk is busy (PowerShell timed
 * out), and a drive dropped from it was refused to a linked PC. A drive that does not answer at all (unplugged) is left out.
 */
export async function withDrivesKept(list: Drive[], before: Drive[]): Promise<Drive[]> {
  const left = before.filter(b => !list.some(d => d.drive === b.drive));
  if (!left.length) return list;
  const back = await Promise.all(left.map(async b => {
    const s = await statDrive(b.drive);
    return s === 'gone' ? null : s === 'slow' ? b : { ...b, ...s };
  }));
  return byLetter([...list, ...back.filter((d): d is Drive => !!d)]);
}

/**
 * Whether this PC has `drive` now, for an action that names one by its letter (a linked PC choosing where models go, the
 * jobs of a drive): the drives as last read when they name it; else the drive itself, read now, since that list can be
 * old or short while a disk is busy. A drive that answers is put back in that list. Null only when it does not answer.
 */
export async function driveHereNow(drive: string): Promise<Drive | null> {
  if (!/^[A-Z]:$/.test(drive)) return null;
  const known = drivesKnown().find(d => d.drive === drive);
  if (known) return known;
  const s = await statDrive(drive);
  if (s === 'gone') return null;
  // Slow to answer: it is there, but its size is not known yet; it is not added to the list with no size.
  if (s === 'slow') return { drive, label: '', removable: false, fs: '', free: 0, total: 0 };
  const d: Drive = { drive, label: '', removable: false, fs: '', ...s };
  // Its name and format come with the next whole reading (full: 0 asks for one).
  if (drivesKept && !drivesKept.list.some(x => x.drive === drive)) drivesKept = { ...drivesKept, list: byLetter([...drivesKept.list, d]), full: 0 };
  return d;
}

/** This PC's drives with their free space now (asked of Windows, at most once in 15 s). Empty when it cannot be read. */
export async function drives(): Promise<Drive[]> {
  if (process.platform !== 'win32') return [];
  if (drivesKept && Date.now() - drivesKept.at < 15_000) return drivesKept.list;
  // While a model loads (see setLoadingNow), a reading up to DRIVES_FULL_MS old does: no program is started for it.
  if (drivesKept && Date.now() - drivesKept.at < DRIVES_FULL_MS && diskHeld()) return drivesKept.list;
  // One reading at a time: callers meanwhile share it (each started its own PowerShell before).
  return (drivesReading ??= readDrives().finally(() => {
    drivesReading = null;
  }));
}

let drivesReading: Promise<Drive[]> | null = null;

async function readDrives(): Promise<Drive[]> {
  const exe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const text = await new Promise<string>(done => execFile(exe, ['-NoProfile', '-NonInteractive', '-Command', VOLUMES], { windowsHide: true, timeout: 8000, maxBuffer: 1 << 20 }, (_e, out) => done(String(out ?? ''))));
  const before = drivesKept?.list ?? [];
  let list = drivesFrom(text);
  if (!list.length) {
    // Windows did not say: the letters that answer, without a name (a busy one keeps its last reading, below).
    const got = await Promise.all([...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map(async l => ({ drive: `${l}:`, s: await statDrive(`${l}:`) })));
    for (const { drive, s } of got) if (typeof s === 'object') list.push({ ...(before.find(b => b.drive === drive) ?? { label: '', removable: false, fs: '' }), drive, ...s });
  }
  // A drive the last reading had is not dropped because this one left it out (see withDrivesKept).
  list = await withDrivesKept(list, before);
  // The letters Windows has that are not drives in that list (a network drive, a card reader with no card): not a change.
  const letters = await driveProbe.letters();
  notVolumes = new Set([...(letters ?? [])].filter(l => !list.some(d => d.drive === l)));
  drivesKept = { at: Date.now(), list, full: Date.now() };
  return list;
}

/** The drive letters in fsutil's answer ("Drives: C:\ D:\"). */
export const lettersFrom = (text: string): Set<string> => new Set([...text.matchAll(/\b([A-Z]):\\/gi)].map(m => `${m[1].toUpperCase()}:`));

/** The drive letters Windows has now, from fsutil: a small program (about 15 ms of CPU, against 400 ms for PowerShell). Null when it cannot say. */
async function lettersNow(): Promise<Set<string> | null> {
  const exe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'fsutil.exe');
  const text = await new Promise<string | null>(done => execFile(exe, ['fsinfo', 'drives'], { windowsHide: true, timeout: 5000 }, (e, out) => done(e ? null : String(out ?? ''))));
  return text === null ? null : lettersFrom(text);
}
let notVolumes = new Set<string>();

/** Whether Windows still has the same drives as `list` (letters it had then that are not drives left aside). */
export const sameDrives = (letters: Set<string>, aside: Set<string>, list: Drive[]): boolean => {
  const now = [...letters].filter(l => !aside.has(l));
  return now.length === list.length && list.every(d => now.includes(d.drive));
};

/** The whole reading (names, kinds) is taken again at least this often; free space is read again more often. */
export const DRIVES_FULL_MS = 10 * 60_000;

/**
 * The drives as last read, with their free space read again (no program for that), when Windows still has the same
 * letters; anything else (a drive added or taken out, one that does not answer, an old reading) reads them all again.
 * A linked PC's hello asks for this once a minute: it started a PowerShell each time (about 400 ms of CPU and 30 MB).
 */
async function freshenDrives(): Promise<void> {
  const kept = drivesKept;
  if (!kept || Date.now() - kept.full >= DRIVES_FULL_MS) return void (await drives());
  const letters = await driveProbe.letters();
  // A drive slow to answer (a busy disk) keeps its last reading; only one that does not answer at all is read again.
  const list = letters && sameDrives(letters, notVolumes, kept.list)
    ? await Promise.all(kept.list.map(async d => {
      const s = await statDrive(d.drive);
      return s === 'gone' ? null : s === 'slow' ? d : { ...d, ...s };
    }))
    : null;
  if (!list || list.some(d => !d)) {
    // Read whole again, the list as last read still answering meanwhile (emptied, every drive was "not there now").
    if (drivesKept === kept) drivesKept = { ...kept, at: 0, full: 0 };
    return void (await drives());
  }
  if (drivesKept === kept) drivesKept = { at: Date.now(), list: list as Drive[], full: kept.full };
}
let freshening: Promise<void> | null = null;

/** The drives as they were last read (empty before the first reading): for lists drawn without waiting on Windows. */
export const drivesKnown = (): Drive[] => drivesKept?.list ?? [];

// ---- Hard disk or SSD ----

/** What a drive is made of, as Windows says it: an SSD (or faster), or a hard disk with spinning platters. */
export type DriveKind = 'ssd' | 'hdd';

/**
 * Windows' answer (as JSON: each drive letter with its physical disk's MediaType) as a kind per drive ("C:" -> 'ssd').
 * MediaType comes as a word (HDD, SSD, SCM) or, from some versions, a number (3 HDD, 4 SSD, 5 SCM). "Unspecified"
 * (a RAID card or a virtual disk often says that) is left out: nothing is shown for a drive Windows does not name.
 */
export function kindsFrom(text: string): Record<string, DriveKind> {
  let got: unknown;
  try {
    got = JSON.parse(text);
  } catch {
    return {};
  }
  const out: Record<string, DriveKind> = {};
  for (const r of (Array.isArray(got) ? got : [got]).filter((x): x is Record<string, unknown> => !!x && typeof x === 'object')) {
    const drive = `${String(r.d ?? '').toUpperCase()}:`;
    const m = String(r.m ?? '').trim().toUpperCase();
    const kind: DriveKind | null = m === 'HDD' || m === '3' ? 'hdd' : m === 'SSD' || m === '4' || m === 'SCM' || m === '5' ? 'ssd' : null;
    // A drive letter on two disks (a spanned volume), one of them a hard disk: as slow as a hard disk.
    if (!/^[A-Z]:$/.test(drive) || !kind) continue;
    if (out[drive] && out[drive] !== kind) {
      out[drive] = 'hdd';
      continue;
    }
    out[drive] = kind;
  }
  return out;
}

// Get-PhysicalDisk once (it is the slow part: 10 s and more on some PCs), joined to each lettered partition's disk.
// Its bus too ("NVMe", "SATA", "RAID", "USB"): Model storage marks an NVMe SSD apart from a SATA one.
const KINDS = '$pd = @{}; $pb = @{}; Get-PhysicalDisk | ForEach-Object { $pd[[string]$_.DeviceId] = [string]$_.MediaType; $pb[[string]$_.DeviceId] = [string]$_.BusType }; Get-Partition | Where-Object DriveLetter | ForEach-Object { [pscustomobject]@{ d = [string]$_.DriveLetter; m = $pd[[string]$_.DiskNumber]; b = $pb[[string]$_.DiskNumber] } } | ConvertTo-Json -Compress';
let kindsKept: { at: number; kinds: Record<string, DriveKind>; nvme: string[] } | null = null;
let kindsAsking: Promise<Record<string, DriveKind>> | null = null;

/**
 * Each drive's kind, asked of Windows at most once in 10 minutes (disks do not change kind); an answer that named none
 * (Windows was slow or said nothing) is asked again after 30 s. Empty when not known. One asking at a time.
 */
export async function driveKinds(): Promise<Record<string, DriveKind>> {
  if (process.platform !== 'win32') return {};
  if (kindsKept && Date.now() - kindsKept.at < (Object.keys(kindsKept.kinds).length ? 600_000 : 30_000)) return kindsKept.kinds;
  // No PowerShell started while a model loads (see setLoadingNow): the kinds as last read do.
  if (kindsKept && Object.keys(kindsKept.kinds).length && diskHeld()) return kindsKept.kinds;
  kindsAsking ??= (async () => {
    const exe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const text = await new Promise<string>(done => execFile(exe, ['-NoProfile', '-NonInteractive', '-Command', KINDS], { windowsHide: true, timeout: 45_000, maxBuffer: 1 << 20 }, (_e, out) => done(String(out ?? ''))));
    kindsKept = { at: Date.now(), kinds: kindsFrom(text), nvme: nvmeFrom(text) };
    kindsAsking = null;
    return kindsKept.kinds;
  })();
  return kindsAsking;
}
/** The kinds as last read (empty before the first reading). */
export const kindsKnown = (): Record<string, DriveKind> => kindsKept?.kinds ?? {};
/** The drives on an NVMe SSD, as last read (Model storage marks them apart from a SATA SSD). */
export const nvmeKnown = (): string[] => kindsKept?.nvme ?? [];
/** A drive's kind for Model storage, NVMe apart; undefined when Windows has not said. */
export const kindOfDrive = (drive: string): DriveKind | 'nvme' | undefined => (nvmeKnown().includes(drive) ? 'nvme' : kindsKnown()[drive]);

/** The drive letters whose disk Windows says is an SSD on the NVMe bus (BusType "NVMe", or 17 from some versions). */
export function nvmeFrom(text: string): string[] {
  const kinds = kindsFrom(text);
  let got: unknown;
  try {
    got = JSON.parse(text);
  } catch {
    return [];
  }
  return (Array.isArray(got) ? got : [got])
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && /^(nvme|17)$/i.test(String(x.b ?? '').trim()))
    .map(x => `${String(x.d ?? '').toUpperCase()}:`)
    .filter(d => /^[A-Z]:$/.test(d) && kinds[d] === 'ssd');
}

/**
 * Where a model on a hard disk could go on an SSD: null when it is not on a hard disk, or no SSD of this PC has room
 * (its size and SPARE). The chosen models folder when that is on an SSD with room (`newHome` false: the move is the
 * usual move into it); else the SSD with the most room, in a new TOMLIN\models folder there, which becomes where
 * models are kept (`newHome` true: downloads go there too, and the folder used until now is still read).
 */
export function ssdTarget(modelPath: string, bytes: number, home: string, all: Drive[], kinds: Record<string, DriveKind>): { drive: string; dir: string; free: number; newHome: boolean } | null {
  const from = driveOf(modelPath);
  if (kinds[from] !== 'hdd') return null;
  // FAT cannot hold a file over 4 GB: such a drive is not offered.
  const room = (d: Drive) => kinds[d.drive] === 'ssd' && !d.removable && !/^fat/i.test(d.fs) && d.drive !== from && d.free >= bytes + SPARE;
  const homeDrive = all.find(d => d.drive === driveOf(home));
  if (homeDrive && room(homeDrive)) return { drive: homeDrive.drive, dir: home, free: homeDrive.free, newHome: false };
  const best = all.filter(room).sort((a, b) => b.free - a.free)[0];
  return best ? { drive: best.drive, dir: driveModelsDir(best.drive), free: best.free, newHome: true } : null;
}

/**
 * How fast each drive gave a model up, from the loads timed before (`seconds` from Load to ready): the best of them,
 * bytes a second. A load also waits on the card, so this is a floor on the drive's speed; a drive with no timed load
 * is not in the answer.
 */
export function driveReadSpeeds(loads: { drive: string; bytes: number; seconds: number }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of loads) {
    if (!(l.seconds > 0) || !(l.bytes > 0)) continue;
    out[l.drive] = Math.max(out[l.drive] ?? 0, l.bytes / l.seconds);
  }
  return out;
}

/**
 * What a PC tells the others about its drives: letter, name, size and free space (the My PC window's "Free space" line);
 * from 2.3.2 also its kind, when Windows says, and how fast models loaded from it (bytes a second, data/loadspeeds.json).
 */
export interface DriveReport {
  drive: string;
  label: string;
  total: number;
  free: number;
  /** 'nvme': an SSD on the NVMe bus. */
  kind?: DriveKind | 'nvme';
  read?: number;
  /** The physical disk under it (src/diskid.ts), when it has been read. */
  disk?: DiskId;
}

/**
 * How fast a drive is, for Model storage's traffic lights: an NVMe SSD (bright green), another SSD (green), a hard disk
 * (orange), a very slow hard disk (red).
 */
export type DriveSpeed = 'nvme' | 'ssd' | 'hdd' | 'very slow';

/** A hard disk models load from at under this (bytes a second) is very slow: the Z820's 2007 750 GB disk gave 47 MB/s. */
export const HDD_SLOW = 60e6;

/**
 * The light for a drive: an SSD as Windows says (NVMe apart); a hard disk (or a drive Windows does not name) by its
 * measured load speed, very slow under 60 MB/s. Null when nothing is known.
 */
export function driveSpeed(kind: DriveKind | 'nvme' | undefined, read: number | undefined): DriveSpeed | null {
  if (kind === 'nvme' || kind === 'ssd') return kind;
  if (typeof read === 'number' && read > 0) return read >= HDD_SLOW ? 'hdd' : 'very slow';
  return kind === 'hdd' ? 'hdd' : null;
}

/**
 * How fast the drive of `path` loads models, as one number (higher is faster; 0: nothing known): its kind first (NVMe,
 * then another SSD, then a hard disk, then a very slow one), then its measured load speed among drives of one kind.
 * For picking which of a model's copies is loaded (src/models.ts loadPath). Reads only what is already kept: no disk.
 */
export function driveRank(path: string): number {
  const drive = driveOf(path);
  const read = driveRatesNow()[drive];
  const kind = driveSpeed(kindOfDrive(drive), read);
  const step = kind === 'nvme' ? 4 : kind === 'ssd' ? 3 : kind === 'hdd' ? 2 : kind === 'very slow' ? 1 : 0;
  return step * 1e10 + (typeof read === 'number' && read > 0 ? Math.min(read, 9e9) : 0);
}

/** Each drive's measured load speed (bytes a second), given by the code that keeps them (src/server/panes.ts). */
let rates: () => Record<string, number> = () => ({});
export const setDriveRates = (f: () => Record<string, number>): void => void (rates = f);
/** Those speeds now (empty when none is measured, or they cannot be read). */
export function driveRatesNow(): Record<string, number> {
  try {
    return rates();
  } catch {
    return {};
  }
}

/** This PC's drives as they are told to a linked PC (at most 8, the fixed ones first); empty when Windows does not say. */
export async function driveReport(): Promise<DriveReport[]> {
  return reportOf(await drives().catch((): Drive[] => []));
}

/**
 * Whether a model is loading on this PC now (given by src/server/panes.ts). While one does, the hello's drive reading is
 * not taken again once there is one: on Windows TOMLIN's thread waits while a program (fsutil, PowerShell) is started,
 * and with a big model read from a slow disk (31 MB/s, 99.5% busy) TOMLIN answered nobody for minutes after one, so
 * the PC asking read it as off. Free space hardly moves while a model is read; it is read again once the load is over.
 */
let loadingNow: () => boolean = () => false;
export const setLoadingNow = (f: () => boolean): void => void (loadingNow = f);
// The disks' own reading (src/diskid.ts) waits the same way.
diskProbe.held = () => diskHeld();
const diskHeld = (): boolean => {
  try {
    return loadingNow();
  } catch {
    return false;
  }
};

/** How the hello's drive reading is taken (tests give their own, to time a slow one). */
export const driveReading = { freshen: (): Promise<void> => freshenDrives() };

/**
 * The same, without waiting: as last read, and read again in the background when that is old (not while a model loads
 * and a reading is kept: see setLoadingNow). For a linked PC's hello, which the main PC gives 3 s: a PowerShell
 * reading on a busy PC took longer, and the PC read as off.
 */
export function driveReportNow(): DriveReport[] {
  const old = !drivesKept || Date.now() - drivesKept.at >= 15_000;
  if (old && !(drivesKept && diskHeld())) freshening ??= driveReading.freshen().catch(() => undefined).finally(() => (freshening = null));
  return reportOf(drivesKnown());
}

/** Drives as if read (tests): the hello answers from these. */
export function keepDrivesForTest(list: Drive[] | null, at = Date.now()): void {
  drivesKept = list ? { at, list, full: at } : null;
}

function reportOf(all: Drive[]): DriveReport[] {
  const read = driveRatesNow();
  const disks = diskIdsKnown();
  return [...all].sort((a, b) => Number(a.removable) - Number(b.removable) || a.drive.localeCompare(b.drive)).slice(0, 8).map(d => ({
    drive: d.drive, label: d.label, total: Math.round(d.total), free: Math.round(d.free),
    ...(kindOfDrive(d.drive) ? { kind: kindOfDrive(d.drive)! } : {}),
    ...(read[d.drive] > 0 ? { read: Math.round(read[d.drive]) } : {}),
    ...(disks[d.drive] ? { disk: disks[d.drive] } : {}),
  }));
}

/** Free bytes on the drive `dir` is on (the nearest folder above it that is there); Infinity when it cannot be read. */
export async function freeOn(dir: string): Promise<number> {
  for (let d = resolve(dir); ; d = dirname(d)) {
    const s = await statfs(d).catch(() => null);
    if (s) return s.bavail * s.bsize;
    if (dirname(d) === d) return Infinity;
  }
}

/**
 * Said after "not enough free disk space" when another drive of this PC has room for `need` bytes: which one, and
 * where to choose it. Empty when none has.
 */
export function otherDriveHint(need: number, here: string, all: Drive[]): string {
  const d = roomyDrive(need, here, all);
  return d ? ` Or keep your models on another drive: ${d.drive}${d.label ? ` (${d.label})` : ''} has ${gbText(d.free)} free. Choose it under Network Storage (or Models, Import models, Where models are kept).` : '';
}

/** The drive other than `here`'s with the most room for `need` and the spare, never one formatted FAT (no file over 4 GB). */
function roomyDrive(need: number, here: string, all: Drive[]): Drive | undefined {
  const at = driveOf(here);
  return all.filter(x => x.drive !== at && x.free >= need + SPARE && !/^fat(32|16|12)?$/i.test(x.fs)).sort((a, b) => b.free - a.free)[0];
}

/**
 * The same, said by a PC that was sent a model it has no room for, to the PC that sent it: that PC's owner picks the
 * drive here (nothing is changed from the other PC).
 */
export function theirDriveHint(need: number, here: string, all: Drive[]): string {
  const d = roomyDrive(need, here, all);
  return d ? ` It has ${gbText(d.free)} free on ${d.drive}${d.label ? ` (${d.label})` : ''}: pick its ${d.drive} under Network Storage, Where each PC runs its models from (on the PC that sent it, or on this one), then send it again.` : '';
}

/** The models on this PC, by the drive each is on: for the list split C:, D:, USB. */
export function byDrive(models: { name: string; path: string; bytes: number }[], all: Drive[]): { drive: string; label: string; removable: boolean; free: number | null; bytes: number; models: { name: string; bytes: number }[] }[] {
  const rows = new Map<string, { drive: string; label: string; removable: boolean; free: number | null; bytes: number; models: { name: string; bytes: number }[] }>();
  for (const m of models) {
    const drive = driveOf(m.path);
    const known = all.find(d => d.drive === drive);
    const row = rows.get(drive) ?? { drive, label: known?.label ?? '', removable: known?.removable ?? false, free: known ? known.free : null, bytes: 0, models: [] };
    row.bytes += m.bytes;
    row.models.push({ name: m.name, bytes: m.bytes });
    rows.set(drive, row);
  }
  return [...rows.values()].sort((a, b) => a.drive.localeCompare(b.drive));
}

// ---- Moving the models already here into the folder chosen ----

export interface MoveState {
  state: 'idle' | 'moving' | 'done' | 'stopped' | 'failed';
  to: string;
  /** Bytes moved so far, and bytes in all. */
  got: number;
  bytes: number;
  /** Files moved. */
  moved: number;
  /** The file being moved now. */
  now: string;
  skipped: { name: string; why: string }[];
  /** The result in plain words, once it has ended. */
  said: string;
  /** More to say: a model moved whole whose old copy could not all be removed. */
  notes?: string[];
}

export const idleMove = (): MoveState => ({ state: 'idle', to: '', got: 0, bytes: 0, moved: 0, now: '', skipped: [], said: '', notes: [] });

/** The folders inside a models folder that hold model files. */
// video/ too (registry.ts keeps video models there): a Move that left them behind then forgot their folder as empty
// (outside audit M3, 17 Dec 2026).
const PARTS = ['chat', 'image', 'helpers', 'video'];
const IN_USE = 'it is in use';

export interface MoveFile {
  /** Path inside the models folder, with forward slashes ("chat/pub/m/x.gguf"). */
  rel: string;
  path: string;
  bytes: number;
  /** Hugging Face's (or Pirate Face's) SHA-256 of this file, when known: the copy is checked against it too. */
  sha256?: string;
}

/**
 * True when a models folder's part folder (its chat/, image/, ...) is a link or junction to a place outside that models
 * folder: another program's folder, which a move must not empty. A models folder that is itself a link is fine: its
 * part folders are compared with where it really is.
 */
function partElsewhere(root: string, part: string): boolean {
  const dir = join(root, part);
  try {
    if (!lstatSync(dir).isSymbolicLink()) return false;
    const real = fold(realpathSync.native(dir));
    const top = fold(realpathSync.native(root));
    return real !== top && !real.startsWith(top.endsWith(sep) ? top : top + sep);
  } catch {
    return false;
  }
}

/** `p` as it is on disk (links and junctions followed, as far as it is there), in Windows' case: folders compared. */
function realOf(p: string): string {
  const full = resolve(p);
  for (let probe = full; ; probe = dirname(probe)) {
    try {
      return fold(join(realpathSync.native(probe), relative(probe, full)));
    } catch {
      if (dirname(probe) === probe) return fold(full);
    }
  }
}

/** True when folder `a` is `b` or inside it (both as realOf gives them). */
const atOrUnder = (a: string, b: string) => a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);

/**
 * The part folder (chat/, image/, ...) of one of the models folders `roots` that holds folder `dir`, or is it: a models
 * folder there has its own part folders inside that one, so a Move from that models folder walks into what it has just
 * moved and puts each model a level deeper at every press (outside audit D02 / FL-04). Null when none does. A folder
 * beside one of them, or above it (D:\models\v2 from D:\models, D:\models from D:\models\old), is not held: the walk
 * never reaches it (the top of a drive is refused apart, by chooseModelsHome). Pure but for reading where links lead.
 */
export function heldByPart(dir: string, roots: string[]): { root: string; part: string } | null {
  const d = realOf(dir);
  for (const root of roots) for (const part of PARTS) if (atOrUnder(d, realOf(join(root, part)))) return { root, part };
  return null;
}

/**
 * The models folder `to` itself and its part folders, those that sit inside part folder `top` (as realOf gives it),
 * never `top` itself: where a move into `to` puts files, so the walk of `top` passes them by, `to` whole when it is
 * inside `top`. Empty in every other case (a models folder inside `to`'s chat/ is still walked, its models moved into `to`).
 */
function landingIn(top: string, to: string | undefined): string[] {
  if (!to) return [];
  return [realOf(to), ...PARTS.map(p => realOf(join(to, p)))].filter(t => t !== top && atOrUnder(t, top));
}

/**
 * Every model file under the folders `from` (their chat/, image/ and helpers/), half-downloaded ones left out. A link
 * or junction is never followed or taken: inside them it leads to a folder or file of another program's (or another
 * drive's), and moving through it would empty that place (outside audit FL-05 / D01, 23 Dec 2026). The same goes for a
 * part folder that is a link to a place outside its models folder. The links left out are put in `links` when given.
 * `to`: the models folder they go into; one inside a part folder of `from` (chosen before that was refused) is passed
 * by, so what was moved there is never moved again a level deeper (D02).
 */
export function filesToMove(from: string[], links?: string[], to?: string): MoveFile[] {
  const out: MoveFile[] = [];
  let skip: string[] = [];
  const walk = (dir: string, rel: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const full = join(dir, n);
      let st;
      try {
        st = lstatSync(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) {
        links?.push(full);
        continue;
      }
      if (st.isDirectory()) {
        if (depth < 5 && !n.startsWith('.') && !(skip.length && skip.some(t => atOrUnder(realOf(full), t)))) walk(full, `${rel}/${n}`, depth + 1);
      } else if (!n.endsWith('.part')) out.push({ rel: `${rel}/${n}`, path: full, bytes: st.size });
    }
  };
  for (const root of from) {
    for (const part of PARTS) {
      if (partElsewhere(root, part)) links?.push(join(root, part));
      else {
        skip = landingIn(realOf(join(root, part)), to);
        walk(join(root, part), part, 0);
      }
    }
  }
  return out;
}

/** Whether a models folder holds a model file (in its chat/, image/, helpers/ or video/), stopping at the first one found. */
export async function holdsModels(root: string): Promise<boolean> {
  const look = async (dir: string, depth: number): Promise<boolean> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    if (entries.some(e => e.isFile() && !e.name.endsWith('.part'))) return true;
    if (depth >= 5) return false;
    for (const e of entries) if (e.isDirectory() && !e.name.startsWith('.') && (await look(join(dir, e.name), depth + 1))) return true;
    return false;
  };
  for (const part of PARTS) if (await look(join(root, part), 0)) return true;
  return false;
}

/** The TOMLIN\models folder of each drive in `letters` ("E:") that holds a model. */
export async function driveModelFolders(letters: string[], holds: (dir: string) => Promise<boolean> = holdsModels): Promise<string[]> {
  const out: string[] = [];
  for (const l of letters) if (/^[A-Z]:$/i.test(l) && (await holds(driveModelsDir(l.toUpperCase())))) out.push(driveModelsDir(l.toUpperCase()));
  return out;
}

/** filesToMove, read without holding up the rest of TOMLIN (a move walks folders that may hold thousands of files); links and `to` skipped the same way. */
async function filesToMoveAsync(from: string[], to?: string): Promise<MoveFile[]> {
  const out: MoveFile[] = [];
  let skip: string[] = [];
  const walk = async (dir: string, rel: string, depth: number) => {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const full = join(dir, n);
      let st;
      try {
        st = await lstat(full);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (depth < 5 && !n.startsWith('.') && !(skip.length && skip.some(t => atOrUnder(realOf(full), t)))) await walk(full, `${rel}/${n}`, depth + 1);
      } else if (!n.endsWith('.part')) out.push({ rel: `${rel}/${n}`, path: full, bytes: st.size });
    }
  };
  for (const root of from) {
    for (const part of PARTS) {
      if (partElsewhere(root, part)) continue;
      skip = landingIn(realOf(join(root, part)), to);
      await walk(join(root, part), part, 0);
    }
  }
  return out;
}

const sizeOf = (path: string) => stat(path).then(s => s.size, () => -1);
const busyCode = (e: unknown) => ['EBUSY', 'EPERM', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '');

/** True when the two files hold the same bytes (read side by side, a few MB at a time). */
async function sameBytes(a: string, b: string): Promise<boolean> {
  const fa = await open(a, 'r');
  try {
    const fb = await open(b, 'r');
    try {
      const size = 4 * 1024 * 1024;
      const ba = Buffer.alloc(size);
      const bb = Buffer.alloc(size);
      for (let at = 0; ; ) {
        const [ra, rb] = await Promise.all([fa.read(ba, 0, size, at), fb.read(bb, 0, size, at)]);
        if (ra.bytesRead !== rb.bytesRead) return false;
        if (!ra.bytesRead) return true;
        if (!ba.subarray(0, ra.bytesRead).equals(bb.subarray(0, rb.bytesRead))) return false;
        at += ra.bytesRead;
      }
    } finally {
      await fb.close();
    }
  } finally {
    await fa.close();
  }
}

/** False when another program holds the file (a loaded model): Windows then refuses to open it for writing. */
async function freeToMove(path: string): Promise<boolean> {
  try {
    await (await open(path, 'r+')).close();
    return true;
  } catch (e) {
    return !busyCode(e);
  }
}

export interface MoveOptions {
  /** True for a file a loaded model is using now (asked just before that file is moved). */
  inUse?: (path: string) => boolean;
  signal?: AbortSignal;
  /** The state kept up to date while it works (the page reads it). */
  state?: MoveState;
  free?: (dir: string) => Promise<number>;
  /** The move itself, for tests (another drive answers EXDEV). */
  rename?: (from: string, to: string) => Promise<void>;
  /**
   * A copy, not a move (Model storage's Copy between two drives of one PC): every file is copied and checked as a move
   * does, then put in place, and nothing is ever removed or renamed from where it was. A model in use may be copied.
   */
  keep?: boolean;
}

/**
 * Moves every model file under the folders `from` into `to`, keeping its place inside (chat/, image/, helpers/). On the
 * same drive that is a rename; to another drive each file is copied, checked (its size, then its SHA-256 read back
 * from the copy against the bytes read, and against Hugging Face's when known), and a model's files are put in place
 * and removed from where they were only when all of them are checked, so a move cut off never loses or splits a model.
 * A model in use is skipped and named, and so is one there is no room for or whose name is taken by a different file;
 * the rest carry on.
 */
export async function moveModels(from: string[], to: string, o: MoveOptions = {}): Promise<MoveState> {
  // A folder used before that is the new folder under another name (a junction, link or SUBST drive) has nothing to
  // move: its files are the new folder's own, and moving them would remove the only copy (outside audit M2, 17 Dec 2026).
  const apart: string[] = [];
  for (const f of from) if (!same(f, to) && !(await oneOnDisk(f, to))) apart.push(f);
  return moveFiles(await filesToMoveAsync(apart, to), to, o);
}

/** The name as Windows compares it: one file or folder whatever its letters' case. */
const fold = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);

/**
 * True when `a` and `b` are one file or folder on disk under two names: a junction, a link, a SUBST drive, a hard link
 * or another case of the name. Their real paths are compared (Windows' own, junctions and links followed), then their
 * file ids. False when either is not there.
 */
export async function oneOnDisk(a: string, b: string): Promise<boolean> {
  const [ra, rb] = [await realpath(a).catch(() => null), await realpath(b).catch(() => null)];
  if (!ra || !rb) return false;
  if (fold(ra) === fold(rb)) return true;
  const [sa, sb] = [await stat(a, { bigint: true }).catch(() => null), await stat(b, { bigint: true }).catch(() => null)];
  return !!sa && !!sb && sa.ino !== 0n && sa.ino === sb.ino && sa.dev === sb.dev;
}

/**
 * True only when `a` and `b` are both there and proved two different files on disk: the test before a file moved is
 * removed. Proved by their file ids, so a drive or share that gives none (0) proves nothing and the file stays: one
 * share reached by two names (\\nas\models and \\192.168.1.5\models) has two real paths, and its file would otherwise be
 * deleted as "the old copy" when it is the only one. `look`: the stat used (a test gives one with no ids).
 */
export async function twoOnDisk(a: string, b: string, look = (p: string) => stat(p, { bigint: true })): Promise<boolean> {
  const [ra, rb] = [await realpath(a).catch(() => null), await realpath(b).catch(() => null)];
  if (!ra || !rb || fold(ra) === fold(rb)) return false;
  const [sa, sb] = [await look(a).catch(() => null), await look(b).catch(() => null)];
  if (!sa || !sb || !sa.ino || !sb.ino) return false;
  return !(sa.ino === sb.ino && sa.dev === sb.dev);
}

/** The files of one model, for moveFiles: `rel` is its path inside its models folder ("chat/sub/x.gguf"). */
export function modelFiles(paths: string[], relDir: string): MoveFile[] {
  return paths.flatMap(p => {
    const bytes = statSync(p, { throwIfNoEntry: false })?.size;
    return bytes === undefined ? [] : [{ rel: `${relDir}/${p.split(/[\\/]/).pop()}`, path: p, bytes }];
  });
}

/**
 * The name a move gives a copy on the new drive until every file of its model is copied and checked. It ends in .part,
 * so nothing lists it as a model, and a copy cut off by a crash is cleared at the next start (clearMoveLeftovers).
 */
export const MOVING = '.tomlin-move.part';

/** One model's files, moved together or not at all. `name`: what the words call it. */
interface MoveUnit {
  name: string;
  files: MoveFile[];
  /** For a model in parts: how many parts it has and the part numbers among `files`. */
  count?: number;
  numbers?: number[];
}

const SPLIT = /^(.*)-(\d{5})-of-(\d{5})(\.[^.]+)$/i;
const fileName = (f: MoveFile) => f.rel.split('/').pop()!;
const why1 = (e: unknown) => (busyCode(e) ? IN_USE : `Windows said: ${((e as Error).message || String(e)).split('\n')[0].slice(0, 160)}`);

/**
 * `files` in models: the parts of a model in parts (name-00001-of-00003.gguf ...) in one folder go together, every other
 * file alone. With `whole` (one model's name) every file is one model.
 */
function unitsOf(files: MoveFile[], whole?: string): MoveUnit[] {
  if (whole) return files.length ? [{ name: whole, files }] : [];
  const out: MoveUnit[] = [];
  const split = new Map<string, MoveUnit>();
  for (const f of files) {
    const m = SPLIT.exec(fileName(f));
    if (!m) {
      out.push({ name: fileName(f), files: [f] });
      continue;
    }
    // Keyed by the folder the parts are in, not their place inside a models folder: two folders used before each with a
    // different model of one name were one model here, and one set overwrote the other (outside audit M1, 17 Dec 2026).
    const key = `${dirname(f.path)}/${m[1]}-of-${m[3]}${m[4]}`.toLowerCase();
    let u = split.get(key);
    if (!u) {
      u = { name: m[1], files: [], count: Number(m[3]), numbers: [] };
      split.set(key, u);
      out.push(u);
    }
    u.files.push(f);
    u.numbers!.push(Number(m[2]));
  }
  for (const u of split.values()) {
    const order = u.files.map((f, k) => ({ f, n: u.numbers![k] })).sort((a, b) => a.n - b.n);
    u.files = order.map(x => x.f);
    u.numbers = order.map(x => x.n);
  }
  return out;
}

/** "part 3" for a file of a model in parts, else its name. */
function partName(u: MoveUnit, f: MoveFile): string {
  if (u.files.length === 1 && !u.count) return fileName(f);
  const m = SPLIT.exec(fileName(f));
  return m ? `part ${Number(m[2])}` : fileName(f);
}

/**
 * Moves `files` into `to` at their `rel` places, as moveModels does. A model goes whole or not at all: on the same
 * drive each file is renamed, and put back if a later one cannot be; to another drive every file is copied and checked
 * first (under the MOVING name), then all are put in place, and only then are they removed from where they were. If
 * any file cannot be copied, or Stop is pressed, the copies made go and every file stays where it was. A model in parts
 * with a part missing is not moved at all. `whole`: all of `files` are one model of that name (one model's move);
 * without it the parts of a model in parts go together and every other file alone.
 */
export async function moveFiles(files: MoveFile[], to: string, o: MoveOptions & { whole?: string } = {}): Promise<MoveState> {
  const s = o.state ?? idleMove();
  Object.assign(s, { state: 'moving', to, got: 0, bytes: files.reduce((n, f) => n + f.bytes, 0), moved: 0, now: '', skipped: [], said: '', notes: [] });
  const move = o.rename ?? rename;
  const free = o.free ?? freeOn;
  for (const u of unitsOf(files, o.whole)) {
    if (o.signal?.aborted) break;
    const r = await moveUnit(u, to, s, move, free, o);
    if (r === 'stopped') break;
  }
  s.now = '';
  s.state = o.signal?.aborted ? 'stopped' : 'done';
  s.said = moveSaid(s);
  return s;
}

/** One model moved whole or not at all (moveFiles). */
async function moveUnit(u: MoveUnit, to: string, s: MoveState, move: (a: string, b: string) => Promise<void>, free: (dir: string) => Promise<number>, o: MoveOptions): Promise<'moved' | 'not' | 'stopped'> {
  const startGot = s.got;
  const from = driveOf(u.files[0].path);
  const dests = u.files.map(f => join(to, ...f.rel.split('/')));
  const nothing = `Nothing was removed from ${from}`;
  const fail = (why: string) => {
    s.skipped.push({ name: u.name, why });
    s.bytes -= u.files.reduce((n, f) => n + f.bytes, 0);
    s.got = startGot;
    return 'not' as const;
  };
  // A model in parts with a part missing: refused before anything is copied. A part found only in the new folder was
  // moved there already (a move on one drive cut off between two renames) and counts as there.
  if (u.count) {
    const missing: number[] = [];
    for (let k = 1; k <= u.count; k++) {
      if (u.numbers!.includes(k)) continue;
      const first = u.files[0];
      const other = join(to, ...first.rel.split('/').slice(0, -1), fileName(first).replace(SPLIT, (_a, pre, _n, of, ext) => `${pre}-${String(k).padStart(5, '0')}-of-${of}${ext}`));
      if ((await sizeOf(other)) < 0) missing.push(k);
    }
    if (missing.length) return fail(`it is not complete (part${missing.length === 1 ? '' : 's'} ${missing.join(', ')} of ${u.count} ${missing.length === 1 ? 'is' : 'are'} missing), so none of it was moved. ${nothing}`);
  }
  // Every file free to take, and no different file of its name in the new folder: else none of the model moves.
  const there: boolean[] = [];
  for (const [k, f] of u.files.entries()) {
    s.now = fileName(f);
    if (!o.keep && (o.inUse?.(f.path) || !(await freeToMove(f.path)))) return fail(IN_USE);
    const size = await sizeOf(dests[k]);
    // Its place in the new folder is this very file under another name (a junction or link between the folders): it is
    // not moved, and never removed, as that would remove the only copy (outside audit M2, 17 Dec 2026).
    if (size >= 0 && (await oneOnDisk(f.path, dests[k]))) return fail(`it is in the new folder already: the folder it was in is another name for the same folder on disk, so nothing was moved or removed`);
    // The same name and size is not the same file (another revision of a model can be as big): only a file whose bytes
    // match is counted as already moved; any other is a different file and this model stays where it is.
    if (size >= 0 && (size !== f.bytes || !(await sameBytes(f.path, dests[k]).catch(() => false)))) {
      return fail(u.files.length === 1 ? 'a different file of that name is already in the new folder' : `a different file named as its ${partName(u, f)} is already in the new folder. ${nothing}`);
    }
    there.push(size >= 0);
  }
  // On the same drive: renamed one by one, and put back if one cannot be. A file whose rename says "another drive" is
  // copied instead, with every file after it.
  const renamed: number[] = [];
  const copies: number[] = [];
  const undo = async () => {
    for (const k of copies) await rm(`${dests[k]}${MOVING}`, { force: true }).catch(() => undefined);
    for (const k of renamed.reverse()) await rename(dests[k], u.files[k].path).catch(notSaved('models', u.files[k].path));
    s.got = startGot;
  };
  // A copy never renames: every file not there yet is copied.
  let across = o.keep === true;
  for (const [k, f] of u.files.entries()) {
    if (there[k]) continue;
    if (across) {
      // Its folder made first: only the rename above made it, so a copy (or a file after "another drive") had none.
      await mkdir(dirname(dests[k]), { recursive: true }).catch(() => undefined);
      copies.push(k);
      continue;
    }
    try {
      await mkdir(dirname(dests[k]), { recursive: true });
      await move(f.path, dests[k]);
      renamed.push(k);
      s.got += f.bytes;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EXDEV') {
        across = true;
        copies.push(k);
        continue;
      }
      await undo();
      return fail(u.files.length === 1 ? why1(e) : `${partName(u, f)} could not be moved (${why1(e)}). ${nothing}`);
    }
  }
  if (copies.length) {
    // Room for every copy first, so a model is not half copied to find the drive full.
    const need = copies.reduce((n, k) => n + u.files[k].bytes, 0);
    const room = await free(dirname(dests[copies[0]]));
    if (need + SPARE > room) {
      await undo();
      return fail(`there is not enough free space on ${driveOf(dests[copies[0]])} (it needs ${gbText(need)}, and ${gbText(room)} is free)${u.files.length === 1 ? '' : `. ${nothing}`}`);
    }
    // Each copied and checked under its MOVING name, all before any is put in place.
    for (const [i, k] of copies.entries()) {
      const f = u.files[k];
      let why = '';
      try {
        why = (await copyChecked(f, `${dests[k]}${MOVING}`, s, free, SPARE, o.signal)).why;
      } catch (e) {
        if (o.signal?.aborted) {
          await undo();
          s.skipped.push({ name: u.name, why: `the move was stopped before all of it was copied and checked. ${nothing}` });
          s.bytes -= u.files.reduce((n, x) => n + x.bytes, 0);
          return 'stopped';
        }
        why = why1(e);
      }
      if (why) {
        // The copies made so far go, this one's included (copyChecked removed its own .part).
        copies.splice(i + 1);
        await undo();
        return fail(u.files.length === 1 ? why : `${partName(u, f)} could not be copied (${why}). ${nothing}`);
      }
    }
    // Every copy is proved: all are put in place. If one cannot be, the copies (in place or not) are removed, and every
    // file stays where it was.
    const placed: number[] = [];
    for (const k of copies) {
      try {
        await rename(`${dests[k]}${MOVING}`, dests[k]);
        placed.push(k);
      } catch (e) {
        for (const p of placed) await rm(dests[p], { force: true }).catch(() => undefined);
        await undo();
        return fail(`${u.files.length === 1 ? 'its copy' : `${partName(u, u.files[k])}`} could not be put in place (${why1(e)}). ${nothing}`);
      }
    }
    // A copy is done once its copies are in place: nothing is removed.
    if (o.keep) {
      s.moved += u.files.length;
      return 'moved';
    }
    // Before any is removed: each is still free to take (a model loaded meanwhile). Else the copies go, and it stays.
    for (const k of copies) {
      const f = u.files[k];
      if (o.inUse?.(f.path) || !(await freeToMove(f.path))) {
        for (const p of copies) await rm(dests[p], { force: true }).catch(() => undefined);
        copies.length = 0;
        await undo();
        return fail(IN_USE);
      }
    }
  }
  if (o.keep) {
    s.moved += u.files.length;
    return 'moved';
  }
  // All of it is whole in the new folder: only now is it removed from where it was.
  const left: string[] = [];
  const kept: string[] = [];
  for (const [k, f] of u.files.entries()) {
    if (renamed.includes(k)) continue;
    // Removed only when its place in the new folder is another file on disk, of its size (proved equal above or copied
    // and checked): else it stays, and the words say so (outside audit M2, 17 Dec 2026).
    if (!(await twoOnDisk(f.path, dests[k])) || (await sizeOf(dests[k])) !== f.bytes) {
      kept.push(fileName(f));
      continue;
    }
    try {
      await unlink(f.path);
      if (there[k]) s.got += f.bytes;
    } catch (e) {
      left.push(`${fileName(f)} (${why1(e)})`);
    }
  }
  if (kept.length) s.notes?.push(`${u.name}: ${kept.join(', ')} ${kept.length === 1 ? 'was' : 'were'} kept in ${from}, as ${kept.length === 1 ? 'its copy' : 'their copies'} in ${to} could not be checked as a separate file of the same size there. Check both before deleting either.`);
  if (left.length) s.notes?.push(`${u.name} is moved and whole in ${to}, but ${left.join(', ')} could not be removed from ${from}: delete ${left.length === 1 ? 'it' : 'them'} there once ${left.length === 1 ? 'it is' : 'they are'} free.`);
  s.moved += u.files.length;
  return 'moved';
}

/**
 * Copies a move cut off by a crash left on the new drive (their MOVING names, in `dirs`' chat, image and helpers folders
 * and the folders inside them). The files they were copied from are still where they were, as a move removes them only
 * after every copy is in place. Run once at the start, before any move. Returns the paths removed.
 */
export async function clearMoveLeftovers(dirs: string[]): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string, depth: number) => {
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const full = join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < 5 && !e.name.startsWith('.')) await walk(full, depth + 1);
      } else if (e.isFile() && /\.tomlin-move\.part(\.part)?$/i.test(e.name)) {
        if (await rm(full, { force: true }).then(() => true, () => false)) out.push(full);
      }
    }
  };
  for (const root of new Set(dirs.filter(Boolean))) for (const part of PARTS) await walk(join(root, part), 0);
  return out;
}

/**
 * One file copied to `dest` and checked, the file it came from left as it is (a move removes it after; a backup keeps
 * it): written beside its place as .part, hashed as it is read, read back and hashed again, and checked against
 * `f.sha256` (Hugging Face's) when known, then put in place. A copy that fails the check is deleted. `spare`: what is
 * kept free on the drive it goes to. Returns why not ('' when it is in place) and the SHA-256 of the bytes read.
 * `s.got` counts its bytes as they are written, back to where it was when the copy is not kept.
 */
export async function copyChecked(f: MoveFile, dest: string, s: MoveState, free: (dir: string) => Promise<number>, spare: number, signal?: AbortSignal): Promise<{ why: string; sha256: string }> {
  const room = await free(dirname(dest));
  if (f.bytes + spare > room) return { why: `there is not enough free space on ${driveOf(dest)} (it needs ${gbText(f.bytes)}, and ${gbText(room)} is free)`, sha256: '' };
  const part = `${dest}.part`;
  const before = s.got;
  let sha256 = '';
  try {
    const counter = new Transform({
      transform(chunk: Buffer, _enc, done) {
        s.got += chunk.length;
        done(null, chunk);
      },
    });
    // Hashed as it is read (no extra read of the file it leaves), then the copy is read back once and hashed again.
    const read = createHash('sha256');
    const hasher = new Transform({
      transform(chunk: Buffer, _enc, done) {
        read.update(chunk);
        done(null, chunk);
      },
    });
    await pipeline(createReadStream(f.path), hasher, counter, createWriteStream(part), { signal });
    if ((await sizeOf(part)) !== f.bytes) throw new Error('the copy did not come out whole');
    // Written out to the drive before it is checked and put in place, so the file it came from is never removed while
    // its copy is still only in memory (a power cut or crash then would leave neither).
    const fh = await open(part, 'r+');
    try {
      await fh.sync();
    } finally {
      await fh.close();
    }
    const name = f.rel.split('/').pop()!;
    s.now = `${name} (checking the copy)`;
    sha256 = read.digest('hex');
    // Read back from the drive itself, not from the memory kept of the file just written (src/diskread.ts); where the
    // drive cannot be read directly, read the usual way.
    const why = copyCheckWhy(sha256, (await diskHashFile(part, signal)).sha256, f.sha256);
    s.now = name;
    if (why) {
      s.got = before;
      await rm(part, { force: true }).catch(() => undefined);
      return { why, sha256 };
    }
    await rename(part, dest);
  } catch (e) {
    s.got = before;
    await rm(part, { force: true }).catch(() => undefined);
    throw e;
  }
  s.got = before + f.bytes;
  return { why: '', sha256 };
}

/** A file's SHA-256, read through once. */
export async function hashFile(path: string, signal?: AbortSignal): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path, { signal })) h.update(chunk as Buffer);
  return h.digest('hex');
}

/**
 * Why a copy made by a move is not kept ('' when it is good): `read` is the SHA-256 of the bytes read from the file as it
 * was copied, `copy` that of the copy read back, `expected` Hugging Face's (or Pirate Face's) when known. The file it was
 * copied from stays where it was either way.
 */
export function copyCheckWhy(read: string, copy: string, expected?: string): string {
  if (copy !== read) return 'its copy came out damaged (the bytes written differ from the bytes read), so it was left where it was. Try the move again';
  const want = (expected ?? '').toLowerCase();
  if (/^[0-9a-f]{64}$/.test(want) && read !== want) return 'it does not match its SHA-256 from Hugging Face: it was damaged before this move, so it was left where it was. Delete it and download it again';
  return '';
}

/** What a move did, in plain words. */
export function moveSaid(s: MoveState): string {
  const list = (names: string[]) => (names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', '));
  if (!s.moved && !s.skipped.length) return s.state === 'stopped' ? 'Stopped before anything was moved.' : `There was nothing to move: your models are in ${s.to} already.`;
  const out: string[] = [];
  if (s.state === 'stopped') out.push('Stopped. Press Move again to carry on.');
  out.push(s.moved ? `Moved ${s.moved} model file${s.moved === 1 ? '' : 's'} (${gbText(s.got)}) to ${s.to}.` : 'No model file was moved.');
  const busy = s.skipped.filter(x => x.why === IN_USE).map(x => x.name);
  if (busy.length) out.push(`${list(busy)} could not be moved as ${busy.length === 1 ? 'it is' : 'they are'} in use${s.moved ? '; all others are now moved to the new location' : ''}. Press Drop in the top bar, then Move again. Until then ${busy.length === 1 ? 'it is' : 'they are'} still used from where ${busy.length === 1 ? 'it is' : 'they are'}.`);
  for (const x of s.skipped.filter(x => x.why !== IN_USE).slice(0, 4)) out.push(`${x.name} was not moved: ${x.why}.`);
  const rest = s.skipped.filter(x => x.why !== IN_USE).length - 4;
  if (rest > 0) out.push(`${rest} more ${rest === 1 ? 'was' : 'were'} not moved.`);
  out.push(...(s.notes ?? []));
  return out.join(' ');
}
