// Start the day (the alt Home, public/althome.js): ticked chat staff have their models loaded at the start of a day, on
// the PC each one works on, so the first message does not wait for a load. Plan: docs/ALT-HOME-REVIEW-2026-12-20.md,
// sections 4 and 5. A dry run says, per hire, where the model is, whether it is loaded, whether it fits beside what is
// loaded now and what was ticked before it, and why not; a real run loads one model per PC at a time, PCs side by side.
//
// The plain parts are here with everything from outside handed in (the hires, the PCs as they said last, this PC's
// own fit check), so test/startday.test.ts runs them with made-up facts. The server's side is in src/server/team.ts.
import { gbText } from './bytes.ts';

const GB = 2 ** 30;
/** RAM a linked PC keeps for its own system in the estimate (src/calc.ts OS_RAM says the same for a fit). */
const KEPT_RAM = 3 * GB;
/** The minutes a linked PC lets a model loaded for this PC sit unused while someone uses it, when it does not say (src/nodestaff.ts unusedRule). */
export const UNUSED_MINUTES = 10;
export const HERE = 'here';

/** A PC as it is now. on: answers and idle; busy: answering; loading: a model loads there; away: its owner pressed "I need to use the pc"; off: not answering; guest: this PC is only a guest there. */
export type PcState = 'on' | 'busy' | 'loading' | 'away' | 'off' | 'guest';

export interface DayPc {
  /** HERE for this PC, else the linked PC's id. */
  id: string;
  name: string;
  state: PcState;
  ram: { total: number; used: number };
  /** Graphics card memory of its own (null: none, or not known). */
  card: { total: number; used: number } | null;
  /** Chat models loaded (or loading) there now, and the most it holds at once. */
  runners: number;
  max: number;
  /** Its free-unused minutes (src/nodestaff.ts unusedRule), null when it did not say; 0 = never let go. */
  freeUnused: number | null;
  /** A Bootable USB stick: a model loaded there stays (unusedRule lets nothing go on one). */
  stick: boolean;
  /** Why it takes no staff (Backups only, held by a cluster), '' when it does. */
  takesNone: string;
  /** Short names of the models loaded there now, and the lead each helper there works for (src/helpers.ts). */
  loaded: string[];
  helping: string[];
}

export interface DayHire {
  id: string;
  name: string;
  role: string;
  kind: 'chat' | 'image' | 'video';
  /** HERE, a linked PC's id, or null when they have no model to load. */
  pc: string | null;
  /** The model's id on that PC, and its short name. */
  model: string;
  modelName: string;
  /** The memory the model needs with its context (bytes): this PC's own figure, or a guess from a linked PC's file size; 0 = not known. */
  need: number;
  loaded: boolean;
  loading: boolean;
  /** Why it cannot be loaded, said by the server (the model is not there any more, that PC does not share it), '' when it can. */
  gone: string;
}

/** One model ticked before this one, on the same PC, that the plan loads first. */
export interface Planned {
  model: string;
  name: string;
  need: number;
}

/** This PC's own fit check (src/server/panes.ts chatPlaceWith): beside what is loaded and the models planned before it. */
export type HereFit = (model: string, planned: Planned[]) => { ok: true; note?: string } | { ok: false; why: string };

/** loaded: there already; loading: loading now (not by this plan); load: this plan loads it; same: another ticked hire's model, loaded once; no: will not load; skip: nothing to load. */
export type RowPlan = 'loaded' | 'loading' | 'load' | 'same' | 'no' | 'skip';

export interface PlanRow {
  id: string;
  name: string;
  pc: string | null;
  pcName: string;
  model: string;
  modelName: string;
  need: number;
  plan: RowPlan;
  why: string;
  /** A linked PC's fit is a guess from what it said last. */
  estimated: boolean;
  /** The hire whose load this one shares ('same'). */
  same?: string;
  /** "May be let go after N minutes unused while someone uses that PC." on a linked PC that lets models go. */
  note?: string;
  /** Refused for its size: counted as "over" in the PC's bars. */
  over?: boolean;
}

export interface Bar {
  total: number;
  used: number;
  add: number;
  over: number;
}

export interface PcPlan {
  id: string;
  name: string;
  state: PcState;
  ram: Bar;
  card: Bar | null;
  runners: number;
  max: number;
  loaded: string[];
  helping: string[];
  note: string;
}

/** Every hire as the page lists them, ticked or not. */
export interface Person {
  id: string;
  name: string;
  role: string;
  kind: DayHire['kind'];
  pc: string | null;
  pcName: string;
  modelName: string;
  need: number;
  loaded: boolean;
}

/** The line a linked PC that lets models go gets ('' for this PC, a stick, or a PC set to never let go). */
export function unusedNote(p: DayPc): string {
  if (p.id === HERE || p.stick || p.freeUnused === 0) return '';
  return `May be let go after ${p.freeUnused ?? UNUSED_MINUTES} minutes unused while someone uses that PC.`;
}

/** Where a model of `need` bytes goes in the estimate: on the card as far as it has room, the rest in RAM. */
export function split(need: number, cardFree: number): { card: number; ram: number } {
  const card = Math.max(0, Math.min(need, cardFree));
  return { card, ram: need - card };
}

const pcWord = (p: DayPc | undefined, pc: string | null) => (pc === HERE ? 'this PC' : p ? `"${p.name}"` : 'that PC');

/** Every hire as the page lists them. */
export function peopleOf(hires: DayHire[], pcs: DayPc[]): Person[] {
  return hires.map(h => ({ id: h.id, name: h.name, role: h.role, kind: h.kind, pc: h.pc, pcName: h.pc === HERE ? 'This PC' : pcs.find(p => p.id === h.pc)?.name ?? '', modelName: h.modelName, need: h.need, loaded: h.loaded }));
}

/**
 * The plan for the ticked hires, in their order: what each would do, and each PC's memory as bars (used now, what the
 * plan adds, what was refused for its size). Nothing loaded now is let go: this PC's check refuses a model that would
 * take a loaded one's place, and a PC holds no more chat models than its most. A linked PC's fit is a guess from what
 * it said last (its RAM and card in use now, 3 GB of RAM kept for its system): said "estimated".
 */
export function planDay(hires: DayHire[], pcs: DayPc[], fitHere: HereFit): { rows: PlanRow[]; pcs: PcPlan[] } {
  const room = new Map(pcs.map(p => [p.id, { card: p.card ? Math.max(0, p.card.total - p.card.used) : 0, ram: Math.max(0, p.ram.total - p.ram.used - (p.id === HERE ? 0 : KEPT_RAM)), addCard: 0, addRam: 0, over: 0, planned: [] as (Planned & { id: string })[] }]));
  const rows: PlanRow[] = [];
  for (const h of hires) {
    const p = pcs.find(x => x.id === h.pc);
    const r = room.get(h.pc ?? '');
    const row: PlanRow = { id: h.id, name: h.name, pc: h.pc, pcName: h.pc === HERE ? 'This PC' : p?.name ?? '', model: h.model, modelName: h.modelName, need: h.need, plan: 'no', why: '', estimated: false };
    const put = (plan: RowPlan, why: string, more: Partial<PlanRow> = {}) => rows.push({ ...row, plan, why, ...more });
    if (h.kind === 'image') { put('skip', 'Picture staff are not loaded here yet: their model loads when they draw.'); continue; }
    if (h.kind === 'video') { put('skip', 'Video staff load their model when a clip is made.'); continue; }
    if (!h.pc) { put('skip', h.gone || 'They have no model to load.'); continue; }
    if (!p || !r) { put('no', 'That PC is not linked to this one any more.'); continue; }
    if (h.gone) { put('no', h.gone); continue; }
    if (h.loaded) { put('loaded', 'Loaded already.'); continue; }
    if (h.loading) { put('loading', 'Loading now.'); continue; }
    const first = r.planned.find(x => x.model === h.model);
    if (first) { put('same', `Uses the same model as ${first.name}: it loads once.`, { same: first.id }); continue; }
    if (p.takesNone) { put('no', `${pcWord(p, h.pc)} ${p.takesNone}.`); continue; }
    if (p.state === 'off') { put('no', `${pcWord(p, h.pc)} is not answering.`); continue; }
    if (p.state === 'away') { put('no', `${pcWord(p, h.pc)} is in use by its owner for now: it loads nothing for other PCs until they are done.`); continue; }
    if (p.state === 'guest') { put('no', `This PC is a guest on ${pcWord(p, h.pc)}: a guest's model loads only when it asks something.`); continue; }
    if (p.runners + r.planned.length >= p.max) { put('no', `${pcWord(p, h.pc)} would have ${p.max} chat models loaded: that is the most it holds at once, and nothing loaded is let go for this.`); continue; }
    let note: string | undefined;
    if (h.pc === HERE) {
      const f = fitHere(h.model, r.planned);
      if (!f.ok) { put('no', f.why, { over: /needs about/.test(f.why) }); if (/needs about/.test(f.why)) r.over += h.need; continue; }
      note = f.note;
    } else if (h.need > 0 && h.need > r.card + r.ram) {
      r.over += h.need;
      put('no', `Needs about ${gbText(h.need)}, and ${pcWord(p, h.pc)} has about ${gbText(r.card + r.ram)} free (estimated).`, { estimated: true, over: true });
      continue;
    }
    const s = split(h.need, r.card);
    r.card -= s.card;
    r.ram = Math.max(0, r.ram - s.ram);
    r.addCard += s.card;
    r.addRam += s.ram;
    r.planned.push({ id: h.id, model: h.model, name: h.name, need: h.need });
    const there = h.pc !== HERE;
    const why = there ? (h.need ? 'Fits (estimated from what that PC said last).' : 'Its size is not known there: it may not fit.') : s.card && !s.ram ? 'Fits on the graphics card.' : s.card ? 'Fits, partly on the graphics card.' : 'Fits in RAM.';
    put('load', note ? `${why} ${note}` : why, { estimated: there, ...(there && unusedNote(p) ? { note: unusedNote(p) } : {}) });
  }
  return {
    rows,
    pcs: pcs.map(p => {
      const r = room.get(p.id)!;
      return { id: p.id, name: p.id === HERE ? 'This PC' : p.name, state: p.state, ram: { total: p.ram.total, used: p.ram.used, add: r.addRam, over: r.over }, card: p.card ? { total: p.card.total, used: p.card.used, add: r.addCard, over: 0 } : null, runners: p.runners, max: p.max, loaded: p.loaded, helping: p.helping, note: unusedNote(p) };
    }),
  };
}

// ---- A real run: one load per PC at a time, followed by the page (GET /api/staff/start-day?id=) ----

export type RunState = 'waiting' | 'loading' | 'ready' | 'failed' | 'skipped';

export interface RunRow {
  id: string;
  name: string;
  pc: string | null;
  pcName: string;
  model: string;
  modelName: string;
  state: RunState;
  said: string;
  same?: string;
  note?: string;
  /** When its load started and ended (ms); the seconds shown come from them. */
  started?: number;
  ended?: number;
  /** This PC's guess of the load's seconds (none comes back from a linked PC). */
  expect?: number;
}

/** The rows a run starts with: the loads wait for their turn; the rest say what the plan said, and are done. */
export function startRows(rows: PlanRow[]): RunRow[] {
  return rows.map(r => {
    const base = { id: r.id, name: r.name, pc: r.pc, pcName: r.pcName, model: r.model, modelName: r.modelName, ...(r.same ? { same: r.same } : {}), ...(r.note ? { note: r.note } : {}) };
    if (r.plan === 'load' || r.plan === 'same') return { ...base, state: 'waiting' as const, said: 'Waiting for its turn.' };
    if (r.plan === 'loaded') return { ...base, state: 'ready' as const, said: 'Loaded already.' };
    if (r.plan === 'loading') return { ...base, state: 'skipped' as const, said: 'Loading already (started elsewhere).' };
    return { ...base, state: 'skipped' as const, said: r.plan === 'no' ? `Will not load: ${r.why}` : r.why };
  });
}

/** The loads, by PC, in the ticked order: each PC's list is loaded one after another. */
export function loadOrder(rows: PlanRow[]): Map<string, PlanRow[]> {
  const out = new Map<string, PlanRow[]>();
  for (const r of rows) if (r.plan === 'load' && r.pc) out.set(r.pc, [...(out.get(r.pc) ?? []), r]);
  return out;
}

/** A hire sharing another's model takes that one's state once it is done (or stopped). */
export function mirrorSame(rows: RunRow[]): void {
  for (const r of rows) {
    const first = r.same ? rows.find(x => x.id === r.same) : undefined;
    if (!first || r.state !== 'waiting') continue;
    if (first.state === 'ready') Object.assign(r, { state: 'ready', said: `Ready (the same model as ${first.name}).` });
    else if (first.state === 'failed' || first.state === 'skipped') Object.assign(r, { state: first.state, said: `${first.name}'s load did not finish: ${first.said}` });
  }
}

/** What a linked PC said to a load or to "how does it stand" (src/jobrun/copies.ts loadOn), as a row's state. */
export function fromLinked(a: { status: number; body: { state?: string; error?: string } }, pcName: string): { state: RunState; said: string } {
  if (a.status !== 200) return { state: 'failed', said: a.body.error || `"${pcName}" refused the load.` };
  const s = a.body.state;
  if (s === 'loaded') return { state: 'ready', said: 'Ready.' };
  if (s === 'loading') return { state: 'loading', said: `Loading on "${pcName}"…` };
  if (s === 'failed') return { state: 'failed', said: a.body.error || 'It did not load there, and that PC gave no reason.' };
  if (s === 'old') return { state: 'skipped', said: `The TOMLIN on "${pcName}" is older: the model loads there at the first message.` };
  return { state: 'failed', said: `It is not loading on "${pcName}" (it may have been let go to make room).` };
}

/** How waking on this PC stands (src/server/team.ts wakeView), as a row's state. */
export function fromWake(v: { state: string; text?: string; expect?: number }): { state: RunState; said: string; expect?: number } {
  if (v.state === 'on') return { state: 'ready', said: 'Ready.' };
  if (v.state === 'failed') return { state: 'failed', said: v.text || 'The model did not load.' };
  if (v.state === 'loading') return { state: 'loading', said: 'Loading…', ...(v.expect ? { expect: v.expect } : {}) };
  return { state: 'failed', said: 'The load was not started.' };
}

/** The rows the page gets: with seconds so far (or taken), and whether anything still waits or loads. */
export function runView(rows: RunRow[], now: number): { rows: (Omit<RunRow, 'started' | 'ended'> & { seconds: number })[]; done: boolean } {
  return {
    rows: rows.map(({ started, ended, ...r }) => ({ ...r, seconds: started ? Math.max(0, Math.round(((ended ?? now) - started) / 1000)) : 0 })),
    done: rows.every(r => r.state !== 'waiting' && r.state !== 'loading'),
  };
}

/** Stop: the loads not started yet are not started; one under way goes on (it cannot be taken back halfway). */
export function stopRows(rows: RunRow[]): void {
  for (const r of rows) if (r.state === 'waiting' && !r.same) Object.assign(r, { state: 'skipped', said: 'Stopped before it started.' });
  mirrorSame(rows);
}
