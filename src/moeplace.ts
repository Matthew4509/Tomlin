// A mixture-of-experts model on Auto on a graphics card: TOMLIN places it itself, not llama.cpp's own fit. Every layer
// goes to the card (-ngl 99) and the experts of the first N layers stay in RAM (--n-cpu-moe N), N worked out from the
// card's free memory and the model's sizes. Measured 14 Dec 2026 on an RTX 3060 12 GB (about 11.3 GiB free), Qwen4
// 35B-A3B Q4_K_XL (41 layers, about 0.5 GiB of experts a layer, about 2 GiB outside them): N = 25 wrote 27.5 tok/s and
// read 319, llama.cpp's fit 22-23 and 172-199. N = 23 and under is a cliff: the card is over-full, Windows quietly moves
// card memory into shared RAM and the speed halves with no error, so the sum keeps a margin. Plain parts, tested in
// test/moeplace.test.ts; src/server/panes.ts placeChat and src/speedfinder.ts firstSweep use them.
import type { TensorParts } from './gguf.ts';

const GIB = 2 ** 30;
const MIB = 2 ** 20;

/** What a card keeps free beyond the weights, cache and compute buffer: enough to stay off the cliff. */
export const MOE_MARGIN = 0.75 * GIB;

/**
 * llama.cpp's compute buffer on the card for a prompt chunk of `ubatch` tokens (an estimate): about 0.4 GiB at its own
 * 512, 0.85 GiB at the 2048 a mixture-of-experts start is given (src/llama.ts chatArgs). B1: llama-server said
 * "CUDA0 compute buffer size = 859.70 MiB" for Qwen4-35B-A3B Q4_K_XL at -ub 2048 on the 3060 (15 Dec 2026); the old
 * 1.25 GiB kept one layer's experts too many in RAM (N 28; the finder's rows: 28 left 0.97 GB free, 26 left 0.19 GB
 * with no spill).
 */
export const computeBytes = (ubatch: number): number => 0.25 * GIB + Math.max(1, ubatch) * 0.3 * MIB;

/** The bytes outside the experts that go to the card: each layer's rest, the output and the small tensors (not the token table or lookup tables, which stay in RAM). */
export const cardRestOf = (p: TensorParts): number => p.layerRest.reduce((n, b) => n + b, 0) + p.output + p.other;

export interface MoeSizes {
  /** Block layers (--n-cpu-moe counts them from the first). */
  layers: number;
  /** All the experts of one layer, bytes. */
  expertLayer: number;
  /** Bytes outside the experts that go to the card (cardRestOf). */
  cardRest: number;
}

export interface MoeRoom {
  /** The card's free memory now (with this model not loaded), bytes. */
  cardFree: number;
  /** The context cache on the card (0 when it is kept in RAM). */
  cache: number;
  /** The prompt chunk (-ub) it starts with. */
  ubatch: number;
  /** Anything else on the card beside it (a guessing model, a vision add-on), bytes. */
  extra?: number;
}

/**
 * The experts of how many first layers stay in RAM: N = layers - floor(room / expertLayer), clamped to [0, layers],
 * where room = card free - the rest on the card - cache - extra - compute buffer - MOE_MARGIN. `left`: what the card
 * is expected to keep free once loaded (the margin and what no whole layer of experts fills). Null: no sizes, or even
 * every expert in RAM leaves no room (llama.cpp's own fit then stays).
 */
export function moeSplit(m: MoeSizes, r: MoeRoom): { n: number; left: number } | null {
  if (!(m.layers > 0) || !(m.expertLayer > 0) || !(r.cardFree > 0)) return null;
  const room = r.cardFree - m.cardRest - r.cache - (r.extra ?? 0) - computeBytes(r.ubatch) - MOE_MARGIN;
  if (room < 0) return null;
  const n = Math.min(m.layers, Math.max(0, m.layers - Math.floor(room / m.expertLayer)));
  return { n, left: room - (m.layers - n) * m.expertLayer + MOE_MARGIN };
}

/**
 * Whether a chat start is placed this way: a mixture-of-experts model on a graphics card with memory of its own, on Auto
 * (not every layer on the card, every expert in RAM or a number of layers the person chose), not a setup the speed
 * finder saved (`found`: it was measured as it is), not llama.cpp's fit asked with a margin, on one card, and not with
 * lenders (Max mode, expert parallel: they place it themselves) or an NVIDIA card with another card in one runner.
 */
export function placesMoe(run: { place: string; found?: unknown; fitMargin?: number; rpc?: string[]; maxPlace?: unknown }, o: { moe: boolean; device: string | undefined; card: boolean; cards: number; experts?: boolean; mixed?: boolean }): boolean {
  if (!o.moe || !o.device || o.device === 'cpu' || !o.card || o.cards !== 1 || o.experts || o.mixed) return false;
  return run.place === 'auto' && !run.found && !run.fitMargin && !run.rpc?.length && !run.maxPlace;
}

/** The log line for a start placed this way. */
export const moeWords = (model: string, n: number, layers: number, card: string, left: number): string =>
  `${model}: experts of the first ${n} of ${layers} layers in RAM, the rest on ${card} (worked out from its sizes; ${(left / GIB).toFixed(1)} GB left free on the card).`;
