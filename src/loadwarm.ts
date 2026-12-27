// Cold and warm loads kept apart (L1). A model loaded once since the PC started is mostly still in Windows' (or Linux's)
// memory, and loads again in a fraction of the time: a big model on a linked PC took 470 s from its drive and 15.5 s again soon
// after (2 Dec 2026). With one time kept per model, each estimate was the other kind's: "about 22.8 s" before the 470 s
// cold load, "about 469.8 s" before the 15.5 s warm one. Now each finished load is kept as cold or warm, with when it
// ended, and the next estimate takes the kind it will be.
import { uptime } from 'node:os';

/** Keys beside `chat:<id>` in the saved load times (settings.json loadSeconds). */
export const COLD = '@cold';
export const WARM = '@warm';
/** When the last load of that model ended (ms since 1970): a load after it in the same boot is warm. */
export const AT = '@at';
/** How big that model's file was (bytes), so a load of a bigger one after it can be seen to push it out of memory. */
export const BYTES = '@bytes';

/** A model under this share of the PC's RAM stays in its memory between loads; a bigger one is pushed out as it loads. */
export const WARM_SHARE = 0.7;

/** When this PC started (ms since 1970). */
export const bootAt = (now = Date.now(), up = uptime()) => now - up * 1000;

/** Whether a load of model `key` ("chat:<id>") now would be warm: it loaded since the PC started, and fits its RAM. */
export function warmNow(timed: Record<string, number>, key: string, bytes: number, ram: number, boot = bootAt()): boolean {
  const at = timed[key + AT];
  if (!(typeof at === 'number' && at > boot && bytes > 0 && ram > 0 && bytes <= ram * WARM_SHARE)) return false;
  // Models loaded after it (their files read since) take the memory it was kept in: with them it no longer fits, so it
  // comes from the drive again (seen 23 Dec 2026: "about 24 s, mostly from memory" before a 200 s load, after a 90 GB
  // model was loaded in between). One whose size was not kept counts as the whole share: nothing is promised then.
  let since = 0;
  for (const [k, v] of Object.entries(timed)) {
    if (!k.endsWith(AT) || k === key + AT || typeof v !== 'number' || v <= at) continue;
    const other = timed[k.slice(0, -AT.length) + BYTES];
    since += typeof other === 'number' && other > 0 ? other : ram * WARM_SHARE;
  }
  return bytes + since <= ram * WARM_SHARE;
}

/**
 * Seconds to expect: the time of a load of the same kind when one is kept. Cold with none kept: the plain time kept
 * from before this split only when it is no faster than the drive could be (`guess`, the file over a usual read speed),
 * else the guess. Warm with none kept: the plain time, else a tenth of the guess.
 */
export function expectFor(timed: Record<string, number>, key: string, warm: boolean, guess: number): number {
  const same = timed[key + (warm ? WARM : COLD)];
  if (same > 0) return same;
  const plain = timed[key];
  if (warm) return plain > 0 ? plain : Math.max(5, Math.round(guess / 10));
  return plain > 0 ? Math.max(plain, guess) : guess;
}

/** What to save for a finished load of `key`: its time, its kind's time, when it ended, and its file's size. */
export function keepLoad(key: string, seconds: number, warm: boolean, now = Date.now(), bytes = 0): Record<string, number> {
  return { [key]: seconds, [key + (warm ? WARM : COLD)]: seconds, [key + AT]: now, ...(bytes > 0 ? { [key + BYTES]: bytes } : {}) };
}

/** "from its drive" / "mostly from memory: it loaded since the PC started", for the words beside an estimate. */
export const kindWords = (warm: boolean) => (warm ? 'mostly from memory: it loaded since the PC started' : 'from its drive');
