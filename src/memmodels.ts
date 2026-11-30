// Models held in memory on a node ("Stream on demand"): a chat model sent there is written to a folder that lives in
// RAM (a tmpfs), not to its drive. Nothing is written to a Bootable USB stick, the model is gone at power-off, and it
// is copied again when next needed. The other way, "Copy file", writes it to the node's models folder as before.
// Only Linux has such a folder for the plain user; a Windows PC does not say MEMORY_CAN and is not offered the choice.
import { accessSync, constants, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const GB = (n: number) => `${(n / 2 ** 30).toFixed(n >= 10 * 2 ** 30 ? 0 : 1)} GB`;

/** In a node's hello `can`: it keeps a model sent with where: 'memory' in RAM. */
export const MEMORY_CAN = 'carry-memory';

/** The folder the stick's start script mounts for it (tools/usbnode/start.sh setup: a tmpfs of most of the RAM). */
export const MOUNTED = '/run/tomlin-node/models';
/** Every Linux has this one, writable by anyone, half the RAM by default. */
export const SHM = '/dev/shm';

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

/** A linked PC as the choice needs it: what it understands, and the room in its memory folder (null: not said). */
export interface StreamPc {
  name: string;
  can: string[];
  memModels?: { total: number; free: number } | null;
}

/** Why a model cannot be streamed into a linked PC's memory at all ('' when it can). */
export function streamWhy(pc: StreamPc): string {
  if (!pc.can.includes(MEMORY_CAN)) return `"${pc.name}" cannot hold a model in memory: a Bootable USB or Linux node with a newer TOMLIN can`;
  return '';
}

/** Why `bytes` of model do not fit that PC's memory folder now, with `spare` kept free ('' when they fit, or it is not known). */
export function streamRoomWhy(pc: StreamPc, bytes: number, spare: number): string {
  const free = pc.memModels?.free;
  if (free === undefined || bytes + spare <= free) return '';
  return `"${pc.name}" has ${GB(free)} of memory free for models, and it needs ${GB(bytes)} with ${GB(spare)} kept free besides`;
}

/** The two ways a model is put on a node, in the page's words. */
export const WHERE_WORDS = { drive: 'Copy file', memory: 'Stream on demand' } as const;
export type Where = keyof typeof WHERE_WORDS;
export const whereOf = (v: unknown): Where => (v === 'memory' ? 'memory' : 'drive');
