// A file on a shelf (a clip, a voice-over) sent to the page's player, whole or the part its Range header asks for. The
// file is read with stream.pipeline, so it is closed when the answer ends or the player goes away: with .pipe it stayed
// open until TOMLIN exited, so handles piled up (every tile asks with preload="metadata") and a deleted clip's disk
// space was not freed until a restart (pictures audit VID-02). Tested in test/rangesend.test.ts.
import { createReadStream, type ReadStream } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream';

/**
 * Sends `path` (`size` bytes) with `head`, as 206 with the part a "bytes=a-b" Range asks for, 416 for a part outside it,
 * else 200 with all of it. Gives back the file's stream (null when nothing is read), for tests.
 */
export function sendRanged(req: IncomingMessage, res: ServerResponse, path: string, size: number, head: Record<string, string>, plain: Record<string, string> = {}): ReadStream | null {
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
  let part: { start: number; end: number } | undefined;
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(size - 1, Number(range[2])) : size - 1;
    if (start > end || start >= size) {
      res.writeHead(416, { 'content-range': `bytes */${size}`, ...plain });
      res.end();
      return null;
    }
    part = { start, end };
    res.writeHead(206, { ...head, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
  } else res.writeHead(200, { ...head, 'content-length': size });
  const file = createReadStream(path, part);
  // A player gone away is not a fault: the file is closed, and nothing more is said.
  pipeline(file, res, () => undefined);
  return file;
}
