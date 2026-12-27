// Chat runners on this PC: more than one chat model can be loaded at once, each in its own llama-server. A loaded model
// stays until someone drops it (the top bar) or another model needs its place: a new model goes beside the loaded ones
// when it fits in the memory free now, else in place of the least recently used one that is not answering; otherwise it
// is refused in plain words. Pure: the server gives what each runner holds and what is free, and this says where the
// model goes.
import { gbText } from './bytes.ts';
import { crashedHere, cudaOrder, type GpuFacts, type RuntimePin } from './runtimes.ts';

/**
 * The CUDA runner for a model held to some cards (its Cards setting): the first installed in those cards' order, never
 * one this PC's first-run test failed on (`failed`) or one known to crash on those cards, as Auto's own order leaves
 * them out (MAX-P1-1: the held-cards pick took cudaOrder bare, so a runner Auto refuses here could start). Undefined:
 * none, and the start takes Auto's pick.
 */
export function heldCardsCuda(pins: Record<string, RuntimePin>, gpus: GpuFacts[], driver: string | null, failed: ReadonlySet<string>, installed: (id: string) => boolean): string | undefined {
  return cudaOrder(pins, 'llama', gpus, driver, { avoid: failed }).filter(id => !crashedHere(pins[id], gpus, driver)).find(installed);
}

/**
 * Why a chat model is not loaded now ('' when it may be): a clip being made holds this PC's graphics card (src/video.ts
 * videoBusy), and a chat load onto the card beside it runs one or both out of its memory. A load on the processor only
 * goes on. Words a queue reads as "for now" (src/queue.ts forNow), so its work is tried again after the clip.
 */
export function clipRefusal(clip: boolean, asked: string, name: string): string {
  return clip && asked !== 'cpu' ? `This PC is busy making a clip on its graphics card, so ${name} is not loaded beside it now. Try again once the clip is done.` : '';
}

const GB = 2 ** 30;

/** The most chat models loaded at once (memory is the real limit; this stops a runaway). */
export const MAX_RUNNERS = 4;

/** One runner as it stands: the model it holds (null when empty), its state, the memory it holds, whether it answers now. */
export interface RunnerLook {
  model: string | null;
  name: string;
  state: string;
  /** Memory it holds now (bytes; 0 when empty). */
  ram: number;
  /** When it last answered (ms), for choosing which model goes first when one has to make room. */
  usedAt: number;
  /** Answering something now (never swapped out from under its answer). */
  busy?: boolean;
  /**
   * The size of its model's file. Windows may move a loaded model's mapped weights out of its working set (`ram`) to
   * the standby list, where they count as free, while they are still that model's: it reads them back at its next
   * answer. So a loaded model is taken to hold its file's size at least (1 Dec: a 144 GB model was loaded beside an
   * 83 GB one on a 256 GB PC, which then stopped answering for over half an hour).
   */
  file?: number;
  /** Graphics card memory it holds now (bytes; 0 or unset when none, or not known on this system). */
  card?: number;
}

/** What a loaded model holds: its working set, or its file's size when Windows shows less (see RunnerLook.file). */
export const holds = (r: RunnerLook): number => Math.max(r.ram, r.file ?? 0);
/** What is really free: `free` less the part of each loaded model that Windows counts as free (on standby). */
export const freeBesides = (free: number, rs: RunnerLook[]): number => free - rs.filter(live).reduce((n, r) => n + Math.max(0, holds(r) - r.ram), 0);

export type Place =
  | { index: number; already: true }
  | { index: number; already: false; replaces: string | null; level: 'ok' | 'tight'; forced?: true }
  | { error: string };

const live = (r: RunnerLook) => !!r.model && (r.state === 'connected' || r.state === 'loading');

/**
 * Where model `id` goes: the runner that has it already; else, when nothing is loaded, the first runner; else beside
 * the loaded ones (an empty runner, or a new one up to MAX_RUNNERS) when it fits in what is free; else in place of the
 * least recently used model that is loaded and not answering (its memory counts as free). `need`: memory the model
 * needs with its context; `free`: memory free now. `force` (the model's "Load even if it does not seem to fit"): it is
 * never refused for its size, and `forced` marks a place the size check would have refused. The rest is as usual: it
 * goes beside the loaded ones only when it fits there, else in place of the least recently used idle one, and it still
 * waits for a model that is loading or answering.
 */
export function place(id: string, name: string, need: number, freeSaid: number, rs: RunnerLook[], max = MAX_RUNNERS, force = false): Place {
  const has = rs.findIndex(r => live(r) && r.model === id);
  if (has >= 0) return { index: has, already: true };
  const free = freeBesides(freeSaid, rs);
  if (!rs.some(live)) {
    if (need > free + 2 * GB) return force ? { index: 0, already: false, replaces: null, level: 'tight', forced: true } : { error: tooBig(name, need, free, null) };
    return { index: 0, already: false, replaces: null, level: need <= free ? 'ok' : 'tight' };
  }
  const empty = rs.findIndex(r => !live(r));
  const slot = empty >= 0 ? empty : rs.length < max ? rs.length : -1;
  if (slot >= 0 && need <= free) return { index: slot, already: false, replaces: null, level: 'ok' };
  // A model that is loading is not swapped out from under its own load, nor one answering now.
  const swap = rs.map((r, i) => ({ r, i })).filter(x => live(x.r) && x.r.state === 'connected' && !x.r.busy).sort((a, b) => a.r.usedAt - b.r.usedAt)[0];
  if (swap) {
    const room = free + holds(swap.r);
    if (need > room + 2 * GB) return force ? { index: swap.i, already: false, replaces: swap.r.model, level: 'tight', forced: true } : { error: tooBig(name, need, room, swap.r.name) };
    return { index: swap.i, already: false, replaces: swap.r.model, level: need <= room ? 'ok' : 'tight' };
  }
  if (slot >= 0 && need <= free + 2 * GB) return { index: slot, already: false, replaces: null, level: 'tight' };
  const others = rs.filter(live);
  const loading = others.filter(r => r.state === 'loading');
  if (loading.length) return { error: `${namesOf(loading)} ${loading.length > 1 ? 'are' : 'is'} still loading. Wait for it to finish, then load ${name}.` };
  if (slot < 0 || others.every(r => r.busy)) return { error: `${namesOf(others)} ${others.length > 1 ? 'are' : 'is'} answering now, and ${name} needs ${others.length > 1 ? 'the place of one of them' : 'its place'}. Wait for the answer to finish (or press Stop), then try again.` };
  if (force && slot >= 0) return { index: slot, already: false, replaces: null, level: 'tight', forced: true };
  return { error: tooBig(name, need, free, null) };
}

function tooBig(name: string, need: number, room: number, swapped: string | null): string {
  return `${name} needs about ${gbText(need)} with its context, and only ${gbText(room)} is free${swapped ? ` once ${swapped} is unloaded` : ''}. Close other programs (or drop a model with Drop in the top bar), or choose a smaller model or context.`;
}

/** Below this, letting a model go for the card is not worth its load later. */
const CARD_GAIN_MIN = 0.5 * GB;

/**
 * The runners to let go before model `want` bytes (its file and context cache) loads on a graphics card of `cardTotal`
 * bytes: idle loaded models (connected, not answering) that hold part of the card, least recently used first, until the
 * new one has its room or none is left. Not `slot` (the runner it goes into: emptied by its own load). None when the card
 * has the room already, or when letting them all go would free less than half a gigabyte. On a small card
 * (4 GB) a model loaded beside another got 0.9 GB of the card in place of 2.1 GB and wrote at 8.8 tok/s in place of 13.7.
 */
export function cardRoomFor(want: number, cardTotal: number, rs: RunnerLook[], slot: number): number[] {
  if (want <= 0 || cardTotal <= 0) return [];
  const held = (r: RunnerLook) => (live(r) ? r.card ?? 0 : 0);
  let free = cardTotal - rs.reduce((n, r, i) => n + (i === slot ? 0 : held(r)), 0);
  const wanted = Math.min(want, cardTotal);
  if (free >= wanted) return [];
  const idle = rs.map((r, i) => ({ r, i })).filter(x => x.i !== slot && x.r.state === 'connected' && !!x.r.model && !x.r.busy && held(x.r) > 0).sort((a, b) => a.r.usedAt - b.r.usedAt);
  const out: number[] = [];
  let gained = 0;
  for (const x of idle) {
    if (free >= wanted) break;
    out.push(x.i);
    free += held(x.r);
    gained += held(x.r);
  }
  return gained >= CARD_GAIN_MIN ? out : [];
}

/** "A", "A and B", "A, B and C". */
export function namesOf(rs: { name: string }[]): string {
  const n = rs.map(r => r.name);
  return n.length < 2 ? (n[0] ?? '') : `${n.slice(0, -1).join(', ')} and ${n.at(-1)}`;
}

/**
 * The runner a chat with no model of its own answers on (the manager, enhance, alt text): the one holding `main` (the
 * model picked in the chat pane), else the first loaded one, else the first runner.
 */
export function mainIndex(rs: RunnerLook[], main: string | null): number {
  const m = main ? rs.findIndex(r => live(r) && r.model === main) : -1;
  if (m >= 0) return m;
  const first = rs.findIndex(r => r.state === 'connected');
  if (first >= 0) return first;
  const any = rs.findIndex(live);
  return any >= 0 ? any : 0;
}
