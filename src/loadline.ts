// A linked PC loading a chat model, as its hello says it: the model's name, how long it has been loading and how long it
// was expected to take. Its card under Linked PCs then says "Loading <name> · about N min left" in place of "Asleep"
// (3 Dec 2026: Worker PC took 40 minutes over a 144 GB model while its card said Asleep the whole time).

export interface Loading {
  /** The model's name as that PC shows it. */
  name: string;
  /** Seconds it has been loading, by that PC's own clock (so two PCs' clocks need not agree). */
  elapsed: number;
  /** Seconds it was expected to take (its last load there, or a guess from the size); 0: not known. */
  expect: number;
}

/** The longest model name shown on the card; the rest is cut with "…". */
export const NAME_SHOWN = 20;

/** What the hello says from a runner's view ({ state, modelName, loadStartedAt, expectedSeconds }); null when not loading. */
export function loadingOf(v: { state: string; modelName?: string | null; loadStartedAt?: number | null; expectedSeconds?: number | null }, now = Date.now()): Loading | null {
  if (v.state !== 'loading' || !v.modelName) return null;
  const elapsed = v.loadStartedAt ? Math.max(0, Math.round((now - v.loadStartedAt) / 1000)) : 0;
  return { name: v.modelName, elapsed, expect: Math.max(0, Math.round(v.expectedSeconds ?? 0)) };
}

/** A hello's `loading` as received: kept only when it reads as one. */
export function cleanLoading(x: unknown): Loading | null {
  if (!x || typeof x !== 'object') return null;
  const l = x as Record<string, unknown>;
  const num = (v: unknown) => (Number.isFinite(v) && (v as number) >= 0 && (v as number) < 864_000 ? Math.round(v as number) : 0);
  const name = typeof l.name === 'string' ? l.name.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 200) : '';
  return name ? { name, elapsed: num(l.elapsed), expect: num(l.expect) } : null;
}

const mins = (s: number) => Math.max(1, Math.round(s / 60));

/** The card's words: "Loading DeepSeek-V4-Flash-07… · about 12 min left" (or "taking longer than the 8 min expected"). */
export function loadingWords(l: Loading | null | undefined): string {
  if (!l) return '';
  const name = l.name.length > NAME_SHOWN ? `${l.name.slice(0, NAME_SHOWN - 1)}…` : l.name;
  if (!l.expect) return `Loading ${name}`;
  const left = l.expect - l.elapsed;
  return left > 0 ? `Loading ${name} · about ${mins(left)} min left` : `Loading ${name} · taking longer than the ${mins(l.expect)} min expected`;
}
