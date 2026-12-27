// Doors of the network door for backup drives (Model storage, Backups): a linked admin PC makes one of this PC's drives
// a backup drive (or names it, or stops using it), backs up one of this PC's models to it, has this PC copy a model
// to it straight from another PC it was introduced to, sends one of its own models to it, and reads its text file. All
// with the owner's "Accept models from linked PCs" tick (as choosing a torrents folder or a drive for a model), never
// while someone here is using this PC (reading the text file excepted), never to a guest (refused before this). The
// work itself is src/server/backups.ts backupsDoor.
import * as carry from '../../carry.ts';
import { hostLog } from '../../pclog.ts';
import * as peerlink from '../../peerlink.ts';
import { peerWire } from '../peerwire.ts';
import { backupDoorWhy } from '../../backups.ts';
import { d } from '../shared.ts';
import type { Door } from './door.ts';

/** The backup doors; each answered here. */
export const BACKUP_DOORS = ['/worker/backups-drive', '/worker/backups-copy', '/worker/backups-stop', '/worker/backups-text', '/worker/backups-push', '/worker/backups-put'] as const;

export const backups: Door = async (c, n) => {
  const { res, p, body, who, away } = c;
  const { workerJson, noted } = n;
  const no = backupDoorWhy({ door: p, name: n.shareState.name, receive: carry.cleanAllow(n.shareState.allow).receive, away: !!away, can: !!d.backupsDoor });
  if (no) return workerJson(res, no.status, { error: no.error });
  // A copy straight from another PC: only one this PC was introduced to with "copy" (as a direct model copy).
  const from = p === '/worker/backups-copy' && typeof body.from === 'string' ? body.from : '';
  const by = n.keepOf(who);
  const peer = from
    ? () => {
      const out = peerlink.outFor(n.shareState.peers ?? peerlink.NO_PEERS, from, by);
      if (!out) return 'this PC has not been introduced to that PC.';
      if (!out.scopes.includes('copy')) return `this PC is not allowed to copy models from "${out.name}" directly (the host did not give that pair "copy").`;
      return peerWire(out);
    }
    : undefined;
  const a = await d.backupsDoor!(p, body, { key: by, name: who.name }, { piece: c.piece, peer });
  if (a.status === 200 && typeof a.body.noted === 'string') noted(`${hostLog(who)} ${a.body.noted}`);
  return workerJson(res, a.status, a.body);
};
