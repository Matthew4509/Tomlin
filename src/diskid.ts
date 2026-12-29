// Which physical disk each drive letter of this PC is: the disk's model and serial number, how it is connected, hard disk
// or SSD, the partition's GUID and the volume's serial. Shown where a drive is chosen (Back up to, Model storage), and
// kept for the drive that holds the models (data/models-drive.json), so a drive swapped for another one under the same
// letter is said instead of used as if it were the same. A letter means nothing: another disk can be D: tomorrow.
// A clone of the disk keeps the partition GUID and the volume serial but not the disk's own serial, so that is told too.
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeAtomic } from './atomic.ts';

/** One drive letter's disk. Each part is '' when Windows did not say (a USB box can hide its disk's serial). */
export interface DiskId {
  /** "D:" */
  drive: string;
  /** The disk's model, "WDC WD40EFZZ-68CPAN0". */
  model: string;
  /** The disk's own serial number, "WD-WCC4E1234567": it stays with the disk, a clone has its own. */
  serial: string;
  /** How it is connected: "SATA", "NVMe", "USB", "RAID". */
  bus: string;
  /** "HDD" or "SSD". */
  media: string;
  /** The partition's GUID: a clone keeps it. */
  part: string;
  /** The volume's serial, "1A2B3C4D": a clone and a copy of the partition keep it, a format changes it. */
  vol: string;
}

/** What the PowerShell below answered (as JSON), by letter. Pure. */
export function diskIdsFrom(text: string): Record<string, DiskId> {
  let got: unknown;
  try {
    got = JSON.parse(text);
  } catch {
    return {};
  }
  const out: Record<string, DiskId> = {};
  for (const r of (Array.isArray(got) ? got : [got]) as Record<string, unknown>[]) {
    if (!r || typeof r !== 'object') continue;
    const drive = `${String(r.d ?? '').toUpperCase()}:`;
    if (!/^[A-Z]:$/.test(drive)) continue;
    const s = (k: string) => String(r[k] ?? '').trim();
    out[drive] = { drive, model: s('m'), serial: s('n'), bus: s('b'), media: s('t'), part: s('g').replace(/[{}]/g, '').toLowerCase(), vol: s('v').replace(/-/g, '').toUpperCase() };
  }
  return out;
}

// One PowerShell for all of them: the disks, their media type, the volume serials, then each partition with a letter.
const IDS = [
  '$k=@{}; Get-Disk | ForEach-Object { $k[[string]$_.Number]=$_ }',
  '$t=@{}; Get-PhysicalDisk | ForEach-Object { $t[[string]$_.DeviceId]=[string]$_.MediaType }',
  '$v=@{}; Get-CimInstance Win32_LogicalDisk | ForEach-Object { $v[[string]$_.DeviceID]=[string]$_.VolumeSerialNumber }',
  'Get-Partition | Where-Object DriveLetter | ForEach-Object { $x=$k[[string]$_.DiskNumber]; [pscustomobject]@{ d=[string]$_.DriveLetter; m=[string]$x.FriendlyName; n=[string]$x.SerialNumber; b=[string]$x.BusType; t=$t[[string]$_.DiskNumber]; g=[string]$_.Guid; v=$v[([string]$_.DriveLetter)+":"] } } | ConvertTo-Json -Compress',
].join('; ');

/** How the disks are asked for (a test gives its own). */
export const diskProbe = {
  read: async (): Promise<string> => {
    if (process.platform !== 'win32') return '[]';
    const exe = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return new Promise<string>(done => execFile(exe, ['-NoProfile', '-NonInteractive', '-Command', IDS], { windowsHide: true, timeout: 15_000, maxBuffer: 1 << 20 }, (_e, out) => done(String(out ?? ''))));
  },
  /** How long a reading is kept: a disk is swapped far less often than the page asks. */
  keepMs: 10 * 60_000,
  /** True while no PowerShell may be started (a model loads: src/modelhome.ts sets it). The kept reading answers. */
  held: (): boolean => false,
};

let kept: { at: number; ids: Record<string, DiskId> } | null = null;
let reading: Promise<Record<string, DiskId>> | null = null;

function readNow(): Promise<Record<string, DiskId>> {
  // Started on the next turn, not inside the caller: starting PowerShell takes tens of milliseconds on Windows, and a
  // hello (which asks without waiting) must answer at once.
  return (reading ??= new Promise<void>(r => setImmediate(r)).then(() => diskProbe.read()).then(diskIdsFrom, () => ({} as Record<string, DiskId>)).then(ids => {
    // An empty answer (PowerShell timed out) does not throw away what was known.
    if (Object.keys(ids).length || !kept) kept = { at: Date.now(), ids };
    return kept.ids;
  }).finally(() => {
    reading = null;
  }));
}

/**
 * This PC's disks by letter. A reading up to 10 minutes old answers at once, and one older is answered as it is while a
 * new one is read behind; only the first asking waits (about a second). `fresh`: read now (a drive was plugged in).
 */
export async function diskIds(fresh = false): Promise<Record<string, DiskId>> {
  if ((fresh || !kept) && !(kept && diskProbe.held())) return readNow();
  if (kept && Date.now() - kept.at > diskProbe.keepMs && !diskProbe.held()) void readNow();
  return kept?.ids ?? {};
}

/**
 * The same, never waiting: as last read ({} before the first reading), with a reading started behind when there is none
 * or it is old. For a linked PC's hello, which is given 3 s.
 */
export function diskIdsKnown(): Record<string, DiskId> {
  if ((!kept || Date.now() - kept.at > diskProbe.keepMs) && !diskProbe.held()) void readNow();
  return kept?.ids ?? {};
}

/** For a test: forget what was read. */
export function forgetDiskIds(): void {
  kept = null;
}

/** "WDC WD40EFZZ-68CPAN0, hard disk on SATA, serial WD-WCC4E1234567"; '' when nothing is known. Pure. */
export function diskWords(id: DiskId | null | undefined): string {
  if (!id || (!id.model && !id.serial)) return '';
  const kind = id.media === 'SSD' ? 'SSD' : id.media === 'HDD' ? 'hard disk' : 'disk';
  const bus = id.bus && !/^(unknown|0)$/i.test(id.bus) ? ` on ${id.bus}` : '';
  return [id.model || 'A disk', `${kind}${bus}`, id.serial ? `serial ${id.serial}` : 'no serial given'].join(', ');
}

/** "volume serial 1A2B-3C4D"; '' when not known. Pure. */
export const volWords = (id: DiskId | null | undefined): string => (id?.vol ? `volume serial ${id.vol.slice(0, 4)}-${id.vol.slice(4)}` : '');

/**
 * Whether the disk under a letter is still the one marked: '' the same; 'clone' another disk holding a copy of the same
 * partition (its GUID kept, the disk's serial not); 'other' another disk or partition. The disk's serial decides when
 * both have one; else the partition's GUID; else the volume serial; nothing known on either side is not a change. Pure.
 */
export function diskChange(was: Pick<DiskId, 'serial' | 'part' | 'vol'>, now: Pick<DiskId, 'serial' | 'part' | 'vol'>): '' | 'clone' | 'other' {
  if (was.serial && now.serial) return was.serial === now.serial ? '' : was.part && was.part === now.part ? 'clone' : 'other';
  if (was.part && now.part) return was.part === now.part ? '' : 'other';
  if (was.vol && now.vol) return was.vol === now.vol ? '' : 'other';
  return '';
}

// ---- The drive that holds the models ----

/** data/models-drive.json: the folder the models are kept in, and the disk under it when it was marked. */
export interface DriveMark {
  dir: string;
  id: DiskId;
  at: string;
}

export async function readMark(file: string): Promise<DriveMark | null> {
  try {
    const m = JSON.parse(await readFile(file, 'utf8')) as DriveMark;
    return m && typeof m.dir === 'string' && m.id && typeof m.id === 'object' ? m : null;
  } catch {
    return null;
  }
}

export const writeMark = (file: string, m: DriveMark): Promise<void> => writeAtomic(file, JSON.stringify(m, null, 1));

/**
 * The line Model storage shows when the disk under the models folder is not the one marked ('' when it is, or nothing is
 * known). Pure.
 */
export function swapLine(mark: DriveMark, now: DiskId): string {
  const change = diskChange(mark.id, now);
  if (!change) return '';
  const was = diskWords(mark.id) || 'another disk';
  const is = diskWords(now) || 'a disk TOMLIN cannot name';
  const what = change === 'clone' ? 'a copy of it on another disk' : 'not the disk it was';
  return `The drive your models are kept on, ${now.drive}, is ${what}: it was ${was}, and is now ${is}. The models listed may not be the ones you had. If this is the drive you mean to use now, press This is the right drive.`;
}
