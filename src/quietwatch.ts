// A quiet-time watchdog for a runner's answer passed through to another program (src/server/panes.ts openAiChat), as
// src/engine.ts streamRound keeps for a chat: once bytes have come, STALL_MS of nothing ends it; before the first byte
// (a long prompt read, or a whole answer asked for without streaming), QUIET_START times that. A hung runner and a
// client that never gives up can then not keep the runner counted as answering for ever (stable review S7).
import { QUIET_START, stallDefault } from './engine.ts';

export interface QuietWatch {
  /** Bytes came: the quiet time starts again. Cheap: called for each chunk. */
  heard(): void;
  /** The seconds of quiet it was ended after (0 while it was not). */
  readonly stalled: number;
  stop(): void;
}

/** Calls `onStall` once when the answer has been quiet too long; `stallMs` defaults to the chat's own limit. */
export function quietWatch(onStall: (seconds: number) => void, stallMs = stallDefault(), clock: () => number = Date.now): QuietWatch {
  const t0 = clock();
  let lastAt = 0;
  let stalled = 0;
  const timer = setInterval(() => {
    if (stalled) return;
    const quiet = clock() - (lastAt || t0);
    if (quiet >= (lastAt ? stallMs : stallMs * QUIET_START)) {
      stalled = Math.max(1, Math.round(quiet / 1000));
      clearInterval(timer);
      onStall(stalled);
    }
  }, Math.max(20, Math.min(5000, Math.floor(stallMs / 4))));
  timer.unref?.();
  return {
    heard: () => {
      lastAt = clock();
    },
    get stalled() {
      return stalled;
    },
    stop: () => clearInterval(timer),
  };
}
