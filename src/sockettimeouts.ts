// The local server's connections: Node closes an idle keep-alive connection after 5 s, and a client that sends its next
// request in that instant (a benchmark driver at the end of a long run) gets "fetch failed ... ECONNABORTED". The server
// now holds an idle one for a minute, longer than any client keeps one, and a slow reader is not cut off.
import type { IncomingMessage, Server } from 'node:http';
import type { Socket } from 'node:net';

/**
 * The most requests one connection carries before it is closed (a browser simply opens another): a client that asks
 * hundreds of times in one go and reads none of the replies made TOMLIN hold every reply in memory, about 370 MB for
 * ten such connections (stress test HTTP-S12, 5 Dec 2026). With this cap it holds a few at most.
 */
export const REQUESTS_PER_SOCKET = 32;

/**
 * Held half a minute past the 65 s the client is told (keepAliveTimeoutBuffer, Node 24.6 on), as the link door does: a
 * test client that sat 60 s on a local check sent its next request on a connection that was closed under it ("fetch
 * failed (UND_ERR_SOCKET)", overnight test 21 Dec 2026).
 */
export const KEEP_MS = 65_000;
export const KEEP_LONGER_MS = 30_000;
export function keepSocketsOpen(server: Pick<Server, 'keepAliveTimeout' | 'headersTimeout' | 'requestTimeout' | 'maxRequestsPerSocket'>): void {
  server.keepAliveTimeout = KEEP_MS;
  (server as { keepAliveTimeoutBuffer?: number }).keepAliveTimeoutBuffer = KEEP_LONGER_MS;
  // Must be above the two together, or Node closes a reused connection while it waits for the next request's headers.
  server.headersTimeout = KEEP_MS + KEEP_LONGER_MS + 10_000;
  // An upload or answer on a slow link is not cut by a whole-request limit (answers stream for many minutes).
  server.requestTimeout = 0;
  server.maxRequestsPerSocket = REQUESTS_PER_SOCKET;
}

/**
 * A node's door for linked PCs. The asking PC keeps a connection open between requests and uses it again; a request
 * sent just as this side closes an idle one is lost with no answer (stress test LINK-S1: 7 of 200 calls). Both sides
 * count the idle time from their own clock, and a busy asker counts late. So this side tells the asker a minute
 * (it stops using a connection a little before that) and itself holds the connection half a minute longer than it
 * said, where this Node can (keepAliveTimeoutBuffer, Node 24.6 on; an older one ignores it).
 */
export const LINK_KEEP_MS = 60_000;
export const LINK_KEEP_LONGER_MS = 30_000;
export function keepLinkSocketsOpen(server: Pick<Server, 'keepAliveTimeout' | 'headersTimeout'>): void {
  server.keepAliveTimeout = LINK_KEEP_MS;
  (server as { keepAliveTimeoutBuffer?: number }).keepAliveTimeoutBuffer = LINK_KEEP_LONGER_MS;
  // Above the two together, so a connection used again is never closed while its next request's headers come.
  server.headersTimeout = LINK_KEEP_MS + LINK_KEEP_LONGER_MS + 10_000;
}

/** How long a request body may go with less than SLOW_BODY_BYTES coming while the request waits for it. */
export const BODY_IDLE_MS = 30_000;
export const SLOW_BODY_BYTES = 1024;
/** How long a reply may wait with nothing of it taken by the client before the connection is closed. */
export const WRITE_IDLE_MS = 60_000;

/** A request's first path part only ("/api", "/preview"): the rest can name workspace files, and the log goes in reports. */
const routeOf = (url: string | undefined): string => `/${(url ?? '').split('?')[0].split('/')[1] ?? ''}`;

interface Watch {
  req: IncomingMessage | null;
  /** bytesRead at each tick, newest last (enough to look back BODY_IDLE_MS). */
  reads: number[];
  /** Bytes waiting to go out at the last tick, and when they last went down (or were none). */
  waiting: number;
  movedAt: number;
}

/**
 * No whole-request limit (answers stream for many minutes, an upload may be big), but a client that holds a connection
 * without moving is let go (stress tests HTTP-S11, S13, 5 Dec 2026): a request body that stalls, or comes a byte a
 * second, while the request is waiting for it (less than SLOW_BODY_BYTES in BODY_IDLE_MS); and a reply the client does
 * not take any of for WRITE_IDLE_MS (it never reads). A body TOMLIN itself has not read yet does not count against the
 * client, and a quiet answer (a model loading) has nothing waiting to go out, so neither is cut.
 */
export function cutSlowClients(server: Pick<Server, 'on'>, o: { bodyIdleMs?: number; slowBytes?: number; writeIdleMs?: number; tickMs?: number; say?: (line: string) => void } = {}): void {
  const bodyIdle = o.bodyIdleMs ?? BODY_IDLE_MS;
  const slowBytes = o.slowBytes ?? SLOW_BODY_BYTES;
  const writeIdle = o.writeIdleMs ?? WRITE_IDLE_MS;
  const tick = o.tickMs ?? 5000;
  const looks = Math.max(1, Math.ceil(bodyIdle / tick));
  const watched = new WeakMap<Socket, Watch>();
  server.on('connection', (sock: Socket) => {
    const w: Watch = { req: null, reads: [], waiting: 0, movedAt: Date.now() };
    watched.set(sock, w);
    sock.on('drain', () => { w.movedAt = Date.now(); });
    const timer = setInterval(() => {
      if (sock.destroyed) return clearInterval(timer);
      const now = Date.now();
      // The reply: bytes waiting to go out that the client has not taken any of for too long.
      const waiting = sock.writableLength;
      if (waiting === 0 || waiting < w.waiting) w.movedAt = now;
      w.waiting = waiting;
      // Each cut is said (none were, so a dropped request could not be told from one): why, and how long it had stood.
      if (waiting > 0 && now - w.movedAt >= writeIdle) return void (o.say?.(`Closed a connection whose reply was not taken for ${Math.round((now - w.movedAt) / 1000)} s (${waiting} bytes waiting, ${w.req?.method ?? '?'} ${routeOf(w.req?.url)}).`), sock.destroy());
      // The body: only while a request is waiting for it, with all that came already read.
      const req = w.req;
      w.reads.push(sock.bytesRead);
      if (w.reads.length > looks + 1) w.reads.shift();
      if (!req || req.complete || req.readableLength > 0) return void (w.reads = [sock.bytesRead]);
      if (w.reads.length > looks && sock.bytesRead - w.reads[0] < slowBytes) {
        o.say?.(`Closed a connection whose request body stalled (${sock.bytesRead - w.reads[0]} bytes in ${Math.round(bodyIdle / 1000)} s, ${req.method} ${routeOf(req.url)}).`);
        sock.destroy();
      }
    }, tick);
    timer.unref();
    sock.once('close', () => clearInterval(timer));
  });
  server.on('request', (req: IncomingMessage) => {
    const w = watched.get(req.socket);
    if (!w) return;
    w.req = req;
    w.reads = [req.socket.bytesRead];
  });
}
