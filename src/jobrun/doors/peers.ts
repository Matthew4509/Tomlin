// Doors of the network door for PCs a host introduced to this one (src/peerlink.ts): the host sends its
// introductions, asks whether this PC reaches one of them, and orders a model copied straight from one.
import * as peerlink from '../../peerlink.ts';
import { hostLog } from '../../pclog.ts';
import { peerPing } from '../peercall.ts';
import { peerCopy } from '../peercopy.ts';
import type { Door } from './door.ts';
import { int } from '../../bodyfields.ts';
import { nodeClusterFrom } from '../peercluster.ts';

// A host's introductions for this PC (src/peerlink.ts mergePeers): which PCs may call it directly, and which it may
// call. Only from a link with no role (a guest was refused above), kept as given by that link in a list of their own,
// never among this PC's links. An older set or revision is never taken over a newer one, and a peer removed on this
// PC is not brought back. Taking the list starts nothing: each use is checked again when it happens.
export const peerPut: Door = async (c, n) => {
  const { res, body, who } = c;
  const { workerJson, saveShare, keepOf, noted } = n;
  if (who.role !== undefined) return workerJson(res, 403, { error: 'only a host linked here can introduce PCs to this one.' });
  const gen = int(body.gen);
  if (!Number.isSafeInteger(gen) || gen <= 0 || !body.peers || typeof body.peers !== 'object') return workerJson(res, 400, { error: 'the introductions sent were not in the expected form.' });
  const by = keepOf(who);
  const linked = new Set(n.shareState.paired.filter(l => l.role === undefined).map(l => keepOf(l)));
  const got = peerlink.mergePeers(n.shareState.peers ?? peerlink.NO_PEERS, body.peers, { by, gen, lastGen: n.shareState.peerGens?.[by], nodeId: n.shareState.id, gone: k => !linked.has(k) });
  if (!got.stale) {
    n.shareState.peers = got.peers;
    n.shareState.peerGens = { ...n.shareState.peerGens, [by]: gen };
    await saveShare();
    if (got.taken) noted(`${hostLog(who)} sent the PCs this one may talk to directly (${got.taken} changed).`);
  }
  const mine = [...(n.shareState.peers?.in ?? []), ...(n.shareState.peers?.out ?? [])].filter(x => x.by === by);
  return workerJson(res, 200, { ok: true, gen: got.stale ? n.shareState.peerGens?.[by] ?? gen : gen, stale: got.stale, held: mine.filter(x => !x.revoked).length, removedHere: [...new Set(mine.filter(x => x.removedHere).map(x => x.id))] });
};

// The host asks whether this PC reaches a PC it was introduced to, directly (src/jobrun/peercall.ts): on which
// address and how fast, or why not. Only a ping goes out, and only to a peer this PC holds.
export const peerPingDoor: Door = async (c, n) => {
  const { res, body, who } = c;
  const { workerJson } = n;
  if (who.role !== undefined) return workerJson(res, 403, { error: 'only a host linked here can ask that.' });
  const out = peerlink.outFor(n.shareState.peers ?? peerlink.NO_PEERS, body.pc, n.keepOf(who));
  if (!out) return workerJson(res, 404, { error: 'this PC has not been introduced to that PC.' });
  return workerJson(res, 200, await peerPing(out));
};

// The host orders a model copied straight from a PC it introduced this one to (src/jobrun/peercopy.ts): this PC pulls
// it, and the host asks how far it got. Only a host (an admin link) may order it, and only from a peer this PC holds.
export const peerCopyDoor: Door = async (c, n) => {
  const { res, body, who, away } = c;
  const { workerJson } = n;
  if (who.role !== undefined) return workerJson(res, 403, { error: 'only a host linked here can order that.' });
  const a = await peerCopy(body, !!away, n.keepOf(who));
  return workerJson(res, a.status, a.body);
};

// The host this PC works for sets a cluster for it to run (src/jobrun/peercluster.ts): which of the PCs it introduced
// here this PC borrows from when it runs a model, so the host need not take part. Only ids and a switch come: each must
// be a PC introduced here by that host with the cluster scope. Kept here, so it holds while the host is off.
export const clusterSetDoor: Door = async (c, n) => {
  const { res, body, who } = c;
  const { workerJson, saveShare, keepOf, noted } = n;
  if (who.role !== undefined) return workerJson(res, 403, { error: 'only a host linked here can set a cluster for it.' });
  const set = nodeClusterFrom(body, n.shareState.peers ?? peerlink.NO_PEERS, keepOf(who), n.shareState.id);
  if ('error' in set) return workerJson(res, 400, set);
  n.shareState.nodeCluster = set;
  await saveShare();
  noted(set.on ? `${hostLog(who)} set this PC to run its cluster, borrowing from ${set.members.length} PC${set.members.length === 1 ? '' : 's'} it introduced here${set.plain ? ', over links that are NOT encrypted (its choice for the cluster)' : ''}.` : `"${who.name}" switched this PC's cluster off.`);
  void n.readPeerHellos?.();
  return workerJson(res, 200, { ok: true, on: set.on, members: set.members });
};
