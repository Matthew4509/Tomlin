// A load that came up well short of the card: the last good load of the same model, set up the same way, is kept, and a
// load holding under SHORT_SHARE of its card bytes is said with a warning. On the HP 800 (21 Dec 2026) Qwen3-4B ran out
// of card memory beside the speed test's llama-bench, came back with 1.7 GB on the card where it had 2.9, and read
// prompts at 17 t/s for 75 for over two hours with nothing said. Kept in memory only: the first load after a start has
// nothing to be measured against.

/** A load holding less than this share of the card bytes of the last good one is short. */
export const SHORT_SHARE = 0.75;
/** Below this on the card a load is taken as a processor load: nothing kept, nothing said. */
const MIN_CARD = 256 * 2 ** 20;

/** How a load was set up: a load set up another way may hold another amount on the card. */
export interface LoadSetup {
  model: string;
  device: string;
  ctx: number;
  cache: string;
  place: string;
  /** PCs lending to it (Max mode): the split between them moves, so such a load is never judged. */
  lent?: number;
  /** The rest of how it was started that moves its card bytes: which cards, batch size, a guessing model, vision add-on. */
  more?: string;
}

export const setupKey = (s: LoadSetup): string => [s.model, s.device, s.ctx, s.cache, s.place, s.lent ?? 0, s.more ?? ''].join('|');

const GB = 2 ** 30;
const gb = (n: number) => `${(n / GB).toFixed(1)} GB`;

export class CardLoads {
  private readonly best = new Map<string, number>();

  /**
   * The words of a warning when this load holds well under the card bytes of the last good load set up the same way
   * ('' when it does not, or none is kept). A load that is not short is kept as the new good one.
   */
  check(name: string, setup: LoadSetup, card: number): string {
    if (setup.lent) return '';
    const key = setupKey(setup);
    const was = this.best.get(key) ?? 0;
    if (was >= MIN_CARD && card < was * SHORT_SHARE) {
      return `${name} came up short of the graphics card: ${gb(card)} on the card, where its last good load set up the same way held ${gb(was)} (${Math.round((card / was) * 100)}%). Prompts are read much slower like this: something else held the card's memory as it loaded. Load it again once the card is free.`;
    }
    if (card >= MIN_CARD) this.best.set(key, Math.max(was, card));
    return '';
  }
}
