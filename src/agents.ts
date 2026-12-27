// The standing jobs kept on this PC (data/agents.json) and their runs: what the Agents page lists, what the timer looks
// at, and what Home's lines come from. A job is a recipe (src/recipe.ts), the fingerprint it was approved with, whether
// it is paused, and when each trigger fires next. A run is a line: when, what started it, how it ended, its one-line
// result, where its report is, and what was held. Pure parts, tested in test/agents.test.ts; the server keeps the file
// (src/server/agents.ts).
import { cleanRecipe, recipeHash, type AgentTool, type Recipe } from './recipe.ts';
import { FILES_SEEN_MOST, afterMatches, dueNow, nextTime, timed, triggerWords, type Trigger } from './agenttriggers.ts';
import { cleanPageState, type PageState } from './pagewatch.ts';

export type RunState = 'waiting' | 'running' | 'done' | 'held' | 'budget' | 'failed' | 'skipped' | 'stopped';
export const RUN_STATES: RunState[] = ['waiting', 'running', 'done', 'held', 'budget', 'failed', 'skipped', 'stopped'];
export const RUN_FINISHED: RunState[] = ['done', 'held', 'budget', 'failed', 'skipped', 'stopped'];

export interface Job {
  id: string;
  recipe: Recipe;
  /** The recipe's fingerprint when he approved it; a job runs only while it matches (any change needs approving again). */
  approved: string | null;
  approvedAt?: string;
  paused: boolean;
  /** When each trigger fires next (ms on this PC's clock; null: not by the clock, or a Once that has fired). */
  next: (number | null)[];
  /** Each file trigger's files seen so far (by trigger index). */
  seen: Record<string, string[]>;
  /** The trigger indexes whose seen list this TOMLIN wrote, every name kept (an older one cut it at 2,000: Q02). */
  seenKept?: string[];
  /** A page watch's pages as last looked at (their kept lines are in data/agent-pages/<job>.json). */
  watch?: PageState[];
  /** "Send its summary to my phone" (N3): his tick on the job, not part of the recipe (no approval needed). */
  phone?: boolean;
  /** "Next run, also: ..." (N4): his one-off note, given to the next run's brief only, then cleared. Not a recipe change. */
  nextNote?: { text: string; at: string };
  /** On a node: the link of the admin PC that set it (its keep, src/jobrun/node.ts keepOf). It ends with that link. */
  link?: string;
  made: string;
  changed: string;
}

export interface HeldNote { what: string; tool?: AgentTool; never?: boolean }

export interface Run {
  id: string;
  job: string;
  /** The job's and agent's names as they were (a job deleted later still reads). */
  name: string;
  agent: string;
  agentName: string;
  by: string;
  /** A file that landed, for a file trigger. */
  file?: string;
  state: RunState;
  added: string;
  started?: string;
  ended?: string;
  line: string;
  /** report.md, relative to the workspace. */
  report?: string;
  held: HeldNote[];
  /** The queue item that runs it. */
  queue?: string;
  /** Read on Home. */
  seen?: boolean;
  /** Collected from a linked PC: its name. */
  from?: string;
  /** While it waited: why its PC counted as in use by a person (src/pcbusy.ts's fixed words), for the skip line. */
  heldWhy?: string;
  /** Started by "After": the jobs whose runs led to it, first to last. None of them is started again from it (Q01). */
  chain?: string[];
}

export interface AgentsFile {
  jobs: Job[];
  runs: Run[];
  /** Runs collected from each linked PC (by PC id): their run ids. */
  collected: Record<string, string[]>;
}

export const EMPTY_FILE: AgentsFile = { jobs: [], runs: [], collected: {} };
export const JOBS_MOST = 50;
export const RUNS_KEPT = 500;

const s = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
const id = (v: unknown) => (typeof v === 'string' && /^[\w-]{1,40}$/.test(v) ? v : '');

/**
 * A job's id as kept: a damaged one (a number, a name with odd characters, edited by hand) is mended, not a reason to
 * drop the job and its recipe at the next save. A job with a recipe and no usable id at all is given a new one.
 */
function jobId(v: unknown): string {
  if (id(v)) return v as string;
  const t = typeof v === 'string' || typeof v === 'number' ? String(v).replace(/[^\w-]/g, '').slice(0, 40) : '';
  return t || `job-${crypto.randomUUID().slice(0, 12)}`;
}

export function cleanJob(raw: unknown): Job | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const o = { ...(raw as Record<string, unknown>) };
  // Mended only when there is a recipe to keep; a bad id with nothing else is nothing.
  if (!id(o.id) && !(o.recipe && typeof o.recipe === 'object')) return null;
  o.id = jobId(o.id);
  const recipe = cleanRecipe(o.recipe).recipe;
  const next = Array.isArray(o.next) ? o.next.map(x => (typeof x === 'number' && Number.isFinite(x) ? x : null)) : [];
  const seen: Record<string, string[]> = {};
  if (o.seen && typeof o.seen === 'object') for (const [k, v] of Object.entries(o.seen as Record<string, unknown>)) if (/^\d$/.test(k) && Array.isArray(v)) seen[k] = v.filter((x): x is string => typeof x === 'string').slice(-FILES_SEEN_MOST);
  const watch = (Array.isArray(o.watch) ? o.watch : []).map(cleanPageState).filter((x): x is PageState => !!x).slice(0, 10);
  const seenKept = Array.isArray(o.seenKept) ? [...new Set(o.seenKept.filter((x): x is string => typeof x === 'string' && /^\d$/.test(x)))] : [];
  return { id: o.id as string, recipe, approved: typeof o.approved === 'string' ? o.approved : null, ...(typeof o.approvedAt === 'string' ? { approvedAt: o.approvedAt } : {}), paused: o.paused === true, next, seen, ...(seenKept.length ? { seenKept } : {}), ...(watch.length ? { watch } : {}), ...(o.phone === true ? { phone: true } : {}), ...(cleanNote(o.nextNote) ? { nextNote: cleanNote(o.nextNote)! } : {}), ...(s(o.link, 64) ? { link: s(o.link, 64) } : {}), made: s(o.made, 40), changed: s(o.changed, 40) };
}

/**
 * A node's jobs when the link of an admin PC ends (`gone`; `left`: the admin PCs' links still there): each job set over
 * that link is dropped, so it never runs again. A job with no link (set by an admin PC older than
 * the tag, or made before this PC was a node) is paused once no admin PC is left, as nobody could change it. Pure.
 */
export function linkGoneJobs(jobs: Job[], gone: string, left: readonly string[], pauseOwn = true): { drop: string[]; pause: string[] } {
  // Only the jobs of that exact link: a job of another link that is not here is not run (linkLive) but not deleted.
  // Another link with the same keep is still there (a backups claim can make one): the jobs it set stay, as that link still runs them.
  const drop = left.includes(gone) ? [] : jobs.filter(j => !!j.link && j.link === gone).map(j => j.id);
  const pause = left.length || !pauseOwn ? [] : jobs.filter(j => !j.link && !j.paused).map(j => j.id);
  return { drop, pause };
}

/**
 * Whether a job may run as far as its link goes: one set over a link runs only while that admin PC is linked here
 * (however the link went: removed, pushed out by a newer one, replaced, or dropped at start). `links` null: not read
 * yet at start, so such a job waits until they are (one of this PC's own runs as before). Pure.
 */
export const linkLive = (j: Job, links: readonly string[] | null): boolean => !j.link || (!!links && links.includes(j.link));

/**
 * The jobs the clock looks at: before the links are read at start (`links` null), the jobs set over a link are left out
 * completely, so none of their times (a missed one, a Once) is used up while it cannot be told whether they may run. Pure.
 */
export const clockJobs = (f: AgentsFile, links: readonly string[] | null): AgentsFile => (links ? f : { ...f, jobs: f.jobs.filter(j => !j.link) });

/** Whether a job may run by itself here: approved, not paused, and its link (if it has one) still there. Pure. */
export const mayRunLinked = (j: Job, links: readonly string[] | null): boolean => mayRun(j) && linkLive(j, links);

/** Whether a linked admin PC still sets this job (so a node's own page leaves Save, Delete and Allow to it). Pure. */
export const setByLink = (j: Job, links: readonly string[]): boolean => (j.link ? links.includes(j.link) : links.length > 0);

/**
 * Saves counted as they begin and as they end (AJX-P2-1): a read from disk is kept only when the mark is the same after
 * it, so a save begun before the read and written while it ran is never put back with the older list. Pure.
 */
export function saveMarks(): { mark: () => number; during: <T>(fn: () => Promise<T>) => Promise<T> } {
  let n = 0;
  return {
    mark: () => n,
    async during<T>(fn: () => Promise<T>): Promise<T> {
      n++;
      try {
        return await fn();
      } finally {
        n++;
      }
    },
  };
}

/**
 * Whether a save over the link `link` would take a job another admin PC set (AJP3-2): refused, so one admin PC never
 * takes over another's job (it would then end with the wrong link). A job with no link is changed as before. Pure.
 */
export const otherLink = (was: { link?: string } | undefined, link?: string): boolean => !!link && !!was?.link && was.link !== link;

/** The most a "Next run, also" note may hold. */
export const NOTE_MOST = 600;

function cleanNote(raw: unknown): { text: string; at: string } | null {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const text = typeof o.text === 'string' ? o.text.replace(/\r/g, '').trim().slice(0, NOTE_MOST) : '';
  return text ? { text, at: typeof o.at === 'string' ? o.at.slice(0, 40) : '' } : null;
}

export function cleanRun(raw: unknown): Run | null {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (!id(o.id) || !id(o.job)) return null;
  const held = (Array.isArray(o.held) ? o.held : []).map(h => (h && typeof h === 'object' ? h : {}) as Record<string, unknown>).filter(h => typeof h.what === 'string').slice(0, 30).map(h => ({ what: s(h.what, 300), ...(typeof h.tool === 'string' ? { tool: h.tool as AgentTool } : {}), ...(h.never === true ? { never: true } : {}) }));
  const r: Run = { id: o.id as string, job: o.job as string, name: s(o.name, 80), agent: id(o.agent), agentName: s(o.agentName, 60), by: s(o.by, 200), state: RUN_STATES.includes(o.state as RunState) ? (o.state as RunState) : 'failed', added: s(o.added, 40), line: s(o.line, 300), held };
  for (const k of ['file', 'started', 'ended', 'report', 'queue', 'from', 'heldWhy'] as const) if (typeof o[k] === 'string' && o[k]) r[k] = s(o[k], 400);
  if (o.seen === true) r.seen = true;
  const chain = Array.isArray(o.chain) ? o.chain.map(id).filter(Boolean).slice(-JOBS_MOST) : [];
  if (chain.length) r.chain = chain;
  return r;
}

/** agents.json's shape for its reader (src/atomic.ts DataShape): an object wrapped by another version is set aside, not wiped. */
export const FILE_SHAPE = { kind: 'object', keys: ['jobs', 'runs', 'collected'] } as const;

export function cleanFile(raw: unknown): AgentsFile {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const collected: Record<string, string[]> = {};
  if (o.collected && typeof o.collected === 'object') for (const [k, v] of Object.entries(o.collected as Record<string, unknown>)) if (Array.isArray(v)) collected[k] = v.filter((x): x is string => typeof x === 'string').slice(-2000);
  return {
    jobs: (Array.isArray(o.jobs) ? o.jobs : []).map(cleanJob).filter((x): x is Job => !!x).slice(0, JOBS_MOST),
    runs: (Array.isArray(o.runs) ? o.runs : []).map(cleanRun).filter((x): x is Run => !!x).slice(-RUNS_KEPT),
    collected,
  };
}

/** Whether a job may run by itself: approved for exactly this recipe, and not paused. */
export const approvedNow = (j: Job): boolean => !!j.approved && j.approved === recipeHash(j.recipe);
export const mayRun = (j: Job): boolean => approvedNow(j) && !j.paused;

/** A run waiting or running for this job already: a trigger then adds no second one. */
export const inLine = (f: AgentsFile, job: string): Run | undefined => f.runs.find(r => r.job === job && (r.state === 'waiting' || r.state === 'running'));

/**
 * The waiting runs whose line in the queue is not there any more (cancelled or cleared on the Queue page): they are
 * ended, so a trigger and Run now work again. `live`: whether a queue line is waiting or running, null while the
 * queue is not read yet (then nothing is called gone). A run with no line yet is being put in line. `cut`: a run left
 * "Running" by a restart that nobody works on (AJX-P2-2): its line would carry it on, so with that line gone it ends too.
 * Pure.
 */
export function linesGone(f: AgentsFile, live: (queue: string) => boolean | null, cut: (r: Run) => boolean = () => false): string[] {
  return f.runs.filter(r => (r.state === 'waiting' || (r.state === 'running' && cut(r))) && !!r.queue && live(r.queue) === false).map(r => r.id);
}

/** How a run started by a page watch begins its "by" ("A watched page changed: example.com"). */
export const PAGE_BY = 'A watched page changed';

/** The page watch's trigger of a job, if it has one. */
export const pageTrigger = (j: Job): { kind: 'page'; everyMinutes: number } | undefined => j.recipe.when.find((t): t is { kind: 'page'; everyMinutes: number } => t.kind === 'page');

/** How a run started by a file trigger begins its "by" ("A file landed in inbox"). */
export const FILE_BY = 'A file landed in';
/** At most this many runs an hour for files landing, per job: 100 files dropped at once do not load a model 100 times in a row. */
export const FILE_RUNS_HOUR = 6;

/** Whether a job's file trigger may start a run now: none in line already, and fewer than FILE_RUNS_HOUR in the last hour. */
export function fileRoom(f: AgentsFile, job: string, now: number): boolean {
  if (inLine(f, job)) return false;
  return f.runs.filter(r => r.job === job && r.by.startsWith(FILE_BY) && now - Date.parse(r.added) < 3600_000).length < FILE_RUNS_HOUR;
}

/**
 * A file trigger's file whose run never ran (AJ6), given back: `file` is the run's "<folder>/<name>". The job's seen
 * lists with that name taken out of its trigger's list, so the next look runs it; null when there is nothing to give
 * back. Pure.
 */
export function fileBack(j: Job, file: string): Record<string, string[]> | null {
  for (const [i, tr] of j.recipe.when.entries()) {
    if (tr.kind !== 'file' || !file.startsWith(`${tr.folder}/`)) continue;
    const name = file.slice(tr.folder.length + 1);
    const was = j.seen[String(i)];
    if (!was?.includes(name)) continue;
    return { ...j.seen, [String(i)]: was.filter(x => x !== name) };
  }
  return null;
}

/**
 * What an ended run gives back to its trigger (AJ6): a run that never ran (skipped after Wait at most, or held) gives
 * back its file and its page change; a failed one only its page change (a file whose run fails is not run again and
 * again). Pure.
 */
export function givesBack(r: Run): { file: boolean; changes: boolean } {
  // A held run with a report ran (some of its steps were held); one with none was held before it began.
  const never = r.state === 'skipped' || (r.state === 'held' && !r.report);
  return { file: never, changes: never || r.state === 'failed' };
}

/** A waiting run's line while a person uses its PC (src/pcbusy.ts's words: "a full-screen game or program was in front"). */
export const IN_USE_LINE = 'Waiting: this PC is in use';
export const inUseLine = (why: string): string => `${IN_USE_LINE} (${why.replace(/ was /, ' is ').replace(/ were /, ' are ')}).`;

/**
 * Why a run that waited too long is skipped: behind another agent's run when one is running; while a person used its PC
 * (`inUseWhy`, the words of src/pcbusy.ts), said so; else its PC was busy.
 */
export function skipLine(f: AgentsFile, run: Run, minutes: number, inUseWhy = ''): string {
  const ahead = f.runs.find(r => r.state === 'running' && r.id !== run.id);
  if (ahead) return `Skipped: it waited ${minutes} minutes behind ${ahead.agentName}'s ${ahead.name}.`;
  if (inUseWhy) return `Skipped: ${inUseWhy} for ${minutes} minutes.`;
  return `Skipped: its PC was busy for ${minutes} minutes.`;
}

/** Whether a recipe's Agent `name` is one of `agents`: by id, by whole name, or by first name ("Jess" is "Jess Smith"). */
export function agentKnown(name: string, agents: { id: string; name: string }[]): boolean {
  const want = name.trim().toLowerCase();
  if (!want) return false;
  return agents.some(a => {
    const full = a.name.trim().toLowerCase();
    return a.id === name.trim() || full === want || full.split(/\s+/)[0] === want;
  });
}

/**
 * The clock's look at every job: the runs to add now (one per job however many of its triggers are due) and each job's
 * next times. A paused or unapproved job only moves its times on (a time missed while paused does not run on Resume).
 */
export function clockTick(f: AgentsFile, now: number, may: (j: Job) => boolean = mayRun): { start: { job: string; by: string }[]; next: Record<string, (number | null)[]>; missed: { job: string; why: string }[] } {
  const start: { job: string; by: string }[] = [];
  const next: Record<string, (number | null)[]> = {};
  // A time that came while the job's last run was still in line: not run, and said on a run line (AJ5).
  const missed: { job: string; why: string }[] = [];
  for (const j of f.jobs) {
    if (!j.recipe.when.some(timed)) continue;
    const d = dueNow(j.recipe.when, j.next, now);
    next[j.id] = d.next;
    if (!d.fire || !may(j)) continue;
    const ahead = inLine(f, j.id);
    if (!ahead) start.push({ job: j.id, by: d.missed ? `${whenLine(j.recipe.when)} (missed while this PC was off: run once now)` : whenLine(j.recipe.when) });
    else missed.push({ job: j.id, why: `${whenLine(j.recipe.when)} came while its last run was still ${ahead.state === 'running' ? 'running' : 'waiting in the queue'}, so that time was not run` });
  }
  return { start, next, missed };
}

/** A run line for a time that was not run (AJ5): skipped, with why, so the job's list says so. Pure. */
export function missedRun(j: Job, why: string, at: string, runId = `m${Date.parse(at).toString(36)}${j.id}`.slice(0, 40)): Run {
  return { id: runId, job: j.id, name: j.recipe.name, agent: j.recipe.agent, agentName: j.recipe.agent, by: whenLine(j.recipe.when), state: 'skipped', added: at, ended: at, line: `Skipped: ${why.replace(/\.$/, '')}.`.slice(0, 300), held: [] };
}

/** The run folders of a job's failed and stopped runs (from their report paths), which Keep N does not count (AJ11). Pure. */
export function badFolders(f: AgentsFile, job: string): Set<string> {
  return new Set(f.runs.filter(r => r.job === job && !r.from && (r.state === 'failed' || r.state === 'stopped') && r.report).map(r => r.report!.split('/').at(-2) ?? '').filter(Boolean));
}

/**
 * A Once whose date and time has passed (AJ14), in words, or null: such a job would never run, and its card would only
 * say "Not set". A Once the job had already (`was`: it may have run) is left as it is. Pure.
 */
export function pastOnce(r: Recipe, was: Recipe | undefined, now: number): string | null {
  const had = new Set((was?.when ?? []).filter(t => t.kind === 'once').map(t => JSON.stringify(t)));
  const gone = r.when.find(t => t.kind === 'once' && !had.has(JSON.stringify(t)) && nextTime(t, now) === null);
  return gone ? `"${triggerWords(gone)}" has passed already, so the job would never run by it. Give a date and time still to come.` : null;
}

/**
 * What a linked PC's jobs say when its clock is on another time zone than this PC's (AJ13): their times are that PC's
 * own (a stick left on UTC runs "07:00" at 07:00 UTC). '' when the zones match, or the PC does not say its zone. Pure.
 */
export function zoneNote(there: unknown, here: string): string {
  const z = typeof there === 'string' ? there.trim().slice(0, 64) : '';
  if (!z || !here || z === here) return '';
  return `Its clock is on the time zone ${z}, not this PC's (${here}): the times of its jobs are its own, so a job set for 07:00 runs at 07:00 there, and its calendar days are its own too.`;
}

/** The clock triggers in words, for "Started by". */
export const whenLine = (when: Trigger[]): string => {
  const t = when.filter(timed);
  return t.length ? (t.length === 1 ? 'its timer' : 'one of its timers') : 'its trigger';
};

/**
 * The jobs an "After" trigger names, once a run of `ran` has finished (done or held: a failed run starts nothing). A
 * job whose run led to this one by "After" is not started again from it: a loop made after saving (a job or Agent
 * renamed) runs round once and stops (outside audit Q01).
 */
export function afterRuns(f: AgentsFile, ran: Run): string[] {
  if (ran.state !== 'done' && ran.state !== 'held' && ran.state !== 'budget') return [];
  return f.jobs.filter(j => j.id !== ran.job && !ran.chain?.includes(j.id) && mayRun(j) && !inLine(f, j.id) && j.recipe.when.some(t => t.kind === 'after' && afterMatches(t.job, { name: ran.name, agentName: ran.agentName }))).map(j => j.id);
}

/** The chain a run started by "After" from `ran` carries: the jobs that led to `ran`, then `ran`'s own. */
export const afterChain = (ran: Run): string[] => [...(ran.chain ?? []), ran.job].slice(-JOBS_MOST);

/** A standing job as an "After" loop is looked for: its id, name, its Agent's name and the names its After triggers give. */
export interface AfterNode { id: string; name: string; agentName: string; after: string[] }

/**
 * Whether job `id` starts itself again through "After" triggers (it runs After a job that runs After it, or a longer
 * ring), matched as afterRuns matches them: by a job's name, its Agent's name or first name. The jobs of the ring after
 * it, in order, or null when there is none. Pure.
 */
export function afterLoop(jobs: AfterNode[], id: string): AfterNode[] | null {
  const next = (x: AfterNode) => jobs.filter(y => y.id !== x.id && y.after.some(a => afterMatches(a, x)));
  const start = jobs.find(x => x.id === id);
  if (!start) return null;
  const seen = new Set<string>();
  const walk = (x: AfterNode, path: AfterNode[]): AfterNode[] | null => {
    for (const y of next(x)) {
      if (y.id === id) return path;
      if (seen.has(y.id)) continue;
      seen.add(y.id);
      const got = walk(y, [...path, y]);
      if (got) return got;
    }
    return null;
  };
  return walk(start, []);
}

/**
 * A held item allowed for next time: its tool added to the recipe, which counts as approved by that press. Only for a
 * job approved for exactly the recipe it holds now: one changed since (by hand, or put back unchecked from a restore
 * point) needs its approval card first, so null and nothing changed.
 */
export function allowTool(j: Job, tool: AgentTool, now = new Date().toISOString()): Job | null {
  if (!approvedNow(j)) return null;
  const tools: AgentTool[] = j.recipe.tools.includes(tool) ? j.recipe.tools : [...j.recipe.tools, tool];
  const recipe = { ...j.recipe, tools, ...(tool === 'memory' ? { memory: true } : {}) };
  return { ...j, recipe, approved: recipeHash(recipe), approvedAt: now, changed: now };
}

/** Home's lines for finished agent runs not yet seen: one each, and the ones that found nothing new folded into one. */
export function agentHomeLines(f: AgentsFile, text: (r: Run) => string): { key: string; kind: 'agent' | 'agent-quiet' | 'failed'; text: string; report: boolean; detail: string; runs: string[]; at: string }[] {
  const fresh = f.runs.filter(r => RUN_FINISHED.includes(r.state) && r.state !== 'stopped' && !r.seen);
  const quiet = fresh.filter(r => r.state === 'done' && /^(summary:\s*)?(nothing (new|changed)|no (change|changes|new)|unchanged)/i.test(r.line));
  const loud = fresh.filter(r => !quiet.includes(r));
  const out = loud.map(r => ({ key: `agent:${r.id}`, kind: (r.state === 'failed' || r.state === 'skipped' ? 'failed' : 'agent') as 'agent' | 'failed', text: text(r), report: !!r.report, detail: [r.held.length ? `Held ${r.held.length} thing${r.held.length === 1 ? '' : 's'}.` : '', r.from ? `On ${r.from}.` : ''].filter(Boolean).join(' '), runs: [r.id], at: r.ended ?? r.added }));
  if (quiet.length) out.push({ key: 'agent-quiet', kind: 'agent-quiet' as 'agent', report: true, text: `${quiet.length} agent run${quiet.length === 1 ? '' : 's'} found nothing new.`, detail: [...new Set(quiet.map(r => r.name))].slice(0, 4).join(', '), runs: quiet.map(r => r.id), at: quiet.map(r => r.ended ?? r.added).sort().at(-1)! });
  return out;
}
