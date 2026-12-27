// Which cards a chat start uses when its card choice is Auto and the PC has more than one card. A setup the speed finder
// saved (RunOptions.found) was sized for the card it was found on: with a second, smaller card added later, llama.cpp
// spreads the layers over both by their size and the smaller one runs out of memory at every load. Such a setup is
// started on its own card alone; and a start on every card that runs out of card memory is tried once more on the
// biggest card alone. Plain parts, tested in test/cardpin.test.ts; src/server/panes.ts placeChat uses them.
import type { Card } from './devices.ts';
import { cardOutOfMemory } from './llama.ts';

const GIB = 2 ** 30;
const key = (s: string) => s.toLowerCase().replace(/\(r\)|\(tm\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/** What the pin goes by: the model's saved card choice, where its weights go, and where its setup was found. */
export interface PinRun {
  cards?: string[];
  place: 'auto' | 'card' | 'ram' | 'layers';
  moeCpu?: number;
  found?: { card: string; cards?: number };
}

/**
 * The card a saved setup was found on ("NVIDIA GeForce RTX 3060 12 GB", src/server/finder.ts: the name and its size in
 * whole GB), among this PC's cards: the same name and about the same size; the first of two that match. Null: 'CPU', no
 * size in it, or no card here matches any more.
 */
export function foundCard(found: string | undefined, cards: Card[]): Card | null {
  const m = /^(.*\S)\s+(\d+)\s*GB$/i.exec(String(found ?? '').trim());
  if (!m) return null;
  const name = key(m[1]);
  const gb = Number(m[2]);
  const sized = cards.filter(c => Math.abs(c.total / GIB - gb) <= Math.max(1, gb * 0.1));
  return sized.find(c => key(c.label) === name) ?? sized.find(c => key(c.label).includes(name) || name.includes(key(c.label))) ?? null;
}

/**
 * The card a start is held to because its saved setup was found there, or null (Auto stands): only with Auto cards
 * (none chosen), two or more cards here, a setup that sizes the card's share itself (every layer on the card, or the
 * experts of some or all layers in RAM; 'auto' is llama.cpp's own fit, which reads every card's free memory), found on
 * one card (`found.cards`; a setup saved before it was kept: taken as one), and not for the speed finder's own try or a
 * load with lenders.
 */
export function pinFound(run: PinRun, cards: Card[], o: { trying?: boolean; lent?: boolean } = {}): Card | null {
  if (o.trying || o.lent || run.cards?.length || run.place === 'auto' || cards.length < 2) return null;
  if (run.found?.cards !== undefined && run.found.cards !== 1) return null;
  return foundCard(run.found?.card, cards);
}

const others = (n: number) => (n === 2 ? 'both' : `all ${n}`);

/** The log line for a start held to its found card. */
export const pinWords = (model: string, found: string, cards: Card[]) =>
  `${model}: its saved setup was found on ${found} alone, so it runs there; set Cards in its gear to use ${others(cards.length)}.`;

/** The pane's note for it. */
export const pinNote = (card: Card, cards: Card[]) =>
  `Runs on ${card.label} alone: its saved setup was found there (set Cards in its gear to use ${others(cards.length)}).`;

/** The one more start after a card ran out of memory: the cards it uses, and the words for the log and the pane. */
export interface CardRetry {
  cards: Card[];
  /** With the experts of the first N layers in RAM: the N to start with instead (more of the model in RAM). */
  moeCpu?: number;
  log: string;
  note: string;
}

/** Expert layers more in RAM when a setup held to its found card runs that card out (the Z820's 3060: 26 failed, 27-30 ran). */
export const PIN_RETRY_STEP = 4;

/**
 * After a failed start on a card runner: the cards for one more start when a card ran out of its own memory (src/llama.ts
 * cardOutOfMemory), or null (the failure stands). On Auto cards spread over two or more: the biggest card alone. Held to
 * its found card (`pinned`): every card, as before the hold. Never with cards the person chose, one card, RAM that ran
 * out, lenders, or the speed finder's own try (it tries the biggest card itself). The caller asks once per start.
 */
export function cardRetry(o: { model: string; device: string; tail: string; chosen?: string[]; pinned: Card | null; cards: Card[]; lent?: boolean; trying?: boolean; moeCpu?: number }): CardRetry | null {
  const prefix = o.device === 'cuda' ? 'CUDA' : o.device === 'vulkan' ? 'Vulkan' : o.device === 'rocm' ? 'ROCm' : '';
  // Only the cards this runner can name: a card it cannot name would leave the start on every card again.
  const cards = prefix ? o.cards.filter(c => c.ids.some(id => id.startsWith(prefix))) : [];
  if (o.lent || o.trying || o.chosen?.length || cards.length < 2) return null;
  const ran = cardOutOfMemory(o.tail);
  if (ran === null) return null;
  const which = ran ? ` (${ran})` : '';
  // Held to its found card with the experts of some layers in RAM: that card again, with more of them in RAM. Every card
  // spread by llama.cpp would overfill the small one (a 3060 and a P2000 5 GB, 15 Dec 2026: every chat failed so).
  if (o.pinned && o.moeCpu) {
    const n = o.moeCpu + PIN_RETRY_STEP;
    return {
      cards: [o.pinned],
      moeCpu: n,
      log: `${o.model}: ${o.pinned.label} alone ran out of card memory${which} with the experts of ${o.moeCpu} layers in RAM, so it is started once more there with ${n}.`,
      note: `Runs on ${o.pinned.label} alone with the experts of ${n} layers in RAM: its saved setup (${o.moeCpu}) did not fit the card now. Run the speed test to find the best.`,
    };
  }
  if (o.pinned) {
    return {
      cards,
      log: `${o.model}: ${o.pinned.label} alone ran out of card memory${which}, so it is started once more on ${others(cards.length)} cards.`,
      note: `Runs on ${others(cards.length)} cards: ${o.pinned.label} alone ran out of memory.`,
    };
  }
  const biggest = cards.reduce((a, c) => (c.total > a.total ? c : a));
  return {
    cards: [biggest],
    log: `${o.model}: spread over ${others(cards.length)} cards, a card ran out of memory${which}, so it is started once more on ${biggest.label} alone.`,
    note: `Runs on ${biggest.label} alone: it did not fit spread over ${others(cards.length)} cards.`,
  };
}
