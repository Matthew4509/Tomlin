// Last words: every way this server ends leaves a line in the log (src/log.ts) saying why, so a TOMLIN found stopped
// explains itself. An end the server sees (a code it chose, a signal, a fault that ends it) is written as it ends. An
// end it cannot see (the TOMLIN program by the clock closed, which ends it with it; Task Manager; the PC turned off;
// a crash inside Node) leaves the running mark behind, and the next start writes what it can tell from it: when this
// run was last seen alive, and whether Windows has started again since. Tested in test/lastwords.test.ts.
import { readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { uptime } from 'node:os';
import { join } from 'node:path';
import { writeAtomic, writeAtomicSync } from './atomic.ts';
import { log, notSaved } from './log.ts';
import { onExit } from './exithook.ts';

/** The running mark in the log folder: this run's process, when it started and when it was last seen alive. */
export const MARK = 'running-now.json';
/** How often the mark says "still alive" (so a silent end is placed within this much). */
export const ALIVE_MS = 60_000;

export interface Mark {
  pid: number;
  version: string;
  started: number;
  alive: number;
  /** Memory the process held when last seen alive (bytes; 0 or none in a mark from before 1 Dec 2026). */
  rss?: number;
  /** The program by the clock that started this run (its process), when it did. */
  tray?: number;
}

/**
 * A stop planned from outside TOMLIN (the installer closing it for an update, the program by the clock's Quit or Start
 * it again) is written here first, so the next start says why instead of "ended without saying why" (found 1 Dec 2026:
 * every update was logged as an end from outside).
 */
export const PLANNED = 'stop-planned.json';

/** Writes the reason for a stop about to be made from outside ("for the update to 2.2.21"), in the logs folder. Never throws. */
export function planStop(logDir: string, why: string, now = Date.now()): void {
  try {
    writeAtomicSync(join(logDir, PLANNED), JSON.stringify({ why, at: now }));
  } catch (e) {
    // Without it the next start says it ended without saying why, as before.
    notSaved('app', PLANNED)(e);
  }
}

/**
 * The planned reason for the run in `m`, when one was written while it ran (or within two alive marks after it was
 * last seen); null otherwise. The file is removed either way, so an old reason is never given to a later end.
 */
export function plannedStop(logDir: string, m: Mark): string | null {
  const file = join(logDir, PLANNED);
  let p: { why?: unknown; at?: unknown } | null = null;
  try {
    p = JSON.parse(readFileSync(file, 'utf8')) as { why?: unknown; at?: unknown };
  } catch {
    return null;
  }
  try {
    rmSync(file, { force: true });
  } catch {
    // Left: its time no longer fits the next run, so it is not used again.
  }
  const at = Number(p?.at);
  const why = typeof p?.why === 'string' ? p.why.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
  return why && Number.isFinite(at) && at >= m.started && at <= m.alive + 2 * ALIVE_MS ? why : null;
}

/** The line the next start writes for a run whose stop was planned. */
export function plannedLine(m: Mark, why: string): string {
  return `The last run (TOMLIN ${m.version}, process ${m.pid}, started ${hm(m.started)}) stopped ${why.replace(/\.$/, '')}.`;
}

/** Whether a process is still there (a process TOMLIN may not signal is there too). */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** What an exit code means (src/keep.ts, src/update.ts, src/server/core.ts, src/server/install.ts). */
export function codeMeans(code: number): string {
  switch (code) {
    case 0: return 'closed';
    case 1: return 'a fault ended it (see the lines above)';
    case 75: return 'restarting to apply what was changed';
    case 76: return 'restarting into the new version';
    case 77: return 'another TOMLIN already runs for this home';
    case 78: return 'handed over to the installed program';
    default: return 'ended by its own code';
  }
}

/** The line written as the server ends. */
export function exitLine(code: number, why: string | null): string {
  return `TOMLIN stopped (code ${code}): ${why ?? codeMeans(code)}.`;
}

const hm = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/**
 * The line the next start writes for a run that ended without last words. `bootAt`: when Windows last started.
 * `trayGone`: the program by the clock that started that run is gone too (true), still there (false), or not known.
 */
export function silentEndLine(m: Mark, bootAt: number, o: { trayGone?: boolean } = {}): string {
  // Found 1 Dec 2026: a run ended at 21:51 with nothing in any log, and nothing said whether the program by the clock
  // went first (it ends TOMLIN with it) or how much memory TOMLIN held: both are kept in the mark now and said here.
  const mem = m.rss ? ` It held ${(m.rss / 2 ** 30).toFixed(1)} GB of memory then.` : '';
  const head = `The last run (TOMLIN ${m.version}, process ${m.pid}, started ${hm(m.started)}) ended without saying why; it was last seen alive at ${hm(m.alive)}.${mem}`;
  if (bootAt > m.alive) return `${head} Windows started again at ${hm(bootAt)}, so the PC was turned off, restarted or lost power while TOMLIN ran (Windows does not start TOMLIN by itself unless "Start TOMLIN when this PC starts" is on).`;
  const kept = `${head} Windows kept running (up since ${hm(bootAt)}), so it was ended from outside`;
  if (m.tray && o.trayGone === true) return `${kept}: the TOMLIN program by the clock that ran it (process ${m.tray}) ended too and wrote nothing, so that program was ended from outside (Task Manager, or a command ending TOMLIN.exe), which ends TOMLIN with it.`;
  if (m.tray && o.trayGone === false) return `${kept}: the TOMLIN program by the clock (process ${m.tray}) kept running, so Task Manager or a command ended node.exe, or Node itself crashed (out of memory). A line from the program by the clock, if it saw it, is above.`;
  return `${kept}: the TOMLIN program by the clock closed or was ended (it ends TOMLIN with it), Task Manager or a command ended node.exe, or Node itself crashed (out of memory). A line from the program by the clock, if it saw it, is above.`;
}

/**
 * Node's own fault report from the run that ended silently, when it wrote one (core.ts turns them on: a fatal error such
 * as running out of memory cannot be caught, but Node writes a report into the logs folder as it goes). '' when none:
 * a report is matched by its process number, or else by being written while that run was alive.
 */
export function fatalReportLine(logDir: string, m: Mark): string {
  let names: string[] = [];
  try {
    names = readdirSync(logDir).filter(n => /^report\..*\.json$/.test(n));
  } catch {
    return '';
  }
  for (const name of names.sort().reverse()) {
    try {
      const file = join(logDir, name);
      const at = statSync(file).mtimeMs;
      const mine = name.includes(`.${m.pid}.`);
      if (!mine && (at < m.started || at > m.alive + 10 * 60_000)) continue;
      const r = JSON.parse(readFileSync(file, 'utf8')) as { header?: { event?: string; trigger?: string } };
      const event = String(r.header?.event ?? r.header?.trigger ?? 'a fatal error').replace(/\s+/g, ' ').trim().slice(0, 200);
      const words = /heap out of memory|allocation failed/i.test(event) ? 'Node itself ran out of memory' : `Node itself stopped on a fatal error`;
      return ` ${words} ("${event}"); its report is ${name} in the logs folder.`;
    } catch {
      // A report half-written as the process died: the next one, or none.
    }
  }
  return '';
}

const readMark = (file: string): Mark | null => {
  try {
    const m = JSON.parse(readFileSync(file, 'utf8')) as Mark;
    return Number.isFinite(m.pid) && Number.isFinite(m.started) && Number.isFinite(m.alive) ? m : null;
  } catch {
    return null;
  }
};

let why: string | null = null;
/** Says why the server is about to end (before process.exit), for its last line. The first reason given is kept. */
export function endingBecause(reason: string): void {
  why ??= reason;
}

/** Ends the server with its reason written: a signal (Ctrl+C, the window closed) or a deliberate stop. */
export function endBecause(reason: string, code = 0): never {
  endingBecause(reason);
  process.exit(code);
}

let started = false;
/**
 * Starts the last words for this run in `logDir` (after openLog): a silent end of the run before is written now, the
 * mark is set, kept alive, and removed with the last line when the server ends.
 */
export function startLastWords(logDir: string, version: string, o: { now?: () => number; bootAt?: number } = {}): void {
  if (started) return;
  started = true;
  const now = o.now ?? Date.now;
  const file = join(logDir, MARK);
  const before = readMark(file);
  if (before && before.pid !== process.pid) {
    const planned = plannedStop(logDir, before);
    if (planned) log.info('stopped', plannedLine(before, planned));
    else {
      // The program by the clock that ran it: gone when it is not this run's own (it starts each run itself) and not there.
      const trayGone = before.tray ? (before.tray === process.ppid ? false : !alive(before.tray)) : undefined;
      log.warn('stopped', `${silentEndLine(before, o.bootAt ?? now() - uptime() * 1000, { trayGone })}${fatalReportLine(logDir, before)}`);
    }
  } else {
    // The last run ended with its own words: a planned reason left from it is only removed (it fits no run).
    plannedStop(logDir, { pid: 0, version, started: 0, alive: -1e15 });
  }
  const tray = process.env.TOMLIN_TRAY === '1' ? process.ppid : 0;
  const mark: Mark = { pid: process.pid, version, started: now(), alive: now(), rss: process.memoryUsage.rss(), ...(tray ? { tray } : {}) };
  const text = () => {
    mark.alive = now();
    mark.rss = process.memoryUsage.rss();
    return JSON.stringify(mark);
  };
  let ending = false;
  const keep = () => {
    try {
      // Whole or not at all: a mark cut short by a full disk would place the next silent end wrongly.
      writeAtomicSync(file, text());
    } catch (e) {
      // A mark that cannot be written must never stop the app.
      notSaved('app', file)(e);
    }
  };
  keep();
  log.info('started', `TOMLIN ${version} started (process ${process.pid}).`);
  // Each minute's mark is written off the event loop: its flush waited on the drive, and on a USB stick writing out a
  // big copy that held every answer up for a minute or more (found 1 Dec 2026).
  setInterval(() => {
    if (!ending) void writeAtomic(file, text()).catch(notSaved('app', file));
  }, ALIVE_MS).unref();
  onExit(code => {
    ending = true;
    const c = typeof code === 'number' ? code : 0;
    (c === 0 || c === 75 || c === 76 || c === 78 ? log.info : log.warn)('stopped', exitLine(c, why));
    try {
      rmSync(file, { force: true });
    } catch {
      // As above.
    }
  });
}
