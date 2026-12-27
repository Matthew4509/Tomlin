// Copies between linked PCs (2.0.32). A model one PC shares can be copied to another, so it is not downloaded from
// Hugging Face again (delete it here to save room, copy it back from a node later); a host can send one of its models
// to a node (installed there from here); and a host can keep a restore point (a backup of its data) on a node. The
// owner of each PC ticks what linked PCs may do there (Network, "Sharing permissions"): nothing until
// ticked; every model on a node is seen by linked PCs, and copied only with "Sharing of models" ticked.
// Files cross the encrypted link (src/link.ts) in pieces of 16 MB, each one a request of its own, sealed with the
// link's keys and tied to that request: a piece changed on the way, sent twice or out of place is refused, and a copy
// cut short carries on from where it stopped. Sending a model to a node needs no tick there (2.0.56): every linked PC
// may. The parts (both sides) are here, tested in test/carry.test.ts; the doors are in src/jobrun/copies.ts (this PC
// asking) and src/jobrun/node.ts (a node answering).
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, type Hash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { open, mkdir, readdir, readFile, rename, rm, stat, statfs, truncate, utimes, writeFile } from 'node:fs/promises';
import { basename, dirname, join, parse, resolve, sep } from 'node:path';
import type { SharedModel } from './nodestaff.ts';
import type { RunnerHello } from './runnerpush.ts';
import * as git from './gitstore.ts';
import { inFileTurn, writeAtomic } from './atomic.ts';
import { cleanJobList, type Job } from './drivejobs.ts';
import { drives, theirDriveHint } from './modelhome.ts';
import { copyDone, copyWrote, writerOf } from './download.ts';
import { oneWriter } from './dlranges.ts';
import { log } from './log.ts';
import { checkPublished, shippedHashes, type HashIndex, type HfVerdict } from './hfhashes.ts';
import { awaitCheck, endCheck, touchCheck } from './checking.ts';
import { DiskReadError, diskSumRange } from './diskread.ts';

// ---- What linked PCs may do here ----

export interface Allow {
  /** "Sharing of models": linked PCs may copy the models on this PC. */
  pull: boolean;
  /** "Enable backups": a linked PC may keep its projects (a git repository) and restore points (its data) here. */
  backup: boolean;
  /** "Allow host to update TOMLIN remotely" (2.0.33): a linked PC with a newer version may install it here (src/update.ts). */
  update: boolean;
  /** "Allow host to test and change model run settings" (2.0.56): a linked PC may set a model's run settings here (src/runset.ts). */
  tune: boolean;
  /** "Allow to be used as part of a cluster" (Max mode; 2.0.58 "Lend card memory to linked PCs"): a linked PC's chat runner may use this PC's card while nobody is using it (src/maxlend.ts). */
  lend: boolean;
  /**
   * "Accept models from linked PCs" (2.0.61): a linked PC may send a model here, which this PC's runners then read.
   * Before, any linked PC could, with no tick (audit X3).
   */
  receive: boolean;
  /**
   * "Let linked PCs pull TOMLIN updates from here" (26 Oct): a linked PC may copy this PC's app files (only those, read
   * only) to update itself from them (src/update.ts giveSide).
   */
  give: boolean;
  /**
   * "Allow host to turn this PC off" (17 Nov 2026): a linked PC may shut this PC down, one PC at a time, with this PC's
   * app lock PIN typed on the host (src/poweroff.ts). ON unless it is unticked, so an updated node can be turned off
   * with no one logging in to tick it. Never given to a guest link.
   */
  off: boolean;
  /**
   * "Let PCs my host introduces connect to this PC directly": a PC linked to the same host may call this one with no
   * host in the middle, for what the host allowed that pair (src/peerlink.ts). Off until ticked; the other ticks still
   * apply to what such a PC does. Left out when off, so a set of ticks saved before reads back the same.
   */
  peer?: boolean;
  /**
   * "Run compute for apps" (PLAN-2026-12-11-APP-API-COMPUTE.md): a linked admin PC may run an app's WebAssembly job
   * here, on this PC's CPU and RAM (src/compute.ts). ON unless unticked (a node is set up to work for its admin PC), never
   * for a guest; This PC's "Allow all" ticks it too. An untick is kept as false.
   */
  compute?: boolean;
  /**
   * "Run GPU compute for apps" (Phase 2, PLAN-2026-12-11-GPU-COMPUTE-IDLE-DROP.md): a linked admin PC may run an app's
   * WebGPU compute shader here on this PC's graphics card (src/gpu.ts). Its own tick, apart from "Run compute for apps":
   * a shader is held to its buffers, but graphics drivers have faults. ON unless unticked, never for a guest; This
   * PC's "Allow all" ticks it too. An untick is kept as false. Windows' compiler file is still copied only after its Agree (src/gpucompiler.ts).
   */
  gpu?: boolean;
}

/**
 * The ticks of a PC that has saved none: every one off except "Allow host to turn this PC off" and CPU and GPU compute
 * for apps, which are on until unticked.
 */
export const NO_ALLOW: Allow = { pull: false, backup: false, update: false, tune: false, lend: false, receive: false, give: false, off: true, compute: true, gpu: true };

/**
 * The ticks as saved or said in a hello; the old "Allow host to push models" tick (before 2.0.56) is not read.
 */
export function cleanAllow(raw: unknown): Allow {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return { pull: o.pull === true, backup: o.backup === true, update: o.update === true, tune: o.tune === true, lend: o.lend === true, receive: o.receive === true, give: o.give === true, off: o.off !== false, ...(o.peer === true ? { peer: true } : {}), compute: o.compute !== false, gpu: o.gpu !== false };
}

/**
 * A PC started from a Bootable USB stick never keeps backups for other PCs (restore points or projects): its disk is
 * small and can be wiped or pulled out. Its "Enable backups" tick, if it was ever set, reads as off.
 */
export function ownAllow(raw: unknown, onStick: boolean): Allow {
  const a = cleanAllow(raw);
  return onStick ? { ...a, backup: false } : a;
}

/** "Allow all" is ticked when every one is. */
export const allowsAll = (a: Allow) => a.pull && a.backup && a.update && a.tune && a.lend && a.receive && a.give;

// ---- Sizes ----

/** One piece of a file on the link. */
export const PIECE = 16 * 2 ** 20;
/** Room left free on a disk after a copy, so a PC is never filled to the brim. */
export const SPARE = 2 * 2 ** 30;
/**
 * The same on a Bootable USB stick: its own folder lives in a persistence file of about 4 GB, so 2 GB kept free there
 * refused every update once a 1.6 GB model was on it (3 Dec 2026). 100 MB is room for an update's own size besides, and
 * a model copied there still never fills it to the brim.
 */
export const STICK_SPARE = 100 * 2 ** 20;
/** What is kept free on linked PC `pc`: less on a stick. */
export const spareOf = (pc: { usb?: boolean }): number => (pc.usb ? STICK_SPARE : SPARE);
/**
 * Kept free on a node when a linked PC's projects are backed up to it: that backup comes by itself every few minutes
 * and keeps every version of every file, so it stops well before the disk is short for the PC's own work.
 */
export const PROJECTS_SPARE = 10 * 2 ** 30;
/** Restore points kept on a node for each linked PC: the newest ones; older ones go as a new one comes in. */
export const KEEP_FOR_PC = 3;
/** Nothing larger crosses as one file (the biggest chat models on Hugging Face are split well below this). */
const MAX_FILE = 200 * 2 ** 30;

// Under 0.1 GB in MB: "needs 0.0 GB" was said of an update of a few MB.
const GB = (n: number) => (n < 0.1 * 2 ** 30 ? `${Math.max(1, Math.round(n / 2 ** 20))} MB` : `${(n / 2 ** 30).toFixed(n >= 10 * 2 ** 30 ? 0 : 1)} GB`);

// ---- Names that may cross ----

/** A chat model file as one PC names it to another: a file name only, a .gguf, never a way out of the folder. */
export function safeModelFile(v: unknown): string | null {
  return typeof v === 'string' && /^[\w][\w .()+[\]-]{0,199}\.gguf$/i.test(v) && !v.includes('..') ? v : null;
}

/** A backup's file name as a host names it: as keep.ts makes them ("2026-10-06 101500 by hand.zip"). */
export function safeBackupName(v: unknown): string | null {
  return typeof v === 'string' && /^[\w][\w .()-]{0,150}\.zip$/i.test(v) && !v.includes('..') ? v : null;
}

/**
 * The files of a chat model: its first part and the parts beside it (name-00001-of-00003.gguf ...), in order; else it.
 * With a part missing this gives the first part alone: anything that copies, sends or moves uses wholeParts instead.
 */
export function modelParts(first: string, names: string[]): string[] {
  const m = /^(.*)-00001-of-(\d{5})\.gguf$/i.exec(first);
  if (!m) return [first];
  const count = Number(m[2]);
  const want = Array.from({ length: count }, (_, k) => `${m[1]}-${String(k + 1).padStart(5, '0')}-of-${m[2]}.gguf`.toLowerCase());
  const byLower = new Map(names.map(n => [n.toLowerCase(), n]));
  return want.every(w => byLower.has(w)) ? want.map(w => byLower.get(w)!) : [first];
}

/**
 * The part numbers of split chat model `first` that are not among `names`; [] when every part is there, or when it is
 * not split. A model with any part missing is never moved, sent or copied: part 1 alone would cross, and a move would
 * then delete the parts that never left.
 */
export function missingParts(first: string, names: string[]): number[] {
  const m = /^(.*)-00001-of-(\d{5})\.gguf$/i.exec(first);
  if (!m) return [];
  const have = new Set(names.map(n => n.toLowerCase()));
  const out: number[] = [];
  for (let k = 1; k <= Number(m[2]); k++) if (!have.has(`${m[1]}-${String(k).padStart(5, '0')}-of-${m[2]}.gguf`.toLowerCase())) out.push(k);
  return out;
}

/** The files of a chat model when every part is here (as modelParts); null when any part is missing, so part 1 is never taken alone. */
export function wholeParts(first: string, names: string[]): string[] | null {
  return missingParts(first, names).length ? null : modelParts(first, names);
}

/**
 * The files of a chat model on the disk to delete: every part of a split model that is there, also when one is missing
 * (a download cut off, a part deleted by hand), so no part is left behind to list the model again; else the file. After a
 * move, unproved() of these against the files the move checked decides whether any go.
 */
export function partsPresent(first: string, names: string[]): string[] {
  const m = /^(.*)-00001-of-(\d{5})\.gguf$/i.exec(first);
  if (!m) return [first];
  const byLower = new Map(names.map(n => [n.toLowerCase(), n]));
  const found = Array.from({ length: Number(m[2]) }, (_, k) => byLower.get(`${m[1]}-${String(k + 1).padStart(5, '0')}-of-${m[2]}.gguf`.toLowerCase())).filter((n): n is string => !!n);
  return found.length ? found : [first];
}

/** A split model's parts in one folder with their sizes, by lower-case name; null when a part is missing or unreadable. */
async function partSizes(first: string): Promise<Map<string, { path: string; bytes: number }> | null> {
  let names: string[];
  try {
    names = await readdir(dirname(first));
  } catch {
    return null;
  }
  const parts = partsPresent(basename(first), names);
  const want = /-00001-of-(\d{5})\.gguf$/i.exec(basename(first));
  if (want && parts.length !== Number(want[1])) return null;
  const out = new Map<string, { path: string; bytes: number }>();
  for (const n of parts) {
    const p = join(dirname(first), n);
    try {
      const s = await stat(p);
      if (!s.isFile()) return null;
      out.set(n.toLowerCase(), { path: p, bytes: s.size });
    } catch {
      return null;
    }
  }
  return out;
}

/**
 * Whether `other` (a model's first file) is another whole copy of the model at `keep`: every part there, of the same
 * names and sizes, with the copy at `keep` whole too. `files`: the other copy's files, to delete while `keep` stays.
 * `why`: 'keep' (the copy that stays is not whole), 'gone' (the other is not whole or cannot be read), 'differ'.
 */
export async function sameCopy(keep: string, other: string): Promise<{ why: ''; files: string[] } | { why: 'keep' | 'gone' | 'differ' }> {
  if (resolve(keep).toLowerCase() === resolve(other).toLowerCase()) return { why: 'differ' };
  const [a, b] = await Promise.all([partSizes(keep), partSizes(other)]);
  if (!a) return { why: 'keep' };
  if (!b) return { why: 'gone' };
  if (a.size !== b.size || [...b].some(([n, f]) => a.get(n)?.bytes !== f.bytes)) return { why: 'differ' };
  return { why: '', files: [...b.values()].map(f => f.path) };
}

/** Part numbers in words: "part 2", "parts 2-6", "parts 2, 4 and 7". */
export function partsWords(nums: number[]): string {
  const runs: string[] = [];
  for (let i = 0; i < nums.length; ) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === nums[j] + 1) j++;
    runs.push(j > i ? `${nums[i]}-${nums[j]}` : String(nums[i]));
    i = j + 1;
  }
  const said = runs.length > 1 ? `${runs.slice(0, -1).join(', ')} and ${runs[runs.length - 1]}` : runs[0] ?? '';
  return `${nums.length === 1 ? 'part' : 'parts'} ${said}`;
}

/** Why a chat model with parts missing was not moved, sent or copied (on `where`: "here", or a PC's name). */
export function incompleteWhy(name: string, missing: number[], done: 'moved' | 'sent' | 'copied', where = 'here'): string {
  return `${name} is missing ${partsWords(missing)} ${where}, so it was not ${done}: only a whole model can be moved or sent. Download it again, or find its other parts.`;
}

/**
 * Of the files named for one chat model to cross: a split model among them with parts not named (its name and the part
 * numbers), or null when each split model is named whole. A PC that sends part 1 alone (an older TOMLIN) is refused by it.
 */
export function splitGap(names: string[]): { name: string; missing: number[] } | null {
  for (const n of names) {
    const m = /^(.*)-\d{5}-of-(\d{5})\.gguf$/i.exec(n);
    if (!m) continue;
    const first = `${m[1]}-00001-of-${m[2]}.gguf`;
    const missing = missingParts(first, names);
    if (missing.length) return { name: m[1], missing };
  }
  return null;
}

/**
 * The files about to be deleted after a move that were not proved (copied and checked) by it, by name in any case;
 * [] when every one was. A move deletes only what it proved: when anything else would go, nothing is deleted.
 */
export function unproved(toDelete: string[], proved: string[]): string[] {
  const ok = new Set(proved.map(p => basename(p.replace(/\\/g, '/')).toLowerCase()));
  return toDelete.map(p => basename(p.replace(/\\/g, '/'))).filter(n => !ok.has(n.toLowerCase()));
}

/** Every part's path of a model split into parts, from its first part's path by its name alone (no look at the disk). */
export function partPaths(first: string): string[] {
  const m = /^(.*)-00001-of-(\d{5})(\.gguf)$/i.exec(first);
  if (!m) return [first];
  return Array.from({ length: Number(m[2]) }, (_, k) => `${m[1]}-${String(k + 1).padStart(5, '0')}-of-${m[2]}${m[3]}`);
}

/** What a model sent or copied between PCs is: a chat model (its files), a picture model or a video model (registry ids). */
export type CarryKind = 'chat' | 'image' | 'video';

/** The kind a request names; anything else is a chat model, as before video models could be sent. */
export const carryKind = (v: unknown): CarryKind => (v === 'image' || v === 'video' ? v : 'chat');

/** What a PC says in its hello once it takes a video model sent from another PC (an older TOMLIN would read one as a chat model). */
export const VIDEO_CARRY = 'video-carry';

/** The key two PCs' copies of one model share: a chat model by its file name, a picture or video model by its id. */
export const modelKey = (kind: CarryKind, id: string) => (kind === 'image' || kind === 'video' ? `${kind}:${id}` : `chat:${basename(id.replace(/\\/g, '/')).toLowerCase()}`);

// ---- What the node network has ----

/** A linked PC as its last hello said (or, when it is off, as kept). */
export interface NetPc {
  id: string;
  name: string;
  ok: boolean;
  away: string | null;
  can: string[];
  /** What it lets linked PCs do; null from a PC older than 2.0.32. */
  allow: Allow | null;
  models: SharedModel[];
  /** A Backups only PC lends no model, so `models` is empty; what it holds, as its hello said (null: not known now). Read for "where else is this model" only. */
  held?: SharedModel[] | null;
  /** Kept for backups only (set on this PC): no work is sent to it. */
  backupsOnly?: boolean;
  /** Its backup disk as its hello said it (null: an older TOMLIN, or off). */
  disk?: { total: number; free: number } | null;
  /** Its drives and the one its models folder is on, as its hello said them (none from an older TOMLIN): for modelRoom. */
  drives?: { drive: string; label: string; total: number; free: number }[];
  modelsDrive?: string;
  /** The room on the disk that holds its models folder, on any system (a Linux node has no drive letters). */
  modelsRoom?: { total: number; free: number } | null;
  /** The room in the memory folder it keeps streamed models in (src/memmodels.ts); null or absent: it has none. */
  memModels?: { total: number; free: number } | null;
  /** Its memory as its hello said it (RAM, graphics card), to tell PCs apart in a list. */
  memory?: unknown;
  /** Its NVIDIA card, driver and CUDA runner as its hello said them (null: an older TOMLIN, or off). */
  runner?: RunnerHello | null;
  /** Started from a Bootable USB stick, as its hello said: less is kept free there (spareOf). */
  usb?: boolean;
}

export interface NetPlace {
  pc: string;
  pcName: string;
  /** The model's id on that PC. */
  model: string;
  /** It can be copied from there now. */
  copy: boolean;
  /** Why not, in plain words ('' when it can). */
  why: string;
  /** Kept on a Backups only PC: copied to this PC first, never straight to another linked PC. */
  backup?: boolean;
  /** A split model with parts missing on that PC (as its hello said): never copied from there. */
  incomplete?: true;
}

export interface NetRow {
  key: string;
  name: string;
  kind: 'chat' | 'image';
  bytes: number;
  /** Already on this PC. */
  here: boolean;
  on: NetPlace[];
}

/** Why a PC cannot let this one copy its shared model `id` now ('' when it can). */
export function copyWhy(pc: NetPc, id: string): string {
  if (id.startsWith('ollama:')) return `it is an Ollama model on "${pc.name}": get it in Ollama here instead`;
  if (!pc.ok) return `"${pc.name}" is off or not answering now`;
  if (pc.away) return `"${pc.name}" is being used by its owner for now`;
  if (!pc.can.includes('carry') || !pc.allow) return `"${pc.name}" runs an older TOMLIN: update it there to copy its models`;
  if (!pc.allow.pull) return `"${pc.name}" lets other PCs use it, not copy it (its owner can tick "Sharing of models" there)`;
  return '';
}

/**
 * Every model on the linked PCs, once each, with the PCs that have it and whether it can be copied from each; chat
 * models first, then pictures, by name.
 */
export function networkList(pcs: NetPc[], here: { chatFiles: string[]; pictures: string[] }): NetRow[] {
  const rows = new Map<string, NetRow>();
  const chatHere = new Set(here.chatFiles.map(f => basename(f.replace(/\\/g, '/')).toLowerCase()));
  for (const pc of pcs) {
    // A Backups only PC runs no work, but the models it keeps can be copied from it (its owner's "Sharing of models" tick).
    const kept = pc.backupsOnly ? (pc.held ?? []).filter(h => !pc.models.some(m => m.id === h.id)) : [];
    for (const m of [...pc.models, ...kept]) {
      const key = modelKey(m.kind, m.id);
      const row = rows.get(key) ?? { key, name: m.name, kind: m.kind, bytes: m.bytes, here: m.kind === 'image' ? here.pictures.includes(m.id) : chatHere.has(key.slice(5)), on: [] };
      // A split model with parts missing there (a copy cut short left part 1 alone: the 0.0 GB GLM with Install, K7):
      // never offered to copy, and the row takes its size from a whole copy on another PC when there is one.
      const why = copyWhy(pc, m.id) || (m.incomplete ? `${m.name} is missing parts on "${pc.name}", so it cannot be copied from there: only a whole model can be copied` : '');
      if (!m.incomplete && row.on.length && row.on.every(o => o.incomplete)) row.bytes = m.bytes;
      row.on.push({ pc: pc.id, pcName: pc.name, model: m.id, copy: !why, why, ...(kept.includes(m) ? { backup: true } : {}), ...(m.incomplete ? { incomplete: true as const } : {}) });
      rows.set(key, row);
    }
  }
  // A PC it can be copied from first.
  for (const r of rows.values()) r.on.sort((a, b) => Number(b.copy) - Number(a.copy));
  return [...rows.values()].sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'chat' ? -1 : 1));
}

/** Why a linked PC cannot take a model at all now: off, busy with its owner, or too old ('' when it can). */
function takeWhy(pc: NetPc): string {
  if (!pc.ok) return `"${pc.name}" is off or not answering now`;
  if (pc.away) return `"${pc.name}" is being used by its owner for now`;
  if (!pc.can.includes('carry') || !pc.allow) return `"${pc.name}" runs an older TOMLIN: update it there first`;
  return '';
}

/** Why one of this PC's models cannot be sent to a linked PC now ('' when it can). */
export function sendWhy(pc: NetPc): string {
  const why = takeWhy(pc);
  if (why) return why;
  // A node from before the tick (it does not say 'receive') takes models as it always did.
  if (pc.can.includes('receive') && !pc.allow?.receive) return receiveRefused(pc.name);
  return '';
}

/** Why a video model cannot be sent to a linked PC now ('' when it can): as any send, and its TOMLIN must take video models. */
export function sendVideoWhy(pc: NetPc): string {
  const why = sendWhy(pc);
  if (why) return why;
  if (!pc.can.includes(VIDEO_CARRY)) return `"${pc.name}" runs an older TOMLIN that cannot take a video model: update it first (Network, Update)`;
  return '';
}

/** Every <name>.failed file in `dir` (a folder in memory a model is streamed to) is removed. */
async function dropFailed(dir: string): Promise<void> {
  for (const n of await readdir(dir).catch(() => [] as string[])) if (n.endsWith('.failed')) await rm(join(dir, n), { force: true }).catch(() => undefined);
}

/** A video is written to the drive of the PC that makes it, so a video model is never streamed into memory. */
export const VIDEO_NO_STREAM = "Video can't be streamed to a USB node: making a video needs room on its drive to write the file. Copy the model to its drive if there is room, or pick another PC.";
/** Kept free on a PC's drive while it writes a video, besides the model (src/videotypes.ts LOW_DISK_BYTES). */
export const VIDEO_ROOM = 2 * 2 ** 30;

/**
 * Why a video model of `bytes` cannot be put on that PC for a Videographer ('' when it can): on a USB node the drive must
 * hold the model and the room a clip is written in (nothing is streamed), and the words say so with the numbers.
 */
export function videoRoomWhy(pc: { name: string; usb?: boolean; disk?: { total: number; free: number } | null; drives?: { drive: string; label: string; total: number; free: number }[]; modelsDrive?: string; modelsRoom?: { total: number; free: number } | null }, bytes: number): string {
  if (!pc.usb) return '';
  const free = modelRoom(pc)?.free;
  if (free == null) return `${VIDEO_NO_STREAM} "${pc.name}" did not say how much room its drive has.`;
  if (bytes + VIDEO_ROOM > free) return `${VIDEO_NO_STREAM} "${pc.name}" has no room on its drive to write the video: ${GB(free)} is free, and the model is ${GB(bytes)} with about ${GB(VIDEO_ROOM)} needed for the clip besides.`;
  return '';
}

/**
 * Why one of this PC's models cannot be moved to a linked PC now ('' when it can): it must take a send, and be able to check
 * the copy (a TOMLIN from before the check cannot, and a move without a check is not offered).
 */
export function moveWhy(pc: NetPc): string {
  const why = sendWhy(pc);
  if (why) return why;
  if (!pc.can.includes('carry-sum')) return `"${pc.name}" runs a TOMLIN that cannot check a copy yet: update it there first (Send a copy still works, then Delete here)`;
  return '';
}

/**
 * Why a model cannot be deleted from a linked PC now ('' when it can). The same owner's tick as sending models to it: a PC
 * that lets this one put models on it lets it take them off again, so a PC nobody sits at can be kept tidy.
 */
export function removeWhy(pc: NetPc): string {
  if (!pc.ok) return `"${pc.name}" is off or not answering now`;
  if (pc.away) return `"${pc.name}" is being used by its owner for now`;
  if (!pc.can.includes('model-remove')) return `"${pc.name}" runs a TOMLIN that cannot delete a model for another PC: update it there first`;
  if (!pc.allow?.receive) return receiveRefused(pc.name);
  return '';
}

/** Why a host cannot turn a node off from here: the node's answer in its own words, or '' when it can. */
export function powerOffWhy(pc: NetPc): string {
  if (!pc.ok) return `"${pc.name}" is off or not answering now`;
  if (pc.away) return `"${pc.name}" is being used by its owner for now`;
  if (!pc.can.includes('power-off')) return `"${pc.name}" runs a TOMLIN that cannot be turned off from another PC: update it there first`;
  if (pc.allow?.off !== true) return `"${pc.name}" does not allow a host to turn it off now (its owner ticks "Allow host to turn this PC off" on This PC)`;
  return '';
}

/** Why a node takes no model sent to it: the tick, named as its owner sees it. */
export const receiveRefused = (name: string) => `"${name}" does not take models from other PCs now (its owner ticks "Accept models from linked PCs" on This PC)`;

/** Why a linked PC cannot download a model itself now (Download, To that PC, on the Models page): '' when it can. */
export function fetchWhy(pc: NetPc): string {
  // Downloaded by that PC itself from where TOMLIN gets models (no file from this one): no "Accept models" tick.
  const why = takeWhy(pc);
  if (why) return why;
  if (pc.backupsOnly) return `"${pc.name}" is set to Backups only: no model is downloaded to it (untick Backups only on its card to use it for models)`;
  if (!pc.can.includes('fetch')) return `"${pc.name}" runs an older TOMLIN that cannot download a model by itself: update it there first`;
  return '';
}
/** fetchWhy as one short word for the To list: off (or busy with its owner), backups, old; '' when it can. */
export function fetchCode(pc: NetPc): '' | 'off' | 'backups' | 'old' {
  if (!pc.ok || pc.away) return 'off';
  if (!pc.can.includes('carry') || !pc.allow) return 'old';
  if (pc.backupsOnly) return 'backups';
  return pc.can.includes('fetch') ? '' : 'old';
}

/** Why this PC's projects cannot be backed up to a linked PC now ('' when they can). */
export function projectsWhy(pc: NetPc): string {
  if (!pc.ok) return `"${pc.name}" is off or not answering now`;
  if (pc.usb) return `"${pc.name}" runs from a USB stick, and a stick never keeps backups`;
  if (pc.away) return `"${pc.name}" is being used by its owner for now`;
  if (!pc.can.includes('git') || !pc.allow) return `"${pc.name}" runs an older TOMLIN: update it there to back up projects to it`;
  if (!pc.allow.backup) return `"${pc.name}" does not keep backups for other PCs (its owner can tick "Enable backups" there)`;
  return '';
}

/**
 * Why a timed projects backup waits this round ('' when it may go): a PC that runs an app's CPU or GPU job or loads a
 * model, as its status says (a linked PC's hello, or this PC's own), would be slowed by it. A press of Back up now
 * does not wait.
 */
export function backupBusyWhy(s: { computing?: unknown; gpuComputing?: unknown; loading?: unknown } | null | undefined, name: string): string {
  if (!s) return '';
  if (s.computing) return `${name} is running an app's compute job`;
  if (s.gpuComputing) return `${name} is running an app's GPU job`;
  if (s.loading) return `${name} is loading a model`;
  return '';
}

/** Why a restore point cannot be kept on a linked PC now ('' when it can). */
export function backupWhy(pc: NetPc): string {
  if (!pc.ok) return `"${pc.name}" is off or not answering now`;
  if (pc.usb) return `"${pc.name}" runs from a USB stick, and a stick never keeps restore points`;
  if (pc.away) return `"${pc.name}" is being used by its owner for now`;
  if (!pc.can.includes('carry') || !pc.allow) return `"${pc.name}" runs an older TOMLIN: update it there first`;
  if (!pc.allow.backup) return `"${pc.name}" does not keep restore points for other PCs (its owner can tick "Enable backups" there)`;
  return '';
}

// ---- Room on a disk ----

/** Bytes free on the disk that holds `dir` (its nearest folder that exists); Infinity when it cannot be read. */
export async function freeBytes(dir: string): Promise<number> {
  for (let d = dir, k = 0; k < 30; d = dirname(d), k++) {
    try {
      const s = await statfs(d);
      return s.bavail * s.bsize;
    } catch {
      if (dirname(d) === d) break;
    }
  }
  return Infinity;
}

/** Size and free bytes of the disk that holds `dir` (its nearest folder that exists); null when it cannot be read. */
export async function diskOf(dir: string): Promise<{ total: number; free: number } | null> {
  for (let d = dir, k = 0; k < 30; d = dirname(d), k++) {
    try {
      const s = await statfs(d);
      return { total: s.blocks * s.bsize, free: s.bavail * s.bsize };
    } catch {
      if (dirname(d) === d) break;
    }
  }
  return null;
}

/** A disk as a hello says it: both numbers whole and sensible, else null. */
export function cleanDisk(v: unknown): { total: number; free: number } | null {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const total = Number(o.total), free = Number(o.free);
  return Number.isFinite(total) && Number.isFinite(free) && total > 0 && free >= 0 && free <= total ? { total: Math.round(total), free: Math.round(free) } : null;
}

/** The drives as a hello says them: a letter ("D:"), a name, and whole sensible numbers; anything else is left out (at most 8). */
/** A drive letter as a hello says it ("D:"), or ''. */
export const cleanDriveLetter = (v: unknown): string => (typeof v === 'string' && /^[A-Z]:$/i.test(v) ? v.toUpperCase() : '');

/**
 * The free space a model sent to that PC needs: the drive its models folder is on, from its drives (2.0.89 on). An
 * older PC says only its backup disk (`disk`): that, as before. Null when neither is known.
 */
export function modelRoom(pc: { disk?: { total: number; free: number } | null; drives?: { drive: string; label: string; total: number; free: number }[]; modelsDrive?: string; modelsRoom?: { total: number; free: number } | null }): { drive: string; label: string; total: number; free: number } | null {
  const on = pc.modelsDrive ? pc.drives?.find(d => d.drive === pc.modelsDrive) : undefined;
  if (on) return { ...on };
  // Its models folder's own disk, when it said (a node with no drive letters): not its backup disk, which may be another.
  if (pc.modelsRoom) return { drive: '', label: '', total: pc.modelsRoom.total, free: pc.modelsRoom.free };
  return pc.disk ? { drive: '', label: '', total: pc.disk.total, free: pc.disk.free } : null;
}

export function cleanDrives(v: unknown): { drive: string; label: string; total: number; free: number; jobs: Job[]; kind?: 'nvme' | 'ssd' | 'hdd'; read?: number }[] {
  if (!Array.isArray(v)) return [];
  const out: { drive: string; label: string; total: number; free: number; jobs: Job[]; kind?: 'nvme' | 'ssd' | 'hdd'; read?: number }[] = [];
  for (const x of v) {
    const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const drive = String(o.drive ?? '').toUpperCase();
    const total = Number(o.total), free = Number(o.free);
    if (!/^[A-Z]:$/.test(drive) || !Number.isFinite(total) || !Number.isFinite(free) || total <= 0 || free < 0 || free > total) continue;
    // 2.3.2 on: the drive's kind and its measured load speed (bytes a second), each only when it makes sense.
    const read = Number(o.read);
    const kind: 'nvme' | 'ssd' | 'hdd' | null = o.kind === 'nvme' || o.kind === 'ssd' || o.kind === 'hdd' ? o.kind : null;
    const extra = { ...(kind ? { kind } : {}), ...(Number.isFinite(read) && read >= 1e6 && read <= 2e10 ? { read: Math.round(read) } : {}) };
    out.push({ drive, label: String(o.label ?? '').replace(/[\u0000-\u001f]/g, '').slice(0, 32), total: Math.round(total), free: Math.round(free), jobs: cleanJobList(o.jobs), ...extra });
    if (out.length === 8) break;
  }
  return out;
}

/**
 * The order PCs are offered and backed up to: "Backups only" PCs first (they are there for it), then the rest, each
 * group by name and then address so two PCs with one name keep their places.
 */
export function backupOrder<T extends { name: string; where?: string; backupsOnly?: boolean }>(pcs: T[]): T[] {
  return [...pcs].sort((a, b) => Number(!!b.backupsOnly) - Number(!!a.backupsOnly) || a.name.localeCompare(b.name) || String(a.where ?? '').localeCompare(String(b.where ?? ''), undefined, { numeric: true }));
}

/** Null when `need` more bytes fit on that disk with SPARE left over; else why not, in plain words. */
export function roomWhy(need: number, free: number, where: string, spare = SPARE): string | null {
  if (need + spare <= free) return null;
  return `there is not enough room on ${where}: it needs ${GB(need)} with ${GB(spare)} kept free besides (${GB(need + spare)} in all), and ${GB(free)} is free.`;
}

// ---- Pieces of a file ----

/** The file being received beside where it goes, until it is whole. */
export const partOf = (dest: string) => `${dest}.part`;

/** Bytes of a file (0 when it is not there). */
export async function sizeOf(file: string): Promise<number> {
  try {
    return (await stat(file)).size;
  } catch {
    return 0;
  }
}

/**
 * A chat model already whole at one of these paths, of another size: another model under the same file name (another
 * quantisation saved as model.gguf, say). A copy never writes over it: the person renames or deletes it first. (A copy
 * part way is in the .part beside it, never at the path itself.)
 */
export async function otherModelAt(files: { path: string; bytes: number }[]): Promise<{ path: string; bytes: number } | null> {
  for (const f of files) {
    const n = await sizeOf(f.path);
    if (n > 0 && n !== f.bytes) return { path: f.path, bytes: n };
  }
  return null;
}
export const otherModelWords = (o: { path: string; bytes: number }, where: string) =>
  `${where} already has another model saved as ${basename(o.path)} (${(o.bytes / 1024 ** 3).toFixed(1)} GB, another size). Nothing was copied, so that one is kept: rename or delete it there first.`;

/** One piece of `file` from byte `from` (shorter at the end). */
export async function readPiece(file: string, from: number, size = PIECE): Promise<Buffer> {
  const h = await open(file, 'r');
  try {
    const buf = Buffer.alloc(size);
    const { bytesRead } = await h.read(buf, 0, size, from);
    return buf.subarray(0, bytesRead);
  } finally {
    await h.close();
  }
}

/**
 * On Linux, a file coming in is written out to the drive each time this much more of it has come (fdatasync). Found
 * 1 Dec 2026: a 1.7 GB model copied to a USB stick node (its files in a persistence file on a slow USB 2 stick) sat in
 * memory as unwritten pages, and when the kernel wrote them all out at the end the node answered nothing for 1 to 2
 * minutes. Written out in pieces, never more than this much waits, and each wait is a few seconds on that piece's answer.
 * Windows writes its cache out steadily by itself, so nothing changes there.
 */
export const SYNC_EVERY = 64 * 2 ** 20;

/** Whether a piece written from `at` to `at + len` crosses a SYNC_EVERY mark, so the file is written out after it (Linux only). */
export const syncDue = (at: number, len: number, platform: NodeJS.Platform = process.platform, every = SYNC_EVERY): boolean =>
  platform === 'linux' && len > 0 && Math.floor((at + len) / every) > Math.floor(at / every);

/**
 * Adds a piece to the file being received, only when it starts where that file ends now (a piece sent again, or one
 * missed, is refused with where the file is, so the sender carries on from there). Gives the new size.
 */
export async function addPiece(part: string, from: number, piece: Buffer): Promise<{ at: number } | { error: string; at: number }> {
  const at = await sizeOf(part);
  if (from !== at) return { error: 'a piece came out of place', at };
  await mkdir(dirname(part), { recursive: true });
  const h = await open(part, at ? 'r+' : 'w');
  try {
    await h.write(piece, 0, piece.length, at);
    // Off the event loop (a worker thread waits for the drive), so the node keeps answering while it is written out.
    if (syncDue(at, piece.length)) await h.datasync().catch(() => undefined);
  } finally {
    await h.close();
  }
  return { at: at + piece.length };
}

/**
 * Where a copy coming in carries on: the end of its part, or the start when the part is longer than the file (left from
 * something else). The part is taken on its size alone: every Send, Copy and Move then hashes the whole file on both PCs
 * (verifySent, verifyPulled), so a part that held other bytes is caught there.
 */
async function startAt(part: string, bytes: number): Promise<number> {
  const at = await sizeOf(part);
  if (at <= bytes) return at;
  await rm(part, { force: true });
  return 0;
}

/** A file's SHA-256, read as a stream (a picture model's file can be several GB). */
async function sha256File(file: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}

/** The range a copy is checked in: both PCs hash the same 256 MB at a time, so a check shows progress and a drop costs one range. */
export const SUM_RANGE = 256 * 2 ** 20;

/**
 * The SHA-256 of `len` bytes of a file from `from` (a stream, so a 35 GB model never sits in memory). `whole`, when given,
 * is fed the same bytes: ranges read in order give the whole file's SHA-256 with no second read.
 */
export async function sumRange(file: string, from: number, len: number, whole?: Hash): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(file, { start: from, end: from + len - 1 })) {
    h.update(chunk);
    whole?.update(chunk);
  }
  return h.digest('hex');
}

/**
 * A range that still differs after its second read is cut into pieces of this size to find where (narrowDiff): the
 * other PC lists a short fingerprint of each (a whole SUM_RANGE is 4096 pieces, about 80 KB of words).
 */
export const DIFF_PIECE = 64 * 2 ** 10;
/** The most pieces one fingerprint answer lists, and the smallest piece asked. */
export const DIFF_MAX_PIECES = 4096;
export const DIFF_MIN_PIECE = 4096;
/** The most bytes of differing pieces fetched from the other PC to compare bit by bit, and the most one answer carries. */
export const DIFF_FETCH = 2 ** 20;
export const DIFF_RAW_MAX = DIFF_PIECE;

/** Short fingerprints (the first 16 hex of each SHA-256) of each `piece` bytes of a file from `from` to `from + len`. */
export async function pieceSums(file: string, from: number, len: number, piece: number): Promise<string[]> {
  const out: string[] = [];
  let h = createHash('sha256');
  let n = 0;
  for await (const chunk of createReadStream(file, { start: from, end: from + len - 1 })) {
    let c = chunk as Buffer;
    while (c.length) {
      const take = Math.min(piece - n, c.length);
      h.update(c.subarray(0, take));
      n += take;
      c = c.subarray(take);
      if (n === piece) {
        out.push(h.digest('hex').slice(0, 16));
        h = createHash('sha256');
        n = 0;
      }
    }
  }
  if (n) out.push(h.digest('hex').slice(0, 16));
  return out;
}

/**
 * What the carry-sum doors answer besides a range's SHA-256, for a range that failed its check (narrowDiff): `pieces`
 * (a piece size) lists each piece's fingerprint, `raw` gives the bytes of a small range. Null for a plain range sum;
 * words when the ask is refused. An older TOMLIN knows neither and answers the range's SHA-256 alone.
 */
export async function sumDoorExtra(file: string, b: Record<string, unknown>, from: number, len: number): Promise<Record<string, unknown> | string | null> {
  if (b.raw === true) {
    if (len > DIFF_RAW_MAX) return 'that piece is too large.';
    return { raw: (await readPiece(file, from, len)).toString('base64') };
  }
  if (b.pieces === undefined) return null;
  const piece = Number.isSafeInteger(b.pieces) ? (b.pieces as number) : -1;
  if (piece < DIFF_MIN_PIECE || piece > PIECE || Math.ceil(len / piece) > DIFF_MAX_PIECES) return 'those pieces are too small or too many.';
  return { pieces: await pieceSums(file, from, len, piece) };
}

/** A received file that failed its check: cut back to `at` (the start of the first range that differs) and kept as a part. */
export async function setAside(dest: string, at: number): Promise<void> {
  const part = partOf(dest);
  await rm(part, { force: true });
  await rename(dest, part);
  await truncate(part, at);
}

/**
 * Writes out to the drive what is still waiting in memory of a file (fsync; FlushFileBuffers on Windows), so a copy is on
 * the drive before it takes its place and before the file it came from can be removed: a power cut or a crash after a
 * move must never leave neither copy.
 */
export async function flushToDisk(file: string): Promise<void> {
  const h = await open(file, 'r+');
  try {
    await h.sync();
  } finally {
    await h.close();
  }
}

/** A received file that reached its size is written out to the drive, then takes its place. False when it is not whole (it stays as a part). */
export async function finish(part: string, dest: string, bytes: number, keepOther = false): Promise<boolean> {
  if ((await sizeOf(part)) !== bytes) return false;
  await flushToDisk(part);
  // A file there whole at its size already (another finish of it got there first) is never removed to make way.
  const there = await sizeOf(dest);
  if (there === bytes) return false;
  // `keepOther` (a model's file): another model's file of another size there is never removed either (otherModelAt).
  if (keepOther && there > 0) return false;
  await rm(dest, { force: true });
  await renameHeld(part, dest);
  return true;
}

/** The renames this file makes, swapped by tests to play a held file or a failed rename. */
export const fsHooks = { rename: (from: string, to: string): Promise<void> => rename(from, to) };

/**
 * A rename tried again while a virus scanner or the indexer holds the file (about 2 s in all), as writeAtomic's swap is.
 * Only Windows says a held file as EPERM or EACCES; elsewhere those mean the rename is not allowed, so only EBUSY is tried again.
 */
export async function renameHeld(from: string, to: string, tries = 12, platform: NodeJS.Platform = process.platform): Promise<void> {
  const held = platform === 'win32' ? ['EPERM', 'EBUSY', 'EACCES'] : ['EBUSY'];
  for (let i = 1; ; i++) {
    try {
      return await fsHooks.rename(from, to);
    } catch (e) {
      if (i >= tries || !held.includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
      await new Promise(r => setTimeout(r, 30 * i));
    }
  }
}

/**
 * One finishing of a model's files at a time, keyed by its first file: two at once (two offers, or an offer and the last
 * piece) both saw the parts full, and the second removed the file the first had just put in place (jobs round 3).
 */
export const finishTurn = <T>(firstFile: string, job: () => Promise<T>): Promise<T> => inFileTurn(`carry:${resolve(firstFile).toLowerCase()}`, job);

// ---- Restore points kept here for linked PCs ----

/** The folder for one linked PC's restore points: named by its id (or its link, from a PC that sends none). */
export const keptFolder = (root: string, pc: string) => join(root, pc.replace(/[^\w-]/g, '').slice(0, 40) || 'unknown');

export interface Kept {
  name: string;
  bytes: number;
  at: number;
}

/** A linked PC's restore points kept here, newest first (parts still coming in left out). */
export async function listKept(dir: string): Promise<Kept[]> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const out: Kept[] = [];
  for (const name of names.filter(n => safeBackupName(n))) {
    try {
      const s = await stat(join(dir, name));
      out.push({ name, bytes: s.size, at: s.mtimeMs });
    } catch {
      // gone
    }
  }
  return out.sort((a, b) => b.name.localeCompare(a.name));
}

/** Keeps the newest KEEP_FOR_PC restore points in `dir`. */
export async function trimKept(dir: string): Promise<void> {
  for (const old of (await listKept(dir)).slice(KEEP_FOR_PC)) await rm(join(dir, old.name), { force: true });
}

// ---- The node's side ----

/** A file this PC can send: what it is called on the link, where it is, how big. */
export interface FileRef {
  name: string;
  path: string;
  bytes: number;
}

export interface NodeDeps {
  allow: () => Allow;
  /** The model ids linked PCs may use: every model on this PC. */
  shared: () => string[];
  pcName: () => string;
  /** A chat model's files (all parts) by its id; null when it is not here, cannot be sent (Ollama) or has a part missing. */
  chatFiles: (id: string) => FileRef[] | null;
  /** A split chat model of this PC with parts missing: its name and those part numbers; null when it is whole (or not here). */
  chatMissing?: (id: string) => { name: string; missing: number[] } | null;
  /** An installed picture model's files by its id; null when it is not installed. */
  pictureFiles: (id: string) => FileRef[] | null;
  /** Where a chat model sent here goes (this PC's own chat models folder). */
  chatDir: string;
  /** The folder in RAM a chat model streamed here goes to (src/memmodels.ts); null or unset: this PC has none. */
  memDir?: () => string | null;
  /** A chat model file of this name is here already (in any of its folders). */
  chatHas: (name: string) => boolean;
  /** Where each file of picture model `id` goes here, and whether it is here whole; null when this PC does not know it. */
  pictureDest: (id: string) => { name: string; path: string; bytes: number; have: boolean; sha256?: string }[] | null;
  /** As pictureDest, for a picture model streamed into memory: a file whole on a drive stays there (the drive's copy wins), the rest go to the memory folder. */
  pictureMemDest?: (id: string) => { name: string; path: string; bytes: number; have: boolean; sha256?: string }[] | null;
  /** A picture model streamed here has all its files in memory (these names): the registry reads them there (src/picmemory.ts). */
  onPictureHeld?: (id: string, names: string[]) => void;
  /** A picture model was copied to this PC's drive whole: what was held in memory for it is let go. */
  onPictureDrive?: (id: string) => void;
  /** Memory is needed for a stream: the held picture models not loaded are let go. True when any was. */
  freeMemory?: () => boolean;
  /** Where each file of video model `id` goes here (models/video in its models folder), as pictureDest; unset: none taken. */
  videoDest?: (id: string) => { name: string; path: string; bytes: number; have: boolean; sha256?: string }[] | null;
  /** The folder of restore points kept for linked PCs. */
  keptRoot: string;
  /** Kept free after a copy here (SPARE when unset; STICK_SPARE on a stick). */
  spare?: number;
  freeBytes?: (dir: string) => Promise<number>;
  /** Told when a linked PC's projects were backed up here (the page's list is read again). */
  onProjects?: () => void;
  /** Told when a model was installed here from a linked PC (lists are read again; it is shared from then on). */
  onInstalled?: (name: string, model: { kind: CarryKind; id: string }) => void;
  /** Told when a file sent here failed the sender's check and was set aside as `aside` (lists are read again). */
  onSetAside?: (name: string, aside: string) => void;
  /**
   * What this PC wrote down of a shared model when it was downloaded: Hugging Face's SHA-256 of each file, by file name in
   * lower case ({} when nothing). Said at carry-files when asked (`sums`), so a PC that pulls it for a move can hold its
   * copy against it before the file here is deleted (src/jobrun/peercopy.ts).
   */
  recordedSums?: (kind: 'chat' | 'image', id: string) => Promise<Record<string, string>>;
}

/** What a door answers: JSON with a status, or a piece of a file. */
export type NodeAnswer = { status: number; json: Record<string, unknown> } | { status: 200; piece: Buffer };

const no = (status: number, error: string): NodeAnswer => ({ status, json: { error } });
const int = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : -1);

/** The doors of a node for copies: /worker/carry-* and /worker/backup-*. `who` is the linked PC asking (its folder key and name). */
export function nodeSide(d: NodeDeps) {
  const room = d.freeBytes ?? freeBytes;
  /** Files being written now, by whom, so two PCs never write one file together. */
  const writing = new Map<string, { pc: string; at: number }>();
  /** Files a linked PC sent here whole (since TOMLIN started), by whom: only those may be set aside after a failed check. */
  const sentWhole = new Map<string, string>();
  /**
   * A sender's second read of a file after its check failed twice (verifySent's tie-break): the whole file's SHA-256,
   * fed range by range in order, by PC and file. Read only; a range out of order ends it (no whole is said).
   */
  const wholeRuns = new Map<string, { hash: Hash; next: number; tail: Promise<void>; broken: boolean }>();
  const claim = (file: string, pc: string): boolean => {
    const w = writing.get(file);
    if (w && w.pc !== pc && Date.now() - w.at < 120_000) return false;
    writing.set(file, { pc, at: Date.now() });
    return true;
  };

  /** Why a model cannot be received now: one of its files is being downloaded here (or null). */
  const downloadingOf = (files: { path: string }[]): string | null => {
    const f = files.find(x => writerOf(x.path) === 'download');
    return f ? `"${d.pcName()}" is downloading ${basename(f.path)} now (another model there uses the same file). Send it again when that download has finished.` : null;
  };

  /** A shared model's files, when linked PCs may copy it. */
  function shared(b: Record<string, unknown>): FileRef[] | string {
    if (!d.allow().pull) return `"${d.pcName()}" does not let other PCs copy its models now (its owner ticks "Sharing of models" on This PC).`;
    const id = typeof b.model === 'string' ? b.model : '';
    if (!d.shared().includes(id)) return `that model is not on "${d.pcName()}" any more.`;
    // A split model with a part missing is never handed out as part 1 alone (an older PC asking would move it and delete the rest here).
    const gap = b.kind === 'image' ? null : d.chatMissing?.(id) ?? null;
    if (gap) return incompleteWhy(gap.name, gap.missing, 'copied', `on "${d.pcName()}"`);
    const files = b.kind === 'image' ? d.pictureFiles(id) : d.chatFiles(id);
    return files?.length ? files : `that model is not on "${d.pcName()}" any more, or it cannot be copied (an Ollama model).`;
  }

  /** Where each file of a model sent here goes; or why it cannot come. */
  // Every file of a model whole on this PC (a split model cut off after its first part is not there yet).
  // The files of a streamed model that lie in the memory folder (a file whole on a drive stays there).
  const inMemoryFolder = <T extends { path: string }>(files: T[]) => { const m = d.memDir?.(); return m ? files.filter(f => resolve(f.path).startsWith(resolve(m) + sep)) : []; };
  const allWhole = async (files: { path: string; bytes: number }[]) => (await Promise.all(files.map(f => sizeOf(f.path)))).every((n, k) => n === files[k].bytes);
  /**
   * A split chat model sent here: each part that came in whole stays a full .part, never listed, until every part of it
   * is whole or full. Then they all take their places together, waiting for the sender's check. A send that failed part
   * way (not only one that was stopped) left its finished parts listed as a model of its own (L4: the 397B fragment).
   * True when every part is whole now. A part that cannot take its place (a scanner holding it past the tries) puts the
   * ones already swapped back as full .parts, so the model is never half listed. Each part put on the drive gives back
   * its copy held in memory ("Stream on demand"), as a single file does.
   */
  function splitWhole(files: { name: string; path: string; bytes: number }[], who: string, memory: boolean): Promise<boolean> {
    // In the model's finishing turn, its sizes read inside it.
    return finishTurn(files[0].path, async () => {
      const sizes = await Promise.all(files.map(async f => ({ f, whole: (await sizeOf(f.path)) === f.bytes, full: (await sizeOf(partOf(f.path))) === f.bytes })));
      if (!sizes.every(x => x.whole || x.full)) return false;
      const swapped: string[] = [];
      for (const { f, whole } of sizes) {
        if (whole) continue;
        awaitCheck(f.path);
        if (!(await finish(partOf(f.path), f.path, f.bytes, true).catch(() => false))) {
          if ((await sizeOf(f.path)) !== f.bytes) endCheck(f.path);
          for (const p of swapped) {
            // Put back to wait; one that cannot be stays whole, waiting for its check, so the next offer finishes it.
            if (await renameHeld(p, partOf(p)).then(() => true, () => false)) {
              endCheck(p);
              sentWhole.delete(p);
            }
          }
          return false;
        }
        swapped.push(f.path);
        writing.delete(f.path);
        sentWhole.set(f.path, who);
        copyDone(f.path);
      }
      const mem = memory ? null : d.memDir?.() ?? null;
      if (mem) for (const f of files) await rm(join(mem, f.name), { force: true }).catch(() => undefined);
      return true;
    });
  }
  /**
   * The parts of a split model waiting full for the others are marked as used now, at each offer and each piece of that
   * model: the 7-day sweep of unfinished files (src/oldfiles.ts, by last change) then takes them only when nobody has
   * tried to send that model for 7 days, never while a send of it is carried on now and then.
   */
  async function touchHeld(files: { path: string; bytes: number }[]): Promise<void> {
    const now = new Date();
    for (const f of files) if ((await sizeOf(partOf(f.path))) === f.bytes) await utimes(partOf(f.path), now, now).catch(() => undefined);
  }
  /** A split chat model (more than one file): its parts wait for each other (splitWhole). */
  const splitChat = (b: Record<string, unknown>, files: unknown[]) => b.kind !== 'image' && b.kind !== 'video' && files.length > 1;
  // `asked`: false for a stopped send's tidy-up, which goes on even once the tick is off.
  // `memory`: a chat model asked for with where: 'memory' ("Stream on demand") goes to the folder in RAM, not the drive.
  async function incoming(b: Record<string, unknown>, asked = true): Promise<{ files: { name: string; path: string; bytes: number; sha256?: string }[]; have: boolean; memory?: boolean } | string> {
    if (asked && !d.allow().receive) return `${receiveRefused(d.pcName())}.`;
    const memory = b.where === 'memory';
    const memDir = memory ? d.memDir?.() ?? null : null;
    if (memory && (b.kind === 'video' || (b.kind === 'image' && !d.pictureMemDest))) return `only a chat or picture model can be held in the memory of "${d.pcName()}": a video needs room on its drive to be written.`;
    if (memory && !memDir) return `"${d.pcName()}" has no memory folder to hold a model in, so nothing was sent. Use Copy file.`;
    const raw = Array.isArray(b.files) ? b.files.slice(0, 64) : [];
    if (b.kind === 'image' || b.kind === 'video') {
      // A picture or video model's files are named and placed by this PC's own registry (models/image or models/video), never by the sender.
      const what = b.kind === 'video' ? 'video' : 'picture';
      const dest = typeof b.model === 'string' ? (b.kind === 'video' ? d.videoDest?.(b.model) ?? null : memory ? d.pictureMemDest?.(b.model) ?? null : d.pictureDest(b.model)) : null;
      if (!dest) return `"${d.pcName()}" runs a TOMLIN that does not know that ${what} model: update it there first.`;
      const sent = raw.map(f => int((f as Record<string, unknown>)?.bytes));
      if (sent.length !== dest.length || dest.some((f, k) => f.bytes !== sent[k])) return `"${d.pcName()}" knows another version of that ${what} model: update TOMLIN on both PCs.`;
      return { files: dest.map(({ name, path, bytes, sha256 }) => ({ name, path, bytes, sha256 })), have: dest.every(f => f.have), memory: !!memDir };
    }
    const files: { name: string; path: string; bytes: number }[] = [];
    for (const f of raw) {
      const x = (f && typeof f === 'object' ? f : {}) as Record<string, unknown>;
      const name = safeModelFile(x.name);
      const bytes = int(x.bytes);
      if (!name || bytes <= 0 || bytes > MAX_FILE) return 'a file of that model was not named as a model file, so it was refused.';
      files.push({ name, path: join(memDir ?? d.chatDir, name), bytes });
    }
    if (!files.length) return 'no files were named.';
    // A split model named without all its parts (an older PC sends part 1 alone of a model cut short there): refused, so a
    // move from there never proves part 1 and deletes the rest. A stopped send's tidy-up (`asked` false) still goes on.
    const gap = asked ? splitGap(files.map(f => f.name)) : null;
    if (gap) return `${gap.name} came without its ${partsWords(gap.missing)}, so nothing was taken: only a whole model can be moved or sent. Find its other parts on the PC it comes from, or download it again there.`;
    // Asked for in memory and whole on its drive already: there, nothing is sent (the drive's copy is the one used).
    const onDrive = memDir ? await allWhole(files.map(f => ({ path: join(d.chatDir, f.name), bytes: f.bytes }))) : false;
    return { files, have: onDrive || (await allWhole(files)), memory: !!memDir };
  }

  const door = async (p: string, b: Record<string, unknown>, who: { key: string; name: string }, piece?: Buffer): Promise<NodeAnswer> => {
    switch (p) {
      case '/worker/carry-files': {
        const files = shared(b);
        if (typeof files === 'string') return no(403, files);
        // `sums`: this PC's download record of it too, read only (an older TOMLIN does not say it: none comes back).
        const kind = b.kind === 'image' ? 'image' : 'chat';
        const sums = b.sums === true && d.recordedSums ? await Promise.race([d.recordedSums(kind, String(b.model)).catch(() => ({})), new Promise<Record<string, string>>(r => setTimeout(() => r({}), 15_000).unref())]) : null;
        return { status: 200, json: { files: files.map(f => ({ name: f.name, bytes: f.bytes })), ...(sums ? { sums } : {}) } };
      }
      case '/worker/carry-get': {
        const files = shared(b);
        if (typeof files === 'string') return no(403, files);
        const f = files[int(b.file)];
        const from = int(b.from);
        if (!f || from < 0 || from >= f.bytes) return no(400, 'that piece is not part of the model.');
        return { status: 200, piece: await readPiece(f.path, from) };
      }
      case '/worker/carry-offer': {
        const got = await incoming(b);
        if (typeof got === 'string') return no(403, got);
        if (got.have) {
          if (got.memory && b.kind === 'image') d.onPictureHeld?.(String(b.model), inMemoryFolder(got.files).map(x => x.name));
          return { status: 200, json: { have: true } };
        }
        // Another model under the same file name (a chat, picture or video model's file of another size): kept, and said
        // (never deleted to make way at the last piece).
        const other = await otherModelAt(got.files);
        if (other) return no(409, otherModelWords(other, `"${d.pcName()}"`));
        // A file of it this PC is downloading now (one another picture model shares): the send waits for that, never
        // writes the same file beside it (both were spoiled, and a piece was refused as "changed on the way").
        const busy = downloadingOf(got.files);
        if (busy) return no(409, busy);
        // A part a download left with gaps is cut back to its unbroken start first: its size would say more than it holds.
        for (const f of got.files) await oneWriter(f.path);
        // Every part of a split model already here, whole or waiting full for the others (a send cut at its last
        // step): they take their places now, so the send has nothing left to put and is not left unfinished (L4).
        if (splitChat(b, got.files)) {
          await touchHeld(got.files);
          await splitWhole(got.files, who.key, !!got.memory);
        } else if (got.files.length === 1 && b.kind !== 'image' && b.kind !== 'video') {
          // A chat model's one file that came whole but could not take its place (a held file): it takes it now.
          const f = got.files[0];
          await finishTurn(f.path, async () => {
            if ((await sizeOf(f.path)) === f.bytes || (await sizeOf(partOf(f.path))) !== f.bytes) return;
            awaitCheck(f.path);
            if (await finish(partOf(f.path), f.path, f.bytes, true).catch(() => false)) {
              sentWhole.set(f.path, who.key);
              copyDone(f.path);
            } else if ((await sizeOf(f.path)) !== f.bytes) endCheck(f.path);
          });
        }
        // A file already whole says so (all its bytes), so the sender skips it instead of sending it again.
        const at = await Promise.all(got.files.map(async f => ((await sizeOf(f.path)) === f.bytes ? f.bytes : sizeOf(partOf(f.path)))));
        const need = got.files.reduce((n, f, k) => n + f.bytes - Math.min(at[k], f.bytes), 0);
        const dir = got.memory ? dirname((inMemoryFolder(got.files)[0] ?? got.files[0]).path) : dirname(got.files[0].path);
        const roomHere = async () => roomWhy(need, await room(dir), got.memory ? `"${d.pcName()}" (the memory it holds models in)` : `"${d.pcName()}"`, got.memory ? SPARE : d.spare ?? SPARE);
        // A copy streamed into memory before that failed its check (set aside as <name>.failed by TOMLIN 2.3.51 or
        // earlier) is never used, and memory is not swept as a drive is: it is let go now, so its memory counts as room.
        if (got.memory && inMemoryFolder(got.files).length) await dropFailed(dir);
        let why = await roomHere();
        // Memory is needed: a picture model streamed here before and not loaded now is let go, and the room is asked again.
        if (why && got.memory && b.kind === 'image' && d.freeMemory?.()) why = await roomHere();
        // A drive of this PC with room is named, for its owner to pick under Storage (never picked from the other PC).
        if (why) return no(507, got.memory ? why : `${why}${theirDriveHint(need, dir, await drives().catch(() => []))}`);
        return { status: 200, json: { have: false, at } };
      }
      case '/worker/carry-put': {
        const got = await incoming(b);
        if (typeof got === 'string') return no(403, got);
        const f = got.files[int(b.file)];
        if (!f || !piece) return no(400, 'that piece is not part of the model.');
        // A file already whole here is never written over by a copy (only its unfinished part takes pieces).
        // (It answers with all its bytes, so a sender whose last answer was lost carries on with the next file.)
        if ((await sizeOf(f.path)) === f.bytes) return { status: 409, json: { error: `${basename(f.path)} is already whole on "${d.pcName()}".`, at: f.bytes } };
        const other = await otherModelAt([f]);
        if (other) return no(409, otherModelWords(other, `"${d.pcName()}"`));
        const busy = downloadingOf([f]);
        if (busy) return no(409, busy);
        if (!claim(f.path, who.key)) return no(409, `another PC is sending that model to "${d.pcName()}" now.`);
        // Said before the write: a download of this file asked for meanwhile waits for the copy.
        copyWrote(f.path);
        await oneWriter(f.path);
        // The files of it already in keep waiting for the sender's check while the rest comes, and the parts of a split
        // model waiting full for the rest are marked as used (touchHeld).
        for (const x of got.files) touchCheck(x.path);
        if (splitChat(b, got.files)) await touchHeld(got.files.filter(x => x.path !== f.path));
        const r = await addPiece(partOf(f.path), int(b.from), piece);
        if ('error' in r) return { status: 409, json: r };
        if (r.at > f.bytes) {
          await rm(partOf(f.path), { force: true });
          return no(400, 'more came than the file holds, so it was thrown away. Send it again.');
        }
        // A picture or video model's file is the registry's, byte for byte (its SHA-256), before it takes its place.
        if (r.at === f.bytes && f.sha256 && (await sha256File(partOf(f.path))) !== f.sha256) {
          writing.delete(f.path);
          copyDone(f.path);
          await rm(partOf(f.path), { force: true });
          return no(400, `${basename(f.path)} that came is not the file TOMLIN's registry names (its SHA-256 differs), so it was thrown away.`);
        }
        // A chat model's file waits for the sender's check before it is listed (src/checking.ts): said before it takes
        // its place, so no listing of the folder between the two sees it as installed. A picture or video model's file
        // was held against its registry's SHA-256 just above.
        const waits = r.at === f.bytes && b.kind !== 'image' && b.kind !== 'video';
        // A part of a split model waits, unfinished and unlisted, until the others are whole too; then all take their
        // places together, the memory copies given back (L4).
        if (waits && splitChat(b, got.files)) return { status: 200, json: { at: r.at, done: await splitWhole(got.files, who.key, !!got.memory) } };
        // In the model's finishing turn, as an offer's finishing is.
        const done = r.at === f.bytes && (await finishTurn(got.files[0].path, async () => {
          if (waits) awaitCheck(f.path);
          const ok = await finish(partOf(f.path), f.path, f.bytes, true);
          if (waits && !ok && (await sizeOf(f.path)) !== f.bytes) endCheck(f.path);
          return ok;
        }));
        if (done) {
          writing.delete(f.path);
          sentWhole.set(f.path, who.key);
          copyDone(f.path);
          // Copied to the drive, and held in memory before: the drive's copy is the one kept (the memory is given back).
          const mem = got.memory ? null : d.memDir?.() ?? null;
          if (mem && b.kind !== 'image' && b.kind !== 'video') await rm(join(mem, f.name), { force: true }).catch(() => undefined);
          if (await allWhole(got.files) && b.kind === 'image') {
            // Every file of a streamed picture model lies in memory (or on a drive, which wins): recorded, so the registry reads it there.
            if (got.memory) d.onPictureHeld?.(String(b.model), inMemoryFolder(got.files).map(x => x.name));
            else d.onPictureDrive?.(String(b.model));
          }
          // A chat model is said installed once the sender's check passes (/worker/carry-checked), not here.
          if (!waits && (await allWhole(got.files))) d.onInstalled?.(String(b.name ?? f.name), b.kind === 'image' || b.kind === 'video' ? { kind: b.kind, id: String(b.model) } : { kind: 'chat', id: got.files[0].name });
        }
        return { status: 200, json: { at: r.at, done } };
      }
      // The sender's check of what it sent here passed (verifySent, every range alike on both PCs): the files that waited
      // for it are listed from now (src/checking.ts). Nothing is read or written. An older sender never says it: its files
      // are listed once nothing has read them for a while, as they were before.
      case '/worker/carry-checked': {
        const got = await incoming(b);
        if (typeof got === 'string') return no(403, got);
        if (!(await allWhole(got.files))) return no(409, `that model is not whole on "${d.pcName()}", so it was not listed.`);
        // Only the PC that sent a file here may say its check passed (as at carry-aside): another linked PC never
        // lists a copy it did not send and did not check.
        let listed = 0;
        for (const f of got.files) if (sentWhole.get(f.path) === who.key && endCheck(f.path)) listed++;
        if (listed) d.onInstalled?.(String(b.name ?? got.files[0].name), b.kind === 'image' || b.kind === 'video' ? { kind: b.kind, id: String(b.model) } : { kind: 'chat', id: got.files[0].name });
        return { status: 200, json: { listed } };
      }
      // Read only: the SHA-256 of one range of a model file received here, so the sender can check the copy before it lets go of
      // its own. Needs the same tick as receiving (the copy is the sender's, put here with it).
      case '/worker/carry-sum': {
        // Of a model this PC shares (the file a copy is made from), asked by the PC that pulled it: read only, and the
        // "Sharing of models" tick as for the copy itself. An older TOMLIN does not know `source` and refuses it.
        if (b.source === true) {
          const files = shared(b);
          if (typeof files === 'string') return no(403, files);
          const f = files[int(b.file)];
          const from = int(b.from);
          const len = int(b.length);
          if (!f || from < 0 || len <= 0 || len > SUM_RANGE || from + len > f.bytes) return no(400, 'that range is not part of the model.');
          // A range that failed its check, narrowed down (narrowDiff): its pieces' fingerprints, or a small range's bytes.
          const extra = await sumDoorExtra(f.path, b, from, len);
          if (typeof extra === 'string') return no(400, extra);
          if (extra) return { status: 200, json: { ...extra, bytes: f.bytes } };
          return { status: 200, json: { sha256: await sumRange(f.path, from, len), bytes: f.bytes } };
        }
        const got = await incoming(b);
        if (typeof got === 'string') return no(403, got);
        const f = got.files[int(b.file)];
        const from = int(b.from);
        const len = int(b.length);
        if (!f || from < 0 || len <= 0 || len > SUM_RANGE || from + len > f.bytes) return no(400, 'that range is not part of the model.');
        const have = await sizeOf(f.path);
        if (have !== f.bytes) return no(404, `${basename(f.path)} is not whole on "${d.pcName()}" (${have} of ${f.bytes} bytes).`);
        // Its check is under way: it and the other files of the model wait on (unlisted) while ranges are read.
        for (const x of got.files) touchCheck(x.path);
        // A range that failed the sender's check, narrowed down (narrowDiff): its pieces' fingerprints, or a small range's bytes.
        const extra = await sumDoorExtra(f.path, b, from, len);
        if (typeof extra === 'string') return no(400, extra);
        if (extra) return { status: 200, json: { ...extra, bytes: have } };
        // The copy is read back from its drive, not from the memory kept of it since it was written (src/diskread.ts):
        // `disk` says whether it was, so the sender's words never claim a read of the drive that did not happen.
        if (b.whole !== true) {
          const s = await diskSumRange(f.path, from, len);
          return { status: 200, json: { sha256: s.sha256, bytes: have, disk: s.disk } };
        }
        // `whole`: ranges asked in order from 0 also give the whole file's SHA-256 with the last one, so the sender can
        // say which side holds the published file (an older TOMLIN ignores it: no `whole` comes back).
        const key = `${who.key}|${f.path}`;
        if (from === 0) {
          wholeRuns.set(key, { hash: createHash('sha256'), next: 0, tail: Promise.resolve(), broken: false });
          for (const k of wholeRuns.keys()) if (wholeRuns.size > 8 && k !== key) wholeRuns.delete(k);
        }
        const run = wholeRuns.get(key);
        // A range of the run asked again (the sender sent it again after the network dropped, while the first was
        // still read): answered alone, and the run goes on as it was, so the whole is never fed one range twice.
        if (run && from < run.next) {
          const s = await diskSumRange(f.path, from, len);
          return { status: 200, json: { sha256: s.sha256, bytes: have, disk: s.disk } };
        }
        if (!run || run.next !== from) {
          wholeRuns.delete(key);
          const s = await diskSumRange(f.path, from, len);
          return { status: 200, json: { sha256: s.sha256, bytes: have, disk: s.disk } };
        }
        // Taken before anything is awaited, and fed after the range before it: the whole gets each range once, in order.
        run.next = from + len;
        const before = run.tail;
        let s: { sha256: string; disk: boolean };
        const mine = before.then(() => (run.broken ? diskSumRange(f.path, from, len) : diskSumRange(f.path, from, len, run.hash)));
        run.tail = mine.then(() => undefined, () => void (run.broken = true));
        const forget = () => void (wholeRuns.get(key) === run && wholeRuns.delete(key));
        try {
          s = await mine;
        } catch (e) {
          forget();
          throw e;
        }
        if (from + len < f.bytes) return { status: 200, json: { sha256: s.sha256, bytes: have, disk: s.disk } };
        forget();
        return { status: 200, json: { sha256: s.sha256, bytes: have, disk: s.disk, ...(run.broken ? {} : { whole: run.hash.digest('hex') }) } };
      }
      // G3: a file sent here that failed the sender's check (verifySent) is set aside whole as <name>.failed, so it is not
      // listed here and never counted as another copy of the model (src/modelcopies.ts). Not cut back: this PC may have
      // had that file before the send, and which side is damaged is not known, so no byte is thrown away.
      case '/worker/carry-aside': {
        const got = await incoming(b);
        if (typeof got === 'string') return no(403, got);
        const f = got.files[int(b.file)];
        if (!f) return no(400, 'that file is not part of the model.');
        if (writerOf(f.path) === 'download') return no(409, `${basename(f.path)} is being downloaded on "${d.pcName()}" now.`);
        const w = writing.get(f.path);
        if (w && w.pc !== who.key && Date.now() - w.at < 120_000) return no(409, `another PC is sending ${basename(f.path)} to "${d.pcName()}" now.`);
        // Not whole: it is a part, which is never listed or counted, so there is nothing to set aside.
        if ((await sizeOf(f.path)) !== f.bytes) return { status: 200, json: { aside: false } };
        // This PC's own file of that name (whole before the send, so nothing was sent): never renamed out of its list.
        // Only a file this same PC sent here is set aside (test/modelmoveon.test.ts).
        if (sentWhole.get(f.path) !== who.key) return { status: 200, json: { aside: false } };
        sentWhole.delete(f.path);
        // In memory ("Stream on demand"): let go, not set aside. This PC sent it whole into memory, nobody had it there
        // before, memory is not swept as a drive is, and it is gone at the next start anyway: kept as <name>.failed it
        // held the model's whole size till then, so no other model could be streamed (seen on a USB stick: 16.3 GB of 31).
        if (got.memory && inMemoryFolder([f]).length) {
          await rm(f.path, { force: true });
          endCheck(f.path);
          writing.delete(f.path);
          // A split model with one bad part cannot be loaded from the rest: its other parts in this memory are let go
          // too (L13), not left holding their room till the next stream or start. A part another PC is writing now stays.
          const also: string[] = [];
          for (const o of inMemoryFolder(got.files)) {
            if (o.path === f.path) continue;
            const w = writing.get(o.path);
            if (w && w.pc !== who.key && Date.now() - w.at < 120_000) continue;
            const had = (await sizeOf(o.path)) > 0 || (await sizeOf(partOf(o.path))) > 0;
            await rm(o.path, { force: true });
            await rm(partOf(o.path), { force: true });
            endCheck(o.path);
            writing.delete(o.path);
            sentWhole.delete(o.path);
            if (had) also.push(o.name);
          }
          return { status: 200, json: { aside: false, dropped: true, ...(also.length ? { also } : {}) } };
        }
        const to = `${f.path}.failed`;
        await rm(to, { force: true });
        await rename(f.path, to);
        endCheck(f.path);
        writing.delete(f.path);
        d.onSetAside?.(basename(f.path), basename(to));
        return { status: 200, json: { aside: true, file: basename(to) } };
      }
      case '/worker/carry-drop': {
        // A send that was stopped: its unfinished parts go (whole files stay).
        const got = await incoming(b, false);
        if (typeof got === 'string') return no(403, got);
        for (const f of got.files) {
          const w = writing.get(f.path);
          if (w && w.pc !== who.key) continue;
          writing.delete(f.path);
          // A .part a download here writes is the download's, not the stopped send's: it stays.
          if (writerOf(f.path) === 'download') continue;
          copyDone(f.path);
          // A whole part of a split model, waiting for the others, is kept as it is (unlisted): sent again, the send
          // carries on from it instead of sending it all again (L4). The 7-day sweep takes it if it is never finished.
          // Never in memory: a stopped send to RAM gives all of it back.
          if (!got.memory && got.files.length > 1 && b.kind !== 'image' && b.kind !== 'video' && (await sizeOf(partOf(f.path))) === f.bytes) continue;
          await rm(partOf(f.path), { force: true });
        }
        return { status: 200, json: { ok: true } };
      }
      // A linked PC's own restore points: listing and bringing one back work even after "Enable backups" is
      // unticked (they are that PC's data); a new one needs the tick.
      case '/worker/backup-list':
        return { status: 200, json: { backups: await listKept(keptFolder(d.keptRoot, who.key)), allowed: d.allow().backup } };
      case '/worker/backup-put': {
        if (!d.allow().backup) return no(403, `"${d.pcName()}" does not keep restore points for other PCs now (its owner ticks "Enable backups" on This PC).`);
        const name = safeBackupName(b.name);
        const bytes = int(b.bytes);
        const from = int(b.from);
        if (!name || bytes <= 0 || bytes > MAX_FILE || !piece) return no(400, 'that restore point was not named as one, so it was refused.');
        const dir = keptFolder(d.keptRoot, who.key);
        const dest = join(dir, name);
        if (from === 0) {
          const why = roomWhy(bytes, await room(dir), `"${d.pcName()}"`, d.spare ?? SPARE);
          if (why) return no(507, why);
          // A new one starts: a part left by one that was stopped or cut is thrown away (it would never be finished).
          for (const n of await readdir(dir).catch(() => [] as string[])) if (n.endsWith('.zip.part') && n !== `${name}.part`) await rm(join(dir, n), { force: true });
        }
        if (!claim(dest, who.key)) return no(409, 'that restore point is coming in already.');
        const r = await addPiece(partOf(dest), from, piece);
        if ('error' in r) return { status: 409, json: r };
        if (r.at > bytes) {
          await rm(partOf(dest), { force: true });
          return no(400, 'more came than the restore point holds, so it was thrown away. Send it again.');
        }
        const done = r.at === bytes && (await finish(partOf(dest), dest, bytes));
        if (done) {
          writing.delete(dest);
          await writeOwner(dir, who.name);
          await trimKept(dir);
        }
        return { status: 200, json: { at: r.at, done } };
      }
      case '/worker/backup-get': {
        const name = safeBackupName(b.name);
        const from = int(b.from);
        const file = name ? join(keptFolder(d.keptRoot, who.key), name) : '';
        const bytes = file ? await sizeOf(file) : 0;
        if (!bytes || from < 0 || from >= bytes) return no(404, `that restore point is not kept on "${d.pcName()}" any more.`);
        return { status: 200, piece: await readPiece(file, from) };
      }
      // ---- Project backups: a git repository kept here for each host (src/gitstore.ts) ----
      case '/worker/git-have': {
        // Which of these files (by their git id) this PC does not have yet: only those are sent.
        if (!d.allow().backup) return no(403, backupOff(d.pcName()));
        const ids = Array.isArray(b.ids) ? b.ids.slice(0, MAX_IDS).filter(git.isId) : [];
        const repo = projectsRepo(d.keptRoot, who.key);
        const missing: string[] = [];
        for (const id of ids) if (!(await git.hasObject(repo, id))) missing.push(id);
        return { status: 200, json: { missing } };
      }
      case '/worker/git-put': {
        if (!d.allow().backup) return no(403, backupOff(d.pcName()));
        const id = git.isId(b.id) ? b.id : '';
        const bytes = int(b.bytes);
        const from = int(b.from);
        if (!id || bytes < 0 || bytes > MAX_FILE || from < 0 || !piece) return no(400, 'that file of the backup was not named as one, so it was refused.');
        const repo = projectsRepo(d.keptRoot, who.key);
        await git.initRepo(repo);
        if (await git.hasObject(repo, id)) return { status: 200, json: { at: bytes, done: true } };
        const part = join(repo, 'incoming', `${id}.part`);
        if (from === 0) {
          const why = roomWhy(bytes, await room(repo), `"${d.pcName()}"`, PROJECTS_SPARE);
          if (why) return no(507, why);
          await rm(part, { force: true });
          await mkdir(dirname(part), { recursive: true });
          await writeFile(part, '');
        }
        const r = piece.length ? await addPiece(part, from, piece) : { at: await sizeOf(part) };
        if ('error' in r) return { status: 409, json: r };
        if (r.at > bytes) {
          await rm(part, { force: true });
          return no(400, 'more came than the file holds, so it was thrown away. Back up again.');
        }
        if (r.at < bytes) return { status: 200, json: { at: r.at, done: false } };
        const ok = await git.storeBlobFile(repo, part, id);
        await rm(part, { force: true });
        if (!ok) return no(400, 'a file of the backup changed on the way, so it was not kept. Back up again.');
        return { status: 200, json: { at: bytes, done: true } };
      }
      case '/worker/git-commit': {
        if (!d.allow().backup) return no(403, backupOff(d.pcName()));
        const raw = Array.isArray(b.files) ? b.files : [];
        if (raw.length > MAX_FILES) return no(400, `a backup holds at most ${MAX_FILES.toLocaleString('en')} files.`);
        const files: git.Entry[] = [];
        for (const f of raw) {
          const x = (f && typeof f === 'object' ? f : {}) as Record<string, unknown>;
          const path = git.safePath(x.path);
          if (!path || !git.isId(x.id)) return no(400, 'a file of the backup was not named as one, so the backup was refused.');
          files.push({ path, id: x.id });
        }
        // Two at one path (Windows does not tell capitals apart): one would be lost without a word.
        const paths = new Set<string>();
        for (const f of files) {
          if (paths.has(f.path.toLowerCase())) return no(400, `the backup named two files at one path (${f.path}), so it was refused. Update TOMLIN on the PC sending it, then back up again.`);
          paths.add(f.path.toLowerCase());
        }
        const repo = projectsRepo(d.keptRoot, who.key);
        try {
          const c = await git.commitFiles(repo, files, typeof b.message === 'string' ? b.message.slice(0, 300) : 'Backup');
          await writeOwner(keptFolder(d.keptRoot, who.key), who.name);
          d.onProjects?.();
          return { status: 200, json: c };
        } catch (e) {
          return no(409, `${(e as Error).message}: back up again.`);
        }
      }
      // Listing and bringing back work even after "Enable backups" is unticked (they are that PC's projects).
      case '/worker/git-log': {
        const repo = projectsRepo(d.keptRoot, who.key);
        const log = await git.logOf(repo, 30).catch(() => [] as git.Commit[]);
        return { status: 200, json: { commits: log.map(c => ({ id: c.id, at: c.at, message: c.message })), allowed: d.allow().backup } };
      }
      case '/worker/git-files': {
        const repo = projectsRepo(d.keptRoot, who.key);
        const id = git.isId(b.commit) ? b.commit : await git.headOf(repo);
        if (!id) return no(404, `no projects of yours are kept on "${d.pcName()}".`);
        try {
          const c = await git.readCommit(repo, id);
          const files = await git.listTree(repo, c.tree);
          const out = [];
          for (const f of files) out.push({ ...f, bytes: await git.blobSize(repo, f.id) });
          // Unpacked copies left from an earlier bringing back go (they are made again when asked).
          await rm(join(repo, 'out'), { recursive: true, force: true });
          return { status: 200, json: { commit: id, at: c.at, files: out } };
        } catch {
          return no(404, `that backup is not kept on "${d.pcName()}" any more.`);
        }
      }
      case '/worker/git-get': {
        const repo = projectsRepo(d.keptRoot, who.key);
        const id = git.isId(b.id) ? b.id : '';
        const from = int(b.from);
        if (!id || !(await git.hasObject(repo, id))) return no(404, `that file is not kept on "${d.pcName()}" any more.`);
        const out = join(repo, 'out', id);
        if (from === 0 || !(await exists(out))) await git.blobToFile(repo, id, out);
        const bytes = await sizeOf(out);
        if (from < 0 || (bytes && from >= bytes)) return no(400, 'that piece is not part of the file.');
        return { status: 200, piece: bytes ? await readPiece(out, from) : Buffer.alloc(0) };
      }
      default:
        return no(404, 'this PC does not know that door.');
    }
  };
  // A drive that failed a read of a file asked for (src/diskread.ts): said in the answer, so the check fails in its words.
  return async function handle(p: string, b: Record<string, unknown>, who: { key: string; name: string }, piece?: Buffer): Promise<NodeAnswer> {
    try {
      return await door(p, b, who, piece);
    } catch (e) {
      if (e instanceof DiskReadError) return no(409, e.message);
      throw e;
    }
  };
}

// ---- Project backups kept here ----

/** Ids asked about in one go, and files in one backup. */
export const MAX_IDS = 2000;
export const MAX_FILES = 100_000;
const backupOff = (pc: string) => `"${pc}" does not keep backups for other PCs now (its owner ticks "Enable backups" on This PC).`;

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

/** The git repository of one linked PC's projects, beside its restore points. */
export const projectsRepo = (root: string, pc: string) => join(keptFolder(root, pc), 'projects.git');

/** Projects kept here for linked PCs, for this PC's own page: whose, the newest backup, how many files and backups. */
export async function projectsHere(root: string): Promise<{ key: string; name: string; at: number; files: number; backups: number; folder: string }[]> {
  const out: { key: string; name: string; at: number; files: number; backups: number; folder: string }[] = [];
  for (const k of await readdir(root).catch(() => [] as string[])) {
    const repo = join(root, k, 'projects.git');
    // Read again only when its newest backup or its cut (src/gitstore.ts trimRepo) changed: a node reads this once a
    // minute, and reading every backup and every folder of the newest one each time cost the same work over and over.
    const head = await git.headOf(repo);
    if (!head) continue;
    const mark = `${head} ${[...(await git.shallowOf(repo))].join(',')}`;
    let got = projectsRead.get(repo);
    if (got?.mark !== mark) {
      const log = await git.logOf(repo, 500).catch(() => [] as git.Commit[]);
      if (!log.length) continue;
      const tree = await git.listTree(repo, log[0].tree).catch(() => null);
      got = { mark, at: log[0].at, files: tree?.length ?? 0, backups: log.length };
      // One that could not be read whole is read again next time.
      if (tree) projectsRead.set(repo, got);
      else projectsRead.delete(repo);
    }
    let name = 'A linked PC';
    try {
      name = String(JSON.parse(await readFile(join(root, k, 'pc.json'), 'utf8')).name || name);
    } catch {
      // no name kept
    }
    out.push({ key: k, name, at: got.at, files: got.files, backups: got.backups, folder: repo });
  }
  return out;
}
/** What projectsHere read of each repository, with the newest backup and cut it read them at. */
const projectsRead = new Map<string, { mark: string; at: number; files: number; backups: number }>();

/** Writes the newest backup of one linked PC's projects into `dest` (a new folder). Gives how many files. */
export async function projectsOut(root: string, key: string, dest: string): Promise<number> {
  const repo = projectsRepo(root, key);
  const head = await git.headOf(repo);
  if (!head) throw new Error('no projects are kept here for that PC');
  const c = await git.readCommit(repo, head);
  const files = await git.listTree(repo, c.tree);
  let n = 0;
  for (const f of files) {
    const path = git.safePath(f.path);
    if (!path) continue;
    await git.blobToFile(repo, f.id, join(dest, ...path.split('/')));
    n++;
  }
  return n;
}

/** The name of the PC whose restore points a folder holds, shown on the node's page. Whole or not at all, so a full disk never leaves it empty. */
async function writeOwner(dir: string, name: string) {
  await writeAtomic(join(dir, 'pc.json'), JSON.stringify({ name: String(name).slice(0, 40) }));
}

/** Restore points kept on this PC for linked PCs, for its own page: whose, how many, how big. */
export async function keptHere(root: string): Promise<{ name: string; count: number; bytes: number; newest: number }[]> {
  const out: { name: string; count: number; bytes: number; newest: number }[] = [];
  for (const k of await readdir(root).catch(() => [] as string[])) {
    const list = await listKept(join(root, k));
    if (!list.length) continue;
    let name = 'A linked PC';
    try {
      name = String(JSON.parse(await readFile(join(root, k, 'pc.json'), 'utf8')).name || name);
    } catch {
      // no name kept
    }
    out.push({ name, count: list.length, bytes: list.reduce((n, x) => n + x.bytes, 0), newest: Math.max(...list.map(x => x.at)) });
  }
  return out;
}

// ---- The host's side ----

/** How the host talks to one linked PC: sealed requests, answered with JSON or a piece. Errors carry the PC's words. */
export interface Wire {
  ask: (path: string, body: Record<string, unknown>) => Promise<Record<string, unknown>>;
  getPiece: (path: string, body: Record<string, unknown>) => Promise<Buffer>;
  putPiece: (path: string, body: Record<string, unknown>, piece: Buffer) => Promise<Record<string, unknown>>;
}

export interface Progress {
  done: number;
  bytes: number;
}

/**
 * Copies a shared model from a linked PC: each file into its place here (a .part beside it until it is whole, so a copy
 * cut short carries on from there next time). `dest(k, name, bytes)` says where file k goes, or why it cannot.
 */
export async function pull(w: Wire, o: { kind: 'chat' | 'image'; model: string; dest: (files: { name: string; bytes: number }[]) => Promise<string[] | string>; progress: (p: Progress) => void; signal: AbortSignal }): Promise<{ files: string[]; wrote: string[] }> {
  const got = await w.ask('/worker/carry-files', { kind: o.kind, model: o.model });
  const files = (Array.isArray(got.files) ? got.files : []).map(f => ({ name: String((f as Record<string, unknown>).name ?? ''), bytes: int((f as Record<string, unknown>).bytes) }));
  if (!files.length || files.some(f => f.bytes <= 0)) throw new Error('that PC named no files for this model.');
  // An older PC names part 1 alone of a split model with parts missing there: nothing is copied, so a move never proves
  // part 1 and then deletes the parts that never came.
  const gap = o.kind === 'chat' ? splitGap(files.map(f => f.name)) : null;
  if (gap) throw new Error(`${gap.name} is missing ${partsWords(gap.missing)} on that PC, so it was not copied: only a whole model can be moved or sent. Download it again there, or find its other parts.`);
  const where = await o.dest(files);
  if (typeof where === 'string') throw new Error(where);
  // A file of another size already where one goes (another model of that name, any kind): kept, and said, never deleted.
  const other = await otherModelAt(files.map((f, k) => ({ path: where[k], bytes: f.bytes })));
  if (other) throw new Error(otherModelWords(other, 'This PC'));
  const bytes = files.reduce((n, f) => n + f.bytes, 0);
  let before = 0;
  // The files this pull wrote (not the ones it found whole already): a copy that fails its check deletes these.
  const wrote: string[] = [];
  // The parts of a split model that came whole, waiting as full .parts for the rest. Those from an earlier try are marked
  // as used now, so the 7-day sweep of unfinished files does not take them while the copy is carried on (L4).
  const held: number[] = [];
  const now = new Date();
  for (const [k, f] of files.entries()) if ((await sizeOf(partOf(where[k]))) === f.bytes) await utimes(partOf(where[k]), now, now).catch(() => undefined);
  for (const [k, f] of files.entries()) {
    const part = partOf(where[k]);
    if ((await sizeOf(where[k])) === f.bytes) {
      // Left whole by a try whose swap could not be put back: this copy's own, so a failed check deletes it too.
      if (leftWhole.delete(resolve(where[k]).toLowerCase())) wrote.push(where[k]);
      before += f.bytes;
      continue;
    }
    // A part a download left with gaps is cut back to its unbroken start: the copy carries on from its size.
    await oneWriter(where[k]);
    for (let at = await startAt(part, f.bytes); at < f.bytes;) {
      if (o.signal.aborted) throw new Error('Stopped.');
      o.progress({ done: before + at, bytes });
      const piece = await w.getPiece('/worker/carry-get', { kind: o.kind, model: o.model, file: k, from: at });
      if (!piece.length) throw new Error('that PC sent an empty piece.');
      const r = await addPiece(part, at, piece);
      if ('error' in r) throw new Error(`the copy here changed while it came in (${r.error}). Press it again to carry on.`);
      // The files of it already in keep waiting for the check while the rest comes.
      for (const x of wrote) touchCheck(x);
      at = r.at;
    }
    // A part of a split chat model stays a full .part, never listed, until every part has come: a copy that failed
    // part way left its finished parts listed as a model of its own (L4). Carried on, a full part is not fetched again.
    if (o.kind === 'chat' && files.length > 1) {
      if ((await sizeOf(part)) !== f.bytes) throw new Error('the copy came in at the wrong size, so it was not used. Press it again.');
      held.push(k);
      before += f.bytes;
      continue;
    }
    // A chat model's file is not listed until verifyPulled proves it (src/checking.ts): said before it takes its place.
    if (o.kind === 'chat') awaitCheck(where[k]);
    if (!(await finish(part, where[k], f.bytes, true))) {
      endCheck(where[k]);
      throw new Error('the copy came in at the wrong size, so it was not used. Press it again.');
    }
    wrote.push(where[k]);
    before += f.bytes;
  }
  // Every part has come: they take their places together, each waiting for verifyPulled.
  // One that cannot take its place puts the ones already swapped back as full parts: never half a model listed.
  const swapped: string[] = [];
  for (const k of held) {
    awaitCheck(where[k]);
    if (!(await finish(partOf(where[k]), where[k], files[k].bytes, true).catch(() => false))) {
      if ((await sizeOf(where[k])) !== files[k].bytes) endCheck(where[k]);
      for (const p of swapped) {
        // One that cannot be put back stays whole, waiting for its check, and the next copy counts it as its own.
        if (await renameHeld(p, partOf(p)).then(() => true, () => false)) endCheck(p);
        else leftWhole.add(resolve(p).toLowerCase());
      }
      throw new Error('the copy came in, but its parts could not take their places (another program may hold them). Press it again.');
    }
    swapped.push(where[k]);
  }
  wrote.push(...swapped);
  o.progress({ done: bytes, bytes });
  return { files: where, wrote };
}

/** Parts a pull put in place, then could not put back to wait when another part failed (lower-case whole paths). */
const leftWhole = new Set<string>();

/** A pulled copy that failed its check: deletes the files this pull wrote, so a retry copies them again (it would skip a whole one).
 *  True when every file of the copy went (a file found whole before the pull is left: it was not this copy's). */
export async function dropPulled(got: { files: string[]; wrote: string[] }): Promise<boolean> {
  for (const f of got.wrote) {
    await rm(f, { force: true }).catch(() => undefined);
    endCheck(f);
  }
  return got.wrote.length === got.files.length;
}

/** Sends one of this PC's models to a linked PC, carrying on from what it has of it. False when it was there already. */
export async function push(w: Wire, o: { kind: CarryKind; model: string; name: string; files: FileRef[]; progress: (p: Progress) => void; signal: AbortSignal; where?: 'memory' }): Promise<boolean> {
  // where: 'memory' ("Stream on demand"): into that PC's memory folder. Only sent to a PC that says it can (src/memmodels.ts).
  // Never part 1 alone of a split model (an older PC on the other side would take it).
  const gap = o.kind === 'chat' ? splitGap(o.files.map(f => f.name)) : null;
  if (gap) throw new Error(incompleteWhy(o.name, gap.missing, 'sent'));
  const ask ={ kind: o.kind, model: o.model, name: o.name, files: o.files.map(f => ({ name: f.name, bytes: f.bytes })), ...(o.where === 'memory' ? { where: 'memory' } : {}) };
  const offer = await w.ask('/worker/carry-offer', ask);
  if (offer.have === true) return false;
  const at0 = Array.isArray(offer.at) ? offer.at.map(int) : [];
  const bytes = o.files.reduce((n, f) => n + f.bytes, 0);
  let before = 0;
  try {
    await sendFiles();
  } catch (e) {
    // A send into that PC's memory that failed (not one stopped, which tidies up itself): what came of it is let go
    // there, as memory is not swept like a drive (jobs round 3). Asked once; a PC that cannot be reached keeps it.
    if (o.where === 'memory' && !o.signal.aborted) await w.ask('/worker/carry-drop', ask).catch(() => undefined);
    throw e;
  }
  o.progress({ done: bytes, bytes });
  return true;
  async function sendFiles() {
  for (const [k, f] of o.files.entries()) {
    let at = Math.max(0, at0[k] ?? 0);
    if (at > f.bytes) at = 0;
    while (at < f.bytes) {
      if (o.signal.aborted) {
        await afterStop(() => w.ask('/worker/carry-drop', ask)).catch(() => undefined);
        throw new Error('Stopped.');
      }
      o.progress({ done: before + at, bytes });
      // Stop pressed while the piece was on its way ends it at once: the tidy-up still goes.
      const r = await w.putPiece('/worker/carry-put', { ...ask, file: k, from: at }, await readPiece(f.path, at)).catch(async e => {
        if (o.signal.aborted) {
          await afterStop(() => w.ask('/worker/carry-drop', ask)).catch(() => undefined);
          throw new Error('Stopped.');
        }
        throw e;
      });
      at = int(r.at);
      if (at < 0) throw new Error('that PC did not say how much it has.');
    }
    before += f.bytes;
  }
  }
}

/**
 * After a check that failed twice: what TOMLIN's list of published files (src/hfhashes.ts) says of this PC's file
 * (`here`) and of the file on the other PC (`there`, null when that PC could not give its whole SHA-256: an older TOMLIN,
 * or the link dropped). Which side is right follows from it (whichSide).
 */
export interface SentVerdict { file: string; here: HfVerdict; there: HfVerdict | null }

/**
 * Which file is right, from a SentVerdict:
 * - here: this PC's file is the published one and the other is not (proved damaged when `thereDamaged`);
 * - there: the other PC's file is the published one, and this PC's is not: this PC's file is the damaged one;
 * - both: both are published files (two versions of one name): neither is damaged;
 * - unknown: the list cannot tell.
 */
export function whichSide(v: SentVerdict): { side: 'here' | 'there' | 'both' | 'unknown'; repo: string; hereDamaged: boolean; thereDamaged: boolean } {
  const hereOk = v.here.kind === 'match';
  const thereOk = v.there?.kind === 'match';
  const repo = v.here.kind !== 'unlisted' ? v.here.repo : v.there && v.there.kind !== 'unlisted' ? v.there.repo : '';
  const hereDamaged = v.here.kind === 'differs';
  const thereDamaged = v.there?.kind === 'differs';
  const side = hereOk && thereOk ? 'both' : hereOk ? 'here' : thereOk ? 'there' : 'unknown';
  return { side, repo, hereDamaged, thereDamaged };
}

/**
 * What a range that still differed after its second read showed when looked at closer (narrowDiff, then a read on both
 * PCs again about a minute later), so the words can say whether a PC's memory or the way there is the likely cause.
 * - narrowed: false when the other PC could not list the range's pieces (an older TOMLIN, or it did not answer);
 * - piecesDiffer / pieces: of the range's `piece`-byte pieces, how many have another fingerprint on the two PCs;
 * - compared, bytesDiffer, bitsDiffer, first: of the differing pieces fetched (at most DIFF_FETCH bytes), how many,
 *   the bytes and bits that differ, and the file offsets of the first few differing bytes;
 * - pattern: 'bit-flips' (each wrong byte one bit off: memory likely), 'whole-pieces' (pieces wrong through or zero:
 *   the network or the write likely), 'mixed', 'none' (every piece matched when read in pieces: the difference came
 *   and went), 'unknown' (not narrowed, or the bytes could not be fetched);
 * - there / here: whether the range read on that PC (this PC) gave another fingerprint at any of its reads, the last
 *   about a minute after the second: 'changed', 'same', 'stopped' (Stop was pressed while it waited), 'failed' (the
 *   read again could not be made);
 * - copy: where the copy checked lies ('memory': streamed into the other PC's memory; 'drive'), and `side`: which PC
 *   holds it ('there' for a send, 'here' for a pull).
 */
export interface RangeDiff {
  file: string;
  from: number;
  length: number;
  narrowed: boolean;
  piece: number;
  pieces: number;
  piecesDiffer: number;
  compared: number;
  bytesDiffer: number;
  bitsDiffer: number;
  first: number[];
  pattern: 'bit-flips' | 'whole-pieces' | 'mixed' | 'none' | 'unknown';
  there: 'changed' | 'same' | 'stopped' | 'failed';
  here: 'changed' | 'same' | 'stopped' | 'failed';
  copy: 'memory' | 'drive';
  side: 'there' | 'here';
}

/** How long after a range's second read it is read again on both PCs (a copy in faulty memory changes as it sits). */
export const REREAD_AFTER = 60_000;
/** The wait verifySent and verifyPulled use when their caller names none (tests set it short). */
export const diffTiming = { rereadAfter: REREAD_AFTER };

const bitsOf = (x: number) => {
  let n = 0;
  for (let v = x; v; v &= v - 1) n++;
  return n;
};

/**
 * Narrows a range that differs down to its pieces: the other PC lists each piece's fingerprint (`askThere` with
 * `pieces`), this PC reads its own the same way, and the differing pieces' bytes are fetched (`raw`, at most
 * DIFF_FETCH bytes) and compared bit by bit. Never throws: an older TOMLIN there (no `pieces` in its answer) or a link
 * that fails gives `narrowed: false`.
 */
export async function narrowDiff(askThere: (b: Record<string, unknown>) => Promise<Record<string, unknown>>, path: string, from: number, len: number, piece = DIFF_PIECE): Promise<Pick<RangeDiff, 'narrowed' | 'piece' | 'pieces' | 'piecesDiffer' | 'compared' | 'bytesDiffer' | 'bitsDiffer' | 'first' | 'pattern'>> {
  piece = Math.max(piece, DIFF_MIN_PIECE, Math.ceil(len / DIFF_MAX_PIECES));
  const count = Math.ceil(len / piece);
  const none = { narrowed: false, piece, pieces: count, piecesDiffer: 0, compared: 0, bytesDiffer: 0, bitsDiffer: 0, first: [] as number[], pattern: 'unknown' as const };
  let theirs: string[];
  let mine: string[];
  try {
    const [a, m] = await Promise.all([askThere({ from, length: len, pieces: piece }), pieceSums(path, from, len, piece)]);
    if (!Array.isArray(a.pieces) || a.pieces.length !== count || !a.pieces.every(x => typeof x === 'string')) return none;
    theirs = a.pieces as string[];
    mine = m;
  } catch {
    return none;
  }
  const differ = mine.flatMap((s, i) => (s === theirs[i] ? [] : [i]));
  const out = { ...none, narrowed: true, piecesDiffer: differ.length, pattern: (differ.length ? 'unknown' : 'none') as RangeDiff['pattern'] };
  const first: number[] = [];
  let flips = 0;
  let whole = 0;
  let fetched = 0;
  for (const i of differ) {
    const at = from + i * piece;
    const n = Math.min(piece, from + len - at);
    if (fetched + n > DIFF_FETCH) break;
    let there: Buffer;
    let here: Buffer;
    try {
      const [a, h] = await Promise.all([askThere({ from: at, length: n, raw: true }), readPiece(path, at, n)]);
      if (typeof a.raw !== 'string') break;
      there = Buffer.from(a.raw, 'base64');
      here = h;
    } catch {
      break;
    }
    if (there.length !== n || here.length !== n) break;
    fetched += n;
    out.compared++;
    let bytes = 0;
    let bits = 0;
    let oneBit = true;
    for (let j = 0; j < n; j++) {
      const x = there[j] ^ here[j];
      if (!x) continue;
      bytes++;
      const b = bitsOf(x);
      bits += b;
      if (b !== 1) oneBit = false;
      if (first.length < 5) first.push(at + j);
    }
    out.bytesDiffer += bytes;
    out.bitsDiffer += bits;
    const zero = (b: Buffer) => b.every(v => v === 0);
    // Wrong through (an eighth or more of its bytes, or one side all zero): a piece lost or written wrong on the way.
    if ((bytes && (zero(there) || zero(here))) || bytes * 8 >= n) whole++;
    else if (bytes && oneBit && bytes <= 8) flips++;
  }
  out.first = first;
  if (out.compared) out.pattern = flips === out.compared ? 'bit-flips' : whole === out.compared ? 'whole-pieces' : 'mixed';
  return out;
}

/** Waits `ms`, or less when `signal` is aborted: false then. */
const waitFor = (ms: number, signal: AbortSignal) =>
  new Promise<boolean>(done => {
    if (signal.aborted) return done(false);
    if (ms <= 0) return done(true);
    const t = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      done(true);
    }, ms);
    const stop = () => {
      clearTimeout(t);
      done(false);
    };
    signal.addEventListener('abort', stop, { once: true });
  });

/**
 * Reads a failed range again on both PCs once `after` ms have passed since `since` (cancelled by `signal`, the
 * transfer's Stop), and says for each PC whether any of its reads gave another fingerprint. Never throws.
 */
async function rereadLater(o: { readThere: () => Promise<string>; readHere: () => Promise<string>; there: string[]; here: string[]; since: number; after: number; signal: AbortSignal }): Promise<Pick<RangeDiff, 'there' | 'here'>> {
  if (!(await waitFor(o.since + o.after - Date.now(), o.signal))) return { there: 'stopped', here: 'stopped' };
  const [t, h] = await Promise.all([o.readThere().catch(() => null), o.readHere().catch(() => null)]);
  const said = (reads: string[], last: string | null) => (last === null ? 'failed' : new Set([...reads, last]).size > 1 ? 'changed' : 'same');
  return { there: said(o.there, t), here: said(o.here, h) };
}

const sizeWords = (n: number) => (n >= 2 ** 20 && n % 2 ** 20 === 0 ? `${n / 2 ** 20} MB` : `${Math.round(n / 1024)} KB`);

/**
 * The plain words for a RangeDiff, said after a failed check's own words: what the closer look found, and what a read
 * again a minute later showed. `pc`: the other PC's name.
 */
export function diffWords(d: RangeDiff, pc: string): string {
  const range = `bytes ${d.from} to ${d.from + d.length}`;
  let found: string;
  if (!d.narrowed) found = `The difference could not be narrowed down: "${pc}" runs an older TOMLIN that cannot list a range's pieces, or did not answer`;
  else if (d.pattern === 'none') found = `Cut into ${sizeWords(d.piece)} pieces, every piece of ${range} matched on both PCs: the difference came and went between reads`;
  else {
    const n = `${d.piecesDiffer} of the ${d.pieces} pieces of ${sizeWords(d.piece)} in ${range} differ${d.piecesDiffer === 1 ? 's' : ''}`;
    if (!d.compared) found = `Narrowed down: ${n}; their bytes could not be fetched to compare`;
    else {
      const at = d.first.length ? `, first at byte ${d.first.join(', ')}` : '';
      const looks =
        d.pattern === 'bit-flips' ? 'single bit flips, so a PC\'s RAM is the likely cause'
        : d.pattern === 'whole-pieces' ? 'whole pieces wrong or zero, so the network or the write is the likely cause'
        : 'mixed: some bytes one bit off, others wrong through';
      const of = d.compared < d.piecesDiffer ? `the first ${d.compared} compared byte by byte` : `compared byte by byte`;
      found = `Narrowed down: ${n}; ${of}, ${d.bytesDiffer} byte${d.bytesDiffer === 1 ? '' : 's'} (${d.bitsDiffer} bit${d.bitsDiffer === 1 ? '' : 's'}) differ${d.bytesDiffer === 1 ? 's' : ''}${at}: ${looks}`;
    }
  }
  const copyOn = d.side === 'there' ? `"${pc}"` : 'this PC';
  const inMemory = d.copy === 'memory' && d.side === 'there';
  let later: string;
  if (d.there === 'stopped') later = 'it was not read again a minute later, as Stop was pressed';
  else if (d.there === 'failed' && d.here === 'failed') later = 'it could not be read again a minute later';
  else {
    const parts: string[] = [];
    if (d.there === 'changed') parts.push(inMemory ? 'the copy changed while it sat in memory: that PC\'s RAM is flipping bits' : `read again on "${pc}", it gave another fingerprint: that PC's RAM or drive is giving back changing bytes`);
    if (d.here === 'changed') parts.push('read again on this PC, it gave another fingerprint: this PC\'s RAM or drive is giving back changing bytes');
    if (!parts.length) {
      const same = d.there === 'same' && d.here === 'same' ? 'on both PCs' : d.there === 'same' ? `on "${pc}"` : 'on this PC';
      parts.push(`read again ${same} a minute later it was unchanged, so the copy on ${copyOn} did not change while it sat ${d.copy === 'memory' && d.side === 'there' ? 'in memory' : 'there'}`);
    }
    later = parts.join('; ');
  }
  return `${found}; ${later}.`;
}

/** A failed check's words with what the closer look found (diffWords) said after them; the words as they are without one. */
export const withDiff = (words: string, d: RangeDiff | null, pc: string): string => (d ? `${words.replace(/\s+$/, '')}${/[.!?]$/.test(words.trim()) ? '' : '.'} ${diffWords(d, pc)}` : words);

/**
 * Checks that a linked PC holds the same bytes as this PC's model files: each file's size, then its SHA-256 in ranges of
 * SUM_RANGE, hashed on both PCs. Null when everything matches, else why not (nothing is changed on either PC, unless
 * `onBad` is given: it is told the file that differs first). A PC that cannot answer, or a dropped link, throws: the copy
 * is then not proved, and the caller keeps its own files.
 *
 * A range that differs is read again on both PCs first: one read gone wrong (a faulty memory stick, a drive's bad moment)
 * is not a damaged copy, and the check carries on. Still different, both whole files are read once more and held against
 * TOMLIN's list of published files (`onWhich` is told what it says): `onBad` (setting the copy there aside) is not asked
 * when the file there is the published one, as this PC's file is then the damaged one, or another version.
 */
export async function verifySent(w: Wire, o: { kind: CarryKind; model: string; name: string; files: FileRef[]; progress: (p: Progress) => void; signal: AbortSignal; range?: number; onBad?: (file: number) => Promise<void>; where?: 'memory'; onWhole?: (file: number, sha256: string) => void; onWhich?: (v: SentVerdict) => void; published?: HashIndex; onDisk?: (all: boolean) => void; onDiff?: (d: RangeDiff) => void; rereadAfter?: number }): Promise<string | null> {
  // Whether every range of the copy there was read back from its drive (it says so: an older TOMLIN does not, so false).
  let disk = true;
  const step = Math.min(SUM_RANGE, o.range ?? SUM_RANGE);
  // where: 'memory': the copy streamed into that PC's memory folder is the one read there, not its drive's.
  const ask = { kind: o.kind, model: o.model, name: o.name, files: o.files.map(f => ({ name: f.name, bytes: f.bytes })), ...(o.where === 'memory' ? { where: 'memory' } : {}) };
  const bytes = o.files.reduce((n, f) => n + f.bytes, 0);
  let before = 0;
  for (const [k, f] of o.files.entries()) {
    // This PC's file is read in order, range by range: its whole SHA-256 comes with it (src/hfhashes.ts).
    const whole = createHash('sha256');
    // A range read twice here with two answers: the whole SHA-256 fed the first read, so it is not said.
    let shaky = false;
    for (let at = 0; at < f.bytes; at += step) {
      if (o.signal.aborted) throw new Error('Stopped.');
      o.progress({ done: before + at, bytes });
      const len = Math.min(step, f.bytes - at);
      const mine = await sumRange(f.path, at, len, whole);
      const got = await w.ask('/worker/carry-sum', { ...ask, file: k, from: at, length: len });
      if (int(got.bytes) !== f.bytes) return `${f.name} is ${int(got.bytes)} bytes there and ${f.bytes} here`;
      if (got.sha256 === mine) {
        disk &&= got.disk === true;
        continue;
      }
      // Read again on both PCs before anything is said or done.
      const again = await sumRange(f.path, at, len);
      const got2 = await w.ask('/worker/carry-sum', { ...ask, file: k, from: at, length: len });
      if (again !== mine) shaky = true;
      if (int(got2.bytes) === f.bytes && got2.sha256 === again) {
        log.info('carry', `${f.name}: bytes ${at} to ${at + len} read differently once, the same when read again: carried on`);
        disk &&= got2.disk === true;
        continue;
      }
      // Only a caller that asks (onDiff) has the range looked at closer, before the copy there is set aside or let go.
      const since = Date.now();
      const sumThere = (x: Record<string, unknown>) => w.ask('/worker/carry-sum', { ...ask, file: k, ...x });
      const narrow = o.onDiff ? await narrowDiff(sumThere, f.path, at, len) : null;
      // Only a caller that asks (onWhich) has both whole files read again: a backup's failed copy is dropped anyway.
      const which = o.onWhich ? await readBoth(w, ask, f, k, step, o, before, bytes) : null;
      if (which) o.onWhich?.(which);
      if (narrow) {
        const later = await rereadLater({ readThere: async () => String((await sumThere({ from: at, length: len })).sha256), readHere: () => sumRange(f.path, at, len), there: [String(got.sha256), String(got2.sha256)], here: [mine, again], since, after: o.rereadAfter ?? diffTiming.rereadAfter, signal: o.signal });
        o.onDiff?.({ file: f.name, from: at, length: len, ...narrow, ...later, copy: o.where === 'memory' ? 'memory' : 'drive', side: 'there' });
      }
      if (which?.there?.kind !== 'match') await o.onBad?.(k);
      return `${f.name} differs from this PC's file (bytes ${at} to ${at + len})`;
    }
    if (!shaky) o.onWhole?.(k, whole.digest('hex'));
    before += f.bytes;
  }
  o.onDisk?.(disk);
  o.progress({ done: bytes, bytes });
  return null;
}

/**
 * Both whole files read once more, side by side (this PC's here, the other's by `whole` ranges), and held against
 * TOMLIN's list of published files. A PC that cannot say its whole SHA-256 gives `there: null`; this PC's file is still read.
 */
async function readBoth(w: Wire, ask: Record<string, unknown>, f: FileRef, k: number, step: number, o: { signal: AbortSignal; progress: (p: Progress) => void; published?: HashIndex }, before: number, bytes: number): Promise<SentVerdict> {
  const here = createHash('sha256');
  let there: string | null = null;
  let asking = true;
  for (let at = 0; at < f.bytes; at += step) {
    if (o.signal.aborted) throw new Error('Stopped.');
    o.progress({ done: before + at, bytes });
    const len = Math.min(step, f.bytes - at);
    const [, got] = await Promise.all([sumRange(f.path, at, len, here), asking ? w.ask('/worker/carry-sum', { ...ask, file: k, from: at, length: len, whole: true }).catch(() => null) : null]);
    if (!got) asking = false;
    else if (typeof got.whole === 'string' && /^[0-9a-f]{64}$/.test(got.whole)) there = got.whole;
  }
  const index = o.published ?? shippedHashes();
  return { file: f.name, here: checkPublished(index, { name: f.name, bytes: f.bytes, sha256: here.digest('hex') }), there: there ? checkPublished(index, { name: f.name, bytes: f.bytes, sha256: there }) : null };
}

/**
 * Checks a model this PC pulled from a PC that shares it: each file's size, then its SHA-256 in ranges of SUM_RANGE, hashed
 * on both PCs at once. Null when everything matches, else why not (nothing is changed on either PC). A PC that cannot
 * answer, or a dropped link, throws: the copy is then not proved.
 */
export async function verifyPulled(w: Wire, o: { kind: 'chat' | 'image'; model: string; paths: string[]; wrote?: string[]; progress: (p: Progress) => void; signal: AbortSignal; range?: number; onWhole?: (file: number, name: string, sha256: string) => void; onDisk?: (all: boolean) => void; onDiff?: (d: RangeDiff) => void; rereadAfter?: number }): Promise<string | null> {
  const step = Math.min(SUM_RANGE, o.range ?? SUM_RANGE);
  // Whether every range of the copy here was read back from its drive, not from memory (src/diskread.ts).
  let disk = true;
  const got = await w.ask('/worker/carry-files', { kind: o.kind, model: o.model });
  const files = (Array.isArray(got.files) ? got.files : []).map(f => ({ name: String((f as Record<string, unknown>).name ?? ''), bytes: int((f as Record<string, unknown>).bytes) }));
  if (!files.length || files.length !== o.paths.length) return 'that PC names other files for this model than were copied';
  const bytes = files.reduce((n, f) => n + f.bytes, 0);
  let before = 0;
  for (const [k, f] of files.entries()) {
    const have = await sizeOf(o.paths[k]);
    if (have !== f.bytes) return `${f.name} is ${have} bytes here and ${f.bytes} there`;
    // The copy here is read in order, range by range: its whole SHA-256 comes with it (src/hfhashes.ts).
    const whole = createHash('sha256');
    // A range read twice here with two answers: the whole SHA-256 fed the first read, so it is not said.
    let shaky = false;
    for (let at = 0; at < f.bytes; at += step) {
      if (o.signal.aborted) throw new Error('Stopped.');
      o.progress({ done: before + at, bytes });
      const len = Math.min(step, f.bytes - at);
      for (const p of o.paths) touchCheck(p);
      const [read, theirs] = await Promise.all([diskSumRange(o.paths[k], at, len, whole), w.ask('/worker/carry-sum', { kind: o.kind, model: o.model, source: true, file: k, from: at, length: len })]);
      const mine = read.sha256;
      if (int(theirs.bytes) !== f.bytes) return `${f.name} is ${int(theirs.bytes)} bytes there and ${f.bytes} here`;
      if (theirs.sha256 === mine) disk &&= read.disk;
      if (theirs.sha256 !== mine) {
        // Read again on both PCs before anything is said or done (as verifySent does): one slip of memory on either PC
        // must not cost a good file.
        const [read2, theirs2] = await Promise.all([diskSumRange(o.paths[k], at, len), w.ask('/worker/carry-sum', { kind: o.kind, model: o.model, source: true, file: k, from: at, length: len })]);
        const again = read2.sha256;
        if (again !== mine) shaky = true;
        if (int(theirs2.bytes) === f.bytes && theirs2.sha256 === again) {
          log.info('carry', `${f.name}: bytes ${at} to ${at + len} read differently once, the same when read again: carried on`);
          disk &&= read2.disk;
          continue;
        }
        // Only a caller that asks (onDiff) has the range looked at closer, before the file is cut back.
        if (o.onDiff) {
          const since = Date.now();
          const sumThere = (x: Record<string, unknown>) => w.ask('/worker/carry-sum', { kind: o.kind, model: o.model, source: true, file: k, ...x });
          const narrow = await narrowDiff(sumThere, o.paths[k], at, len);
          const later = await rereadLater({ readThere: async () => String((await sumThere({ from: at, length: len })).sha256), readHere: async () => (await diskSumRange(o.paths[k], at, len)).sha256, there: [String(theirs.sha256), String(theirs2.sha256)], here: [mine, again], since, after: o.rereadAfter ?? diffTiming.rereadAfter, signal: o.signal });
          for (const p of o.paths) touchCheck(p);
          o.onDiff({ file: f.name, from: at, length: len, ...narrow, ...later, copy: 'drive', side: 'here' });
        }
        // A file that was already whole here before this copy (not written by it) is never cut back: it is this PC's own.
        if (o.wrote && !o.wrote.includes(o.paths[k])) return `${f.name} differs from the file there (bytes ${at} to ${at + len}); the one here was already on this PC before this copy and was left as it is`;
        // Not used as it is: the file goes back to a part ending where the bad range starts, so the model is not listed
        // as here, and copying again carries on from that range instead of starting over.
        await setAside(o.paths[k], at);
        endCheck(o.paths[k]);
        return `${f.name} differs from the file it was copied from (bytes ${at} to ${at + len})`;
      }
    }
    if (!shaky) o.onWhole?.(k, f.name, whole.digest('hex'));
    before += f.bytes;
  }
  // Proved: listed from now (src/checking.ts).
  for (const p of o.paths) endCheck(p);
  o.onDisk?.(disk);
  o.progress({ done: bytes, bytes });
  return null;
}

/** Sends a restore point (a backup zip here) to a linked PC. */
export async function pushBackup(w: Wire, o: { file: string; name: string; progress: (p: Progress) => void; signal: AbortSignal }): Promise<void> {
  const bytes = await sizeOf(o.file);
  if (!bytes) throw new Error('the backup was not made.');
  for (let at = 0; at < bytes;) {
    if (o.signal.aborted) throw new Error('Stopped.');
    o.progress({ done: at, bytes });
    const r = await w.putPiece('/worker/backup-put', { name: o.name, bytes, from: at }, await readPiece(o.file, at));
    at = int(r.at);
    if (at < 0) throw new Error('that PC did not say how much it has.');
  }
  o.progress({ done: bytes, bytes });
}

/** Brings a restore point kept on a linked PC back into this PC's backups folder. */
export async function pullBackup(w: Wire, o: { name: string; bytes: number; dest: string; progress: (p: Progress) => void; signal: AbortSignal }): Promise<void> {
  const part = partOf(o.dest);
  for (let at = await startAt(part, o.bytes); at < o.bytes;) {
    if (o.signal.aborted) throw new Error('Stopped.');
    o.progress({ done: at, bytes: o.bytes });
    const piece = await w.getPiece('/worker/backup-get', { name: o.name, from: at });
    if (!piece.length) throw new Error('that PC sent an empty piece.');
    const r = await addPiece(part, at, piece);
    if ('error' in r) throw new Error(`the copy here changed while it came in (${r.error}). Press it again.`);
    at = r.at;
  }
  if (!(await finish(part, o.dest, o.bytes))) throw new Error('the restore point came in at the wrong size, so it was not used. Press it again.');
  o.progress({ done: o.bytes, bytes: o.bytes });
}

// ---- Copies running on the host, for its page ----

export interface Transfer {
  id: string;
  /** copy: a model from a linked PC; send: one of this PC's to a linked PC; move: one of this PC's to a linked PC, checked there, then removed here; backup: a restore point to it; bring: one back; update: this TOMLIN to it; pull: its TOMLIN taken into this PC; projects: the projects backed up to it; restore: brought back from it; fetch: a model that PC downloads itself; runner: the CUDA runner sent to it; linux: Linux updates for a stick; drive-install: a stick installing TOMLIN onto one of its PC's drives (done and bytes are then a fraction of 1). */
  kind: 'copy' | 'send' | 'move' | 'backup' | 'bring' | 'update' | 'pull' | 'projects' | 'restore' | 'fetch' | 'runner' | 'linux' | 'drive-install';
  what: string;
  pc: string;
  pcName: string;
  done: number;
  bytes: number;
  state: 'working' | 'done' | 'stopped' | 'failed';
  /** An update: the step it is on (comparing the files, sending them, starting the new version there, checking it answers); a runner: downloading it here first, or sending it. */
  stage?: 'compare' | 'send' | 'start' | 'check' | 'get';
  /** An install onto a drive: the step it is on, in words ("Step 4 of 9: Copy the system"). */
  step?: string;
  /** An update: what that PC is busy with while the new version waits to start there; a fetch: that it waits in that PC's downloads list. */
  wait?: string;
  /** Not begun yet: AT_ONCE others are running, and this one takes its turn after them. */
  queued?: boolean;
  /** That PC stopped answering part way: this waits for it to come back, then carries on from where that PC is (src/jobrun/comeback.ts). */
  away?: boolean;
  said: string;
  started: number;
  ended: number | null;
}

/** What a transfer runs: it says how far it is, hears Stop, and gives back what is said when it is done. */
export type TransferRun = (progress: (p: Partial<Pick<Transfer, 'done' | 'bytes' | 'stage' | 'step' | 'wait' | 'away'>>) => void, signal: AbortSignal) => Promise<string>;

/**
 * The copies this PC is making or made (every one still going, and the last 12 in all), one at a time per linked PC and
 * AT_ONCE at a time over all of them: the rest wait their turn, so an update or a model sent to many PCs at once does
 * not put them all on this PC's one network port and disk together.
 */
/**
 * A fault in this PC's link door as the linked PC that asked is told it: a full disk in plain words, another system
 * fault by its code only (its folder names stay here, in this PC's log), a message written for people as it is.
 */
export function doorFault(e: unknown): string {
  const x = e as NodeJS.ErrnoException;
  if (x?.code === 'ENOSPC' || x?.code === 'EDQUOT') return 'its disk is full, so what was sent could not be kept. Free some space on that PC, then press it again to carry on from where it stopped';
  // A folder on a drive that is not there now (models kept on D:, and D: is gone): said by its drive letter only.
  const root = x?.code === 'ENOENT' && typeof x.path === 'string' ? parse(x.path).root : '';
  if (root && /^[A-Za-z]:[\\/]$/.test(root) && !existsSync(root)) return `it keeps its models on ${root.slice(0, 2).toUpperCase()}, and that drive is not there now. Choose where its new models go (Storage, Keep new models here, for that PC), then press it again`;
  if (typeof x?.code === 'string' && /^E[A-Z]+$/.test(x.code)) return `a file there could not be used (${x.code}). The details are in its log`;
  return x?.message ?? String(e);
}

/**
 * How the linked-PC door answers a fault: a mistake in this PC's own code (a TypeError and the like) is this PC's fault,
 * said in plain words as 500, never as the other PC's mistake and never with its raw message; the rest as before.
 */
export function doorFaultAnswer(e: unknown): { status: number; error: string } {
  if (e instanceof TypeError || e instanceof RangeError || e instanceof ReferenceError) return { status: 500, error: 'Something went wrong on this PC; its log says what.' };
  return { status: 400, error: doorFault(e) };
}

/**
 * The Stop of the transfer a request is made for: each transfer runs inside it (Transfers.start), so a request to a linked
 * PC that has gone quiet part way ends the moment Stop is pressed, not when its own long wait runs out (src/jobrun/copies.ts).
 */
export const transferStop = new AsyncLocalStorage<AbortSignal>();

/**
 * The tidy-up a transfer sends after its Stop (the half-sent file dropped on that PC): it still goes, but given 15 seconds
 * at most, so a PC that went quiet never keeps a stopped transfer showing as working.
 */
export const afterStop = <T>(send: () => Promise<T>): Promise<T> => transferStop.run(AbortSignal.timeout(15_000), send);

export class Transfers {
  /** How many run at the same time. A model a linked PC downloads itself ('fetch') uses nothing here and is not counted. */
  static AT_ONCE = 4;
  private list: Transfer[] = [];
  private stops = new Map<string, AbortController>();
  private n = 0;
  private running = 0;
  private waiting: { job: Transfer; go: () => void }[] = [];

  /** `label`: a linked PC as the log names it (src/jobrun/copies.ts: src/pclog.ts pcLogId); its quoted name by default. */
  private label: (pc: string, pcName: string) => string;
  constructor(label: (pc: string, pcName: string) => string = (_pc, pcName) => `"${pcName}"`) {
    this.label = label;
  }

  /** This transfer's turn, when AT_ONCE others run: it comes when one of them ends. Refused when it is stopped first. */
  private turn(job: Transfer, signal: AbortSignal): Promise<void> {
    job.queued = true;
    return new Promise<void>((resolve, reject) => {
      const w = { job, go: () => { delete job.queued; resolve(); } };
      this.waiting.push(w);
      signal.addEventListener('abort', () => {
        const k = this.waiting.indexOf(w);
        if (k < 0) return; // its turn had come: the run itself hears the stop
        this.waiting.splice(k, 1);
        delete job.queued;
        reject(new Error('stopped'));
      }, { once: true });
    });
  }

  /** One that ran has ended: the next one waiting takes its place. */
  private free(): void {
    const next = this.waiting.shift();
    if (next) next.go();
    else this.running--;
  }

  view(): Transfer[] {
    return this.list.map(t => ({ ...t }));
  }

  /** What Stop leaves, said when it is pressed: a copy here carries on; a send was cleared on that PC. */
  static stopped(kind: Transfer['kind'], pcName: string): string {
    if (kind === 'send') return `Stopped. Nothing half-sent is left on "${pcName}": send it again (Copy file or Stream on demand) to start over.`;
    if (kind === 'move') return `Stopped. Nothing was removed from this PC, and nothing half-sent is left on "${pcName}": Move starts it again.`;
    if (kind === 'runner') return `Stopped. Nothing half-sent is left on "${pcName}", and what was downloaded here is kept: send it again to carry on.`;
    if (kind === 'backup' || kind === 'projects') return 'Stopped. Back up again when you are ready.';
    if (kind === 'update') return `Stopped. Nothing was changed on "${pcName}": it still runs its old version.`;
    if (kind === 'pull') return 'Stopped. Nothing was changed on this PC: it still runs its old version.';
    if (kind === 'fetch') return `Stopped on "${pcName}". Download it again when you are ready.`;
    if (kind === 'linux') return `Stopped. Nothing was installed on "${pcName}"; what was downloaded here is kept for the next try.`;
    if (kind === 'drive-install') return `No longer followed here. The install itself goes on on "${pcName}" (a drive half wiped would be of no use): its own screen says when it is done.`;
    return 'Stopped. Press it again to carry on from where it stopped.';
  }

  /** Starts one (returns at once); refused while that linked PC has one running. */
  start(t: Pick<Transfer, 'kind' | 'what' | 'pc' | 'pcName'>, run: TransferRun): Transfer | { error: string } {
    // A download that PC makes itself waits in its own downloads list: more than one may be followed at once.
    const busy = this.list.find(x => x.pc === t.pc && x.state === 'working' && !(t.kind === 'fetch' && x.kind === 'fetch'));
    if (busy) return { error: `"${t.pcName}" is busy with "${busy.what}" now. Wait for it, or stop it, then try again.` };
    const job: Transfer = { ...t, id: `t${++this.n}`, done: 0, bytes: 0, state: 'working', said: '', started: Date.now(), ended: null };
    const ac = new AbortController();
    this.stops.set(job.id, ac);
    // One still going is never dropped from the list (it could not be seen or stopped any more); finished ones age out.
    this.list = [job, ...this.list].filter((x, k) => x.state === 'working' || k < 12);
    const begin = () => transferStop.run(ac.signal, () => run(p => Object.assign(job, p), ac.signal));
    let held = false;
    let going: Promise<string>;
    if (t.kind === 'fetch') going = begin();
    else if (this.running < Transfers.AT_ONCE) {
      this.running++;
      held = true;
      going = begin();
    } else going = this.turn(job, ac.signal).then(() => { held = true; return begin(); });
    void going.then(said => {
      job.state = 'done';
      job.said = said;
      // A projects backup that went is said in the log too, so a gap (none since a given day) can be seen there.
      if (job.kind === 'projects') log.info('transfer', `projects backed up to ${this.label(job.pc, job.pcName)}: ${said}`);
    }, e => {
      job.state = ac.signal.aborted ? 'stopped' : 'failed';
      job.said = ac.signal.aborted ? Transfers.stopped(job.kind, job.pcName) : (e as Error).message;
      // Every failed transfer is said in the log (2 Dec 2026: a copy refused on 1 Dec left no line on either PC).
      if (!ac.signal.aborted) log.warn('transfer', `${job.kind} of "${job.what}" with ${this.label(job.pc, job.pcName)} failed at ${job.bytes ? Math.floor((job.done / job.bytes) * 100) : 0}%: ${job.said}`);
    }).finally(() => {
      job.ended = Date.now();
      delete job.away;
      this.stops.delete(job.id);
      if (held) this.free();
    });
    return job;
  }

  stop(id: string): boolean {
    const ac = this.stops.get(id);
    ac?.abort();
    return !!ac;
  }
}
