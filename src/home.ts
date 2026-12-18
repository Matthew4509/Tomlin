// Home: the inbox and the staff list. Every line here is written by code from the job's plan file, the step result
// waiting on disk and the state of the models, never by a model: a small model does not reliably report what it did.
// Plain functions, tested in test/home.test.ts; the server gathers the facts and the page draws them.
import type { Job } from './jobs.ts';
import { stepCount } from './jobs.ts';
import type { ChatLine } from './store.ts';

/** A step that came back and is waiting for the person (kept on disk as jobs/<id>/waiting.json until saved or discarded). */
export interface Waiting {
  n: number;
  at: string;
  worker: string;
  files: string[];
  /** Checks that failed, cross-file warnings and reviewer problems, counted for the line on Home. */
  flags: number;
}

/** What a job action is doing right now (one at a time), kept in memory while it runs. */
export interface Running {
  kind: 'plan' | 'step' | 'run' | 'review' | 'final';
  jobId: string | null;
  goal: string;
  /** The step being worked on, or null (planning, the end-of-job report). */
  n: number | null;
  title: string;
  role: string | null;
  stage: string;
  startedAt: number;
}

export interface Person {
  id: string;
  name: string;
  role: string;
}

/** Job roles that a hired role stands for: the planner is the project manager. */
const HIRE_FOR: Record<string, string> = { planner: 'pm', coder: 'coder', writer: 'writer', artist: 'artist', designer: 'designer' };
const ROLE_WORD: Record<string, string> = { planner: 'planner', coder: 'coder', writer: 'writer', artist: 'artist', designer: 'graphic designer', reviewer: 'reviewer', pm: 'project manager' };

/** The person who does a role's work: the first hire in that role, else the role itself ("the coder"). */
export function whoFor(role: string | null, staff: Person[]): { name: string; id: string | null } {
  const hire = role ? staff.find(m => m.role === (HIRE_FOR[role] ?? role)) : undefined;
  return hire ? { name: hire.name, id: hire.id } : { name: `the ${ROLE_WORD[role ?? ''] ?? 'worker'}`, id: null };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const short = (s: string, max = 80) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/**
 * A worker as people read it: a model file name loses its folder, ".gguf", the quantisation and "-it"
 * ("models/Qwen3.5-0.8B-Q4_K_M.gguf" -> "Qwen3.5 0.8B"). Words that are not a file name ("laptop 0.8B") stay as they are.
 */
export function workerName(w: string): string {
  const s = String(w ?? '').trim();
  if (!s || /\s/.test(s)) return s;
  const base = s.split(/[\\/]/).pop()!.replace(/\.gguf$/i, '');
  const cut = base.replace(/[-_.](?:I?Q\d[\w]*|F16|F32|BF16)$/i, '').replace(/[-_]it$/i, '');
  return cut.replace(/[-_]+/g, ' ').trim() || s;
}

export type Kind = 'result' | 'picture' | 'tests' | 'report' | 'paused' | 'ready';

export interface HomeItem {
  job: string;
  goal: string;
  kind: Kind;
  /** The line, written by code: who did what, and what is needed. */
  text: string;
  detail: string;
  /** The button's words. */
  action: string;
  at: string;
  /** The hire it is about, for the staff row (null when nobody was hired for the role). */
  staffId: string | null;
}

/**
 * What a job needs from the person now, or null (it is running, or finished with its report written). In order of
 * weight: a step that came back, a picture to draw, failed tests, the end-of-job report, and a job paused between steps.
 */
export function jobItem(job: Job, waiting: Waiting | null, hasReport: boolean, running: boolean, staff: Person[]): HomeItem | null {
  if (running) return null;
  const total = job.steps.length;
  const base = { job: job.id, goal: short(job.goal), at: job.updated || job.created };
  if (waiting && job.steps[waiting.n]?.status === 'todo') {
    const s = job.steps[waiting.n];
    const who = whoFor(s.role, staff);
    return {
      ...base,
      kind: 'result',
      at: waiting.at,
      text: `${cap(who.name)} finished step ${waiting.n + 1} of ${total} (${short(s.title, 60)}). Please review.`,
      detail: [waiting.files.length ? `Wrote ${waiting.files.join(', ')}` : 'No files came back', `by ${workerName(waiting.worker)}`, waiting.flags ? `${waiting.flags} check${waiting.flags > 1 ? 's' : ''} to look at` : 'every check passed'].join(' · '),
      action: 'Review',
      staffId: who.id,
    };
  }
  const i = job.steps.findIndex(s => s.status === 'todo');
  if (i >= 0 && (job.steps[i].role === 'artist' || job.steps[i].role === 'designer')) {
    const who = whoFor(job.steps[i].role, staff);
    return { ...base, kind: 'picture', text: `Step ${i + 1} of ${total} needs a picture from ${who.name}: ${short(job.steps[i].title, 60)}.`, detail: 'Draw it in an artist\'s chat, then mark the step done in the job.', action: 'Open the job', staffId: who.id };
  }
  if (job.tests && !job.tests.ok) {
    return { ...base, kind: 'tests', text: `The tests failed (${job.tests.label}).`, detail: `Run on ${job.tests.at.slice(0, 16).replace('T', ' ')}. The job can add a step to fix them.`, action: 'Open the job', staffId: null };
  }
  if (i < 0) {
    if (hasReport) return null;
    const c = stepCount(job.steps);
    return { ...base, kind: 'report', text: c.skipped ? `All steps finished: ${c.done} done, ${c.skipped} skipped. Please review the result.` : `All ${total} step${total === 1 ? ' is' : 's are'} done. Please review the result.`, detail: job.tests ? 'The tests passed. The end-of-job report is not written yet.' : 'No tests run yet, and the end-of-job report is not written yet.', action: 'Open the job', staffId: null };
  }
  const c = stepCount(job.steps);
  const who = whoFor(job.steps[i].role, staff);
  return { ...base, kind: c.finished ? 'paused' : 'ready', text: c.finished ? `Paused before step ${i + 1} of ${total}: ${short(job.steps[i].title, 60)}.` : `Not started. Step 1 of ${total}: ${short(job.steps[i].title, 60)}.`, detail: `${c.done} of ${total} done${c.skipped ? `, ${c.skipped} skipped` : ''}. Next: ${who.name}.`, action: 'Open the job', staffId: who.id };
}

/** Items that need the person, newest first within each kind, in the order of jobItem's weights. Paused jobs and jobs never started come apart. */
export function sortItems(items: HomeItem[]): { waiting: HomeItem[]; paused: HomeItem[]; ready: HomeItem[] } {
  const order: Kind[] = ['result', 'picture', 'tests', 'report'];
  const byTime = (a: HomeItem, b: HomeItem) => b.at.localeCompare(a.at);
  return {
    waiting: items.filter(x => x.kind !== 'paused' && x.kind !== 'ready').sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || byTime(a, b)),
    paused: items.filter(x => x.kind === 'paused').sort(byTime),
    ready: items.filter(x => x.kind === 'ready').sort(byTime),
  };
}

/** One of Home's "Recent projects": a job, or a project saved without a plan (plan: true). */
/** `chat`: a project started with Lets go! (a prompt sent to one hire, no plan): Open the chat opens it. */
export interface Recent { job: string; name: string; goal: string; detail: string; action: string; plan: boolean; at: string; chat?: string }

/** Home's "Recent projects", newest first: each with how far it is, in words written by code. At most `max`. */
export function recentProjects(list: Job[], unplanned: { id: string; name: string; goal: string; at: string; chat?: string }[], runningId: string | null, max = 6): Recent[] {
  const out: Recent[] = list.map(job => {
    const total = job.steps.length;
    const c = stepCount(job.steps);
    const detail = runningId === job.id ? `Working on it now · ${c.words}`
      : c.all || c.finished ? c.words
      : `Not started · ${total} step${total === 1 ? '' : 's'} planned`;
    return { job: job.id, name: short(job.name || job.goal, 80), goal: short(job.goal), detail, action: 'Open', plan: false, at: job.updated || job.created };
  });
  for (const p of unplanned) {
    const name = short(p.name || p.goal || 'A project', 80);
    out.push(p.chat ? { job: p.id, name, goal: short(p.goal), detail: 'Sent as a prompt, no plan', action: 'Open the chat', plan: false, at: p.at, chat: p.chat }
      : { job: p.id, name, goal: short(p.goal), detail: 'No plan yet', action: 'Make the plan', plan: true, at: p.at });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at)).slice(0, max);
}

/** The "Working now" line for a running job action, with how far the job is. */
export function workingLine(r: Running, job: Job | null, staff: Person[], now = Date.now()) {
  const total = job?.steps.length ?? 0;
  const { done, skipped } = stepCount(job?.steps ?? []);
  const who = whoFor(r.kind === 'plan' ? 'planner' : r.kind === 'review' || r.kind === 'final' ? 'reviewer' : r.role, staff);
  let text: string;
  if (r.kind === 'plan') text = `${cap(who.name)} is making a plan.`;
  else if (r.kind === 'final') text = `${cap(who.name)} is writing the end-of-job report.`;
  else if (r.kind === 'review') text = `${cap(who.name)} is reading step ${(r.n ?? 0) + 1}.`;
  else if (r.n == null) text = 'Starting the next step.';
  else text = `${cap(who.name)} is on step ${r.n + 1} of ${total}: ${short(r.title, 60)}.`;
  return { job: r.jobId, goal: short(r.goal), text, stage: short(r.stage, 160), done, skipped, total, seconds: Math.max(0, Math.round((now - r.startedAt) / 1000)), staffId: who.id };
}

export type State = 'on' | 'waking' | 'asleep' | 'off' | 'none';

/**
 * A staff member's state from their model and the pane it runs in. On: their model is loaded. Waking: it is loading.
 * Asleep: it is on this PC but not loaded (nothing loads until Connect). None: no model given,
 * or it is not on this PC.
 * (Off is for a PC that does not answer: a paired worker PC.)
 */
export function staffState(model: string | null | undefined, pane: { state: string; model: string | null }, installed: boolean, loadSeconds: number): { state: State; text: string } {
  if (!model) return { state: 'none', text: 'No model given' };
  if (pane.model === model && pane.state === 'connected') return { state: 'on', text: 'On' };
  if (pane.model === model && pane.state === 'loading') return { state: 'waking', text: 'Waking up' };
  if (!installed) return { state: 'none', text: 'Model not on this PC' };
  return { state: 'asleep', text: `Asleep: not loaded. Connect wakes it in about ${Math.max(1, Math.round(loadSeconds))} s` };
}

/** The dot on a hire's or a PC's icon: green available, yellow busy, red its PC's owner is using it, grey offline. */
export type Activity = 'available' | 'busy' | 'owner' | 'offline';
export function activityOf(o: { state: State; busy: boolean; away: boolean }): Activity {
  if (o.away) return 'owner';
  if (o.state === 'off' || o.state === 'none') return 'offline';
  if (o.busy || o.state === 'waking') return 'busy';
  return 'available';
}

/**
 * What a hire is doing, for Staff overview's office (public/office.js): where they are drawn and the word under them.
 * Off: their PC does not answer (they are on holiday, at the beach outside). Owner: someone at their PC is using it. No desk: no model given.
 * Arriving: their model is loading. Waiting: another answer is on their PC first. Researching: reading what they were
 * sent. Thinking: working it out before the answer (the boardroom). Typing: writing the answer. Drawing: a picture.
 * Working: a project step. Resting: nothing asked of them.
 */
export type Doing = 'off' | 'owner' | 'nodesk' | 'arriving' | 'waiting' | 'researching' | 'thinking' | 'typing' | 'drawing' | 'working' | 'resting';
export const DOING_WORDS: Record<Doing, string> = {
  off: 'PC off: on holiday at the beach',
  owner: "Away: their PC's owner is using it",
  nodesk: 'No desk yet: no model given',
  arriving: 'Getting ready: their model is loading',
  waiting: 'Waiting for the PC',
  researching: 'Researching: reading what they were sent',
  thinking: 'Thinking',
  typing: 'Typing',
  drawing: 'Drawing',
  working: 'Working on a project',
  resting: 'Resting',
};
/** What an answer does now: reading what it was sent, thinking first, or writing. */
export type Phase = 'reading' | 'thinking' | 'writing';
/**
 * Each person's answer by `who`: 'waiting' for their runner (another answer is on it), else its phase (reading until
 * told otherwise). Two answers for one person: the one furthest on counts (writing, thinking, reading, waiting).
 */
export function phasesByWho(list: { who: string; waiting: boolean; phase?: Phase }[]): Map<string, Phase | 'waiting'> {
  const rank = { waiting: 0, reading: 1, thinking: 2, writing: 3 } as const;
  const out = new Map<string, Phase | 'waiting'>();
  for (const a of list) {
    if (!a.who) continue;
    const now: Phase | 'waiting' = a.waiting ? 'waiting' : a.phase ?? 'reading';
    const was = out.get(a.who);
    if (!was || rank[now] > rank[was]) out.set(a.who, now);
  }
  return out;
}

export function doingOf(o: { state: State; away: boolean; remoteBusy: boolean; phase: Phase | 'waiting' | null; picture: boolean; job: boolean }): Doing {
  if (o.away) return 'owner';
  if (o.state === 'off') return 'off';
  if (o.state === 'none') return 'nodesk';
  // Their model is still loading: whatever was asked of them waits for it.
  if (o.state === 'waking') return 'arriving';
  if (o.picture) return 'drawing';
  if (o.phase === 'writing') return 'typing';
  if (o.phase === 'thinking') return 'thinking';
  if (o.phase === 'reading') return 'researching';
  if (o.phase === 'waiting' || o.remoteBusy) return 'waiting';
  if (o.job) return 'working';
  return 'resting';
}

// ---- The office chat (public/banter.js says it): what a project's job and a saved answer tell the office ----

/** Something a hire did that the office chat tells, measured (a job's event or an answer saved), never guessed. */
export type OfficeKind = 'step-start' | 'step-done' | 'step-failed' | 'stopped' | 'tests-failed' | 'job-done' | 'bug' | 'answered' | 'picture' | 'chat-failed';
export interface OfficeEvent { seq: number; at: string; kind: OfficeKind; n?: number; job?: string; step?: string; chat?: string; problems?: number }
type OfficeNews = Omit<OfficeEvent, 'seq' | 'at'>;

/**
 * A job event as the office hears it, with the role whose hire says it; null for what it does not tell. The tests and
 * the end of a job carry no role: `lastRole` (the last role that worked on the job) says those.
 */
export function officeEventOf(e: JobEvent, lastRole: string | null): { kind: OfficeKind; role: string | null; n?: number; step?: string; problems?: number } | null {
  switch (e.type) {
    case 'step': return { kind: 'step-start', role: e.role, n: e.n, step: e.title.trim().replace(/\.+$/, '') };
    case 'result': return { kind: 'step-done', role: e.role, n: e.n };
    case 'failed': return { kind: e.error === 'Stopped.' ? 'stopped' : 'step-failed', role: e.role, n: e.n };
    case 'tests': return e.ok ? null : { kind: 'tests-failed', role: lastRole };
    case 'saved': return e.left === 0 ? { kind: 'job-done', role: lastRole } : null;
    case 'review': return e.problems > 0 ? { kind: 'bug', role: 'reviewer', n: e.n, problems: e.problems } : null;
    default: return null;
  }
}

/** A chat line just saved, as the office hears it: an answer, a picture, or a turn that failed; null for the user's own. */
export function chatOfficeKind(line: ChatLine): 'answered' | 'picture' | 'chat-failed' | null {
  if (line.role !== 'assistant') return null;
  return line.failed ? 'chat-failed' : line.picture ? 'picture' : 'answered';
}

/** Each hire's last few office events (two minutes, five at most), numbered in order so the page tells each once. */
export class OfficeFeed {
  private seq = 0;
  private byWho = new Map<string, OfficeEvent[]>();
  private roles = new Map<string, string>();
  add(who: string, news: OfficeNews, now = Date.now()): void {
    const list = [...(this.byWho.get(who) ?? []), { ...news, seq: ++this.seq, at: new Date(now).toISOString() }];
    this.byWho.set(who, list.slice(-5));
  }
  forWho(who: string, now = Date.now()): OfficeEvent[] {
    return (this.byWho.get(who) ?? []).filter(e => now - Date.parse(e.at) <= 120_000);
  }
  /** The role that last worked on a job (for the events that carry none). */
  worked(job: string, role: string): void {
    this.roles.set(job, role);
  }
  lastRole(job: string): string | null {
    return this.roles.get(job) ?? null;
  }
}

// ---- The office's rewards: employee of the month (most tokens written this month) and the weekly leaderboard ----

const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
/** This month (from its 1st) and this week (from Monday), in this PC's own time, as "YYYY-MM-DD" days. */
export function awardPeriods(now = new Date()): { month: string; monthName: string; monthFrom: string; weekFrom: string; today: string } {
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7));
  return {
    month: day(now).slice(0, 7),
    monthName: now.toLocaleString('en-GB', { month: 'long', year: 'numeric' }),
    monthFrom: day(new Date(now.getFullYear(), now.getMonth(), 1)),
    weekFrom: day(monday),
    today: day(now),
  };
}
/** One award: who was employee of the month, for which month, with how many tokens written. */
export interface Award { month: string; id: string; name: string; out: number; at: string }
/** Awards as kept (data/office.json): newest last, one per month, the last 24 months. */
export function cleanAwards(raw: unknown): Award[] {
  const list = Array.isArray((raw as { awards?: unknown })?.awards) ? (raw as { awards: unknown[] }).awards : [];
  const by = new Map<string, Award>();
  for (const a of list) {
    const r = (a && typeof a === 'object' ? a : {}) as Record<string, unknown>;
    if (typeof r.month !== 'string' || !/^\d{4}-\d{2}$/.test(r.month) || typeof r.id !== 'string' || !r.id) continue;
    by.set(r.month, { month: r.month, id: r.id, name: String(r.name ?? '').slice(0, 60), out: Math.max(0, Math.round(Number(r.out) || 0)), at: String(r.at ?? '') });
  }
  return [...by.values()].sort((x, y) => x.month.localeCompare(y.month)).slice(-24);
}
/**
 * The winner of a board, in whatever order it comes: whoever wrote the most. Nobody when no one wrote anything, and
 * nobody alone when the most is shared (`tied` lists them, so the page can say who).
 */
export function winnerOf<T extends { out: number }>(board: T[]): { won: T } | { tied: T[] } | null {
  const most = Math.max(0, ...board.map(r => r.out));
  if (!(most > 0)) return null;
  const top = board.filter(r => r.out === most);
  return top.length === 1 ? { won: top[0] } : { tied: top };
}
/**
 * This month's award when the board has moved on since it was given (a month still running keeps counting): who leads
 * now, else null (no award this month, or its winner still leads).
 */
export function awardBehind<T extends { id: string; out: number }>(awards: Award[], month: string, board: T[]): T | null {
  const a = awards.find(x => x.month === month);
  const w = a ? winnerOf(board) : null;
  return w && 'won' in w && w.won.id !== a!.id ? w.won : null;
}
/** The awards with `month`'s taken off (Undo award), and the one taken; null when that month has none. */
export function undoAward(awards: Award[], month: string): { awards: Award[]; undone: Award } | null {
  const undone = awards.find(a => a.month === month);
  return undone ? { awards: awards.filter(a => a !== undone), undone } : null;
}

/**
 * The office's reward shop (public/office.js): the team's tokens written are its money. A coffee round, a box of
 * donuts, a sandwich platter, ice creams, a cake and energy drinks (at the kitchen's vending machine) are treats
 * (bought again and again). Everything else is kept once bought: the desks'
 * pet rocks, rubber ducks and cacti (one set for every desk), and the boardroom and the lounge, which start
 * empty in every office and are furnished piece by piece (the boardroom chairs a pair at a time, up to the six round
 * the table), the gym, and the beach's deck chairs (a chair and its umbrella at a time, up to six). `most`: how many
 * can be bought (0 = no end); `needs`: bought only after that one; `the`: its name in a sentence. Set so both rooms
 * take about 9 hours of nonstop writing at 13 tokens a second (a 35B model on a 5 GB card); the pieces added later
 * (desk friends, clock, water cooler, arcade, flamingo; sandwiches, energy drinks, plants, volleyball) at the same rate.
 */
export type ShopId = 'coffee' | 'donuts' | 'sandwiches' | 'icecream' | 'cake' | 'energy' | 'rocks' | 'ducks' | 'cactus' | 'table' | 'chairs' | 'whiteboard' | 'plants' | 'clock' | 'cooler' | 'armchair' | 'bookcase' | 'sofa' | 'tv' | 'gym' | 'arcade' | 'deckchair' | 'volleyball' | 'flamingo';
export type ShopRoom = 'treats' | 'desks' | 'boardroom' | 'lounge' | 'beach';
export interface ShopItem { id: ShopId; name: string; the: string; price: number; keeps: boolean; most: number; room: ShopRoom; needs?: ShopId }
export const SHOP: readonly ShopItem[] = [
  { id: 'coffee', name: 'Coffee round', the: 'the coffee round', price: 10_000, keeps: false, most: 0, room: 'treats' },
  { id: 'donuts', name: 'Box of donuts', the: 'the box of donuts', price: 25_000, keeps: false, most: 0, room: 'treats' },
  { id: 'sandwiches', name: 'Sandwich platter', the: 'the sandwich platter', price: 20_000, keeps: false, most: 0, room: 'treats' },
  { id: 'icecream', name: 'Ice creams', the: 'the ice creams', price: 15_000, keeps: false, most: 0, room: 'treats' },
  { id: 'cake', name: 'Celebration cake', the: 'the celebration cake', price: 30_000, keeps: false, most: 0, room: 'treats' },
  // From the kitchen's vending machine (a click on it; no card), for everyone in at once. Free, like pizza: a node has
  // no tokens of its own (they are counted on the main PC), and its machine works too.
  { id: 'energy', name: 'Energy drinks', the: 'the energy drinks', price: 0, keeps: false, most: 0, room: 'treats' },
  { id: 'rocks', name: 'Pet rocks', the: 'the pet rocks', price: 10_000, keeps: true, most: 1, room: 'desks' },
  { id: 'ducks', name: 'Rubber ducks', the: 'the rubber ducks', price: 15_000, keeps: true, most: 1, room: 'desks' },
  { id: 'cactus', name: 'Desk cacti', the: 'the desk cacti', price: 12_500, keeps: true, most: 1, room: 'desks' },
  { id: 'table', name: 'Boardroom table', the: 'the boardroom table', price: 75_000, keeps: true, most: 1, room: 'boardroom' },
  { id: 'chairs', name: 'Pair of boardroom chairs', the: 'a pair of boardroom chairs', price: 25_000, keeps: true, most: 3, room: 'boardroom', needs: 'table' },
  { id: 'whiteboard', name: 'Whiteboard', the: 'the whiteboard', price: 40_000, keeps: true, most: 1, room: 'boardroom' },
  { id: 'plants', name: 'Indoor plants', the: 'the indoor plants', price: 30_000, keeps: true, most: 1, room: 'boardroom' },
  { id: 'clock', name: 'Wall clock', the: 'the wall clock', price: 20_000, keeps: true, most: 1, room: 'boardroom' },
  { id: 'cooler', name: 'Water cooler', the: 'the water cooler', price: 35_000, keeps: true, most: 1, room: 'boardroom' },
  { id: 'armchair', name: 'Armchair', the: 'the armchair', price: 30_000, keeps: true, most: 1, room: 'lounge' },
  { id: 'bookcase', name: 'Bookcase', the: 'the bookcase', price: 50_000, keeps: true, most: 1, room: 'lounge' },
  { id: 'sofa', name: 'Sofa', the: 'the sofa', price: 60_000, keeps: true, most: 1, room: 'lounge' },
  { id: 'tv', name: 'TV', the: 'the TV', price: 75_000, keeps: true, most: 1, room: 'lounge' },
  { id: 'gym', name: 'Gym equipment', the: 'the gym equipment', price: 500_000, keeps: true, most: 1, room: 'lounge' },
  { id: 'arcade', name: 'Arcade machine', the: 'the arcade machine', price: 125_000, keeps: true, most: 1, room: 'lounge' },
  { id: 'deckchair', name: 'Deck chair and umbrella', the: 'a deck chair and umbrella', price: 50_000, keeps: true, most: 6, room: 'beach' },
  { id: 'volleyball', name: 'Beach volleyball set', the: 'the beach volleyball set', price: 100_000, keeps: true, most: 1, room: 'beach' },
  { id: 'flamingo', name: 'Inflatable flamingo', the: 'the inflatable flamingo', price: 40_000, keeps: true, most: 1, room: 'beach' },
];
/** One purchase: what, what it cost then, when. */
export interface Bought { item: ShopId; price: number; at: string }
/**
 * What the shop keeps in data/office.json. `bought`: oldest first; every piece kept (furniture, the gym, deck chairs)
 * stays on the list for good; of the treats, the last 1000. `spentEarlier`: what the treats trimmed off the list cost,
 * so a trim gives nothing back. `trophy`: saved once earned, so a trim cannot take it away.
 */
export interface OfficeBook { bought: Bought[]; spentEarlier: number; trophy: { at: string } | null }
/**
 * The shop's records as read from the file. A file from before `spentEarlier` and `trophy` were kept reads the same as
 * it did: nothing spent earlier, and the trophy worked out from its list before anything is trimmed from it. Free
 * treats saved by older versions (energy drinks) are dropped: they cost nothing and only pushed paid treats off the list.
 */
export function cleanBook(raw: unknown): OfficeBook {
  const saved = (raw && typeof raw === 'object' ? raw : {}) as { bought?: unknown; spentEarlier?: unknown; trophy?: { at?: unknown } | null };
  const list = Array.isArray(saved.bought) ? saved.bought : [];
  const out: Bought[] = [];
  for (const b of list) {
    const r = (b && typeof b === 'object' ? b : {}) as Record<string, unknown>;
    if (!SHOP.some(i => i.id === r.item)) continue;
    out.push({ item: r.item as ShopId, price: Math.max(0, Math.round(Number(r.price) || 0)), at: String(r.at ?? '').slice(0, 40) });
  }
  const trophy = typeof saved.trophy?.at === 'string' && saved.trophy.at ? { at: saved.trophy.at.slice(0, 40) } : trophyOf(out);
  const item = (b: Bought) => SHOP.find(i => i.id === b.item);
  const free = new Set(out.filter(b => !b.price && item(b)?.price === 0));
  const treats = out.filter(b => !item(b)?.keeps && !free.has(b));
  const drop = new Set(treats.slice(0, Math.max(0, treats.length - 1000)));
  const earlier = Math.max(0, Math.round(Number(saved.spentEarlier)) || 0);
  return {
    bought: out.filter(b => !drop.has(b) && !free.has(b)),
    spentEarlier: [...drop].reduce((n, b) => n + b.price, earlier),
    trophy,
  };
}
/** The records with a purchase added: anything trimmed by it stays paid for, and the purchase can earn the trophy. */
export const bookAfter = (book: OfficeBook, b: Bought): OfficeBook => cleanBook({ ...book, bought: [...book.bought, b] });
/** The purchases alone, from what the file holds. */
export const cleanBought = (raw: unknown): Bought[] => cleanBook(raw).bought;
/** The team's purse: every token its hires ever wrote, less what was spent (on the list, and on treats trimmed off it). */
export function purseOf(earned: number, bought: Bought[], spentEarlier = 0): { earned: number; spent: number; left: number } {
  const spent = bought.reduce((n, b) => n + b.price, spentEarlier);
  const e = Math.max(0, Math.round(earned) || 0);
  return { earned: e, spent, left: Math.max(0, e - spent) };
}
const countOf = (bought: Bought[], id: ShopId) => bought.filter(b => b.item === id).length;
/**
 * The shop's items with how many are bought (`have`), whether no more can be (`owned`), and whether the piece it
 * needs is still to buy (`waits`: the chairs before the table).
 */
export const shopView = (bought: Bought[]) => SHOP.map(i => {
  const have = i.keeps ? countOf(bought, i.id) : 0;
  return { ...i, have, owned: i.keeps && have >= i.most, waits: !!i.needs && !countOf(bought, i.needs) };
});
/** Where a kept piece stands, for "it stays in the lounge". */
const PLACE: Record<ShopRoom, string> = { treats: 'in the kitchen', desks: 'on the desks', boardroom: 'in the boardroom', lounge: 'in the lounge', beach: 'on the beach' };
/**
 * How long each round of energy drinks lasts, and how many rounds can run at once. Each round is a level: one can,
 * three times as fast; two, faster still; three, they teleport. Each wears off a minute after it was drunk, so they
 * come down one level at a time. The page's machine says the same.
 */
export const ENERGY_SECONDS = 60;
export const ENERGY_MOST = 3;
/** The rounds still running at `now` (their end times in ms, soonest first). */
export const energyLive = (ends: readonly number[], now: number) => ends.filter(e => e > now).sort((a, b) => a - b);
/**
 * Buying `item`: the purchase to keep, or why not (unknown, all bought already, its table first, not enough tokens,
 * three rounds of energy drinks running already). `spentEarlier`: as kept in the records; `energyEnds`: when each
 * round sold wears off, in ms.
 */
export function buy(item: unknown, earned: number, bought: Bought[], now = new Date(), o: { spentEarlier?: number; energyEnds?: readonly number[] } = {}): { bought: Bought } | { error: string } {
  const i = SHOP.find(x => x.id === item);
  if (!i) return { error: 'That is not in the office shop. Pick something from the shop above the office.' };
  if (i.id === 'energy' && o.energyEnds) {
    const live = energyLive(o.energyEnds, now.getTime());
    const wait = live.length >= ENERGY_MOST ? Math.ceil((live[0] - now.getTime()) / 1000) : 0;
    if (wait > 0) return { error: `They are still buzzing on ${ENERGY_MOST} cans each, the most there is: try again in ${wait} s, when the first can wears off.` };
  }
  const have = countOf(bought, i.id);
  if (i.keeps && have >= i.most) {
    if (i.id === 'chairs') return { error: 'The boardroom has all six chairs already: there is no room round the table for more.' };
    if (i.id === 'deckchair') return { error: `The beach has all ${i.most} deck chairs already: there is no room on the sand for more.` };
    return { error: `The office has ${i.the} already: it stays ${PLACE[i.room]}.` };
  }
  const needs = i.needs ? SHOP.find(x => x.id === i.needs) : null;
  if (needs && !countOf(bought, needs.id)) return { error: `Buy ${needs.the} first: the chairs go round it.` };
  const left = purseOf(earned, bought, o.spentEarlier).left;
  const n = (x: number) => x.toLocaleString('en-GB');
  if (left < i.price) return { error: `Not enough tokens yet: ${i.the} costs ${n(i.price)} and the team has ${n(left)} to spend. Every token your staff write adds to it, so talk to them and come back.` };
  return { bought: { item: i.id, price: i.price, at: now.toISOString() } };
}

/** The lounge's places to rest (public/office.js REST ids) and the piece each needs. */
export const LOUNGE_SPOTS: Record<string, ShopId> = { nap: 'armchair', library: 'bookcase', chat: 'sofa', tv: 'tv', treadmill: 'gym', weights: 'gym', arcade: 'arcade' };
/** The treats that count towards the trophy (pizza is free, so it is not kept; energy drinks are not a treat to earn it by). */
const TREATS: ShopId[] = ['coffee', 'donuts', 'sandwiches', 'icecream', 'cake'];
/**
 * The trophy case (World's Best Boss): earned with the purchase that finished everything (every piece bought as many
 * times as the office holds, and the team treated to each treat once), and dated by it; null until then. It is never
 * sold: it comes by itself. One pass down the list; once earned it is saved (OfficeBook), since a trim can shorten the list.
 */
export function trophyOf(bought: Bought[]): { at: string } | null {
  const toGo = new Map<ShopId, number>([...SHOP.filter(i => i.keeps).map(i => [i.id, i.most] as [ShopId, number]), ...TREATS.map(id => [id, 1] as [ShopId, number])]);
  for (const b of bought) {
    const n = toGo.get(b.item);
    if (!n) continue;
    if (n > 1) toGo.set(b.item, n - 1);
    else toGo.delete(b.item);
    if (!toGo.size) return { at: b.at };
  }
  return null;
}
/**
 * What each room offers with what is bought (sent with GET /api/office; public/office.js draws and walks by it).
 * Boardroom: no table = no room to think in (a long think stays at the desk); `chairs` seats (a pair per purchase),
 * the thinkers sit first and each chair left over seats a helper. `rest`: every place to rest open now (the kitchen's
 * always; the lounge's by its furniture). `away`: where staff whose PC's owner is using it wait: the lounge's places,
 * or the lounge window while it is empty. `deckchairs`: places on the beach for a break. `volleyball`: the net on the
 * sand, where up to four with nothing to do play.
 */
export function roomsOf(bought: Bought[], trophy = trophyOf(bought)) {
  const has = (id: ShopId) => countOf(bought, id) > 0;
  const lounge = Object.entries(LOUNGE_SPOTS).filter(([, id]) => has(id)).map(([spot]) => spot);
  return {
    boardroom: { table: has('table'), chairs: Math.min(3, countOf(bought, 'chairs')) * 2, whiteboard: has('whiteboard'), plants: has('plants'), clock: has('clock'), cooler: has('cooler') },
    lounge: { armchair: has('armchair'), bookcase: has('bookcase'), sofa: has('sofa'), tv: has('tv'), gym: has('gym'), arcade: has('arcade') },
    desks: { rocks: has('rocks'), ducks: has('ducks'), cactus: has('cactus') },
    flamingo: has('flamingo'),
    trophy,
    rest: ['coffee', 'vending', 'lunch', ...lounge],
    away: lounge.length ? lounge : ['window'],
    deckchairs: Math.min(6, countOf(bought, 'deckchair')),
    volleyball: has('volleyball'),
  };
}
export type Rooms = ReturnType<typeof roomsOf>;

/**
 * A paired worker PC: On (a model loaded), Asleep (answers, no model loaded), Off (does not answer), or Not linked (it
 * answers, but refuses this PC: the link was removed there, or it was set up again), with what it said.
 */
export function pcState(r: { ok: boolean; model?: string | null; image?: { name: string | null } | null; away?: string | null; answered?: boolean; relink?: boolean; error?: string }): { state: State; text: string } {
  if (!r.ok && (r.answered || r.relink)) return { state: 'off', text: `Not linked any more: ${String(r.error ?? 'it refused this PC').replace(/[.\s]+$/, '')}. Link it again under Network` };
  if (!r.ok) return { state: 'off', text: 'Off: not answering' };
  // Someone at that PC pressed "I need to use the pc" (F7 E5).
  if (r.away) return { state: 'off', text: 'Logged off: "I need to log off for now"' };
  return r.model || r.image?.name ? { state: 'on', text: 'On' } : { state: 'asleep', text: 'Asleep: no model loaded' };
}

/** The short word for a PC's state, as the left panel shows it (public/home.js ACTIVITY_WORD). */
const PC_WORD = { available: 'Available', asleep: 'Asleep', api: 'API mode', owner: 'In use by its owner', offline: 'Offline' } as const;

/**
 * A linked PC's state, the one source for the left panel and its window: pcState, how free it is for work, and the
 * one word both show (Available, Asleep, API mode, In use by its owner, Offline). Answering with no model loaded is Asleep;
 * running an app's CPU or GPU job (`api`, from its hello) is API mode, though no model is loaded.
 */
export function pcLook(r: Parameters<typeof pcState>[0] & { backupsOnly?: boolean; api?: boolean }): { state: State; text: string; activity: 'available' | 'owner' | 'offline'; word: string } {
  const st = pcState(r);
  const activity = r.ok ? (r.away ? 'owner' : 'available') : 'offline';
  const word = activity === 'available' && r.api ? PC_WORD.api : activity === 'available' && st.state === 'asleep' && !r.backupsOnly ? PC_WORD.asleep : PC_WORD[activity];
  return { ...st, activity, word };
}

// ---- Job rooms: one group chat per job, every line made by code from the job's events ----

/**
 * One thing that happened in a job, appended by code to jobs/<id>/events.jsonl as it happens. The room is replayed from
 * these, so a job opened again days later shows the same room. Nothing here is written by a model.
 */
export type JobEvent = { at: string } & (
  | { type: 'plan'; steps: number; worker: string; split?: { title: string; parts: number }[] }
  | { type: 'split'; n: number; parts: number; files: string[][]; worker: string; room: number }
  | { type: 'moved'; n: number; role: string; from: string; to: string; why: string }
  | { type: 'step'; n: number; title: string; role: string; worker: string; notes: string[] }
  | { type: 'result'; n: number; role: string; files: string[]; flags: number; worker: string; tries: number; notes: string[]; web?: string }
  | { type: 'failed'; n: number; role: string; error: string }
  | { type: 'saved'; n: number; files: string[]; auto: boolean; left: number }
  | { type: 'discard'; n: number }
  | { type: 'mark'; n: number; status: string; left: number }
  | { type: 'edit'; steps: number }
  | { type: 'addfix'; n: number }
  | { type: 'verify'; ok: boolean; rounds: number; added?: number; halted?: boolean }
  | { type: 'tests'; ok: boolean; label: string }
  | { type: 'review'; n: number; ok: boolean | null; problems: number; notes: string[] }
  | { type: 'report'; path: string }
  | { type: 'picture'; n: number; title: string; role: string }
  | { type: 'reject'; n: number; why: string; folder: string; redo: number; by: string }
  | { type: 'judge'; redone: number[]; stuck: number[]; minor: number; pictures: string }
  | { type: 'note'; id: string; text: string; to: Mention[] }
);

/** Someone a note is addressed to: a hire (by name) or a role with nobody hired ("@coder"). `role` is the job role. */
export interface Mention {
  staffId: string | null;
  name: string;
  role: string | null;
}

export interface RoomLine {
  at: string;
  /** Who says it: "You", "TOMLIN", or the person doing the role. */
  from: string;
  fromId: string | null;
  /** The "to Rowan" tag. */
  to: string | null;
  text: string;
  /** "you" for his own lines, "manager" for the manager's, "staff" for a worker's. */
  side: 'you' | 'manager' | 'staff';
  /** A line that needs him (a result to review, a stop, a picture to draw). */
  needs: boolean;
}

/** The job role a hired role works as (the project manager plans); a role with no job steps is left out. */
const JOB_ROLE_OF: Record<string, string> = { pm: 'planner', coder: 'coder', writer: 'writer', artist: 'artist', designer: 'designer' };
const ROLE_ALIASES: Record<string, string> = { coder: 'coder', writer: 'writer', artist: 'artist', designer: 'designer', reviewer: 'reviewer', planner: 'planner', pm: 'planner' };

/**
 * Who a message is addressed to: every "@Name" that matches a hire's first name or whole name (spaces left out), or a
 * job role ("@coder"), in the order written, each once. A hire's role decides which steps read the note.
 */
export function mentions(text: string, staff: Person[]): Mention[] {
  const out: Mention[] = [];
  for (const m of text.matchAll(/(?:^|[\s(,])@([\p{L}\p{N}_.-]+)/gu)) {
    const word = m[1].replace(/[.,-]+$/, '').toLowerCase();
    const hire = staff.find(p => p.name.split(/\s+/)[0].toLowerCase() === word || p.name.replace(/\s+/g, '').toLowerCase() === word);
    const alias = ROLE_ALIASES[word];
    // "@writer" with a writer hired is that person.
    const byRole = alias ? whoFor(alias, staff) : null;
    const add: Mention | null = hire
      ? { staffId: hire.id, name: hire.name, role: JOB_ROLE_OF[hire.role] ?? null }
      : alias ? { staffId: byRole!.id, name: byRole!.name, role: alias } : null;
    if (add && !out.some(o => o.name === add.name)) out.push(add);
  }
  return out;
}

/** The owner's notes a step in this role has not read yet: a note is used once a step in that role came back with it. */
export function pendingNotes(events: JobEvent[], role: string): { id: string; text: string }[] {
  const used = new Set(events.flatMap(e => ((e.type === 'result' && e.role === role) || (e.type === 'review' && role === 'reviewer') ? e.notes : [])));
  return events.flatMap(e => (e.type === 'note' && e.to.some(t => t.role === role) && !used.has(e.id) ? [{ id: e.id, text: e.text }] : []));
}

/** The room's lines, in order. For a job made before rooms existed, the plan file stands in: one line per finished step. */
export function roomLines(events: JobEvent[], job: Job, staff: Person[]): RoomLine[] {
  const total = job.steps.length;
  const lines: RoomLine[] = [];
  const you = (at: string, text: string, to: string | null = null): RoomLine => ({ at, from: 'You', fromId: null, to, text, side: 'you', needs: false });
  const mgr = (at: string, text: string, to: string | null = null, needs = false): RoomLine => ({ at, from: 'TOMLIN', fromId: null, to, text, side: 'manager', needs });
  const by = (role: string | null, at: string, text: string, to: string | null = null, needs = false): RoomLine => {
    const w = whoFor(role, staff);
    return { at, from: cap(w.name), fromId: w.id, to, text, side: 'staff', needs };
  };
  const title = (n: number) => short(job.steps[n]?.title ?? `step ${n + 1}`, 60);
  const allDone = (at: string) => {
    const c = stepCount(job.steps);
    return mgr(at, `${c.skipped ? `All steps finished: ${c.done} done, ${c.skipped} skipped` : `All ${total} step${total === 1 ? ' is' : 's are'} done`}. Please review the result: run the tests or ask for the end-of-job report.`, 'You', true);
  };
  if (!events.length) {
    lines.push(mgr(job.created, `The plan for "${short(job.goal)}" has ${total} step${total === 1 ? '' : 's'}. This job was made before job rooms, so the lines below come from its plan file.`));
    job.steps.forEach((s, n) => {
      if (s.status === 'done') lines.push(by(s.role, job.updated || job.created, `Step ${n + 1} done: ${s.summary || title(n)}`));
      if (s.status === 'skipped') lines.push(mgr(job.updated || job.created, `Step ${n + 1} was skipped: ${title(n)}.`));
    });
    return lines;
  }
  for (const e of events) {
    switch (e.type) {
      case 'plan':
        lines.push(by('planner', e.at, `Made a plan in ${e.steps} step${e.steps === 1 ? '' : 's'} (${workerName(e.worker)}). Read it and change anything before it runs.`, 'You', true));
        if (e.split?.length) lines.push(mgr(e.at, `Split ${e.split.map(x => `"${short(x.title, 50)}" into ${x.parts} parts`).join(', ')}: the files were too big for one step of the worker who does it.`));
        break;
      case 'split': lines.push(mgr(e.at, `Step ${e.n + 1} is too big for ${workerName(e.worker)} in one go (about ${e.room.toLocaleString('en-GB')} characters a step), so it is now ${e.parts} steps: ${e.files.map(f => f.join(' + ')).join('; ')}.`)); break;
      case 'moved': lines.push(mgr(e.at, `Step ${e.n + 1} goes to ${e.to} instead of ${e.from}: ${short(e.why, 240)}.`, cap(whoFor(e.role, staff).name))); break;
      case 'step': {
        const w = whoFor(e.role, staff);
        lines.push(mgr(e.at, `Assigning step ${e.n + 1} of ${total} (${short(e.title, 60)}) to ${w.name}.`, cap(w.name)));
        lines.push(by(e.role, e.at, `On it.${e.notes.length ? ` Reading your note${e.notes.length > 1 ? 's' : ''} with the brief.` : ''} (${workerName(e.worker)})`));
        break;
      }
      case 'result': lines.push(by(e.role, e.at, `Finished step ${e.n + 1}, please review. ${e.files.length ? `Wrote ${e.files.join(', ')}` : 'No files came back'} · ${e.flags ? `${e.flags} check${e.flags > 1 ? 's' : ''} to look at` : 'every check passed'}${e.tries > 1 ? ` · ${e.tries} tries` : ''}${e.web ? ` · Web: ${e.web}` : ''}.`, 'You', true)); break;
      case 'failed': lines.push(e.error === 'Stopped.' ? you(e.at, `Stopped step ${e.n + 1}.`) : by(e.role, e.at, `Step ${e.n + 1} stopped: ${short(e.error, 240)}`, 'You', true)); break;
      case 'saved':
        lines.push(e.auto ? mgr(e.at, `Saved step ${e.n + 1}: every check passed.${e.files.length ? ` (${e.files.join(', ')})` : ''}`) : you(e.at, `Saved step ${e.n + 1}${e.files.length ? ` (${e.files.join(', ')})` : ''}.`));
        if (e.left === 0) lines.push(allDone(e.at));
        break;
      case 'discard': lines.push(you(e.at, `Discarded what came back for step ${e.n + 1}.`)); break;
      case 'mark':
        lines.push(you(e.at, e.status === 'todo' ? `Put step ${e.n + 1} back to do again.` : `Marked step ${e.n + 1} ${e.status === 'done' ? 'done' : 'skipped'}.`));
        if (e.left === 0 && e.status !== 'todo') lines.push(allDone(e.at));
        break;
      case 'edit': lines.push(you(e.at, `Changed the plan: now ${e.steps} step${e.steps === 1 ? '' : 's'}.`)); break;
      case 'addfix': lines.push(mgr(e.at, `Added step ${e.n + 1} to fix the failing tests.`, cap(whoFor('coder', staff).name))); break;
      case 'verify': lines.push(mgr(e.at, e.ok ? 'Ran the project and asked for every page and form: no faults found.' : e.halted ? `Ran the project: still faulty after ${e.rounds} fix round${e.rounds === 1 ? '' : 's'}. Stopped to ask you.` : `Ran the project: found faults and added ${e.added ?? 0} step${e.added === 1 ? '' : 's'} to fix them (round ${e.rounds}).`, e.halted ? 'You' : null, e.halted === true)); break;
      case 'tests': lines.push(mgr(e.at, `The tests ${e.ok ? 'passed' : 'failed'} (${e.label}).`, e.ok ? null : 'You', !e.ok)); break;
      case 'review': lines.push(by('reviewer', e.at, e.ok === true ? `Read step ${e.n + 1}: it looks right.` : e.ok === false ? `Read step ${e.n + 1}: found ${e.problems} problem${e.problems === 1 ? '' : 's'}. See the step in Jobs.` : `Read step ${e.n + 1} but gave no clear answer.`, 'You')); break;
      case 'report': lines.push(by('reviewer', e.at, `Wrote the end-of-job report (${e.path}). Please read it: a model wrote it.`, 'You', true)); break;
      case 'picture': {
        const w = whoFor(e.role, staff);
        lines.push(mgr(e.at, `Step ${e.n + 1} needs a picture from ${w.name}: ${short(e.title, 60)}. Draw it in an artist's chat, then mark the step done.`, cap(w.name), true));
        break;
      }
      case 'reject': lines.push(by(e.by === 'pictures' ? 'reviewer' : 'planner', e.at, `Sent step ${e.n + 1} back to be done again (redo ${e.redo}): ${short(e.why, 240)} The rejected work is kept in ${e.folder}.`)); break;
      case 'judge': lines.push(by('planner', e.at, e.stuck.length ? `Checked the finished work: step${e.stuck.length > 1 ? 's' : ''} ${e.stuck.map(n => n + 1).join(', ')} still ${e.stuck.length > 1 ? 'have' : 'has'} a major fault after its redos. Please look.${e.pictures ? ` ${e.pictures}` : ''}` : e.redone.length ? `Checked the finished work: sent back step${e.redone.length > 1 ? 's' : ''} ${e.redone.map(n => n + 1).join(', ')}.${e.pictures ? ` ${e.pictures}` : ''}` : `Checked the finished work: no item needs doing again${e.minor ? ` (${e.minor} small fault${e.minor > 1 ? 's' : ''} noted on the plan)` : ''}.${e.pictures ? ` ${e.pictures}` : ''}`, e.stuck.length ? 'You' : null, e.stuck.length > 0)); break;
      case 'note':
        lines.push(you(e.at, e.text, e.to.length ? e.to.map(t => cap(t.name)).join(', ') : null));
        lines.push(mgr(e.at, noteReply(e.to, job, readBy(events, e.id))));
        break;
    }
  }
  return lines;
}

/** What the manager says after a note, so he knows whether anyone will read it. Workers never read the room itself. */
export function noteReply(to: Mention[], job: Job, read: Record<string, number> = {}): string {
  if (!to.length) return 'Noted here. Nobody reads the room by themselves: start a note with @Name (or @coder, @writer) to put it into that person\'s next step.';
  return to.map(t => {
    if (!t.role) return `${cap(t.name)} has no steps in jobs, so nobody will read this.`;
    // Once used, the line says what happened, not what the job looks like now.
    if (t.role in read) return `${cap(t.name)} read this with step ${read[t.role] + 1}.`;
    if (t.role === 'reviewer') return `${cap(t.name)} will read this the next time a step is reviewed.`;
    const i = job.steps.findIndex(s => s.status === 'todo' && s.role === t.role);
    if (i >= 0) return `${cap(t.name)} will read this with step ${i + 1} (${short(job.steps[i].title, 50)}).`;
    return `${cap(t.name)} has no step waiting in this job: the note goes into their next step if one is added.`;
  }).join(' ');
}

/** Which roles' steps came back with a note in their brief, and the first such step. */
function readBy(events: JobEvent[], id: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const e of events) {
    if (e.type === 'result' && e.notes.includes(id) && !(e.role in out)) out[e.role] = e.n;
    if (e.type === 'review' && e.notes.includes(id) && !('reviewer' in out)) out.reviewer = e.n;
  }
  return out;
}

/** The rail row for a room: the goal, its newest line, and how many lines there are (the page keeps what was seen). */
export function roomRow(job: Job, events: JobEvent[], staff: Person[]) {
  const lines = roomLines(events, job, staff);
  const last = lines[lines.length - 1];
  const done = job.steps.filter(s => s.status !== 'todo').length;
  return { id: job.id, goal: short(job.goal, 60), last: last ? `${last.from}: ${short(last.text, 70)}` : '', at: last?.at ?? job.updated, lines: lines.length, needs: !!last?.needs, stuck: isStuck(events), done, total: job.steps.length };
}

/** Stuck waiting for him: the last thing that happened (notes aside) is a step that stopped on a fault, or failed tests. A mute still lets this through by default. */
export function isStuck(events: JobEvent[]): boolean {
  const last = [...events].reverse().find(e => e.type !== 'note');
  return !!last && ((last.type === 'failed' && last.error !== 'Stopped.') || (last.type === 'tests' && !last.ok));
}
