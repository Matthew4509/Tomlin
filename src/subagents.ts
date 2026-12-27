// The Sub agents part of the chat's side panel (public/subagentsside.js, GET /api/chat/subagents): who works for the
// open chat now (its helper runs that wait or work, and the artist drawing its pictures), who could help it now (a
// hire whose PC answers, is free, and has their model loaded), and every hire who could ever be a helper, with why
// each one cannot help now. Plain parts only: everything from outside (runs, choices, PCs, runners, the queue) is
// handed in, so the tests run it without the server (src/server/subagents.ts gathers it).
import type { HelperChoice, HelperRun, PcNow } from './helpers.ts';

/** One entry of the part: who, on which PC with which model, a short state word, and what it is doing now. */
export interface SubagentItem {
  staff: { id: string; name: string };
  pc: { id: string; name: string };
  model: string;
  /** One word for the entry's mark: working, waiting, loading, free, busy, notloaded, offline. */
  state: SubagentState;
  /** The state in a few words ("Working", "Free", "Offline"). */
  words: string;
  /** What it is doing, short ("Reading web pages: old clock history", "Drawing a picture", "Free"). */
  doing: string;
  /** The task's short title, when it works on one. */
  title?: string;
}

export type SubagentState = 'working' | 'waiting' | 'loading' | 'free' | 'busy' | 'notloaded' | 'offline';

export interface SubagentsView {
  active: SubagentItem[];
  available: SubagentItem[];
  all: SubagentItem[];
}

/** A picture the queue draws for this chat (src/server/queue.ts), as the route reads it. `left`: seconds, null not known. */
export interface PictureNow {
  staff: { id: string; name: string };
  pc: { id: string; name: string };
  model: string;
  state: 'waiting' | 'running';
  left: number | null;
  title: string;
}

/** A run as it is read here: a run of src/helpers.ts, and its web mark when the run carries one. */
export type RunNow = Pick<HelperRun, 'staff' | 'pc' | 'model' | 'title' | 'task' | 'state' | 'stage'> & { web?: boolean };

export interface SubagentsInput {
  /** The chat's helper runs (src/helpers.ts runsOf). */
  runs: RunNow[];
  /** Who can help this chat now (src/helpers.ts helperChoices, with the same input the helper tool gives it). */
  choices: HelperChoice[];
  /** The team: every hire, for All. */
  members: Array<{ id: string; name: string; model?: string | null; role: string }>;
  /** The chat's own hire ('' for none) and its PC ('here' or a linked PC's id): the lead is never its own helper. */
  lead: string;
  leadPc: string;
  pcs: PcNow[];
  kind: (role: string) => string;
  parse: (ref: string) => { kind: 'none' } | { kind: 'here'; id: string } | { kind: 'remote'; pc: string; model?: string };
  /** A model on this PC: its runner's state and name now ('lead' when it is the lead's own runner), or null with none. */
  here: (id: string) => { state: 'connected' | 'loading' | 'lead'; name: string } | null;
  /** Pictures for this chat in the queue, waiting or being drawn. */
  pictures?: PictureNow[];
}

const mins = (s: number) => Math.max(1, Math.round(s / 60));
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/**
 * What a run is doing, short: its stage's words without the name and PC in front (the entry shows those), and for a
 * web task at work, the pages it reads and its title.
 */
export function runDoing(r: RunNow): string {
  const st = r.stage?.state ?? r.state;
  const title = (r.title || '').trim();
  if (r.state === 'working' && (st === 'working' || st === 'loaded') && r.web) return title ? `Reading web pages: ${title}` : 'Reading web pages';
  const text = String(r.stage?.text ?? '');
  const lead = [`${r.staff.name} on ${r.pc.name}: `, `${r.staff.name}: `].find(p => text.startsWith(p));
  const rest = lead ? text.slice(lead.length) : text;
  if (st === 'working' || st === 'loaded') return title ? `Writing its answer: ${title}` : 'Writing its answer';
  if (rest) return cap(rest);
  return r.state === 'waiting' ? 'Waiting for its turn' : 'Working';
}

const runState = (r: RunNow): SubagentState => {
  const st = r.stage?.state ?? r.state;
  if (r.state === 'waiting' || st === 'waiting') return 'waiting';
  if (st === 'loading' || st === 'loads') return 'loading';
  return 'working';
};

const WORDS: Record<SubagentState, string> = { working: 'Working', waiting: 'Waiting', loading: 'Loading', free: 'Free', busy: 'Busy', notloaded: 'Model not loaded', offline: 'Offline' };

const item = (staff: SubagentItem['staff'], pc: SubagentItem['pc'], model: string, state: SubagentState, doing: string, title?: string): SubagentItem =>
  ({ staff: { ...staff }, pc: { ...pc }, model, state, words: WORDS[state], doing, ...(title ? { title } : {}) });

/** A helper who can be asked now, as the entry says it: free with its model loaded, loading it, busy, or to load it. */
function choiceItem(c: HelperChoice): SubagentItem {
  if (c.busy) return item(c.staff, c.pc, c.model, 'busy', `Busy: ${c.busy}`);
  if (c.loaded) return item(c.staff, c.pc, c.model, 'free', 'Free');
  if (c.loading) {
    const left = c.loading.expect ? Math.max(0, c.loading.expect - c.loading.elapsed) : 0;
    return item(c.staff, c.pc, c.model, 'loading', `Loading ${c.model}${left > 0 ? `, about ${mins(left)} min left` : ''}`);
  }
  return item(c.staff, c.pc, c.model, 'notloaded', `Online, ${c.model} not loaded (it loads first when asked)`);
}

/** A hire who cannot be asked now, with why: their PC is offline, or their model is not ready there. */
function standingItem(m: SubagentsInput['members'][number], i: SubagentsInput): SubagentItem {
  const ref = i.parse(String(m.model ?? ''));
  const staff = { id: m.id, name: m.name };
  if (ref.kind === 'here') {
    const r = i.here(ref.id);
    const pc = { id: 'here', name: 'this PC' };
    const model = r?.name || ref.id;
    if (r?.state === 'lead') return item(staff, pc, model, 'busy', 'Its model is the one writing this chat\'s answers');
    if (r?.state === 'loading') return item(staff, pc, model, 'loading', `Loading ${model}`);
    return item(staff, pc, model, 'notloaded', `${model} is not loaded on this PC`);
  }
  if (ref.kind === 'remote') {
    const p = i.pcs.find(x => x.id === ref.pc);
    const pc = { id: ref.pc, name: p?.name || 'a linked PC' };
    const there = ref.model ? p?.models?.find(x => x.id === ref.model) : null;
    const model = there?.name || ref.model || p?.model || 'whatever its PC has loaded';
    if (!p?.ok) return item(staff, pc, model, 'offline', 'Offline: its PC does not answer now');
    if (ref.pc === i.leadPc) return item(staff, pc, model, 'busy', 'On the same PC as this chat\'s own model');
    if (p.backupsOnly) return item(staff, pc, model, 'offline', 'Its PC keeps backups only');
    if (p.heldByCluster) return item(staff, pc, model, 'busy', 'Its PC is working in a cluster now');
    if (ref.model && !there) return item(staff, pc, model, 'notloaded', 'Its model is not on that PC any more');
    if (there?.kind === 'image') return item(staff, pc, model, 'notloaded', 'Its model draws pictures, so it cannot help with words');
    return item(staff, pc, model, 'notloaded', 'No model loaded on its PC');
  }
  return item(staff, { id: '', name: 'no PC' }, '', 'notloaded', 'No model given');
}

const pictureItem = (p: PictureNow): SubagentItem => p.state === 'running'
  ? item(p.staff, p.pc, p.model, 'working', `Drawing a picture${p.left && p.left > 0 ? `, about ${mins(p.left)} min left` : ''}`, p.title)
  : item(p.staff, p.pc, p.model, 'waiting', 'Waiting to draw a picture', p.title);

/** The three lists: Active (working for this chat now), Available (free now, model loaded), All (every chat hire). */
export function subagentsOf(i: SubagentsInput): SubagentsView {
  const live = i.runs.filter(r => r.state === 'waiting' || r.state === 'working');
  const active = [...live.map(r => item(r.staff, r.pc, r.model, runState(r), runDoing(r), r.title || undefined)), ...(i.pictures ?? []).map(pictureItem)];
  // One entry for each hire: the first of their runs or pictures (a hire works on one task at a time on one PC).
  const busyNow = new Map<string, SubagentItem>();
  for (const a of active) if (!busyNow.has(a.staff.id)) busyNow.set(a.staff.id, a);
  const available = i.choices.filter(c => c.loaded && !c.busy && !busyNow.has(c.staff.id)).map(choiceItem);
  const byId = new Map(i.choices.map(c => [c.staff.id, c]));
  const all = i.members
    .filter(m => m.id !== i.lead && i.kind(m.role) === 'chat' && !!m.model)
    .map(m => {
      const now = busyNow.get(m.id);
      if (now) return now;
      const c = byId.get(m.id);
      return c ? choiceItem(c) : standingItem(m, i);
    })
    .sort((a, b) => Number(a.state === 'offline') - Number(b.state === 'offline') || a.staff.name.localeCompare(b.staff.name));
  return { active, available, all };
}
