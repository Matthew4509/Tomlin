// Where a chat model download goes when the models folder's drive has no room for it: another folder this PC keeps
// models in, on another drive with room. Only folders the owner chose for models count: the models folder now, and the
// folders chosen before it that models-home.txt still names (src/modelhome.ts ModelsHome: their models are read where
// they are). The usual folder in the home counts only while it is the models folder now: the owner moved models off it.
// A model goes whole into one folder: every part of a model in parts lands on the same drive. Nothing is written when
// no such folder has room. Used by src/server/hf.ts; tested in test/autodrive.test.ts.
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { gbText } from './bytes.ts';
import type { DlItem } from './dlqueue.ts';
import { SPARE, driveOf } from './modelhome.ts';
import { isNetworkPath } from './workspace.ts';

const same = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase();
const isDir = (dir: string): boolean => {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
};

/**
 * The folders models may go to on this PC, the models folder now first: then each folder chosen before it that is there
 * now, not on a network, not the usual folder (unless it is the models folder now), one per drive (the first named),
 * never on the models folder's own drive (it has the same room).
 */
export function approvedHomes(home: string, others: string[], usual: string, exists: (dir: string) => boolean = isDir): string[] {
  const out = [home];
  const drives = new Set([driveOf(home)]);
  for (const dir of others) {
    if (!dir || same(dir, usual) || isNetworkPath(dir) || !exists(dir)) continue;
    const drive = driveOf(dir);
    if (drives.has(drive)) continue;
    drives.add(drive);
    out.push(dir);
  }
  return out;
}

/**
 * What the downloads not finished still write, by drive: a models-folder line on its folder's drive (its own `home`,
 * else the models folder now), a Model store line on its drive.
 */
export function queuedByDrive(list: DlItem[], homeNow: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const x of list) {
    if (x.state !== 'waiting' && x.state !== 'running') continue;
    const drive = x.to === 'store' ? x.drive : driveOf(x.home || homeNow);
    out[drive] = (out[drive] ?? 0) + Math.max(0, x.bytes - x.got);
  }
  return out;
}

export interface PlaceAsk {
  /** The model's name, as the words say it. */
  name: string;
  /** Bytes it needs (all its parts). */
  need: number;
  /** approvedHomes: the models folder now first. */
  homes: string[];
  /** queuedByDrive. */
  queued: Record<string, number>;
  /** Free bytes on the drive a folder is on (Infinity when it cannot be read). */
  freeBytes: (dir: string) => Promise<number>;
  spare?: number;
}

export interface PlaceRoom { dir: string; drive: string; free: number; before: number }

/**
 * Where the download goes: `dir` (a models folder: chat\ inside it), with `said` empty when it is the models folder now,
 * else why it went elsewhere. Or `rooms`, every folder's room, when none has room (nothing is to be written).
 */
export async function placeDownload(a: PlaceAsk): Promise<{ dir: string; said: string } | { rooms: PlaceRoom[] }> {
  const spare = a.spare ?? SPARE;
  const rooms: PlaceRoom[] = [];
  for (const dir of a.homes) {
    const drive = driveOf(dir);
    rooms.push({ dir, drive, free: await a.freeBytes(dir).catch(() => 0), before: a.queued[drive] ?? 0 });
  }
  const fits = (r: PlaceRoom) => a.need + r.before + spare <= r.free;
  const home = rooms[0];
  if (fits(home)) return { dir: home.dir, said: '' };
  const left = (r: PlaceRoom) => r.free - r.before;
  const other = rooms.slice(1).filter(fits).sort((x, y) => left(y) - left(x))[0];
  if (!other) return { rooms };
  const ahead = home.before ? `, and the downloads before it in the list need ${gbText(home.before)} of that` : '';
  return {
    dir: other.dir,
    said: `${home.drive} has ${gbText(home.free)} free${ahead}, too little for ${a.name} (${gbText(a.need)}, with ${gbText(spare)} kept free besides); it goes to ${other.drive}, ${gbText(other.free)} free, into ${other.dir}.`,
  };
}

/** Why it cannot be downloaded, when this PC keeps models on more than one drive and none has room. */
export function noRoomWords(name: string, need: number, rooms: PlaceRoom[], spare = SPARE): string {
  const each = rooms.map(r => `${r.drive} has ${gbText(r.free)} free${r.before ? ` (the downloads before it in the list need ${gbText(r.before)} of that)` : ''}`);
  return `Not enough free disk space: ${name} needs ${gbText(need)}, with ${gbText(spare)} kept free besides, and no drive this PC keeps models on has room for it: ${each.join('; ')}. Nothing was downloaded. Free some space (or delete a model you no longer use), then try again.`;
}

/** Why a download placed in another models folder cannot be written there now ('' when it can). */
export function placedWhy(x: Pick<DlItem, 'home' | 'name'>, homes: { home: string; others: string[] }, exists: (dir: string) => boolean = isDir): string {
  if (!x.home) return '';
  if (!same(x.home, homes.home) && !homes.others.some(o => same(o, x.home!))) return `${x.home} is no longer a folder this PC keeps models in, so ${x.name} was not downloaded there. Remove this line, then press Download again.`;
  if (!exists(x.home)) return `${x.home} is not there now (its drive is unplugged?), so ${x.name} was not downloaded. Plug the drive in and press Download again, or Remove this line.`;
  return '';
}
