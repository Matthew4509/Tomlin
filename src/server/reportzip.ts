// "Download report (.zip)" (src/reportzip.ts has what is in it and the scrubbing): the facts gathered on this PC and
// over the links, the zip made in a temp folder, sent to the browser as a download and deleted. Only this PC's log,
// run history and speed test figures are read, and a linked PC's log and its last speed test over its link: no chat,
// prompt, file, note or settings file.
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { hostname, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { FinderRun } from '../finderrun.ts';
import { MAX_TAIL, REPORT_DAY_LINES, dayLines, keptDays } from '../log.ts';
import { MAX_FAULTS, MAX_TESTS, REPORT_DAYS, linkedLabel, linkedLog, reportZipName, writeReportZip, type LoadFault, type ReportPc, type ReportZipFacts, type SpeedTest } from '../reportzip.ts';
import type { RunFound } from '../store.ts';
import { tuneOn } from '../jobrun/copies.ts';
import { BUILD, SECURITY_HEADERS, VERSION, json, pcLineHere, pcProfiles, runtimes, store } from './core.ts';
import { history, thisPc } from './faults.ts';
import { savedTests } from './finder.ts';
import { jobRoutes } from './jobs.ts';
import { chatList, runOf, runnerFor } from './panes.ts';

/** A speed test older than this is said only for a model that is loaded now. */
const TEST_DAYS = 30;
/** Load faults older than this are left out. */
const FAULT_DAYS = 14;

/**
 * The words to hide in a report (src/report.ts scrub): the Windows user name, this computer's name, the name this PC
 * goes by on the network, and for each linked PC the name it is called here, its own name, its computer's name, the
 * name typed for it in its window, and a host name in its address.
 */
export async function reportNames(): Promise<string[]> {
  const names: (string | undefined)[] = [process.env.USERNAME, process.env.USER, process.env.COMPUTERNAME, hostname()];
  try {
    names.push(userInfo().username);
  } catch {
    // No user name to hide on this PC.
  }
  const share = jobRoutes.shareView().name;
  if (share !== 'Worker PC') names.push(share);
  for (const r of (await store.settings()).remotes) {
    names.push(r.name, r.computer, jobRoutes.lastHello(r.id)?.name);
    const host = URL.parse(r.url)?.hostname ?? '';
    // An address made of numbers is taken out by its shape; a host name is a name.
    if (host && !/^[\d.:[\]]+$/.test(host) && host !== 'localhost') names.push(host, host.split('.')[0]);
  }
  for (const p of Object.values(await pcProfiles.all().catch(() => ({})))) names.push((p as { name?: string }).name);
  return [...new Set(names.map(n => String(n ?? '').trim()).filter(Boolean))];
}

const runnerName = (pin: string) => runtimes.pins[pin]?.name ?? pin;

function speedOf(model: string, pc: string, modelId: string, k: { at: string; size: string; run: FinderRun }, found: RunFound | null): SpeedTest {
  const runs = history.rows(pc, modelId)[0];
  return {
    model,
    at: k.at,
    size: k.size,
    state: String(k.run.state ?? ''),
    runner: runs ? runnerName(runs.runner) : '',
    rows: (k.run.rows ?? []).map(r => ({ name: String(r.name ?? r.id ?? ''), state: String(r.state ?? ''), write: typeof r.write === 'number' ? r.write : null, chat: typeof r.chat === 'number' ? r.chat : null, why: r.state === 'done' ? '' : String(r.why ?? '') })),
    best: (k.run.rows ?? []).find(r => r.id === k.run.best)?.name ?? '',
    found,
  };
}

const faultsOf = (pc: string, now: Date): LoadFault[] => history.recent({ pc, since: now.getTime() - FAULT_DAYS * 86_400_000, limit: MAX_FAULTS }).map(f => ({ at: f.at, model: f.modelName || f.model, runner: f.runnerName || f.runner, kind: f.kind, fault: f.fault, detail: f.detail }));

/** This PC, whole. */
async function herePc(now: Date): Promise<ReportPc> {
  const days = keptDays(now).slice(0, REPORT_DAYS).map(d => ({ ...dayLines(d, REPORT_DAY_LINES, now), most: REPORT_DAY_LINES }));
  const s = await store.settings();
  const names = new Map(chatList().map(m => [m.id, m.name]));
  const since = now.getTime() - TEST_DAYS * 86_400_000;
  const speed = Object.entries(await savedTests().catch(() => ({} as Awaited<ReturnType<typeof savedTests>>)))
    .filter(([id, k]) => !!runnerFor(id) || Date.parse(k.at) >= since)
    .sort((a, b) => Date.parse(b[1].at) - Date.parse(a[1].at))
    .slice(0, MAX_TESTS)
    .map(([id, k]) => speedOf(names.get(id) ?? id, thisPc(), id, k, s.run[id] ? runOf(s, id).found ?? null : null));
  return { label: 'This PC', version: VERSION, answering: true, pcLine: pcLineHere(), days, today: days[0]?.lines ?? [], speed, faults: faultsOf(thisPc(), now) };
}

type LinkRow = Awaited<ReturnType<typeof jobRoutes.remoteStatus>>[number];

/** A linked PC: its log over the link, and the speed test of the model it has loaded, when it lets this PC ask. */
async function linkedPc(r: LinkRow, label: string, now: Date): Promise<ReportPc> {
  const last = jobRoutes.lastHello(r.id);
  const version = (r.ok && 'version' in r ? String(r.version ?? '') : '') || (last?.version ? `${last.version} (when it last answered)` : '');
  const faults = faultsOf(r.name, now);
  if (!r.ok) return { label, version, answering: false, pcLine: '', days: [], faults, notes: ['It did not answer, so its log is not in this zip.'] };
  const log = await linkedLog((lines, o) => jobRoutes.nodeLog(r.id, lines, o), keptDays(now).slice(0, REPORT_DAYS), MAX_TAIL);
  // Today's lines for the warnings count: none when it answered with nothing for today, not read when its log could not be.
  const today = log.days.find(d => d.day === keptDays(now)[0])?.lines ?? (log.days.length || !log.notes.length ? [] : undefined);
  const speed: SpeedTest[] = [];
  const notes = [...log.notes];
  const model = 'model' in r && typeof r.model === 'string' ? r.model : '';
  if (log.answering && model) {
    try {
      const got = await tuneOn({ action: 'preview', pc: r.id, model, offers: false });
      const b = got.body as { name?: unknown; last?: { at?: unknown; size?: unknown; run?: FinderRun } | null; found?: RunFound | null; error?: unknown };
      if (got.status === 200 && b.last?.run && Array.isArray(b.last.run.rows)) speed.push(speedOf(String(b.name ?? model), r.name, model, { at: String(b.last.at ?? ''), size: String(b.last.size ?? ''), run: b.last.run }, b.found ?? null));
      else if (got.status !== 200) notes.push(`Its last speed test could not be read: ${String(b.error ?? `it answered ${got.status}`)}`);
    } catch (e) {
      notes.push(`Its last speed test could not be read: ${(e as Error).message}`);
    }
  }
  return { label, version, answering: log.answering, pcLine: log.pcLine, days: log.days, ...(today ? { today } : {}), speed, faults, notes };
}

/**
 * The report's facts. `only`: a linked PC's id, for its warning-sign window: that PC alone, with this PC's [pc] line
 * for context. Null when `only` names no PC linked as this PC's own (a guest link's PC is never in a report).
 */
export async function reportFacts(o: { note?: string; fault?: string; only?: string }, now = new Date()): Promise<ReportZipFacts | null> {
  const linked = (await jobRoutes.remoteStatus()).filter(r => r.role !== 'guest');
  const base = { version: VERSION, build: BUILD ? BUILD.slice(0, 7) : undefined, now, note: o.note, fault: o.fault, names: await reportNames() };
  if (o.only) {
    const k = linked.findIndex(r => r.id === o.only);
    if (k < 0) return null;
    return { ...base, pcs: [{ label: 'This PC', version: VERSION, answering: true, pcLine: pcLineHere(), notes: ['This report is about one linked PC: only this PC\'s [pc] line is given, for context.'] }, await linkedPc(linked[k], linkedLabel(k), now)] };
  }
  // The PCs are asked together: one that is slow to answer does not hold the others up.
  const pcs = await Promise.all([herePc(now), ...linked.map((r, k) => linkedPc(r, linkedLabel(k), now))]);
  return { ...base, pcs };
}

/** One at a time: a second press while one is being made is told to wait. */
let making = false;

/**
 * Answers with the zip as a download. Only TOMLIN's own page may ask: a page sends its Origin (checked against this
 * PC's own address before any route, src/server.ts), a program on this PC or an app key's call sends none.
 */
export async function sendReportZip(req: IncomingMessage, res: ServerResponse, o: { note?: string; fault?: string; only?: string }): Promise<void> {
  if (!req.headers.origin) return json(res, 403, { error: 'Only TOMLIN\'s own page downloads a report.' });
  if (making) return json(res, 409, { error: 'A report is being made now. Wait for it to finish.' });
  making = true;
  let dir = '';
  try {
    const now = new Date();
    const facts = await reportFacts(o, now);
    if (!facts) return json(res, 404, { error: 'That PC is not linked to this one any more (or it is a guest link, which a report never reads).' });
    dir = await mkdtemp(join(tmpdir(), 'tomlin-report-'));
    const name = reportZipName(VERSION, now);
    const file = join(dir, name);
    await writeReportZip(file, facts);
    res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': 'application/zip', 'content-length': String((await stat(file)).size), 'content-disposition': `attachment; filename="${name}"` });
    await pipeline(createReadStream(file), res);
  } finally {
    making = false;
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}
