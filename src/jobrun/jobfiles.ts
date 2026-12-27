// A job on disk: its plan, the step waiting for the person, its events (the room), and the packet each worker reads.
import { keptFromModels, stamp } from '../folders.ts';
import { createHash } from 'node:crypto';
import { appendFile, mkdir, readdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import * as jobs from '../jobs.ts';
import type { Job } from '../jobs.ts';
import * as ws from '../workspace.ts';
import * as externals from '../externalstore.ts';
import * as home from '../home.ts';
import * as memory from '../memory.ts';
import * as seats from '../seats.ts';
import type { StaffMember } from '../staff.ts';
import { writeAtomic } from '../atomic.ts';
import { projectBlock, projectRulesForModel } from '../rules.ts';
import { type NewEvent, d } from './shared.ts';
import { teamOf, teamWords } from './sizing.ts';
import type { Brain, StepResult } from '../jobrun.ts';
import { notSaved } from '../log.ts';

/** The folder a job's files are in: its project folder inside the workspace (made when missing), or the workspace. */
export async function jobRoot(job: { folder?: string; id?: string } | null | undefined): Promise<string> {
  // An existing folder the owner chose for this project (src/externalstore.ts): looked at again each time, as it may have
  // gone or become a link to somewhere not allowed. Never read from the plan, which is only a file in the workspace.
  const ext = job?.id ? externals.get(job.id) : null;
  if (ext) return externals.use(ext);
  const w = await d.workspaceDir();
  const f = job?.folder ? jobs.cleanProjectFolder(job.folder) : null;
  if (!f) return w;
  const full = join(w, ...f.split('/'));
  // A project folder that is a link (junction or symlink) to somewhere else would carry every write out of the workspace.
  const base = await realpath(w);
  const outside = (real: string) => real !== base && !real.startsWith(base + sep);
  const refused = () => new Error(`The project folder "${f}" is a link to a folder outside the workspace, so nothing is read or saved there. Move the project into the workspace, or pick that folder as the workspace.`);
  // The deepest part of it there already is checked before any folder is made (J2-21): a link on the way never has
  // folders made at the far end of it.
  let there = full;
  while (there !== w && dirname(there) !== there && !(await stat(there).then(() => true, () => false))) there = dirname(there);
  if (outside(await realpath(there))) throw refused();
  await mkdir(full, { recursive: true });
  if (outside(await realpath(full))) throw refused();
  return full;
}

// ---- The plan on disk ----

export async function loadJob(id: unknown): Promise<Job | null> {
  if (!jobs.validId(id)) return null;
  const r = await ws.read(await d.workspaceDir(), jobs.planPath(id));
  if ('error' in r) return null;
  try {
    // A byte-order mark at the start (a plan saved by another editor) is not part of it (stress test JOBS-S6c2).
    const job = JSON.parse(r.text.charCodeAt(0) === 0xfeff ? r.text.slice(1) : r.text) as Job;
    // Every step an object with a status, and a time it was saved: one plan edited by hand with a null step made the
    // whole job list fail; now that plan alone is listed as damaged (outside audit M6, 17 Dec 2026).
    const whole = job && job.id === id && typeof job.updated === 'string' && Array.isArray(job.steps) && job.steps.every(s => s && typeof s === 'object' && typeof s.status === 'string');
    return whole ? job : null;
  } catch {
    return null;
  }
}

export async function saveJob(job: Job): Promise<void> {
  job.updated = new Date().toISOString();
  const root = await d.workspaceDir();
  // Read again at the next listing, whatever the file's time says (two saves in one tick can keep the same time).
  plans.delete(join(root, 'jobs', job.id, 'plan.json'));
  const r = await ws.save(root, jobs.planPath(job.id), JSON.stringify(job, null, 2));
  plans.delete(join(root, 'jobs', job.id, 'plan.json'));
  if ('error' in r) throw new Error(r.error);
}

// ---- A step that came back and waits for the person: kept on disk, so Home and the job still show it after a reload ----

const waitingFile = async (id: string) => join(await d.workspaceDir(), 'jobs', id, 'waiting.json');

export async function loadWaiting(id: string): Promise<{ n: number; at: string; result: StepResult } | null> {
  try {
    const file = await waitingFile(id);
    const w = JSON.parse(await readFile(file, 'utf8'));
    if (!(w && Number.isInteger(w.n) && w.result && Array.isArray(w.result.files))) return null;
    // One kept by a TOMLIN before Save and Throw away named it has no time: it is known by its file's, the same at
    // each read while it waits, so a page that read it can still save it or throw it away (jobs round 3).
    if (typeof w.at !== 'string' || !w.at) w.at = (await stat(file)).mtime.toISOString();
    return w;
  } catch {
    return null;
  }
}

/**
 * Keeps what came back for step `n`, and says the time it is known by: a page's Save or Throw away names it, so a page
 * left open on an older result never saves or throws away a newer one (third audit CR11, CR12). `at` is given only to
 * keep the same result's time (the reviewer's answer added to it).
 */
export async function saveWaiting(id: string, n: number, result: StepResult, at = new Date().toISOString()): Promise<string> {
  const file = await waitingFile(id);
  await writeAtomic(file, JSON.stringify({ n, at, result }));
  return at;
}

/** Whether a page's Save or Throw away names the result waiting now: the same step and the same time. */
export const sameWaiting = (w: { n: number; at: string } | null, n: unknown, at: unknown): boolean => !!w && w.n === Number(n) && typeof at === 'string' && w.at === at;

export const clearWaiting = async (id: string) => rm(await waitingFile(id), { force: true }).catch(() => undefined);

// ---- Run and check: the project's files as they were before the last repair round. Kept on disk, so a repair that made
// the project worse is still put back after a restart between the repair and the next check ----

const beforeFile = async (id: string) => join(await d.workspaceDir(), 'jobs', id, 'verify-before.json');

/**
 * The files a repair round's steps may write, as they were before it: path to text, or null for a file that was not there
 * (one the repair makes, so putting back removes it). `repair`: the round's step numbers; `wrote`: each file those steps
 * saved, as a fingerprint of its text just after, so a file changed since (a hand edit) is never put back over. A
 * snapshot kept by an older TOMLIN has neither.
 */
export interface BeforeRepair { files: Record<string, string | null>; unkept?: string[]; repair?: number[]; wrote?: Record<string, string> }

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The files before the last repair round, or null when there is none or the file is not one of ours. */
export async function loadBeforeRepair(id: string): Promise<BeforeRepair | null> {
  try {
    const s: unknown = JSON.parse(await readFile(await beforeFile(id), 'utf8'));
    if (!isObj(s)) return null;
    if (isObj(s.files) && Object.values(s.files).every(v => typeof v === 'string' || v === null)) {
      const unkept = Array.isArray(s.unkept) ? s.unkept.filter((v): v is string => typeof v === 'string') : [];
      const repair = Array.isArray(s.repair) ? s.repair.filter((v): v is number => Number.isInteger(v)) : null;
      const wrote = isObj(s.wrote) && Object.values(s.wrote).every(v => typeof v === 'string') ? (s.wrote as Record<string, string>) : null;
      return { files: s.files as Record<string, string | null>, ...(unkept.length ? { unkept } : {}), ...(repair && wrote ? { repair, wrote } : {}) };
    }
    // Kept by an older TOMLIN: path to text only.
    return Object.values(s).every(v => typeof v === 'string') ? { files: s as Record<string, string> } : null;
  } catch {
    return null;
  }
}

export async function saveBeforeRepair(id: string, before: BeforeRepair): Promise<void> {
  await writeAtomic(await beforeFile(id), JSON.stringify(before));
}

/**
 * The files a repair round may write (its steps' own files: a step writes no other), read now: any text file of any kind
 * or length a step can save, and null for one not there yet. One there that cannot be read (over 1 MB) cannot be put
 * back, so it is named in `unkept`.
 */
export async function repairSnapshot(root: string, paths: string[]): Promise<{ files: Record<string, string | null>; unkept: string[] }> {
  const files: Record<string, string | null> = {};
  const unkept: string[] = [];
  for (const p of [...new Set(paths)]) {
    const r = await ws.read(root, p);
    if (!('error' in r)) files[p] = r.text;
    else if (await onDisk(root, p)) unkept.push(p);
    else files[p] = null;
  }
  return { files, unkept };
}

const fingerprint = (text: string | null): string => (text == null ? 'none' : createHash('sha256').update(text).digest('hex').slice(0, 32));

/** A file's text now as its fingerprint ('none': not there or not readable). */
async function printNow(root: string, rel: string): Promise<string> {
  const r = await ws.read(root, rel);
  return fingerprint('error' in r ? null : r.text);
}

/**
 * After a step's files are saved: when it is a step of the repair round waiting for its check, what it wrote is noted
 * (as read back), so undoing the repair later can tell the repair's text from a change made after it.
 */
export async function noteRepairWrote(id: string, root: string, n: number, paths: string[]): Promise<void> {
  try {
    const b = await loadBeforeRepair(id);
    if (!b?.repair?.includes(n) || !b.wrote) return;
    for (const p of paths) b.wrote[p] = await printNow(root, p);
    await saveBeforeRepair(id, b);
  } catch (e) {
    // The step is saved all the same; undoing the repair then leaves this file as it is (no note of what it wrote).
    console.error(`Job ${id}, step ${n + 1}: what the repair wrote was not noted (${(e as Error).message || String(e)})`);
  }
}

async function onDisk(root: string, rel: string): Promise<boolean> {
  const full = await ws.inside(root, rel, false);
  return !!full && stat(full).then(s => s.isFile(), () => false);
}

/**
 * Puts the files back as they were before the repair: each one's text again, and a file the repair made removed. Only
 * a file the repair wrote and that is still as it left it: one changed since (`changed`) is left as it is, and one the
 * repair wrote with no copy from before it is named in `unkept`. An older snapshot (no note of what the repair wrote)
 * puts back every file it holds, as before.
 */
export async function undoRepair(root: string, before: BeforeRepair): Promise<{ back: string[]; removed: string[]; stuck: string[]; changed: string[]; unkept: string[] }> {
  const back: string[] = [], removed: string[] = [], stuck: string[] = [], changed: string[] = [];
  const unkept = [...(before.unkept ?? [])];
  const wrote = before.wrote;
  if (wrote) for (const p of Object.keys(wrote)) if (!(p in before.files) && !unkept.includes(p)) unkept.push(p);
  for (const [p, was] of Object.entries(before.files)) {
    try {
      if (wrote) {
        // Not written by the repair: nothing of it to undo, and any change is someone else's.
        if (!(p in wrote)) continue;
        if ((await printNow(root, p)) !== wrote[p]) { changed.push(p); continue; }
      }
      if (was != null) {
        const r = await ws.save(root, p, was);
        if ('error' in r) stuck.push(p);
        else back.push(p);
      } else if (await onDisk(root, p)) {
        const full = await ws.inside(root, p, false);
        if (!full) { stuck.push(p); continue; }
        await rm(full, { force: true });
        removed.push(p);
      }
    } catch {
      stuck.push(p);
    }
  }
  return { back, removed, stuck, changed, unkept };
}

const listWords = (ps: string[]) => (ps.length > 6 ? `${ps.slice(0, 6).join(', ')} and ${ps.length - 6} more` : ps.join(', '));

/** What putting a repair back did, in words: what went back, what was removed, and what could not be. */
export function undoWords(u: { back: string[]; removed: string[]; stuck: string[]; changed?: string[]; unkept?: string[] }): string {
  const out: string[] = [];
  if (u.back.length) out.push(`${listWords(u.back)} ${u.back.length === 1 ? 'was' : 'were'} put back as before it`);
  if (u.removed.length) out.push(`${listWords(u.removed)}, made by it, ${u.removed.length === 1 ? 'was' : 'were'} removed`);
  if (u.stuck.length) out.push(`${listWords(u.stuck)} could not be put back`);
  if (u.changed?.length) out.push(`${listWords(u.changed)} changed after the repair wrote ${u.changed.length === 1 ? 'it' : 'them'}, so ${u.changed.length === 1 ? 'it was' : 'they were'} left as ${u.changed.length === 1 ? 'it is' : 'they are'}`);
  if (u.unkept?.length) out.push(`${listWords(u.unkept)} had no copy from before it and ${u.unkept.length === 1 ? 'was' : 'were'} left as ${u.unkept.length === 1 ? 'it is' : 'they are'}`);
  return out.length ? `${out.join('; ')}.` : 'No file of it needed putting back.';
}

export const clearBeforeRepair = async (id: string) => rm(await beforeFile(id), { force: true }).catch(() => undefined);

// ---- The job's events: appended by code as things happen; the job room is replayed from them ----

/** The most one job's events file holds (it is a record, kept with the job). */
export const MAX_EVENTS_BYTES = 20 * 2 ** 20;
const eventsFile = async (id: string) => join(await d.workspaceDir(), 'jobs', id, 'events.jsonl');

export async function loadEvents(id: string): Promise<home.JobEvent[]> {
  const text = await readFile(await eventsFile(id), 'utf8').catch(() => '');
  const out: home.JobEvent[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e && typeof e.type === 'string' && typeof e.at === 'string') out.push((e.type === 'step' || e.type === 'result' || e.type === 'review') && !Array.isArray(e.notes) ? { ...e, notes: [] } : e);
    } catch {
      // A line cut short by a crash is skipped; the rest of the room still shows.
    }
  }
  return out;
}

/**
 * A full events file cut to about half the cap: its first line (the plan), every note someone has not yet been given,
 * and the newest lines that fit, in their order. Job logic reads this file (which notes are still to be passed on, the
 * last event), so refusing new events at the cap would lose notes and the results that mark them used; keeping the
 * newest keeps both, and a note still waiting is never dropped however old it is.
 */
export function trimEvents(text: string, max = MAX_EVENTS_BYTES): string {
  const lines = text.split('\n').filter(l => l.trim());
  const parsed = lines.map(l => {
    try {
      return JSON.parse(l) as home.JobEvent;
    } catch {
      return null;
    }
  });
  const events = parsed.filter((e): e is home.JobEvent => !!e && typeof e.type === 'string');
  const roles = new Set(events.flatMap(e => (e.type === 'note' && Array.isArray(e.to) ? e.to.map(t => t.role ?? '') : [])));
  const waiting = new Set<string>();
  for (const role of roles) for (const n of home.pendingNotes(events.map(e => ((e.type === 'result' || e.type === 'review') && !Array.isArray(e.notes) ? { ...e, notes: [] } : e)), role)) waiting.add(n.id);
  const keep = new Set<number>(lines.length ? [0] : []);
  parsed.forEach((e, i) => {
    if (e?.type === 'note' && waiting.has(e.id)) keep.add(i);
  });
  let room = max / 2 - [...keep].reduce((n, i) => n + Buffer.byteLength(lines[i]) + 1, 0);
  for (let i = lines.length - 1; i > 0; i--) {
    if (keep.has(i)) continue;
    room -= Buffer.byteLength(lines[i]) + 1;
    if (room < 0) break;
    keep.add(i);
  }
  return lines.filter((_, i) => keep.has(i)).map(l => `${l}\n`).join('');
}

/** Each job's writes go one after another, so a cut never races an append. */
const writing = new Map<string, Promise<void>>();

/** Adds one event. A failure to write it never stops the job: the room is a record, the plan file is the state. */
export function addEvent(id: string, e: NewEvent, max = MAX_EVENTS_BYTES): Promise<void> {
  const run = (writing.get(id) ?? Promise.resolve()).then(() => writeEvent(id, e, max));
  writing.set(id, run);
  void run.then(() => {
    if (writing.get(id) === run) writing.delete(id);
  });
  return run;
}

async function writeEvent(id: string, e: NewEvent, max: number): Promise<void> {
  try {
    const file = await eventsFile(id);
    await mkdir(join(file, '..'), { recursive: true });
    const full = { at: new Date().toISOString(), ...e };
    const line = `${JSON.stringify(full)}\n`;
    // One job's record never grows past the cap (a job stuck in a loop must not fill the drive): when full, the oldest
    // lines go and the newest stay, so every new event is still kept.
    const size = await stat(file).then(x => x.size, () => 0);
    if (size + Buffer.byteLength(line) > max) await writeAtomic(file, trimEvents(await readFile(file, 'utf8').catch(() => ''), max) + line);
    else await appendFile(file, line);
    d.onEvent?.(id, full as home.JobEvent);
  } catch (err) {
    // Never a fault of the job (see above), but the log says so.
    notSaved('jobs', `the events of job ${id}`)(err);
  }
}

export const left = (job: Job) => job.steps.filter(s => s.status === 'todo').length;

/**
 * Plans read before, by file, with the file's time and size: one that did not change is not read again. Home is polled
 * every 3 s by each open window, and every poll read and parsed every job's plan (300 jobs: 0.4 s a poll, measured).
 */
const plans = new Map<string, { mtimeMs: number; size: number; job: Job | null }>();

/** The most jobs allJobs and listJobs give; the rest are counted (listed as "more"). */
export const JOBS_SHOWN = 30;

/** The newest JOBS_SHOWN jobs in the workspace, newest first: copies, so a caller that changes one never changes what is kept. */
export async function allJobs(): Promise<Job[]> {
  return (await jobsAndMore()).jobs;
}

/** allJobs, and how many older jobs were left out of it. */
export async function jobsAndMore(): Promise<{ jobs: Job[]; more: number }> {
  const root = await d.workspaceDir();
  const names = await readdir(join(root, 'jobs')).catch(() => [] as string[]);
  const out: Job[] = [];
  const seen = new Set<string>();
  for (const id of names.filter(jobs.validId)) {
    const file = join(root, 'jobs', id, 'plan.json');
    seen.add(file);
    const st = await stat(file).catch(() => null);
    if (!st) {
      plans.delete(file);
      continue;
    }
    let had = plans.get(file);
    if (!had || had.mtimeMs !== st.mtimeMs || had.size !== st.size) {
      had = { mtimeMs: st.mtimeMs, size: st.size, job: await loadJob(id) };
      plans.set(file, had);
    }
    if (had.job) out.push(had.job);
  }
  // A job removed, or another workspace picked: its plan is let go.
  for (const file of plans.keys()) if (!seen.has(file)) plans.delete(file);
  out.sort((a, b) => b.updated.localeCompare(a.updated));
  return { jobs: out.slice(0, JOBS_SHOWN).map(job => structuredClone(job)), more: Math.max(0, out.length - JOBS_SHOWN) };
}

export async function listJobs() {
  return (await listJobsAndMore()).jobs;
}

/** listJobs, and how many older jobs it left out (said beside the list, so no job goes missing without a word). */
export async function listJobsAndMore() {
  const all = await jobsAndMore();
  const good = all.jobs.map(job => ({ id: job.id, name: job.name ?? '', folder: job.folder ?? '', goal: job.goal, created: job.created, steps: job.steps.length, done: job.steps.filter(s => s.status === 'done').length, skipped: job.steps.filter(s => s.status === 'skipped').length, updated: job.updated, hidden: job.hidden === true, damaged: false }));
  return { jobs: [...good, ...(await damagedJobs())], more: all.more };
}

/**
 * Jobs whose plan.json is there but cannot be read as a plan (cut short, edited by hand): listed, marked damaged and
 * saying so, instead of dropped from every list without a word. Their name comes from project.json when it reads.
 */
async function damagedJobs() {
  const root = await d.workspaceDir();
  const out: { id: string; name: string; folder: string; goal: string; steps: number; done: number; skipped: number; updated: string; hidden: boolean; damaged: true }[] = [];
  for (const [file, had] of plans) {
    if (had.job) continue;
    const id = file.split(sep).at(-2) ?? '';
    if (!jobs.validId(id)) continue;
    const p = await readFile(join(root, 'jobs', id, 'project.json'), 'utf8').then(t => JSON.parse(t) as Record<string, unknown>).catch(() => null);
    const name = p && typeof p.name === 'string' ? p.name : '';
    out.push({ id, name: name || `Project ${id}`, folder: p && typeof p.folder === 'string' ? p.folder : '', goal: `Its plan (jobs/${id}/plan.json) is damaged and cannot be read. Mend the file in a text editor, or take the folder out of the workspace.`, steps: 0, done: 0, skipped: 0, updated: new Date(had.mtimeMs).toISOString(), hidden: false, damaged: true });
  }
  return out;
}

/** The job folder's web files as they would be after saving `proposed`, for the cross-file check. */
export async function webFiles(root: string, proposed: { path: string; text: string }[] = []): Promise<Record<string, string>> {
  const web: Record<string, string> = {};
  for (const f of (await ws.list(root)).filter(f => /\.(html?|m?js|css)$/i.test(f.path) && !f.path.startsWith('jobs/') && !keptFromModels(f.path)).slice(0, 40)) {
    const r = await ws.read(root, f.path);
    if (!('error' in r)) web[f.path] = r.text;
  }
  for (const f of proposed) web[f.path] = f.text;
  return web;
}

/** The plan plus how many model swaps the waiting steps need and about how long the loading takes. */
export async function jobView(job: Job) {
  const s = await d.store.settings();
  const team = teamOf(job);
  const doers = await teamWords(team);
  // Each kind of step's model on this PC when a hire does it (the strongest worker is left out: it is picked at the run).
  const local = (role: string) => {
    const m = whoModel(team, role);
    return m && !m.startsWith('remote:') && d.chatList().some(x => x.id === m) ? m : '';
  };
  // A model already loaded in a runner of its own (two or more chat models can be) needs no load.
  const swaps = jobs.swapCount(job.steps, d.chat.view.state === 'connected' ? d.chat.view.model : null, role => (d.runnerFor(local(role))?.view.state === 'connected' ? '' : local(role)));
  const seconds = swaps.loads.reduce((t, id) => t + (s.loadSeconds[`chat:${id}`] ?? Math.round((d.chatList().find(m => m.id === id)?.bytes ?? 0) / (150 * 2 ** 20)) + 4), 0);
  // The plan against the Scope card, by code: every F-number named is on the card, every one on the card is planned.
  const cards = await jobCards(job.id);
  return { job, team, doers, cards, swaps: swaps.swaps, swapSeconds: Math.round(seconds), names: swaps.loads.map(id => d.chatList().find(m => m.id === id)?.name ?? id), scopeChecks: cards ? seats.fnCheck(job.steps, cards.scope) : [] };
}

/** The first-choice model of the hire who does a kind of step on this team ('' for the strongest worker). */
function whoModel(team: jobs.Team, role: string): string {
  const seat = role === 'writer' ? team.writer : team.coder;
  const pick = seat === 'none' ? team.pm : seat === 'default' ? '' : seat;
  if (seat === 'none' && !pick) return '';
  const hire = d.staff.list().find(m => (pick ? m.id === pick : m.role === role)) ?? (seat === 'default' && team.pm ? d.staff.list().find(m => m.id === team.pm) : undefined);
  return hire?.model ?? '';
}

/** A project saved by Start project or made on Home: its cards go to the planner first; the plan keeps its id, name, folder and team. */
export async function projectCards(id: unknown): Promise<{ id: string; goal: string; cards: { scope: string; design: string }; name: string; folder: string; team: unknown } | { error: string }> {
  if (!jobs.validId(id)) return { error: 'There is no such project in this workspace.' };
  const root = await d.workspaceDir();
  if (!('error' in (await ws.read(root, jobs.planPath(id))))) return { error: 'This project already has a plan: open it in Jobs.' };
  const [scope, design, meta] = await Promise.all(['scope.md', 'design.md', 'project.json'].map(f => ws.read(root, `jobs/${id}/${f}`)));
  if ('error' in scope || 'error' in design || 'error' in meta) return { error: 'That project is missing its Scope card or design brief: start it again from Home.' };
  let p: Record<string, unknown> & { answers?: { statement?: unknown } };
  try {
    p = JSON.parse(meta.text);
  } catch {
    return { error: 'That project\'s project.json is damaged: start it again from Home.' };
  }
  // Made on Home: the prompt is the goal; from Start project: the idea said back in one line.
  const goal = String(p.prompt || p.about || p.answers?.statement || '').slice(0, 1500);
  return { id, goal, cards: { scope: scope.text, design: design.text }, name: String(p.name ?? ''), folder: jobs.cleanProjectFolder(p.folder) ?? '', team: p.team ?? null };
}

/** A job's Scope card and design brief, when it came from Start project (the job folder is the project folder). */
async function jobCards(id: string): Promise<{ scope: string; design: string } | null> {
  const root = await d.workspaceDir();
  const [scope, design] = await Promise.all(['scope.md', 'design.md'].map(f => ws.read(root, `jobs/${id}/${f}`)));
  return 'error' in scope || 'error' in design ? null : { scope: scope.text, design: design.text };
}

/**
 * The front of a job packet, sized to the model that receives it: the Scope card and design brief first, then the
 * team notebook and (for a step a hire runs) that hire's own notebook.
 */
export async function packetFront(id: string, ctx: number, hire: StaffMember | null, topic: string, cards?: { scope: string; design: string } | null): Promise<memory.Front> {
  const [c, team, own] = await Promise.all([cards !== undefined ? cards : jobCards(id), d.notebooks.read('team'), hire ? d.notebooks.read(`staff:${hire.id}`) : null]);
  const front = memory.jobFront(ctx, c, team, own, topic, hire ? `${hire.name.split(/\s+/)[0]}'s memory` : undefined);
  // The project's own rules (src/rules.ts), fitted to the model: a small context gets the first lines only.
  const mine = projectBlock((await projectRulesForModel(await d.workspaceDir(), id)).text);
  if (!mine) return front;
  const text = memory.fitLines(mine, ctx <= 4096 ? 500 : 1500);
  return { text: front.text ? `${front.text}

${text}` : text, parts: [...front.parts, { key: 'rules', label: 'Project rules', chars: text.length, tokens: Math.ceil(text.length / memory.CHARS_PER_TOKEN), state: text.length < mine.length ? 'cut' : 'whole' }] };
}

/**
 * The handoff card: what the worker of a step is given, written by code before the step runs and saved in the job
 * folder (jobs/<id>/<date and time> handoff-step-<n>.md, so they sort by time), so anyone can open the folder and see it. The file texts are shown as
 * their sizes only (the files themselves are in the workspace).
 */
/** "2026-10-04 11:50" in this PC's own time. */
function localStamp(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}`;
}

export async function saveHandoff(job: Job, i: number, brain: Brain, parts: memory.Part[], system: string, user: string): Promise<void> {
  const step = job.steps[i];
  const body = user.replace(/=== FILE: (.+?) ===\n([\s\S]*?)\n=== END FILE ===/g, (_m, path: string, text: string) => `=== FILE: ${path} === [the current file, ${text.length.toLocaleString()} characters] === END FILE ===`);
  const table = parts.length ? parts.map(p => `| ${p.label} | ${p.chars.toLocaleString()} | ${p.state}${p.note ? ` (${p.note})` : ''} |`).join('\n') : '| Nothing (no project cards, notebooks empty) | 0 | none |';
  const card = [
    `# Handoff card: step ${i + 1} of ${job.steps.length}, ${step.title}`,
    `Written by TOMLIN (by code, not by a model) on ${localStamp()}, for ${brain.label} (context ${brain.ctx.toLocaleString()} tokens). Below is what the worker reads; the worker keeps nothing after the step.`,
    `## The front of the packet\n\n| Part | Characters | Sent |\n|---|---|---|\n${table}`,
    `## The instructions (system)\n\n${system}`,
    `## The step (message)\n\n${body}`,
  ].join('\n\n');
  await ws.save(await d.workspaceDir(), `jobs/${job.id}/${stamp()} handoff-step-${i + 1}.md`, `${card}\n`).catch(notSaved('jobs', `handoff-step-${i + 1}.md`));
}
