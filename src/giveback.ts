// A PC's owner takes it back ("I need to use the pc", src/jobrun/giveway.ts): an app's compute job already running
// there (CPU or GPU) gets one minute to finish, then it is stopped and its app is told "owner_away". New jobs are refused
// at once by the doors. Tested in test/giveback.test.ts.
import { stopAnyJob } from './compute.ts';
import { stopAnyGpuJob } from './gpu.ts';

/** How long a running compute job may go on after its PC's owner took it back. */
export const GIVE_BACK_MS = 60_000;

export const OWNER_BACK = {
  code: 'owner_away',
  error: 'Its owner took this PC back (they pressed "I need to use the pc"): a running job gets one minute, then it is stopped.',
} as const;

/** Stops the compute jobs running here (CPU and GPU) for the owner. Which kinds were stopped. */
export function stopForOwner(): ('cpu' | 'gpu')[] {
  const out: ('cpu' | 'gpu')[] = [];
  if (stopAnyJob({ ...OWNER_BACK })) out.push('cpu');
  if (stopAnyGpuJob({ ...OWNER_BACK })) out.push('gpu');
  return out;
}

let timer: ReturnType<typeof setTimeout> | null = null;
let watch: ReturnType<typeof setInterval> | null = null;
/** How often a running countdown checks the owner is still away. */
export const AWAY_CHECK_MS = 1000;

/**
 * Starts the minute's countdown (once: pressing again does not restart it). When it ends and `stillAway()` is still
 * true, the jobs running here are stopped and `told` hears which. Once `stillAway()` is false (the PC started again,
 * or sharing turned off) the countdown ends, so a later press starts a whole new minute.
 */
export function startGiveBack(stillAway: () => boolean, told?: (stopped: ('cpu' | 'gpu')[]) => void, ms = GIVE_BACK_MS): void {
  if (timer) return;
  timer = setTimeout(() => {
    cancelGiveBack();
    if (!stillAway()) return;
    const stopped = stopForOwner();
    if (stopped.length) told?.(stopped);
  }, ms);
  timer.unref?.();
  watch = setInterval(() => { if (!stillAway()) cancelGiveBack(); }, AWAY_CHECK_MS);
  watch.unref?.();
}

/** The PC was started again before the minute was up: no job is stopped. */
export function cancelGiveBack(): void {
  if (timer) clearTimeout(timer);
  if (watch) clearInterval(watch);
  timer = null;
  watch = null;
}

/** Whether a countdown is running now. */
export const giveBackPending = () => timer !== null;
