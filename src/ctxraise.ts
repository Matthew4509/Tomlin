// The emergency context raise: an answer that works with tools filled its context even after it was compacted twice
// (src/workfold.ts), so the runner is started again with a larger context and the same ask is sent again. The ladder is
// fold, compact (twice), 96k, 128k, then the error. The larger context is that load's only (nothing is saved): it stays
// until the model is unloaded, and dropping back is another load. This file decides and words it; src/jobrun/raise.ts
// starts the runner again, and src/engine.ts climbs the ladder. Tested in test/ctxraise.test.ts.

/** The sizes a raise goes to (tokens), smallest first. */
export const RAISE_STEPS = [98_304, 131_072];
/** How many times one answer may be raised. */
export const MAX_RAISES = 2;

const tokens = (n: number) => n.toLocaleString('en-GB');
const k = (n: number) => `${Math.round(n / 1024)}k`;

export interface RaiseIn {
  /** The context the runner has now. */
  current: number;
  /** The longest context the model was trained for (null when not known). */
  trained: number | null;
  /** Whether the model would still fit in memory with this context. */
  fits: (ctx: number) => boolean;
}

/**
 * The next step up: the smallest raise size above the current context that the model was trained for and that fits.
 * Never past the training, never a size that does not fit; `why` in plain words when there is none.
 */
export function planRaise(i: RaiseIn): { ctx: number } | { why: string } {
  const above = RAISE_STEPS.filter(c => c > i.current);
  if (!above.length) return { why: `it already runs with ${tokens(i.current)} tokens, the most TOMLIN raises to` };
  const longest = i.trained && i.trained > 0 ? i.trained : Infinity;
  const trained = above.filter(c => c <= longest);
  if (!trained.length) return { why: `it was trained for ${tokens(longest)} tokens at most` };
  const pick = trained.find(c => i.fits(c));
  if (pick === undefined) return { why: `${tokens(trained[0])} tokens would not fit in the memory free` };
  return { ctx: pick };
}

/** Said as the runner starts again. */
export function raisingWords(model: string, pc: string, from: number, to: number): string {
  return `The context filled part-way through this answer: raising ${model} on ${pc} to ${k(to)} (it was ${k(from)}), reloading, then asking again.`;
}

/** Said once it is back with the larger context. */
export function raisedWords(model: string, pc: string, to: number): string {
  return `Context raised to ${k(to)} on ${pc}: ${model} goes on with this answer. It keeps that size until it is unloaded; your saved setting is not changed.`;
}

/** Said when no raise is made: the answer then ends with the context error. */
export function noRaiseWords(model: string, pc: string, why: string): string {
  return `The context filled part-way through this answer and ${model} on ${pc} was not given a larger one: ${why.replace(/\.$/, '')}.`;
}

/** Another answer or a job uses the runner: it is never started again under them. */
export const OTHERS_ON = 'another answer or a job is using that model now, and a reload would cut it off';

/** The raise did not load: back as it was. */
export function raiseFailedWords(model: string, to: number, why: string): string {
  return `${model} did not start with ${tokens(to)} tokens (${why.replace(/\.$/, '')}): starting it again as it was.`;
}
