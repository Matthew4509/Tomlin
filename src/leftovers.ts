// The model runners this copy started, kept in its data folder (runners.json), so a copy that was ended hard
// (Task Manager, a crash, a power cut) can end the runners it left behind the next time it starts.
// A runner is ended only when its program path AND its start time match what was written: a process number Windows
// (or Linux) has since given to something else is never touched. On Linux both are read from /proc (stable review S8).
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { writeAtomicSync } from './atomic.ts';
import { notSaved } from './log.ts';

export type Started = { pid: number; exe: string; at: number };

let file: string | null = null;
let list: Started[] = [];

function save(): void {
  if (!file) return;
  try {
    // Whole or not at all: a full disk never leaves an empty list, which would forget runners left behind.
    writeAtomicSync(file, JSON.stringify(list));
  } catch (e) {
    // A note that cannot be written only means a clean-up after a crash is missed.
    notSaved('runners', file)(e);
  }
}

/** Notes a runner that has just started. */
export function started(pid: number | undefined, exe: string): void {
  if (!pid) return;
  list = [...list.filter(x => x.pid !== pid), { pid, exe, at: Date.now() }];
  save();
}

/** Crosses off a runner that has ended. */
export function ended(pid: number | undefined): void {
  if (!pid) return;
  list = list.filter(x => x.pid !== pid);
  save();
}

/** The leftovers worth ending: the same program, started within 5 s of when it was noted. */
export function stale(noted: Started[], running: Array<{ pid: number; path: string; startMs: number }>): number[] {
  const same = (a: string, b: string) => a.replace(/\//g, '\\').toLowerCase() === b.replace(/\//g, '\\').toLowerCase();
  return noted.filter(n => running.some(r => r.pid === n.pid && same(r.path, n.exe) && Math.abs(r.startMs - n.at) < 5000)).map(n => n.pid);
}

/**
 * When a Linux process started, in ms since 1970, from its /proc/<pid>/stat line (field 22: clock ticks since boot),
 * the boot time (/proc/stat btime, seconds) and the ticks a second. null when the line cannot be read. The name in
 * brackets may hold spaces and brackets, so the fields are counted from the last ')'.
 */
export function linuxStartMs(stat: string, btimeSec: number, ticks = 100): number | null {
  const after = stat.slice(stat.lastIndexOf(')') + 1).trim().split(/\s+/);
  const since = Number(after[19]);
  if (stat.lastIndexOf(')') < 0 || !Number.isFinite(since) || !(btimeSec > 0) || !(ticks > 0)) return null;
  return btimeSec * 1000 + Math.round((since / ticks) * 1000);
}

/** What /proc is read through: the real files on Linux, stand-ins in a test. */
export interface ProcReads {
  exe: (pid: number) => string;
  stat: (pid: number) => string;
  btime: () => number;
  ticks: () => number;
}

const realProc: ProcReads = {
  exe: pid => readlinkSync(`/proc/${pid}/exe`),
  stat: pid => readFileSync(`/proc/${pid}/stat`, 'utf8'),
  btime: () => Number(/^btime\s+(\d+)/m.exec(readFileSync('/proc/stat', 'utf8'))?.[1] ?? 0),
  // USER_HZ is 100 on every Linux TOMLIN runs on; getconf is not asked for one number.
  ticks: () => 100,
};

/** The noted runners still running on Linux, each with its program (as /proc names it) and its start time. */
export function linuxRunning(noted: Started[], proc: ProcReads = realProc): Array<{ pid: number; path: string; startMs: number }> {
  let btime = 0;
  try {
    btime = proc.btime();
  } catch {
    return [];
  }
  const out: Array<{ pid: number; path: string; startMs: number }> = [];
  for (const n of noted) {
    try {
      // A program replaced on the disk since it started is named "<path> (deleted)": still the one that was noted.
      const path = proc.exe(n.pid).replace(/ \(deleted\)$/, '');
      const startMs = linuxStartMs(proc.stat(n.pid), btime, proc.ticks());
      if (startMs !== null) out.push({ pid: n.pid, path, startMs });
    } catch {
      // Gone, or not ours to read: nothing to end.
    }
  }
  return out;
}

/** A noted program as /proc would name it: its real path (a link followed), or as written when it cannot be read. */
const realOf = (exe: string) => {
  try {
    return realpathSync(exe);
  } catch {
    return exe;
  }
};

const run = (exe: string, args: string[]) =>
  new Promise<string>(resolve => execFile(exe, args, { windowsHide: true, timeout: 20_000 }, (_e, out) => resolve(String(out ?? ''))));

/** At start: ends what the last run of this copy left behind, then starts a fresh list. Returns how many were ended. */
export async function cleanUp(dataDir: string): Promise<number> {
  mkdirSync(dataDir, { recursive: true });
  file = join(dataDir, 'runners.json');
  let noted: Started[] = [];
  try {
    noted = (JSON.parse(readFileSync(file, 'utf8')) as Started[]).filter(x => Number.isInteger(x?.pid) && typeof x.exe === 'string' && typeof x.at === 'number');
  } catch {
    // no list: nothing was left
  }
  list = [];
  save();
  if (!noted.length) return 0;
  if (process.platform === 'linux') {
    const kill = stale(noted.map(n => ({ ...n, exe: realOf(n.exe) })), linuxRunning(noted));
    for (const pid of kill) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Ended meanwhile.
      }
    }
    return kill.length;
  }
  if (process.platform !== 'win32') return 0;
  const ids = noted.map(n => n.pid).join(',');
  const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `Get-Process -Id ${ids} -ErrorAction SilentlyContinue | ForEach-Object { "$($_.Id)|$($_.Path)|$([DateTimeOffset]::new($_.StartTime).ToUnixTimeMilliseconds())" }`]);
  const running = out.split(/\r?\n/).filter(Boolean).map(l => l.split('|')).map(([pid, path, ms]) => ({ pid: Number(pid), path: path ?? '', startMs: Number(ms) }));
  const kill = stale(noted, running);
  for (const pid of kill) await run('taskkill.exe', ['/PID', String(pid), '/T', '/F']);
  return kill.length;
}
