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

// ---- A load's live estimate, sent to the PC that asked for it ----
// A linked PC loading a model for another PC sends how far it has got, as its own loading screen works it out
// (src/loadeta.ts): "working out how long" for the first minute, then the file over the speed read so far, plus 5%.
// It goes with the chat's status lines (the `load` beside their text); the asking PC's chat then says "Loading X on
// "Worker PC": about 42 min left, reading at 31 MB/s". An older PC sends none: its one-off words are shown as before.

export interface LiveLoad {
  /** The model's name as that PC shows it. */
  name: string;
  /** 0-1. */
  done: number;
  /** Seconds since the load began, by that PC's clock. */
  spent: number;
  /** Still working out how long (the first minute). */
  calculating: boolean;
  /** Seconds left, the 5% in (null: not known). */
  left: number | null;
  /** Bytes a second read so far (null: not measured). */
  rate: number | null;
}

/** The live estimate to send from a loading screen's view (src/loadeta.ts LoadView). */
export function liveLoadOf(name: string, v: { done: number; spentSeconds: number; leftSeconds: number; rate: number | null; calculating: boolean; basis: string; late: boolean }): LiveLoad {
  // A figure only when it is worth saying: past the first minute, not past the estimate with nothing to go by.
  const left = v.calculating || v.late ? null : Math.max(0, Math.round(v.leftSeconds));
  return { name, done: Math.max(0, Math.min(1, v.done)), spent: Math.max(0, Math.round(v.spentSeconds)), calculating: v.calculating, left, rate: v.rate && v.rate > 0 ? Math.round(v.rate) : null };
}

/** A status line's `load` as received: kept only when it reads as one. */
export function cleanLiveLoad(x: unknown): LiveLoad | null {
  if (!x || typeof x !== 'object') return null;
  const l = x as Record<string, unknown>;
  const name = typeof l.name === 'string' ? l.name.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 200) : '';
  if (!name) return null;
  const num = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < max ? v : null);
  return {
    name,
    done: Math.min(1, num(l.done, 1.0001) ?? 0),
    spent: Math.round(num(l.spent, 864_000) ?? 0),
    calculating: l.calculating === true,
    left: l.calculating === true ? null : ((n: number | null) => (n === null ? null : Math.round(n)))(num(l.left, 864_000)),
    rate: ((n: number | null) => (n && n > 0 ? Math.round(n) : null))(num(l.rate, 1e12)),
  };
}

/** "31 MB/s", "1.2 GB/s". */
const speedWords = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB/s` : `${Math.max(1, Math.round(n / 1e6))} MB/s`);
/** "about 42 min", "about 40 s", "about 1 h 5 min". */
const leftWords = (s: number) => (s < 60 ? `about ${Math.max(1, Math.round(s))} s` : s < 3600 ? `about ${Math.round(s / 60)} min` : `about ${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`);

/** A load read this far that is still going is past its drive: what is left is setting it up (liveTail). */
export const SET_UP_SHARE = 0.95;

/** What a live estimate says after the model's name (on either PC): the time left and the speed, or that it is working it out. */
function liveTail(l: LiveLoad): string {
  const pct = Math.round(l.done * 100);
  if (l.calculating) return `working out how long: about a minute${pct > 0 ? ` (${pct}% read)` : ''}`;
  // The file is (nearly) all read but it is not ready: llama.cpp is setting it out in memory and on the graphics card,
  // which takes minutes for a big model. Not the drive (seen 23 Dec 2026: "97% read; a busy or slow drive" for 2.5 min).
  if (l.left === null && l.done >= SET_UP_SHARE) return `${leftWords(l.spent).replace(/^about /, '')} so far: the file is read (${pct}%), and the model is being set up in memory and on the graphics card, which can take a few minutes for a big one`;
  if (l.left === null) return `${leftWords(l.spent).replace(/^about /, '')} so far${pct > 0 ? `, ${pct}% read` : ''}; a busy or slow drive takes longer`;
  return `${leftWords(l.left)} left${l.rate ? `, reading at ${speedWords(l.rate)}` : ''}`;
}

/** The asking PC's chat status: 'Loading X on "Worker PC": about 42 min left, reading at 31 MB/s'. */
export const liveLoadWords = (pc: string, l: LiveLoad): string => `Loading ${l.name} on "${pc}": ${liveTail(l)}.`;

/** The loading PC's own status text, sent with the `load` (an older asking PC shows only this): "Loading X: about 42 min left, ...". */
export const liveLoadText = (l: LiveLoad): string => `Loading ${l.name}: ${liveTail(l)}.`;

/** How long the asking PC waits out a silence while that load runs: twice what is left and two minutes, or 30 minutes not known. */
export const liveLoadPatienceMs = (l: LiveLoad): number => (l.left === null ? 30 * 60_000 : 2 * l.left * 1000 + 2 * 60_000);
