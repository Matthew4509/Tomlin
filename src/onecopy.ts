// One TOMLIN per home folder. A second copy started on the same home (the installed one runs, and Start
// TOMLIN.cmd is double-clicked in an unzipped folder) stops before it touches anything: no backup, no data rewritten,
// and no "left over" model runners ended under the copy that is running. Tested in test/stability.test.ts.
//
// A lock left behind repairs itself. After a crash or a power cut the lock names a process that has ended; Windows can
// give that number to another program later, so "a process with that number runs" is not enough. The lock file's time
// says when it was written (it holds the number alone, as every version reads it), and Windows says what the process is
// and when it started: one that is not Node, or started after the
// lock was written, is not TOMLIN, and the lock is taken over. When Windows cannot say (no PowerShell), the
// start leaves a note (start-attempt.json); a second start that finds the note, and nothing answering on Smart
// Manager's port, takes the lock over. A start that gets the lock removes the note.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const LOCK_FILE = 'running.lock';
export const ATTEMPT_FILE = 'start-attempt.json';

/** Whether a process with this id is running now. */
export function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM: it is there, owned by someone else.
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The process a lock names, and when the lock was written (the file's own time; null when it cannot be read). */
export interface Holder {
  pid: number;
  at: string | null;
}

export function readHolder(file: string): Holder {
  const pid = Number(readFileSync(file, 'utf8').trim());
  let at: string | null = null;
  try {
    at = statSync(file).mtime.toISOString();
  } catch {
    // Gone meanwhile.
  }
  return { pid, at };
}

/** What Windows says about a running process: its program's name and when it started (null when it cannot say). */
export function processInfo(pid: number): { name: string; started: string } | null {
  if (process.platform !== 'win32' || !Number.isInteger(pid) || pid <= 0) return null;
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$p = Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'; if ($p) { $p.Name; $p.CreationDate.ToUniversalTime().ToString('o') }`], { encoding: 'utf8', timeout: 8000, windowsHide: true });
    const [name, started] = out.trim().split(/\r?\n/).map(s => s.trim());
    return name && started && !Number.isNaN(Date.parse(started)) ? { name, started } : null;
  } catch {
    return null;
  }
}

/**
 * Whether the process a lock names is TOMLIN still running: 'stale' when it is another program (not Node), or
 * started after the lock was written (Windows gave the number to it later); 'running' when it is Node and was there
 * when the lock was written; 'unsure' when Windows could not say.
 */
export function judge(h: Holder, info: { name: string; started: string } | null): 'stale' | 'running' | 'unsure' {
  if (!info) return 'unsure';
  if (!/^node(\.exe)?$/i.test(info.name)) return 'stale';
  // A few seconds' room: the lock is written just after the process starts.
  if (h.at && Date.parse(info.started) > Date.parse(h.at) + 5000) return 'stale';
  return 'running';
}

/** When Windows cannot say what holds the home: asked again this many times, this far apart, before refusing. */
export const UNSURE_TRIES = 2;
export const UNSURE_GAP_MS = 2000;

export type Taken = { ok: true; repaired?: string } | { other: number; unsure?: boolean };

/** How many times takeHome tries, this far apart when it waits on another start. */
const TAKE_TRIES = 40;
const TAKE_GAP_MS = 50;
/** An empty lock this young is one being written; a repair lock this old was left by a start that ended part way. */
const FRESH_LOCK_MS = 5000;
const STALE_REPAIR_MS = 10_000;
/** Waits on this thread (a start, before anything else runs). */
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Takes the home folder for this process: { ok } when it is free (or its lock was left by a copy that has ended),
 * { other: pid } when a running copy holds it (unsure: Windows could not say what that process is). The lock goes when
 * this process ends. `check` says what the holding process is (src/onecopy.ts judge with processInfo).
 */
export function takeHome(home: string, pid = process.pid, alive = isAlive, check: (h: Holder) => ReturnType<typeof judge> = h => judge(h, processInfo(h.pid))): Taken {
  mkdirSync(home, { recursive: true });
  const file = join(home, LOCK_FILE);
  const repairFile = `${file}.repair`;
  let repaired: string | undefined;
  for (let i = 0; i < TAKE_TRIES; i++) {
    try {
      writeFileSync(file, String(pid), { flag: 'wx' });
      return repaired ? { ok: true, repaired } : { ok: true };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    let held: Holder;
    try {
      held = readHolder(file);
    } catch {
      continue; // gone meanwhile: the next turn tries to take it
    }
    // Empty: another start has just made it and is writing its number. Waited on, never taken over (STORE-S3c).
    if (held.pid === 0 && held.at && Date.now() - Date.parse(held.at) < FRESH_LOCK_MS) {
      pause(TAKE_GAP_MS);
      continue;
    }
    if (held.pid === pid) return repaired ? { ok: true, repaired } : { ok: true };
    if (alive(held.pid)) {
      const said = check(held);
      if (said === 'running') return { other: held.pid };
      if (said === 'unsure') return { other: held.pid, unsure: true };
      repaired = `the lock named process ${held.pid}, which is now another program (TOMLIN had ended without removing it)`;
    }
    // Left by a copy that has ended (closed hard, or the PC turned off), or its number now belongs to another program.
    // One start at a time repairs it, holding a second lock while it does: two starts at the same moment both removed
    // it, and the second removed the first's new lock too, so both ran (stress test STORE-S3b, 5 Dec 2026).
    try {
      writeFileSync(repairFile, String(pid), { flag: 'wx' });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      // Another start repairs it now; a repair lock left by a start that ended part way goes after a while.
      try {
        if (Date.now() - statSync(repairFile).mtimeMs > STALE_REPAIR_MS) unlinkSync(repairFile);
      } catch {
        // Gone meanwhile.
      }
      pause(TAKE_GAP_MS);
      continue;
    }
    try {
      // Removed only while it still names the process judged: another start may have repaired it meanwhile and holds the home.
      let still: number | null = null;
      try {
        still = readHolder(file).pid;
      } catch {
        still = null;
      }
      if (Object.is(still, held.pid)) {
        try {
          unlinkSync(file);
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          if (code !== 'ENOENT' && code !== 'EPERM' && code !== 'EBUSY') throw e;
        }
      }
    } finally {
      try {
        unlinkSync(repairFile);
      } catch {
        // Already gone.
      }
    }
  }
  return { other: -1 };
}

/**
 * At the start: takes the home folder, repairing a lock left behind (see the top of this file). `answers` says whether
 * something answers on TOMLIN's own port now. A start that gets the lock removes the attempt note.
 */
export async function takeHomeOrRepair(home: string, answers: () => Promise<boolean>, o: { pid?: number; alive?: typeof isAlive; check?: (h: Holder) => ReturnType<typeof judge>; now?: number; wait?: (ms: number) => Promise<void> } = {}): Promise<Taken> {
  const pid = o.pid ?? process.pid;
  const now = o.now ?? Date.now();
  const note = join(home, ATTEMPT_FILE);
  let took = takeHome(home, pid, o.alive, o.check);
  // Windows could not say what the holder is (its process query ran out of time on a busy PC): asked again twice, 2 s
  // apart, before refusing. A copy that has just ended is then seen as gone (3 Dec 2026: a test restarting TOMLIN on
  // the same home was refused this way with the full suite running; a slow start with Windows is the same case).
  const wait = o.wait ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)));
  for (let i = 0; i < UNSURE_TRIES && 'other' in took && took.unsure; i++) {
    await wait(UNSURE_GAP_MS);
    took = takeHome(home, pid, o.alive, o.check);
  }
  if ('other' in took && took.unsure) {
    let before: { at?: unknown; pid?: unknown } | null = null;
    try {
      before = JSON.parse(readFileSync(note, 'utf8'));
    } catch {
      before = null;
    }
    const age = before && typeof before.at === 'string' ? now - Date.parse(before.at) : NaN;
    // The second start (a first one was refused the same way, 20 s to an hour ago) with nothing on the port: repaired.
    if (Number(before?.pid) === took.other && age >= 20_000 && age < 3_600_000 && !(await answers())) {
      try {
        unlinkSync(join(home, LOCK_FILE));
      } catch {
        // Gone meanwhile.
      }
      const again = takeHome(home, pid, o.alive, o.check);
      if ('ok' in again) took = { ok: true, repaired: `a second start found the lock still naming process ${took.other} and nothing answering on TOMLIN's port` };
    } else writeFileSync(note, JSON.stringify({ at: new Date(now).toISOString(), pid: took.other }));
  }
  if ('ok' in took) {
    try {
      unlinkSync(note);
    } catch {
      // There was none.
    }
  }
  return took;
}

/** Gives the home folder back (at the end of this process), only when this process still holds it. */
export function releaseHome(home: string, pid = process.pid): void {
  const file = join(home, LOCK_FILE);
  try {
    if (Number(readFileSync(file, 'utf8').trim()) === pid) unlinkSync(file);
  } catch {
    // Already gone.
  }
}
