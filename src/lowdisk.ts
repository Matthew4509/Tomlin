// One low-disk floor for the whole app, and a warning. Each writer keeps its own room free as it writes (2 GB for
// downloads, copies and backups, 6 GB for a loan, 10 GB for project backups, 20 GB for the weight cache), but until
// this nothing said a drive was nearly full except during a loan, and a node nobody opens filled its drive unseen.
// Every few minutes the free space of the drive TOMLIN's data is on and of the drive its models are on is read: under
// LOW_DISK a line goes in the log (a louder one under VERY_LOW_DISK), one more when it has room again, and a
// notification at most once a day for each drive. Started by src/diskcare.ts; tested in test/lowdisk.test.ts.
import { stat, statfs } from 'node:fs/promises';
import { driveOf } from './cleanup.ts';
import { readData, writeAtomic } from './atomic.ts';
import { gbText } from './bytes.ts';
import { notSaved } from './log.ts';

const GB = 2 ** 30;
/** Under this much free on a drive TOMLIN writes to, it says so. */
export const LOW_DISK = 10 * GB;
/** Under this much it says so louder: Windows and every program on the PC start to fail. */
export const VERY_LOW_DISK = 5 * GB;
/** Room again: this much more than the floor (so a drive hovering at the floor is not said every few minutes). */
export const ROOM_AGAIN = LOW_DISK + GB;
/** A notification for one drive at most this often. */
export const TELL_EVERY_MS = 24 * 3600_000;
/** How often the drives are read. */
export const CHECK_EVERY_MS = 5 * 60_000;

export type Level = 'ok' | 'low' | 'very low';

export interface DriveState {
  level: Level;
  /** When a notification last went for this drive (ms; 0: never). */
  toldAt: number;
}


/** The floors one drive is held to: under `low` said, under `veryLow` said louder. */
export interface Floor {
  low: number;
  veryLow: number;
}

/** The floors on a PC's own drive. */
export const PC_FLOOR: Floor = { low: LOW_DISK, veryLow: VERY_LOW_DISK };

/**
 * The floors on a USB stick node: a share of its drive, never over a PC's. Found 1 Dec 2026: a stick keeps TOMLIN in a
 * 4 GB persistence file, so the 10 GB floor could never be met and a fresh stick warned at every start. A tenth of the
 * drive (at least 256 MB) is low, a twentieth (at least 128 MB) very low: 0.4 and 0.2 GB on a 4 GB file.
 */
export function stickFloor(size: number): Floor {
  const MB = 2 ** 20;
  return { low: Math.min(LOW_DISK, Math.max(256 * MB, size * 0.1)), veryLow: Math.min(VERY_LOW_DISK, Math.max(128 * MB, size * 0.05)) };
}

/**
 * One reading of one drive: the state after it, the log line it calls for (null: none) and the notification words
 * (null: none due). `drive`: "C:" or a share's name; `what`: what TOMLIN keeps there ("your data and models"). Pure.
 * `o.floor`: the drive's floors (a PC's when not given); `o.platform`: whose words ("Windows" only on Windows).
 */
export function diskStep(was: DriveState, free: number, drive: string, what: string, now: number, o: { floor?: Floor; platform?: NodeJS.Platform } = {}): { state: DriveState; line: { loud: boolean; text: string } | null; tell: string | null } {
  const { low, veryLow } = o.floor ?? PC_FLOOR;
  // Room again a little over the floor (a GB on a PC, a quarter of the floor on a small drive).
  const again = o.floor ? low + Math.min(GB, low / 4) : ROOM_AGAIN;
  const level: Level = free < veryLow ? 'very low' : free < low ? 'low' : was.level !== 'ok' && free < again ? was.level : 'ok';
  // Windows words on Windows only: a stick node runs Linux (1 Dec 2026).
  const fails = (o.platform ?? process.platform) === 'win32' ? 'Windows and programs start' : 'The system and its programs start';
  let line: { loud: boolean; text: string } | null = null;
  if (level === 'very low' && was.level !== 'very low') line = { loud: true, text: `Drive ${drive} is nearly full: only ${gbText(free)} free. TOMLIN keeps ${what} there. ${fails} to fail when a drive is full: free up space on it now.` };
  else if (level === 'low' && was.level === 'ok') line = { loud: false, text: `Drive ${drive} has ${gbText(free)} free, under the ${gbText(low)} TOMLIN keeps free. TOMLIN keeps ${what} there. Free up some space on it.` };
  else if (level === 'ok' && was.level !== 'ok') line = { loud: false, text: `Drive ${drive} has room again: ${gbText(free)} free.` };
  let tell: string | null = null;
  let toldAt = was.toldAt;
  // A time more than a day ahead was kept while the clock was wrong: it holds nothing back (else a clock set back by
  // years kept every notification back for years).
  if (level !== 'ok' && Math.abs(now - was.toldAt) >= TELL_EVERY_MS) {
    tell = `Drive ${drive} is nearly full: ${gbText(free)} free. TOMLIN keeps ${what} there. Free up some space on it, or downloads, backups and lending will stop.`;
    toldAt = now;
  }
  return { state: { level, toldAt }, line, tell };
}

/**
 * The drives to watch, one entry each: places on one drive are joined ("your data and models"). A place with no drive
 * letter (Linux) is told apart by `dev` (the device its folder is on) when given: two folders on one device are one
 * drive, named by the folder that holds both (found 1 Dec 2026: a stick said the same drive twice, once per folder).
 */
export function drivesOf(places: { path: string; what: string; dev?: number | null }[]): { drive: string; path: string; what: string }[] {
  const out: { drive: string; path: string; what: string; key: string; paths: string[] }[] = [];
  for (const p of places) {
    if (!p.path) continue;
    const letter = driveOf(p.path);
    const key = (letter || (p.dev != null ? `dev:${p.dev}` : p.path)).toLowerCase();
    const had = out.find(d => d.key === key);
    if (!had) out.push({ drive: letter || p.path, path: p.path, what: p.what, key, paths: [p.path] });
    else {
      if (!had.what.includes(p.what)) had.what = `${had.what} and ${p.what}`;
      had.paths.push(p.path);
      if (!letter) had.drive = sharedFolder(had.paths);
    }
  }
  return out.map(({ drive, path, what }) => ({ drive, path, what }));
}

/** The deepest folder that holds every one of `paths` ("/" at least). */
function sharedFolder(paths: string[]): string {
  const sep = paths[0].includes('\\') ? '\\' : '/';
  const parts = paths.map(p => p.split(/[\\/]/));
  const same: string[] = [];
  for (let i = 0; i < parts[0].length && parts.every(x => x[i] === parts[0][i]); i++) same.push(parts[0][i]);
  return same.join(sep) || sep;
}

/** Free bytes for the drive `path` is on, or null when it cannot be read (a drive unplugged). */
export const freeOn = (path: string): Promise<number | null> => statfs(path).then(s => s.bavail * s.bsize, () => null);

/** Size in bytes of the drive `path` is on, or null when it cannot be read. */
export const sizeOn = (path: string): Promise<number | null> => statfs(path).then(s => s.blocks * s.bsize, () => null);

/** The device a folder is on (Linux: tells two folders on one drive apart from two drives), or null. */
const devOf = (path: string): Promise<number | null> => stat(path).then(s => s.dev, () => null);

export interface WatchDeps {
  /** Where TOMLIN writes, read each time (the models folder can be moved while it runs). */
  places: () => { path: string; what: string }[];
  free?: (path: string) => Promise<number | null>;
  /** A line for the log; `loud`: an error line, not a warning. */
  say: (loud: boolean, text: string) => void;
  /** A notification (the caller checks Mute). */
  tell: (text: string) => Promise<void> | void;
  /** Where the time of the last notification for each drive is kept, so a restart does not say it again the same day. */
  file?: string;
  /** A USB stick node: each drive's floors are a share of its size (stickFloor), not a PC's 10 and 5 GB. */
  stick?: boolean;
  size?: (path: string) => Promise<number | null>;
  dev?: (path: string) => Promise<number | null>;
  platform?: NodeJS.Platform;
}

export class LowDiskWatch {
  private states = new Map<string, DriveState>();
  private loaded = false;
  private d: WatchDeps;

  constructor(d: WatchDeps) {
    this.d = d;
  }

  /** Reads every drive once; a log line and a notification when due. Never throws. */
  async check(now = Date.now()): Promise<void> {
    try {
      if (!this.loaded && this.d.file) {
        const raw = await readData<unknown>(this.d.file, {}).catch(() => ({}));
        // A file that holds no times (null, a list) reads as none: it must never stop the drives being read.
        const kept = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, number>;
        for (const [drive, toldAt] of Object.entries(kept)) if (Number.isFinite(toldAt)) this.states.set(drive, { level: 'ok', toldAt });
      }
      this.loaded = true;
      let told = false;
      const places = await Promise.all(this.d.places().map(async p => ({ ...p, dev: p.path && !driveOf(p.path) ? await (this.d.dev ?? devOf)(p.path) : null })));
      for (const { drive, path, what } of drivesOf(places)) {
        const free = await (this.d.free ?? freeOn)(path);
        if (free === null) continue;
        const key = drive.toLowerCase();
        const size = this.d.stick ? await (this.d.size ?? sizeOn)(path) : null;
        const floor = size ? stickFloor(size) : undefined;
        const r = diskStep(this.states.get(key) ?? { level: 'ok', toldAt: 0 }, free, drive, what, now, { floor, platform: this.d.platform });
        this.states.set(key, r.state);
        if (r.line) this.d.say(r.line.loud, r.line.text);
        if (r.tell) {
          told = true;
          await Promise.resolve(this.d.tell(r.tell)).catch(() => undefined);
        }
      }
      if (told && this.d.file) await writeAtomic(this.d.file, JSON.stringify(Object.fromEntries([...this.states].map(([k, s]) => [k, s.toldAt])))).catch(notSaved('disk', this.d.file));
    } catch {
      // A reading that failed is tried again at the next one.
    }
  }

  /** The level each drive was at, last read (for tests and the log). */
  level(drive: string): Level {
    return this.states.get(drive.toLowerCase())?.level ?? 'ok';
  }

  /** Reads now and every `everyMs`; gives the way to stop. */
  start(everyMs = CHECK_EVERY_MS): () => void {
    void this.check();
    const t = setInterval(() => void this.check(), everyMs);
    t.unref();
    return () => clearInterval(t);
  }
}

/** Under this much free on the drive the gallery is on, the picture pane says so (a reminder only: pictures still save). */
export const PICTURE_ROOM = 2 * GB;

/** The picture pane's reminder ('' when there is room, or the free space could not be read). `drive`: "C:", or '' when not known. */
export function pictureRoomLine(free: number | null, drive: string): string {
  if (free === null || free >= PICTURE_ROOM) return '';
  return `${drive ? `Drive ${drive}` : 'The drive the gallery is on'} has ${gbText(free)} free. Pictures still save; free up space soon.`;
}
