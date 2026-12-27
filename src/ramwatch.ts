// RAM errors as Linux saw them, on a Linux node (a Bootable USB stick, a PC with Debian installed): one line in the
// node's log at each start and after a copy sent here failed its check. A model streamed into a stick's RAM once failed
// its byte check there, and bad RAM was the suspect; this says what the kernel itself reported about the memory.
//
// Read from what the start script's root watcher keeps (tools/usbnode/start.sh "RAM errors"): a plain user cannot read
// the kernel's log on Debian (dmesg_restrict), so root keeps only the lines about memory errors, in a folder of its own.
// Three kinds of report, none of them proof that the RAM is good when they are silent:
//  - EDAC: the memory controller's own count of corrected (CE) and uncorrected (UE) errors. Only with ECC RAM and a
//    board whose controller Linux has a driver for; most desktop PCs (an i7 with plain RAM) have none, and say nothing.
//  - Machine checks ("[Hardware Error]", "Memory failure"): the processor reporting a fault it caught.
//  - The kernel's early memory test (memtest=N on the kernel line): "early_memtest" and "bad mem addr ... reserved".
//    The node's boot entries do not ask for it, so it has run only when someone added it.
// Not on Windows: TOMLIN reads nothing there (Windows' own Memory Diagnostic is the test there).
import { readFile, readdir } from 'node:fs/promises';
import { platform } from 'node:os';
import { join } from 'node:path';

/** Where the start script's root watcher keeps the kernel's memory lines (root's folder: the plain user cannot change it). */
export const RAM_WATCH_DIR = '/run/tomlin-ram';
/** The kernel's memory lines since this boot (start.sh). */
export const RAM_WATCH_FILE = `${RAM_WATCH_DIR}/kernel.log`;
/** Written by start.sh when its watcher started: without it (an older start script) the kernel's log is not watched. */
export const RAM_WATCH_ON = `${RAM_WATCH_DIR}/watching`;
/** The memory controllers EDAC knows (one folder mc0, mc1, ... each), readable by anyone. */
export const EDAC_DIR = '/sys/devices/system/edac/mc';

/** One kernel line, as a kind of report. */
export type RamLineKind = 'edac' | 'mce' | 'failure' | 'memtest-bad' | 'memtest-ran';

/**
 * What one kernel log line says about the memory, or null for a line about something else. EDAC's start-up lines
 * ("EDAC MC: Ver: 3.0.0", "No ECC support") and the processor's heat warnings ("mce: CPU0: Core temperature above
 * threshold") are not errors.
 */
export function ramLineKind(line: string): RamLineKind | null {
  if (/\bearly_memtest:\s*#\s*of\s+tests:/i.test(line)) return 'memtest-ran';
  if (/\bbad mem addr\b/i.test(line)) return 'memtest-bad';
  if (/\bMemory failure:/i.test(line)) return 'failure';
  if (/\bEDAC\b/.test(line) && /(\b\d+\s+[CU]E\b|\b(?:un)?correct(?:ed|able)\b[^\n]*\berrors?\b|\bmemory (?:read |write |scrub )?error)/i.test(line)) return 'edac';
  if (/\[Hardware Error\]/i.test(line) || /\bMachine check events logged\b/i.test(line)) {
    if (/temperature|throttl/i.test(line)) return null;
    return 'mce';
  }
  return null;
}

/** The kernel's lines read for what they say about the memory. */
export interface RamFindings {
  /** Lines that report an error (EDAC, machine checks, memory failures, the early test's bad areas), in order. */
  errors: string[];
  /** The early memory test ran at this boot (its "# of tests" line), and how many passes. */
  memtest: { passes: number } | null;
}

/** A kernel line without dmesg's time stamp in front ("[   12.345678] "), trimmed. */
const bare = (line: string) => line.replace(/^\s*\[\s*[\d.]+\]\s*/, '').trim();

/** The kernel's log text read for memory errors and the early memory test. */
export function readKernelLines(text: string): RamFindings {
  const errors: string[] = [];
  let memtest: RamFindings['memtest'] = null;
  for (const raw of text.split(/\r?\n/)) {
    const kind = ramLineKind(raw);
    if (!kind) continue;
    if (kind === 'memtest-ran') {
      const n = Number(/#\s*of\s+tests:\s*(\d+)/i.exec(raw)?.[1] ?? 0);
      memtest = { passes: Number.isFinite(n) ? n : 0 };
      continue;
    }
    const line = bare(raw);
    if (line && errors.length < 500) errors.push(line);
  }
  return { errors, memtest };
}

/** EDAC's counts on this PC: each memory controller's corrected and uncorrected errors since the start. */
export interface EdacCounts {
  controllers: number;
  ce: number;
  ue: number;
}

/** Whether the kernel line asked for the early memory test (memtest or memtest=N with N above 0), and how many passes. */
export function memtestAsked(cmdline: string): number | null {
  const m = /(?:^|\s)memtest(?:=(\d+))?(?=\s|$)/.exec(cmdline);
  if (!m) return null;
  if (m[1] === undefined) return 17;
  const n = Number(m[1]);
  return n > 0 ? n : null;
}

/** What was found, for the line. `watched`: whether the kernel's lines were there to read (start.sh's watcher). */
export interface RamWatch {
  watched: boolean;
  findings: RamFindings;
  edac: EdacCounts | null;
  /** Passes asked for on the kernel line (memtest=N), or null. */
  memtestAsked: number | null;
}

const firstFew = (lines: string[], n = 3) => lines.slice(0, n).map(l => (l.length > 160 ? `${l.slice(0, 157)}...` : l));

/**
 * The one line for the log, and whether it is a warning. `why`: what it was read for (at the start, after a failed
 * check). Says plainly when this PC cannot report RAM errors at all, so "none found" is never read as proof.
 */
export function ramWatchLine(w: RamWatch, why: string): { warn: boolean; text: string } {
  const errs = w.findings.errors;
  const edacErrs = w.edac ? w.edac.ce + w.edac.ue : 0;
  const can = w.edac && w.edac.controllers > 0
    ? `EDAC reports this PC's memory errors (${w.edac.controllers} memory controller${w.edac.controllers === 1 ? '' : 's'}: ${w.edac.ce} corrected, ${w.edac.ue} uncorrected since the start)`
    : 'this PC cannot report RAM errors to Linux (no EDAC memory controller: usual for a desktop board and RAM without ECC), so none found is no proof the RAM is good';
  const test = w.findings.memtest
    ? `the early memory test ran at this start (${w.findings.memtest.passes} pass${w.findings.memtest.passes === 1 ? '' : 'es'})${w.findings.errors.some(l => /bad mem addr/i.test(l)) ? ' and found bad areas, set aside' : ' and found no bad area'}`
    : w.memtestAsked
      ? 'memtest is on the kernel line but the early memory test left no line (a kernel without CONFIG_MEMTEST, or its lines gone from the log)'
      : 'the early memory test did not run at this start (memtest is not on the kernel line)';
  const head = `RAM errors (${why}):`;
  if (!w.watched && !w.edac?.controllers) return { warn: false, text: `${head} not read: the kernel's log is not watched on this PC yet (its start script watches it from the next start after an update). ${can[0].toUpperCase()}${can.slice(1)}.` };
  if (errs.length || edacErrs) {
    const n = errs.length || edacErrs;
    const said = errs.length ? ` First: ${firstFew(errs).join(' | ')}` : '';
    return { warn: true, text: `${head} ${n} found in the kernel's log since this start.${said}. ${can[0].toUpperCase()}${can.slice(1)}; ${test}.` };
  }
  return { warn: false, text: `${head} none in the kernel's log since this start${w.watched ? '' : ' (its log is not watched yet: EDAC counts only)'}. ${can[0].toUpperCase()}${can.slice(1)}; ${test}.` };
}

/** EDAC's counts, read from sysfs (readable by any user); null when there is no EDAC here. */
async function edacNow(dir = EDAC_DIR): Promise<EdacCounts | null> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter(n => /^mc\d+$/.test(n));
  } catch {
    return null;
  }
  const num = async (f: string) => Number((await readFile(f, 'utf8').catch(() => '0')).trim()) || 0;
  let ce = 0;
  let ue = 0;
  for (const n of names) {
    ce += (await num(join(dir, n, 'ce_count'))) + (await num(join(dir, n, 'ce_noinfo_count')));
    ue += (await num(join(dir, n, 'ue_count'))) + (await num(join(dir, n, 'ue_noinfo_count')));
  }
  return { controllers: names.length, ce, ue };
}

/** Where the readings come from (the real files; a test gives its own). */
export interface RamWatchFiles {
  watchFile?: string;
  watchOn?: string;
  edacDir?: string;
  cmdline?: string;
}

/** What Linux reported about the memory, read now; null off Linux. Never throws. */
export async function ramWatchNow(f: RamWatchFiles = {}, os = platform()): Promise<RamWatch | null> {
  if (os !== 'linux') return null;
  try {
    const on = await readFile(f.watchOn ?? RAM_WATCH_ON, 'utf8').then(() => true, () => false);
    const text = on ? await readFile(f.watchFile ?? RAM_WATCH_FILE, 'utf8').catch(() => '') : '';
    const cmd = await readFile(f.cmdline ?? '/proc/cmdline', 'utf8').catch(() => '');
    return { watched: on, findings: readKernelLines(text), edac: await edacNow(f.edacDir), memtestAsked: memtestAsked(cmd) };
  } catch {
    return null;
  }
}

/** The line, read now; null off Linux. Never throws. */
export async function ramWatchLineNow(why: string, f: RamWatchFiles = {}, os = platform()): Promise<{ warn: boolean; text: string } | null> {
  const w = await ramWatchNow(f, os);
  return w ? ramWatchLine(w, why) : null;
}
