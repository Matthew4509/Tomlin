// Load early (2.3.3): while TOMLIN waits, the chat model of the person last chatted with is loaded before anyone asks,
// then warmed with one short hidden ask, so the first real answer does not pay for the start. A message sent while it
// loads joins that load (connectChat finds the model loading and waits on it); a message sent while it warms stops the
// warm-up at once (it runs as a step, and a chat outranks a step, src/server/answering.ts). The first ask after a load
// read its prompt at 3.5 t/s against 24-27 after it (GLM 4.7 Flash on the Z240, 13 Dec 2026). The loop is
// src/server/preload.ts; this file holds the rules, so they are tested without a runner.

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
}

/** Why the model is not loaded early now; '' when it is to be loaded. */
export function preloadWhy(f: PreloadFacts): string {
  if (!f.on) return 'Load early is off in the chat gear.';
  if (!f.model) return 'there is no chat model on this PC to load early';
  if (f.loaded) return 'it is loaded already';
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
