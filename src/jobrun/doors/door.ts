// What a door of the network door is given (src/jobrun/node.ts workerRoute): the sealed request, already opened and
// checked there, and the node's own state and helpers. Types only: nothing here runs.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type * as share from '../../share.ts';
import type { NodeSide } from '../node.ts';

/** One request at a door, after every check of workerRoute: the link is known, the seal opened, the guest pass checked. */
export interface DoorCall {
  req: IncomingMessage;
  res: ServerResponse;
  /** The door's path. */
  p: string;
  /** The address the request came from. */
  ip: string;
  /** The opened request. */
  body: Record<string, unknown>;
  /** The link that asked. */
  who: share.ShareState['paired'][number];
  /** That link's keys. */
  keys: Buffer;
  /** The id of this sealed request: a piece sent back is sealed under it. */
  sealId: string;
  guest: boolean;
  /** Whether this link may use model `id` here (a guest: only its pass's). */
  may: (id: string | null | undefined) => boolean;
  /** Set while this PC's owner uses it. */
  away: share.ShareState['away'];
  /** A piece of a file sent with the request (a put door: the backups' /worker/backups-put), opened. */
  piece?: Buffer;
  /** The request id of work asked at the run or draw door, when one was sent. */
  askedRid: string | null;
}

/** A door: answers the request on `c.res`. `n` is the node's side, read as it is at each use. */
export type Door = (c: DoorCall, n: NodeSide) => Promise<unknown>;
