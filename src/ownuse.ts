// What TOMLIN itself is using on this PC, for a node's lock screen ("TOMLIN is using: CPU 38% · GPU 72%"): the
// processor time of TOMLIN and of the runners it started (chat models, the picture model), against all the PC's
// logical processors; the graphics card's part comes from the sampler's engine readings (src/hardware.ts engineBusy,
// "models"). Read only while someone looks (the lock screen asks every 4 s), at most every 3 s.
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';

/** Processor time used so far by each process asked for, in milliseconds (a process gone is left out). */
export type CpuTimes = (pids: number[]) => Promise<Map<number, number>>;

/** Windows: Get-Process's total processor time. Linux: utime + stime from /proc/<pid>/stat (in clock ticks, 100 a second). */
export function cpuTimesReader(os: string = process.platform): CpuTimes | null {
  if (os === 'win32') {
    return pids => new Promise(done => {
      const list = pids.filter(p => Number.isSafeInteger(p) && p > 0).join(',');
      if (!list) return done(new Map());
      const cmd = `Get-Process -Id ${list} -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id) $([int64]$_.TotalProcessorTime.TotalMilliseconds)" }`;
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, timeout: 8000 }, (err, out) => done(err ? new Map() : parseTimes(String(out))));
    });
  }
  if (os === 'linux') {
    return async pids => {
      const out = new Map<number, number>();
      for (const pid of pids) {
        const ms = await readFile(`/proc/${pid}/stat`, 'utf8').then(statMs, () => null);
        if (ms !== null) out.set(pid, ms);
      }
      return out;
    };
  }
  return null;
}

/** "1234 5678" lines (pid, milliseconds) as a map. */
export function parseTimes(text: string): Map<number, number> {
  const out = new Map<number, number>();
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(line);
    if (m) out.set(Number(m[1]), Number(m[2]));
  }
  return out;
}

/** utime + stime of a /proc/<pid>/stat line, in milliseconds (the name in brackets may hold spaces). */
export function statMs(stat: string): number | null {
  const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const utime = Number(rest[11]);
  const stime = Number(rest[12]);
  return Number.isFinite(utime) && Number.isFinite(stime) ? (utime + stime) * 10 : null;
}

/**
 * The share of the whole PC's processors used between two readings, 0-100: processor time added by the processes in
 * both readings (one that started or ended between them is not counted), over the time between them times the logical
 * processors. Null when there is nothing to compare.
 */
export function cpuPercent(before: Map<number, number>, after: Map<number, number>, wallMs: number, threads: number): number | null {
  if (wallMs <= 0 || threads <= 0) return null;
  let used = 0;
  let both = 0;
  for (const [pid, ms] of after) {
    const was = before.get(pid);
    if (was === undefined || ms < was) continue;
    used += ms - was;
    both++;
  }
  return both ? Math.min(100, Math.max(0, Math.round((used / (wallMs * threads)) * 100))) : null;
}

/** TOMLIN's processor use, read in the background while asked for; the last figure is given at once. */
export class OwnCpu {
  private last: { at: number; times: Map<number, number> } | null = null;
  private percent: number | null = null;
  private reading = false;
  private readonly read: CpuTimes | null;
  private readonly threads: number;
  private readonly now: () => number;
  constructor(read: CpuTimes | null = cpuTimesReader(), threads = availableParallelism(), now = () => Date.now()) {
    this.read = read;
    this.threads = threads;
    this.now = now;
  }

  /** The last figure (null until two readings are in); a new reading starts when the last is over 3 s old. */
  get(pids: number[]): number | null {
    if (this.read && !this.reading && (!this.last || this.now() - this.last.at >= 3000)) void this.sample(pids);
    return this.percent;
  }

  /** One reading now; the figure from the reading before it. */
  async sample(pids: number[]): Promise<number | null> {
    if (!this.read || this.reading) return this.percent;
    this.reading = true;
    try {
      const at = this.now();
      const times = await this.read(pids);
      if (this.last) this.percent = cpuPercent(this.last.times, times, at - this.last.at, this.threads);
      this.last = { at, times };
      return this.percent;
    } finally {
      this.reading = false;
    }
  }
}

/** "TOMLIN is using: CPU 38% · GPU 72%", with "not known" for a figure that cannot be read here. */
export const useWords = (cpu: number | null, gpu: number | null, hasCard: boolean): string =>
  `TOMLIN is using: CPU ${cpu === null ? 'reading…' : `${cpu}%`}${hasCard ? ` · GPU ${gpu === null ? 'not known' : `${gpu}%`}` : ''}`;
