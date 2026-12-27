// Run settings a linked PC may change on a node (2.0.56): the Guessing model of one of the node's chat models. The
// node's owner ticks "Allow host to test and change model run settings" there first (off until ticked). The host sends
// model ids from the node's own list, never flags or file paths; the node checks them against its own models and keeps
// the setting in its own settings, as if set at its own screen. The doors are in src/jobrun/node.ts (/worker/run-set)
// and src/jobrun/copies.ts (runSetOn); tested in test/runset.test.ts and test/runseton.test.ts.

import type { RunOptions } from './store.ts';
import { cleanCardIds } from './devices.ts';
import { gbText as gb } from './bytes.ts';
import { isHeldRunner, pinOfRunner, type HeldRunner, type RuntimePin } from './runtimes.ts';

export const TUNE_TICK ='Allow host to test and change model run settings';

export interface Listed {
  id: string;
  name: string;
  bytes: number;
  /** Its file has its own guesser (an MTP head, src/gguf.ts); unset when not known. */
  mtp?: boolean;
  /** Its words list, as src/gguf.ts reads it (ModelShape.vocab); unset when not known. */
  vocab?: string;
  /** A split file with a part missing (src/models.ts incompleteWords): it cannot load, so it is never a guesser. */
  incomplete?: boolean | string;
}

const OLLAMA = 'ollama:';
/** A model's family from its name ("Qwen3.5-35B-A3B-Q4_K_M" is qwen3.5): what is used when a words list is not known. */
const family = (name: string) => name.toLowerCase().split('-')[0];

/**
 * Two words lists as llama.cpp compares a guesser with its model: the same tokenizer kind and start and end words, at
 * most 128 words apart in size, and the same words in the window hashed (src/gguf.ts).
 */
export function sameWordsList(a: string, b: string): boolean {
  const [ka, na, sa, ea, ha] = a.split('|');
  const [kb, nb, sb, eb, hb] = b.split('|');
  return !!ha && ka === kb && sa === sb && ea === eb && ha === hb && Math.abs(Number(na) - Number(nb)) <= 128;
}

/** Whether `x` can guess for `m`: their words lists match when both are known, else their families by name. */
const canGuessFor = (x: Listed, m: Listed) => (x.vocab && m.vocab ? sameWordsList(x.vocab, m.vocab) : family(x.name) === family(m.name));

/**
 * The models that may guess for `m`: another chat model on that PC with the same words list (by name, the same
 * family, when the lists are not known), at most half its size, in the list's order. Ollama's models are run by
 * Ollama, not by this PC's runner: they neither guess nor have a guesser.
 */
export function guessersFor(m: Listed, list: Listed[]): string[] {
  if (m.id.startsWith(OLLAMA)) return [];
  // An incomplete split file counts only the parts it has: Qwen 4 Q2_K with part 2 of 3 missing listed 4.1 GB and was
  // offered as a guessing model for Qwen 4 IQ1_S (Z240, 18 Dec 2026). It cannot load, so it is never one.
  return list.filter(x => x.id !== m.id && !x.id.startsWith(OLLAMA) && !x.incomplete && canGuessFor(x, m) && x.bytes < m.bytes / 2).map(x => x.id);
}

const DEFAULT = { ctx: 8192, cache: 'f16', place: 'auto' } as const;

/**
 * The context a model starts with when nobody chose one: the largest of 32,768 and 16,384 that the model was trained for
 * and that `fitsAt` says fits with room to spare, else 8,192. At 8,192 an answer stops at 2,048 word-pieces, mid-file.
 */
export function pickRoomyCtx(trained: number, fitsAt: (ctx: number) => boolean): number {
  for (const n of [32768, 16384]) if (n <= trained && fitsAt(n)) return n;
  return DEFAULT.ctx;
}

/**
 * The run of a model loaded with the linked PCs' memory (Max mode, a cluster): when nobody chose a context and the model
 * does not fit this PC alone, the roomy context is worked out counting what they lend. Anything else is left as it is.
 */
export function withLendersRoomy<R extends { ctx: number }>(run: R, saved: unknown, o: { lentBytes: number; fitsAlone: () => boolean; roomy: () => number }): R {
  if ((saved as { ctx?: unknown } | null | undefined)?.ctx !== undefined || run.ctx !== DEFAULT.ctx || o.lentBytes <= 0 || o.fitsAlone()) return run;
  return { ...run, ctx: o.roomy() };
}

/**
 * A model's run settings as saved or sent, kept only as known values (src/store.ts RunOptions): anything else is
 * dropped, never kept as raw flags. `id` is the model they are for, `list` this PC's chat models, `contexts` the sizes
 * offered. Saved before F8, cpuMoe: true is the experts in RAM.
 */
export function cleanRunWith(raw: unknown, id: string, list: Listed[], contexts: number[]): RunOptions {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const whole = (v: unknown, lo: number, hi: number) => (Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi ? (v as number) : 0);
  const ctx = contexts.includes(Number(r.ctx)) ? Number(r.ctx) : DEFAULT.ctx;
  const cache = r.cache === 'q8_0' || r.cache === 'q4_0' ? r.cache : 'f16';
  const moeCpu = whole(r.moeCpu, 1, 999);
  let place: RunOptions['place'] = r.place === 'card' || r.place === 'ram' || r.place === 'auto' ? r.place : r.place === 'layers' && moeCpu ? 'layers' : r.cpuMoe === true ? 'ram' : 'auto';
  if (place === 'layers' && !moeCpu) place = 'auto';
  const model = list.find(m => m.id === id);
  const draft = typeof r.draft === 'string' && r.draft && model && guessersFor(model, list).includes(r.draft) ? r.draft : '';
  const threads = whole(r.threads, 1, 256);
  const batch = whole(r.batch, 64, 8192);
  const builtIn = r.spec === 'mtp' && !!model?.mtp && !draft;
  // Longer guesses only where something guesses (a guessing model or the built-in guesser).
  const draftMax = draft || builtIn ? whole(r.draftMax, 2, 16) : 0;
  const cards = cleanCardIds(r.cards);
  const draftCard = draft && r.draftOn !== 'ram' ? cleanCardIds(r.draftCard) : [];
  const f = (r.found && typeof r.found === 'object' ? r.found : null) as Record<string, unknown> | null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v * 10) / 10 : null);
  const str = (v: unknown, n: number) => (typeof v === 'string' && v.length <= n && !/[\u0000-\u001f<>]/.test(v) ? v : null);
  const found = f && str(f.at, 40) && !Number.isNaN(Date.parse(String(f.at))) && str(f.build, 40) !== null && str(f.runner, 20) !== null && str(f.card, 120) !== null && num(f.write) !== null && num(f.read) !== null
    ? { at: String(f.at), build: String(f.build), runner: String(f.runner), card: String(f.card), ...(Number.isInteger(f.cards) && (f.cards as number) >= 0 && (f.cards as number) <= 64 ? { cards: f.cards as number } : {}), write: num(f.write)!, read: num(f.read)! }
    : null;
  return {
    ctx,
    cache,
    ...(r.kvRam === true ? { kvRam: true as const } : {}),
    ...(r.load === 'whole' || r.load === 'resident' || r.load === 'lazy' ? { load: r.load } : {}),
    // Loaded even if it does not seem to fit: only ever true (off is the field left out).
    ...(r.force === true ? { force: true as const } : {}),
    place,
    ...(place === 'layers' ? { moeCpu } : {}),
    ...(r.fitMargin === 256 || r.fitMargin === 512 ? { fitMargin: r.fitMargin } : {}),
    ...(r.fa === 'on' || (r.fa === 'off' && cache === 'f16') ? { fa: r.fa } : {}),
    ...(threads ? { threads } : {}),
    ...(batch ? { batch } : {}),
    // One guessing method at a time: the built-in guesser only for a file with one, and never beside a guessing model.
    ...(r.spec === 'ngram' ? { spec: 'ngram' as const } : builtIn ? { spec: 'mtp' as const } : {}),
    ...(draftMax ? { draftMax } : {}),
    ...(draft ? { draft, ...(r.draftOn === 'ram' ? { draftOn: 'ram' as const } : {}), ...(r.draftCache === 'q8_0' ? { draftCache: 'q8_0' as const } : {}) } : {}),
    ...(isHeldRunner(r.runner) ? { runner: r.runner } : {}),
    ...(cards.length ? { cards } : {}),
    ...(draftCard.length ? { draftCard } : {}),
    // Automatic fallback after a crash: only ever true, set by a yes in the crash notice.
    ...(r.fallback === true ? { fallback: true as const } : {}),
    ...(found ? { found } : {}),
  };
}

/**
 * The devices a model starts on, best first: only its own card runner when it has one saved and that runner is in the
 * list (installed, and the PC not set to CPU); otherwise the PC's own list (Auto), so a removed runner never fails a start.
 */
export function devicesForRun<D extends string>(devices: D[], runner: string | undefined): D[] {
  return runner && devices.includes(runner as D) ? [runner as D] : devices;
}

/** The guessing model a host may ask for that means the model's own built-in guesser (an MTP head). */
export const BUILT_IN = 'mtp';

/**
 * What a host asked, checked against this PC's chat models: the model and its guessing model ('' = none, BUILT_IN = its
 * own built-in guesser, only for a file that has one), or why not.
 */
export function runSetAsk(b: Record<string, unknown>, list: Listed[]): { model: Listed; draft: string } | { status: number; error: string } {
  if (typeof b.model !== 'string' || !b.model || typeof b.draft !== 'string') return { status: 400, error: 'Say which model and which guessing model (or none).' };
  const model = list.find(m => m.id === b.model);
  if (!model) return { status: 404, error: `${b.model.slice(0, 120)} is not on this PC (deleted or moved?).` };
  if (model.id.startsWith(OLLAMA)) return { status: 400, error: `${model.name} is run by Ollama here, so it cannot have a guessing model.` };
  if (b.draft === BUILT_IN) return model.mtp ? { model, draft: BUILT_IN } : { status: 400, error: `${model.name}'s file has no built-in guesser here (an MTP version of the model may).` };
  if (b.draft && !guessersFor(model, list).includes(b.draft)) return { status: 400, error: `A guessing model for ${model.name} must be a smaller model of the same family on this PC (at most half its size).` };
  return { model, draft: b.draft };
}

/**
 * A host's ask to hold one of this PC's models to a runner (the crash notice's "Use this runner"), checked against this
 * PC's own models and pins: '' is Auto; otherwise a chat card runner this PC pins, has unpacked and can use (`why` says
 * why not, '' when it can). Only ids cross: never a path or a flag.
 */
export function runnerSetAsk(b: Record<string, unknown>, list: Listed[], pins: Record<string, RuntimePin>, installed: (id: string) => boolean, why: (id: string) => string): { model: Listed; runner: HeldRunner | '' | null; fallback?: boolean } | { status: number; error: string } {
  // `fallback` (true or false) alone turns the automatic fallback on or off and leaves the runner as it is (null).
  const fallback = typeof b.fallback === 'boolean' ? { fallback: b.fallback } : {};
  if (typeof b.model === 'string' && b.model && b.runner === undefined && 'fallback' in fallback) {
    const m = list.find(x => x.id === b.model);
    if (!m) return { status: 404, error: `${b.model.slice(0, 120)} is not on this PC (deleted or moved?).` };
    return { model: m, runner: null, ...fallback };
  }
  if (typeof b.model !== 'string' || !b.model || typeof b.runner !== 'string') return { status: 400, error: 'Say which model and which runner (or Auto).' };
  const model = list.find(m => m.id === b.model);
  if (!model) return { status: 404, error: `${b.model.slice(0, 120)} is not on this PC (deleted or moved?).` };
  if (model.id.startsWith(OLLAMA)) return { status: 400, error: `${model.name} is run by Ollama here, so TOMLIN's runners do not run it.` };
  if (!b.runner) return { model, runner: '', ...fallback };
  const pin = isHeldRunner(b.runner) ? pinOfRunner(b.runner) : '';
  const p = pins[pin];
  if (!pin || !p || p.engine !== 'llama' || p.device === 'cpu') return { status: 400, error: `${b.runner.slice(0, 40)} is not a card runner this PC pins: update TOMLIN there to get it.` };
  if (!installed(pin)) return { status: 409, error: `${p.name} is not installed on this PC yet. Install it first (Models, Model runners), then choose it.` };
  const no = why(pin);
  if (no) return { status: 409, error: no };
  return { model, runner: pin as HeldRunner, ...fallback };
}

/** The context cache types a host may ask for (src/store.ts RunOptions cache). */
export const CACHE_TYPES = ['f16', 'q8_0', 'q4_0'] as const;
export type CacheType = (typeof CACHE_TYPES)[number];

/** A host's ask to set how one of this PC's models keeps its context: a cache type, RAM or the card, or both. */
export function cacheSetAsk(b: Record<string, unknown>, list: Listed[]): { model: Listed; cache?: CacheType; kvRam?: boolean } | { status: number; error: string } {
  const cache = CACHE_TYPES.find(c => c === b.cache);
  const kvRam = typeof b.kvRam === 'boolean' ? b.kvRam : undefined;
  if (typeof b.model !== 'string' || !b.model || (b.cache !== undefined && !cache) || (!cache && kvRam === undefined)) return { status: 400, error: 'Say which model, and f16, q8_0 or q4_0 for its context, or whether it is kept in RAM.' };
  const model = list.find(m => m.id === b.model);
  if (!model) return { status: 404, error: `${b.model.slice(0, 120)} is not on this PC (deleted or moved?).` };
  if (model.id.startsWith(OLLAMA)) return { status: 400, error: `${model.name} is run by Ollama here, so TOMLIN's runners do not run it.` };
  return { model, ...(cache ? { cache } : {}), ...(kvRam !== undefined ? { kvRam } : {}) };
}

/** A host's ask to load one of this PC's models even if it does not seem to fit (true), or to go back to the size check (false). */
export function forceSetAsk(b: Record<string, unknown>, list: Listed[]): { model: Listed; force: boolean } | { status: number; error: string } {
  if (typeof b.model !== 'string' || !b.model || typeof b.force !== 'boolean') return { status: 400, error: 'Say which model, and whether it loads even if it does not seem to fit.' };
  const model = list.find(m => m.id === b.model);
  if (!model) return { status: 404, error: `${b.model.slice(0, 120)} is not on this PC (deleted or moved?).` };
  if (model.id.startsWith(OLLAMA)) return { status: 400, error: `${model.name} is run by Ollama here, so TOMLIN's runners do not run it.` };
  return { model, force: b.force };
}

/** How a model keeps its context, in words: "q8_0 cache in RAM". */
export const cacheWords = (cache: CacheType, kvRam: boolean) => `${cache} cache ${kvRam ? 'in RAM' : 'on the card'}`;

/** The node's answer when its owner has not ticked it: where to tick it. */
export const tuneRefused = (pcName: string) => `"${pcName}" does not let linked PCs change how its models run. Its owner can tick "${TUNE_TICK}" there, on This PC.`;

/**
 * Why this PC cannot ask that linked PC now ('' when it can). The tick is not checked here: the node checks its own and
 * says why in its own words.
 */
export function tuneWhy(pc: { name: string; ok: boolean; away: string | null; can: string[] }): string {
  if (!pc.ok) return `"${pc.name}" is off or not answering now`;
  if (pc.away) return `"${pc.name}" is being used by its owner for now`;
  if (!pc.can.includes('tune')) return `"${pc.name}" runs an older TOMLIN that cannot change how its models run from here: update it there first`;
  return '';
}

/** RAM that must stay free beyond the model file before every weight is kept in RAM without being asked. */
export const LOAD_SPARE = 8 * 2 ** 30;

/** A runner build's help lists the lazy-mode switch (llama.cpp's on-demand reading of big tensors). */
export const hasLazyMode = (help: string): boolean => /--lazy-mode\b/.test(help);

/**
 * Whether a start turns llama.cpp's lazy mode off (-lzm off), so no tensor waits on the disk for the word that first
 * needs it: only on a build that has the switch; always for a model set to 'resident' or 'whole'; never for one set to
 * 'lazy'; otherwise when the PC has room in RAM for the whole file with LOAD_SPARE over. A PC without that room keeps
 * llama.cpp's own way.
 *
 * A file with a lookup table (src/gguf.ts isLookupTable: Qwen 4's 10.7 GB `per_layer_token_embd`) keeps this rule, the
 * whole file counted, table and all. llama.cpp's lazy mode (`auto`) leaves only tensors the model marks lazy over 4 GiB
 * on the disk, and in qwen4exp that is the table alone: the experts load as with lazy mode off either way. The switch
 * is the whole mode, with no choice per tensor (and a lazy tensor ignores -ot). Left on, each new word's table rows come
 * from the disk: Qwen 4 on Worker PC wrote new words at 10-14 t/s with it on and 19-20 with it off (6 Dec 2026). So
 * the table is read into RAM when there is room for it (and llama.ts keeps it off the cards with -ot), and left on the
 * disk when not; the fit sums count it as on the disk (calc.ts neededBytes), so a PC short of that room can still load it.
 */
export function lazyOffFor(run: { load?: 'whole' | 'resident' | 'lazy' }, o: { bytes: number; ramFree: number; lazySwitch: boolean }): boolean {
  if (!o.lazySwitch || run.load === 'lazy') return false;
  return run.load !== undefined || o.ramFree >= o.bytes + LOAD_SPARE;
}

/**
 * Whether a start reads the whole file into RAM (-lm none) instead of mapping it: always for a model set to 'whole';
 * on Auto (no load set) when the PC has room in RAM for the whole file with LOAD_SPARE over, the same room lazyOffFor
 * asks; never for one set to 'resident' or 'lazy' (mapped, as set), nor for a model held in the memory folder (it is in
 * RAM already: read in, it would be a second copy).
 *
 * Mapped with lazy mode off was not enough: on the Z820 (about 224 GB RAM, 10% in use) Qwen 4 UD-Q3_K_XL, mapped off
 * a hard disk, wrote 24.8 tok/s on the first prompt and chatted at 5.8, read 17, as each new prompt's experts came off
 * the disk; read into RAM the same row chatted at 25.4 and read 504 (18 Dec 2026). Windows had not kept the mapped
 * pages. Read in, the weights are the runner's own memory and cannot be dropped. The cost: a slower start from a fast
 * drive (IQ4_XS, cached: 30 s against 15), and RAM another runner cannot share; free RAM is read at each start, so a
 * second model counts the first one's.
 */
export function readInFor(run: { load?: 'whole' | 'resident' | 'lazy' }, o: { bytes: number; ramFree: number; inMemory: boolean }): boolean {
  if (run.load === 'whole') return true;
  if (run.load !== undefined || o.inMemory) return false;
  return o.ramFree >= o.bytes + LOAD_SPARE;
}

/** The chat log's line on how a start reads its file (Y2: say only what is true), '' when there is nothing to say. */
export function loadWayLine(name: string, o: { readIn: boolean; lazyOff: boolean; load?: 'whole' | 'resident' | 'lazy'; inMemory: boolean; lenders?: boolean }): string {
  if (o.readIn) return `${name}: the whole file is read into RAM at the start, not mapped, so no part of it is read from the disk while it answers${o.lenders ? ' (with lenders it is always read in)' : o.load ? '' : ' (this PC has the RAM for the whole file)'}.`;
  if (o.lazyOff) return `${name}: lazy mode is off and the file is mapped: every part is read at the start, but Windows may drop pages it is not using and read them from the disk again when an answer needs them${o.inMemory ? ' (it is held in the memory folder, in RAM already)' : o.load === 'resident' ? ' (as set in its gear)' : ''}.`;
  if (o.load === 'lazy') return `${name}: lazy mode left on, as set in its gear (parts of the file are read from the disk as answers need them).`;
  return '';
}

/**
 * The context cache a load uses: an f16 cache that would take more than half of the cards' memory is started as q8_0
 * instead (answers stay as good). Measured 25 Nov 2026 on the Z820's 12 GB card, Qwen3-Coder-30B at 131,072: f16 (about
 * 12 GB of cache) wrote 0.65 tok/s half full and 0.33 at 90%; q8_0 wrote 11.5 and 8.7. A cache kept in RAM, a run on
 * the CPU, and a cache somebody set smaller are left as they are. Returns the run and why it changed ('' when it did not).
 */
export function autoCache<R extends { cache: 'f16' | 'q8_0' | 'q4_0'; kvRam?: boolean; fa?: 'on' | 'off' }>(run: R, o: { f16Bytes: number; cardBytes: number }): { run: R; why: string } {
  if (run.cache !== 'f16' || run.kvRam || o.cardBytes <= 0 || o.f16Bytes <= o.cardBytes / 2) return { run, why: '' };
  const { fa, ...rest } = run;
  return {
    run: { ...rest, cache: 'q8_0', ...(fa === 'on' ? { fa } : {}) } as R,
    why: `the f16 context cache would take ${gb(o.f16Bytes)} of the card's ${gb(o.cardBytes)}, so it starts with q8_0 (${gb(o.f16Bytes * 17 / 32)}, answers as good)`,
  };
}

/** The context size a big one is weighed against in bigContextNote: the largest the roomy default picks. */
export const ROOMY_MAX = 32768;

/**
 * Words for a context so big that it costs writing speed, '' when it does not. A model bigger than the card is started
 * with the same settings at every context size (only -c changes), and llama.cpp's own fit fills the card: the context
 * cache is set aside on the card first, whole, at load, so a bigger context leaves that much less room for the model's
 * weights, which go to RAM and the processors. Measured on a 12 GB card with a 33.8 GiB mixture-of-experts model: 21-25
 * tok/s at 32,768 and about 5 at 262,144, the same with a short chat as with a long one. Keeping the cache in RAM was
 * about 4 times slower still, and q8_0 gave little back. `bytesAt`: the cache's bytes at a context, as this load keeps
 * it (after autoCache). Said only when the model spills off the card and the bigger context takes 1 GB more of it.
 */
export function bigContextNote(o: { ctx: number; place: string; kvRam?: boolean; modelBytes: number; cardBytes: number; bytesAt: (ctx: number) => number }): string {
  if (o.ctx <= ROOMY_MAX || o.cardBytes <= 0 || o.kvRam || o.place !== 'auto') return '';
  const now = o.bytesAt(o.ctx);
  const roomy = o.bytesAt(ROOMY_MAX);
  if (!now || o.modelBytes + now <= o.cardBytes || now - roomy < 2 ** 30) return '';
  const n = (v: number) => v.toLocaleString('en-GB');
  return `At ${n(o.ctx)} the context takes ${gb(now)} of the card's ${gb(o.cardBytes)} (${gb(roomy)} at ${n(ROOMY_MAX)}), so that much more of the model runs from RAM: it writes slower however full the chat is (4 to 5 times slower at 262,144 than at 32,768 on a 12 GB card). Keep ${n(ROOMY_MAX)} unless you need more.`;
}

/**
 * `run` (runOf with one setting changed) as it is saved for `id`: when no context was ever chosen for the model (`saved`,
 * the settings' run list, has none for it), the one runOf filled in (the roomy size picked from the memory free now) is
 * left out, so the context stays automatic and a change of another setting does not fix it as a chosen one (J2-06).
 */
export function asSaved(s: { run: Record<string, unknown> }, id: string, run: RunOptions): RunOptions {
  if ((s.run[id] as { ctx?: unknown } | undefined)?.ctx !== undefined) return run;
  const { ctx: _auto, ...rest } = run;
  return rest as RunOptions;
}
