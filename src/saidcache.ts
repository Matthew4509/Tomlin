// What a runner said about itself, kept by runner start (src/server/chat.ts toolsWhy asks llama-server /props): a
// known answer for good, a failure (no answer in time) only for a short while, so a runner that was busy for a moment is
// asked again soon, and one that is wedged is not waited on in every call of a turn (stable review S3, round 2 F5).

/** How long a failed ask is kept before the runner is asked again. */
export const FAIL_KEEP_MS = 60_000;

export class SaidCache {
  private readonly said = new Map<string, boolean>();
  private readonly failed = new Map<string, number>();
  private readonly keepMs: number;
  private readonly clock: () => number;
  constructor(keepMs = FAIL_KEEP_MS, clock: () => number = Date.now) {
    this.keepMs = keepMs;
    this.clock = clock;
  }
  /** The answer (true or false); null: asked lately and it failed, so not asked now; undefined: to be asked. */
  get(key: string): boolean | null | undefined {
    if (this.said.has(key)) return this.said.get(key);
    const at = this.failed.get(key);
    if (at === undefined) return undefined;
    if (this.clock() - at < this.keepMs) return null;
    this.failed.delete(key);
    return undefined;
  }
  set(key: string, v: boolean): void {
    this.failed.delete(key);
    this.said.set(key, v);
  }
  fail(key: string): void {
    this.failed.set(key, this.clock());
  }
}
