// After a chat model loads, the context its runner really got (llama-server /props) beside the one asked for. A smaller
// one is not an error: the model runs, and the pane says so once, with the likely reason, Keep it and Try again.

/** What /props says: the context of one slot, and how many slots share the runner. */
export interface GotCtx {
  nCtx: number;
  slots: number;
}

export interface CtxWarn {
  asked: number;
  got: number;
  why: 'fit' | 'slots' | 'trained';
  words: string;
  /** Said on the Try again button's tip: what trying again may do. */
  retryTip: string;
}

/** Reads n_ctx and total_slots from a /props answer; null when it has no context. */
export function gotOfProps(props: unknown): GotCtx | null {
  const p = (props && typeof props === 'object' ? props : {}) as { default_generation_settings?: { n_ctx?: unknown }; total_slots?: unknown };
  const nCtx = Math.round(Number(p.default_generation_settings?.n_ctx));
  if (!Number.isFinite(nCtx) || nCtx <= 0) return null;
  const slots = Math.round(Number(p.total_slots));
  return { nCtx, slots: Number.isFinite(slots) && slots > 1 ? slots : 1 };
}

/** "64k" for 65,536; "40,000" when not a whole number of k. */
export function ctxText(n: number): string {
  return n % 1024 === 0 ? `${n / 1024}k` : n.toLocaleString('en-GB');
}

/**
 * The warning when the runner got less context than asked (null when it got what was asked, or more). `trained`: the
 * model's own trained context from its file (0 when not known).
 */
export function ctxWarn(asked: number, got: GotCtx, trained = 0): CtxWarn | null {
  if (!(asked > 0) || got.nCtx >= asked) return null;
  const head = `You asked for ${ctxText(asked)} of context and got ${ctxText(got.nCtx)}.`;
  if (trained > 0 && got.nCtx >= trained && trained < asked) {
    return { asked, got: got.nCtx, why: 'trained', words: `${head} This model was trained for ${ctxText(trained)} at most, so that is its own limit. It runs at ${ctxText(got.nCtx)}.`, retryTip: `The model's own limit is ${ctxText(trained)}: trying again gives the same.` };
  }
  if (got.slots > 1 && got.nCtx * got.slots >= asked) {
    return { asked, got: got.nCtx, why: 'slots', words: `${head} The context is shared between ${got.slots} slots, so each answer gets its part (${ctxText(got.nCtx)}). Set fewer slots for more each.`, retryTip: 'With the same slots, trying again gives the same.' };
  }
  return { asked, got: got.nCtx, why: 'fit', words: `${head} Most likely llama.cpp made it smaller to fit this PC's memory. It runs at ${ctxText(got.nCtx)}.`, retryTip: `Loads it again asking for ${ctxText(asked)}: it may run out of memory, as llama.cpp made it smaller to fit.` };
}

/** The key a kept warning is remembered by: the same asked and got for the same model is not said again. */
export const keptKey = (w: Pick<CtxWarn, 'asked' | 'got'>) => `${w.asked}:${w.got}`;
