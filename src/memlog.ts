// What the memory in use is, on Linux (a Bootable USB stick, a Linux node), as one line in the log: at the start and
// after each model load. A stick with nothing loaded showed about 7 GB in use of 23 GB (1 Dec 2026, 2.2.18), where a
// Debian live "standard" system with no desktop should need well under 1 GB; this line says where it goes. TOMLIN
// counts as in use everything but MemAvailable (Node's freemem), so file cache Linux can give back is not in it.
import { readdir, readFile, statfs } from 'node:fs/promises';
import { platform } from 'node:os';

import { GB, gbText as gb } from './bytes.ts';

/** The lines of /proc/meminfo TOMLIN reads, in bytes (0 when a line is missing). */
export interface MemFacts {
  total: number;
  free: number;
  available: number;
  cached: number;
  buffers: number;
  shmem: number;
  anon: number;
  slabKept: number;
  kernelStack: number;
  pageTables: number;
  swapTotal: number;
  swapFree: number;
}

/** /proc/meminfo read into bytes. */
export function parseMeminfo(text: string): MemFacts {
  const kb = (key: string) => {
    const m = new RegExp(`^${key}:\\s+(\\d+)\\s*kB`, 'm').exec(text);
    return m ? Number(m[1]) * 1024 : 0;
  };
  return {
    total: kb('MemTotal'),
    free: kb('MemFree'),
    available: kb('MemAvailable'),
    cached: kb('Cached'),
    buffers: kb('Buffers'),
    shmem: kb('Shmem'),
    anon: kb('AnonPages'),
    slabKept: kb('SUnreclaim'),
    kernelStack: kb('KernelStack'),
    pageTables: kb('PageTables'),
    swapTotal: kb('SwapTotal'),
    swapFree: kb('SwapFree'),
  };
}

/** The tmpfs mounts in /proc/mounts (folders that live in RAM). */
export function tmpfsMounts(mounts: string): string[] {
  const out: string[] = [];
  for (const line of mounts.split('\n')) {
    const [, dir, type] = line.split(' ');
    if (type === 'tmpfs' && dir && !out.includes(dir)) out.push(dir.replace(/\\040/g, ' '));
  }
  return out;
}

/**
 * The line: in use as TOMLIN counts it, then what it is made of: folders held in RAM (tmpfs, the biggest named),
 * programs' own memory, the kernel's, and what is left; the largest programs; the file cache (given back when needed)
 * and swap. `folders`: each tmpfs and what it holds; `top`: the largest programs by their own memory (RssAnon).
 */
export function memLine(m: MemFacts, folders: { dir: string; used: number }[], top: { name: string; rss: number }[]): string {
  const used = Math.max(0, m.total - m.available);
  const kernel = m.slabKept + m.kernelStack + m.pageTables;
  const rest = Math.max(0, used - m.shmem - m.anon - kernel);
  const big = folders.filter(f => f.used >= 0.05 * GB).sort((a, b) => b.used - a.used).slice(0, 5);
  const progs = top.filter(p => p.rss >= 0.05 * GB).slice(0, 5);
  return [
    `Memory: ${gb(used)} in use of ${gb(m.total)} (all but what Linux calls available).`,
    `Of that: folders held in RAM ${gb(m.shmem)}${big.length ? ` (${big.map(f => `${f.dir} ${gb(f.used)}`).join(', ')})` : ''};`,
    `programs ${gb(m.anon)}${progs.length ? ` (largest: ${progs.map(p => `${p.name} ${gb(p.rss)}`).join(', ')})` : ''};`,
    `the kernel ${gb(kernel)}; other ${gb(rest)}.`,
    `File cache ${gb(m.cached - m.shmem > 0 ? m.cached - m.shmem : 0)} (given back when needed); swap ${m.swapTotal ? `${gb(m.swapTotal - m.swapFree)} used of ${gb(m.swapTotal)}` : 'none'}.`,
  ].join(' ');
}

/**
 * One program's line from its /proc/<pid>/status: its name and its own memory (RssAnon, what the "programs" total,
 * AnonPages, is made of; a mapped model file is file cache and not in it). VmRSS when the kernel gives no RssAnon.
 * TOMLIN's own process (`self`) is named TOMLIN: Node names its main thread MainThread. Null when it holds nothing.
 */
export function programOf(status: string, pid: number, self: number = process.pid): { name: string; rss: number } | null {
  const name = pid === self ? 'TOMLIN' : /^Name:\s+(.+)$/m.exec(status)?.[1]?.trim() ?? '';
  const kb = (key: string) => {
    const m = new RegExp(`^${key}:\\s+(\\d+)\\s*kB`, 'm').exec(status);
    return m ? Number(m[1]) * 1024 : null;
  };
  const rss = kb('RssAnon') ?? kb('VmRSS') ?? 0;
  return name && rss ? { name, rss } : null;
}

/** Programs added up by name (several node or bash processes are one line), largest first. */
export function byProgram(all: ({ name: string; rss: number } | null)[]): { name: string; rss: number }[] {
  const byName = new Map<string, number>();
  for (const p of all) if (p) byName.set(p.name, (byName.get(p.name) ?? 0) + p.rss);
  return [...byName].map(([name, rss]) => ({ name, rss })).sort((a, b) => b.rss - a.rss);
}

/** The largest programs by their own memory, from /proc/<pid>/status (one unreadable is left out). */
async function largestPrograms(): Promise<{ name: string; rss: number }[]> {
  const pids = (await readdir('/proc')).filter(n => /^\d+$/.test(n));
  return byProgram(await Promise.all(pids.map(async pid => {
    try {
      return programOf(await readFile(`/proc/${pid}/status`, 'utf8'), Number(pid));
    } catch {
      return null;
    }
  })));
}

/** Where the stick's start script says what it keeps over a power-off (tools/usbnode/start.sh keep_own). */
export const KEPT_AS = '/run/tomlin-node/persistence';

/**
 * What a Bootable USB stick keeps over a power-off, in words for the log, from what its start script wrote: `live`
 * (Debian's live system keeps everything: a persistent partition), `file` (TOMLIN's own folder in the persistence file),
 * `none`; null when there is nothing to say (not a stick, or a script from before 2.2.20).
 */
export function keptWords(said: string | null): string | null {
  const s = (said ?? '').trim();
  if (s === 'live') return 'Persistence: on. Everything written to this stick is kept over a power-off (its persistent partition).';
  if (s === 'file') return 'Persistence: TOMLIN\'s own folder is kept in the stick\'s persistence file (links, updates, its data, models copied to the stick up to about 4 GB, and copies of the packages and NVIDIA\'s driver it put in, put back at each start). Linux updates are not kept; a stick made in Rufus with a persistent partition keeps those too.';
  if (s === 'none') return 'Persistence: none. Everything written to this stick, models copied to it among it, is held in its RAM and lost at power-off. Mint the stick again, or make it in Rufus with a persistent partition.';
  return null;
}

/** keptWords for this PC now; null off Linux or with nothing written. Never throws. */
export async function keptNow(): Promise<string | null> {
  if (platform() !== 'linux') return null;
  return keptWords(await readFile(KEPT_AS, 'utf8').catch(() => null));
}

/** The line, read now; null off Linux or when /proc cannot be read. Never throws. */
export async function memBreakdown(): Promise<string | null> {
  if (platform() !== 'linux') return null;
  try {
    const m = parseMeminfo(await readFile('/proc/meminfo', 'utf8'));
    const dirs = tmpfsMounts(await readFile('/proc/mounts', 'utf8'));
    const folders = (await Promise.all(dirs.map(async dir => {
      try {
        const s = await statfs(dir);
        return { dir, used: (s.blocks - s.bfree) * s.bsize };
      } catch {
        return null;
      }
    }))).filter((f): f is { dir: string; used: number } => !!f);
    return memLine(m, folders, await largestPrograms().catch(() => []));
  } catch {
    return null;
  }
}
