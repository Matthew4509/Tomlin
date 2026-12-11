// How many workgroups the next dispatch of an app's GPU job gets (src/gpu.ts): each dispatch is sized to take about
// TARGET_MS, so none comes near the Windows graphics reset (TDR, about 2 s). Plain, so the GPU worker and the tests share it.

/** What each dispatch is sized to take. */
export const TARGET_MS = 150;
/** The first dispatch: small, so a heavy shader shows itself before it can run long. */
export const FIRST_COUNT = 64;
/** WebGPU's own limit on workgroups in one dimension of one dispatch. */
export const MAX_COUNT = 65535;
/** A dispatch never grows more than this many times over the last one (a first timing can be all start-up). */
export const GROWTH = 8;
/** A dispatch that took longer than this stops the job: the next could reach the reset. */
export const DISPATCH_LIMIT_MS = 1500;

/** The workgroups the next dispatch gets, from the last one's count and time, with `left` still to run. */
export function nextCount(last: number, ms: number, left: number, max = MAX_COUNT): number {
  if (left <= 0) return 0;
  const rate = last / Math.max(ms, 0.5);
  const want = Math.floor(rate * TARGET_MS);
  return Math.max(1, Math.min(left, max, last * GROWTH, want));
}
