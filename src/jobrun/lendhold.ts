// A model counted as answering for a linked PC (src/jobrun/node.ts lending) is let go when its work ends, and at once
// when the work never started: a request asked twice at once (At once 2 or more) whose second copy only follows the
// first (src/outbox.ts start, N3) ran no work, so nothing else would ever let its count go, and "answering for a linked
// PC" held Shut down, updates, sleep and idle unload until a restart (round 2 F1).

/** What holds the count: src/jobrun/node.ts Counts. */
export interface Held {
  add(key: string): unknown;
  delete(key: string): unknown;
}

/**
 * Counts `key` in `held` while `run` starts the work. `run` says whether the work started: when it did, the work lets the
 * count go as it ends (its own finally); when it did not, or `run` threw before it could, the count goes here.
 */
export async function holdWhile(held: Held, key: string, run: () => Promise<boolean>): Promise<boolean> {
  held.add(key);
  let started = false;
  try {
    started = await run();
    return started;
  } finally {
    if (!started) held.delete(key);
  }
}
