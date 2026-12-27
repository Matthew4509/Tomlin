// A cluster this node hosts for the PC it works for (docs/PLAN-2026-12-19-NODE-HOSTED-CLUSTER.md): that PC (its admin)
// names which of the PCs it introduced here (peers with the cluster scope, src/peerlink.ts) this node borrows from, so
// the admin PC itself need take no part. The choice is kept here (share.json), so it holds while the admin PC is off,
// and this node reaches each lender directly, with the peer token and keys: nothing goes through the admin PC.
// The lenders are given to Max mode (src/jobrun/maxhost.ts) shaped as linked PCs, but they are never put in this PC's
// links: nothing else (staff, models, backups) ever sees them.
import type { Remote } from '../store.ts';
import { outFor, PEER_HELLO, type PeerOut, type PeerTable } from '../peerlink.ts';
import { lastGood, peerFetch } from './peercall.ts';
import type { HelloLook } from './maxhost.ts';
import { cleanLoanEnded } from '../loanend.ts';

/** What the admin set here. `by`: the admin link (its keep id) that set it; it counts only while that link is here. */
export interface NodeCluster {
  on: boolean;
  members: string[];
  by: string;
  at: string;
  /** The admin chose Not encrypted for its cluster: this node asks the lenders for unencrypted streams (all or nothing). */
  plain?: true;
}

/** Members a node cluster holds at most. */
export const MAX_MEMBERS = 8;
const PC_ID = /^[\w-]{1,64}$/;

/** A kept node cluster made whole, or undefined when it is not one. */
export function cleanNodeCluster(raw: unknown): NodeCluster | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const x = raw as Record<string, unknown>;
  if (typeof x.by !== 'string' || !x.by) return undefined;
  const members = [...new Set((Array.isArray(x.members) ? x.members : []).filter((m): m is string => typeof m === 'string' && PC_ID.test(m)))].slice(0, MAX_MEMBERS);
  return { on: x.on === true && members.length > 0, members, by: x.by.slice(0, 128), at: typeof x.at === 'string' ? x.at.slice(0, 40) : '', ...(x.plain === true ? { plain: true as const } : {}) };
}

/**
 * The asked set checked against this PC's peers: each member must be a live cluster peer given by the admin link that
 * asks (`by`), and never this PC itself. Returns the set to keep, or why not in plain words.
 */
export function nodeClusterFrom(body: unknown, peers: PeerTable, by: string, self: string, now = new Date()): NodeCluster | { error: string } {
  const b = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const asked = Array.isArray(b.members) ? b.members : [];
  if (asked.length > MAX_MEMBERS) return { error: `a cluster on a node takes at most ${MAX_MEMBERS} other PCs.` };
  const members: string[] = [];
  for (const m of asked) {
    if (typeof m !== 'string' || !PC_ID.test(m)) return { error: 'a cluster member was not in the expected form.' };
    if (m === self) return { error: 'this PC cannot lend to itself.' };
    const p = clusterPeer(peers, m, by);
    if (!p) return { error: `this PC has no direct link to "${m}" for a cluster (the PC it works for introduces them first).` };
    if (!members.includes(m)) members.push(m);
  }
  return { on: b.on === true && members.length > 0, members, by, at: now.toISOString(), ...(b.plain === true ? { plain: true as const } : {}) };
}

/** The live peer this PC may call for a cluster: the entry `by` gave, with the cluster scope, not ended. */
export function clusterPeer(peers: PeerTable, pc: string, by: string, now = Date.now()): PeerOut | undefined {
  const p = outFor(peers, pc, by);
  if (!p || p.by !== by || p.revoked || !p.scopes.includes('cluster')) return undefined;
  if (p.expires !== null && !(now < Date.parse(p.expires))) return undefined;
  return p;
}

/** Whether a node cluster is switched on here, and its admin link is still here. */
export const nodeClusterOn = (c: NodeCluster | undefined, adminHere: (by: string) => boolean): boolean => !!c && c.on && c.members.length > 0 && adminHere(c.by);

/**
 * The members as Max mode reaches them: shaped as linked PCs (the peer's address that last answered, its port, the peer
 * token and keys). The id is the member PC's id, so the hellos read below are found by it.
 */
export function peerLenders(c: NodeCluster | undefined, peers: PeerTable, adminHere: (by: string) => boolean): Remote[] {
  if (!nodeClusterOn(c, adminHere)) return [];
  const out: Remote[] = [];
  for (const pc of c!.members) {
    const p = clusterPeer(peers, pc, c!.by);
    if (!p) continue;
    const address = (lastGood.get(p.id) && p.addrs.includes(lastGood.get(p.id)!) ? lastGood.get(p.id) : p.addrs[0]) ?? '';
    if (!address) continue;
    const host = address.includes(':') ? `[${address}]` : address;
    out.push({ id: p.pc, name: p.name, url: `http://${host}:${p.port}`, token: p.token, key: p.key, models: [] } as unknown as Remote);
  }
  return out;
}

/** Each member's lending facts, as its peer hello last gave them (by PC id). */
const hellos = new Map<string, { at: number; hello: NonNullable<HelloLook> }>();
/** A member's lending facts older than this are not used (it may have gone off). */
export const PEER_HELLO_MS = 180_000;

/** A member's last lending facts, or null. */
export function peerHello(pc: string, now = Date.now()): HelloLook {
  const h = hellos.get(pc);
  return h && now - h.at < PEER_HELLO_MS ? h.hello : null;
}

/** The lending facts out of a peer hello answer (only what a borrower reads). */
export function helloFrom(data: Record<string, unknown>): NonNullable<HelloLook> {
  const allow = data.allow && typeof data.allow === 'object' ? (data.allow as Record<string, unknown>) : {};
  return {
    can: Array.isArray(data.can) ? data.can.filter((x): x is string => typeof x === 'string') : [],
    memory: data.memory ?? null,
    allow: { lend: allow.lend === true },
    away: typeof data.away === 'string' ? data.away : null,
    ...(data.runner && typeof data.runner === 'object' ? { runner: data.runner } : {}),
    // How its last loan to this node ended (src/loanend.ts): absent from an older TOMLIN, which cannot say.
    ...('loanEnded' in data ? { loanEnded: cleanLoanEnded(data.loanEnded) ?? null } : {}),
  } as NonNullable<HelloLook>;
}

/** Asks each member for its lending facts now (each in turn, a few seconds at most each). */
export async function readPeerHellos(c: NodeCluster | undefined, peers: PeerTable, adminHere: (by: string) => boolean): Promise<void> {
  if (!nodeClusterOn(c, adminHere)) return;
  for (const pc of c!.members) {
    const p = clusterPeer(peers, pc, c!.by);
    if (!p) continue;
    const r = await peerFetch(p, PEER_HELLO, {}).catch(() => null);
    if (r && !('tried' in r) && r.status === 200) hellos.set(pc, { at: Date.now(), hello: helloFrom(r.data) });
    else hellos.delete(pc);
  }
}

/** For tests: forget every member's facts. */
export const forgetPeerHellos = () => hellos.clear();
/** For tests: set a member's facts. */
export const notePeerHello = (pc: string, hello: NonNullable<HelloLook>, at = Date.now()) => void hellos.set(pc, { at, hello });
