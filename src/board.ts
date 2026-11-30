// The Production board (public/board.js): one project's cast, the PCs that draw for it and its line of waiting
// pictures, with when each PC should finish, and Share out, which puts each waiting character on the artist whose PC
// ends it soonest. Pure: built from the queue's items, the project's cards and the artists; tested in
// test/board.test.ts. The server (src/server/board.ts) reads those and applies a move through the queue.

import type { QItem } from './queue.ts';

/** An artist the board can give work to: who, the PC (lane) their pictures are drawn on, and their model. */
export interface BoardArtist {
  id: string;
  name: string;
  lane: string;
  laneName: string;
  /** The model id without its PC ("flux2-klein-4b"), so the same model on two PCs counts as one look. */
  model: string;
  modelName: string;
}

/** The pictures a time is measured from: the latest this many drawn on a PC. */
export const TIMED_MOST = 20;

const secondsOf = (it: QItem): number | null => {
  if (!it.started || !it.ended) return null;
  const s = (Date.parse(it.ended) - Date.parse(it.started)) / 1000;
  return Number.isFinite(s) && s > 0 ? s : null;
};

/**
 * How long a picture takes on each PC (seconds, the middle of its latest TIMED_MOST drawn), from every project's
 * pictures: the board's guesses come from what each PC has really done, not from its card's size.
 */
export function secondsPerLane(items: QItem[]): Record<string, number> {
  const by = new Map<string, number[]>();
  for (const it of items) {
    if (it.kind !== 'picture' || it.state !== 'done' || !it.lanes?.[0]) continue;
    const s = secondsOf(it);
    if (s === null) continue;
    const list = by.get(it.lanes[0]) ?? [];
    list.push(s);
    by.set(it.lanes[0], list);
  }
  const out: Record<string, number> = {};
  for (const [lane, all] of by) {
    const last = all.slice(-TIMED_MOST).sort((a, b) => a - b);
    out[lane] = Math.round(last[Math.floor(last.length / 2)]);
  }
  return out;
}

/** A character's (or location's) pictures in the line: its key is "kind:name". */
export const cardKey = (c: { kind: string; name: string }) => `${c.kind}:${c.name}`;

export interface LineGroup {
  card: { kind: string; name: string };
  /** The artist its waiting pictures are for ('' = the first artist on the team). */
  as: string;
  waiting: string[];
  running: string | null;
}

/**
 * The project's line, by card and artist: the pictures waiting or drawing now, in the queue's order. Pictures with no
 * card are left out: the board is about the cast.
 */
export function lineOf(items: QItem[], project: string): LineGroup[] {
  const out: LineGroup[] = [];
  for (const it of items) {
    if (it.project !== project || it.kind !== 'picture' || !it.card || (it.state !== 'waiting' && it.state !== 'running')) continue;
    const as = it.as ?? '';
    let g = out.find(x => cardKey(x.card) === cardKey(it.card!) && x.as === as);
    if (!g) out.push((g = { card: { kind: it.card.kind, name: it.card.name }, as, waiting: [], running: null }));
    if (it.state === 'running') g.running = it.id;
    else g.waiting.push(it.id);
  }
  return out;
}

/** The artists (and so the models) a card's drawn pictures in this project came from, oldest first. */
export function drawnBy(items: QItem[], project: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const it of items) {
    if (it.project !== project || it.kind !== 'picture' || !it.card || it.state !== 'done') continue;
    const k = cardKey(it.card);
    const list = out.get(k) ?? [];
    if (!list.includes(it.as ?? '')) list.push(it.as ?? '');
    out.set(k, list);
  }
  return out;
}

/** The model most of the cast's pictures were drawn with, or '' when none is drawn yet. */
export function castModel(items: QItem[], project: string, artists: BoardArtist[]): string {
  const count = new Map<string, number>();
  for (const it of items) {
    if (it.project !== project || it.kind !== 'picture' || !it.card || (it.state !== 'done' && it.state !== 'running' && it.state !== 'waiting')) continue;
    const m = artists.find(a => a.id === (it.as ?? ''))?.model;
    if (m) count.set(m, (count.get(m) ?? 0) + 1);
  }
  let best = '';
  for (const [m, n] of count) if (!best || n > (count.get(best) ?? 0)) best = m;
  return best;
}

/**
 * When each PC is free, in seconds from now: what is drawing there now (its time left, or a whole picture's time when
 * not known), then everything waiting for it, other projects' work too. Lanes with no time measured count each picture
 * as `unknown` seconds.
 */
export function laneLoad(items: QItem[], laneOfItem: (it: QItem) => string | null, secs: Record<string, number>, left: (it: QItem) => number | null, unknown: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const it of items) {
    if (it.state !== 'waiting' && it.state !== 'running') continue;
    const lane = laneOfItem(it);
    if (!lane) continue;
    const per = secs[lane] ?? unknown;
    out[lane] = (out[lane] ?? 0) + (it.state === 'running' ? left(it) ?? per : per);
  }
  return out;
}

export interface ShareMove {
  card: { kind: string; name: string };
  from: string;
  to: string;
  ids: string[];
}

/**
 * Share out: each card's waiting pictures go, all together, to the artist whose PC ends them soonest (the PC's load,
 * plus these pictures at its measured time). The biggest groups are placed first. A card keeps one model: once some
 * of its pictures are drawn (or drawing), only artists with that model are offered; with `oneModel`, a card with
 * none drawn yet keeps to the cast's model too (when the cast has one). A PC with no time measured is used only when
 * no PC with a time can take the card. An artist on a PC that is off is never picked. Returns only the cards that move.
 */
export function shareOut(o: {
  groups: LineGroup[];
  artists: BoardArtist[];
  /** The lanes that can take work now (on and not lent to their owner). */
  open: Set<string>;
  load: Record<string, number>;
  secs: Record<string, number>;
  /** The model each card has been drawn with already (by card key), if any. */
  modelOf: Map<string, string>;
  castModel: string;
  oneModel: boolean;
  /** Seconds a picture counts for on a PC with no time measured (as laneLoad was given). */
  unknown: number;
}): ShareMove[] {
  const load = { ...o.load };
  const per = (lane: string) => o.secs[lane] ?? o.unknown;
  const artistOf = (id: string) => o.artists.find(a => a.id === id);
  // The groups' own pictures come off their PCs' loads first: they are what is being placed.
  for (const g of o.groups) {
    const a = artistOf(g.as);
    if (a && g.waiting.length) load[a.lane] = Math.max(0, (load[a.lane] ?? 0) - g.waiting.length * per(a.lane));
  }
  const moves: ShareMove[] = [];
  const order = [...o.groups].filter(g => g.waiting.length && !g.running).sort((a, b) => b.waiting.length - a.waiting.length);
  // A card drawing now keeps its waiting pictures where they are (they follow the one drawing, on one model).
  for (const g of o.groups.filter(x => x.running && x.waiting.length)) {
    const a = artistOf(g.as);
    if (a) load[a.lane] = (load[a.lane] ?? 0) + g.waiting.length * per(a.lane);
  }
  for (const g of order) {
    const k = cardKey(g.card);
    const need = o.modelOf.get(k) || (o.oneModel ? o.castModel : '');
    const fits = o.artists.filter(a => o.open.has(a.lane) && (!need || a.model === need));
    const timed = fits.filter(a => o.secs[a.lane] !== undefined);
    const pool = timed.length ? timed : fits;
    if (!pool.length) {
      const a = artistOf(g.as);
      if (a) load[a.lane] = (load[a.lane] ?? 0) + g.waiting.length * per(a.lane);
      continue;
    }
    const ends = (a: BoardArtist) => (load[a.lane] ?? 0) + g.waiting.length * per(a.lane);
    // Soonest end; on a tie the artist it is with already, so nothing moves for no gain.
    const best = pool.reduce((x, y) => (ends(y) < ends(x) || (ends(y) === ends(x) && y.id === g.as) ? y : x));
    load[best.lane] = ends(best);
    if (best.id !== g.as) moves.push({ card: g.card, from: g.as, to: best.id, ids: [...g.waiting] });
  }
  return moves;
}
