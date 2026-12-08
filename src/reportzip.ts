// "Download report (.zip)" in the Report a problem window: one zip a person can look through and then send to someone
// who helps. It holds summary.txt (what happened, what TOMLIN said, then each PC: its version, whether it answers, its
// [pc] line, today's warnings by kind, its last speed tests and its recent load faults) and the last 5 days of log
// files of this PC and of each linked PC that answers. The PCs are called "This PC", "Linked PC 1", "Linked PC 2":
// never by their names. Every text goes through scrub (src/report.ts) with the names to hide, so names, emails,
// addresses, folders under a user name and keys are taken out. No chat text, prompt, file, note or settings file is
// in it: only the facts passed in here, and the log, which holds none of those (src/log.ts). Pure but for writing the
// zip; the server gathers the facts (src/server/reportzip.ts). Tested in test/reportzip.test.ts.
import { MAX_NOTE, scrub } from './report.ts';
import { newestPcLine } from './pcline.ts';
import { pcWarnings } from './pcwarnings.ts';
import { writeZip, type ZipItem } from './zip.ts';

/** How many days of log go in. */
export const REPORT_DAYS = 5;
/** The most speed tests and load faults said for one PC. */
export const MAX_TESTS = 8;
export const MAX_FAULTS = 6;

/** One try of a speed test (src/finderrun.ts RowRun), as the summary says it. */
export interface SpeedRow {
  name: string;
  state: string;
  /** Tokens a second on the fixed prompt, and asked the way a chat asks; null: not timed. */
  write: number | null;
  chat: number | null;
  /** Why it failed or was not tried. */
  why: string;
}

/** A model's last speed test on a PC. */
export interface SpeedTest {
  model: string;
  /** When it ran (ISO), Quick or Full, and how it ended. */
  at: string;
  size: string;
  state: string;
  /** The runner the model runs on there (its build and what it runs on), when known. */
  runner: string;
  rows: SpeedRow[];
  /** The row recommended, by name; '' when none. */
  best: string;
  /** The setup saved from a test ("Go with this config"): when, TOMLIN's build, the runner, the card and its figures. */
  found: { at: string; build: string; runner: string; card: string; write: number; read: number } | null;
}

/** A model that would not load or whose runner stopped (data/run-history.json), with the runner's own last lines. */
export interface LoadFault {
  at: string;
  model: string;
  runner: string;
  kind: string;
  fault: string;
  detail: string;
}

export interface PcDay {
  day: string;
  lines: string[];
  /** The day held more lines than were taken; `most`: how many were taken at most. */
  cut: boolean;
  most?: number;
}

/** One PC in the report. */
export interface ReportPc {
  /** "This PC", "Linked PC 1": what it is called in the zip (its folder under logs/ is made from it: "linked-pc-1"). */
  label: string;
  version: string;
  answering: boolean;
  /** Its [pc] line (src/pcline.ts); '' when its log has none. */
  pcLine: string;
  /** Its log by day, newest first (at most REPORT_DAYS are used). Unset: its logs are not in this zip. */
  days?: PcDay[];
  /** Today's lines, for the warnings count (unset: not read). */
  today?: string[];
  speed?: SpeedTest[];
  faults?: LoadFault[];
  /** Anything else worth saying: it did not answer, its TOMLIN is too old to send a day. */
  notes?: string[];
}

export interface ReportZipFacts {
  version: string;
  build?: string;
  now: Date;
  /** What the person typed under "What happened", and what TOMLIN said went wrong. */
  note?: string;
  fault?: string;
  pcs: ReportPc[];
  /** Words to hide wherever they stand: the Windows user name, computer names, the names PCs go by. */
  names: string[];
}

const two = (n: number) => String(n).padStart(2, '0');

/** "tomlin-report-2.2.30-2026-12-08-1405.zip" (local time). */
export function reportZipName(version: string, now = new Date()): string {
  const v = String(version).replace(/[^0-9A-Za-z.-]/g, '').slice(0, 20) || '0';
  return `tomlin-report-${v}-${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}.zip`;
}

/** A PC's folder name from its label: "Linked PC 2" is "linked-pc-2". */
export const folderOf = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** The names in the zip for the PCs linked as this PC's own, in the order given: "Linked PC 1", "Linked PC 2"... */
export const linkedLabel = (k: number) => `Linked PC ${k + 1}`;

const when = (iso: string) => {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return 'date not known';
  const d = new Date(t);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};
const rate = (n: number | null) => (n === null || !Number.isFinite(n) ? null : `${Math.round(n * 10) / 10} tok/s`);
const oneLine = (s: unknown, max = 600) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function speedLines(t: SpeedTest): string[] {
  const out = [`  ${oneLine(t.model, 120)}: ${t.size === 'full' ? 'Full' : 'Quick'} test on ${when(t.at)}, ${oneLine(t.state, 20) || 'state not known'}${t.runner ? `; runner: ${oneLine(t.runner, 120)}` : ''}`];
  for (const r of t.rows.slice(0, 20)) {
    const w = rate(r.write);
    const c = rate(r.chat);
    const figures = w || c ? `writes ${w ?? 'not timed'}, as a chat asks ${c ?? 'not timed'}` : '';
    const why = r.state !== 'done' || !figures ? `${oneLine(r.state, 20)}${r.why ? `: ${oneLine(r.why, 300)}` : ''}` : '';
    out.push(`    - ${oneLine(r.name, 120)}${r.name === t.best && t.best ? ' (recommended)' : ''}: ${[figures, why].filter(Boolean).join('; ') || 'no figures'}`);
  }
  if (!t.rows.length) out.push('    (no rows were kept)');
  out.push(t.found
    ? `    Saved setup: found ${when(t.found.at)} with TOMLIN build ${oneLine(t.found.build, 20) || 'not known'}, runner ${oneLine(t.found.runner, 40)}, on ${oneLine(t.found.card, 80)}: writes ${rate(t.found.write) ?? 'not timed'}, reads ${rate(t.found.read) ?? 'not timed'}`
    : '    Saved setup: none from a speed test');
  return out;
}

function pcLines(p: ReportPc): string[] {
  const out = [`== ${p.label} ==`, `TOMLIN ${p.version || 'version not known'}`, `State: ${p.answering ? 'answering' : 'not answering'}`];
  out.push(`[pc] ${p.pcLine || '(its log has no [pc] line: its TOMLIN is from before that line, or has not started since)'}`);
  if (p.today) {
    const w = pcWarnings(p.today, { most: 0 });
    out.push(`Warnings today: ${w.total ? `${w.total} (${w.kinds.map(k => `${k.title}: ${k.count}`).join('; ')})` : 'none'}`);
  } else if (p.days) out.push('Warnings today: not read');
  if (p.speed) {
    out.push(p.speed.length ? 'Last speed tests:' : 'Last speed tests: none kept for a model loaded or tested lately');
    for (const t of p.speed.slice(0, MAX_TESTS)) out.push(...speedLines(t));
  }
  if (p.faults) {
    out.push(p.faults.length ? 'Recent load faults:' : 'Recent load faults: none');
    for (const f of p.faults.slice(0, MAX_FAULTS)) {
      out.push(`  ${when(f.at)} ${oneLine(f.model, 120)} on ${oneLine(f.runner, 120) || 'a runner not known'} (${oneLine(f.kind, 30)}): ${oneLine(f.fault)}`);
      for (const l of String(f.detail ?? '').split(/\r?\n/).map(x => x.trim()).filter(Boolean).slice(-12)) out.push(`      ${l.slice(0, 400)}`);
    }
  }
  if (p.days) {
    const days = p.days.slice(0, REPORT_DAYS).filter(d => d.lines.length);
    out.push(days.length ? `Log files: ${days.map(d => `${d.day} (${d.lines.length} line${d.lines.length === 1 ? '' : 's'}${d.cut ? `, cut to the last ${(d.most ?? d.lines.length).toLocaleString('en-GB')}` : ''})`).join(', ')}` : 'Log files: none (nothing was logged in the last 5 days, or it could not be read)');
  }
  for (const n of p.notes ?? []) out.push(`Note: ${oneLine(n, 400)}`);
  return out;
}

/** summary.txt, already scrubbed. */
export function summaryText(f: ReportZipFacts): string {
  const s = (x: string) => scrub(x, f.names);
  const note = String(f.note ?? '').slice(0, MAX_NOTE).trim();
  const fault = String(f.fault ?? '').slice(0, 1000).trim();
  const out = [
    `TOMLIN report, made ${when(f.now.toISOString())} by TOMLIN ${f.version}${f.build ? ` (build ${f.build})` : ''}`,
    'Names of people and PCs, emails, addresses, folders under a user name and keys were taken out. No chat text, prompt, file, note or settings file is in this zip.',
    '',
    'What happened',
    note || '(not described)',
    '',
  ];
  if (fault) out.push('What TOMLIN said', fault, '');
  for (const p of f.pcs) out.push(...pcLines(p), '');
  return `${s(out.join('\n'))}\n`;
}

/** Every file of the zip: summary.txt, then logs/<pc>/<day>.log, each scrubbed. */
export function reportItems(f: ReportZipFacts): ZipItem[] {
  const at = f.now.getTime();
  const items: ZipItem[] = [{ name: 'summary.txt', data: Buffer.from(summaryText(f), 'utf8'), mtimeMs: at }];
  for (const p of f.pcs) {
    for (const d of (p.days ?? []).slice(0, REPORT_DAYS)) {
      if (!d.lines.length || !/^\d{4}-\d{2}-\d{2}$/.test(d.day)) continue;
      items.push({ name: `logs/${folderOf(p.label)}/${d.day}.log`, data: Buffer.from(`${scrub(d.lines.join('\n'), f.names)}\n`, 'utf8'), mtimeMs: at });
    }
  }
  return items;
}

/** A linked PC's answer when asked for its log (src/jobrun/links.ts nodeLog). */
export type LinkedLogAnswer = { state: 'on'; day: string; lines: string[]; days: string[]; todayOnly?: true } | { state: 'old' | 'off' | 'gone'; error?: string };

/**
 * A linked PC's log for the report, read over the link the way its window's Log part reads it: each of `days` (newest
 * first, at most REPORT_DAYS) asked for in turn, `most` lines of each (the most the link carries at once), and its
 * newest [pc] line. A PC that does not answer, or whose TOMLIN is from before the log could be asked for, is said in
 * `notes`. `ask` is nodeLog for that PC.
 */
export async function linkedLog(ask: (lines: number, o: { day?: string; find?: string }) => Promise<LinkedLogAnswer>, days: string[], most: number): Promise<{ answering: boolean; days: PcDay[]; pcLine: string; notes: string[] }> {
  const out: PcDay[] = [];
  const notes: string[] = [];
  let has: string[] | null = null;
  let answering = true;
  for (const day of days.slice(0, REPORT_DAYS)) {
    // Its own list of the days it has a file for (from its first answer) saves asking for the others.
    if (has && !has.includes(day)) continue;
    const got = await ask(most, { day });
    if (got.state !== 'on') {
      if (got.state === 'old') notes.push('Its TOMLIN is from before a log could be read over the link, so its log is not in this zip.');
      else if (out.length) notes.push(`It stopped answering while its log was read, so the days before ${out[out.length - 1].day} are not in this zip.`);
      else {
        answering = false;
        notes.push('It did not answer, so its log is not in this zip.');
      }
      break;
    }
    if (got.todayOnly) {
      // A TOMLIN from before days could be asked for sends today's lines whatever the day.
      if (got.lines.length) out.push({ day: got.day || day, lines: got.lines, cut: got.lines.length >= most, most });
      notes.push('Its TOMLIN is from before a day could be asked for, so only today\'s log is in this zip.');
      break;
    }
    if (got.days.length) has = got.days;
    if (got.lines.length) out.push({ day: got.day || day, lines: got.lines, cut: got.lines.length >= most, most });
  }
  let pcLine = '';
  for (const d of out) {
    pcLine = newestPcLine(d.lines);
    if (pcLine) break;
  }
  // The line is the first of a day, and the end of a long day does not reach it: asked for by its mark.
  for (const d of pcLine ? [] : out) {
    const got = await ask(5, { day: d.day, find: '[pc]' });
    if (got.state !== 'on') break;
    pcLine = newestPcLine(got.lines);
    if (pcLine || got.todayOnly) break;
  }
  return { answering, days: out, pcLine, notes };
}

/** Writes the zip to `file`. Gives the names of the files in it. */
export async function writeReportZip(file: string, f: ReportZipFacts): Promise<string[]> {
  const items = reportItems(f);
  await writeZip(file, items);
  return items.map(i => i.name);
}
