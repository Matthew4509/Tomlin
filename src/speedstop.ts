// The speed test running now (one at a time on the whole server, src/server/team.ts speedTest): its controller, so
// the test window's Stop (POST /api/speed/stop) can end it. Aborting it ends what the test started under it: the
// model load it asked for, the example prompt (here or on a linked PC), and the model it loaded is let go again.

let running: AbortController | null = null;

/** Holds `ac` as the speed test now; the function it gives lets it go again (only if it is still the one held). */
export function holdSpeedTest(ac: AbortController): () => void {
  running = ac;
  return () => {
    if (running === ac) running = null;
  };
}

/** Stops the speed test running now. False when none runs (or it is stopping already). */
export function stopSpeedTest(): boolean {
  if (!running || running.signal.aborted) return false;
  running.abort();
  return true;
}

/** True while a speed test is held and not stopped. */
export const speedTestRunning = (): boolean => !!running && !running.signal.aborted;
