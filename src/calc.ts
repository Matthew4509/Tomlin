// "What can this PC run?": for a PC (this one, or one typed in), whether each chat and picture model fits, about how
// fast it answers or draws, and how long a typical job takes. Pure: the numbers come from what is passed in.
//
// How the speed is worked out: while a chat model writes, every word reads the model's weights from memory once, so
// words a second is about (memory speed) / (bytes read per word). The memory speeds below were checked against the
// measured figures in Help (public/index.html, "Which model?"), with a small fixed cost per word on top (PER_WORD):
//   laptop i7-6600U, DDR4-2133: Qwen 3.5 0.8B (0.5 GB) 17.7 tokens/s -> 8.9 GB/s; Gemma 2 2B (1.7 GB) 6.4 -> 10.9 GB/s
//   32 GB i5 desktop, CPU only: 35B-A3B (about 1.9 GB read a word) 5.2 -> 9.9 GB/s; Mistral Nemo 12B (7.5 GB) 2.1 -> 15.8 GB/s
// So a CPU is 7-16 GB/s, about 10. A graphics card is far faster (its own memory). "Test this PC" measures the real
// figure, which then replaces the guess for this PC.
import { gbShort } from './bytes.ts';

export const GB = 2 ** 30;

export interface Hardware {
  /** RAM in bytes. */
  ram: number;
  /** The graphics card's own memory in bytes (0: none, or a chip built into the processor). */
  vram: number;
  /** 'nvidia' and 'amd' cards hold a model in their own memory; 'builtin' and 'none' run chat on the CPU. */
  card: 'none' | 'builtin' | 'nvidia' | 'amd';
  /** Physical CPU cores. */
  cores: number;
  /** The card's memory speed in GB/s when known (a preset names it), else a typical figure for its size. */
  cardSpeed?: number;
}

export interface ChatModel {
  name: string;
  /** File size in bytes (Q4_K_M unless said). */
  bytes: number;
  /** Bytes read for each word: the whole file, or only the active experts of a mixture-of-experts model. */
  readBytes?: number;
  /** True when this PC has it installed. */
  here?: boolean;
  /** A real figure: tokens a second, and where. */
  measured?: { perSecond: number; on: string };
}

/** Chat models people ask about, at Q4_K_M (sizes from their Hugging Face files, rounded). */
export const CHAT_MODELS: ChatModel[] = [
  { name: 'Qwen 3.5 0.8B', bytes: 0.5 * GB, measured: { perSecond: 17.7, on: 'the HD 520 laptop (CPU)' } },
  { name: 'Gemma 3 1B', bytes: 0.8 * GB },
  { name: 'Qwen 3.5 2B', bytes: 1.3 * GB },
  { name: 'Gemma 2 2B', bytes: 1.7 * GB, measured: { perSecond: 6.4, on: 'the HD 520 laptop (CPU)' } },
  { name: 'Llama 3.2 3B', bytes: 2.0 * GB },
  { name: 'Gemma 3 4B', bytes: 2.5 * GB },
  { name: 'Phi-4 mini (3.8B)', bytes: 2.5 * GB },
  { name: 'Qwen 3.5 4B', bytes: 2.7 * GB },
  { name: 'Qwen 3.5 9B', bytes: 5.7 * GB },
  { name: 'Gemma 3 12B', bytes: 7.3 * GB },
  { name: 'Mistral Nemo 12B', bytes: 7.5 * GB, measured: { perSecond: 2.1, on: 'the 32 GB desktop (CPU)' } },
  { name: 'Qwen 3.5 35B-A3B (mixture of experts)', bytes: 22 * GB, readBytes: 1.9 * GB, measured: { perSecond: 5.2, on: 'the 32 GB desktop (CPU)' } },
];

/** Graphics cards to pick from: memory and memory speed (GB/s) from their makers' sheets. */
export const CARDS: { id: string; name: string; card: Hardware['card']; vram: number; speed: number }[] = [
  { id: 'p2000', name: 'NVIDIA Quadro P2000 (5 GB)', card: 'nvidia', vram: 5 * GB, speed: 140 },
  { id: 'gtx1060', name: 'NVIDIA GTX 1060 (6 GB)', card: 'nvidia', vram: 6 * GB, speed: 192 },
  { id: 'rtx3060', name: 'NVIDIA RTX 3060 (12 GB)', card: 'nvidia', vram: 12 * GB, speed: 360 },
  { id: 'rtx4060ti', name: 'NVIDIA RTX 4060 Ti (16 GB)', card: 'nvidia', vram: 16 * GB, speed: 288 },
  { id: 'rtx3090', name: 'NVIDIA RTX 3090 (24 GB)', card: 'nvidia', vram: 24 * GB, speed: 936 },
];

/** CPU memory speed a word really gets (GB/s): a typical figure and the range seen on the two measured PCs. */
export const CPU_SPEED = { mid: 10, low: 7, high: 16 };
/** Share of a card's rated memory speed a chat model gets in practice. */
const CARD_SHARE = 0.7;
/** Fixed work for every word whatever the size (seconds): it is what keeps a tiny model from going 400 words a second. */
const PER_WORD = { card: 0.003, cpu: 0.005 };
/** Windows and other programs keep about this much RAM. */
export const OS_RAM = 3 * GB;
/** Words in a typical blog post, and tokens for them (a token is about three quarters of a word). */
export const POST_WORDS = 600;
const POST_TOKENS = Math.round(POST_WORDS / 0.75);

export type Level = 'ok' | 'tight' | 'no';

export interface ChatRow {
  name: string;
  bytes: number;
  here: boolean;
  level: Level;
  /** Where it runs: on the card, the CPU, or split between them. */
  where: 'card' | 'cpu' | 'split';
  /** Tokens a second: the middle figure and a range. */
  perSecond: { mid: number; low: number; high: number } | null;
  /** Seconds for a 600-word post (middle and range). */
  post: { mid: number; low: number; high: number } | null;
  /** "measured", "from this PC's test" or "estimate". */
  basis: 'measured' | 'tested' | 'estimate';
  measured?: { perSecond: number; on: string };
}

/** Memory a chat model needs loaded with an 8K context: the file, its context (about a fifth of the file, at most
 * 1.5 GB), 10% on top and 0.8 GB for the runner (the fit marks' formula, src/nodes.ts needOf). */
export function chatNeed(bytes: number): number {
  return (bytes + Math.min(bytes * 0.2, 1.5 * GB)) * 1.1 + 0.8 * GB;
}

/**
 * The bytes of a chat model file its fit counts: the file less its lookup tables (src/gguf.ts isLookupTable), which stay
 * on the disk and are read a few rows a word, with an allowance for the rows held in the file cache (2% of the tables,
 * at least 0.5 GB). Qwen4-35B-A3B Q4_K_XL: 33.8 GB of file, of it a 10.7 GB table, counts as about 23.5. A file with no
 * table: its bytes as they are.
 */
export function neededBytes(bytes: number, tables: { bytes: number }[]): number {
  const table = tables.reduce((n, t) => n + t.bytes, 0);
  if (table <= 0 || table >= bytes) return bytes;
  return bytes - table + Math.min(table, Math.max(0.5 * GB, table * 0.02));
}

/**
 * Whether a chat model file sits wholly on the graphics cards: an estimate, not llama.cpp's own fit. The file and room
 * for an 8K chat (0.5 GB under 3 GB, 0.8 GB under 6 GB, else 1 GB) against the cards' memory less 0.5 GB on each for
 * Windows (a 6 GB GTX 1060: about 5.5). A model that does not fit still runs, part on the card and part on the
 * processor, slower. null when there is no card of its own (or the size is not known). The Models page's "Fits my card".
 */
export function cardFit(bytes: number, cards: { n: number; total: number }): 'ok' | 'no' | null {
  if (!cards.n || !cards.total || !bytes) return null;
  const chat = bytes < 3 * GB ? 0.5 * GB : bytes < 6 * GB ? 0.8 * GB : GB;
  return bytes + chat <= cards.total - cards.n * 0.5 * GB ? 'ok' : 'no';
}

/**
 * Whether a chat model file this size could run on a PC at all (not "now": other programs and loaded models come and
 * go): its RAM less 2 GB for Windows, plus each graphics card's own memory less 1 GB. This PC's Models list marks
 * (src/server/hf.ts) and the Fits drop-down for a linked PC use the same sum.
 */
export function fitsRoom(bytes: number, ram: number, cards: number[]): 'ok' | 'tight' | 'no' {
  const room = Math.max(0, ram - 2 * GB) + cards.reduce((n, c) => n + Math.max(0, c - GB), 0);
  const need = bytes * 1.1 + 0.8 * GB;
  return need <= room * 0.85 ? 'ok' : need <= room ? 'tight' : 'no';
}

/** A card's speed when not named: a typical figure for its memory size. */
export function cardSpeedOf(hw: Hardware): number {
  if (hw.cardSpeed) return hw.cardSpeed;
  if (hw.card !== 'nvidia' && hw.card !== 'amd') return 0;
  return hw.vram >= 16 * GB ? 300 : hw.vram >= 8 * GB ? 250 : 150;
}

/** Whether it fits: a card that holds it all, else the card and RAM together; "tight" within 2 GB over. */
export function fitOf(need: number, hw: Hardware): { level: Level; where: ChatRow['where'] } {
  const onCard = hw.card === 'nvidia' || hw.card === 'amd' ? hw.vram : 0;
  if (onCard && need <= onCard) return { level: 'ok', where: 'card' };
  const room = Math.max(0, hw.ram - OS_RAM) + onCard;
  const where = onCard ? 'split' : 'cpu';
  if (need <= room) return { level: 'ok', where };
  if (need <= room + 2 * GB) return { level: 'tight', where };
  return { level: 'no', where };
}

/**
 * The leeway before a model is called too big for a PC: 5% over all its memory. The need is an
 * estimate and runs high (the 35B-A3B: about 26.7 GB worked out, about 24 GB in Help's note from the 32 GB desktop).
 */
export const FIT_LEEWAY = 1.05;
/**
 * Whether a model needing `need` bytes fits a PC's memory as a whole (not what is free now): its graphics cards' own
 * memory (every card, `vram`) and its RAM together, as llama.cpp spreads a model over the cards and the RAM, with 3 GB
 * of the RAM kept for Windows; "tight" up to 5% over all of it (FIT_LEEWAY); "no" beyond. null when the RAM or the need
 * is not known. Hire staff marks the models on linked PCs with it, and moving someone to a PC refuses a model marked "no".
 */
export function ramFit(need: number, mem: { ram: number; vram: number }): Level | null {
  if (!mem.ram || !need) return null;
  return need <= mem.vram + Math.max(0, mem.ram - OS_RAM) ? 'ok' : need <= (mem.vram + mem.ram) * FIT_LEEWAY ? 'tight' : 'no';
}

/**
 * A PC's memory as a whole from what it reports (this PC's memoryNow, or a linked PC's hello `memory`): its RAM and
 * every card's own memory (2.0.50 sends `cards`; an older PC said only one card's). For ramFit.
 */
export function memOfReport(raw: unknown): { ram: number; vram: number } {
  const m = raw as { ram?: { total?: number }; gpu?: { total?: number; shared?: boolean } | null; cards?: { total?: number } } | null | undefined;
  const cards = typeof m?.cards?.total === 'number' ? m.cards.total : m?.gpu && !m.gpu.shared ? m.gpu.total ?? 0 : 0;
  return { ram: m?.ram?.total ?? 0, vram: cards };
}

/** RAM this full (in use / total) or more: the PC's card in the left panel shows a yellow (!) (public/home.js). */
export const RAM_FULL = 0.95;
export const ramNearlyFull = (used: number, total: number) => total > 0 && used / total >= RAM_FULL;

/** Why a move was refused: the model, what it needs, what that PC has, and what to do instead. */
export function moveWontFit(model: string, need: number, pcWord: string, mem: { ram: number; vram: number }): string {
  const card = mem.vram ? ` and ${gbShort(mem.vram)} of graphics-card memory` : '';
  return `Not moved: ${model} needs about ${gbShort(need)} of memory, and ${pcWord} has ${gbShort(mem.ram)} of RAM${card} (3 GB of it is kept for Windows). Pick a smaller model for them there, or move them to a PC with more memory.`;
}

/** Tokens a second for `read` bytes a word. `tested` is this PC's measured CPU speed (GB/s), when there is one. */
export function speedOf(read: number, need: number, hw: Hardware, where: ChatRow['where'], tested?: number): { mid: number; low: number; high: number } {
  const g = read / GB;
  const cpu = tested ? { mid: tested, low: tested * 0.85, high: tested * 1.15 } : CPU_SPEED;
  const card = cardSpeedOf(hw) * CARD_SHARE;
  const tps = (bw: number, fixed: number) => 1 / (g / bw + fixed);
  if (where === 'card') return { mid: tps(card, PER_WORD.card), low: tps(card * 0.7, PER_WORD.card), high: tps(card * 1.2, PER_WORD.card) };
  if (where === 'cpu') return { mid: tps(cpu.mid, PER_WORD.cpu), low: tps(cpu.low, PER_WORD.cpu), high: tps(cpu.high, PER_WORD.cpu) };
  // Split: the part on the card is quick, the rest goes at the CPU's speed; the slow part decides.
  const share = Math.min(1, hw.vram / need);
  const t = (c: number) => (share * g) / card + ((1 - share) * g) / c + PER_WORD.cpu;
  return { mid: 1 / t(cpu.mid), low: 1 / t(cpu.low), high: 1 / t(cpu.high) };
}

const round = (n: number) => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10);

/** One row per chat model. `tested` (GB/s) comes from "Test this PC" and is used only when `hw` is this PC. */
export function chatRows(models: ChatModel[], hw: Hardware, tested?: number): ChatRow[] {
  return models.map(m => {
    const need = chatNeed(m.bytes);
    const f = fitOf(need, hw);
    const read = m.readBytes ?? m.bytes;
    const s = f.level === 'no' ? null : speedOf(read, need, hw, f.where, f.where === 'card' ? undefined : tested);
    const perSecond = s ? { mid: round(s.mid), low: round(s.low), high: round(s.high) } : null;
    const post = s ? { mid: Math.round(POST_TOKENS / s.mid), low: Math.round(POST_TOKENS / s.high), high: Math.round(POST_TOKENS / s.low) } : null;
    return { name: m.name, bytes: m.bytes, here: !!m.here, level: f.level, where: f.where, perSecond, post, basis: tested && f.where !== 'card' ? 'tested' : 'estimate', measured: m.measured };
  });
}

export interface PictureRow {
  name: string;
  level: Level;
  where: 'card' | 'builtin' | 'cpu';
  /** Seconds for one 512 px picture in 4 steps (middle and range). */
  seconds: { mid: number; low: number; high: number } | null;
  basis: 'measured' | 'estimate';
  note: string;
}

/**
 * A fast SD 1.5 picture model (512 px, 4 steps), the kind TOMLIN ships. Measured on the HD 520 laptop: 42.6 s
 * a step on its 2 CPU cores (about 3 min a picture), about 50 s a picture on its built-in chip. A step's work is
 * shared by the cores, and an NVIDIA or AMD card does it in about a second.
 */
export function pictureRow(hw: Hardware, measured?: { seconds: number; on: string }): PictureRow {
  const name = 'SD 1.5 fast picture (512 px, 4 steps)';
  const need = 2.6 * GB;
  const onCard = (hw.card === 'nvidia' || hw.card === 'amd') && hw.vram >= 4 * GB;
  const level: Level = onCard || need <= hw.ram - OS_RAM ? 'ok' : need <= hw.ram - OS_RAM + 2 * GB ? 'tight' : 'no';
  if (level === 'no') return { name, level, where: 'cpu', seconds: null, basis: 'estimate', note: 'Needs about 2.6 GB free.' };
  if (measured) return { name, level, where: onCard ? 'card' : hw.card === 'builtin' ? 'builtin' : 'cpu', seconds: { mid: measured.seconds, low: measured.seconds, high: measured.seconds }, basis: 'measured', note: `Measured on ${measured.on}.` };
  if (onCard) return { name, level, where: 'card', seconds: { mid: 8, low: 4, high: 15 }, basis: 'estimate', note: 'On the graphics card.' };
  if (hw.card === 'builtin') return { name, level, where: 'builtin', seconds: { mid: 55, low: 45, high: 90 }, basis: 'estimate', note: 'On the built-in graphics chip (an Intel HD 520 took about 50 s).' };
  const perStep = (42.6 * 2) / Math.max(1, hw.cores);
  return { name, level, where: 'cpu', seconds: { mid: Math.round(perStep * 4), low: Math.round(perStep * 4 * 0.75), high: Math.round(perStep * 4 * 1.4) }, basis: 'estimate', note: 'On the CPU (2 laptop cores took about 3 min).' };
}

/** "45 s", "3 min", "1 h 20 min". */
export function timeText(seconds: number): string {
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} s`;
  const m = Math.round(seconds / 60);
  if (m < 90) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** The CPU memory speed (GB/s) a test showed: the bytes read a word over the time a word took, less the fixed work. */
export function testedSpeed(perSecond: number, bytes: number): number {
  const t = Math.max(1 / perSecond - PER_WORD.cpu, 1e-4);
  return Math.round((bytes / GB / t) * 10) / 10;
}

/** What the fit of a picture model works from: its files and the registry's figures (registry/*.json). */
export interface PictureFacts {
  bytes: number;
  minRamGB: number;
  minVramGB: number;
  /** The side it draws best at (512 for SD 1.5, 1024 for the newer models). */
  native?: number;
  /** Below a card this size (GB) it draws on the processor from the start (src/images.ts smallCard). */
  cpuBelowGB?: number;
  /** Steps for one picture (its defaults). */
  steps?: number;
}

export interface PictureFit {
  /** ok: on the card. tight: part of it waits in RAM while it draws. cpu: it draws on the processor. no: not enough RAM. */
  level: 'ok' | 'tight' | 'cpu' | 'no';
  /** A card's few words: "Fits", "Tight fit", "Too big for this PC's card", "No graphics card", "Not enough memory". */
  word: string;
  /** For a list (Edit staff, the Images window): '' when it fits, else "tight", "too big for this PC's card: slow: roughly 59 min a picture". */
  short: string;
  /** The sentence under it. */
  line: string;
  /** Minutes one picture takes on the processor (a rough guess) when it draws there, else null. */
  minutes: number | null;
}

/**
 * A fit whose time is a guess, told with the time pictures really took there (`seconds`, the middle of those drawn
 * there): the guess from file size can be far off (F2: "roughly 59 min" for a model that drew in 222 s).
 */
export function withMeasured(f: PictureFit | null, seconds: number | undefined): PictureFit | null {
  if (!f || f.minutes === null || !seconds) return f;
  const guess = `roughly ${timeText(f.minutes * 60)} a picture`;
  const now = `about ${timeText(seconds)} a picture, as measured`;
  const swap = (t: string) => t.replace(`slow: ${guess}`, seconds >= 600 ? `slow: ${now}` : now).replace(guess, now);
  return { ...f, short: swap(f.short), line: swap(f.line), minutes: Math.max(1, Math.round(seconds / 60)) };
}

/** A registry picture model's facts for pictureFit, with its files' size on disk; null for a model not in the registry. */
export function pictureFactsOf(r: { minRamGB: number; minVramGB: number; native?: number; cpuBelowGB?: number; defaults?: { steps: number } } | undefined, bytes: number): PictureFacts | null {
  return r ? { bytes, minRamGB: r.minRamGB, minVramGB: r.minVramGB, native: r.native, cpuBelowGB: r.cpuBelowGB, steps: r.defaults?.steps } : null;
}

/** This PC for pictureFit: its RAM, its biggest graphics card that is not a built-in chip, its cores. */
export function picturePcOf(hw: { ram: number; cores: number; gpus: { integrated?: boolean; total?: number | null }[] }): { ram: number; vram: number; cores: number } {
  return { ram: hw.ram, vram: Math.max(0, ...hw.gpus.filter(g => !g.integrated && g.total).map(g => g.total!)), cores: hw.cores };
}

/**
 * Seconds for one picture on the processor, a rough guess: the SD 1.5 figure measured on the HD 520 laptop (42.6 s a
 * step on 2 cores at 512 px, pictureRow) scaled by the model's size against SD 1.5's 2 GB, the pixels of its own side
 * and its steps. Z-Image Turbo (10 GB, 1024 px, 8 steps) on 4 cores: about an hour (the HP 800 took 68 minutes).
 */
export function pictureCpuSeconds(m: PictureFacts, cores = 4): number {
  const side = (m.native ?? 512) / 512;
  return ((42.6 * 2) / Math.max(1, cores)) * Math.max(1, m.bytes / (2 * GB)) * side * side * (m.steps ?? 4);
}

/**
 * Whether a picture model fits a PC: its RAM against the registry's minimum (10% let off: a 16 GB PC reports a little
 * less), then its biggest graphics card (`vram`): under the registry's card size (or its cpuBelowGB) it draws on the
 * processor, slowly; on a card its files and working room (src/devices.ts pictureWork) overfill, part of it waits in
 * RAM. Near the Models page's line (src/images.ts hardwareFit), which calls a card tight from 90%. `where`: "this PC", or a linked
 * PC by name. null when the PC's RAM is not known.
 */
export function pictureFit(m: PictureFacts, pc: { ram: number; vram: number; cores?: number }, where = 'this PC'): PictureFit | null {
  if (!pc.ram) return null;
  const card = where === 'this PC' ? "this PC's card" : "that PC's card";
  const minutes = () => Math.max(1, Math.round(pictureCpuSeconds(m, pc.cores) / 60));
  const slow = (n: number) => `slow: roughly ${timeText(n * 60)} a picture`;
  if (pc.ram < m.minRamGB * GB * 0.9) return { level: 'no', word: 'Not enough memory', short: 'not enough memory', line: `Needs ${m.minRamGB} GB of RAM; ${where} has ${gbShort(pc.ram)}.`, minutes: null };
  const vramGB = pc.vram / GB;
  if (!pc.vram && m.minVramGB < 4) {
    const n = minutes();
    return { level: 'ok', word: 'Fits', short: '', line: `No graphics card on ${where}: it draws on the processor, roughly ${timeText(n * 60)} a picture.`, minutes: n };
  }
  if ((m.minVramGB >= 4 && vramGB < m.minVramGB - 0.1) || (!!m.cpuBelowGB && vramGB < m.cpuBelowGB)) {
    const n = minutes();
    const made = `Made for a graphics card with ${m.minVramGB} GB or more`;
    return pc.vram
      ? { level: 'cpu', word: `Too big for ${card}`, short: `too big for ${card}: ${slow(n)}`, line: `${made}; the card of ${where} has ${gbShort(pc.vram)}, so it draws on the processor: ${slow(n)}.`, minutes: n }
      : { level: 'cpu', word: 'No graphics card', short: `no graphics card: ${slow(n)}`, line: `${made}; ${where} has none, so it draws on the processor: ${slow(n)}.`, minutes: n };
  }
  const need = m.bytes + ((m.native ?? 512) >= 1024 ? 1.5 : 0.6) * GB;
  if (need > pc.vram) return { level: 'tight', word: 'Tight fit', short: 'tight', line: `Needs about ${gbShort(need)} on the card; the card of ${where} has ${gbShort(pc.vram)}, so part of it waits in RAM while it draws: slower.`, minutes: null };
  return { level: 'ok', word: 'Fits', short: '', line: `Fits the ${gbShort(pc.vram)} card of ${where}.`, minutes: null };
}
