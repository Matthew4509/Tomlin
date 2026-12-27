// What a chat model's load does to the chat models loaded already. Pure: the server (src/server/panes.ts connectChat)
// gives what is loaded and how to drop, free and wait, and this decides. Tested in test/loadrules.test.ts.
//
// A node started from a Bootable USB stick keeps ONE chat model at a time: a new load first unloads the idle old model
// (and, when the room is still short, its copy streamed into memory). A model that is answering is never cut: the new
// load waits until it is done.
//
// On a Windows or Linux PC a load asks first. Another model answering: "Load anyway" (only beside it, when both fit),
// "Load when it's done", or Cancel. A model loaded but idle: drop it and load the new one, with a countdown that goes
// ahead when it runs out; Cancel keeps the old model. A load with nobody to ask (a chat start, a helper, an app, a speed
// test) follows the same rules with no window: an idle model is dropped after IDLE_MS, an answering one makes the load
// wait a few minutes (WAIT_MS). Otherwise the unused-model rule goes on as before (src/nodestaff.ts unusedRule).

/** A chat model loaded now, other than the one to load: its short name, and whether (and for whom) it answers. */
export interface Held {
  id: string;
  name: string;
  /** Answering now, or still loading: never cut. */
  busy: boolean;
  /** For whom it answers ("Anna", "a speed test"): '' when it is idle or not known. */
  who: string;
}

/** An idle model is dropped after this when nobody is asked; the window counts down from it. */
export const IDLE_MS = 20_000;
/** With nobody to ask, a load waits this long for a model that is answering. */
export const WAIT_MS = 3 * 60_000;
/** "Load when it's done", and a stick's load, wait this long at most for the answer to end. */
export const DONE_MS = 30 * 60_000;

/** What the window asks: another model answers (three buttons), or one is loaded and idle (a countdown). */
export type LoadAsk =
  | { kind: 'active'; title: string; text: string; model: string; busy: string; who: string }
  | { kind: 'idle'; title: string; text: string; model: string; idle: string[]; seconds: number };

/** The answer from the window: Load anyway, Load when it's done, Drop and load (or the countdown ran out), Cancel. */
export type Decision = 'anyway' | 'when-done' | 'drop' | 'cancel';

export const cleanDecision = (v: unknown): Decision | null => (v === 'anyway' || v === 'when-done' || v === 'drop' || v === 'cancel' ? v : null);

/** "A", "A and B", "A, B and C". */
export const namesOf = (names: string[]): string => (names.length <= 1 ? names[0] ?? '' : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** What the window would ask for loading `model` beside `held` now; null when nothing is loaded beside it (it just loads). */
export function askOf(held: Held[], model: string): LoadAsk | null {
  const busy = held.find(h => h.busy);
  if (busy) return { kind: 'active', title: `Load ${model}?`, text: `${busy.name} is answering ${forWho(busy.who)}. Load ${model} anyway?`, model, busy: busy.name, who: busy.who };
  if (!held.length) return null;
  const idle = held.map(h => h.name);
  return { kind: 'idle', title: `Load ${model}?`, text: `Drop ${namesOf(idle)} and load ${model}?`, model, idle, seconds: Math.round(IDLE_MS / 1000) };
}

/** "for Anna"; "for someone" when it is not known. */
const forWho = (who: string) => `for ${who || 'someone'}`;

/** Said on the card when the window was closed, or Cancel pressed: nothing was loaded, and why. */
export function cancelWords(ask: LoadAsk | null, model: string): string {
  if (ask?.kind === 'active') return `Not loaded: ${ask.busy} is answering ${forWho(ask.who)}, and you did not choose to load ${model}. Nothing changed.`;
  if (ask?.kind === 'idle') return `Not loaded: ${namesOf(ask.idle)} stays loaded, as you chose. ${model} was not loaded.`;
  return `Not loaded: ${model} was not loaded. Nothing changed.`;
}

/** Load anyway, when the new model does not fit beside the one answering: refused, and the answer goes on. */
export const noRoomWords = (busy: Held, model: string): string =>
  `Not loaded: ${model} does not fit beside ${busy.name}, and an answer being given ${forWho(busy.who)} is never stopped for a load. Choose Load when it's done instead.`;

/** Said when a model kept answering past the wait. */
export const stillBusyWords = (busy: Held, model: string, minutes: number): string =>
  `${model} was not loaded: ${busy.name} was still answering ${forWho(busy.who)} after ${minutes} minute${minutes === 1 ? '' : 's'}, and an answer is never cut for a load. Try again when it is done.`;

/** The wait, as said in the log and on the loading line. */
export const waitWords = (busy: Held, model: string): string => `${model} loads when ${busy.name} has finished answering ${forWho(busy.who)}.`;

/** What the load layer gives: what is loaded beside the new model now, and how to drop, free and wait. */
export interface WayDeps {
  /** A node started from a Bootable USB stick: one model at a time, no window. */
  stick: boolean;
  /** The chat models loaded now other than the one to load, as they stand at each look. */
  held: () => Held[];
  /** The new model fits beside every model loaded now, nothing let go. */
  fitsBeside: () => boolean;
  /** Unloads these idle models (by id). */
  drop: (ids: string[]) => Promise<void>;
  /** After the drops: the new model still does not fit in the memory free. */
  roomShort: () => boolean;
  /** Lets go of the unused copies streamed into memory of the models just dropped; the names let go. */
  freeStreamed: (ids: string[]) => Promise<string[]>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  /** A line for the log. */
  said: (line: string) => void;
  /** Stopped (the asker went away): the wait ends and nothing more is done. */
  stopped?: () => boolean;
  idleMs?: number;
  waitMs?: number;
  doneMs?: number;
  /** How often a wait looks again. */
  pollMs?: number;
}

export type Way = { ok: true; beside?: true; dropped: string[]; freed: string[] } | { error: string };

/** Waits while a model loaded beside answers, up to `ms`; the one still answering at the end, or null. */
async function waitIdle(d: WayDeps, ms: number): Promise<Held | null> {
  const until = d.now() + ms;
  for (;;) {
    const busy = d.held().find(h => h.busy) ?? null;
    if (!busy || d.now() >= until || d.stopped?.()) return busy;
    await d.sleep(Math.min(d.pollMs ?? 1000, Math.max(1, until - d.now())));
  }
}

/** Drops every idle model loaded beside (a stick also lets go of their streamed copies when the room is still short). */
async function dropIdle(model: string, d: WayDeps): Promise<{ dropped: string[]; freed: string[] }> {
  const idle = d.held().filter(h => !h.busy);
  if (!idle.length) return { dropped: [], freed: [] };
  await d.drop(idle.map(h => h.id));
  const dropped = idle.map(h => h.name);
  d.said(`Dropped ${namesOf(dropped)} (loaded, not answering) so ${model} loads${d.stick ? ': a USB stick node keeps one model at a time' : ''}.`);
  const freed = d.stick && d.roomShort() ? await d.freeStreamed(idle.map(h => h.id)) : [];
  if (freed.length) d.said(`Let go of the copy of ${namesOf(freed)} streamed into memory: ${model} needs the room.`);
  return { dropped, freed };
}

/**
 * Makes way for a load of `model` (its short name). `decision`: what the window answered (a load asked by hand);
 * undefined: nobody is asked (the same rules, with no window). Never stops an answer.
 */
export async function makeWay(model: string, d: WayDeps, decision?: Decision | null): Promise<Way> {
  const doneMs = d.doneMs ?? DONE_MS;
  const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));
  if (!d.held().length) return { ok: true, dropped: [], freed: [] };
  // A stick: one at a time. The answering model is waited for, then everything idle goes.
  if (d.stick) {
    const first = d.held().find(h => h.busy);
    if (first) d.said(waitWords(first, model));
    const still = first ? await waitIdle(d, doneMs) : null;
    if (still) return { error: stillBusyWords(still, model, minutes(doneMs)) };
    if (d.stopped?.()) return { error: cancelWords(null, model) };
    return { ok: true, ...(await dropIdle(model, d)) };
  }
  if (decision === 'cancel') return { error: cancelWords(askOf(d.held(), model), model) };
  if (decision === 'anyway') {
    const busy = d.held().find(h => h.busy);
    if (d.fitsBeside()) return { ok: true, beside: true, dropped: [], freed: [] };
    // Ended meanwhile: nothing answers now, so the idle ones make way as the window would have asked.
    if (!busy) return { ok: true, ...(await dropIdle(model, d)) };
    return { error: noRoomWords(busy, model) };
  }
  if (decision === 'when-done') {
    const first = d.held().find(h => h.busy);
    if (first) d.said(waitWords(first, model));
    const still = first ? await waitIdle(d, doneMs) : null;
    if (still) return { error: stillBusyWords(still, model, minutes(doneMs)) };
    if (d.stopped?.()) return { error: cancelWords(null, model) };
    return { ok: true, ...(await dropIdle(model, d)) };
  }
  if (decision === 'drop') {
    // Started answering since the window asked: never cut, asked again.
    const busy = d.held().find(h => h.busy);
    if (busy) return { error: `Not loaded: ${busy.name} started answering ${forWho(busy.who)} meanwhile, and an answer is never cut for a load. Load ${model} again to choose.` };
    return { ok: true, ...(await dropIdle(model, d)) };
  }
  // Nobody to ask. One that fits beside an answering model loads beside it at once (as Load anyway would: nothing is
  // stopped, and a helper whose lead is answering never waits on that same answer); else the load waits a few minutes.
  const waitMs = d.waitMs ?? WAIT_MS;
  const idleMs = d.idleMs ?? IDLE_MS;
  for (let round = 0; round < 3; round++) {
    const busy = d.held().find(h => h.busy);
    if (busy) {
      if (d.fitsBeside()) {
        d.said(`${model} loads beside ${busy.name}, which is answering ${forWho(busy.who)}: both fit.`);
        return { ok: true, beside: true, dropped: [], freed: [] };
      }
      d.said(waitWords(busy, model));
      const still = await waitIdle(d, waitMs);
      if (still) return { error: stillBusyWords(still, model, minutes(waitMs)) };
    }
    if (d.stopped?.()) return { error: cancelWords(null, model) };
    if (!d.held().length) return { ok: true, dropped: [], freed: [] };
    // Idle: dropped after the grace, unless one starts answering meanwhile (then the wait above again).
    await d.sleep(idleMs);
    if (d.stopped?.()) return { error: cancelWords(null, model) };
    if (d.held().some(h => h.busy)) continue;
    return { ok: true, ...(await dropIdle(model, d)) };
  }
  const busy = d.held().find(h => h.busy);
  return busy ? { error: stillBusyWords(busy, model, minutes(waitMs)) } : { ok: true, ...(await dropIdle(model, d)) };
}

// ---- What a node says about a speed test (L8, L12) ----

/** "Drop" on a node: what was left to finish, the speed test named apart from an answer or a picture (L8). */
export function leftWords(busy: string[], testing: string[]): string[] {
  return [
    busy.length ? `Left to finish (answering or drawing): ${busy.join(', ')}.` : '',
    testing.length ? `Left to finish (a speed test is running on ${testing.length > 1 ? 'them' : 'it'}): ${testing.join(', ')}.` : '',
  ].filter(Boolean);
}

/**
 * Why a node cannot restart or update now, in the order looked at (L12: a speed test running here was said as "someone
 * at that PC is getting an answer"). `speedTest`: what the speed finder or the runner test says while one runs ('' when
 * none), as "... is running here".
 */
export function ownWorkWords(o: { serving?: string | null; speedTest: string; lending: boolean; busy: boolean; imageBusy: boolean; job: boolean; loading: boolean }): string | null {
  if (o.serving) return o.serving;
  if (o.speedTest) return o.speedTest.replace(/ is running here\b/, ' is running on that PC');
  if (o.lending) return 'answering for a linked PC';
  if (o.busy) return 'someone at that PC is getting an answer';
  if (o.imageBusy) return 'someone at that PC is drawing a picture';
  if (o.job) return 'a job is running on that PC';
  if (o.loading) return 'a model is loading on that PC';
  return null;
}
