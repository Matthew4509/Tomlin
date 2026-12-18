// Load early (2.3.3): while TOMLIN waits, the chat model of the person last chatted with is loaded before anyone asks,
// then warmed with one short hidden ask, so the first real answer does not pay for the start. A message sent while it
// loads joins that load (connectChat finds the model loading and waits on it); a message sent while it warms stops the
// warm-up at once (it runs as a step, and a chat outranks a step, src/server/answering.ts). The first ask after a load
// read its prompt at 3.5 t/s against 24-27 after it (GLM 4.7 Flash on the Z240, 13 Dec 2026). The loop is
// src/server/preload.ts; this file holds the rules, so they are tested without a runner.
import { cardRoomFor, namesOf, type Place, type RunnerLook } from './runners.ts';

/** Nothing has happened for this long (no answer, no load) before a model is loaded early. */
export const PRELOAD_IDLE_MS = 60_000;
/** RAM left over after the whole file is in, so loading early never pushes anything out. */
export const PRELOAD_SPARE = 2 * 2 ** 30;
/** The warm-up: a short ask, a few words back. */
export const WARM_ASK = 'Say "ready" and nothing else.';
export const WARM_TOKENS = 8;

export interface PreloadFacts {
  /** The chat gear's "Load early" tick (unset counts as on). */
  on: boolean;
  /** The model it would load, on this PC; '' when there is none. */
  model: string;
  /** Unloaded by hand or by the idle unload, and nobody has chatted since. */
  held: boolean;
  /** It was loaded early already, and nobody has chatted since. */
  triedUnused: boolean;
  /** That model is loaded or loading now. */
  loaded: boolean;
  /** Some model is loading now. */
  anyLoading: boolean;
  /** Something is answering, a speed test runs, or files are being copied here: why it waits ('' when nothing). */
  busy: string;
  /** Since the last answer, load or start of TOMLIN. */
  idleMs: number;
  /** The model's file size and this PC's free RAM. */
  bytes: number;
  ramFree: number;
  /** Why it cannot be placed without swapping another model out ('' when it can). */
  place: string;
  /** Its last load failed for a reason a load again would not mend, and nothing has changed since (the reason; '' or unset when not). */
  lasting?: string;
}

/** Why the model is not loaded early now; '' when it is to be loaded. */
export function preloadWhy(f: PreloadFacts): string {
  if (!f.on) return 'Load early is off in the chat gear.';
  if (!f.model) return 'there is no chat model on this PC to load early';
  if (f.loaded) return 'it is loaded already';
  if (f.lasting) return `its last load failed and loading it again would fail the same way (${f.lasting}); it is tried again once its file or this PC's model runners change`;
  if (f.held) return 'it was unloaded, and nobody has chatted since';
  if (f.triedUnused) return 'it was loaded early once, and nobody has chatted since';
  if (f.anyLoading) return 'another model is loading';
  if (f.busy) return f.busy;
  if (f.idleMs < PRELOAD_IDLE_MS) return 'TOMLIN has not been idle for a minute yet';
  if (!(f.bytes > 0) || f.bytes + PRELOAD_SPARE > f.ramFree) return 'the whole file does not fit in the free RAM';
  if (f.place) return f.place;
  return '';
}

// Held after an unload: set by the Unload button and the idle unload, cleared by the next chat on any runner.
let heldAt = 0;
export const holdPreload = (now = Date.now()) => void (heldAt = now);
/** Held: an unload came after the last use of any runner (an answer, or a finished load). */
export const preloadHeld = (lastUse: number) => heldAt > 0 && heldAt >= lastUse;

/**
 * The loaded models an early load would let go of, by name ('' when none): the one whose place it takes, and the idle
 * ones a load lets go so it gets the graphics card's room (src/runners.ts cardRoomFor; `cardWant` is 0 for a load on
 * the processor). An early load lets none go: a model loaded on this PC, by hand or for a linked PC, stays loaded (on the
 * Z820 an early load let go of a model the main PC used, then failed, and the next chat waited for a reload).
 */
export function earlyLetGo(at: Place, rs: RunnerLook[], cardWant: number, cardTotal: number): string {
  if ('error' in at || at.already) return '';
  const out = new Set<number>(at.replaces ? [at.index] : []);
  for (const i of cardRoomFor(cardWant, cardTotal, rs, at.index)) out.add(i);
  return namesOf([...out].sort((a, b) => a - b).map(i => rs[i]).filter(Boolean));
}

/**
 * A load that failed for a reason a load again would not mend: the file is packed in a way the runners here cannot
 * read, is of a kind newer than they read, is damaged or incomplete, has a part missing, or is not there. Read from the
 * plain words src/llama.ts whyItFailed and src/server/panes.ts placeChat give.
 */
const LASTING = /cannot read the way this file is packed|newer than the runner that opened it can read|none of this PC's runners is that new|is not complete: parts? .* missing|the file is incomplete or damaged|is not there any more|not in the models folder any more|that folder is not there now|chat format written inside the model file is one the model runner cannot read/i;
export const lastingFault = (why: string): boolean => LASTING.test(why);

/** The words kept for a lasting fault: its first sentence, without the "This model did not load:" start. */
const shortWhy = (why: string) => why.replace(/^This model did not load:\s*/i, '').split(/(?<=\.)\s+/)[0].replace(/\.$/, '');

/**
 * The models whose last load failed for a lasting reason, each with the state it failed in (`stamp`: its file's size
 * and time, and the runners installed). Not loaded early again while the stamp is the same; a new stamp (the file
 * copied again, a new llama.cpp build) forgets it. Kept in memory only: a restart tries once more.
 */
export class LastingFaults {
  private kept = new Map<string, { stamp: string; why: string }>();
  /** Keeps the fault when it is a lasting one; true when kept. */
  keep(model: string, why: string, stamp: string): boolean {
    if (!model || !lastingFault(why)) return false;
    this.kept.set(model, { stamp, why: shortWhy(why) });
    return true;
  }
  /** Why the model is not loaded early ('' when it may be): forgotten once the stamp differs. */
  why(model: string, stamp: string): string {
    const k = this.kept.get(model);
    if (!k) return '';
    if (k.stamp === stamp) return k.why;
    this.kept.delete(model);
    return '';
  }
}

/** L19: how many loads in a row may fail the same way before a model is no longer tried on its own. */
export const REPEAT_LOADS = 3;

/**
 * L19: loads that failed the same way, by model. A damaged file was loaded again on every message (265 times in one
 * day); after REPEAT_LOADS same failures, with the same file and runners (`stamp`), TOMLIN stops trying it on its own
 * and says so. A load that works, a Connect pressed by hand (forget) or a changed file or runner starts the count again.
 */
export class RepeatFaults {
  private kept = new Map<string, { stamp: string; why: string; count: number }>();
  /** A failed load: the number of same failures in a row now. */
  failed(model: string, why: string, stamp: string): number {
    const w = shortWhy(why);
    const k = this.kept.get(model);
    const count = k && k.stamp === stamp && k.why === w ? k.count + 1 : 1;
    this.kept.set(model, { stamp, why: w, count });
    return count;
  }
  /** A load that worked, or one asked for by hand: the count starts again. */
  forget(model: string): void {
    this.kept.delete(model);
  }
  /** The refusal words for a load not asked by hand ('' when it may be tried). */
  refusal(model: string, name: string, stamp: string): string {
    const k = this.kept.get(model);
    if (!k || k.count < REPEAT_LOADS) return '';
    if (k.stamp !== stamp) {
      this.kept.delete(model);
      return '';
    }
    return `${name} did not load ${k.count} times in a row, the same way each time (${k.why}). TOMLIN stops trying it on its own until its file or this PC's model runners change. Press Connect to try it again by hand, or pick another model.`;
  }
}
