// TOMLIN's one thread held up: a timer due every second that comes late says for how long TOMLIN answered nobody (no
// page, no linked PC, not even "who are you"). Worker PC answered nothing for 40 minutes while it loaded a 144 GB model
// (1 Dec 2026), with nothing in its own log to say so; on 3 Dec the same load was timed from the admin PC: its port took
// the connection at once, and TOMLIN's plainest answer did not come within 20 s. This puts such stops in the log.
// Each line also names the last step started on the thread before the stop (a request, a timer by the line that set
// it, or a step of a model's start noted with step()), so the next stop names its own cause.
import { ChildProcess } from 'node:child_process';
import { Server, type IncomingMessage } from 'node:http';
import { freemem } from 'node:os';
import { performance } from 'node:perf_hooks';
import { log } from './log.ts';

/** The timers as Node gives them, for the watch's own tick (a named one would note itself every second). */
const plainInterval = globalThis.setInterval;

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
  /** In the longest stop: the page faults TOMLIN took (on Windows soft ones too; many: the PC was paging TOMLIN's memory). */
  faults?: number;
  /** In the longest stop: the last step started before it, and how long before it began. */
  step?: string;
  stepLeadMs?: number;
}

/** What was read for one late tick (only for a stop). */
export interface StallRead {
  cpuMs?: number;
  freeBytes?: number;
  faults?: number;
  step?: string;
  stepLeadMs?: number;
}

export const NO_STALLS: Stalls = { count: 0, longest: 0, total: 0, saidAt: 0 };

/** This many page faults in one stop or more: the line says the PC was paging. */
export const MANY_FAULTS = 10_000;

/** One tick, `late` ms after it was due, at `now`: the stops so far, and the line to write now (null: none yet). */
export function tick(s: Stalls, late: number, now: number, read: StallRead = {}): { s: Stalls; line: string | null } {
  const longer = late >= STALL_MS && late > s.longest;
  const next = late >= STALL_MS ? { ...s, count: s.count + 1, longest: Math.max(s.longest, late), total: s.total + late, ...(longer ? { cpuMs: read.cpuMs, freeBytes: read.freeBytes, faults: read.faults, step: read.step, stepLeadMs: read.stepLeadMs } : {}) } : s;
  if (!next.count || now - next.saidAt < LINE_EVERY_MS) return { s: next, line: null };
  const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  // What the longest stop was: TOMLIN's own work (its thread busy most of it), or a wait on something else.
  const busy = next.cpuMs === undefined ? '' : next.cpuMs >= 0.5 * next.longest ? ` TOMLIN's own work used ${secs(next.cpuMs)} of processor time in it.` : ` TOMLIN itself was waiting (${secs(next.cpuMs)} of processor time): on the disk, the graphics driver, or the whole PC.`;
  const ram = next.freeBytes === undefined ? '' : ` ${(next.freeBytes / 2 ** 30).toFixed(1)} GB of RAM was free just after.`;
  const faults = next.faults === undefined ? '' : ` ${next.faults.toLocaleString('en-GB')} page faults in it${next.faults >= MANY_FAULTS ? " (many: the PC was short of RAM and was paging TOMLIN's own memory)" : ''}.`;
  const last = next.step ? ` The last step started before it: ${next.step} (${secs(Math.max(0, next.stepLeadMs ?? 0))} before it began).` : next.cpuMs !== undefined ? ' No step was noted before it.' : '';
  const line = next.count === 1
    ? `TOMLIN answered nobody for ${secs(next.longest)}: something on its one thread held it up (a slow disk is the usual cause).${busy}${ram}${faults}${last}`
    : `TOMLIN answered nobody ${next.count} times since the last such line, ${secs(next.total)} in all, the longest ${secs(next.longest)}: something on its one thread held it up (a slow disk is the usual cause).${busy}${ram}${faults}${last}`;
  return { s: { ...NO_STALLS, saidAt: now }, line };
}

// ---- The steps started on the thread ----

/** How many of the last steps are kept. */
const STEPS_KEPT = 32;
/** A step started this soon after the stop was due still counts as before it (timers due together run in turn). */
const STEP_SLACK_MS = 100;
/** The last steps started, oldest first. */
let steps: { what: string; at: number }[] = [];

/** Notes that `what` starts now on TOMLIN's one thread: a stop then names the last step started before it. Cheap. */
export function step(what: string, now = Date.now()): void {
  steps.push({ what: what.slice(0, 200), at: now });
  if (steps.length > STEPS_KEPT) steps = steps.slice(-STEPS_KEPT);
}

/** The last step started by `began` (when a stop began), else none. */
export function stepBefore(began: number): { what: string; at: number } | null {
  for (let i = steps.length - 1; i >= 0; i--) if (steps[i].at <= began + STEP_SLACK_MS) return steps[i];
  return null;
}

/** Forgets the steps (for tests). */
export function clearSteps(): void {
  steps = [];
}

/** Where a timer was set: "src/x.ts:12" from the stack, the frames in this file left out. */
function setAt(): string {
  const lines = (new Error().stack ?? '').split('\n').slice(1);
  for (const l of lines) {
    if (/loopwatch\.ts/.test(l)) continue;
    const m = /[\\/](src[\\/][^:()]+):(\d+):\d+/.exec(l) ?? /([^\\/:()]+\.[cm]?[jt]s):(\d+):\d+/.exec(l);
    if (m) return `${m[1].replace(/\\/g, '/')}:${m[2]}`;
  }
  return 'unknown place';
}

let named = false;

/**
 * Names the steps: every request a server of TOMLIN's takes, by its path, every program it starts, and the timers: every repeating timer, and every one-off timer of a second or more, is noted as a step each time it
 * runs, by the line that set it ("timer set at src/x.ts:12"). Shorter one-off timers are left as they are (they are
 * many, and a stack read each would cost). Once, at the start.
 */
export function nameTimers(): void {
  if (named) return;
  named = true;
  const g = globalThis as unknown as Record<string, unknown>;
  const wrap = (name: 'setInterval' | 'setTimeout', minMs: number) => {
    const orig = g[name] as (fn: unknown, ms?: number, ...args: unknown[]) => unknown;
    const wrapped = function (this: unknown, fn: unknown, ms?: number, ...args: unknown[]) {
      if (typeof fn !== 'function' || !(Number(ms) >= minMs)) return orig.call(this, fn, ms, ...args);
      const what = `${name === 'setInterval' ? 'a timer' : 'a one-off timer'} set at ${setAt()}`;
      const f = fn as (...a: unknown[]) => unknown;
      return orig.call(this, function (this: unknown, ...a: unknown[]) {
        step(what);
        return f.apply(this, a);
      }, ms, ...args);
    };
    // util.promisify(setTimeout) and the like keep working: the symbol-keyed parts are carried over.
    for (const k of Object.getOwnPropertySymbols(orig)) Object.defineProperty(wrapped, k, Object.getOwnPropertyDescriptor(orig, k)!);
    g[name] = wrapped;
  };
  wrap('setInterval', 0);
  wrap('setTimeout', 1000);
  // Every request any of TOMLIN's servers takes (its page's, and a linked PC's) is a step too, named by its path.
  const emit = Server.prototype.emit as (this: Server, ev: string | symbol, ...a: unknown[]) => boolean;
  Server.prototype.emit = function (this: Server, ev: string | symbol, ...a: unknown[]) {
    if (ev === 'request') {
      const req = a[0] as IncomingMessage | undefined;
      step(`${req?.method ?? '?'} ${pathWords(req?.url)}`);
    }
    return emit.call(this, ev, ...a);
  } as typeof Server.prototype.emit;
  // Every program started from this thread is a step too: Windows makes the process while the thread that asked waits
  // (spawn, execFile and exec all come here), so a start held up by an antivirus or a busy PC is named by its program.
  const proto = ChildProcess.prototype as unknown as { spawn: (this: ChildProcess, o: { file?: string }) => unknown };
  const spawn = proto.spawn;
  proto.spawn = function (this: ChildProcess, o: { file?: string }) {
    step(`a program started: ${programWords(o?.file)}`);
    return spawn.call(this, o);
  };
}

/** A program for a step: its file's name only (no folder, which may hold a user's name), at most 60 characters. */
export function programWords(file: string | undefined): string {
  return (file ?? '?').split(/[\\/]/).pop()!.slice(0, 60) || '?';
}

/** A request's path for a step: no query, at most four parts of 60 characters; a preview's file is not named. */
export function pathWords(url: string | undefined): string {
  const path = (url ?? '/').split('?')[0];
  if (path.startsWith('/preview/')) return '/preview/...';
  const parts = path.split('/').slice(1);
  return `/${parts.slice(0, 4).map(x => x.slice(0, 60)).join('/')}${parts.length > 4 ? '/...' : ''}`;
}

/** Starts the watch (once, at start). */
export function watchLoop(): void {
  nameTimers();
  let s = NO_STALLS;
  let due = Date.now() + 1000;
  let cpu = process.cpuUsage();
  let faults = pageFaults();
  plainInterval(() => {
    const now = Date.now();
    const used = process.cpuUsage(cpu);
    cpu = process.cpuUsage();
    const f = pageFaults();
    const late = now - due;
    let read: StallRead = {};
    if (late >= STALL_MS) {
      const last = stepBefore(due);
      read = { cpuMs: (used.user + used.system) / 1000, freeBytes: freemem(), faults: f === null || faults === null ? undefined : Math.max(0, f - faults), ...(last ? { step: last.what, stepLeadMs: due - last.at } : {}) };
    }
    faults = f;
    const got = tick(s, late, now, read);
    s = got.s;
    if (got.line) log.warn('slow', got.line);
    due = now + 1000;
  }, 1000).unref();
}

/** The page faults TOMLIN has taken so far (null: not read on this system). */
function pageFaults(): number | null {
  try {
    return process.resourceUsage().majorPageFault;
  } catch {
    return null;
  }
}

// ---- The wait for the thread, while Max mode relays (review C5) ----

/** How often the wait is sampled while it is on. */
export const LAG_EVERY_MS = 100;

/**
 * The wait for TOMLIN's one thread, sampled LAG_EVERY_MS apart while something asks for it (the Max relay): from a timer
 * firing to the end of that turn of the event loop, so a frame that arrived then waited about as long. perf_hooks'
 * monitorEventLoopDelay reads Windows' 15.6 ms timer tick on an idle PC (16 ms in the middle, 42 ms at 99%), so it would
 * hide the waits that matter here. Counted in 0.05 ms steps up to 200 ms; a sample costs a clock read and an increment.
 */
export class LoopLag {
  static readonly STEP_MS = 0.05;
  static readonly STEPS = 4000;
  private counts = new Uint32Array(LoopLag.STEPS + 1);
  private users = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  n = 0;
  max = 0;
  /** One sample (ms): what the timer measures, or a test. */
  add(ms: number): void {
    this.counts[Math.min(LoopLag.STEPS, Math.floor(ms / LoopLag.STEP_MS))]++;
    this.n++;
    if (ms > this.max) this.max = ms;
  }
  /** Sampling on for one more user; the function returned takes it off again (once), and the last one off stops it. */
  on(): () => void {
    this.users++;
    this.timer ??= plainInterval(() => {
      const t = performance.now();
      setImmediate(() => this.add(performance.now() - t));
    }, LAG_EVERY_MS).unref();
    let done = false;
    return () => {
      if (done) return;
      done = true;
      if (--this.users > 0 || !this.timer) return;
      clearInterval(this.timer);
      this.timer = null;
    };
  }
  /** The middle wait, the one 99% stay under, and the longest (ms) since the last take, then starts again; null with none. */
  take(): { samples: number; p50: number; p99: number; max: number } | null {
    if (!this.n) return null;
    const at = (q: number) => {
      const want = Math.ceil(q * this.n);
      let seen = 0;
      for (let i = 0; i < this.counts.length; i++) if ((seen += this.counts[i]) >= want) return Math.min(this.max, (i + 1) * LoopLag.STEP_MS);
      return this.max;
    };
    const out = { samples: this.n, p50: at(0.5), p99: at(0.99), max: this.max };
    this.counts.fill(0);
    this.n = 0;
    this.max = 0;
    return out;
  }
}

/** The one sampler, for the Max relay. */
export const loopLag = new LoopLag();
