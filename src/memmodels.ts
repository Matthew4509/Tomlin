// Models held in memory on a node ("Stream on demand"): a chat model sent there is written to a folder that lives in
// RAM (a tmpfs), not to its drive. Nothing is written to a Bootable USB stick, the model is gone at power-off, and it
// is copied again when next needed. The other way, "Copy file", writes it to the node's models folder as before.
// Only Linux has such a folder for the plain user; a Windows PC does not say MEMORY_CAN and is not offered the choice.
import { accessSync, constants, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { chatNeed } from './calc.ts';

const GB = (n: number) => `${(n / 2 ** 30).toFixed(n >= 10 * 2 ** 30 ? 0 : 1)} GB`;

/** In a node's hello `can`: it keeps a model sent with where: 'memory' in RAM. */
export const MEMORY_CAN = 'carry-memory';
/** In a node's hello `can`: it also keeps a PICTURE model (all its files) sent with where: 'memory' in RAM. An older TOMLIN says MEMORY_CAN only. */
export const PICTURE_MEMORY_CAN = 'carry-memory-image';

/** The folder the stick's start script mounts for it (tools/usbnode/start.sh setup: a tmpfs of most of the RAM). */
export const MOUNTED = '/run/tomlin-node/models';
/** Every Linux has this one, writable by anyone, half the RAM by default. */
export const SHM = '/dev/shm';
/** Where a live (stick) system has its medium: a node installed onto a drive has none. */
export const LIVE_MEDIUM = '/run/live/medium';

const isDir = (dir: string): boolean => {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
};
const writable = (dir: string): boolean => {
  try {
    accessSync(dir, constants.W_OK | constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * The folder in RAM this PC keeps streamed models in, made when it is not there; null when it has none (Windows, or
 * nothing writable). TOMLIN_MEMORY_MODELS names one outright (tests, or an owner's own tmpfs). Else the folder the
 * stick's start script mounted, else one inside /dev/shm.
 */
export function memoryDir(o: { platform?: string; env?: Record<string, string | undefined>; isDir?: (dir: string) => boolean; writable?: (dir: string) => boolean; make?: (dir: string) => void } = {}): string | null {
  // A node installed onto its own drive from a stick (TOMLIN_USB_NODE set, but no live system under it) keeps models on
  // that drive: held in RAM they took what it could lend, and were sent again at each start for nothing.
  const envNow = o.env ?? process.env;
  if ((o.platform ?? process.platform) === 'linux' && envNow.TOMLIN_USB_NODE && !(envNow.TOMLIN_MEMORY_MODELS ?? '').trim() && !(o.isDir ?? isDir)(LIVE_MEDIUM)) return null;
  const env = o.env ?? process.env;
  const dirThere = o.isDir ?? isDir;
  const canWrite = o.writable ?? writable;
  const make = o.make ?? ((dir: string) => void mkdirSync(dir, { recursive: true, mode: 0o700 }));
  const use = (dir: string): string | null => {
    try {
      if (!dirThere(dir)) make(dir);
    } catch {
      return null;
    }
    return canWrite(dir) ? dir : null;
  };
  const named = (env.TOMLIN_MEMORY_MODELS ?? '').trim();
  if (named) return use(named);
  if ((o.platform ?? process.platform) !== 'linux') return null;
  if (dirThere(MOUNTED) && canWrite(MOUNTED)) return MOUNTED;
  return dirThere(SHM) && canWrite(SHM) ? use(join(SHM, 'tomlin-models')) : null;
}

/**
 * A linked PC as the choice needs it: what it understands, the room in its memory folder (null: not said), and its
 * memory as its hello says (RAM in use and in all, and the models loaded there now).
 */
export interface StreamPc {
  name: string;
  can: string[];
  memModels?: { total: number; free: number } | null;
  /** As the hello sends it: { ram: { total, used }, held: [{ ram }] } (read with care, an older TOMLIN sends less). */
  memory?: unknown;
}

/** The leeway a node's own load check allows over what is free when nothing else is loaded (src/runners.ts place). */
const LOAD_LEEWAY = 2 * 2 ** 30;

/** Why a model cannot be streamed into a linked PC's memory at all ('' when it can). */
export function streamWhy(pc: StreamPc): string {
  if (!pc.can.includes(MEMORY_CAN)) return `"${pc.name}" cannot hold a model in memory: a Bootable USB or Linux node with a newer TOMLIN can`;
  return '';
}

/** Why a PICTURE model cannot be streamed into that PC's memory ('' when it can): as streamWhy, and it must know picture models too. */
export function pictureStreamWhy(pc: StreamPc): string {
  const why = streamWhy(pc);
  if (why) return why;
  if (!pc.can.includes(PICTURE_MEMORY_CAN)) return `"${pc.name}" runs a TOMLIN that cannot hold a picture model in memory: update it there first`;
  return '';
}

/**
 * Why `bytes` of model cannot be streamed into that PC's memory now ('' when they can, or it is not known): no room in
 * its memory folder with `spare` kept free, or no room to run it once there. The second is the node's own load check
 * ahead of time: the file is read where it lies in RAM (no second copy), so the RAM free before the stream must hold
 * the model loaded with its context (calc.ts chatNeed), the models loaded there now counted as let go. Without it a
 * stick took GLM-4.7-Flash (17.5 GB) into its memory and then refused to run it, needing 19.6 GB (1 Dec, 2.2.18).
 */
export function streamRoomWhy(pc: StreamPc, bytes: number, spare: number, kind: 'chat' | 'image' = 'chat'): string {
  const free = pc.memModels?.free;
  if (free !== undefined && free !== null && bytes + spare > free) return `"${pc.name}" has ${GB(free)} of memory free for models, and it needs ${GB(bytes)} with ${GB(spare)} kept free besides`;
  // A picture model is read where it lies: its files in the memory folder are all it needs (no chat context to add).
  if (kind === 'image') return '';
  const mem = (pc.memory && typeof pc.memory === 'object' ? pc.memory : {}) as { ram?: { total?: unknown; used?: unknown } | null; held?: unknown };
  const ram = { total: Number(mem.ram?.total), used: Number(mem.ram?.used) };
  if (!(ram.total > 0) || !Number.isFinite(ram.used)) return '';
  const loaded = (Array.isArray(mem.held) ? mem.held : []).reduce((n: number, h: { ram?: unknown } | null) => n + (Number(h?.ram) > 0 ? Number(h!.ram) : 0), 0);
  const room = Math.max(0, ram.total - ram.used) + loaded;
  const need = chatNeed(bytes);
  if (need <= room + LOAD_LEEWAY) return '';
  return `"${pc.name}" could hold it in memory but not run it: loaded with its context it needs about ${GB(need)} of RAM, and ${GB(room)} is free there besides its own system${loaded ? ' (counting the models loaded there now as let go)' : ''}`;
}

/** The two ways a model is put on a node, in the page's words. */
export const WHERE_WORDS = { drive: 'Copy file', memory: 'Stream on demand' } as const;
export type Where = keyof typeof WHERE_WORDS;
export const whereOf = (v: unknown): Where => (v === 'memory' ? 'memory' : 'drive');

/**
 * The memory counted as free for a chat model, beyond the PC's free RAM: `own`, what the model that makes way holds
 * (the model itself when `selfLoaded`), and `inRam`, its file already held in the memory folder, read where it is. When
 * the model itself is loaded its process may already count that file, so the larger of the two counts, never both.
 */
export const freeCredit = (own: number, inRam: number, selfLoaded: boolean): number => (selfLoaded ? Math.max(own, inRam) : own + inRam);
