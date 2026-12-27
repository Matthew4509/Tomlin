// Max mode, this PC's side as the borrower: llama-server's --rpc connects to a port on 127.0.0.1 here, and each
// connection becomes a sealed stream (src/linkstream.ts) to the linked PC that lends its card (src/jobrun/maxnode.ts).
// The PCs borrowed from: with a saved cluster (src/cluster/members.ts) its members while it is switched on, none while it
// is off; with none saved, every linked PC whose owner ticked "Allow to be used as part of a cluster" there (its hello says
// so), unless "Don't borrow from it" is ticked for it here (Network, Linked PCs; saved on each). With no Cluster saved, only while
// the chat's Max switch is on (Max off borrows nothing), and either way only for a model that does not fit this PC well alone (src/cluster/engine.ts borrowRule). TOMLIN_MAX, when it names PCs (their names or
// ids, comma-separated), overrides all of it.
import { request } from 'node:http';
import { createServer, type Server, type Socket } from 'node:net';
import * as share from '../share.ts';
import * as link from '../link.ts';
import { performance } from 'node:perf_hooks';
import { joinWhenOpen, newNonce, spellWords, streamKeys, TripTimes } from '../linkstream.ts';
import { loopLag } from '../loopwatch.ts';
import type { Remote } from '../store.ts';
import { log } from '../log.ts';
import { pcLog } from '../pclog.ts';
import { backupsOnly, backupsOnlyWhy, hello as askHello, lastHello, onHomeNetwork } from './links.ts';
import { pickBuild, type Member, type Need, type Option } from '../runnermatch.ts';
import type { RunnerHello } from '../runnerpush.ts';
import { d } from './shared.ts';
import { MAX_DOOR, MAX_UPGRADE } from './maxnode.ts';
import { lenderRamCap } from '../maxplace.ts';
import { lenderLost } from './lendcaps.ts';
import { borrowRule, type AloneFacts } from '../cluster/engine.ts';
import { hasCluster, type ClusterSet } from '../cluster/members.ts';
import { loaderGaps, type ClusterHello, type LoaderFacts } from '../cluster/loader.ts';
import { pcLabels } from '../brains.ts';
import { plainNow } from './plainlinks.ts';
import { peerHello } from './peercluster.ts';
import { lenderEnd, theirWords, type LenderSaid, type LoanEnded } from '../loanend.ts';

/** TOMLIN_MAX when it only switches Max mode on ("1", "on", "true", "yes") or is empty: it names no PC. */
const namesNone = (said: string) => !said.trim() || /^(1|on|true|yes)$/i.test(said.trim());

/** What Max mode reads of a linked PC's last hello: what it can do, its memory, and its owner's ticks. */
export type HelloLook = { can: string[]; memory: unknown; allow?: { lend?: boolean } | null; away?: string | null; guest?: unknown; cluster?: ClusterHello | null; loanEnded?: LoanEnded | null } | null;
const helloNow = (id: string): HelloLook => lastHello(id) ?? peerHello(id);
/** A lender's runner facts: a linked PC's hello, or a node cluster member's peer hello. */
const runnerOf = (id: string): RunnerHello | undefined => (lastHello(id)?.runner ?? (peerHello(id) as { runner?: RunnerHello } | null)?.runner) ?? undefined;

/**
 * The lenders of a cluster this PC hosts as a node (src/jobrun/peercluster.ts), set by src/jobrun/node.ts: `on` while
 * the PC it works for has one switched on here. Then those PCs, reached directly, are the ones borrowed from. `plain`:
 * that PC chose Not encrypted for its cluster (its Cluster page), so this node asks its lenders for unencrypted streams.
 */
let nodeLenders: () => { on: boolean; lenders: Remote[]; read?: () => Promise<void>; plain?: boolean } = () => ({ on: false, lenders: [] });
export const setNodeLenders = (f: typeof nodeLenders): void => void (nodeLenders = f);
/** The PCs Max mode may borrow from by default: a node cluster's members while it is on, else the linked PCs. */
function lendRemotes(): Remote[] {
  const n = nodeLenders();
  return n.on && !hasCluster(d?.store?.peek()?.cluster) ? n.lenders : (d?.store?.peek()?.remotes ?? []);
}

/** Whether linked PC `r` is borrowed from with no PC named: its owner allows it (its last hello) and it is not opted out or Backups only here. */
export const lendsHere = (r: Remote, h: HelloLook): boolean => h?.allow?.lend === true && r.noBorrow !== true && r.backupsOnly !== true;

/** A cluster member lends when its owner allows it and it is not Backups only ("Don't borrow from it" is for the loose rule; the cluster replaces it). */
export const lendsInCluster = (r: Remote, h: HelloLook): boolean => h?.allow?.lend === true && r.backupsOnly !== true;

/**
 * The linked PCs to borrow from: those named in TOMLIN_MAX (by name or id); else, with a saved cluster, its members that
 * can lend while it is on (and none while it is off); else every one that allows it (lendsHere).
 */
export function maxPcs(said = process.env.TOMLIN_MAX ?? '', remotes: Remote[] = lendRemotes(), hello: (id: string) => HelloLook = helloNow, cluster: ClusterSet | undefined = d?.store?.peek()?.cluster): Remote[] {
  if (namesNone(said)) return maxCandidates(remotes, cluster).filter(r => hello(r.id)?.allow?.lend === true);
  const names = said.split(',').map(x => x.trim().toLowerCase()).filter(Boolean);
  return remotes.filter(r => names.includes(r.name.toLowerCase()) || names.includes(r.id.toLowerCase()));
}

/**
 * The linked PCs this PC may borrow from before their owners' ticks are read: with a saved cluster its members while it is
 * on (none while it is off), Backups only left out; with none saved, every linked PC not set to "Don't borrow from it" or
 * Backups only here. maxPcs keeps those whose owner allows it (lendsHere, lendsInCluster); the chat's Max switch
 * (src/maxmode.ts maxGate) says which step leaves them out.
 * A cluster this PC stays out of (src/cluster/loader.ts) borrows nothing here: its loader borrows, there.
 */
export function maxCandidates(remotes: Remote[], cluster: ClusterSet | undefined): Remote[] {
  if (hasCluster(cluster)) return cluster.on && !cluster.out ? cluster.members.flatMap(id => remotes.filter(r => r.id === id && r.backupsOnly !== true)) : [];
  return remotes.filter(r => r.noBorrow !== true && r.backupsOnly !== true);
}

/** Why a member of the switched-on cluster cannot lend now, in plain words ('' when it can). */
export function memberWhy(r: Remote, h: HelloLook): string {
  if (r.backupsOnly === true) return 'it is set to Backups only here';
  if (!h) return 'it is not answering (off, asleep, or TOMLIN is not running there)';
  if (!h.can.includes('max')) return 'its TOMLIN has no Max mode: update it there';
  if (h.allow?.lend !== true) return 'its owner has not ticked "Allow to be used as part of a cluster" there';
  return '';
}

/** A member as the loader choice sees it (src/cluster/loader.ts): this PC's link to it and its last hello. */
export function loaderFacts(r: Remote, h: HelloLook): LoaderFacts {
  const m = (h?.memory ?? null) as { cards?: { total?: unknown }; gpu?: { total?: unknown } | null; ram?: { total?: unknown } } | null;
  const n = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
  return {
    id: r.id, name: labelOf(r), answering: !!h, away: !!h?.away, guest: r.role === 'guest', backupsOnly: r.backupsOnly === true,
    card: n(m?.cards?.total) || n(m?.gpu?.total), ram: n(m?.ram?.total), cluster: h?.cluster ?? null,
  };
}

/** The members of `cluster` as the loader choice sees them (a member no longer linked is left out). */
export const membersFacts = (cluster: ClusterSet, remotes: Remote[], hello: (id: string) => HelloLook = helloNow): LoaderFacts[] =>
  cluster.members.flatMap(id => { const r = remotes.find(x => x.id === id); return r ? [loaderFacts(r, hello(id))] : []; });

/**
 * One line for each member of the switched-on cluster that cannot lend now, naming it (empty with no cluster, or off).
 * With this PC out of the cluster: what stops its loader answering for the cluster now (it borrows, not this PC).
 */
export function clusterGaps(remotes: Remote[] = d?.store?.peek()?.remotes ?? [], hello: (id: string) => HelloLook = helloNow, cluster: ClusterSet | undefined = d?.store?.peek()?.cluster): string[] {
  if (!hasCluster(cluster) || !cluster.on) return [];
  if (cluster.out) {
    const facts = membersFacts(cluster, remotes, hello);
    return loaderGaps(facts.find(f => f.id === cluster.loader), facts);
  }
  const names = pcLabels(remotes);
  return cluster.members.flatMap(id => {
    const r = remotes.find(x => x.id === id);
    const why = r ? memberWhy(r, hello(id)) : 'it is no longer linked';
    return why ? [`Cluster member "${r ? names[id] ?? r.name : id}" is left out: ${why}.`] : [];
  });
}

/** A linked PC's name as lists show it: told apart from another with the same name (two "Worker PC"s) by its computer's name or address. */
export const labelOf = (r: Remote): string => {
  const linked = d?.store?.peek()?.remotes ?? [];
  return pcLabels(linked.some(x => x.id === r.id) ? linked : [r])[r.id] ?? r.name;
};

/**
 * Whether the next Max mode or Cluster load asks its lenders for unencrypted streams: the host's one choice, never a
 * permission on the lending PCs. With a cluster saved here, its "Encrypted links" switch (Network, Cluster); on a node
 * running a cluster for the PC it works for, that PC's choice; else the choice made when Max mode was switched on (the
 * card in the chat box). `by` says which, for the page.
 */
export function plainWanted(cluster: ClusterSet | undefined = d?.store?.peek()?.cluster, maxPlain: boolean = d?.store?.peek()?.maxPlain === true): { plain: boolean; by: 'cluster' | 'node' | 'max' } {
  if (hasCluster(cluster)) return { plain: cluster.plain === true, by: 'cluster' };
  const n = nodeLenders();
  if (n.on) return { plain: n.plain === true, by: 'node' };
  return { plain: maxPlain, by: 'max' };
}

/** By lender id: whether its streams for the load running now are unencrypted (rpcFor sets it, all the same way). */
const loadPlain = new Map<string, boolean>();

/**
 * The last load that asked for unencrypted streams but ran encrypted: the PCs that kept it encrypted (names) and when.
 * Null after a load that ran as asked. Said on the Max switch's padlock and the Cluster page.
 */
let keptLast: { at: string; names: string[] } | null = null;
export const keptView = () => keptLast;

/** The words for a load kept encrypted by `names` (the PCs whose answer was sealed). */
export const keptWords = (names: string[]): string => `this load runs encrypted on every PC: ${names.map(n => `"${n}"`).join(' and ')} kept it encrypted (an older TOMLIN that needs its own permission for an unencrypted link, or it answered sealed). Update ${names.length === 1 ? 'it' : 'them'} to run unencrypted`;

/**
 * For the page (the Max switch's padlock, the Cluster page): the choice for the next load and who made it, how the
 * streams open now run ('plain', 'sealed', or null with none open), and the words when the last load was kept encrypted.
 */
export function plainStatus(): { plain: boolean; by: 'cluster' | 'node' | 'max'; now: 'plain' | 'sealed' | null; kept: string } {
  const now = plainNow.size ? 'plain' : lendersInUse().length ? 'sealed' : null;
  return { ...plainWanted(), now, kept: keptLast && now !== 'plain' ? keptWords(keptLast.names) : '' };
}

/** `remotes` with linked PC `id` borrowed from again (on) or set to "Don't borrow from it" (off); null when no such PC is linked. */
export function setBorrow(remotes: Remote[], id: string, on: boolean): Remote[] | null {
  if (!remotes.some(r => r.id === id)) return null;
  return remotes.map(r => {
    if (r.id !== id) return r;
    // The old "Borrow memory from it" tick (2.0.89 and before) goes with any change: it means nothing now.
    const { noBorrow: _was, borrowMax: _old, ...rest } = r as Remote & { borrowMax?: boolean };
    return on ? rest : { ...rest, noBorrow: true };
  });
}

/**
 * The memory Max mode's lending PCs add to a load here, from their last hellos (P1-4, 3 Nov: Qwen3-Next-80B Q4 was refused,
 * "needs 48.8 GB, 37.2 GB free", with a PC lending). A PC lends its card (free, less 0.5 GB), or with no card its RAM
 * (free, less 4.5 GB: src/maxplace.ts lendRamCap, the aim the placement spreads by), as src/server/panes.ts rpcProgram
 * picks. Nothing for a PC with no Max, no memory reading, or a card whose memory it could not read. With "all" the RAM
 * counts beside the card.
 */
export function lentBytes(hellos: ({ can: string[]; memory: unknown } | null)[], all = false): number {
  const GB = 2 ** 30;
  let sum = 0;
  for (const h of hellos) {
    if (!h?.can.includes('max') || !h.memory || typeof h.memory !== 'object') continue;
    const m = h.memory as { cards?: { count?: unknown }; ram?: { total?: unknown; used?: unknown }; gpu?: { total?: unknown; used?: unknown } | null };
    const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    const card = n(m.cards?.count) > 0 ? (m.gpu ? n(m.gpu.total) - n(m.gpu.used) - 0.5 * GB : 0) : 0;
    // The same cap both ways (13 Nov 2026: a 24 GB PC lending free less 3 GB crashed): free, less the 4 GB it aims to keep and 0.5 GB for the runner.
    // A small PC lends at most about half its free RAM (src/maxplace.ts lenderRamCap: a 24 GB PC stalled at 14 to 17 GB).
    const ram = lenderRamCap(n(m.ram?.total) - n(m.ram?.used), n(m.ram?.total));
    // Card only (the default): the card, or the RAM when there is no card. "all": the card and the RAM together.
    const free = n(m.cards?.count) > 0 ? card + (all ? Math.max(0, ram) : 0) : ram;
    sum += Math.max(0, free);
  }
  return sum;
}

/**
 * Whether this PC asks linked PCs to lend their card, RAM and cores together. It does by default (2.0.92): a linked PC's
 * own permission to be used as part of a cluster covers its RAM and cores as well as its card, and a mixture-of-experts
 * model over lenders (expert parallel, src/jobrun/epload.ts) needs their RAM. TOMLIN_MAX_SHARE=card (or cards, off, no,
 * none; hidden, like TOMLIN_MAX) asks for the card memory only, as 2.0.91 and before did unless it said "all".
 */
export const shareAll = (said = process.env.TOMLIN_MAX_SHARE ?? ''): boolean => !/^(card|cards|off|no|none|false|0)$/.test(said.trim().toLowerCase());

/** lentBytes for the PCs borrowed from now (0 with none). */
export function maxLent(said = process.env.TOMLIN_MAX ?? '', hello: (id: string) => HelloLook = helloNow, remotes?: Remote[]): number {
  return lentBytes(maxPcs(said, remotes, hello).map(r => hello(r.id)), shareAll());
}

/**
 * How long a stream may take to open: more than the lending PC's own waits from cold (src/maxlend.ts: its presence
 * reading, its RPC server's start, reaching it), which came to nearly 30 s on 3 Nov, the old limit here.
 */
export const OPEN_MS = 60_000;

/**
 * A stream to a lending PC is checked with TCP keep-alive after this long without traffic. A lender that loses power or
 * falls off the network sends no close (13 Nov 2026: the HP 800 dropped off mid-load), so without it the stream, the
 * runner here and the loan there would wait forever; with it the stream ends within about half a minute, the runner
 * stops with a plain line, and the lender's loan ends on its own.
 */
export const WIRE_KEEPALIVE_MS = 15_000;

/** Keep-alive on a stream's socket (src/jobrun/maxnode.ts uses it on the lending side too). */
export function keepWireAlive(socket: { setKeepAlive?: (on: boolean, ms: number) => unknown }): void {
  socket.setKeepAlive?.(true, WIRE_KEEPALIVE_MS);
}

/** The unencrypted streams open now to each lending PC, by link id: plainNow lists a PC while its count is above 0. */
const plainOpen = new Map<string, number>();
/** Counts one unencrypted stream to `id` as open; the function returned counts it closed (once, however often it is called). */
function plainOpened(id: string): () => void {
  plainOpen.set(id, (plainOpen.get(id) ?? 0) + 1);
  plainNow.add(id);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    const n = (plainOpen.get(id) ?? 1) - 1;
    if (n > 0) return void plainOpen.set(id, n);
    plainOpen.delete(id);
    plainNow.delete(id);
  };
}

/** One opened stream: its socket, its keys, any bytes read past the answer, whether it is unencrypted, and `ended` to call once it is closed (closing the socket calls it too). */
export type Wire = { socket: Socket; keys: { send: Buffer; read: Buffer }; head: Buffer; plain: boolean; ended: () => void };

/** By linked PC id: the most the load asked for last may put on it (bytes), sent as each stream to it opens. */
const lendBytes = new Map<string, number>();

/**
 * Opens one stream to `r`: its socket, this stream's keys, and any bytes read past the answer. Throws in plain words.
 * `plain`: ask for it unencrypted after the sealed opening (the host's choice for this load); it is unencrypted only when
 * that PC agrees in its sealed answer, else sealed.
 */
export async function openWire(r: Remote, ms = OPEN_MS, build = d.rpcProgram?.()?.build ?? '', plain = false): Promise<Wire> {
  // A PC whose clock is wrong refuses the first try; its answer taught this PC its clock, so once more in its time.
  return openWireOnce(r, ms, build, plain).catch(async e => {
    if (!link.clockRefused((e as Error).message)) throw e;
    await link.learnClock(r.url);
    return openWireOnce(r, ms, build, plain);
  });
}

async function openWireOnce(r: Remote, ms: number, build: string, askPlain: boolean): Promise<Wire> {
  if (backupsOnly(r.id)) throw new Error(backupsOnlyWhy(labelOf(r)));
  const linkKeys = link.keysOf(r.key);
  if (!linkKeys) throw new Error(`"${labelOf(r)}" was linked before links were encrypted. Link it again.`);
  await onHomeNetwork(r);
  const hostNonce = newNonce();
  // `lend`: the most this load may put on it (the model's bytes), so its weight cache is used only with room for that
  // (outside audit MAX-06). An older lender ignores it.
  const lend = lendBytes.get(r.id);
  const sealed = link.sealRequest(linkKeys, MAX_DOOR, { nonce: hostNonce.toString('base64url'), build, ...(shareAll() ? { share: 'all' } : {}), ...(askPlain ? { plain: true } : {}), ...(lend ? { lend } : {}) }, link.nodeNow(r.url));
  const id = link.requestId(sealed.box);
  const u = new URL(r.url);
  return new Promise((resolve, reject) => {
    const req = request({ host: u.hostname, port: u.port, path: MAX_DOOR, method: 'GET', headers: { connection: 'Upgrade', upgrade: MAX_UPGRADE, authorization: `Link ${share.hashToken(r.token)}`, 'x-link': sealed.box } });
    req.setTimeout(ms, () => req.destroy(new Error(`"${labelOf(r)}" did not answer in ${Math.round(ms / 1000)} seconds.`)));
    req.on('error', e => reject(new Error((e as NodeJS.ErrnoException).code === 'ECONNREFUSED' ? `"${labelOf(r)}" could not be reached (TOMLIN not running there, or sharing off).` : (e as Error).message)));
    req.on('response', res => {
      link.noteClock(r.url, res.headers.date);
      let text = '';
      res.on('data', c => (text += c));
      res.on('end', () => {
        let error = '';
        try {
          error = String((JSON.parse(text) as { error?: unknown }).error ?? '');
        } catch {
          // not JSON: an older TOMLIN without the door
        }
        reject(new Error(error || `"${labelOf(r)}" runs a TOMLIN without Max mode (it answered ${res.statusCode}). Update it there.`));
      });
    });
    req.on('upgrade', (res, socket, head) => {
      try {
        const said = link.openAnswer(linkKeys, id, 0, res.headers['x-link']) as { nonce?: unknown; plain?: unknown };
        const nodeNonce = Buffer.from(String(said.nonce ?? ''), 'base64url');
        // Unsealed only when this PC asked AND that PC agreed in its sealed answer; anything else stays sealed.
        const plain = askPlain && said.plain === true;
        // The PC list says "unencrypted" only while an unencrypted stream to that PC is open.
        const ended = plain ? plainOpened(r.id) : () => undefined;
        socket.once('close', ended);
        keepWireAlive(socket);
        resolve({ socket, keys: streamKeys(linkKeys, hostNonce, nodeNonce, 'host'), head, plain, ended });
      } catch (e) {
        socket.destroy();
        reject(e);
      }
    });
    req.end();
  });
}

/**
 * Why a PC cannot lend to this one for want of the same llama.cpp build ('' when it can, or when either side does not say:
 * an older TOMLIN). b11284 here and b12250 there failed at the handshake, "RPC server version mismatch" (12 Nov 2026).
 */
export function buildClash(mine: string, name: string, theirs: string[] | undefined): string {
  if (!mine || !theirs?.length || theirs.includes(mine)) return '';
  // Said as it is: a mix of builds crashes Max mode (b11284 with b12250 did), so that PC is left out, never tried.
  return `"${name}" lends with llama.cpp ${theirs.join(' or ')} and this PC runs ${mine}: Max mode needs the same build on every PC (a mix crashes), so "${name}" was left out of this load and the model runs without it. To use it, give both the same build: send the ${mine} runner to "${name}" (Models, Model runners, Send to), or hold this model here to a ${theirs[0]} runner (its gear, Runner).`;
}

/** What a linked PC's hello says it can run (src/runnermatch.ts Option); null when it says nothing (an older TOMLIN). */
export function optionsOf(runner: RunnerHello | null | undefined, builds: (pin: string) => string): { options: Option[] | null; no: Record<string, string> } {
  if (!runner) return { options: null, no: {} };
  const no: Record<string, string> = {};
  for (const [pin, p] of Object.entries(runner.pins ?? {})) {
    const b = builds(pin);
    if (b && p.why && !no[b]) no[b] = p.why.replace(/^"[^"]*" /, '').replace(/\.$/, '');
  }
  if (runner.can) return { options: runner.can.map(o => ({ ...o })), no };
  // A TOMLIN that lists the builds it lends with but not how: what it lists, unpacked.
  if (runner.rpc?.length) return { options: runner.rpc.map(build => ({ build, device: 'cuda' as const, pin: '', have: true, tested: false })), no };
  return { options: null, no };
}

/** The last choice of build for a Max mode load, for the page: what is needed before the other PCs can lend. */
let lastMatch: { at: string; build: string | null; needs: Need[]; line: string } | null = null;
export const matchView = () => lastMatch;

// ---- The relay's round trips and the thread's wait, one log line per spell of work (review C5; logging only) ----

/** A spell of work is over once no round trip ended for this long (an answer's words come many a second). */
export const SPELL_QUIET_MS = 3000;
/** Each lender's round trips since the last line, by its name. */
const trips = new Map<string, TripTimes>();
const tripsOf = (who: string): TripTimes => {
  let t = trips.get(who);
  if (!t) trips.set(who, (t = new TripTimes()));
  return t;
};
let relays = 0;
let spellTimer: ReturnType<typeof setInterval> | null = null;
let lagOff: (() => void) | null = null;

/** The line for the spell just over ('' while it runs, or with no round trips: the thread's samples then start again). */
export function spellOver(now: number, done: boolean, lag: Pick<typeof loopLag, 'take'> = loopLag): string {
  const all = [...trips.entries()];
  if (!all.some(([, t]) => t.n > 0)) {
    lag.take();
    return '';
  }
  if (!done && now - Math.max(...all.map(([, t]) => t.lastAt)) < SPELL_QUIET_MS) return '';
  return spellWords(all.map(([name, t]) => [name, t.take()]), lag.take());
}

/** A relay stream opened: the thread's wait is sampled, and each spell told, until the last one closes. */
function relayOpened(): () => void {
  relays++;
  lagOff ??= loopLag.on();
  spellTimer ??= setInterval(() => {
    const line = spellOver(performance.now(), false);
    if (line) log.info('max', line);
  }, 1000).unref();
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    if (--relays > 0) return;
    const line = spellOver(performance.now(), true);
    if (line) log.info('max', line);
    if (spellTimer) clearInterval(spellTimer);
    spellTimer = null;
    lagOff?.();
    lagOff = null;
  };
}

/** One port here for each lending PC; llama-server may open several connections to it. */
const ports = new Map<string, { server: Server; port: number; last: string }>();

/**
 * Whether linked PC `id` may still be borrowed from, as saved here now: still linked, and named in TOMLIN_MAX or one of
 * the PCs maxCandidates gives (the switched-on cluster's members, or with none saved those not set to "Don't borrow
 * from it"). Its owner's tick is not read here: that is asked when a load starts.
 */
function mayBorrow(id: string): boolean {
  // A node cluster's member: borrowed from while that cluster is on here (and no Cluster of this PC's own is saved).
  const n = nodeLenders();
  if (n.on && !hasCluster(d?.store?.peek()?.cluster)) return n.lenders.some(x => x.id === id);
  const saved = d?.store?.peek();
  const remotes = saved?.remotes ?? [];
  if (!remotes.some(x => x.id === id)) return false;
  const said = process.env.TOMLIN_MAX ?? '';
  return (namesNone(said) ? maxCandidates(remotes, saved?.cluster) : maxPcs(said, remotes)).some(x => x.id === id);
}

/** Closes the port here for linked PC `id` (streams already open through it run on until they end). */
function closePort(id: string): void {
  const had = ports.get(id);
  if (!had) return;
  ports.delete(id);
  had.server.close();
}

/** Closes the ports of PCs that may no longer be borrowed from (unlinked, out of the cluster, or the cluster off). */
export function closeStalePorts(): void {
  for (const id of [...ports.keys()]) if (!mayBorrow(id)) closePort(id);
}

async function portFor(r: Remote): Promise<number> {
  const had = ports.get(r.id);
  if (had) return had.port;
  const entry = { server: createServer(), port: 0, last: '' };
  entry.server.on('connection', (local: Socket) => {
    // A PC unlinked, left out of the cluster, or with the cluster switched off since the port was opened lends no more:
    // the connection is refused before anything reaches it, and the port is closed.
    if (!mayBorrow(r.id)) {
      local.destroy();
      if (ports.get(r.id) === entry) closePort(r.id);
      else entry.server.close();
      log.info('max', `A connection for ${pcLog(r)} was refused: it is no longer a PC to borrow from here.`);
      return;
    }
    const now = (d.store.peek()?.remotes ?? []).find(x => x.id === r.id) ?? r;
    const who = labelOf(now);
    // In the log: its card's name and mode (src/pclog.ts); `who` stays the name the page's words use.
    const logged = pcLog(now);
    streamOpened(who);
    const relayDone = relayOpened();
    local.once('close', () => {
      streamClosed(who);
      relayDone();
    });
    // Each stream of the load the same way: unencrypted only when rpcFor found every lender could run it so.
    const plain = loadPlain.get(r.id) === true;
    joinWhenOpen(local, () => openWire(now, OPEN_MS, undefined, plain).then(w => {
      // Asked unencrypted and answered sealed (that PC changed since the load started): sealed, which is safe, and said.
      if (plain && !w.plain) log.warn('max', `A stream to ${logged} for this load is encrypted although the load runs unencrypted: ${logged} answered sealed.`);
      return w;
    }), 'host', tripsOf(logged)).then(why => {
      if (why) {
        entry.last = why;
        log.warn('max', `The stream to ${logged} ended: ${why}. If a model was loaded on it, it stops; load it again to use the PCs that lend now.`);
        // A lender that stopped answering while it held layers in its RAM is given less from now on; one that ended the
        // loan itself (its disk floor, its owner back, its tick taken off) is not, as its RAM did not fail it.
        const at = Date.now();
        void lendersSay([now.id]).then(said => (lenderChoseEnd(said, at) ? log.info('max', `${logged} ended the loan itself (${theirWords(said[0].ended!.why)}), so what it is given in RAM stays as it was.`) : lenderLost(now.id, logged, why)));
      }
    }, (e: Error) => {
      entry.last = e.message;
      log.warn('max', `${logged} did not lend: ${e.message}`);
    });
  });
  await new Promise<void>((resolve, reject) => {
    entry.server.once('error', reject);
    entry.server.listen(0, '127.0.0.1', () => resolve());
  });
  entry.port = (entry.server.address() as { port: number }).port;
  ports.set(r.id, entry);
  return entry.port;
}

/**
 * One Max mode loan at a time from this PC (13 Nov 2026: a second load with the first still loaded failed with "RPC
 * server did not answer": a lender's RPC server serves the first model's connections and cannot take the next). The
 * runner's streams open now, by lender name, and the model that was given the lenders last.
 */
const liveStreams = new Map<string, number>();
let lastBorrower = '';
export function streamOpened(name: string): void {
  liveStreams.set(name, (liveStreams.get(name) ?? 0) + 1);
}
export function streamClosed(name: string): void {
  const n = (liveStreams.get(name) ?? 0) - 1;
  if (n > 0) liveStreams.set(name, n);
  else liveStreams.delete(name);
}
/** The lenders a runner here still holds streams to. */
export const lendersInUse = (): string[] => [...liveStreams.keys()];

/** Why `model` cannot borrow now ('' when it can): another model here still holds the lenders. */
export function secondLoanWhy(model: string, holder: string, inUse: string[]): string {
  if (!inUse.length || (holder && holder === model)) return '';
  const pcs = inUse.map(n => `"${n}"`).join(' and ');
  const who = holder ? `${holder} is still loaded with Max mode and uses ${pcs}` : `a model here still uses ${pcs} with Max mode`;
  return `Max mode lends the linked PCs to one model at a time, and ${who}. Unload ${holder || 'it'} first, then load ${model} again.`;
}

/** Why `model` (its name) cannot borrow now, asked before anything is unloaded ('' when it can): as maxLoad checks it. */
export const loanBusyWhy = (model: string): string => secondLoanWhy(model, lastBorrower, lendersInUse());

/**
 * After a runner here stopped on a lender's RPC server going away (src/loanend.ts RPC_GONE): each lender of that load (by
 * id) is asked now how its last loan to this PC ended, by its hello (a node cluster's members by their peer hello).
 * Never throws: a PC that cannot be reached is said as not answering. `ask`: a test puts a stand-in here.
 */
export async function lendersSay(ids: string[], ms = 4000, ask: (r: Remote, ms: number) => Promise<{ loanEnded?: LoanEnded | null }> = askHello): Promise<LenderSaid[]> {
  const remotes = d?.store?.peek()?.remotes ?? [];
  const n = nodeLenders();
  let peersRead = false;
  const out: LenderSaid[] = [];
  for (const id of [...new Set(ids)]) {
    const r = remotes.find(x => x.id === id);
    if (r) {
      const h = await ask(r, ms).catch(() => null);
      out.push(h ? { name: labelOf(r), answered: true, ended: h.loanEnded } : { name: labelOf(r), answered: false });
      continue;
    }
    const p = n.lenders.find(x => x.id === id);
    if (!p) continue;
    if (!peersRead) {
      peersRead = true;
      await n.read?.().catch(() => undefined);
    }
    const h = peerHello(id);
    out.push(h ? { name: p.name, answered: true, ended: h.loanEnded } : { name: p.name, answered: false });
  }
  return out;
}

/**
 * Whether the one lender asked (`said`, from lendersSay) ended its loan to this PC itself around `faultAt` (ms): a reason
 * other than its RPC server stopping (src/maxlend.ts stoppedWords), which may be its RAM running out.
 */
export function lenderChoseEnd(said: LenderSaid[], faultAt: number): boolean {
  const s = said[0];
  if (!s?.answered || !s.ended || /^its RPC server /.test(s.ended.why)) return false;
  return lenderEnd([s], faultAt).lender;
}

/** Whether a runner's stop at `faultAt` (ms) was a lender's, with the words (src/loanend.ts lenderEnd), its lenders asked now. */
export const lenderEndOf = async (ids: string[], faultAt: number, ask?: Parameters<typeof lendersSay>[2]): Promise<{ lender: boolean; words: string }> => lenderEnd(await lendersSay(ids, 4000, ask), faultAt);

/** Why the last stream to linked PC `id` failed or ended ('' when none did). */
export const lastFault = (id: string) => ports.get(id)?.last ?? '';

/**
 * For a chat model about to load: the --rpc addresses of the PCs that lend now, and a line for each that does not.
 * Each is asked first (one stream opened and closed), so a PC that refuses is left out instead of failing the load.
 */
export interface MaxLoad {
  endpoints: string[];
  lent: string[];
  /** The linked PC ids of `lent`, same order: later steps find a lender by id, not by a name another PC may share or the cluster may no longer list. */
  ids?: string[];
  /** Whether each of `endpoints` (same order) is an unencrypted stream for this load; unset: all sealed. */
  plain?: boolean[];
  notes: string[];
  /** The llama.cpp build every PC in the set runs (this PC's runner must be that one); unset: nothing borrowed. */
  build?: string;
  /** Runners still to install before the other PCs can lend: asked first, never installed by this. */
  needs?: Need[];
  /** The load must not start (plain words): another model here holds the lenders now. */
  refuse?: string;
}

/**
 * `lend`: the model's bytes, the most the load may put on any one lender (sent as each stream opens; unset: none sent).
 * `wanted`: whether this load asks for unencrypted streams (the host's choice, plainWanted).
 */
export async function rpcFor(pcs = maxPcs(), host: Option[] = d.runner?.options?.() ?? [], lend?: number, wanted: { plain: boolean } = plainWanted()): Promise<MaxLoad> {
  closeStalePorts();
  const endpoints: string[] = [];
  const lent: string[] = [];
  const ids: string[] = [];
  const plains: boolean[] = [];
  for (const r of pcs) {
    if (lend && lend > 0) lendBytes.set(r.id, Math.round(lend));
    else lendBytes.delete(r.id);
  }
  const notes: string[] = [];
  // One build for the whole set (src/runnermatch.ts): what each PC says it can run safely, this PC's own list too.
  const buildOfPin = (pin: string) => d.runner?.runtimes.buildOfPin(pin) ?? '';
  const members: Member[] = [{ name: 'This PC', host: true, options: host }, ...pcs.map(r => ({ id: r.id, name: r.name, host: false, ...optionsOf(runnerOf(r.id), buildOfPin) }))];
  const chosen = pickBuild(members);
  lastMatch = { at: new Date().toISOString(), build: chosen.build, needs: chosen.needs, line: chosen.line };
  if (chosen.line) notes.push(`Max mode: ${chosen.line}`);
  if (chosen.needs.length) return { endpoints, lent, notes, ...(chosen.build ? { build: chosen.build } : {}), needs: chosen.needs };
  const mine = chosen.build ?? '';
  // The host's one choice for every lender of this load (plainWanted): each is asked that way first.
  const want = wanted.plain;
  const asked: { r: Remote; plain: boolean }[] = [];
  for (const r of pcs.filter(x => chosen.lenderIds.includes(x.id))) {
    const clash = buildClash(mine, labelOf(r), runnerOf(r.id)?.rpc);
    if (clash) {
      notes.push(`Max mode: ${clash}`);
      continue;
    }
    try {
      const { socket, plain, ended } = await openWire(r, OPEN_MS, mine, want);
      socket.destroy();
      ended();
      asked.push({ r, plain });
    } catch (e) {
      notes.push(`Max mode: ${(e as Error).message}`);
    }
  }
  // All or nothing: unencrypted only when every lender that answered agreed; one that answered sealed (an older TOMLIN
  // that still needs its own permission, or any other reason) keeps the whole load encrypted, and is named.
  const kept = want ? asked.filter(x => !x.plain).map(x => labelOf(x.r)) : [];
  const plain = want && asked.length > 0 && !kept.length;
  keptLast = kept.length ? { at: new Date().toISOString(), names: kept } : null;
  // Said with the load, so a speed read from it is never taken for a sealed one; in this PC's log too, every load.
  const all = asked.map(x => `"${labelOf(x.r)}"`).join(' and ');
  if (plain) notes.push(`Max mode: the links to ${all} are NOT encrypted for this load (this PC chose Not encrypted): faster on the network, readable on the home network.`);
  else if (kept.length) notes.push(`Max mode: ${keptWords(kept)}.`);
  const allLog = asked.map(x => pcLog(x.r)).join(' and ');
  const keptLog = want ? asked.filter(x => !x.plain).map(x => pcLog(x.r)) : [];
  if (asked.length) log.info('max', plain ? `The links to ${allLog} for this load are NOT encrypted (this PC chose Not encrypted).` : `The links to ${allLog} for this load are encrypted (sealed)${kept.length ? `: ${keptWords(keptLog)}` : ''}.`);
  for (const { r } of asked) {
    loadPlain.set(r.id, plain);
    endpoints.push(`127.0.0.1:${await portFor(r)}`);
    lent.push(labelOf(r));
    ids.push(r.id);
    plains.push(plain);
  }
  return { endpoints, lent, ids, ...(plain ? { plain: plains } : {}), notes, ...(chosen.build && endpoints.length ? { build: chosen.build } : {}) };
}

/** Whether any of `pcs` lends a graphics card (its hello says it has one): a dense model too big for this PC's card gains from one. */
export const lendsCard = (pcs: Remote[], hello: (id: string) => HelloLook = helloNow): boolean =>
  pcs.some(r => {
    const m = hello(r.id)?.memory as { cards?: { count?: unknown }; gpu?: { total?: unknown; used?: unknown } | null } | null | undefined;
    if (!(Number(m?.cards?.count) > 0)) return false;
    // A card its own models fill is no card to lend (1 Dec 2026: Worker PC's, 0.2 GB free under Qwen3-Coder, was borrowed
    // for Mistral and the load crashed). Room unknown (an older hello): counted, as before.
    const total = Number(m?.gpu?.total);
    const used = Number(m?.gpu?.used);
    return !(total > 0 && Number.isFinite(used)) || total - used >= LEND_CARD_ROOM;
  });
/** The least free room on a lender's card for it to count as a card to borrow (its 1.5 GB kept free and a layer or two). */
export const LEND_CARD_ROOM = 2 * 2 ** 30;

/**
 * Max mode for a chat model about to load (`model`, its name): null with no PC to borrow from; otherwise rpcFor those PCs, and a note when TOMLIN_MAX names none saved here. Every load writes one line to the log, borrowed or not (2 Nov: two
 * loads left no word, and a split that never happened could not be told from one refused).
 * `alone`: how the model fits this PC by itself. With it, a model that fits well alone is not split (src/cluster/engine.ts
 * borrowRule: a split of a model that fits one PC was slower, 3 and 14 Nov 2026); the log says which way it went and why.
 * TOMLIN_MAX naming PCs skips that rule (the speed tests force a split with it).
 */
export async function maxLoad(model: string, said = process.env.TOMLIN_MAX ?? '', pcs = maxPcs(said), ask: (pcs: Remote[], host?: Option[], lend?: number) => Promise<MaxLoad> = rpcFor, host?: Option[], o: { alone?: AloneFacts; hello?: (id: string) => HelloLook; maxOff?: boolean; cluster?: ClusterSet; lend?: number } = {}): Promise<MaxLoad | null> {
  // Max off borrows nothing (L34: Mistral split over two linked PCs with the chat's Max switch off). Only a saved
  // Cluster, its own switch, or TOMLIN_MAX naming PCs borrows for a load the Max switch did not ask for.
  // A cluster the PC this node works for switched on here (src/jobrun/peercluster.ts) borrows like a saved Cluster: the
  // work sent here (chats, loads, agents) never carries a Max switch, and that PC may be off.
  if (o.maxOff && namesNone(said) && !hasCluster('cluster' in o ? o.cluster : d?.store?.peek()?.cluster) && !nodeLenders().on) {
    if (pcs.length) log.info('max', `${model}: not borrowed, runs on this PC alone: Max mode is off for this load.`);
    return null;
  }
  // "1", "on", "true" or "yes" only switches Max mode on (a lending PC): it names no PC to borrow from (3 Nov, the
  // Worker PC noted "no linked PC here is called "1"" on every load).
  // A switched-on cluster whose members cannot lend now: said by name, never a silent load on this PC alone.
  // A cluster this PC stays out of is not for loads here: its gaps are about its loader, said on the Cluster page.
  const gaps = namesNone(said) && !d?.store?.peek()?.cluster?.out ? clusterGaps(undefined, o.hello) : [];
  if (namesNone(said) && !pcs.length) {
    if (!gaps.length) return null;
    log.info('max', `${model}: the cluster is on but no member can lend, so it runs on this PC alone. ${gaps.join(' ')}`);
    return { endpoints: [], lent: [], notes: gaps };
  }
  const named = said.split(',').map(x => x.trim()).filter(Boolean).map(x => `"${x}"`).join(' or ');
  // The PCs as the log names them (src/pclog.ts).
  const who = pcs.map(r => pcLog(r)).join(' and ');
  let why = '';
  if (pcs.length && namesNone(said) && o.alone) {
    const rule = borrowRule(o.alone, lendsCard(pcs, o.hello));
    if (!rule.borrow) {
      log.info('max', `${model}: not borrowed, runs on this PC alone (${who} allow${pcs.length === 1 ? 's' : ''} it): ${rule.words}.`);
      return { endpoints: [], lent: [], notes: [`Max mode: not used for ${model}: ${rule.words}.`] };
    }
    why = ` Why: ${rule.words}.`;
  }
  const busy = pcs.length ? loanBusyWhy(model) : '';
  if (busy) {
    log.info('max', `${model}: load refused before it started: ${busy}`);
    return { endpoints: [], lent: [], notes: [], refuse: busy };
  }
  const asked: MaxLoad = pcs.length ? await ask(pcs, host, o.lend) : { endpoints: [], lent: [], notes: [`Max mode: no linked PC here is called ${named} (TOMLIN_MAX names linked PCs by their name or id, with commas between).`] };
  const max: MaxLoad = gaps.length ? { ...asked, notes: [...gaps, ...asked.notes] } : asked;
  const got = max.lent.length ? `borrowing ${max.lent.map(n => `"${n}"`).join(' and ')} (--rpc ${max.endpoints.join(',')})` : 'nothing borrowed';
  log.info('max', `${model}: ${got}.${why}${max.notes.length ? ` ${max.notes.join(' ')}` : ''}`);
  if (max.endpoints.length) lastBorrower = model;
  return max;
}
