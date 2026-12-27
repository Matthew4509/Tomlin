// Expert parallel, the layout TOMLIN works out by itself for a load (cluster part 2, phase 6). The rules come from the
// real runs on the Z240 + Z820 (docs/cluster-native/expert-parallel-real-2026-11-15.md: DeepSeek-V4-Flash 1.84 tok/s
// against 1.16 for the layer split, Qwen3.8 2.45 against 1.69), so a cluster of any PCs gets them with no tuning:
//   - the non-expert part of as many layers as fit goes on this PC's card, never past its free memory (the P2000 spilling
//     into shared memory was the biggest single loss), with output.weight pinned there; the rest stays on this PC's
//     processor, never on a lender's card (0.38 tok/s: every hop crossed the network twice);
//   - small batch buffers (-b 128 -ub 128), which keep the card's compute buffer small;
//   - each PC's run of every layer's experts by its measured speed for this model's kind of weights and its free RAM;
//   - a big lookup table (Qwen3.8's per_layer_token_embd, 26.8 GiB) on the PC where the experts then split fastest.
// The patched runner reads the split from LLAMA_EXPERT_SPLIT (docs/cluster-native/patches 0002, 0003). Pure; tested in
// test/eplayout.test.ts.
import type { Listed } from '../maxplace.ts';
import { lendRamCap, lenderRamCap, LEND_AIM_KEEP } from '../maxplace.ts';
import type { TensorParts } from '../gguf.ts';
import { expectedLayerMs, layerNetMs, GIGABIT, type NetFacts } from './estimate.ts';
import { improveShares } from './experts.ts';
import { gbText } from '../bytes.ts';

const GB = 2 ** 30;

/** What this PC's card keeps free beside the layers with -b 32 -ub 32 (compute buffers and the runner's own use). */
export const EP_CARD_KEEP = 0.5 * GB;
/**
 * The batch buffers of an expert-parallel load. 128 words a batch (2.0.95; it was 32): in the app, reading a prompt ran at
 * 2.3 words a second at 32, since every batch is one trip through the 43 layers to the lenders, and a longer batch makes
 * fewer trips. The real runs found a small batch costs generation little (-b 64 gave 1.81 against 1.84 at 32), and the card
 * keeps 0.15 GB more for it.
 */
export const EP_BATCH = 128;
/** The network until a round trip is measured: 1 ms there and back on gigabit (the sealed relay on the Z240 + Z820 link). */
export const EP_NET: NetFacts = { rttMs: 1, bytesPerSec: GIGABIT };
/**
 * The round trip the honest estimate charges until one is measured per load: 2.8 ms a layer through the sealed relay on
 * a 1 Gb home network (README, measured on the Z240 + Z820).
 */
export const EP_SEALED_NET: NetFacts = { rttMs: 2.8, bytesPerSec: GIGABIT };
/** The same through an unencrypted cluster link (the host chose it, the lender agreed): 1.33 ms a layer (src/linkstream.ts plainPipe). */
export const EP_PLAIN_NET: NetFacts = { rttMs: 1.33, bytesPerSec: GIGABIT };

export interface EpModel {
  name: string;
  parts: TensorParts;
  experts: number;
  used: number;
  /** The width of the hidden state that crosses the network for each layer. */
  hidden: number;
  /** The context cache for the whole model (shared over the layers). */
  kv: number;
}

export interface EpPc {
  name: string;
  /** Free and total RAM (bytes). */
  ramFree: number;
  ramTotal: number;
  /** Bytes a second it reads this model's kind of weights on its processor (0: not measured). */
  ramSpeed: number;
}

export interface EpHost extends EpPc {
  /** Its card as the runner lists it ("CUDA0"); null with none. */
  card: Listed | null;
  /** Bytes a second its card reads weights (0: not measured). */
  cardSpeed: number;
}

export interface EpLender extends EpPc {
  /** Its --rpc address, and the runner's device that is its RAM ("RPC1", its "what" the address). */
  endpoint: string;
  ram: Listed;
  /** Its RAM's buffer type for -ot ("RPC1[address]": numbered within its own server, src/maxplace.ts rpcBuffer). */
  buffer?: string;
  /** A lower RAM cap learned when it stopped answering before (src/jobrun/lendcaps.ts). */
  capRam?: number | null;
  /** Its runner has the expert-skip patch (0001): it takes ":skip"; a stock lender gets the zero expert. */
  patched?: boolean;
  /** Its stream for this load is unencrypted (the host chose it, every lender agreed): the honest figure charges it the plain round trip. */
  plain?: boolean;
  /** Its own card as the runner lists it, and how fast it reads weights: only for the estimate of that PC alone. */
  card?: Listed | null;
  cardSpeed?: number;
}

export interface EpLayout {
  /** -dev, -ts, -ngl and -ot for the runner. */
  dev: string[];
  split: number[];
  ngl: number;
  override: string[];
  /** The environment the runner is started with (LLAMA_EXPERT_SPLIT and the rest). */
  env: Record<string, string>;
  batch: number;
  /** The lenders' --rpc addresses (each once, in the order given). */
  rpc: string[];
  /** Each member's run of expert ids (from..to-1), this PC first. */
  shares: { member: string; from: number; to: number }[];
  /** Where each big table goes, by member name. */
  tables: Record<string, string>;
  /** The time of a word by the speed tests (ms; an estimate), or null when a speed is not known. */
  msPerWord: number | null;
  /**
   * The same, charged as the runner really runs (review C3): every lender a sealed round trip in every layer, and a
   * stock lender its zero expert, whether it holds a pick or not. Null when a speed is not known.
   */
  msCharged: number | null;
  /** This PC alone by the same speed tests, placed as a load on it alone places it (aloneMs). Null when not known. */
  msAlone: number | null;
  /**
   * The fastest lender alone by its own speed tests, when the whole model fits it (its card for the attention, the rest
   * in its RAM). Only said: a Max load runs from this PC, so nothing is loaded there by it. Null when none is known.
   */
  msLender: { name: string; ms: number } | null;
  words: string;
  notes: string[];
}

/** Layers whose non-expert part fits this PC's card (the last layers: llama.cpp's -ngl takes them from the end). */
export function cardLayers(parts: TensorParts, kvPerLayer: number, cardFree: number, keep = EP_CARD_KEEP): { ngl: number; output: boolean; bytes: number } {
  let room = Math.max(0, cardFree - keep);
  const output = parts.output > 0 && parts.output <= room;
  if (output) room -= parts.output;
  let ngl = 0;
  let bytes = output ? parts.output : 0;
  for (let i = parts.layerRest.length - 1; i >= 0; i--) {
    const need = parts.layerRest[i] + kvPerLayer;
    if (need > room) break;
    room -= need;
    bytes += need;
    ngl++;
  }
  return { ngl, output, bytes };
}

const escape = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The layout, or why expert parallel does not apply here. `host`: this PC (the main loader) with its card;
 * `lenders`: the lending PCs whose RAM the runner lists, in --rpc order.
 */
export function planEp(m: EpModel, host: EpHost, lenders: EpLender[], net: NetFacts = EP_NET, charged: NetFacts = EP_SEALED_NET, chargedPlain: NetFacts = EP_PLAIN_NET): EpLayout | { why: string } {
  const p = m.parts;
  const L = p.layerRest.length;
  if (!(m.experts > 1) || !(m.used > 0) || !(p.expertLayer > 0) || !L) return { why: `${m.name} is not a mixture-of-experts model` };
  if (!host.card) return { why: 'this PC has no graphics card for the attention' };
  if (!lenders.length) return { why: 'no lending PC lends its RAM' };
  const kvPer = m.kv / L;
  const card = cardLayers(p, kvPer, host.card.free);
  // This PC's RAM holds the layers not on the card, the token table and the small tensors (and output if the card has no room).
  const cpuRest = p.layerRest.slice(0, L - card.ngl).reduce((a, b) => a + b, 0) + kvPer * (L - card.ngl) + p.tokenTable + p.other + (card.output ? 0 : p.output);
  const each = p.expertLayer / m.experts;
  const perExpert = each * L;
  const pcs: EpPc[] = [host, ...lenders];
  // What each PC's RAM can still take for experts; below 0 when what it already holds is over its cap. A way that puts
  // a PC over its cap (this PC's own part included) is never used: it is refused instead (outside audit I13, 17 Dec 2026).
  const room = (i: number, tablesOn: number) => {
    const cap = i === 0 ? lendRamCap(host.ramFree) - cpuRest : lenderRamCap(lenders[i - 1].ramFree, lenders[i - 1].ramTotal, LEND_AIM_KEEP, lenders[i - 1].capRam ?? null);
    return cap - tablesOn;
  };
  if (room(0, 0) < 0) return { why: `this PC cannot hold its own part of ${m.name} (${gbText(cpuRest)}: the layers off its card and the token table) while it keeps its RAM free` };
  const known = pcs.every(x => x.ramSpeed > 0);
  const per = pcs.map(x => (x.ramSpeed > 0 ? (each / x.ramSpeed) * 1000 : 0));
  const wire = layerNetMs(m.hidden, net);
  const netMs = pcs.map((_, i) => (i === 0 ? 0 : wire));

  // Each way of placing the big tables (one PC each), the experts split for it; the fastest (or the most room) wins.
  // The work is bounded however many PCs and tables there are: the split is searched for in full once, with no table
  // anywhere (the most room each PC has); each way then starts from that split, moved only as far as its tables need,
  // and only the few fastest of those starts are searched further. With 8 PCs and 3 tables, searching all 512 ways
  // in full held the server for a minute.
  const tables = p.tables;
  let best: { owned: number[]; at: number[]; cost: number } | null = null;
  const ways = tables.length ? Math.pow(pcs.length, Math.min(tables.length, 3)) : 1;
  // The time of each split tried, kept over every way: the ways mostly meet at the same splits.
  const times = new Map<string, number>();
  const cost = (o: number[]) => {
    const key = o.join(',');
    let c = times.get(key);
    if (c === undefined) times.set(key, (c = expectedLayerMs(o, m.used, per, netMs)));
    return c;
  };
  const roomy = pcs.map((_, i) => Math.min(m.experts, Math.floor(Math.max(0, room(i, 0)) / perExpert)));
  const base = known && roomy.reduce((a, b) => a + b, 0) >= m.experts ? improveShares(startShares(roomy, m.experts, per), roomy, m.used, per, netMs, times) : null;
  const tried: { owned: number[]; at: number[]; caps: number[]; cost: number }[] = [];
  for (let w = 0; w < ways; w++) {
    const at = tables.map((_, t) => (t < 3 ? Math.floor(w / Math.pow(pcs.length, t)) % pcs.length : 0));
    const on = pcs.map((_, i) => at.reduce((n, a, t) => n + (a === i ? tables[t].bytes : 0), 0));
    const left = pcs.map((_, i) => room(i, on[i]));
    if (left.some(r => r < 0)) continue;
    const caps = left.map(r => Math.min(m.experts, Math.floor(r / perExpert)));
    if (caps.reduce((a, b) => a + b, 0) < m.experts) continue;
    if (!known) {
      // Unknown speeds: the way with the most room left over.
      const c = -caps.reduce((a, b) => a + b, 0);
      if (!best || c < best.cost - 1e-9) best = { owned: startShares(caps, m.experts, null), at, cost: c };
      continue;
    }
    const owned = base ? fitShares(base, caps, m.experts, per) : startShares(caps, m.experts, per);
    tried.push({ owned, at, caps, cost: cost(owned) });
  }
  // The fastest starts (the first way on a tie, as listed), each searched further; the fastest after that wins.
  const SEARCHED = 3;
  for (const t of tried.map((t, n) => ({ t, n })).sort((a, b) => a.t.cost - b.t.cost || a.n - b.n).slice(0, SEARCHED).sort((a, b) => a.n - b.n)) {
    const done = improveShares(t.t.owned.slice(), t.t.caps, m.used, per, netMs, times);
    const c = cost(done);
    if (!best || c < best.cost - 1e-9) best = { owned: done, at: t.t.at, cost: c };
  }
  if (!best) {
    const need = perExpert * m.experts + tables.reduce((n, t) => n + t.bytes, 0);
    return { why: `the PCs cannot hold ${m.name}'s experts (${gbText(need)} with its tables) while each keeps its RAM free` };
  }

  // The runner's devices: this PC's card, then the lenders' RAM in use. Every layer's non-expert part on the card
  // (-ts 1/0/..) up to -ngl; the rest on this PC's processor. The lenders' cards are never named.
  const shares: EpLayout['shares'] = [];
  const spec: string[] = [];
  let from = 0;
  best.owned.forEach((n, i) => {
    if (n <= 0) return;
    const name = i === 0 ? 'CPU' : lenders[i - 1].ram.name;
    shares.push({ member: pcs[i].name, from, to: from + n });
    spec.push(`${name}=${from}-${from + n - 1}${i > 0 && lenders[i - 1].patched ? ':skip' : ''}`);
    from += n;
  });
  const override: string[] = [];
  if (card.output) override.push(`^output\\.weight=${host.card.name}`);
  const tableAt: Record<string, string> = {};
  tables.forEach((t, k) => {
    const i = best!.at[k];
    tableAt[t.name] = pcs[i].name;
    if (i > 0) override.push(`${escape(t.name)}=${lenders[i - 1].buffer ?? `${lenders[i - 1].ram.name}[${lenders[i - 1].ram.what}]`}`);
  });
  // Every lender stays named: the runner's RPC device names follow the whole --rpc list, as it was listed.
  const usedLenders = lenders;
  const msPerWord = known && host.cardSpeed > 0 ? wordMs(p, card, kvPer, host, best.cost) : null;
  // The honest figure and this PC alone, for the guard before a load (slowerThanAlone). The split itself is still chosen
  // with the cheaper network figure: changing that changes the layouts the real runs were tuned on (left for later).
  // Each lender its own link's round trip: the plain one when its stream is unencrypted for this load.
  const wireOf = (i: number) => (i === 0 ? 0 : layerNetMs(m.hidden, lenders[i - 1].plain ? chargedPlain : charged));
  const netAll = pcs.map((_, i) => wireOf(i));
  const idle = pcs.map((_, i) => (i === 0 ? 0 : wireOf(i) + (lenders[i - 1].patched ? 0 : per[i])));
  const msCharged = msPerWord !== null ? wordMs(p, card, kvPer, host, expectedLayerMs(best.owned, m.used, per, netAll, idle)) : null;
  const msAlone = msPerWord !== null ? aloneMs(m, kvPer, host.card.free, host) : null;
  const msLender = msPerWord !== null ? fastestLender(m, lenders, kvPer) : null;
  const notes: string[] = [];
  if (card.ngl < L) notes.push(`This PC's card holds the attention of ${card.ngl} of ${L} layers (${gbText(card.bytes)} of its ${gbText(host.card.free)} free); the other ${L - card.ngl} run on its processor.`);
  // Named, as one PC with no figure shares out every PC's experts by room (outside audit MAX-08).
  const unmeasured = pcs.filter(x => !(x.ramSpeed > 0)).map(x => (x === host ? 'this PC' : `"${x.name}"`));
  if (!known) notes.push(`No speed test figures for this kind of model yet from ${unmeasured.join(' and ')}, so the experts are shared by free RAM: a slow PC with much RAM is given many.`);
  const words = `expert parallel: ${shares.map(s => `"${s.member}" holds experts ${s.from} to ${s.to - 1} of every layer`).join(', ')}; "${host.name}" does the attention on its card${Object.entries(tableAt).filter(([, w]) => w !== host.name).map(([t, w]) => `; ${t} in "${w}"'s RAM`).join('')}`;
  return {
    dev: [host.card.name, ...usedLenders.map(l => l.ram.name)],
    split: [1, ...usedLenders.map(() => 0)],
    ngl: card.ngl,
    override,
    env: { LLAMA_EXPERT_SPLIT: spec.join(';'), GGML_CUDA_NO_PINNED: '1' },
    batch: EP_BATCH,
    rpc: [...new Set(usedLenders.map(l => l.endpoint))],
    shares,
    tables: tableAt,
    msPerWord,
    msCharged,
    msAlone,
    msLender,
    words,
    notes,
  };
}

const tokS = (msPerWord: number) => (1000 / msPerWord).toFixed(1);

/**
 * Why an expert-parallel load would be slower than this PC alone ('' when it would not, or cannot be told): the guard
 * before the load (review C3), so a split that cannot beat one PC is never loaded (each such load took 26 to 28 minutes
 * and kept the slower speed). Only when the model fits this PC alone (`fitsAlone`); otherwise the split is for room.
 */
export function slowerThanAlone(layout: Pick<EpLayout, 'msCharged' | 'msAlone'>, fitsAlone: boolean | null | undefined): string {
  if (fitsAlone !== true || !layout.msCharged || !layout.msAlone) return '';
  if (layout.msCharged < layout.msAlone) return '';
  return `by the speed tests it would write about ${tokS(layout.msCharged)} tok/s split (a round trip to every lender in every layer), and this PC alone about ${tokS(layout.msAlone)}`;
}

/**
 * Words when a lender alone would write faster than both the split and this PC alone ('' when not, or not known): for
 * the load's note and the log only, as a Max load runs from this PC (review C3). `fitsAlone`: as slowerThanAlone.
 */
export function fasterElsewhere(layout: Pick<EpLayout, 'msCharged' | 'msAlone' | 'msLender'>, fitsAlone: boolean | null | undefined): string {
  const l = layout.msLender;
  if (!l || !layout.msCharged) return '';
  const here = fitsAlone === true && layout.msAlone ? layout.msAlone : Infinity;
  if (l.ms >= layout.msCharged || l.ms >= here) return '';
  return `by the speed tests "${l.name}" alone would write about ${tokS(l.ms)} tok/s, against about ${tokS(layout.msCharged)} split${Number.isFinite(here) ? ` and ${tokS(here)} on this PC alone` : ''}. Max mode runs the model from this PC, so it was not moved: to use that speed, chat with the model on "${l.name}"`;
}

/**
 * Layers that fit a card whole, experts and all (the last layers, as llama.cpp's -ngl takes them from the end), with the
 * output first: how a load of the model on one PC alone places it when the card has room for whole layers.
 */
export function wholeCardLayers(parts: TensorParts, kvPerLayer: number, cardFree: number, keep = EP_CARD_KEEP): { ngl: number; output: boolean } {
  let room = Math.max(0, cardFree - keep);
  const output = parts.output > 0 && parts.output <= room;
  if (output) room -= parts.output;
  let ngl = 0;
  for (let i = parts.layerRest.length - 1; i >= 0; i--) {
    const need = parts.layerRest[i] + kvPerLayer + parts.expertLayer;
    if (need > room) break;
    room -= need;
    ngl++;
  }
  return { ngl, output };
}

/**
 * One PC alone by its speed tests (MX2): the faster of the two ways a load on it alone can place the model. Whole
 * layers on its card, experts and all, as many as fit (the whole model when it fits: a 17.5 GiB model on a 22 GiB card
 * was rated 3.8 tok/s with every expert in RAM, where it writes near 90 on the card, so a split at 4.7 loaded anyway);
 * or the attention of the layers on the card and every expert in its RAM. Chosen experts only are read each word.
 */
export function aloneMs(m: Pick<EpModel, 'parts' | 'experts' | 'used'>, kvPer: number, cardFree: number, pc: Pick<EpHost, 'cardSpeed' | 'ramSpeed'>): number {
  const p = m.parts;
  const L = p.layerRest.length;
  const each = p.expertLayer / m.experts;
  const attn = cardLayers(p, kvPer, cardFree);
  const split = wordMs(p, attn, kvPer, pc, m.used * (each / pc.ramSpeed) * 1000);
  if (!(pc.cardSpeed > 0)) return split;
  const whole = wholeCardLayers(p, kvPer, cardFree);
  // Every layer reads its chosen experts each word: the card's layers at the card's speed, the rest from RAM.
  const wholeMs = wordMs(p, whole, kvPer, pc, 0) + m.used * each * 1000 * (whole.ngl / pc.cardSpeed + (L - whole.ngl) / pc.ramSpeed);
  return Math.min(split, wholeMs);
}

/** The fastest lender alone (msLender): as one PC alone places the model (aloneMs), with its card when it has one. */
function fastestLender(m: EpModel, lenders: EpLender[], kvPer: number): { name: string; ms: number } | null {
  const p = m.parts;
  const L = p.layerRest.length;
  let best: { name: string; ms: number } | null = null;
  for (const l of lenders) {
    if (!(l.ramSpeed > 0)) continue;
    const onCard = !!l.card && (l.cardSpeed ?? 0) > 0;
    const card = onCard ? cardLayers(p, kvPer, l.card!.free) : { ngl: 0, output: false, bytes: 0 };
    const ram = p.layerRest.slice(0, L - card.ngl).reduce((a, b) => a + b, 0) + kvPer * (L - card.ngl) + p.tokenTable + p.other + (card.output ? 0 : p.output) + p.expertLayer * L + p.tables.reduce((n, t) => n + t.bytes, 0);
    if (ram > lendRamCap(l.ramFree)) continue;
    const ms = aloneMs(m, kvPer, onCard ? l.card!.free : 0, { cardSpeed: onCard ? l.cardSpeed! : 0, ramSpeed: l.ramSpeed });
    if (!best || ms < best.ms) best = { name: l.name, ms };
  }
  return best;
}

/** A first split: by speed when known (faster PCs more), else by room; within each cap, adding up to `total`. */
function startShares(caps: number[], total: number, per: number[] | null): number[] {
  const weight = caps.map((c, i) => (per && per[i] > 0 ? Math.min(c, total) / per[i] : c) || 0);
  const sum = weight.reduce((a, b) => a + b, 0) || 1;
  const owned = caps.map((c, i) => Math.min(c, Math.floor((total * weight[i]) / sum)));
  let left = total - owned.reduce((a, b) => a + b, 0);
  for (let pass = 0; left > 0 && pass < 2; pass++)
    for (let i = 0; i < owned.length && left > 0; i++) {
      const add = Math.min(left, caps[i] - owned[i]);
      owned[i] += add;
      left -= add;
    }
  return owned;
}

/**
 * A split moved into smaller caps: each PC keeps what still fits it, and what no longer fits goes to the PCs with room
 * left, the fastest first (the PC asked first on a tie). Adds up to `total` when the caps do.
 */
function fitShares(owned: number[], caps: number[], total: number, per: number[]): number[] {
  const out = owned.map((n, i) => Math.min(n, caps[i]));
  let left = total - out.reduce((a, b) => a + b, 0);
  const order = out.map((_, i) => i).sort((a, b) => per[a] - per[b] || a - b);
  for (const i of order) {
    if (left <= 0) break;
    const add = Math.min(left, caps[i] - out[i]);
    out[i] += add;
    left -= add;
  }
  return out;
}

/** ms a word: the card's layers, the processor's layers, every layer's expert part (expected), and the output. */
function wordMs(p: TensorParts, card: { ngl: number; output: boolean }, kvPer: number, host: Pick<EpHost, 'cardSpeed' | 'ramSpeed'>, expertLayerMs: number): number {
  const L = p.layerRest.length;
  let ms = 0;
  p.layerRest.forEach((b, i) => {
    const onCard = i >= L - card.ngl;
    ms += ((b + kvPer) / (onCard ? host.cardSpeed : host.ramSpeed)) * 1000;
  });
  ms += (p.output / (card.output ? host.cardSpeed : host.ramSpeed)) * 1000;
  return ms + expertLayerMs * L;
}
