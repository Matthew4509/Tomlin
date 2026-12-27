// Which small chat model Help offers to download when this PC has none: picked from this PC's chat card and RAM, the
// same readings as Recommended for this PC (src/server/recommend.ts pcFacts), with the other sizes kept under it.

const GB = 2 ** 30;

/**
 * The recommended model's files: marked Recommended and listed first. Qwen3.5-4B since the audit of 17 Dec 2026
 * (benchmarks/help-audit/GRADES-2.md: 88.5% against Gemma 4 E2B's 80.5%, and 5 wrongful refusals against 43).
 */
export const HELP_RECOMMENDED = /qwen3\.5-4b/i;
/** The choice for a smaller PC: marked so and listed next (Gemma 4 E2B: 3.2 GB, answers in under a second on a card). */
export const HELP_SMALLER = /gemma-4-E2B/i;
/**
 * One file for three jobs: Help's assistant, the first-run runner test (src/runnercheck.ts pickModel) and a first chat.
 * The rank of a chat model file as that file: 0 Help's recommended (Qwen3.5-4B), 1 its smaller-PC choice, 2 any other.
 * A vision add-on (mmproj) is never one, whatever its name.
 */
export const starterRank = (id: string): 0 | 1 | 2 => (/mmproj/i.test(id) ? 2 : HELP_RECOMMENDED.test(id) ? 0 : HELP_SMALLER.test(id) ? 1 : 2);

export interface HelpFile { repo: string; rev: string; name: string; file: string; bytes: number }

/** Qwen3.5-4B at Q8: Help's best grade (benchmarks/help-audit/GRADES-2.md, 88.5 %), for a card with room for it. */
export const HELP_Q8: HelpFile = { repo: 'unsloth/Qwen3.5-4B-GGUF', rev: 'main', name: 'Qwen3.5-4B-Q8_0', file: 'Qwen3.5-4B-Q8_0.gguf', bytes: 4482403488 };
/** The same model at Q4_K_M: fits wholly on a 4 GB card, and is quicker on the processor. */
export const HELP_Q4: HelpFile = { repo: 'unsloth/Qwen3.5-4B-GGUF', rev: 'main', name: 'Qwen3.5-4B-Q4_K_M', file: 'Qwen3.5-4B-Q4_K_M.gguf', bytes: 2740937888 };
/** Gemma 4 E2B: for a PC with no card and little RAM. */
export const HELP_SMALL: HelpFile = { repo: 'unsloth/gemma-4-E2B-it-GGUF', rev: 'main', name: 'gemma-4-E2B-it-UD-Q4_K_XL', file: 'gemma-4-E2B-it-UD-Q4_K_XL.gguf', bytes: 3.2 * GB };

/** Said with the starter offer (Help, the runner test, Connect with no chat model): what the one file is for. */
export const STARTER_NOTE = 'One file for three jobs: Help\'s own assistant, the graphics runner test, and a first chat. Qwen3.5-4B is recommended: good for trying TOMLIN and for Help questions; for real work, add a bigger model later.';

/** A card of this much memory or more gets Q8. Its total, not what is free now: that changes with what is loaded. */
export const Q8_CARD = 6 * GB;
/** With no card, less RAM than this gets Gemma 4 E2B. */
export const SMALL_RAM = 8 * GB;

/** `idle`: an NVIDIA card that is here with no runner installed for it yet (src/server/panes.ts idleCard). */
export interface HelpPc { ram: number; card: { name: string; total: number } | null; idle?: { name: string; total: number } | null }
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
    why = card.total >= HELP_Q4.bytes + GB
      ? `Picked for your ${gb(card.total)} card (${card.name}): the smaller file fits on it, so it answers quickly.`
      : `Picked for your ${gb(card.total)} card (${card.name}): the smaller file runs partly on the card and partly on the processor.`;
  } else if (pc.ram >= SMALL_RAM) {
    pick = HELP_Q4;
    why = pc.idle
      ? `Picked for this PC, for now on the processor, where the smaller file answers faster. ${pc.idle.name} with ${gb(pc.idle.total)} is here: install its runner first (Models, Model runners) to use it.`
      : `Picked for this PC: there is no graphics card TOMLIN can use, and on the processor the smaller file answers faster.`;
  } else {
    pick = HELP_SMALL;
    why = `Picked for this PC: there is no graphics card TOMLIN can use and ${gb(pc.ram)} of RAM, so the model that needs least RAM.`;
  }
  return { pick, why, others: [HELP_Q8, HELP_Q4, HELP_SMALL].filter(f => f !== pick) };
}
