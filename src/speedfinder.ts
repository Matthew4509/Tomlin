// The speed finder (PLAN-2026-10-21-SPEED-FINDER.md): one chat model on one PC is started several ways, each timed
// with the same prompts, and the fastest setup that passes every check is recommended. Nothing is saved while it runs;
// the setup is saved only when "Go with this config" is pressed. The plain parts are here, tested in
// test/speedfinder.test.ts: which setups are tried (setupsFor), which one is recommended (recommend), whether a speed
// trick wrote the same words (sameWords) and how long a test takes (estimateMinutes). The run itself is in
// src/server/finder.ts.
import { guessersFor, LOAD_SPARE, type Listed } from './runset.ts';
import { RUNNER_NAMES, type RunnerName } from './runtimes.ts';
import type { RunOptions } from './store.ts';
import { gbText } from './bytes.ts';
import { moeSplit } from './moeplace.ts';

const GB = 2 ** 30;
const MB = 2 ** 20;

/** What the finder needs to know about the PC it runs on. */
export interface PcFacts {
  /**
   * Graphics cards chat can use here, with memory of their own (none: the CPU only), biggest first. Bytes. `ids`: each
   * runner's name for it (src/devices.ts), for card choice; none known: no card rows. `runners`: the card runners with
   * code for it (a CUDA build may have none for an older card); not known: every one.
   */
  cards: { name: string; total: number; free: number; ids?: string[]; runners?: RunnerName[] }[];
  /** Physical cores. */
  cores: number;
  /** Logical processors (threads the processor runs at once; not known: the cores). */
  logical?: number;
  /** The PC's chat threads now (0: llama.cpp's own choice). */
  threads: number;
  /** The chat models on this PC. */
  models: Listed[];
  /**
   * The card runners installed here for chat, in the order Auto tries them (CUDA needs an NVIDIA card; CUDA 12 and
   * CUDA 13 are two builds); none known: not tried.
   */
  runners?: RunnerName[];
  /** RAM free now, in bytes (not known: the rows that keep the whole model in RAM are not tried). */
  ramFree?: number;
}

/** What it needs to know about the model (sizes from its file, src/gguf.ts). */
export interface ModelFacts extends Listed {
  moe: boolean;
  layers: number;
  /** Bytes of expert weights a layer (0: dense, or not known). */
  expertsPerLayer: number;
  /** Bytes of everything else. */
  rest: number;
  /**
   * Of `rest`, the bytes that go to the card (the layers outside their experts, the output; not the token table or a
   * lookup table, which stay in RAM: src/moeplace.ts cardRestOf). Not known: `rest`.
   */
  cardRest?: number;
  /** Its context cache at the context it is set to. */
  ctxBytes: number;
  /**
   * Bytes every start puts on the card beside it (its vision add-on, an mmproj file): the chat start's own expert sum
   * counts them (src/server/panes.ts moeFor), so the sweep does too. Not known: 0.
   */
  cardExtra?: number;
  /** The smallest model of the same family on this PC, with its own cache at this context; null: none here. */
  guesser: (Listed & { ctxBytes: number }) | null;
  /** Its file has its own built-in guesser (an MTP head, src/gguf.ts). */
  mtp?: boolean;
  /**
   * For a model only the newest llama.cpp builds read (src/runnerneed.ts): the other installed card runners that new,
   * beside the one it starts on, by their runtimes.json id and name. Each is tried, as a build can change the speed.
   */
  otherBuilds?: { id: string; name: string }[];
}

/** Row a: the setup saved now, and what its start said. */
export interface NowFacts {
  run: RunOptions;
  /** Some layers or experts stayed in RAM (a card's start line said so); false when wholly on the card, or no card. */
  spilled: boolean;
  /** Bytes it held on the card. */
  cardBytes: number;
}

/** One try. `follows: 'sweep'`: its N of experts in RAM is the best sweep row's plus `plus`, set when the sweep is done. */
export interface Setup {
  id: string;
  name: string;
  why: string;
  run: RunOptions;
  /** Leaves little on the card on purpose: shown, never recommended unless it keeps 0.5 GB free. */
  tight?: boolean;
  /** A step of the expert sweep (0, 1, 2): a failed step ends the steps after it. */
  sweep?: number;
  follows?: 'sweep';
  plus?: number;
}

const WORKING = 512 * MB;
const DRAFT_WORKING = 0.3 * GB;
/** A guessing model's cache over this is given q8_0 (its own only; the big model's cache is left alone). */
const BIG_DRAFT_CACHE = 0.25 * GB;
/**
 * A context cache this big (f16) is worth halving even on a mixture-of-experts model: the card room it frees takes more of
 * the model. Measured on the Z820's 3060, Qwen3.8 at 262,144 (6 GB of cache): q8_0 wrote 2.32 tok/s at 17k against 1.54.
 */
const BIG_CACHE = 2 * GB;
const family = (name: string) => name.toLowerCase().split('-')[0];

/**
 * The first N of `--n-cpu-moe` worth trying: the same sum a chat start on Auto makes (src/moeplace.ts moeSplit), on the
 * card's room as what row a held plus what is free, less the rest of the model on the card, its cache, the compute
 * buffer of a 2048-token chunk and the margin. Rounded so more stays in RAM (the safe side). 0: no sweep (no card, a
 * dense model, or the experts do not fit at all).
 */
export function firstSweep(pc: PcFacts, m: ModelFacts, now: NowFacts): number {
  const card = biggest(pc);
  if (!card || !m.moe || !m.expertsPerLayer || !m.layers) return 0;
  // The vision add-on too (MAX-P2-1): left out, N came out short of the start's own by its size, and the step nearer the edge went over it.
  // A saved guessing model on this card too (D-MAX b): its file, its cache and about 0.3 GB working, as the chat start counts it.
  const r = now.run;
  const draftHere = !!r.draft && r.draftOn !== 'ram' && (!r.draftCard?.length || r.draftCard.some(i => card.ids?.includes(i)));
  const g: { bytes: number; ctxBytes?: number } | null = !draftHere ? null : m.guesser?.id === r.draft ? m.guesser : pc.models.find(x => x.id === r.draft) ?? null;
  const gCache = (g?.ctxBytes ?? 0) * ((r.draftCache ?? r.cache) === 'f16' ? 1 : 17 / 32);
  const draft = g ? g.bytes + gCache + DRAFT_WORKING : 0;
  const fit = moeSplit({ layers: m.layers, expertLayer: m.expertsPerLayer, cardRest: m.cardRest ?? m.rest }, { cardFree: card.free + now.cardBytes, cache: r.kvRam ? 0 : m.ctxBytes, ubatch: 2048, extra: (m.cardExtra ?? 0) + draft });
  return !fit || fit.n >= m.layers ? 0 : Math.max(1, fit.n);
}

/** The guessing model's cache as the draft rows start it (q8_0 when large). */
const draftCacheBytes = (g: { ctxBytes: number }) => (g.ctxBytes > BIG_DRAFT_CACHE ? g.ctxBytes * (34 / 32 / 2) : g.ctxBytes);

/** Expert layers that make room on the card for the guessing model (its file, its cache, about 0.3 GB working). */
export function draftLayers(m: ModelFacts): number {
  if (!m.guesser || !m.expertsPerLayer) return 0;
  return Math.ceil((m.guesser.bytes + draftCacheBytes(m.guesser) + DRAFT_WORKING) / m.expertsPerLayer);
}

/** A smaller cache needs flash attention on, so "off" is dropped with it. */
const q8Run = ({ fa, ...r }: RunOptions): RunOptions => ({ ...r, cache: 'q8_0', ...(fa === 'on' ? { fa } : {}) });
const biggest = (pc: PcFacts) => [...pc.cards].sort((a, b) => b.total - a.total)[0] ?? null;

/**
 * The cards for planning again once the model is loaded: every card, with its runner names (the card rows need them),
 * and the biggest card's room as read now. No card read now: none, as before.
 */
export function cardsNow(cards: PcFacts['cards'], now: { name: string; total: number; free: number } | null): PcFacts['cards'] {
  if (!now) return [];
  const big = biggest({ cards } as PcFacts);
  return big ? cards.map(c => (c === big ? { ...c, free: now.free } : c)) : [now];
}

/**
 * The finder's cards: the runners' own list (src/devices.ts cardsOf, biggest first), each with its runner names and the
 * runners that have code for it, and the room read now (`now`: the card the bar reads, with its free memory) on the card
 * of that name, else on the biggest. Every card comes from the one list, so a card's name, size and runner names are one
 * card's (audit C8). No runner list yet: the card read now, without names; none read now: the CPU only.
 */
export function finderCards(known: { label: string; total: number; ids: string[] }[], now: { name: string; total: number; free: number } | null, runnersFor: (c: { label: string; total: number; ids: string[] }) => RunnerName[]): PcFacts['cards'] {
  if (!now) return [];
  if (!known.length) return [now];
  const cards = known.map(c => ({ name: c.label, total: c.total, free: c.total, ids: c.ids, runners: runnersFor(c) }));
  const same = (a: string, b: string) => a.toLowerCase().includes(b.toLowerCase()) || b.toLowerCase().includes(a.toLowerCase());
  const read = cards.find(c => same(c.name, now.name)) ?? cards[0];
  read.free = Math.max(0, Math.min(read.total, read.total - (now.total - now.free)));
  return cards;
}

const RUNNER_NAME: Record<RunnerName, string> = { cuda: 'CUDA 12', cuda13: 'CUDA 13', vulkan: 'Vulkan', rocm: 'ROCm' };

/** A setup in plain words. */
export function describeRun(run: RunOptions, names: (id: string) => string = id => id, cardNames: (ids: string[]) => string = ids => ids.join(' + ')): string {
  const where = run.place === 'card' ? 'every layer on the card' : run.place === 'ram' ? 'every expert in RAM' : run.place === 'layers' ? `the experts of ${run.moeCpu} layers in RAM` : 'Auto';
  return [
    where,
    run.fitMargin ? `${run.fitMargin} MB held back on the card` : '',
    `cache ${run.cache}`,
    run.fa ? `flash attention ${run.fa}` : '',
    run.load === 'whole' ? 'the whole model read into RAM at the start' : run.load === 'resident' ? 'lazy mode off (nothing left on the disk to read later)' : run.load === 'lazy' ? "lazy mode on (llama.cpp's own way)" : '',
    run.threads ? `${run.threads} threads` : '',
    run.batch ? `batch ${run.batch}` : '',
    run.draft ? `guessing model ${names(run.draft)}${run.draftOn === 'ram' ? ' in RAM' : ''}` : run.spec === 'ngram' ? 'copy-ahead' : run.spec === 'mtp' ? 'built-in guesser (MTP)' : '',
    run.draftMax ? `guesses of up to ${run.draftMax} words` : '',
    run.runner ? `${RUNNER_NAME[run.runner as RunnerName] ?? run.runner} runner` : '',
    run.cards?.length ? `only on the ${cardNames(run.cards)}` : '',
    run.draft && run.draftCard?.length ? `guessing model on the ${cardNames(run.draftCard)}` : '',
  ].filter(Boolean).join(', ');
}

/**
 * The tries for one model on one PC: row a (the setup saved now) first, then at most 3 (Quick) or 7 (Full), the most
 * likely gain first. A try that cannot change anything on that PC is left out; one Quick has no room for, or one that
 * needs a model not on that PC, is listed in `left` with why. The context is never changed, except for the sizes the
 * user ticked to test (`contexts`), added after the rest. q4_0 is never tried.
 */
export function setupsFor(pc: PcFacts, m: ModelFacts, now: NowFacts, size: 'quick' | 'full', contexts: number[] = []): { rows: Setup[]; left: { name: string; why: string }[] } {
  const r = now.run;
  const card = biggest(pc);
  const left: { name: string; why: string }[] = [];
  // `first`: the placement rows of a mixture-of-experts model on a card, ahead of every other row in Quick and Full.
  const cand: (Setup & { quick: boolean; first?: boolean })[] = [];
  const add = (quick: boolean, s: Setup, first = false) => {
    if (!cand.some(c => c.id === s.id)) cand.push({ ...s, quick, ...(first ? { first } : {}) });
  };
  let aSweep = false;
  const guesser = m.guesser && guessersFor(m, pc.models).includes(m.guesser.id) ? m.guesser : null;
  if (!r.draft && !guesser) left.push({ name: 'Guessing model', why: `needs a smaller ${family(m.name)} model on this PC: not tried` });
  const draftRun = (extra: Partial<RunOptions>): RunOptions => ({ ...r, ...extra, draft: guesser!.id, ...(r.cache === 'f16' && guesser!.ctxBytes > BIG_DRAFT_CACHE ? { draftCache: 'q8_0' as const } : {}) });
  const threadRows = (quick: boolean, second: boolean) => {
    for (const t of second ? [pc.cores - 1] : [pc.cores]) {
      if (t >= 1 && t !== pc.threads && t !== r.threads) add(quick, { id: `threads-${t}`, name: `${t} thread${t === 1 ? '' : 's'}`, why: `${card ? 'Part of the model runs' : 'The model runs'} on the CPU: the number of threads can change its speed.`, run: { ...r, threads: t } });
    }
  };
  const fa = (quick: boolean, v: 'on' | 'off') => {
    if (card && r.cache === 'f16' && r.fa !== v) add(quick, { id: `fa-${v}`, name: `Flash attention ${v}`, why: 'Some cards are faster with it, some slower: measured, not guessed.', run: { ...r, fa: v } });
  };
  const ngram = (quick: boolean) => {
    if (!r.draft && r.spec !== 'ngram') add(quick, { id: 'ngram', name: 'Copy-ahead', why: 'Guesses from words already in the chat: helps when an answer repeats them (edits, quotes). No second model.', run: { ...r, spec: 'ngram' } });
  };
  const sweepN = firstSweep(pc, m, now);
  const q8Moe = (bytes: number): Setup => ({ id: 'q8', name: 'Smaller context cache (q8_0)', why: `The context cache takes about ${(bytes / GB).toFixed(1)} GB of card memory at this context: q8_0 halves it, so more of the model fits on the card. Answers stay as good (q4_0 is never tried).`, run: q8Run(r) });
  const margin = (quick: boolean, mb: 512 | 256, own = false) => {
    if (card && r.place === 'auto' && now.spilled && r.fitMargin !== mb) add(quick, { id: `margin-${mb}`, name: own ? `llama.cpp's own fit, ${mb} MB held back on the card` : `Auto, ${mb} MB held back on the card`, why: own ? 'llama.cpp places the model by its own fit instead of the experts of some layers in RAM: measured against it.' : 'llama.cpp keeps 1 GB of each card free on purpose; less held back fits more of the model.', run: { ...r, fitMargin: mb }, ...(mb === 256 ? { tight: true } : {}) });
  };

  if (!card) {
    threadRows(true, false);
    threadRows(true, true);
    ngram(true);
    if (guesser) add(false, { id: 'draft-ram', name: `Guessing model ${guesser.name}`, why: 'A small model of the same family guesses the next few words; this model checks them. The answer is its own.', run: draftRun({ draftOn: 'ram' }) });
  } else if (now.spilled && m.moe && sweepN) {
    // A mixture-of-experts model with experts left in RAM: the card's edge found by measuring, first in Quick and Full.
    // Row a on Auto starts at N itself (src/moeplace.ts, the same sum), so it is that row; then two layers' experts more
    // on the card (nearer the edge: on the 3060, Qwen 4 at N = 25 wrote 27.5 tok/s, at 27 25.0, but at 23 the card was
    // over-full and it fell to 15.7), two more in RAM, and a couple more threads than the cores on the best of them (6
    // threads on a 4-core, 8-thread i7: 31.0 against 27.5). Quick has room for 3: with row a not at N, the row with two
    // more in RAM goes to Full. The guessing models, llama.cpp's own fit and the rest follow in Full.
    const k = draftLayers(m);
    // A big context cache first: halving it frees more card room than anything else here.
    const bigCache = r.cache === 'f16' && m.ctxBytes >= BIG_CACHE;
    if (bigCache) add(true, q8Moe(m.ctxBytes), true);
    // (Auto is placed so only on one card: spread over two or more, llama.cpp's own fit places it.)
    const oneCard = r.cards?.length ? pc.cards.filter(c => c.ids?.some(id => r.cards!.includes(id))).length === 1 : pc.cards.length === 1;
    const aIsN = (r.place === 'auto' && !r.found && !r.fitMargin && oneCard) || (r.place === 'layers' && r.moeCpu === sweepN);
    aSweep = aIsN;
    // N is sized for the biggest card: with two or more on Auto, the sweep runs on that card alone, or llama.cpp spreads
    // the layers over every card and the small one runs out (a 3060 and a P2000 5 GB, 14 Dec 2026: every row failed).
    const onBig: Partial<RunOptions> = !oneCard && !r.cards?.length && card?.ids?.length ? { cards: card.ids } : {};
    const layersRow = (n: number, step: number, quick: boolean, why: string) => add(quick, { id: `layers-${n}`, name: `The experts of ${n} layers in RAM, the rest on ${onBig.cards ? `the ${card!.name}` : 'the card'}`, why, run: { ...r, ...onBig, place: 'layers', moeCpu: n }, sweep: step }, true);
    if (!aIsN) layersRow(sweepN, 0, true, "Worked out from the model's sizes and the card's free memory.");
    if (sweepN - 2 >= 1) layersRow(sweepN - 2, 1, true, 'Two more layers\' experts on the card than worked out: nearer its edge, faster until the card is over-full.');
    if (sweepN + 2 < m.layers) layersRow(sweepN + 2, 0, aIsN, 'Two more layers\' experts in RAM than worked out: further from the card\'s edge.');
    const t = Math.min(pc.cores + 2, pc.logical ?? pc.cores);
    if (t >= 1 && t !== pc.threads && t !== r.threads) add(true, { id: `threads-${t}`, name: `${t} threads, on the fastest of the rows above`, why: 'Part of the model runs on the CPU: a split load can write faster with a couple more threads than the cores (when the processor runs two threads a core).', run: { ...r, ...onBig, ...(aIsN ? {} : { place: 'layers' as const, moeCpu: sweepN }), threads: t }, follows: 'sweep', plus: 0 }, true);
    if (guesser) add(false, { id: 'draft-card', name: `Guessing model ${guesser.name} on the card`, why: `It takes card room of its own: the experts of ${k} more layers go to RAM to make room.`, run: draftRun({ place: 'layers', moeCpu: Math.min(m.layers, sweepN + k) }), follows: 'sweep', plus: k });
    margin(false, 512, true);
    if (guesser) add(false, { id: 'draft-ram', name: `Guessing model ${guesser.name} in RAM`, why: 'It runs on the CPU and takes no card room.', run: draftRun({ place: 'layers', moeCpu: sweepN, draftOn: 'ram' }), follows: 'sweep', plus: 0 });
    if (r.place !== 'ram') add(false, { id: 'experts-ram', name: 'Every expert in RAM, the rest on the card', why: 'Frees the card for the rest; sometimes as fast.', run: { ...r, place: 'ram' } });
    if (r.cache === 'f16' && !bigCache) add(false, q8Moe(m.ctxBytes));
    fa(false, 'on');
    ngram(false);
    threadRows(false, true);
    fa(false, 'off');
  } else if (now.spilled) {
    // A file bigger than the card (less working room) cannot go on it whole: on a 4 GB card the try of a
    // 4.6 GB gemma-4-E4B reset the card's driver ("device lost") instead of failing to start.
    const fitsCard = !!card && m.bytes + WORKING <= card.total;
    if (r.place !== 'card' && !m.moe && !fitsCard) left.push({ name: 'Every layer on the card', why: `the model's file (${(m.bytes / GB).toFixed(1)} GB) is bigger than the card (${((card?.total ?? 0) / GB).toFixed(1)} GB): not tried` });
    if (r.place !== 'card' && !m.moe && fitsCard) add(true, { id: 'card', name: 'Every layer on the card', why: 'Some layers stayed in RAM: this puts them all on the card (or fails if they do not fit).', run: { ...r, place: 'card' } });
    if (r.cache === 'f16') add(true, { id: 'q8', name: 'Smaller context cache (q8_0)', why: 'Frees card memory for more layers; answers stay as good (q4_0 is never tried).', run: q8Run(r) });
    threadRows(true, false);
    fa(false, 'on');
    fa(false, 'off');
    ngram(false);
    threadRows(false, true);
    margin(false, 512);
    if (guesser) add(false, { id: 'draft-card', name: `Guessing model ${guesser.name} on the card`, why: 'A small model of the same family guesses the next few words; this model checks them. The answer is its own.', run: draftRun({}) });
    if (guesser) add(false, { id: 'draft-ram', name: `Guessing model ${guesser.name} in RAM`, why: 'It runs on the CPU and takes no card room.', run: draftRun({ draftOn: 'ram' }) });
  } else {
    if (guesser) add(true, { id: 'draft-card', name: `Guessing model ${guesser.name}`, why: 'A small model of the same family guesses the next few words; this model checks them. The answer is its own.', run: draftRun({}) });
    fa(true, 'on');
    ngram(true);
    fa(false, 'off');
  }

  // The model's own built-in guesser (an MTP head): no second model and no card room of its own, so it is the likeliest
  // gain of the guessing tricks, tried first among them. A file without one says so (the runner would refuse it).
  const { draft: _d, draftOn: _o, draftCache: _c, draftCard: _k, spec: _s, draftMax: _m, ...plain } = r;
  if (m.mtp && r.spec !== 'mtp') {
    cand.unshift({ id: 'mtp', name: 'Built-in guesser (MTP)', why: 'This model has its own guesser (in its file, or a small MTP drafter downloaded beside it): it guesses the next few words, and the model checks them. The answer is its own.', run: { ...plain, spec: 'mtp' }, quick: true });
  } else if (!m.mtp) left.push({ name: 'Built-in guesser (MTP)', why: 'this file has none: an MTP version of the same model may have one' });

  // Longer guesses: up to 8 words a time (llama.cpp's own is 3). A model that is often right ahead (code, a dense model
  // wholly on its card) can gain; one that is often wrong loses. With the guess in use now, or the likeliest one. Full only.
  const guessing = r.draft || r.spec === 'mtp' ? r : m.mtp ? { ...plain, spec: 'mtp' as const } : guesser ? draftRun({}) : null;
  if (guessing && !r.draftMax) add(false, { id: 'draft-long', name: 'Longer guesses (up to 8 words at a time)', why: 'Each guess runs further ahead: more words a pass when the guesses are right, more thrown away when they are not. Measured, not guessed.', run: { ...guessing, draftMax: 8 } });

  // Two cards or more (card choice, src/devices.ts): llama.cpp's Auto splits a model over every card, and a split model
  // waits for the slower card at every word. Tried first after the runner: the biggest card alone (or every card again,
  // when the model is held to some), and the guessing model on the second card, leaving the biggest to the model.
  const idsOf = (c: PcFacts['cards'][number] | undefined) => c?.ids ?? [];
  const second = [...pc.cards].sort((x, y) => y.total - x.total)[1];
  if (card && second && idsOf(card).length) {
    const found = cardsOne(pc, r);
    // A mixture-of-experts model on the biggest card alone: with N worked out for that card, not the saved setup's N
    // (sized when the PC had other cards, it can overfill this one).
    const one = found && m.moe && sweepN ? { ...found, run: { ...found.run, place: 'layers' as const, moeCpu: sweepN } } : found;
    if (one) cand.unshift({ ...one, quick: true, ...(cand.some(c => c.first) ? { first: true } : {}) });
    else {
      const { cards: _held, ...every } = r;
      cand.unshift({ id: 'cards-all', name: 'Every card (Auto)', why: 'This model is held to some of the cards: spread over all of them, more of it may fit on a card.', run: every, quick: true, ...(cand.some(c => c.first) ? { first: true } : {}) });
    }
    // Placed straight after it (Full): with a second card, this is the guessing model's likeliest home.
    if (guesser && idsOf(second).length) cand.splice(1, 0, { quick: false, ...(one && cand.some(c => c.first) ? { first: true } : {}), id: 'draft-second', name: `Guessing model ${guesser.name} on the ${second.name}`, why: 'The second card holds the guessing model, so the biggest card keeps all its room for this model.', run: draftRun({ cards: idsOf(card), draftCard: idsOf(second), draftOn: undefined }) });
  }

  // More than one card runner here (CUDA 12, CUDA 13 and Vulkan for an NVIDIA card): each other one, tried first, as
  // the runner can change both speeds either way (measured 21 Oct, GTX 1060, Qwen3.5 4B: Vulkan wrote 34 tok/s against
  // 30, CUDA read 54 against 40). The one in use is the model's own, else the first Auto tries.
  // A CUDA build is tried only on cards it has code for (each card's `runners`): on a mixed PC (a GTX 1060 and an RTX
  // 5080) CUDA 13 is tried on the RTX 5080 alone; a build with code for none of the cards the model uses is not tried.
  // A model held to a runner by its id ("llama-cuda2", the crash notice's Runner setting) has no row name here: Auto's first is the yardstick.
  const held = r.runner && (RUNNER_NAMES as string[]).includes(r.runner) ? (r.runner as RunnerName) : undefined;
  const inUse = held && pc.runners?.includes(held) ? held : pc.runners?.[0];
  if (card && inUse && pc.runners && pc.runners.length > 1) {
    const using = r.cards?.length ? pc.cards.filter(c => c.ids?.some(id => r.cards!.includes(id))) : pc.cards;
    const names = (cs: PcFacts['cards']) => cs.map(c => c.name).join(' + ');
    const rows: (Setup & { quick: boolean })[] = [];
    for (const other of pc.runners.filter(x => x !== inUse)) {
      const can = using.filter(c => !c.runners || c.runners.includes(other));
      const cannot = using.filter(c => !can.includes(c));
      const name = `${RUNNER_NAME[other]} runner (instead of ${RUNNER_NAME[inUse]})`;
      const why = other === 'vulkan' || inUse === 'vulkan' || other === 'rocm' || inUse === 'rocm' ? 'This PC has more than one runner for its card: a model can write faster on one and read faster on the other.' : 'Two CUDA builds can run this card: the newer one may have code made for it, the older one is the one measured before.';
      if (!cannot.length) rows.push({ id: `runner-${other}`, name, why, run: { ...r, runner: other }, quick: true });
      else if (can.length && can.every(c => c.ids?.length)) rows.push({ id: `runner-${other}`, name: `${name}, only on the ${names(can)}`, why: `${why} It has no code for the ${names(cannot)}, so it is tried on the rest.`, run: { ...r, runner: other, cards: can.flatMap(c => c.ids!) }, quick: true });
      else left.push({ name: `${RUNNER_NAME[other]} runner`, why: `it has no code for the ${names(cannot)}: not tried` });
    }
    cand.unshift(...rows);
  }

  // RAM to spare for the whole file, and a model set to be mapped (lazy mode off or on, in its gear): the file read
  // into RAM at the start, tried first. On Auto every start with this room reads it in already (src/runset.ts
  // readInFor), so there this row would be row a again and is not made.
  if ((r.load === 'resident' || r.load === 'lazy') && pc.ramFree !== undefined && pc.ramFree >= m.bytes + LOAD_SPARE) {
    cand.unshift({ id: 'load-whole', name: 'The whole model read into RAM at the start', why: 'This model is set to be mapped from the disk. Read into RAM instead, no part of it is read from the disk while it answers: on the Z820, off a hard disk, a chat wrote 25.4 tok/s read in against 5.8 mapped (Dec 2026). The start can take longer.', run: { ...r, load: 'whole' }, quick: true });
  }

  // A model only the newest builds read, with more than one of them installed: each other build, tried first. The same
  // model wrote half as fast in a chat on one build as its sister model did on an older one (Worker PC, Dec 2026).
  if (card && m.otherBuilds?.length) cand.unshift(...m.otherBuilds.map(b => ({ id: `build-${b.id}`, name: `${b.name.split(',')[0]} runner`, why: 'This model starts only on the newest runners, and more than one is installed here: the same model can write at a different speed on each.', run: { ...r, runner: b.id as RunOptions['runner'] }, quick: true })));

  const limit = size === 'quick' ? 3 : 7;
  // The placement rows of a mixture-of-experts model on a card (and the biggest card alone, which they rest on) first.
  const ranked = [...cand.filter(c => c.first), ...cand.filter(c => !c.first)];
  const picked = (size === 'quick' ? ranked.filter(c => c.quick) : ranked).slice(0, limit);
  for (const c of cand) if (!picked.includes(c)) left.push({ name: c.name, why: size === 'quick' && !c.quick ? 'tried in Full only' : size === 'quick' ? 'Quick tries the 3 most likely: tried in Full' : 'no room in Full (8 rows at most)' });
  const cardNames = (ids: string[]) => pc.cards.filter(c => c.ids?.some(id => ids.includes(id))).map(c => c.name).join(' + ') || 'chosen cards';
  // A runner saved for the model that this PC cannot use (CUDA 13 on a Pascal card) is not what it starts on: said so.
  const off = r.runner && pc.runners && !pc.runners.includes(r.runner as RunnerName) ? r.runner : undefined;
  const a: Setup = { id: 'a', name: `Now: ${describeRun(off ? { ...r, runner: undefined } : r, undefined, cardNames)}${off ? ` (set to the ${RUNNER_NAME[off as RunnerName] ?? off} runner, which cannot run here: Auto's runner is used)` : ''}`, why: 'The setup in use now: the yardstick.', run: r };
  // Row a at N itself (Auto's own sum, or saved at N): a step of the sweep, so the rows beside it follow from how it did.
  const rows: Setup[] = [aSweep ? { ...a, sweep: 0 } : a, ...picked.map(({ quick: _q, first: _f, ...s }) => s)];
  for (const n of [...new Set(contexts)]) {
    if (n !== r.ctx) rows.push({ id: `ctx-${n}`, name: `Context ${n.toLocaleString('en')} tokens`, why: 'You ticked this size to test.', run: { ...r, ctx: n } });
    else left.push({ name: `Context ${n.toLocaleString('en')} tokens`, why: 'the setup in use now has this context: row a measures it' });
  }
  return { rows, left };
}

/** The biggest card alone, for a PC with two cards or more and a setup on Auto's cards (null otherwise). */
function cardsOne(pc: PcFacts, r: RunOptions): Setup | null {
  const sorted = [...pc.cards].sort((x, y) => y.total - x.total);
  const card = sorted[0];
  if (!card || !sorted[1] || !card.ids?.length || r.cards?.length) return null;
  return { id: 'cards-one', name: `Only the ${card.name}`, why: `This PC has ${pc.cards.length} cards: a model split over them waits for the slower one at every word. This keeps it on the biggest (what does not fit goes to RAM).`, run: { ...r, cards: card.ids } };
}

/** Expert layers more in RAM in the row made for a saved setup that ran out of card memory. */
export const RESCUE_STEP = 4;

/**
 * Rows made for a saved setup that does not load now because it ran out of memory (src/finderrun.ts adds them after row
 * a): the biggest card alone, when the setup is spread over two cards or more by Auto (a card added since it was sized
 * takes its share and can run out: Qwen 4 on a PC given a second, smaller card, Dec 2026), and, when the card ran out,
 * one with more of a mixture-of-experts model in RAM.
 */
export function rescueRows(pc: PcFacts, m: ModelFacts, now: NowFacts, fault: 'card' | 'ram'): Setup[] {
  const r = now.run;
  const out: Setup[] = [];
  const one = cardsOne(pc, r);
  // On the biggest card alone, an MoE model gets the N worked out for that card (the saved N can overfill it too).
  const sweepN = one && m.moe ? firstSweep(pc, m, now) : 0;
  if (one) out.push(sweepN ? { ...one, run: { ...one.run, place: 'layers', moeCpu: sweepN } } : one);
  if (fault === 'card' && pc.cards.length && m.moe) {
    const n = (r.moeCpu ?? 0) + RESCUE_STEP;
    const why = 'Your saved setup ran out of card memory: this keeps more of the model in RAM.';
    // With two cards or more on Auto, on the biggest alone too: spread over all, the small card runs out first.
    const big = one ? { cards: one.run.cards } : {};
    if (r.place === 'layers' && m.layers && n < m.layers) out.push({ id: `layers-${n}`, name: `The experts of ${n} layers in RAM, the rest on the card`, why, run: { ...r, ...big, moeCpu: n } });
    else if (r.place !== 'ram') out.push({ id: 'experts-ram', name: 'Every expert in RAM, the rest on the card', why, run: { ...r, ...big, place: 'ram' } });
  }
  return out;
}

// ---- Which row is recommended ----

/** A row's figures, as the run measured them. */
export interface Result {
  id: string;
  /** Loaded and answered every run (not failed, not stopped). */
  ok: boolean;
  /** Writing speed (the median of the row's prompts: paceOf), reading speed, tokens a second. */
  write: number | null;
  read: number | null;
  /** Card memory left free after the answers (null: no card). */
  cardFree: number | null;
  /** The driver spilled the card into shared memory. */
  spilled: boolean;
  ramFit: 'ok' | 'tight' | 'no';
  /** Same words as without the trick (null: not a speed trick). */
  sameWords: boolean | null;
  cache: string;
  /** How many things differ from row a (0 for row a). */
  changes: number;
}

export const KEEP_TEXT = 'Keep what you have: nothing tried was clearly faster.';

/** A row's prompts' writing speeds: the write prompt (median of its runs), the copy, the code and the chat ask. */
export interface Prompts { write: number | null; copy: number | null; code: number | null; chat: number | null }

const speedsOf = (p: Prompts, keys: (keyof Prompts)[]) => keys.map(k => p[k]).filter((v): v is number => typeof v === 'number' && v > 0);

/**
 * Y3/Y4: a row's headline speed, and what rows are ranked by: the median of its prompts (write, copy, code, chat; the
 * middle two averaged when there are four), null when none was timed. The write prompt alone hid both ways on the
 * Z820 (18 Dec 2026): Qwen 4 Q3 on Auto showed 24.8 on write while its chat ran at 5.8 (median 14.0, against 25.8 read
 * into RAM); IQ4_XS with MTP showed 23.7 on write, below Auto's 27.8, though it wrote 33-36 on copy, code and chat
 * (median 33.5, against Auto's 27.6).
 */
export function paceOf(p: Prompts): number | null {
  const v = speedsOf(p, ['write', 'copy', 'code', 'chat']).sort((x, y) => x - y);
  if (!v.length) return null;
  const mid = v.length >> 1;
  return Math.round((v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2) * 10) / 10;
}

/**
 * Y5: the finder's words for a model on a hard disk. Every setup loads it from the disk, minutes each for a big one;
 * with RAM for the whole file it is read in at the start (src/runset.ts readInFor) and answers do not wait on the disk,
 * without, parts are read from the disk while it answers (the Z820's Q3, mapped: chat 5.8 against 25.4 read in).
 */
export function hddWords(drive: string, bytes: number, ramFree: number): string {
  const room = ramFree >= bytes + LOAD_SPARE;
  return `This model is on ${drive}, a hard disk: each setup loads it from the disk, which takes minutes for a big model, so the test takes longer. ${room ? 'This PC has the RAM to read it whole at the start, so answers do not wait on the disk.' : 'This PC does not have the RAM free to read it all in, so answers can wait on the disk: on an SSD it would run faster.'}`;
}

/**
 * A row whose slowest prompt is under this share of its fastest is uneven: parts of a mapped model still read from the
 * disk, or another program using the processor or card during the test (a read-in row on the Z240 wrote 3.6 on the
 * write prompt and 18.5 as a chat while another runner shared the card, 18 Dec 2026). The page says both.
 */
export const SPREAD_SHARE = 0.6;

/**
 * Y3: whether a row's prompts split so far apart that parts of the model are still on the disk. Different prompts use
 * different experts: the experts the first prompt used were in RAM, the rest came off the disk (Q3 Auto on the Z820:
 * write 24.8, code 6.8, chat 5.8). A row with a guessing trick (MTP, a guessing model, copy-ahead) is judged without
 * its copy prompt, which the trick makes fast by design.
 */
export function onDiskSpread(p: Prompts, trick: boolean): boolean {
  const v = speedsOf(p, trick ? ['write', 'code', 'chat'] : ['write', 'copy', 'code', 'chat']);
  return v.length >= 2 && Math.min(...v) < Math.max(...v) * SPREAD_SHARE;
}

/**
 * The recommended row: the fastest that passes every check. Within 5% is a tie (the noise between runs): the faster
 * reader wins, then the one with more card left free, then the one closest to row a. Row a stays recommended unless
 * another beats it by more than 5%. `why` says, for each row that cannot be recommended, why not.
 * `base`: the yardstick, when row a (the saved setup) did not load and the first row that did stands in for it: then
 * keeping what you have is never said (it does not load), and the best valid row is recommended ('' when none is).
 */
export function recommend(rows: Result[], base = 'a'): { best: string; keep: boolean; why: Record<string, string> } {
  const a = rows.find(r => r.id === base);
  const saved = base === 'a';
  const nowWords = saved ? 'what you have now' : 'the first setup that loaded';
  const why: Record<string, string> = {};
  // L14: llama.cpp fills the card by design, so on some PCs what you have now leaves under 0.5 GB free too (every row
  // of Qwen 4 on Worker PC left 0.2 GB, Dec 2026): a row is then judged against that, not the flat 0.5 GB, or nothing
  // can ever be recommended there however much faster it is.
  const tightNow = a && a.ok && a.cardFree !== null && a.cardFree < 0.5 * GB ? a.cardFree : null;
  // B2: a row that ran every answer without the driver spilling the card into shared memory has shown it fits: it may
  // leave down to 0.15 GB free (the Z240's fastest Qwen 4 rows left 0.19 GB, Dec 2026, and were refused under the flat
  // 0.5 GB). A row that spilled keeps the 0.5 GB floor.
  const tooTight = (r: Result) => {
    const flat = (r.spilled ? 0.5 : 0.15) * GB;
    return r.cardFree! < (tightNow !== null ? Math.min(flat, tightNow - 0.25 * GB) : flat);
  };
  const fault = (r: Result): string => {
    if (!r.ok || r.write === null) return 'did not finish every answer';
    if (r.cache === 'q4_0') return 'uses a q4_0 cache (it costs answer quality)';
    if (r.cardFree !== null && tooTight(r)) return `leaves only ${gbText(r.cardFree)} of the card free${tightNow !== null ? ` (${nowWords} leaves ${gbText(tightNow)})` : ''}: may fail when another program uses the card`;
    if (r.spilled) return 'spilled over the card into shared memory: slower';
    if (r.ramFit !== 'ok') return 'leaves too little RAM free for the rest of the PC';
    if (r.sameWords === false) return 'wrote different words from the same setup without the trick';
    if (a && r.id !== a.id && a.read && r.read !== null && r.read < a.read / 2) return `reads at under half the speed of ${nowWords} (long documents would wait for it)`;
    return '';
  };
  const valid = rows.filter(r => {
    const f = fault(r);
    if (f) why[r.id] = f;
    return !f;
  });
  if (!valid.length) return saved ? { best: 'a', keep: true, why } : { best: '', keep: false, why };
  const top = Math.max(...valid.map(r => r.write!));
  const tied = valid.filter(r => r.write! >= top * 0.95).sort((x, y) => (y.read ?? 0) - (x.read ?? 0) || (y.cardFree ?? 0) - (x.cardFree ?? 0) || x.changes - y.changes);
  const winner = tied[0];
  // A faster row rejected only for leaving too little of the card free (a card llama.cpp fills by design) must not let a
  // clearly slower row win: nothing is recommended, and the row that was kept is said so.
  const squeezed = rows.filter(r => r.ok && r.write !== null && r.write > winner.write! * 1.05 && !valid.includes(r) && why[r.id]?.startsWith('leaves only'));
  // (Only when what you have loads: otherwise there is nothing to keep, and the best that passed is recommended.)
  if (saved && squeezed.length) {
    const fast = squeezed.reduce((x, y) => (y.write! > x.write! ? y : x));
    why[winner.id] = `a faster setup (${fast.id}) was left out only because it leaves too little of the card free; nothing is recommended`;
    return { best: 'a', keep: true, why };
  }
  if (a && winner.id !== a.id && !fault(a) && winner.write! <= a.write! * 1.05) {
    why[winner.id] = `within 5% of ${nowWords} (the noise between runs)`;
    return { best: a.id, keep: saved, why };
  }
  return { best: winner.id, keep: saved && winner.id === 'a', why };
}

// ---- Same words ----

/** At temperature 0 a speed trick should write what the same setup writes without it: the first 100 words equal, 90% overall. */
export function sameWords(a: string, b: string): boolean {
  const x = a.split(/\s+/).filter(Boolean);
  const y = b.split(/\s+/).filter(Boolean);
  const n = Math.min(100, x.length, y.length);
  for (let i = 0; i < n; i++) if (x[i] !== y[i]) return false;
  const most = Math.max(x.length, y.length);
  if (!most) return true;
  let same = 0;
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] === y[i]) same++;
  return same / most >= 0.9;
}

// ---- How long ----

/** The prompts' sizes (src/finderrun.ts): warm-up, the write prompt run twice, the read prompt and its copy, the code prompt. */
export const TOKENS = { warm: 32, write: 220, read: 800, copy: 150, code: 220 };

/**
 * Minutes a test of `rows` rows takes, from this PC's own figures for the model (load seconds, writing and reading
 * speed; 0 when not known yet), plus the one load from disk at the start.
 *
 * Y6: `cold`, the seconds a load from the drive itself takes (the model's own cold load, or its size over the drive's
 * measured speed; 0 when not known), and `hdd`, the model is on a hard disk. A load counted from a file already in
 * Windows' cache is far quicker than one from a hard disk, and on the Z820 every row of Qwen 4 Q3 read the file off
 * its hard disk again (120-205 s a load, 18 Dec 2026): the test was put at 15 minutes and took over 40. So on a hard
 * disk each row is counted at the cold load (at least the file at 120 MB/s when nothing was measured), and anywhere
 * the first load is.
 */
export function estimateMinutes(rows: number, f: { loadSeconds: number; write: number; read: number; bytes: number; cold?: number; hdd?: boolean }): number {
  const cold = f.cold || (f.hdd ? f.bytes / 120e6 + 4 : 0);
  const disk = Math.max(f.bytes / (150 * MB), cold);
  const load = f.hdd ? Math.max(f.loadSeconds, disk) : f.loadSeconds || disk + 4;
  const write = f.write || 10;
  const read = f.read || 50;
  const perRow = load + (TOKENS.warm + 2 * TOKENS.write + TOKENS.copy + TOKENS.code) / write + TOKENS.read / read + 10;
  return Math.max(1, Math.ceil((rows * perRow + disk) / 60));
}
