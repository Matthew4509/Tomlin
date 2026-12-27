// One chat model placement at a time (src/server/panes.ts connectChat), each turn given a limit: a turn stuck on a disk
// that does not answer (a failing USB drive's read) passes the line on after it, so later loads are not blocked for
// good, and its own caller is told it was given up (stable review S6).

/** How long one placement may hold the line before the next goes on: a normal one takes seconds. */
export const PLACE_CAP_MS = 5 * 60_000;

export class PlaceLine {
  private tail: Promise<unknown> = Promise.resolve();
  private readonly capMs: number;
  constructor(capMs = PLACE_CAP_MS) {
    this.capMs = capMs;
  }

  /**
   * Runs `turn` once the turns before it have ended or run out of time. `late()`, read inside it, says the line went
   * on without it: a turn that comes back after that must change nothing. With `gaveUp`, the caller is answered with
   * it at the limit (the turn itself is not stopped, and should look at `late()` before it starts anything).
   */
  run<T>(turn: (late: () => boolean) => Promise<T>, gaveUp?: () => T): Promise<T> {
    let late = false;
    let lateNow: (v: T) => void = () => undefined;
    const atLimit = new Promise<T>(res => (lateNow = res));
    const begun = this.tail.then(() => undefined);
    const mine = begun.then(() => turn(() => late));
    this.tail = begun.then(() => new Promise<void>(go => {
      const timer = setTimeout(() => {
        late = true;
        go();
        if (gaveUp) lateNow(gaveUp());
      }, this.capMs);
      timer.unref?.();
      const done = () => {
        clearTimeout(timer);
        go();
      };
      mine.then(done, done);
    }));
    return gaveUp ? Promise.race([mine, atLimit]) : mine;
  }
}
