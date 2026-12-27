// A Linux node's side of the RAM checks (src/ramwatch.ts, src/ramtest.ts): the kernel's memory errors in its log at the
// start and after a copy sent here failed its check, the RAM test the admin PC asks for, and that test stopped when
// work comes in. Hooked up by startNode (src/jobrun/node.ts); the door is src/jobrun/doors/ramtest.ts.
import { log } from '../log.ts';
import { RamTester } from '../ramtest.ts';
import { ramWatchLineNow } from '../ramwatch.ts';

let tester: RamTester | null = null;
let lastWatch = 0;
/** When a linked PC last asked for part of a copy (to or from here): a stream into memory goes on between its pieces. */
let carryAt = 0;

/** Copies sent here are counted as going on for this long after their last piece. */
export const CARRY_QUIET_MS = 120_000;

/** The doors that bring work or a copy here: a RAM test running is stopped by them at once. */
const WORK_DOORS = new Set(['/worker/run', '/worker/draw', '/worker/load', '/worker/video-make', '/worker/carry-offer', '/worker/carry-put', '/worker/tune-start', '/worker/max-open', '/worker/cluster-test', '/worker/compute', '/worker/gpu-compute']);

/** The node's tester, once startNode has given it what it needs. */
export const ramTester = (): RamTester | null => tester;

/**
 * Hooked up at the node's start: `busy` says why the PC may not be tested now (its work, a load, a speed test), or null.
 * Its memory errors are logged once settled after the start, on Linux only.
 */
export function hookRam(o: { busy: () => Promise<string | null> | string | null; linux: boolean; firstMs?: number }): void {
  if (!o.linux) return;
  tester = new RamTester({
    busy: async () => (Date.now() - carryAt < CARRY_QUIET_MS ? 'a copy is going to or from this PC' : await o.busy()),
    say: (warn, text) => (warn ? log.warn('memory', text) : log.info('memory', text)),
  });
  setTimeout(() => ramWatchSoon('at the start'), o.firstMs ?? 60_000).unref();
}

/** The kernel's memory errors in the log now, at most once a minute (several files of one copy can fail together). */
export function ramWatchSoon(why: string): void {
  if (!tester || Date.now() - lastWatch < 60_000) return;
  lastWatch = Date.now();
  void ramWatchLineNow(why).then(l => {
    if (l) (l.warn ? log.warn('memory', l.text) : log.info('memory', l.text));
  });
}

/** Each sealed request at the network door, by its path: work stops a RAM test; a failed copy check reads the kernel's log. */
export function ramSeen(p: string): void {
  if (!tester) return;
  if (p.startsWith('/worker/carry-')) carryAt = Date.now();
  if (WORK_DOORS.has(p)) tester.stop('work came in from a linked PC');
  // Asked only after a copy sent here failed its check (src/carry.ts verifySent's onBad).
  if (p === '/worker/carry-aside') ramWatchSoon('after a copy sent here failed its check');
}
