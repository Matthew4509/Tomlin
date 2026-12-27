// What this PC asked of a linked PC is carried on when that PC went off part way (a power cut, a restart, sleep) and
// came back: the transfer waits, asks its hello at a gentle pace, and when it answers again asks afresh and goes on from
// where that PC is. The asks still going are kept in a small file, so a restart of this PC picks them up too.
import type { Transfer, TransferRun, Wire } from '../carry.ts';

/** How long a transfer waits for its PC to come back before it is given up. */
export const BACK_LIMIT_MS = 24 * 3600_000;
/** How often the PC that went off is asked whether it is back. */
export const BACK_EVERY_MS = 20_000;

/** The kinds carried on: each asks that PC what it has first, so asking again goes on from there. */
export const CARRIED = ['copy', 'send', 'move', 'fetch', 'runner'] as const;
export type CarriedKind = (typeof CARRIED)[number];

/** Whether a request failed because that PC could not be reached at all (src/jobrun/copies.ts wireFor), not because it refused. */
export const unreached = (e: unknown): boolean => (e as { unreached?: unknown } | null)?.unreached === true;

/** Faults that mean the request never left this PC: nobody took the connection (that PC off, asleep, or not on the network). */
const NEVER_SENT = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'EHOSTDOWN', 'UND_ERR_CONNECT_TIMEOUT']);

/**
 * Whether a fetch failed before the request could reach that PC (its connection was refused or never made), so asking
 * again cannot do anything twice there: a delete asked once only (round 2 F8) may still be tried again after it.
 */
export function neverSent(e: unknown): boolean {
  for (let x = e as { code?: unknown; cause?: unknown; errors?: unknown } | null, i = 0; x && i < 4; x = x.cause as typeof x, i++) {
    if (typeof x.code === 'string' && NEVER_SENT.has(x.code)) return true;
    // A host with two addresses (IPv4 and IPv6) that both refused: an AggregateError of them.
    if (Array.isArray(x.errors) && x.errors.length && x.errors.every(y => neverSent(y))) return true;
  }
  return false;
}

/** That PC is off (or not on the network): what was asked never reached it. */
export const isOff = (e: unknown): boolean => (e as { off?: unknown } | null)?.off === true;

/** A wait that Stop ends at once. */
const nap = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
  const done = () => {
    clearTimeout(t);
    signal.removeEventListener('abort', done);
    resolve();
  };
  const t = setTimeout(done, ms);
  signal.addEventListener('abort', done, { once: true });
});

const span = (ms: number) => {
  const h = Math.round(ms / 3600_000);
  if (h >= 1) return `${h} hour${h === 1 ? '' : 's'}`;
  const m = Math.max(1, Math.round(ms / 60_000));
  return `${m} minute${m === 1 ? '' : 's'}`;
};

export interface Carried {
  pcName: string;
  /** What to run first; null for one picked up after this PC started again: that PC is waited for first, then asked afresh. */
  run: TransferRun | null;
  /** When the ask picked up after a restart was made: its wait counts from then. */
  since?: number;
  /** Whether that PC answers now; 'gone' when it is not linked any more. */
  answers: (signal: AbortSignal) => Promise<boolean | 'gone'>;
  /** That PC is back: everything is checked afresh. What to run now, or why it cannot go on (said as it is). */
  again: () => Promise<TransferRun | string>;
  limit?: number;
  every?: number;
  now?: () => number;
}

/**
 * A transfer's run, carried on over a lost link: when it fails because its PC could not be reached, it is shown as
 * waiting for that PC, the PC is asked every `every` ms, and when it answers the transfer is asked afresh and goes on.
 * Any other failure ends it as before. Stop ends the wait at once. After `limit` of waiting it is given up.
 */
export function carried(o: Carried): TransferRun {
  const limit = o.limit ?? BACK_LIMIT_MS;
  const every = o.every ?? BACK_EVERY_MS;
  const now = o.now ?? (() => Date.now());
  return async (progress, signal) => {
    let run = o.run;
    let since = o.since ?? now();
    for (;;) {
      if (run) {
        try {
          return await run(progress, signal);
        } catch (e) {
          if (signal.aborted || !unreached(e)) throw e;
        }
        since = now();
      }
      for (;;) {
        if (signal.aborted) throw new Error('Stopped.');
        const back = await o.answers(signal).catch(() => false);
        if (signal.aborted) throw new Error('Stopped.');
        if (back === 'gone') throw new Error(`"${o.pcName}" is not linked to this PC any more, so this was given up.`);
        if (back) break;
        const left = since + limit - now();
        if (left <= 0) throw new Error(`"${o.pcName}" did not come back within ${span(limit)}, so this was given up. Do it again when that PC is on: it carries on from what is there.`);
        progress({ away: true, wait: `waiting for ${o.pcName} to come back` });
        await nap(Math.min(every, left), signal);
      }
      progress({ away: false, wait: '' });
      // Off again before it could be asked: waited for again, on the same clock.
      const next = await o.again().catch(e => {
        if (signal.aborted || !unreached(e)) throw e;
        return null;
      });
      if (signal.aborted) throw new Error('Stopped.');
      run = null;
      if (next === null) {
        await nap(every, signal);
        continue;
      }
      if (typeof next === 'string') throw new Error(next);
      run = next;
    }
  };
}

/** What that PC is asked to download: a chat model from Hugging Face, or a picture model from TOMLIN's list. */
export type FetchAsk = { kind: string; id?: string; repo?: string; rev?: string; name?: string };

/**
 * Follows a download a linked PC makes itself until it ends there, asking how far it is every `every` ms. `again`: that
 * PC went off and came back, so it is asked how the download stands first; it is only asked to start it when it no
 * longer knows it (one in its list is refused when asked for twice). A PC that cannot be reached throws that (the
 * transfer then waits for it); another fault of one ask is passed over, as before.
 */
export async function followFetch(w: Wire, o: { ask: FetchAsk; what: string; pcName: string; progress: Parameters<TransferRun>[0]; signal: AbortSignal; again?: boolean; every?: number }): Promise<string> {
  const num = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
  const known = o.again ? (await w.ask('/worker/fetch-state', o.ask)).state !== 'none' : false;
  if (!known) await w.ask('/worker/fetch-start', o.ask);
  const stop = () => void w.ask('/worker/fetch-stop', o.ask).catch(() => undefined);
  o.signal.addEventListener('abort', stop, { once: true });
  try {
    for (;;) {
      if (o.signal.aborted) throw new Error('Stopped.');
      const s = await w.ask('/worker/fetch-state', o.ask).catch(e => {
        if (unreached(e)) throw e;
        return null;
      });
      if (s) {
        // In that PC's downloads list behind others: said, and followed until its turn comes.
        o.progress({ done: num(s.got), bytes: num(s.bytes), wait: s.state === 'waiting' ? `waiting its turn in ${o.pcName}'s downloads list` : '' });
        if (s.state === 'done') return `${o.what} is on "${o.pcName}" now, downloaded there. This PC can use it.`;
        if (s.state === 'failed') throw new Error(`"${o.pcName}": ${String(s.error || 'the download stopped there.')}`);
        if (s.state === 'stopped') throw new Error(`it was stopped on "${o.pcName}".`);
        if (s.state === 'none') throw new Error(`"${o.pcName}" is no longer downloading ${o.what} (it may have started again). Download it again.`);
      }
      await nap(o.every ?? 2000, o.signal);
    }
  } finally {
    // Left in place after Stop (it sends the stop to that PC); taken away when the download ended or its PC went off.
    if (!o.signal.aborted) o.signal.removeEventListener('abort', stop);
  }
}

/** One ask still going, as kept in the file: what was asked (the request's own plain values), of which PC, and when. */
export interface KeptAsk {
  id: string;
  kind: CarriedKind;
  what: string;
  pc: string;
  pcName: string;
  b: Record<string, string | number | boolean>;
  at: number;
}

/** The plain values of a request, as they are kept: text, numbers and yes/no only, each of a sensible length. */
export function plainAsk(b: Record<string, unknown>): KeptAsk['b'] {
  const out: KeptAsk['b'] = {};
  for (const [k, v] of Object.entries(b).slice(0, 20)) {
    if (typeof v === 'string' && v.length <= 600) out[k] = v;
    else if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) out[k] = v;
  }
  return out;
}

/** The kept asks as read from their file: anything that is not one is left out. */
export function cleanKept(v: unknown): KeptAsk[] {
  if (!Array.isArray(v)) return [];
  const out: KeptAsk[] = [];
  for (const x of v.slice(0, 200)) {
    if (!x || typeof x !== 'object') continue;
    const k = x as Record<string, unknown>;
    if (typeof k.id !== 'string' || !k.id || typeof k.pc !== 'string' || !k.pc || !(CARRIED as readonly unknown[]).includes(k.kind)) continue;
    if (typeof k.at !== 'number' || !Number.isFinite(k.at) || !k.b || typeof k.b !== 'object' || Array.isArray(k.b)) continue;
    out.push({ id: k.id.slice(0, 80), kind: k.kind as CarriedKind, what: String(k.what ?? '').slice(0, 200) || 'A model', pc: k.pc.slice(0, 200), pcName: String(k.pcName ?? '').slice(0, 200) || 'That PC', b: plainAsk(k.b as Record<string, unknown>), at: k.at });
  }
  return out;
}

/** The asks of the file that are still worth picking up at `now`, and the ones too old to (given up, said in the log). */
export function keptDue(list: KeptAsk[], now: number, limit = BACK_LIMIT_MS): { due: KeptAsk[]; old: KeptAsk[] } {
  return { due: list.filter(x => now - x.at <= limit), old: list.filter(x => now - x.at > limit) };
}

export type CarriedMeta = Pick<Transfer, 'kind' | 'what' | 'pc' | 'pcName'>;
