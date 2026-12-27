// Recommended for this PC (Models page, Download): from a short shipped list of chat models, the three that suit this
// PC's card and RAM best: the fastest that is still good, the best balance, and the best answers if you can wait. Each
// says how it fits (wholly on the card, spilling into RAM, or on the processor) and its speed: measured on this PC
// when one of its files is here and was timed, else measured on the same card in TOMLIN's own tests, else worked out by
// the bandwidth sums (src/quantfit.ts). Pure: the server passes in the PC and the speeds (src/server/recommend.ts).

import { AUTO_HELD, expectedWrite, stemOf, WORKING } from './quantfit.ts';

const GB = 2 ** 30;

export interface Rec {
  repo: string;
  name: string;
  /** How good its answers are, 1 (short replies only) to 10: the order "best answers" goes by. */
  level: number;
  /** The usual file's size (bytes) and what one word reads of it (a mixture of experts reads its active part only). */
  bytes: number;
  read: number;
  file: string;
  about: string;
  /** A smaller file of another entry's model (that entry's repo): offered only on a PC where that one does not fit. */
  instead?: string;
}

/** A speed measured in TOMLIN's own tests: the card it ran on (its model number), its file and words a second. */
export interface Seen { repo: string; card: string; vram: number; file: string; tps: number }

const g = (n: number) => Math.round(n * GB);
/** The list. Sizes are the files TOMLIN's tests used; the Download button reads the real sizes from Hugging Face. */
export const RECS: Rec[] = [
  { repo: 'unsloth/Qwen3.5-0.8B-GGUF', name: 'Qwen3.5 0.8B', level: 2, bytes: 811843840, read: 811843840, file: 'Qwen3.5-0.8B-Q8_0.gguf', about: 'Very fast on any PC; fine for short replies, weak at facts.' },
  { repo: 'openbmb/MiniCPM5-2B-GGUF', name: 'MiniCPM5 2B', level: 4, bytes: 1561318368, read: 1561318368, file: 'MiniCPM5-2B-Q4_K_M.gguf', about: 'Small and quick, with clear everyday answers.' },
  { repo: 'unsloth/Qwen3.5-2B-GGUF', name: 'Qwen3.5 2B', level: 4, bytes: 2012012800, read: 2012012800, file: 'Qwen3.5-2B-Q8_0.gguf', about: 'A good Junior: quick, clearer than the 0.8B.' },
  { repo: 'unsloth/gemma-4-E2B-it-GGUF', name: 'Gemma 4 E2B', level: 4, bytes: 3184496736, read: g(1.9), file: 'gemma-4-E2B-it-UD-Q4_K_XL.gguf', about: 'Google\'s small Gemma 4: warm, natural chat; reads pictures too.' },
  { repo: 'LiquidAI/LFM2.5-8B-A1B-GGUF', name: 'LFM2.5 8B-A1B (MoE)', level: 5, bytes: 5155564768, read: g(0.9), file: 'LFM2.5-8B-A1B-Q4_K_M.gguf', about: 'A mixture of experts: knows more than its speed suggests.' },
  { repo: 'unsloth/Qwen3-4B-Instruct-2507-GGUF', name: 'Qwen3 4B Instruct', level: 6, bytes: 2546340960, read: 2546340960, file: 'Qwen3-4B-Instruct-2507-UD-Q4_K_XL.gguf', about: 'Sound answers and code for its size; answers straight away.' },
  { repo: 'unsloth/Qwen3.5-4B-GGUF', name: 'Qwen3.5 4B', level: 6, bytes: 4482403488, read: 4482403488, file: 'Qwen3.5-4B-Q8_0.gguf', about: 'A step up in sense and writing.' },
  { repo: 'unsloth/gemma-4-E4B-it-GGUF', name: 'Gemma 4 E4B', level: 6, bytes: 4977171584, read: g(3.2), file: 'gemma-4-E4B-it-Q4_K_M.gguf', about: 'The bigger small Gemma 4: good writer; reads pictures too.' },
  { repo: 'LiquidAI/LFM2.5-24B-A2B-GGUF', name: 'LFM2.5 24B-A2B (MoE)', level: 6, bytes: 14526258464, read: g(1.4), file: 'LFM2.5-24B-A2B-Q4_K_M.gguf', about: 'A mixture of experts: big knowledge at small-model speed; wants about 16 GB.' },
  { repo: 'unsloth/LFM2.5-24B-A2B-GGUF', name: 'LFM2.5 24B-A2B Q3 (MoE)', level: 6, bytes: 10947100928, read: g(1.05), file: 'LFM2.5-24B-A2B-UD-Q3_K_XL.gguf', instead: 'LiquidAI/LFM2.5-24B-A2B-GGUF', about: 'The same mixture of experts in a smaller file, for a PC with 16 GB: quick at summing up, rewriting and pulling facts out of long text; weaker at hard code and maths.' },
  { repo: 'unsloth/Qwen3.5-9B-GGUF', name: 'Qwen3.5 9B', level: 7, bytes: 5966095584, read: 5966095584, file: 'Qwen3.5-9B-UD-Q4_K_XL.gguf', about: 'Experienced level: solid writing and code; best on a card with 8 GB.' },
  { repo: 'unsloth/gemma-4-12b-it-GGUF', name: 'Gemma 4 12B', level: 7, bytes: g(7.3), read: g(7.3), file: 'gemma-4-12b-it-Q4_K_M.gguf', about: 'Strong writing; best on a card with 10 GB or more.' },
  { repo: 'unsloth/Qwen3-30B-A3B-Instruct-2507-GGUF', name: 'Qwen3 30B-A3B Instruct (MoE)', level: 7, bytes: 13833048480, read: g(1.6), file: 'Qwen3-30B-A3B-Instruct-2507-UD-Q3_K_XL.gguf', about: 'A mixture of experts: expert knowledge, fast for its size; wants about 16 GB.' },
  { repo: 'unsloth/Qwen3.5-35B-A3B-GGUF', name: 'Qwen3.5 35B-A3B (MoE)', level: 8, bytes: 16601176704, read: g(1.6), file: 'Qwen3.5-35B-A3B-UD-Q3_K_XL.gguf', about: 'Expert level. A mixture of experts: big knowledge, fast for its size; wants about 20 GB.' },
  { repo: 'unsloth/Qwen3-Next-80B-A3B-Instruct-GGUF', name: 'Qwen3 Next 80B-A3B (MoE)', level: 9, bytes: g(45), read: g(1.9), file: 'Qwen3-Next-80B-A3B-Instruct-Q4_K_M.gguf', about: 'Expert level and more; wants about 52 GB of RAM and card together.' },
];

/** Measured on a Quadro K1200 (4 GB) under Windows, with Auto's runner and settings (benchmarks/hp800sweep, Dec 2026). */
export const SEEN: Seen[] = [
  ['unsloth/Qwen3.5-0.8B-GGUF', 33.2], ['openbmb/MiniCPM5-2B-GGUF', 19.6], ['unsloth/Qwen3.5-2B-GGUF', 8.8], ['unsloth/gemma-4-E2B-it-GGUF', 15.6],
  ['LiquidAI/LFM2.5-8B-A1B-GGUF', 18.5], ['unsloth/Qwen3-4B-Instruct-2507-GGUF', 6.9], ['unsloth/Qwen3.5-4B-GGUF', 3], ['unsloth/gemma-4-E4B-it-GGUF', 3.6],
  ['LiquidAI/LFM2.5-24B-A2B-GGUF', 10.7],
].map(([repo, tps]) => ({ repo: String(repo), card: 'k1200', vram: 4 * GB, file: RECS.find(r => r.repo === repo)?.file ?? '', tps: Number(tps) }));

/** The PC as the picks read it: RAM, the chat card (the biggest; null on the processor) and its reading speed (GB/s). */
export interface PcFacts {
  ram: number;
  card: { name: string; total: number } | null;
  cardRate: number;
  ramRate: number;
  /** An NVIDIA card here that chat cannot use yet: its runner is not installed (no `card` then). */
  idle?: { name: string; total: number } | null;
}
/** A model file on this PC with its measured speed (words a second; null not timed). */
export interface HereFile { id: string; tps: number | null }

export type Where = 'card' | 'split' | 'cpu' | 'no';
export interface Placed { rec: Rec; where: Where; tps: number; basis: string }

/** RAM kept for the system and other programs. */
export const OS_RAM = 3 * GB;
/** The cache and working memory beside a file (a short chat). */
const BESIDE = 0.5 * GB + WORKING;

/** A card's model number ("K1200", "3060"), the key a measured figure matches on. */
export const cardKey = (name: string) => (/\b(\d{4})\b/.exec(name)?.[1] ?? /\b([a-z]\d{3,4})\b/i.exec(name)?.[1] ?? '').toLowerCase();

/** Where the model would run and how fast: measured here, measured on this card, or by the sums. */
export function place(rec: Rec, pc: PcFacts, here: HereFile[] = [], seen: Seen[] = SEEN): Placed {
  const need = rec.bytes + BESIDE;
  const room = pc.card ? Math.max(0, pc.card.total - AUTO_HELD) : 0;
  const where: Where = need > Math.max(0, pc.ram - OS_RAM) + room ? 'no' : !pc.card ? 'cpu' : need <= room ? 'card' : 'split';
  if (where === 'no') return { rec, where, tps: 0, basis: '' };
  // The pick's own file first. Else another size of the same model, the slowest timed (to stay on the safe side), said
  // as another size so it reads as an estimate; the order of the files here never matters.
  const stem = rec.repo.split('/')[1].replace(/-GGUF$/i, '').toLowerCase();
  const fileOf = (f: HereFile) => f.id.split('/').pop() ?? f.id;
  const timed = here.filter(f => f.tps);
  const mine = timed.find(f => fileOf(f).toLowerCase() === rec.file.toLowerCase());
  if (mine?.tps) return { rec, where, tps: mine.tps, basis: `measured on this PC (${fileOf(mine)})` };
  const kin = timed.filter(f => stemOf(fileOf(f)).toLowerCase() === stem).sort((a, b) => a.tps! - b.tps! || fileOf(a).localeCompare(fileOf(b)))[0];
  if (kin?.tps) return { rec, where, tps: kin.tps, basis: `measured with ${fileOf(kin)}, another size` };
  const key = pc.card ? cardKey(pc.card.name) : '';
  const s = key && seen.find(x => x.repo === rec.repo && x.card === key && Math.abs(x.vram - pc.card!.total) <= GB);
  if (s) return { rec, where, tps: s.tps, basis: `measured on a ${pc.card!.name} in TOMLIN's tests` };
  // The sums: the part on the card reads at the card's speed, the rest at the RAM's (a word reads `read` bytes).
  const share = where === 'card' ? 1 : where === 'cpu' ? 0 : Math.min(1, Math.max(0, room - BESIDE) / rec.bytes);
  const tps = share > 0 && pc.cardRate > 0 ? expectedWrite(rec.read * share, rec.read * (1 - share), { card: pc.cardRate, ram: pc.ramRate }) : 1 / (rec.read / GB / pc.ramRate + 0.005);
  return { rec, where, tps, basis: 'an estimate from its size and this PC\'s memory' };
}

export interface Pick { label: string; placed: Placed }

/** Words a second that reads comfortably as it comes; and the least worth waiting for. */
export const COMFY = 8;
/** A balance is also at least a fifth of the fastest pick's speed: on a big card, a model wholly on it beats a bigger one spilling into RAM. */
export const BALANCE_SHARE = 0.2;
export const PATIENT = 2.5;

/**
 * The three picks: Fastest that's still good (level 4 or more, the fastest), Best balance (the best level at COMFY or
 * faster and at least BALANCE_SHARE of the fastest pick's speed; none: the best at 5 or faster), Best answers if you can wait (the best level at PATIENT or faster). A tie goes
 * to the faster. One model picked twice shows once, with both labels.
 */
export function picks(pc: PcFacts, here: HereFile[] = [], recs: Rec[] = RECS, seen: Seen[] = SEEN): Pick[] {
  const all = recs.map(r => place(r, pc, here, seen));
  // A smaller file stands in only where its bigger one does not fit.
  const ok = all.filter(p => p.where !== 'no' && !(p.rec.instead && all.some(q => q.rec.repo === p.rec.instead && q.where !== 'no')));
  const best = (xs: Placed[]) => [...xs].sort((a, b) => b.rec.level - a.rec.level || b.tps - a.tps)[0];
  const fast = [...ok.filter(p => p.rec.level >= 4)].sort((a, b) => b.tps - a.tps)[0];
  const bar = Math.max(COMFY, (fast?.tps ?? 0) * BALANCE_SHARE);
  const bal = best(ok.filter(p => p.tps >= bar)) ?? best(ok.filter(p => p.tps >= 5));
  const wait = best(ok.filter(p => p.tps >= PATIENT));
  const out: Pick[] = [];
  for (const [label, p] of [['Fastest that\'s still good', fast], ['Best balance', bal], ['Best answers if you can wait', wait]] as const) {
    if (!p) continue;
    const same = out.find(o => o.placed.rec.repo === p.rec.repo);
    if (same) same.label += `, and ${label.charAt(0).toLowerCase()}${label.slice(1)}`;
    else out.push({ label, placed: p });
  }
  return out;
}

const gb = (n: number) => `${(n / GB).toFixed(n >= 10 * GB ? 0 : 1)} GB`;
const tpsText = (n: number) => `${n >= 10 ? Math.round(n) : Math.round(n * 10) / 10} tok/s`;
/** "Fits wholly on the card · about 19.6 tok/s, measured on a ..." */
export function pickLine(p: Placed, pc: PcFacts): string {
  const where = p.where === 'card' ? `fits wholly on the ${pc.card?.name ?? 'card'}` : p.where === 'split' ? `spills past the ${pc.card?.name ?? 'card'} into RAM` : 'runs on the processor';
  return `${gb(p.rec.bytes)} file, ${where} · about ${tpsText(p.tps)}, ${p.basis}.`;
}
/** The line over the picks: what they were picked for. */
export const factsLine = (pc: PcFacts) => pc.card || !pc.idle
  ? `Picked for this PC: ${gb(pc.ram)} of RAM${pc.card ? ` and a ${pc.card.name} with ${gb(pc.card.total)}` : ', no graphics card for chat'}.`
  : `Picked for this PC: ${gb(pc.ram)} of RAM, for now on the processor. ${pc.idle.name} with ${gb(pc.idle.total)} is here: install its runner first (Models, Model runners) to use it.`;
