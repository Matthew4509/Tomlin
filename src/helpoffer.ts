// Which small chat model Help offers to download when this PC has none: picked from this PC's chat card and RAM, the
// same readings as Recommended for this PC (src/server/recommend.ts pcFacts), with the other sizes kept under it.

const GB = 2 ** 30;

export interface HelpFile { repo: string; rev: string; name: string; file: string; bytes: number }

/** Qwen3.5-4B at Q8: Help's best grade (benchmarks/help-audit/GRADES-2.md, 88.5 %), for a card with room for it. */
export const HELP_Q8: HelpFile = { repo: 'unsloth/Qwen3.5-4B-GGUF', rev: 'main', name: 'Qwen3.5-4B-Q8_0', file: 'Qwen3.5-4B-Q8_0.gguf', bytes: 4482403488 };
/** The same model at Q4_K_M: fits wholly on a 4 GB card, and is quicker on the processor. */
export const HELP_Q4: HelpFile = { repo: 'unsloth/Qwen3.5-4B-GGUF', rev: 'main', name: 'Qwen3.5-4B-Q4_K_M', file: 'Qwen3.5-4B-Q4_K_M.gguf', bytes: 2740937888 };
/** Gemma 4 E2B: for a PC with no card and little RAM. */
export const HELP_SMALL: HelpFile = { repo: 'unsloth/gemma-4-E2B-it-GGUF', rev: 'main', name: 'gemma-4-E2B-it-UD-Q4_K_XL', file: 'gemma-4-E2B-it-UD-Q4_K_XL.gguf', bytes: 3.2 * GB };

/** A card of this much memory or more gets Q8. Its total, not what is free now: that changes with what is loaded. */
export const Q8_CARD = 6 * GB;
/** With no card, less RAM than this gets Gemma 4 E2B. */
export const SMALL_RAM = 8 * GB;

export interface HelpPc { ram: number; card: { name: string; total: number } | null }
export interface HelpOffer { pick: HelpFile; why: string; others: HelpFile[] }

const gb = (n: number) => `${Math.round(n / GB)} GB`;

/** The one file offered first, the reason in a line, and the other sizes. */
export function helpOffer(pc: HelpPc): HelpOffer {
  const card = pc.card && pc.card.total > 0 ? pc.card : null;
  let pick: HelpFile;
  let why: string;
  if (card && card.total >= Q8_CARD) {
    pick = HELP_Q8;
    why = `Picked for your ${gb(card.total)} card (${card.name}): the larger file fits on it and answers best.`;
  } else if (card) {
    pick = HELP_Q4;
    why = `Picked for your ${gb(card.total)} card (${card.name}): the smaller file fits on it, so it answers quickly.`;
  } else if (pc.ram >= SMALL_RAM) {
    pick = HELP_Q4;
    why = `Picked for this PC: there is no graphics card TOMLIN can use, and on the processor the smaller file answers faster.`;
  } else {
    pick = HELP_SMALL;
    why = `Picked for this PC: there is no graphics card TOMLIN can use and ${gb(pc.ram)} of RAM, so the lightest model.`;
  }
  return { pick, why, others: [HELP_Q8, HELP_Q4, HELP_SMALL].filter(f => f !== pick) };
}
