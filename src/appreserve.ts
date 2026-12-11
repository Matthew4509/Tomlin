// Reserving a PC for an app (PLAN-2026-12-11-APP-API-COMPUTE.md item 4, G3): POST /app/v1/pcs/reserve holds a PC for
// one app key's compute jobs, and /pcs/release lets it go. While it is held, another key's compute job is refused there.
// It ends by itself after its minutes (at most a day), when its key is paused or removed, or when that PC's owner wants
// it back. Kept in memory on the PC the app asks: a restart lets every PC go. Plain parts, tested in test/appcompute.test.ts.

export const RESERVE_MAX_MINUTES = 24 * 60;
export const RESERVE_DEFAULT_MINUTES = 60;

export interface Reservation { key: string; until: number; since: number }

export class Reservations {
  private held = new Map<string, Reservation>();
  private now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** The minutes asked, checked: a whole number from 1 to a day; left out, an hour. Null when it is not one. */
  static minutes(v: unknown): number | null {
    if (v === undefined || v === null) return RESERVE_DEFAULT_MINUTES;
    return Number.isInteger(v) && (v as number) >= 1 && (v as number) <= RESERVE_MAX_MINUTES ? (v as number) : null;
  }

  /**
   * Who holds `pc` now: a key id, or null. A hold whose time is up, or whose key `keyOk` no longer passes (paused or
   * removed), is let go here.
   */
  holder(pc: string, keyOk: (key: string) => boolean): Reservation | null {
    const r = this.held.get(pc);
    if (!r) return null;
    if (r.until <= this.now() || !keyOk(r.key)) {
      this.held.delete(pc);
      return null;
    }
    return r;
  }

  /** Holds `pc` for `key` for `minutes` (again, to make it longer). Refused (the holder) when another key holds it. */
  reserve(pc: string, key: string, minutes: number, keyOk: (key: string) => boolean): { ok: Reservation } | { heldBy: Reservation } {
    const was = this.holder(pc, keyOk);
    if (was && was.key !== key) return { heldBy: was };
    const r = { key, since: was?.since ?? this.now(), until: this.now() + minutes * 60_000 };
    this.held.set(pc, r);
    return { ok: r };
  }

  /** Lets `pc` go when `key` holds it. True when it did. */
  release(pc: string, key: string): boolean {
    if (this.held.get(pc)?.key !== key) return false;
    this.held.delete(pc);
    return true;
  }

  /** Lets `pc` go whoever holds it (its owner wants it back). */
  drop(pc: string): void {
    this.held.delete(pc);
  }
}
