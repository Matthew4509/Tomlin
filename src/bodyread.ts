// Reading a request body with a size limit. A body over the limit is read to its end and thrown away, not abandoned: a
// server that stops reading and answers 413 leaves the sender (and the next request on its kept connection) waiting for ever
// (the API fuzzer: a 3 MB body to a 4 KB door, then the same again, hung 30 s). Past DRAIN_MAX the connection is cut.
import type { IncomingMessage } from 'node:http';

export class TooLarge extends Error {}

const DRAIN_MAX = 256 << 20;

export async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  // A length said past what is ever read (the limit and DRAIN_MAX) is refused at once: waiting for the body held a request
  // saying 1 TB until the slow-body guard ended it (API test c15), and such a body is cut part way anyway. A length over
  // the limit but within it is read and dropped first, below, as a chunked one is: answered before its body was read,
  // a client sending 30 MB got a reset instead of the 413 and its words (test/break-server.test.ts).
  if (Number(req.headers['content-length']) > limit + DRAIN_MAX) {
    void dropBody(req);
    throw new TooLarge('too large');
  }
  const chunks: Buffer[] = [];
  let size = 0;
  let over = false;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (over) {
      if (size > limit + DRAIN_MAX) {
        req.destroy();
        throw new TooLarge('too large');
      }
      continue;
    }
    if (size > limit) {
      over = true;
      chunks.length = 0;
      continue;
    }
    chunks.push(c as Buffer);
  }
  if (over) throw new TooLarge('too large');
  return Buffer.concat(chunks);
}

/**
 * Reads a body to its end and drops it, for a refusal made before the body was read: answered while the sender is still
 * sending, the connection was reset and the sender saw a broken connection instead of the words (stress test HTTP-S8,
 * 5 Dec 2026). Past `max` bytes the connection is cut (false). Never throws.
 */
export async function dropBody(req: IncomingMessage, max = DRAIN_MAX): Promise<boolean> {
  let size = 0;
  try {
    for await (const c of req) {
      size += (c as Buffer).length;
      if (size > max) {
        req.destroy();
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}
