// The log file (PLAN F10 G8): errors and warnings, one plain-text file a day in data/logs ("2026-10-05.log"), the
// last 7 days kept. It holds what went wrong and where (a request, a model that would not load, a chat or job step that
// stopped), never a chat's words, a prompt or a file's text, so it can be sent to someone who helps. Everything written
// to console.error and console.warn lands here too. Help has "Open the log". Tested in test/log.test.ts.
// A [pc] line says what machine this is (src/pcline.ts), at each start and first in each new day's file: the server
// gives it through setPcLine, so nothing here reads hardware (test/pcline.test.ts).
// Lines are written in the background (queue and drain below): another program holding the file (an antivirus scan, a
// backup) then delays the log, not the whole app. The lines not on disk yet are read with the file (pendingOf), and
// written at once when the app closes. Only the start (openLog) and the close touch the disk while the app waits.
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync } from 'node:fs';
import { appendFile, readFile, readdir, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { onExit } from './exithook.ts';
import * as clock from './clockguard.ts';

export const KEEP_DAYS = 7;
const NAME = /^(\d{4}-\d{2}-\d{2})\.log$/;
const MAX_LINE = 2000;
/** One day's file stops growing here (a fault repeating every second would otherwise fill the disk and every backup). */
export const MAX_DAY_BYTES = 20 * 2 ** 20;

let dir: string | null = null;

/** Where the log goes from now on; files older than a week are deleted. `repeat`: see REPEAT_MS (shorter in tests). */
export function openLog(logDir: string, now = new Date(), repeat = REPEAT_MS): void {
  // A count still waiting belongs to the old place.
  flushLog();
  last = { key: '', at: 0, more: 0, lastAt: new Date(0) };
  repeatMs = repeat;
  // Lines still waiting for the old place are written there first, while the app waits (it is starting or moving).
  writeWaitingNow();
  dir = logDir;
  lastDay = '';
  if (!flushOnExit) {
    flushOnExit = true;
    onExit(() => {
      closing = true;
      flushLog();
      writeWaitingNow();
    });
  }
  try {
    mkdirSync(dir, { recursive: true });
    // Earlier runs' log times are the start's word on the time (src/clockguard.ts): a clock a year ahead no longer prunes every day.
    const times: number[] = [];
    for (const f of readdirSync(dir)) if (NAME.test(f)) times.push(statSync(join(dir, f)).mtimeMs);
    clock.witness(times, now.getTime());
    prune(now);
    // Today's size, read now (the start) so the first line of the day does not wait on the disk for it.
    lastDay = day(now);
    try {
      dayBytes = statSync(join(dir, `${lastDay}.log`)).size;
    } catch {
      dayBytes = 0;
    }
  } catch {
    // A log that cannot be written must never stop the app.
  }
}

// ---- The background writer ----

/** Lines waiting to be written, in order, each with its file. */
let waiting: { file: string; text: string }[] = [];
/** The lines being written now (taken off `waiting`), so the close can still write them if the app ends first. */
let flying: { file: string; text: string }[] = [];
let drainP: Promise<void> | null = null;
/** Work for the writer that is not a line: the new day's prune. */
let dayChores: (() => Promise<void>)[] = [];

/** The app is ending: a line written now (the end line, from a later exit step) goes to disk at once, or never would. */
let closing = false;

function queue(file: string, text: string): void {
  if (closing) {
    try {
      appendFileSync(file, text);
    } catch {
      // As above.
    }
    return;
  }
  waiting.push({ file, text });
  drainP ??= drain();
}

/** Writes the waiting lines, a file's run of them at a time, until none wait. One drain runs at a time. */
async function drain(): Promise<void> {
  try {
    while (waiting.length || dayChores.length) {
      const chores = dayChores;
      dayChores = [];
      for (const c of chores) await c().catch(() => undefined);
      if (!waiting.length) continue;
      const file = waiting[0].file;
      let n = 0;
      while (n < waiting.length && waiting[n].file === file) n++;
      flying = waiting.slice(0, n);
      waiting = waiting.slice(n);
      try {
        await appendFile(file, flying.map(x => x.text).join(''));
      } catch {
        // A log that cannot be written must never stop the app: those lines are let go.
      }
      flying = [];
    }
  } finally {
    drainP = null;
  }
}

/** Every line written so far is on disk (for tests, and for a report read straight from the files). */
export async function logSettled(): Promise<void> {
  while (drainP) await drainP;
}

/** The app is closing or the log is moving: what waits is written now, while it waits. */
function writeWaitingNow(): void {
  const all = [...flying, ...waiting];
  flying = [];
  waiting = [];
  dayChores = [];
  let i = 0;
  while (i < all.length) {
    const file = all[i].file;
    let text = '';
    while (i < all.length && all[i].file === file) text += all[i++].text;
    try {
      appendFileSync(file, text);
    } catch {
      // As above.
    }
  }
}

/**
 * The lines of a day's file not on disk yet, for the readers below: those being written now and those waiting. `read`:
 * the end of the file as just read; when it already ends with the lines being written, they landed and are not counted
 * twice.
 */
function pendingOf(name: string, read = ''): string[] {
  if (!dir) return [];
  const file = join(dir, `${name}.log`);
  const now = flying.filter(x => x.file === file).map(x => x.text).join('');
  const landed = !!now && read.endsWith(now);
  return [...(landed ? [] : [now]), ...waiting.filter(x => x.file === file).map(x => x.text)].flatMap(t => t.split('\n').filter(Boolean));
}

export const logDir = () => dir;

/** Today's file (local date), for "Open the log". */
export const logFile = (now = new Date()) => (dir ? join(dir, `${day(now)}.log`) : null);

const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The most lines a linked PC can ask for at once. */
export const MAX_TAIL = 1000;

/**
 * Today's last `n` lines (at most MAX_TAIL), for the PC this one is linked to (src/jobrun/node.ts /worker/log): only
 * the end of the file is read, as a day's file can be 20 MB. None when there is no log yet.
 */
export function lastLines(n = 300, now = new Date()): { day: string; lines: string[] } {
  const want = Math.max(1, Math.min(MAX_TAIL, Math.floor(n) || 300));
  return { day: day(now), lines: tailOf(day(now), want) };
}

/** The days a linked PC may ask for: today and the KEEP_DAYS - 1 before it (local dates), newest first. */
export const keptDays = (now = new Date()): string[] => Array.from({ length: KEEP_DAYS }, (_, i) => day(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i)));

/**
 * A day as asked for ("2026-11-17"): only a real date within the days kept, never anything else (it names a file, so a
 * path or a pattern is refused). Undefined or '' means today. Null: refused.
 */
export function cleanLogDay(v: unknown, now = new Date()): string | null {
  if (v === undefined || v === null || v === '') return day(now);
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  return keptDays(now).includes(v) ? v : null;
}

/** A word to look for in a day's lines: plain text, up to 100 characters, no line breaks. '' means every line. */
export const cleanLogFind = (v: unknown): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 100) : '');

/**
 * What a linked PC asked of this PC's log (src/jobrun/node.ts /worker/log): the last `lines` lines of `day` (today when
 * not given), only those holding `find` (any case) when it is given, and the days that have a file. A whole day is read
 * only for a search (20 MB at most); otherwise only its end.
 */
export function askLog(ask: { lines?: unknown; day?: unknown; find?: unknown }, now = new Date()): { day: string; lines: string[]; days: string[]; find: string } | { error: string } {
  const want = Math.max(1, Math.min(MAX_TAIL, Math.floor(Number(ask.lines)) || 300));
  const asked = cleanLogDay(ask.day, now);
  if (!asked) return { error: `that day is not kept here: ask for one of the last ${KEEP_DAYS} days, written as 2026-11-17.` };
  const find = cleanLogFind(ask.find);
  const days = dir ? keptDays(now).filter(x => existsSync(join(dir!, `${x}.log`)) || pendingOf(x).length > 0) : [];
  if (!find) return { day: asked, lines: tailOf(asked, want), days, find };
  const lower = find.toLowerCase();
  let text = '';
  try {
    if (dir) text = readFileSync(join(dir, `${asked}.log`), 'utf8');
  } catch {
    // No file that day: no lines.
  }
  const lines = [...text.split('\n'), ...pendingOf(asked, text)].filter(l => l && l.toLowerCase().includes(lower));
  return { day: asked, lines: lines.slice(-want), days, find };
}

const isDay = (x: unknown): x is string => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x);

/**
 * A linked PC's answer to askLog, read on the PC that asked (src/jobrun/links.ts nodeLog): its lines kept as text and
 * trimmed. A TOMLIN from before days and search has no `days` in its answer and sends today's lines whatever was asked:
 * `todayOnly` says so, and the search is then done here on what came. A refusal keeps its own words.
 */
export function logAnswer(status: number, got: unknown, ask: { day?: string; find?: string } = {}): { state: 'on'; day: string; lines: string[]; days: string[]; todayOnly?: true } | { state: 'off'; error?: string } {
  const x = got && typeof got === 'object' ? (got as { day?: unknown; lines?: unknown; days?: unknown; error?: unknown }) : null;
  // A day it does not keep, or a door it refuses this link: its own words.
  if ((status < 200 || status > 299) && typeof x?.error === 'string') return { state: 'off', error: x.error.slice(0, 300) };
  if (status < 200 || status > 299 || !x || !Array.isArray(x.lines)) return { state: 'off' };
  let lines = x.lines.filter((l): l is string => typeof l === 'string').slice(-MAX_TAIL).map(l => l.slice(0, 4000));
  const older = !Array.isArray(x.days);
  const find = cleanLogFind(ask.find).toLowerCase();
  if (older && find) lines = lines.filter(l => l.toLowerCase().includes(find));
  const days = older ? [] : (x.days as unknown[]).filter(isDay).slice(0, 14);
  return { state: 'on', day: isDay(x.day) ? x.day : '', lines, days, ...(older && (ask.day || find) ? { todayOnly: true as const } : {}) };
}

/** The most lines of one day that go into a downloaded report (src/reportzip.ts). */
export const REPORT_DAY_LINES = 5000;

/**
 * One kept day's last `most` lines (this PC's own log, for the downloaded report), and whether the day held more
 * (`cut`). A day that is not one of the days kept, or has no file: no lines.
 */
export function dayLines(dayName: string, most = REPORT_DAY_LINES, now = new Date()): { day: string; lines: string[]; cut: boolean } {
  const asked = cleanLogDay(dayName, now);
  if (!asked) return { day: String(dayName), lines: [], cut: false };
  const want = Math.max(1, Math.floor(most) || REPORT_DAY_LINES);
  const got = tailOf(asked, want + 1);
  return { day: asked, lines: got.slice(-want), cut: got.length > want };
}

/** The last `want` lines of one day's file: only its end is read. */
function tailOf(name: string, want: number): string[] {
  if (!dir) return [];
  try {
    const fd = openSync(join(dir, `${name}.log`), 'r');
    try {
      const size = fstatSync(fd).size;
      const bytes = Math.min(size, want * (MAX_LINE + 40));
      const buf = Buffer.alloc(bytes);
      readSync(fd, buf, 0, bytes, size - bytes);
      const text = buf.toString('utf8');
      const lines = text.split('\n').filter(Boolean);
      // A read that starts mid-file starts mid-line: that part line is left out.
      if (bytes < size) lines.shift();
      return [...lines, ...pendingOf(name, text)].slice(-want);
    } finally {
      closeSync(fd);
    }
  } catch {
    return pendingOf(name).slice(-want);
  }
}

/**
 * Deletes the day files older than KEEP_DAYS days (by the date in the name), judged by a clock that cannot have jumped
 * ahead (src/clockguard.ts). A file named for a day after today (written while the clock was ahead) is added to the end
 * of today's file instead, so it is neither kept for ever nor lost.
 */
export function prune(now = new Date()): number {
  if (!dir) return 0;
  const plan = prunePlan(readdirSync(dir), now);
  for (const f of plan.ahead) {
    try {
      appendFileSync(join(dir, `${day(now)}.log`), aheadText(f, readFileSync(join(dir, f), 'utf8')));
      rmSync(join(dir, f), { force: true });
    } catch {
      // Left as it was: tried again at the next start or day.
    }
  }
  for (const f of plan.old) rmSync(join(dir, f), { force: true });
  return plan.old.length;
}

/** The same as prune, for a day that begins while TOMLIN runs: done by the background writer, so nothing waits on it. */
async function pruneLater(now: Date, at: string): Promise<void> {
  const plan = prunePlan(await readdir(at), now);
  for (const f of plan.ahead) {
    try {
      await appendFile(join(at, `${day(now)}.log`), aheadText(f, await readFile(join(at, f), 'utf8')));
      await rm(join(at, f), { force: true });
    } catch {
      // Left as it was: tried again at the next start or day.
    }
  }
  for (const f of plan.old) await rm(join(at, f), { force: true }).catch(() => undefined);
}

const aheadText = (f: string, text: string) => `[from the file for ${NAME.exec(f)![1]}, written while this PC's clock was ahead]\n${text}`;

/** Which day files are past the week kept (`old`) and which are named for a day after today (`ahead`). */
function prunePlan(names: string[], now: Date): { old: string[]; ahead: string[] } {
  const today = day(now);
  const sure = new Date(clock.judgeNow(now.getTime()));
  const cutoff = day(new Date(sure.getFullYear(), sure.getMonth(), sure.getDate() - (KEEP_DAYS - 1)));
  const old: string[] = [];
  const ahead: string[] = [];
  for (const f of names) {
    const m = NAME.exec(f);
    if (m && m[1] > today) ahead.push(f);
    else if (m && m[1] < cutoff) old.push(f);
  }
  return { old, ahead };
}

/** One line: "14:02:31 ERROR [where] what", one line per entry (line breaks inside become " | "). */
export function logLine(level: 'error' | 'warn' | 'info', where: string, what: string, now = new Date()): string {
  const t = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}`;
  const text = what.replace(/\r?\n+/g, ' | ').replace(/\s+/g, ' ').trim().slice(0, MAX_LINE);
  return `${t} ${level.toUpperCase()} [${where}] ${text}\n`;
}

let lastDay = '';
/** Bytes in today's file (read from the file at the first entry of each day, so a restart counts what is there). */
let dayBytes = 0;
/** The same entry again within this long is counted, not written (a fault repeating every second fills a day's file). */
export const REPEAT_MS = 60_000;
let repeatMs = REPEAT_MS;
let last = { key: '', at: 0, more: 0, lastAt: new Date(0) };
let repeatTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Writes how many times the last entry came again, if it did: when something else is written, when its minute is up,
 * when the log moves and when the app closes. It is timed at the last repeat, so it lands in that day's file.
 */
export function flushLog(): void {
  clearTimeout(repeatTimer);
  repeatTimer = undefined;
  if (!last.more) return;
  const n = last.more;
  last.more = 0;
  append(logLine('info', 'log', `The entry above came ${n} more time${n === 1 ? '' : 's'} (not written one by one).`, last.lastAt), last.lastAt);
}

let flushOnExit = false;

/**
 * What this machine is, in one line (src/pcline.ts), given by the server once it has read its hardware: the log does
 * not read hardware itself. Null: nothing to say yet.
 */
let pcLineOf: (() => string | null) | null = null;
/** Sets (or, with null, takes away) where the [pc] line comes from. It is then the first entry of each new day's file. */
export function setPcLine(from: (() => string | null) | null): void {
  pcLineOf = from;
}
const pcLineNow = (): string => {
  try {
    return pcLineOf?.()?.trim() ?? '';
  } catch {
    return '';
  }
};
/** Writes the [pc] line now (at the start, once the facts are read). Nothing when no line is set. */
export function writePcLine(): void {
  const line = pcLineNow();
  if (line) write('info', 'pc', line);
}

function write(level: 'error' | 'warn' | 'info', where: string, what: string): void {
  if (!dir) return;
  const now = new Date();
  try {
    const key = `${level}|${where}|${what}`;
    if (key === last.key && now.getTime() - last.at < repeatMs) {
      last.more++;
      last.lastAt = now;
      if (!repeatTimer) {
        repeatTimer = setTimeout(flushLog, Math.max(0, last.at + repeatMs - now.getTime()));
        repeatTimer.unref?.();
      }
      return;
    }
    flushLog();
    last = { key, at: now.getTime(), more: 0, lastAt: now };
    append(logLine(level, where, what, now), now);
  } catch {
    // As above: never let the log stop the app.
  }
}

/** One line into today's file, within the day's cap. */
function append(text: string, now: Date): void {
  if (!dir) return;
  try {
    const file = join(dir, `${day(now)}.log`);
    // The first entry of a new day prunes, so a PC left on for weeks still keeps one week (in the background).
    if (day(now) !== lastDay) {
      // A day that begins while TOMLIN runs: its file starts with the [pc] line (a start writes its own after "started").
      // Its file is new, so its size starts at nothing (the start reads it once in openLog).
      const newDay = lastDay !== '';
      lastDay = day(now);
      dayBytes = 0;
      const at = dir;
      dayChores.push(() => pruneLater(now, at));
      const pc = newDay ? pcLineNow() : '';
      if (pc) {
        const first = logLine('info', 'pc', pc, now);
        dayBytes += Buffer.byteLength(first);
        queue(file, first);
      }
    }
    if (dayBytes >= MAX_DAY_BYTES) return;
    let line = text;
    if (dayBytes + line.length >= MAX_DAY_BYTES) line = logLine('warn', 'log', `Today's log reached ${MAX_DAY_BYTES / 2 ** 20} MB, so what goes wrong for the rest of today is not written (the same fault is likely repeating: see the lines above).`, now);
    dayBytes += Buffer.byteLength(line);
    queue(file, line);
  } catch {
    // As above: never let the log stop the app.
  }
}

const said = (x: unknown) => (x instanceof Error ? x.stack ?? x.message : typeof x === 'string' ? x : JSON.stringify(x) ?? String(x));

export const log = {
  error: (where: string, what: unknown) => write('error', where, said(what)),
  warn: (where: string, what: unknown) => write('warn', where, said(what)),
  /** A measurement worth keeping (what a model holds once loaded), not a fault. */
  info: (where: string, what: unknown) => write('info', where, said(what)),
};

/**
 * For a write that may fail without stopping anything: `.catch(notSaved('where', file))` (or `notSaved(...)(e)` in a
 * catch block) still writes one warning naming the file and the error's code, so a failed save is never silent. Only
 * the file's own name is written, never its folder. `quiet`: codes that are expected there (ENOENT for a copy of a file
 * that may not be there yet) and say nothing. It never throws and gives undefined, as the empty catch it replaces.
 */
export function notSaved(where: string, file: string, ...quiet: string[]): (e: unknown) => undefined {
  return (e: unknown) => {
    try {
      const code = (e as { code?: unknown } | null)?.code;
      if (typeof code === 'string' && quiet.includes(code)) return undefined;
      const why = typeof code === 'string' && code ? code : (e instanceof Error ? e.message : String(e)).split(/\r?\n/)[0].slice(0, 200);
      write('warn', where, `${basename(file) || file} was not saved (${why}).`);
    } catch {
      // As above: never let the log stop the app.
    }
    return undefined;
  };
}

/** console.error and console.warn also go to the log (they still print in the window). */
export function logConsole(): void {
  const { error, warn } = console;
  console.error = (...args: unknown[]) => {
    error(...args);
    write('error', 'app', args.map(said).join(' '));
  };
  console.warn = (...args: unknown[]) => {
    warn(...args);
    write('warn', 'app', args.map(said).join(' '));
  };
}
