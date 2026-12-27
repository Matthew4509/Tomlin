// The queue: work lined up to run by itself (pictures, projects, chat messages), so the PCs can work alone for hours.
// One list for the network: each item runs on the PC its worker lives on, one item at a time on each PC, and items for
// different PCs run side by side. Pure: what may start, the order, moving and cancelling, and the lines Home shows when
// work comes back. The server (src/server/queue.ts) runs the items and keeps the list in data/queue.json.

import { MESSAGE_MAX } from './memory.ts';
// A picture's whole prompt with its cards' words, and the seeds the Images window takes: the same limits here.
import { CARD_KINDS, type CardKind, PROMPT_MOST, cleanName } from './cards.ts';
import { isSeed } from './drawrefs.ts';
import { pickedStyle } from './styles.ts';
import { cleanShares, type Share, type ShareLane } from './queuesplit.ts';
import { waitWords, type Held } from './loadrules.ts';

/**
 * load: a chat model loaded on this PC when its turn comes (Load when it's done), by the load rules. helper: a helper's
 * task for a PC that was busy when the lead asked (src/helpers.ts), run when its turn on that PC comes.
 */
export type QKind = 'picture' | 'project' | 'chat' | 'agent' | 'load' | 'helper';
/** waiting: in line; running; done; needs: a project stopped at a step that needs him; failed; cancelled. */
export type QState = 'waiting' | 'running' | 'done' | 'needs' | 'failed' | 'cancelled';

export interface QItem {
  id: string;
  kind: QKind;
  state: QState;
  /** The line he reads: the picture's prompt, the project's name, or the message. */
  title: string;
  added: string;
  started?: string;
  ended?: string;
  /** The project it belongs to (a job id; '' for none) and its name as it was when added. */
  project: string;
  projectName?: string;
  /** Where it runs or ran: 'here' or 'pc:<id>' (a project also holds 'jobs': one project runs at a time). */
  lanes?: string[];
  /** That PC's name, for the list ("this PC" for here). */
  laneName?: string;
  /** Run on another PC than its staff member's own, the queue being shared (src/queuesplit.ts): the model ref used there. */
  on?: string;
  // ---- A picture ----
  prompt?: string;
  /** The artist (a hire's id) who draws it; none: the first artist on the team. */
  as?: string;
  mode?: string;
  /** The style picked (src/styles.ts), when it is not Auto. */
  look?: string;
  /** A style sample: drawn without the artist's way of working, and kept as that style's sample for its model. */
  sample?: boolean;
  width?: number;
  height?: number;
  /** Words to leave out of the picture (sent on to a linked PC too). */
  negative?: string;
  /** Draft, Mid or High, and the seed, as the Images window asked them (none: the PC's own choice and a new seed). */
  quality?: 'draft' | 'mid' | 'high';
  seed?: number;
  /** The @Name characters' and locations' ticked pictures, as the workspace names them (src/server/cards.ts refsAt). */
  refs?: string[];
  /** A sheet's view: when it is drawn, a copy goes into this character's or location's folder (Make a sheet). */
  card?: { kind: CardKind; name: string };
  /** Drawn for this step (0-based) of its project: the step is marked done when it comes back. */
  step?: number;
  /** Redo of a finished picture item: the new picture is written over this copy in the project (its workspace path, in
   *  the project's specialists/images folder), so the pages that show it get the new one. */
  replace?: string;
  // ---- A project: its waiting steps, run one after another (the reviewer reads each when `review`) ----
  review?: boolean;
  /** The picture item (one of its steps) this project waits for before it goes on. */
  waitFor?: string;
  // ---- A chat message ----
  chat?: string;
  message?: string;
  think?: boolean;
  // ---- An agent's run (src/server/agents.ts): its run's id there; `as` is the Agent ----
  agentRun?: string;
  // ---- A Load line: the chat model's id, and how it loads (the card's device and threads; `main`: the chat pane's own) ----
  model?: string;
  device?: 'auto' | 'gpu' | 'cpu';
  threads?: number;
  main?: boolean;
  // ---- A helper's task: `as` is the helper (a hire's id), `chat` the lead's chat, `lanes` its PC from the start ----
  // ---- What came back ----
  /** What happened, in words written by code. */
  result?: string;
  /** The picture's file in the gallery. */
  output?: string;
  /** Where it was handed in to the project (workspace path), or why not. */
  handed?: string;
  error?: string;
  /** Not before this time (ms): put back because its PC was busy or off. */
  after?: number;
  /** Times it was put back. */
  tries?: number;
  /** Times it was put back after a try on a PC its queue is shared with (the first SHARE_FREE are not counted in `tries`). */
  shareTries?: number;
  /** Why it waits now (its PC was busy, or the app was restarted while it ran). */
  note?: string;
  /** Read on Home: its line leaves Waiting for you. */
  seen?: boolean;
}

export interface Queue {
  paused: boolean;
  items: QItem[];
  /** Staff members whose queue is shared with other PCs (Split the queue). */
  shares?: Share[];
}

export const EMPTY: Queue = { paused: false, items: [] };
/** The most lines kept (finished ones go first when it is full). */
export const MAX_ITEMS = 300;
/** The most items added in one go (a pasted list). */
export const MAX_ADD = 50;
const KINDS: QKind[] = ['picture', 'project', 'chat', 'agent', 'load', 'helper'];
const STATES: QState[] = ['waiting', 'running', 'done', 'needs', 'failed', 'cancelled'];
export const FINISHED: QState[] = ['done', 'needs', 'failed', 'cancelled'];
export const isFinished = (it: QItem) => FINISHED.includes(it.state);

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\r/g, '').slice(0, max) : undefined);
const num = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? Math.round(v) : undefined);
const id = (v: unknown) => (typeof v === 'string' && /^[\w-]{1,40}$/.test(v) ? v : undefined);

/** A Redo's picture copy to write over: a workspace path inside a specialists/images folder, never outside it. */
export function replaceOf(v: unknown): string | undefined {
  const s = typeof v === 'string' ? v.replace(/\\/g, '/') : '';
  if (!s || s.length > 400 || s.split('/').some(x => x === '..' || x === '.') || /^([a-z]:|\/)/i.test(s)) return undefined;
  return /(^|\/)specialists\/images\/[^/]+\.(png|webp|jpe?g)$/i.test(s) ? s : undefined;
}

/** The picture copy a finished picture item made: the workspace path its summary ends with (the queue writes it there). */
export function redoCopyOf(summary: string, folder: string): string | undefined {
  const at = String(summary ?? '').indexOf(`${folder ? `${folder}/` : ''}specialists/images/`);
  return at < 0 ? undefined : replaceOf(String(summary).slice(at).trim());
}

/** A sheet view's card ({kind, name}) as read, or undefined. */
function cardOf(v: unknown): QItem['card'] {
  const c = v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  const name = cleanName(c?.name);
  return c && CARD_KINDS.includes(c.kind as CardKind) && name ? { kind: c.kind as CardKind, name } : undefined;
}

/** One item as read from disk: anything unknown is left out, an item of no known kind is dropped. */
export function cleanItem(raw: unknown): QItem | null {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (!r || !id(r.id) || !KINDS.includes(r.kind as QKind)) return null;
  const it: QItem = {
    id: r.id as string,
    kind: r.kind as QKind,
    state: STATES.includes(r.state as QState) ? (r.state as QState) : 'waiting',
    title: str(r.title, 300) ?? '',
    added: str(r.added, 40) ?? new Date(0).toISOString(),
    project: id(r.project) ?? '',
  };
  const keep: [keyof QItem, unknown][] = [
    ['started', str(r.started, 40)], ['ended', str(r.ended, 40)], ['projectName', str(r.projectName, 120)],
    ['lanes', Array.isArray(r.lanes) ? r.lanes.filter(x => typeof x === 'string' && /^(here|jobs|pc:[\w-]{1,40})$/.test(x)).slice(0, 3) : undefined],
    ['laneName', str(r.laneName, 80)], ['prompt', str(r.prompt, PROMPT_MOST)], ['as', id(r.as)], ['mode', str(r.mode, 20)], ['look', pickedStyle(r.look)?.id], ['sample', r.sample === true && pickedStyle(r.look) ? true : undefined], ['negative', str(r.negative, 1000)],
    ['quality', r.quality === 'draft' || r.quality === 'mid' || r.quality === 'high' ? r.quality : undefined],
    ['seed', isSeed(r.seed) ? r.seed : undefined],
    ['refs', Array.isArray(r.refs) && r.refs.length ? r.refs.filter((x): x is string => typeof x === 'string' && x.length <= 400 && !x.split(/[\\/]/).includes('..') && !/^([a-z]:|[\\/])/i.test(x)).slice(0, 4) : undefined],
    ['width', num(r.width, 64, 4096)], ['height', num(r.height, 64, 4096)], ['step', num(r.step, 0, 999)], ['replace', replaceOf(r.replace)],
    ['review', r.review === true ? true : undefined], ['waitFor', id(r.waitFor)], ['chat', id(r.chat)], ['message', str(r.message, MESSAGE_MAX)],
    ['think', r.think === true ? true : undefined], ['result', str(r.result, 600)], ['output', str(r.output, 300)], ['handed', str(r.handed, 400)],
    ['error', str(r.error, 600)], ['after', num(r.after, 0, 1e15)], ['tries', num(r.tries, 0, 1000)], ['shareTries', num(r.shareTries, 0, 1000)], ['note', str(r.note, 300)],
    ['seen', r.seen === true ? true : undefined], ['agentRun', id(r.agentRun)], ['card', cardOf(r.card)],
    ['on', typeof r.on === 'string' && r.on.length <= 400 && !/[\u0000-\u001f\u007f]/.test(r.on) && r.on ? r.on : undefined],
    ['model', typeof r.model === 'string' && r.model.length <= 400 && !/[\u0000-\u001f\u007f]/.test(r.model) && r.model ? r.model : undefined],
    ['device', r.device === 'auto' || r.device === 'gpu' || r.device === 'cpu' ? r.device : undefined],
    ['threads', num(r.threads, 0, 1024)], ['main', typeof r.main === 'boolean' ? r.main : undefined],
  ];
  for (const [k, v] of keep) if (v !== undefined) (it as unknown as Record<string, unknown>)[k] = v;
  return it;
}

/** queue.json's shape for its reader (src/atomic.ts DataShape): an object wrapped by another version is set aside, not wiped. */
export const FILE_SHAPE = { kind: 'object', keys: ['items', 'paused'] } as const;

export function cleanQueue(raw: unknown): Queue {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const items = (Array.isArray(r.items) ? r.items : []).map(cleanItem).filter((x): x is QItem => !!x);
  const shares = cleanShares(r.shares);
  return { paused: r.paused === true, items, ...(shares.length ? { shares } : {}) };
}

/**
 * After a start: what was running when TOMLIN stopped runs again (its saved steps stay saved; a picture is drawn
 * again). Said on the line.
 */
export function afterRestart(q: Queue, at = new Date().toISOString()): Queue {
  // A helper's task lives in the answer that asked for it (memory only): after a restart nothing waits for its line.
  return { ...q, items: q.items.map(it => (it.kind === 'helper' && !isFinished(it) ? { ...it, state: 'cancelled' as const, error: HELPER_LOST, ended: at, seen: true } : it.state === 'running' ? { ...it, state: 'waiting' as const, note: 'TOMLIN was closed while this ran: it runs again.' } : it)) };
}

/** Said on a helper's line that was in the queue when TOMLIN stopped. */
export const HELPER_LOST = 'Lost when TOMLIN restarted: the answer that asked for it has ended. Ask the helper again.';

// ---- A Load line (Load when it's done) ----

/**
 * The Load line "Load when it's done" adds: it waits on this PC's queue behind what is answering (`busy`: the model
 * answering now, said on its line), and when its turn comes loads `model` by the load rules (src/loadrules.ts).
 */
export function loadLine(o: { id: string; model: string; name: string; device?: QItem['device']; threads?: number; main?: boolean; busy?: Held | null; added?: string }): QItem {
  return cleanItem({
    id: o.id, kind: 'load', state: 'waiting', title: `Load ${o.name}`, added: o.added ?? new Date().toISOString(), project: '',
    lanes: ['here'], laneName: 'this PC', model: o.model, device: o.device ?? 'auto', threads: o.threads ?? 0, main: o.main !== false,
    ...(o.busy ? { note: waitWords(o.busy, o.name) } : {}),
  })!;
}

/** A Load line for this model still waiting or running: a second "Load when it's done" adds none. */
export const loadWaiting = (q: Queue, model: string): QItem | undefined => q.items.find(x => x.kind === 'load' && x.model === model && (x.state === 'waiting' || x.state === 'running'));

// ---- A helper's line ----

/**
 * A helper's task for a PC that was busy when the lead asked: a line on that PC's queue (its lane from the start), run
 * when its turn comes. `pc.id` is 'here' or a linked PC's id. Null when the ids do not fit a line.
 */
export function helperLine(o: { id: string; chat: string; staff: { id: string; name: string }; pc: { id: string; name: string }; title: string; added?: string }): QItem | null {
  const here = o.pc.id === 'here';
  const it = cleanItem({
    id: o.id, kind: 'helper', state: 'waiting', title: `${o.staff.name}: ${o.title}`.slice(0, 200), added: o.added ?? new Date().toISOString(), project: '',
    lanes: [here ? 'here' : `pc:${o.pc.id}`], laneName: here ? 'this PC' : o.pc.name, as: o.staff.id, chat: o.chat,
    note: `A helper's task: it starts when its turn on ${here ? 'this PC' : o.pc.name} comes.`,
  });
  return it?.lanes?.length ? it : null;
}

/**
 * The items that may start now, in order. Each PC (lane) does one item at a time; an item that cannot start yet keeps its
 * place in its lanes, so a later one for the same PC never overtakes it. A project waiting for one of its pictures holds
 * no place. `lanesOf` gives each waiting item's lanes; `busy` is lanes in use by something outside the queue. `held`: an
 * item that waits for now and holds no place either (an agent's run while a person uses its PC: his own work behind it
 * goes on).
 */
export function toStart(q: Queue, lanesOf: (it: QItem) => string[], busy: Set<string>, now = Date.now(), held: (it: QItem) => boolean = () => false): QItem[] {
  return startsOf(q, lanesOf, busy, now, held).map(x => x.item);
}

/**
 * toStart with the lanes each item starts on. `choices`: the other PCs an item may start on when its own is taken (its
 * staff member's queue is shared, src/queuesplit.ts): it starts on the first that is free and not held by an earlier
 * item, and `share` names it. Waiting, it holds a place only on its own PC, so a shared PC's own work is never held up
 * by work that could run elsewhere. Two messages of one chat never run at once (each answer reads the one before), so
 * a chat message also holds its chat.
 */
export function startsOf(q: Queue, lanesOf: (it: QItem) => string[], busy: Set<string>, now = Date.now(), held: (it: QItem) => boolean = () => false, choices: (it: QItem) => ShareLane[] = () => []): { item: QItem; lanes: string[]; share?: ShareLane }[] {
  if (q.paused) return [];
  const taken = new Set(busy);
  const chatOf = (it: QItem) => (it.kind === 'chat' && it.chat ? `chat:${it.chat}` : '');
  for (const it of q.items) if (it.state === 'running') for (const l of [...(it.lanes ?? []), chatOf(it)]) if (l) taken.add(l);
  const out: { item: QItem; lanes: string[]; share?: ShareLane }[] = [];
  for (const it of q.items) {
    if (it.state !== 'waiting') continue;
    if (it.waitFor && q.items.some(x => x.id === it.waitFor && (x.state === 'waiting' || x.state === 'running'))) continue;
    const lanes = lanesOf(it);
    const chat = chatOf(it);
    const freeNow = (ls: string[]) => ls.every(l => !taken.has(l)) && !(chat && taken.has(chat));
    if (freeNow(lanes) && held(it)) continue;
    const ready = !(it.after && it.after > now);
    if (ready && freeNow(lanes)) {
      out.push({ item: it, lanes });
    } else if (ready && !(chat && taken.has(chat))) {
      const share = choices(it).find(c => !taken.has(c.lane));
      if (share) {
        out.push({ item: it, lanes: [share.lane], share });
        taken.add(share.lane);
      }
    }
    // A project put back for a while (its PC was off) keeps its own PC's place, not the one projects lane: another
    // project could wait up to an hour behind it while nothing runs (planner audit PQ5).
    for (const l of lanes) if (ready || it.kind !== 'project' || l !== 'jobs') taken.add(l);
    if (chat) taken.add(chat);
  }
  return out;
}

/** Moves a waiting item past the next waiting one above (-1) or below (+1). False when it cannot move. */
export function move(q: Queue, itemId: string, dir: -1 | 1): boolean {
  const i = q.items.findIndex(x => x.id === itemId);
  if (i < 0 || q.items[i].state !== 'waiting') return false;
  for (let j = i + dir; j >= 0 && j < q.items.length; j += dir) {
    if (q.items[j].state !== 'waiting') continue;
    const [it] = q.items.splice(i, 1);
    q.items.splice(j, 0, it);
    return true;
  }
  return false;
}

/**
 * Gives waiting pictures to another artist (the Production board's move and Share out): only pictures still waiting
 * change; one drawing now, or done, keeps the artist who drew it. Their PC is worked out again when each starts.
 * Returns how many changed.
 */
export function reassign(q: Queue, ids: string[], as: string): number {
  const want = new Set(ids);
  let n = 0;
  for (const it of q.items) {
    if (!want.has(it.id) || it.kind !== 'picture' || it.state !== 'waiting' || it.as === as) continue;
    it.as = as;
    n++;
  }
  return n;
}

/**
 * The finished lines a line still to do needs: the picture it waits for, and each finished picture of a project still
 * in line (the newest for its step), because the project marks that step done from it when it goes on. Without its
 * line the step has no picture and is drawn again.
 */
export function stillNeeded(q: Queue): Set<string> {
  const out = new Set<string>();
  const projects = new Set<string>();
  for (const x of q.items) {
    if (isFinished(x)) continue;
    if (x.waitFor) out.add(x.waitFor);
    if (x.kind === 'project' && x.project) projects.add(x.project);
  }
  const newest = new Map<string, QItem>();
  for (const x of q.items) {
    if (x.kind !== 'picture' || x.step === undefined || !projects.has(x.project)) continue;
    const key = `${x.project}\n${x.step}`;
    const had = newest.get(key);
    if (!had || had.added.localeCompare(x.added) <= 0) newest.set(key, x);
  }
  for (const x of newest.values()) if (x.state === 'done') out.add(x.id);
  return out;
}

/**
 * The lines kept by a clear. Clear finished (`all` false): every line still to do, and each finished picture a line
 * still to do needs (stillNeeded). Clear the list (`all`): every line but the waiting ones, as its question says;
 * finished lines (Home's unseen results among them) are left to Clear finished (outside audit Q04). What runs now stays
 * either way. Pure.
 */
/** A project line among `adding` whose project is in the queue already (waiting or running), or twice in `adding`. */
export function projectTwice(q: Queue, adding: QItem[]): QItem | undefined {
  const seen = new Set(q.items.filter(x => x.kind === 'project' && (x.state === 'waiting' || x.state === 'running')).map(x => x.project));
  for (const it of adding) {
    if (it.kind !== 'project') continue;
    if (seen.has(it.project)) return it;
    seen.add(it.project);
  }
  return undefined;
}

export function cleared(q: Queue, all: boolean): QItem[] {
  if (all) return q.items.filter(x => x.state !== 'waiting');
  const needed = stillNeeded(q);
  return q.items.filter(x => x.state === 'running' || x.state === 'waiting' || needed.has(x.id));
}

/**
 * Room for `n` more: the oldest finished lines go first, but not one a line still to do waits for (its picture is
 * wanted yet). False when the list is full of work still to do, with nothing dropped: a batch refused costs no history.
 */
export function makeRoom(q: Queue, n: number): boolean {
  const wanted = stillNeeded(q);
  const over = q.items.length + n - MAX_ITEMS;
  if (over <= 0) return true;
  const drop = q.items.filter(x => isFinished(x) && !wanted.has(x.id)).slice(0, over);
  if (drop.length < over) return false;
  q.items = q.items.filter(x => !drop.includes(x));
  return true;
}

/**
 * A picture came back but its step could not be marked done (the plan answered `body`): while another job action runs
 * the plan is only busy for now, so the words say busy and the project is put back to try again (againLater); any other
 * refusal fails it.
 */
export function markRefused(n: number, status: number, body: unknown): { state: 'failed'; error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as { error?: unknown; busy?: unknown };
  if (b.busy === true) return { state: 'failed', error: `Step ${n + 1}'s picture came back while another job action was running (busy)` };
  return { state: 'failed', error: `Step ${n + 1}'s picture came back, but the step could not be marked done: ${String(b.error ?? status)}` };
}

/**
 * A line that did not finish (or was cancelled) put back in line, at the end, with what came of it cleared. A project
 * that has another line in the queue still to run is not put back: it would run twice. The words why, or null when done.
 */
export function putBack(q: Queue, id: string): string | null {
  const i = q.items.findIndex(x => x.id === id && (x.state === 'failed' || x.state === 'cancelled'));
  if (i < 0) return 'Only a line that did not finish, or was cancelled, goes back in line.';
  const y = q.items[i];
  if (y.kind === 'project' && q.items.some(x => x.id !== id && x.kind === 'project' && x.project === y.project && !isFinished(x))) return `${y.projectName || y.title} is in the queue already.`;
  q.items.splice(i, 1);
  for (const k of ['error', 'result', 'ended', 'started', 'after', 'tries', 'shareTries', 'note', 'seen', 'lanes', 'laneName'] as const) delete y[k];
  q.items.push({ ...y, state: 'waiting' });
  return null;
}

/** "this PC", or the linked PC's name. */
export const laneWords = (it: QItem) => it.laneName || (it.lanes?.some(l => l.startsWith('pc:')) ? 'a linked PC' : 'this PC');

const short = (s: string, max = 70) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
/** A line's end: a full stop, unless it ends with its own (a question keeps its question mark). */
const stop = (s: string) => (/[.?!…]$/.test(s) ? s : `${s}.`);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One line of Home's "Waiting for you" from the queue: what came back while he was away, grouped. */
export interface QueueLine {
  key: string;
  kind: 'needs' | 'photos' | 'documents' | 'reply' | 'failed';
  text: string;
  detail: string;
  action: string;
  /** The queue items it stands for (Seen marks them all). */
  ids: string[];
  job?: string;
  chat?: string;
  at: string;
}

/**
 * Home's lines for finished work not yet seen, in this order: a project that needs him, photos to review (per project),
 * documents to review (per project), replies to answer (per chat), and work that did not finish. Written by code.
 */
export function homeLines(q: Queue, chatTitle: (chatId: string) => string = () => ''): QueueLine[] {
  // An agent's run has its own line on Home (src/agents.ts agentHomeLines), with its report.
  // A helper's line has its answer (or why none came) in the lead's chat.
  const fresh = q.items.filter(it => isFinished(it) && it.state !== 'cancelled' && !it.seen && it.kind !== 'agent' && it.kind !== 'helper');
  const out: QueueLine[] = [];
  const newest = (xs: QItem[]) => xs.map(x => x.ended ?? x.added).sort().at(-1) ?? '';
  for (const it of fresh.filter(x => x.state === 'needs')) {
    out.push({ key: `q-needs:${it.id}`, kind: 'needs', text: `${it.projectName || 'A project'} needs you.`, detail: it.error || it.result || 'A step needs your review.', action: 'Open the job', ids: [it.id], job: it.project, at: newest([it]) });
  }
  const byProject = (xs: QItem[]) => {
    const groups = new Map<string, QItem[]>();
    for (const x of xs) groups.set(x.project, [...(groups.get(x.project) ?? []), x]);
    return [...groups.values()];
  };
  for (const g of byProject(fresh.filter(x => x.kind === 'picture' && x.state === 'done'))) {
    const name = g[0].projectName || '';
    const handed = g.filter(x => x.handed && !x.handed.startsWith('Not '));
    out.push({
      key: `q-photos:${g[0].project}`,
      kind: 'photos',
      text: `Review photos${name ? ` for ${name}` : ''}.`,
      detail: [`${plural(g.length, 'picture')} drawn: ${g.slice(0, 3).map(x => `"${short(x.prompt || x.title, 40)}"`).join(', ')}${g.length > 3 ? '…' : ''}`, name ? (handed.length === g.length ? `in ${name}'s specialists\\images` : `${handed.length} of ${g.length} in ${name}'s specialists\\images`) : 'in the gallery'].join(' · '),
      action: 'See them',
      ids: g.map(x => x.id),
      ...(g[0].project ? { job: g[0].project } : {}),
      at: newest(g),
    });
  }
  for (const g of byProject(fresh.filter(x => x.kind === 'project' && x.state === 'done'))) {
    out.push({ key: `q-docs:${g[0].project}`, kind: 'documents', text: `Review documents for ${g[0].projectName || 'a project'}.`, detail: g.map(x => x.result || 'Its steps ran.').join(' '), action: 'Open the job', ids: g.map(x => x.id), job: g[0].project, at: newest(g) });
  }
  const byChat = new Map<string, QItem[]>();
  for (const x of fresh.filter(y => y.kind === 'chat' && y.state === 'done')) byChat.set(x.chat ?? '', [...(byChat.get(x.chat ?? '') ?? []), x]);
  for (const [chat, g] of byChat) {
    const title = chatTitle(chat);
    out.push({ key: `q-reply:${chat}`, kind: 'reply', text: stop(`Reply and answer${title ? `: ${short(title, 50)}` : ''}`), detail: g.length > 1 ? `${plural(g.length, 'answer')} came back to your queued messages.` : g[0].result || 'An answer came back to your queued message.', action: 'Open the chat', ids: g.map(x => x.id), chat, at: newest(g) });
  }
  for (const it of fresh.filter(x => x.state === 'failed')) {
    out.push({ key: `q-failed:${it.id}`, kind: 'failed', text: stop(`Did not finish: ${short(it.title, 60)}`), detail: it.error || 'It stopped without saying why.', action: 'See the queue', ids: [it.id], ...(it.project ? { job: it.project } : {}), at: newest([it]) });
  }
  return out;
}

/** The queue's count line: what is waiting and running, and whether it is paused. */
export function countLine(q: Queue): string {
  const waiting = q.items.filter(x => x.state === 'waiting').length;
  const running = q.items.filter(x => x.state === 'running').length;
  if (!waiting && !running) return q.paused ? 'Paused · nothing in line' : 'Nothing in line';
  return [q.paused ? 'Paused' : '', running ? `${running} running` : '', waiting ? `${waiting} waiting` : ''].filter(Boolean).join(' · ');
}

/**
 * True when a fault means the PC was busy or off for now (the item is put back and tried again), not that it failed. A
 * model that did not load is never "for now", whatever words its runner used: the same file fails the same way again,
 * so it is said once and left for him, not loaded again by itself every two minutes.
 */
export function forNow(error: string): boolean {
  if (/did not load/i.test(error)) return false;
  return /\bbusy\b|answering something else|drawing something else|still drawing|is drawing|could not be reached|not answering|is off\b|log off|being used by its owner|still loading|is answering now|unloaded before the picture started|lost the connection to|in the line there without its turn coming|making a clip for a linked PC|already drawing a picture for another PC|still answering someone at that PC|lending its card memory/i.test(error);
}

/** A refusal because a clip holds this PC's graphics card (src/images.ts CLIP_HAS_CARD, src/runners.ts clipRefusal). */
const CLIP_WORDS = /busy making a clip on its graphics card/i;

/** Put back for now (its PC was busy or off): tried again after this long, up to MAX_TRIES times, then it fails. */
export const AGAIN_MS = 2 * 60_000;
export const MAX_TRIES = 30;
/** Tries on a shared PC that are not counted against an item: after these, a shared PC that keeps failing counts too. */
export const SHARE_FREE = 3;

/**
 * What an item that ended `out` becomes: put back to run again later when its PC was only busy or off for now and it
 * has been put back fewer than MAX_TRIES times (its note says the last reason, never a pile of them); otherwise as it
 * ended. However often its PC stays off, it ends after MAX_TRIES. `clip`: a clip is being made on this PC's graphics card
 * now, so a try refused for it is not counted (a clip can take over the hour MAX_TRIES tries last: max round 2).
 */
export function againLater<T extends { state: QState; error?: string }>(out: T, tries: number | undefined, now = Date.now(), share: false | number = false, clip = false): T | { state: 'waiting'; note: string; after: number; tries: number; shareTries?: number } {
  const n = tries ?? 0;
  if (out.state !== 'failed' || !out.error || !forNow(out.error) || n >= MAX_TRIES) return out;
  // Tried on a PC its queue is shared with (Split the queue; `share`: the tries there so far): that PC being off is not
  // this item's own PC being off, so its first SHARE_FREE tries there are not counted against it (planner audit PQ4).
  // One that answers its hello but keeps failing counts after that, so the item still ends after MAX_TRIES.
  const free = (share !== false && share < SHARE_FREE) || (clip && CLIP_WORDS.test(out.error));
  return { state: 'waiting', note: `${out.error.replace(/\.$/, '')}. Tried again in ${AGAIN_MS / 60_000} minutes.`, after: now + AGAIN_MS, tries: free ? n : n + 1, ...(share !== false ? { shareTries: share + 1 } : {}) };
}

/** The parts of a chat line the queue reads when a message runs again (src/store.ts ChatLine). */
interface SaidLine { role: string; content: string; at: string; from?: string; queued?: string; waiting?: unknown; stopped?: boolean; failed?: boolean }

/**
 * A queued chat message running again (TOMLIN was closed while it ran, or Stop then Resume): 'done' when the message
 * is in the chat with a whole answer after it (or one still owed by a linked PC); otherwise the lines to take out so it
 * is sent again in its place: the message itself and the empty, stopped or failed answers after it (a fault's line is
 * in the chat as words, but it is not an answer).
 * The message is found by its queue item's id (qid), so two queued items with the same words are two messages; a line
 * from before the id was kept is found by its words, sent at or after since. Only the answers up to the next message
 * count: an answer to something typed after it is not its answer.
 */
export function runAgain(lines: SaidLine[], message: string, since: string, qid = ''): 'done' | number[] {
  const had = lines.findLastIndex(l => l.role === 'user' && l.from === 'the queue'
    && (qid && l.queued ? l.queued === qid : !l.queued && l.content === message && l.at >= since));
  if (had < 0) return [];
  const next = lines.findIndex((l, k) => k > had && l.role === 'user');
  const after = lines.slice(had + 1, next < 0 ? lines.length : next);
  if (after.some(l => l.role === 'assistant' && !l.stopped && !l.failed && (l.content.trim() || l.waiting))) return 'done';
  return [had, ...after.flatMap((l, k) => (l.role === 'assistant' && (l.stopped || l.failed || !l.content.trim()) ? [had + 1 + k] : []))];
}

/**
 * A queued chat message's stage on its line, from what its answer says as it goes (the events a chat page is sent):
 * loading, asked, working it out, writing. Anything else leaves the stage as it was.
 */
export function chatStage(event: string, data: Record<string, unknown>, was: string): string {
  if (event === 'status' && typeof data.text === 'string' && data.text.trim()) return data.text.trim().replace(/…$|\.{3}$/, '').slice(0, 120);
  if (event === 'brain') return typeof data.ran === 'string' && data.ran ? `Asked: ${data.ran}`.slice(0, 120) : 'Asked';
  if (event === 'thinking') return typeof data.seconds === 'number' && data.seconds > 0 ? `Working it out (${Math.round(data.seconds)} s)` : 'Working it out';
  if (event === 'text') return 'Writing the answer';
  return was;
}

/**
 * A project's picture steps against its picture lines in the queue, the newest line for each step: `done` came back
 * (the step is to be marked done), `failed` did not come out or was cancelled, `drawing` is waiting or being drawn, and
 * `missing` has no line yet (one is to be added). Only steps still to do count. All of a project's pictures are drawn
 * on the artist's PC while its writer works on another (8 Dec 2026: they were drawn one at a time, the project waiting
 * for each, so the other PCs sat idle). `since`: when the project's line now running was added ('' for a caller that
 * only looks at what is drawing). A picture that failed or was cancelled before then belongs to an earlier try, so the project added again draws that step again, as the
 * words of its stop say (outside audit Q06); one that came back before then is still used.
 */
/**
 * A project's plan was edited (src/jobs.ts editPlan): its picture lines follow their steps to their new numbers, so a
 * picture back from the artist's PC is credited to the step it was drawn for, never to the step that took its old
 * number (planner audit PQ2). A line whose step was taken out belongs to no step now; one still waiting is cancelled.
 */
export function followEdit(q: Queue, project: string, moved: Map<number, number>, at = new Date().toISOString()): void {
  for (const x of q.items) {
    if (x.kind !== 'picture' || x.project !== project || x.step === undefined) continue;
    const to = moved.get(x.step);
    if (to !== undefined) {
      x.step = to;
      continue;
    }
    // Its item was taken out of the plan: no step owns it now. One not started yet is not drawn for nothing.
    delete x.step;
    if (x.state === 'waiting') Object.assign(x, { state: 'cancelled' as const, error: 'Its item was taken out of the plan.', ended: at });
  }
}

export function pictureSteps(q: Queue, project: string, steps: { status: string; redoAt?: string }[], isPicture: (n: number) => boolean, since: string): { done: { n: number; item: QItem }[]; failed: { n: number; item: QItem }[]; drawing: { n: number; item: QItem }[]; missing: number[] } {
  const out = { done: [] as { n: number; item: QItem }[], failed: [] as { n: number; item: QItem }[], drawing: [] as { n: number; item: QItem }[], missing: [] as number[] };
  steps.forEach((s, n) => {
    if (s.status !== 'todo' || !isPicture(n)) return;
    // A step the final check sent back (src/redo.ts): a picture drawn for it before then is the one it rejected.
    const item = q.items.filter(x => x.kind === 'picture' && x.project === project && x.step === n && !(s.redoAt && x.added < s.redoAt)).sort((a, b) => a.added.localeCompare(b.added)).at(-1);
    if (!item || (since && item.added < since && (item.state === 'failed' || item.state === 'cancelled'))) out.missing.push(n);
    else if (item.state === 'done') out.done.push({ n, item });
    else if (item.state === 'waiting' || item.state === 'running') out.drawing.push({ n, item });
    else out.failed.push({ n, item });
  });
  return out;
}
