// TOMLIN's one thread held up: a timer due every second that comes late says for how long TOMLIN answered nobody (no
// page, no linked PC, not even "who are you"). Worker PC answered nothing for 40 minutes while it loaded a 144 GB model
// (1 Dec 2026), with nothing in its own log to say so; on 3 Dec the same load was timed from the admin PC: its port took
// the connection at once, and TOMLIN's plainest answer did not come within 20 s. This puts such stops in the log.
import { freemem } from 'node:os';
import { log } from './log.ts';

/** A stop this long or longer is counted. */
export const STALL_MS = 3000;
/** At most one line this often: the stops in between are told together. */
export const LINE_EVERY_MS = 60_000;

export interface Stalls {
  count: number;
  longest: number;
  total: number;
  /** When a line was last written (0: never). */
  saidAt: number;
  /**
   * In the longest stop: the processor time TOMLIN's own thread used, and the RAM free just after (unset: not read).
   * Busy through it means TOMLIN's own work held it; idle means it waited (a disk, the graphics driver, or the whole PC
   * paging): a 135 s stop on a linked PC came with its runner writing at a quarter of its speed.
   */
  cpuMs?: number;
  freeBytes?: number;
}

export const NO_STALLS: Stalls = { count: 0, longest: 0, total: 0, saidAt: 0 };

/** One tick, `late` ms after it was due, at `now`: the stops so far, and the line to write now (null: none yet). */
export function tick(s: Stalls, late: number, now: number, read: { cpuMs?: number; freeBytes?: number } = {}): { s: Stalls; line: string | null } {
  const longer = late >= STALL_MS && late > s.longest;
  const next = late >= STALL_MS ? { ...s, count: s.count + 1, longest: Math.max(s.longest, late), total: s.total + late, ...(longer ? { cpuMs: read.cpuMs, freeBytes: read.freeBytes } : {}) } : s;
  if (!next.count || now - next.saidAt < LINE_EVERY_MS) return { s: next, line: null };
  const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  // What the longest stop was: TOMLIN's own work (its thread busy most of it), or a wait on something else.
  const busy = next.cpuMs === undefined ? '' : next.cpuMs >= 0.5 * next.longest ? ` TOMLIN's own work used ${secs(next.cpuMs)} of processor time in it.` : ` TOMLIN itself was waiting (${secs(next.cpuMs)} of processor time): on the disk, the graphics driver, or the whole PC.`;
  const ram = next.freeBytes === undefined ? '' : ` ${(next.freeBytes / 2 ** 30).toFixed(1)} GB of RAM was free just after.`;
  const line = next.count === 1
    ? `TOMLIN answered nobody for ${secs(next.longest)}: something on its one thread held it up (a slow disk is the usual cause).${busy}${ram}`
    : `TOMLIN answered nobody ${next.count} times since the last such line, ${secs(next.total)} in all, the longest ${secs(next.longest)}: something on its one thread held it up (a slow disk is the usual cause).${busy}${ram}`;
  return { s: { ...NO_STALLS, saidAt: now }, line };
}

/** Starts the watch (once, at start). */
export function watchLoop(): void {
  let s = NO_STALLS;
  let due = Date.now() + 1000;
  let cpu = process.cpuUsage();
  setInterval(() => {
    const now = Date.now();
    const used = process.cpuUsage(cpu);
    cpu = process.cpuUsage();
    const late = now - due;
    const got = tick(s, late, now, late >= STALL_MS ? { cpuMs: (used.user + used.system) / 1000, freeBytes: freemem() } : {});
    s = got.s;
    if (got.line) log.warn('slow', got.line);
    due = now + 1000;
  }, 1000).unref();
}
