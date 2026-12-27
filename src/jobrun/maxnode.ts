// Max mode, this PC's side as a node (src/maxlend.ts says what lending is): the door a linked PC opens a sealed
// stream on (an HTTP Upgrade on the worker port, POST-free: the sealed request rides in a header), and the loan.
import type { IncomingMessage } from 'node:http';
import { freemem, totalmem } from 'node:os';
import type { Duplex } from 'node:stream';
import * as share from '../share.ts';
import * as link from '../link.ts';
import * as guestpass from '../guestpass.ts';
import * as carry from '../carry.ts';
import * as maxlend from '../maxlend.ts';
import * as peerlink from '../peerlink.ts';
import { newNonce, plainPipe, sealedPipe, streamKeys } from '../linkstream.ts';
import { log, notSaved } from '../log.ts';
import { hostLog } from '../pclog.ts';
import { loanEndWords } from '../runnerexit.ts';
import { LOAN_END_CHARS, type LoanEnded } from '../loanend.ts';
import { d } from './shared.ts';
import { ownWorkNow, saveShare, shareState, taken } from './node.ts';
import { keepWireAlive } from './maxhost.ts';

export const MAX_DOOR = '/worker/max-open';
export const MAX_UPGRADE = 'tomlin-max';

const presence = new maxlend.PresenceReader();
let lender: maxlend.Lender | null = null;

const idleMinutes = () => maxlend.cleanLendIdle(shareState.lendIdle);
const facts = () => ({ on: shareState.on, allow: carry.cleanAllow(shareState.allow), away: !!shareState.away });

/**
 * The most a borrower's load may put on this PC (its `lend`, the model's bytes), never more than this PC's RAM and card
 * can hold; null when it said none (an older TOMLIN: the weight cache is chosen as before).
 */
export function lendHere(said: unknown, ram = totalmem(), card = cardTotal()): number | null {
  const n = maxlend.cleanLend(said);
  return n === null ? null : Math.min(n, ram + card);
}
const cardTotal = (): number => Number((d.memory?.() as { gpu?: { total?: unknown } | null } | null)?.gpu?.total) || 0;

/** What peerRefusal reads of this PC. */
const peerState = (): peerlink.PeerState => ({ id: shareState.id, name: shareState.name, allowPeers: carry.cleanAllow(shareState.allow).peer === true, paired: shareState.paired, passes: shareState.passes });
/** The address each peer borrowing here last came from, so its loan is checked again as it was asked. */
const peerAt = new Map<string, string>();

/**
 * The links a loan may go on with: the linked PCs, and each peer that may still open this door (asked again as the loan
 * runs, so a peer revoked, its host removed or the owner's tick taken off ends the loan, as a removed link does).
 */
export function loanLinks(state: peerlink.PeerState & { peers?: peerlink.PeerTable }, at: (hash: string) => string | undefined): { hash: string }[] {
  const peers = (state.peers ?? peerlink.NO_PEERS).in.filter(p => !!p.hash && peerlink.peerRefusal(state, p, MAX_DOOR, at(p.hash)) === null);
  return [...(state.paired ?? []), ...peers.map(p => ({ hash: p.hash }))];
}

function theLender(): maxlend.Lender {
  // The lease is still there when onEnd is called: its start gives how long the loan (and its RPC server) ran.
  lender ??= new maxlend.Lender(maxlend.cacheDirOf(d.store.dir), () => maxlend.loanEnds({ ...facts(), presence: presence.now(), lease: lender?.lease ?? null, paired: loanLinks({ ...peerState(), peers: shareState.peers }, h => peerAt.get(h)) }), e => (keepLoanEnd(lender?.lease?.hash, e), log.info('max', loanEndWords(e, lender?.lease?.since, lender?.lease ? hostLog(lender.lease) : undefined))), { read: () => ({ total: totalmem(), free: freemem() }), say: line => log.info('max', line) });
  return lender;
}

/** For this PC's Network page: who borrows it now, how the last loan ended. */
export function lendView() {
  const v = lender?.view() ?? { lease: null, streams: 0, ended: null };
  return { idle: idleMinutes(), to: v.lease?.name ?? null, since: v.lease?.since ?? null, streams: v.streams, ended: v.ended };
}

/** For the update door: why it must wait while this PC lends (null when it lends to nobody). */
export const loanBusyNow = () => maxlend.loanBusy(lender?.lease ?? null);

/** For this PC's hello (memory.low): lending now with free RAM under the 4 GB it aims to keep. Never ends a loan. */
export const memoryLow = () => lender?.memory.low === true;

/** For a linked PC's hello: lent to whom now (null: to nobody). */
export const lentTo = () => lender?.lease?.name ?? null;

/**
 * How the last loan to each borrower ended (by its link's token fingerprint), for that PC's hello (loanEnded): its runner
 * stops when a loan ends under it, and it says this PC's reason instead of calling it a crash of its own runner
 * (src/loanend.ts). Only the borrower's own loan is told to it.
 */
const loanEnds = new Map<string, LoanEnded>();
const LOAN_ENDS_KEPT = 16;
export function keepLoanEnd(hash: string | undefined, e: maxlend.LoanEnd): void {
  if (!hash) return;
  loanEnds.delete(hash);
  loanEnds.set(hash, { why: e.why.slice(0, LOAN_END_CHARS), at: e.at });
  while (loanEnds.size > LOAN_ENDS_KEPT) loanEnds.delete(loanEnds.keys().next().value!);
}

/** For a borrower's hello: how this PC's last loan to it ended (null: none ended since TOMLIN started here). */
export const loanEndedFor = (hash: string | undefined): LoanEnded | null => (hash ? loanEnds.get(hash) ?? null : null);

/**
 * Whether the PC borrowing this one's card (if any) may still: by the same links the per-second check reads (loanLinks),
 * the peers of a node-hosted cluster among them, which are never in the paired list (MX5).
 */
export const borrowerStillLinked = (): boolean => {
  const h = lender?.lease?.hash;
  return !h || loanLinks({ ...peerState(), peers: shareState.peers }, x => peerAt.get(x)).some(p => p.hash === h);
};

/** Whether the link with token fingerprint `hash` is the one borrowing this PC's card now. */
export const lendingTo = (hash: string) => lender?.lease?.hash === hash;

/** Ends a loan now (sharing turned off, the worker door closed). */
export const endLoan = (why: string) => lender?.end(why) ?? Promise.resolve();

/** A refusal written on the raw socket (the Upgrade was not taken), as JSON like every other refusal on this door. */
function refuse(socket: Duplex, status: number, error: string): void {
  const body = JSON.stringify({ error });
  socket.end(`HTTP/1.1 ${status} Refused\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`);
}

/**
 * A linked PC opens a stream to lend this PC's card: the same checks as every worker request (home network, no web
 * page, a known link, a sealed request on this door, in time, not seen before), then the loan's own (src/maxlend.ts
 * lendWhy). The answer carries this side's nonce, sealed; from then on the socket is the sealed stream.
 */
export async function maxUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
  // Each refusal goes in this PC's log too: the PC asking sees only the words, and this one is where they are checked.
  let from = '';
  const no = (status: number, error: string) => {
    log.info('max', `Did not lend (${from}): ${error}`);
    refuse(socket, status, error);
  };
  try {
    const ip = req.socket.remoteAddress ?? '';
    from = ip;
    if (!share.isPrivateAddress(ip)) return no(403, 'This worker only answers PCs on its own home network.');
    if (req.headers.origin) return no(403, 'Web pages cannot use this worker.');
    if (new URL(req.url ?? '/', 'http://worker').pathname !== MAX_DOOR || String(req.headers.upgrade).toLowerCase() !== MAX_UPGRADE) return no(404, 'There is no such door here.');
    const named = /^Link ([0-9a-f]{64})$/.exec(req.headers.authorization ?? '')?.[1];
    const paired = share.pairedByHash(shareState, named);
    // A node hosting a cluster for the PC both are linked to (a peer with the cluster scope: src/peerlink.ts), so that PC
    // need not take part. Asked only when no linked PC has that token; peerRefusal is THE check for every peer request.
    const peer = paired ? undefined : peerlink.peerByHash(shareState.peers ?? peerlink.NO_PEERS, named);
    if (!paired && !peer) return no(401, 'that PC no longer knows this one (it was removed there, or set up again)');
    if (peer) {
      const refused = peerlink.peerRefusal(peerState(), peer, MAX_DOOR, ip);
      if (refused) return no(refused.status, refused.error);
    }
    const who = paired ?? { hash: peer!.hash, name: peer!.name, key: peer!.key };
    from = `"${who.name}"${peer ? ' (a PC its host introduced)' : ''}, ${ip}`;
    const keys = link.keysOf(who.key);
    if (!keys) return no(401, 'this link was made before links were encrypted. Link this PC again from the main PC.');
    const opened = link.openRequest(keys, { box: String(req.headers['x-link'] ?? '') }, MAX_DOOR, taken);
    if ('error' in opened) return no(400, opened.error);
    // A guest (src/guestpass.ts) never lends or borrows hardware: the same check as every other door. A peer made for a
    // guest pass was checked against that pass above.
    const guestNo = paired ? guestpass.doorRefusal(shareState, paired, MAX_DOOR) : null;
    if (guestNo) return no(guestNo.status, guestNo.error);
    if (peer && peerlink.touchPeer(peer)) void saveShare().catch(notSaved('max', 'the sharing settings'));
    if (peer) peerAt.set(peer.hash, ip);
    const hostNonce = Buffer.from(String(opened.body.nonce ?? ''), 'base64url');
    if (hostNonce.length !== 16) return no(400, 'a Max mode request was not in the expected form.');
    // The borrower's llama.cpp build: its RPC server only talks to the same build. Unset (an older TOMLIN): the first one.
    const want = typeof opened.body.build === 'string' && /^b\d{3,6}$/.test(opened.body.build) ? opened.body.build : '';
    // What the borrower asks to have lent: its card only (the default) or the card, RAM and cores together ("all").
    const all = opened.body.share === 'all';
    const l = theLender();
    // The reader starts at the first ask: a second or two for its first reading.
    const p = presence.now() ?? (await presence.first());
    const why = maxlend.lendWhy({ pc: shareState.name, ...facts(), presence: p, idleMinutes: idleMinutes(), lease: l.lease, by: who, busy: ownWorkNow() });
    if (why) return no(409, why);
    const fresh = !l.lease;
    let port: number;
    let lent = '';
    try {
      const program = d.rpcProgram?.(want) ?? null;
      // Only what is lent: a PC with no card lends its RAM and cores (src/maxlend.ts lentWords).
      lent = maxlend.lentWords(program, all);
      // The borrower's build, or none: another build cannot talk to it (the host picks one every PC can run, src/runnermatch.ts).
      if (want && !program) return no(409, `"${shareState.name}" does not have the llama.cpp ${want} runner unpacked (it lends with ${d.rpcBuilds?.().join(' or ') || 'none'}). Install it there (Network, Runner) and load the model again.`);
      port = await l.open({ hash: who.hash, name: who.name }, program && all ? { ...program, all: true } : program, { lend: lendHere(opened.body.lend) });
    } catch (e) {
      return no(409, `"${shareState.name}" cannot lend now: ${(e as Error).message}.`);
    }
    if (fresh && l.lease) log.info('max', `Lending this PC's ${lent} to ${hostLog(who)} (${p ? maxlend.presenceWords(p) : 'presence unknown'}).`);
    const rpc = await maxlend.reachRpc(port, () => socket.destroyed);
    if (!rpc || socket.destroyed) {
      rpc?.destroy();
      return no(503, `"${shareState.name}" started lending, but its RPC server did not answer.`);
    }
    const nodeNonce = newNonce();
    // Unsealed only when the borrower asks for it: the host decides (its Cluster page's Encrypted links switch, or its
    // choice when Max mode starts), over a link already authenticated; a node has no permission for it. The answer says
    // which, sealed, so the borrower never guesses (an older TOMLIN asking sends no `plain`: sealed, as before).
    const plain = opened.body.plain === true;
    const answer = link.sealAnswer(keys, opened.id, 0, { nonce: nodeNonce.toString('base64url'), plain });
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: ${MAX_UPGRADE}\r\nconnection: Upgrade\r\nx-link: ${answer}\r\n\r\n`);
    // A borrower that loses power sends no close: keep-alive ends the stream, and the loan ends after SPARE_MS.
    keepWireAlive(socket as Duplex & { setKeepAlive?: (on: boolean, ms: number) => unknown });
    l.track(socket);
    if (opened.body.plain === true) log.info('max', plain ? `The stream from ${hostLog(who)} is NOT encrypted: it chose Not encrypted for this load.` : `${hostLog(who)} asked for an unencrypted cluster link; it is sealed.`);
    void (plain ? plainPipe(rpc, socket, head) : sealedPipe(rpc, socket, streamKeys(keys, hostNonce, nodeNonce, 'node'), 'node', { head })).then(ended => {
      l.untrack(socket);
      if (ended) log.info('max', `A stream from ${hostLog(who)} ended: ${ended}`);
    });
  } catch (e) {
    no(500, `Max mode failed here: ${(e as Error).message}`);
  }
}
