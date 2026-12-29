// Reserving a PC for an app (PLAN-2026-12-11-APP-API-COMPUTE.md item 4, G3): POST /app/v1/pcs/reserve holds a PC for
// one app key's compute jobs, and /pcs/release lets it go. While it is held, another key's compute job is refused there.
// It ends by itself after its minutes (at most a day), when its key is paused or removed, or when that PC's owner wants
// it back. Kept in memory on the PC the app asks: a restart lets every PC go. Plain parts, tested in test/appcompute.test.ts.
//
// 2.4.2: a hold for the app's own work ("outside": the app runs it, not TOMLIN, tick "outside"). TOMLIN cannot stop work
// it did not start, so when that PC is wanted (its owner's "Send now", or a chat of TOMLIN's that needs that PC) the app
// is told on GET /app/v1/events, with the same minute the lock screen gives: save by ASK_FORCE_MS - ASK_WRAP_MS, gone
// at ASK_FORCE_MS. At the minute's end the hold ends whatever the app did, and TOMLIN goes ahead. While it holds a PC an
// app may say what it uses there (POST /pcs/using), so "TOMLIN is using" and the logs tell the whole story.
import { ASK_FORCE_MS, ASK_WRAP_MS } from './share.ts';

export const RESERVE_MAX_MINUTES = 24 * 60;
export const RESERVE_DEFAULT_MINUTES = 60;
/** A use report older than this is not shown (an app sends one every 10 s or so while it works). */
export const USE_FRESH_MS = 30_000;
/** The longest "what" an app may say it runs. */
export const USE_WHAT_MAX = 60;

/** Why a PC is wanted back: its owner at it, or a chat of TOMLIN's that needs it. */
export type WantReason = 'owner' | 'chat';
/** Why a hold ended. */
export type EndWhy = 'released' | 'time' | 'key' | 'owner' | 'wanted';

/** What an app says it is using on a PC it holds. */
export interface AppUse { cpu: number | null; gpu: number | null; vramMb: number | null; what: string; at: number }

export interface Reservation {
  key: string;
  until: number;
  since: number;
  /** The app's own work, not TOMLIN's compute (2.4.2). */
  outside?: boolean;
  /** Wanted back since `at` (its minute counts from then), and why. */
  wanted?: { at: number; reason: WantReason; why: string };
  /** The app's last report of what it uses there. */
  use?: AppUse;
}

/** When a wanted hold's app should have saved its work, and when the hold ends: the lock screen's 55 and 60 seconds. */
export const wantTimes = (at: number) => ({ saveBy: at + ASK_FORCE_MS - ASK_WRAP_MS, stopAt: at + ASK_FORCE_MS });

/** A use report from an app's body, checked: percents 0 to 100, card memory in whole MB, a short line. Null when it is not one. */
export function cleanUse(b: Record<string, unknown>, now: number): AppUse | { error: string } {
  const pct = (v: unknown, name: string) => (v === undefined || v === null ? null : Number.isFinite(v) && (v as number) >= 0 && (v as number) <= 100 ? Math.round(v as number) : { error: `"${name}": a percent from 0 to 100, or null.` });
  const cpu = pct(b.cpu, 'cpu');
  if (cpu !== null && typeof cpu === 'object') return cpu;
  const gpu = pct(b.gpu, 'gpu');
  if (gpu !== null && typeof gpu === 'object') return gpu;
  const mb = b.vramMb;
  if (mb !== undefined && mb !== null && !(Number.isInteger(mb) && (mb as number) >= 0 && (mb as number) <= 1 << 20)) return { error: '"vramMb": whole megabytes of graphics-card memory, or null.' };
  const what = typeof b.what === 'string' ? b.what.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, USE_WHAT_MAX) : '';
  if (cpu === null && gpu === null && (mb === undefined || mb === null)) return { error: 'Say at least one of "cpu", "gpu" or "vramMb".' };
  return { cpu, gpu, vramMb: (mb as number | undefined) ?? null, what, at: now };
}

export class Reservations {
  private held = new Map<string, Reservation>();
  private now: () => number;
  /** Told each time a hold ends, with why (the events stream and the log). */
  onEnd: (pc: string, r: Reservation, why: EndWhy) => void = () => undefined;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** The minutes asked, checked: a whole number from 1 to a day; left out, an hour. Null when it is not one. */
  static minutes(v: unknown): number | null {
    if (v === undefined || v === null) return RESERVE_DEFAULT_MINUTES;
    return Number.isInteger(v) && (v as number) >= 1 && (v as number) <= RESERVE_MAX_MINUTES ? (v as number) : null;
  }

  private end(pc: string, why: EndWhy): void {
    const r = this.held.get(pc);
    if (!r) return;
    this.held.delete(pc);
    this.onEnd(pc, r, why);
  }

  /**
   * Who holds `pc` now: a key id, or null. A hold whose time is up, whose key `keyOk` no longer passes (paused or
   * removed), or that was wanted back and whose minute is over, is let go here.
   */
  holder(pc: string, keyOk: (key: string) => boolean): Reservation | null {
    const r = this.held.get(pc);
    if (!r) return null;
    const why: EndWhy | null = r.wanted && this.now() >= wantTimes(r.wanted.at).stopAt ? (r.wanted.reason === 'owner' ? 'owner' : 'wanted') : r.until <= this.now() ? 'time' : !keyOk(r.key) ? 'key' : null;
    if (why) {
      this.end(pc, why);
      return null;
    }
    return r;
  }

  /** Every PC held now, after letting go those that ended. */
  all(keyOk: (key: string) => boolean): Map<string, Reservation> {
    for (const pc of [...this.held.keys()]) this.holder(pc, keyOk);
    return new Map(this.held);
  }

  /**
   * Holds `pc` for `key` for `minutes` (again, to make it longer). Refused (the holder) when another key holds it. A hold
   * wanted back is not made longer: it ends with its minute.
   */
  reserve(pc: string, key: string, minutes: number, keyOk: (key: string) => boolean, outside = false): { ok: Reservation } | { heldBy: Reservation } {
    const was = this.holder(pc, keyOk);
    if (was && was.key !== key) return { heldBy: was };
    if (was?.wanted) return { ok: was };
    const r: Reservation = { key, since: was?.since ?? this.now(), until: this.now() + minutes * 60_000, ...(outside || was?.outside ? { outside: true } : {}), ...(was?.use ? { use: was.use } : {}) };
    this.held.set(pc, r);
    return { ok: r };
  }

  /** Lets `pc` go when `key` holds it. True when it did. */
  release(pc: string, key: string): boolean {
    if (this.held.get(pc)?.key !== key) return false;
    this.end(pc, 'released');
    return true;
  }

  /** Lets `pc` go whoever holds it (its owner wants it back). */
  drop(pc: string, why: EndWhy = 'owner'): void {
    this.end(pc, why);
  }

  /**
   * `pc` is wanted back from an outside hold: its minute starts at `at` (now, or when its owner pressed). The first want
   * stands (a second does not give the app longer). Null when no outside hold is there; else the hold and whether this
   * want is new.
   */
  want(pc: string, reason: WantReason, why: string, keyOk: (key: string) => boolean, at = this.now()): { r: Reservation; fresh: boolean } | null {
    const r = this.holder(pc, keyOk);
    if (!r?.outside) return null;
    if (r.wanted) return { r, fresh: false };
    r.wanted = { at: Math.min(at, this.now()), reason, why };
    return { r, fresh: true };
  }

  /** A chat's want withdrawn (it was stopped before the minute ended): the hold goes on. An owner's want is never withdrawn. */
  unwant(pc: string): Reservation | null {
    const r = this.held.get(pc);
    if (!r?.wanted || r.wanted.reason !== 'chat') return null;
    delete r.wanted;
    return r;
  }

  /** What `key` says it uses on `pc`. False when it does not hold `pc`. */
  use(pc: string, key: string, u: AppUse, keyOk: (key: string) => boolean): boolean {
    const r = this.holder(pc, keyOk);
    if (r?.key !== key) return false;
    r.use = u;
    return true;
  }

  /** The use reports still fresh, by PC. */
  uses(keyOk: (key: string) => boolean): { pc: string; key: string; use: AppUse }[] {
    const now = this.now();
    return [...this.all(keyOk)].filter(([, r]) => r.use && now - r.use.at < USE_FRESH_MS).map(([pc, r]) => ({ pc, key: r.key, use: r.use! }));
  }
}

/**
 * TOMLIN's own work waits for a PC wanted back: until the hold is gone (the app let it go, or its minute ended), saying
 * every 5 s how long is left. 'given' when the app let it go in time, 'time' when the minute ran out. Stopped: throws.
 */
export async function giveBackWait(o: { stillHeld: () => boolean; stopAt: number; signal: AbortSignal; say: (secondsLeft: number) => void; now?: () => number; pause?: (ms: number) => Promise<void> }): Promise<'given' | 'time'> {
  const now = o.now ?? Date.now;
  const pause = o.pause ?? (ms => new Promise<void>(done => setTimeout(done, ms)));
  let said = -Infinity;
  while (o.stillHeld()) {
    if (o.signal.aborted) throw new Error('Stopped.');
    if (now() - said >= 5000) {
      said = now();
      o.say(Math.max(0, Math.ceil((o.stopAt - now()) / 1000)));
    }
    await pause(250);
  }
  return now() >= o.stopAt ? 'time' : 'given';
}
