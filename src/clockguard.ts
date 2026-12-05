// The time that things are deleted by. A PC's clock can be days or a year ahead (a flat board battery, a wrong time
// zone, a hand-set date), and every cleanup that goes by age (the log's week, save points' 3 days, answers kept for
// linked PCs) would then delete everything at once, for good. So ages are judged by the clock only as far as the files
// say it can be right: never more than a day past the newest file time seen at the start (the log folder, written by
// every run), plus how long this run has really been going (a clock that cannot jump). A clock that is right loses
// nothing by this: the newest log time is minutes old. One that was wrong a moment ago deletes at most a day's worth.
// Tested in test/clockguard.test.ts and the STORE-S7 stress tests.

export const DAY_MS = 86_400_000;

let seenAt = Date.now();
let seenRun = performance.now();
let behind = false;

/**
 * The start's word on the time: `times` are file times written by earlier runs (the log folder's). The newest of them
 * that is not ahead of the clock is taken as the last time known to be right. Any more than a day ahead of the clock
 * says the clock is behind now (it was put back), so nothing is restamped (see clockBehind).
 */
export function witness(times: number[], now = Date.now()): void {
  const ok = times.filter(t => Number.isFinite(t) && t > 0);
  const past = ok.filter(t => t <= now + DAY_MS);
  behind = ok.length > past.length;
  seenAt = past.length ? Math.min(now, Math.max(...past)) : now;
  seenRun = performance.now();
}

/** For tests: the last time known to be right is `at` (as if this run had started then). */
export function seen(at: number): void {
  seenAt = at;
  seenRun = performance.now();
  behind = false;
}

/** The time to judge ages by: the clock, but never more than a day past the last time known to be right plus this run's own time. */
export function judgeNow(now = Date.now()): number {
  return Math.min(now, seenAt + (performance.now() - seenRun) + DAY_MS);
}

/** A file time more than a day past the time ages are judged by: written while the clock was ahead. */
export const isAhead = (t: number, now = Date.now()): boolean => t > judgeNow(now) + DAY_MS;

/** The start found files from earlier runs more than a day ahead of the clock: it may be the clock that is wrong now. */
export const clockBehind = (): boolean => behind;
