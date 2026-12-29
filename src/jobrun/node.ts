// This PC as a node for other PCs: its share settings and its worker door. Linking other PCs to this one is
// linking.ts; giving way to its owner ("I need to use the pc") is giveway.ts.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, renameSync, statSync, writeFile, writeFileSync } from 'node:fs';
import { access, appendFile, readFile, rename, writeFile as writeFileNow } from 'node:fs/promises';
import { TooLarge, readBody } from '../bodyread.ts';
import { COMPUTE_BODY, COMPUTE_DOOR, appThreads, cleanThreadsChoice, threadChoicesFor } from '../compute.ts';
import { GPU_BODY, GPU_DOOR, gpuHooks } from '../gpu.ts';
import { agreeGpu, compilerPlaces } from '../gpucompiler.ts';
import { callWords, cleanWebAsk, WEB_ROUNDS, WEB_TOOLS, WebTurn } from '../webtools.ts';
import { webGuard } from '../promptscan.ts';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { availableParallelism, cpus, freemem, networkInterfaces, totalmem } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import * as share from '../share.ts';
import { keepLinkSocketsOpen } from '../sockettimeouts.ts';
import * as link from '../link.ts';
import * as guestpass from '../guestpass.ts';
import * as peerlink from '../peerlink.ts';
import * as nodeline from '../nodeline.ts';
import * as slotsLib from '../slots.ts';
import { callingWords, everyFew, noteTemplate, paced, runnerFetch, type AskOpts, type ChatTurn, type ToolBox } from '../engine.ts';
import * as tooltalk from './tooltalk.ts';
import { TOOL_PICS_BYTES } from '../toolpics.ts';
import { LOOP_WAIT_MS, LoopWaits, nodeAsks } from './loopask.ts';
import { runnerHeaders } from '../runnerkeys.ts';
import { startedPlain } from '../llama.ts';
import * as brains from '../brains.ts';
import { checkMessage, REFUSAL } from '../filter.ts';
import * as nodestaff from '../nodestaff.ts';
import { leftWords, ownWorkWords } from '../loadrules.ts';
import { assignedTo } from '../assigned.ts';
import type { Place } from '../runners.ts';
import * as carry from '../carry.ts';
import { VIDEO_MODELS } from '../videomodels.ts';
import * as runnerpush from '../runnerpush.ts';
import * as runset from '../runset.ts';
import { CONTEXT_SIZES, planWebContext } from '../webctx.ts';
import * as owner from '../owner.ts';
import * as update from '../update.ts';
import * as stickupdate from '../stickupdate.ts';
import { linuxSide } from '../linuxupdate.ts';
import { STICK_OFF_ASK, STICK_OFF_DOOR, USED_MINUTES, linuxOffWhy, powerOffSide, shutdownArgs } from '../poweroff.ts';
import { PERM_KEYS, permSetSide, type PermKey } from '../permset.ts';
import * as adminkey from '../adminkey.ts';
import * as usbnode from '../usbnode.ts';
import * as usbadmin from '../usbadmin.ts';
import { startScreen } from '../usbscreen.ts';
import { lastStart } from '../worker.ts';
import { loads } from '../loadlog.ts';
import { cleanRid, GUEST_KEPT, HOST_KEPT, Outbox, replayOf, type Follower, type Kept, type Lock } from '../outbox.ts';
import { inScope, scope } from '../meter.ts';
import { log, notSaved } from '../log.ts';
import { hostLog } from '../pclog.ts';
import { faultHook } from '../faults.ts';
import { PICTURE_DROP_MS, unloadWhileLocked } from '../picturelock.ts';
import { type Send, d, sleep } from './shared.ts';
import { ownInProgress, rootJobsNow } from '../updatebusy.ts';
import { holdWhile } from './lendhold.ts';
import { brainForRef } from './who.ts';
import { actionBusy } from './actions.ts';
import { comeBack, goAway } from './giveway.ts';
import { awake, nodeBusy } from '../keepawake.ts';
import { agentDoor, linksAreRead } from '../agentdoor.ts';
import { borrowerStillLinked, endLoan, lendView, lentTo, loanBusyNow, loanEndedFor, maxUpgrade } from './maxnode.ts';
import { maxPcs, setNodeLenders } from './maxhost.ts';
import { hasCluster } from '../cluster/members.ts';
import * as peercluster from './peercluster.ts';
import { clusterTestUpgrade, isClusterTest } from '../cluster/testdoor.ts';
import { checkSpeed, speedTestRunning } from '../speedtest.ts';
import { hookRam, ramSeen } from './ramnode.ts';
import { nodeTestDeps } from '../cluster/testdoornode.ts';
import { PresenceReader, cacheDirOf, cleanLendIdle, linuxDesktop, nobodyThere, presenceWords, pruneCache } from '../maxlend.ts';
import { oncePerFile } from '../models.ts';
import { VIDEO_MAKE, VIDEO_MAKE_BODY, VideoNode } from '../videolink.ts';
import { DRAW_BODY, DRAW_REFS_CAN, cleanRefImages } from '../drawrefs.ts';
import { PROMPT_MOST } from '../cards.ts';
import { adapterKind } from '../linkhelp.ts';
import { startDiskLog } from '../disklog.ts';
import { keptNow as stickKeeps, memBreakdown } from '../memlog.ts';
import { startReadings } from '../worklog.ts';
import { DOORS } from './doors/table.ts';
import { holdPreload, LINKED_WORK_DOORS } from '../preload.ts';
import { clockNode } from './clocknode.ts';
import { WIN_ASK_FILE, cleanClockMode } from '../clocksync.ts';
import { pair } from './doors/pairing.ts';
import { RULES_CAN, withAskerRules } from '../rules.ts';
import { OwnCpu } from '../ownuse.ts';
import { appUseWords, appUsesNow } from '../appuse.ts';

/** A change a linked PC made here, or one made for it, that the owner may want to read later: in the window and the log. */
const noted = (line: string) => {
  console.log(line);
  log.info('node', line);
};

// ---- This PC as a worker for other PCs (off unless its owner turns it on) ----

export let shareState: share.ShareState = { ...share.DEFAULT_SHARE };
/** The network clock here (src/jobrun/clocknode.ts): the gap a host's hello shows, the switch, the door that sets it. */
const clockHere = clockNode({
  mode: () => cleanClockMode(shareState.clockSync),
  pcName: () => shareState.name,
  askFile: () => join(d.store.dir, WIN_ASK_FILE),
  stick: () => !!usbStick,
  warn: line => {
    console.log(line);
    log.warn('clock', line);
  },
  info: line => {
    console.log(line);
    log.info('clock', line);
  },
});
let shareServer: Server | null = null;
let shareError = '';
const guard = new share.PinGuard();
/** Bytes of sealed requests being read before their seal is checked (S4): per link and in all. */
const bodies = new share.BodyBudget();
/** The same for requests that did not prove their link first (a host too old to send the proof): a smaller room apart. */
const unprovenBodies = new share.BodyBudget(40 << 20, 48 << 20);
/**
 * The most characters of a whole chat this PC takes in one request (src/brains.ts chatCharsFor): from the largest context
 * it runs a chat model with, as loaded now or as set. Said in its hello, so a host fits a chat to it before it sends.
 */
async function chatCharsHere(): Promise<number> {
  const s = await d.store.settings();
  let most = 0;
  for (const m of d.chatList()) {
    const p = d.runnerFor(m.id);
    most = Math.max(most, (p?.view.state === 'connected' ? d.runOn(p) : d.runOf(s, m.id)).ctx);
  }
  return brains.chatCharsFor(most);
}
/** The bytes of a chat request for that many characters: sealed (base64), JSON-escaped, and up to 3 bytes a character. */
const chatBytesFor = (chars: number) => Math.max(600_000, chars * 4 + 65_536);
/** Room a tool's result is given past a chat's for the pictures it may bring (src/toolpics.ts TOOL_PICS_BYTES, as base64). */
const TOOL_RESULT_PICS_BODY = Math.ceil((TOOL_PICS_BYTES * 4) / 3) + 65_536;
/**
 * Link-request nonces already answered (the newest PAIR_NONCES_KEPT): a request sent twice is refused. Kept on the disk
 * too (keepPairNonces), so a guest's link request recorded on the network cannot be sent again after a restart: a guest
 * pass is not used up by a link, so that copy would otherwise still pass and push the guest's working link off.
 */
const pairNonces = new Set<string>();
export const PAIR_NONCES_KEPT = 2000;
let pairFile: string | null = null;
let pairLines = 0;
/** Keeps the nonces in `file` from now on, and takes back the ones kept there. */
export function keepPairNonces(file: string): void {
  pairFile = file;
  pairNonces.clear();
  try {
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) if (isPairNonce(line.trim())) pairNonces.add(line.trim());
  } catch {
    // No file yet: none answered before.
  }
  while (pairNonces.size > PAIR_NONCES_KEPT) pairNonces.delete(pairNonces.values().next().value!);
  writePairNonces();
}
const isPairNonce = (n: string) => /^[\w+/=-]{8,64}$/.test(n);
function writePairNonces(): void {
  if (!pairFile) return;
  try {
    writeFileSync(`${pairFile}.new`, [...pairNonces].map(n => `${n}\n`).join(''));
    renameSync(`${pairFile}.new`, pairFile);
    pairLines = pairNonces.size;
  } catch (e) {
    // The disk refused: they are still held here while this app runs.
    notSaved('link', pairFile)(e);
  }
}
/** The nonce file's writes while the app runs, one after another, so a rewrite never loses a line added meanwhile. */
let pairDisk: Promise<void> = Promise.resolve();
/** As writePairNonces, without holding up the thread: for a link door. */
async function rewritePairNonces(file: string): Promise<void> {
  await writeFileNow(`${file}.new`, [...pairNonces].map(n => `${n}\n`).join(''));
  await rename(`${file}.new`, file);
  pairLines = pairNonces.size;
}
/**
 * True when `nonce` is new: it is held at once (a second request with it, even one that comes while this one waits on
 * the disk, is refused), then kept on the disk before this answers.
 */
export async function usePairNonce(nonce: string): Promise<boolean> {
  if (!isPairNonce(nonce) || pairNonces.has(nonce)) return false;
  pairNonces.add(nonce);
  if (pairNonces.size > PAIR_NONCES_KEPT) pairNonces.delete(pairNonces.values().next().value!);
  const file = pairFile;
  if (file) {
    // Kept before the link is made (the link door waits for it), so a crash right after cannot let it be sent again.
    await (pairDisk = pairDisk.then(async () => {
      try {
        await appendFile(file, `${nonce}\n`);
        if (++pairLines > PAIR_NONCES_KEPT * 2) await rewritePairNonces(file);
      } catch (e) {
        // Held here while this app runs.
        notSaved('link', file)(e);
      }
    }));
  }
  return true;
}

export function lanAddresses(): string[] {
  return lanList().map(n => n.address);
}

/** This PC's home-network addresses with the connection each is on ("Wi-Fi", "Ethernet"), as Windows names them. */
export function lanList(): { address: string; via: string }[] {
  return Object.entries(networkInterfaces()).flatMap(([via, list]) => (list ?? [])
    .filter(n => n.family === 'IPv4' && !n.internal && share.isPrivateAddress(n.address))
    .map(n => ({ address: n.address, via })));
}

/**
 * For an admin's hello, the cluster part (src/cluster/loader.ts): the linked PCs this PC would borrow from now for a model
 * too big for it (its own links and its own cluster, read as its own Max mode reads them), and the name of the network
 * adapter the request came in on, so the host can tell a wired PC from one on Wi-Fi. A host that stays out of its
 * cluster needs both to pick this PC to load the model. A guest is never told.
 */
function clusterHello(local: string | undefined): { borrows: string[]; via: string; hosts: boolean } {
  const at = String(local ?? '').replace(/^::ffff:/, '');
  // `hosts`: it can run a cluster the PC it works for sets here, over direct links that PC introduces
  // (src/jobrun/peercluster.ts); then that PC sets it up and the work it sends here borrows. `borrows` stays the PCs
  // linked here by hand that allow lending (the older way: work sent here with no Cluster saved here borrows nothing).
  // Work sent here never carries a Max switch, so it borrows only through a Cluster switched on here (src/jobrun/maxhost.ts
  // maxLoad): with none, the list is empty, and the PC picking a loader is told to switch one on here, not that it would.
  const own = d.store.peek()?.cluster;
  const borrows = hasCluster(own) && own.on && !own.out ? maxPcs().map(r => r.id) : [];
  return { borrows, via: lanList().find(n => n.address === at)?.via ?? '', hosts: carry.cleanAllow(shareState.allow).peer === true };
}

/** True while the node port is open for other PCs (the link helper's checklist). */
export const shareListening = () => !!shareServer;

export function shareView() {
  return { claims: claimsWaiting(), on: shareState.on, listening: !!shareServer, error: shareError, linkPaused: guard.pausedFor(), port: shareState.port, name: shareState.name, code: shareState.code, pinOn: shareState.pinOn, pin: shareState.pinOn ? shareState.pin : '', addresses: lanList().map(n => ({ address: `${n.address}:${shareState.port}`, via: n.via, kind: adapterKind(n.via) })), paired: shareState.paired.map(({ name, at, key, hash, role, passId, expires }) => ({ name, at, old: !key, id: String(hash ?? '').slice(0, 12), ...(role === 'guest' ? { guest: true, passId, expires: expires ?? null } : {}) })), passes: guestpass.passView(shareState.passes, Date.now(), shareState.paired), passNodes: passHooks.nodes(), passesMade: !!shareState.passGen, passLastLength: shareState.passLastLength ?? 'week', peerLinks: peerHooks.view(), peersHere: peersHereView(), renewLengths: guestpass.RENEW_LENGTHS, line: line.view(id => d.chatList().find(m => m.id === id)?.name ?? pictureName(d.pictureModels().find(m => m.id === id)) ?? id), guestCaps: nodeline.cleanCaps(shareState.guestCaps), hostFirst: shareState.hostFirst !== false, atOnce: slotsLib.cleanAtOnce(shareState.atOnce), slotsNow: d.chatList().filter(m => d.runnerFor(m.id)?.view.state === 'connected').map(m => ({ name: m.name, slots: d.slotsOf?.(m.id) ?? 1, note: d.slotNote?.(m.id) ?? '' })), passAsks: [...ownAsks(), ...(passHooks.asks() as object[])], away: shareState.away?.since ?? null, autostart, appLock: d.appLockOn(), allow: myAllow(), gpuCompiler: { windows: process.platform === 'win32', agreed: shareState.gpuCompilerAgreed ?? null }, computeThreads: computeThreadsView(), kept: keptNow, projects: projectsNow.map(({ key, name, at, files, backups, folder }) => ({ key, name, at, files, backups, folder })), restarts: d.update.restarts, updated: shareState.updated?.version === d.version ? shareState.updated : null, noPin: !d.appLockOn() && !!shareState.noPin, clock: clockHere.view(), lastLinked: shareState.lastLinked ?? null, inUse: linkedUse(), runChanges, permChanges, lend: lendView(), freeUnused: nodestaff.cleanFreeUnused(shareState.freeUnused), usbNode: !!usbStick || shareState.usbNode === true, shareable: [...oncePerFile(d.chatList()).map(m => ({ id: m.id, name: m.name, bytes: m.bytes, kind: 'chat' })), ...d.pictureModels().filter(m => m.installed).map(m => ({ id: m.id, name: pictureName(m), bytes: m.bytes ?? 0, kind: 'image' }))] };
}

/** Requests for more time from guests on passes made here (the node's own), for this PC's page. */
function ownAsks() {
  return (shareState.passAsks ?? []).filter(a => !a.answer && !a.by).map(a => ({ pc: null, pcName: shareState.name, id: a.id, name: a.name, expired: a.expired, text: a.text, at: a.at, defaultLength: shareState.passLastLength ?? 'week' }));
}

/** Restore points kept here for linked PCs (whose, how many), read again after one comes in and once a minute. */
let keptNow: Awaited<ReturnType<typeof carry.keptHere>> = [];
/** Run settings linked PCs changed here since TOMLIN started, newest first (shown on this PC's Network page). */
const runChanges: { model: string; name: string; draft: string; draftName: string; by: string; at: string }[] = [];
/** Permissions a linked host changed here since TOMLIN started (src/permset.ts), newest first: on this PC's Network page. */
const permChanges: { said: string; at: string }[] = [];
/** Linked PCs' projects backed up here (a git repository for each), for this page. */
let projectsNow: Awaited<ReturnType<typeof carry.projectsHere>> = [];
const readKept = () => Promise.all([
  carry.keptHere(d.carry.keptRoot).then(k => void (keptNow = k), () => undefined),
  carry.projectsHere(d.carry.keptRoot).then(k => void (projectsNow = k), () => undefined),
]);

/** The threads an app's CPU job may use here: this PC's logical processors, by its owner's "CPU threads apps may use". */
export const computeThreadsHere = () => appThreads(availableParallelism(), shareState.computeThreads);
/** That setting for the page: the choice, the choices this PC offers (numbers below its logical processors), the threads now. */
export const computeThreadsView = () => ({ choice: cleanThreadsChoice(shareState.computeThreads), choices: threadChoicesFor(availableParallelism()), now: computeThreadsHere() });

/**
 * For the lock screen: whether this PC is a node, since when (and until when) it is logged out, the request sent to the
 * main PC and its answer, and an update coming in ("Keep this window open").
 */
export function nodeView() {
  const a = shareState.ask;
  // ends: when it starts again by itself (its end, or 12 hours from the start when none is set or it was set later), for
  // the page's note; until: its end as set, never past that most (an older lockout set to 24 hours ends at 12).
  const ends = share.awayEnds(shareState.away);
  return { on: shareState.on, away: shareState.away?.since ?? null, until: shareState.away?.until && !Number.isNaN(ends) ? new Date(ends).toISOString() : null, ends: Number.isNaN(ends) ? null : new Date(ends).toISOString(), name: shareState.name, ask: a ? { hours: a.hours, at: a.at, answer: a.answer ?? null, by: a.by ?? null, answeredAt: a.answeredAt ?? null, forceAt: a.forceAt ?? null, forced: a.forced ?? null, seen: askSeen === a.at } : null, use: shareState.on ? useNow() : null, updating: updateNode?.incoming() ?? null, version: d.version, build: update.shortBuild(d.build()) };
}

/** TOMLIN's processor use here (TOMLIN and the runners it started), read while the lock screen asks (src/ownuse.ts). */
const ownCpu = new OwnCpu();
/** "TOMLIN is using": its processor share, and the graphics card's share its models use (the sampler's engine readings). */
function useNow(): { cpu: number | null; gpu: number | null; card: boolean; apps: string[] } {
  const pids = [process.pid, ...d.loadedChats().map(id => d.runnerFor(id)?.view.pid ?? 0), d.imagePane.view.pid ?? 0].filter(p => p > 0);
  const m = d.memory() as { gpu?: unknown; load?: { models?: number | null } } | null;
  // What apps say they run here themselves (2.4.2, src/appuse.ts): TOMLIN's own figures leave that out.
  return { cpu: ownCpu.get(pids), gpu: m?.load?.models ?? null, card: !!m?.gpu, apps: appUsesNow().map(appUseWords) };
}

/** The request the main PC has read in this PC's hello (its `at`): the lock screen says "the host has it". */
let askSeen: string | null = null;
/** Told by the hello door when the main PC has read a request: once each, and logged. */
export function askReadByHost(at: string, by: string): void {
  if (askSeen === at || shareState.ask?.at !== at) return;
  askSeen = at;
  log.info('node', `"${by}" has the request: ${share.askText(shareState.ask.hours)}.`);
}

/**
 * "Send now" on the lock screen (no PIN): "I need to use this PC, halt all use for N hours". Hosting takes no new work
 * from now (the main PC reads it in its next hello: within a minute, at once while its page is open, and logs it); the
 * work already running gets ASK_FORCE_MS to finish and save; then whatever still runs is stopped, as Stop would, and the
 * models are let go. The hours off count from that stop. Logged here and on the main PC. (2.4.2: before, the request
 * waited on the main PC's yes, and nothing happened when it never arrived.)
 */
export async function askHost(hoursIn: unknown): Promise<{ ok: true } | { error: string }> {
  await shareLoaded;
  if (!shareState.on) return { error: 'This PC is not a node, so there is no host to ask.' };
  const hours = share.cleanAskHours(hoursIn);
  if (!hours) return { error: `Pick ${share.ASK_HOURS.join(', ')} hours.` };
  if (shareState.away) return { error: 'TOMLIN is logged out here already: the PC is yours.' };
  const at = new Date();
  const forceAt = new Date(at.getTime() + share.ASK_FORCE_MS);
  const { goAway } = await import('./giveway.ts');
  const r = await goAway(share.askUntil(hours, forceAt.getTime()), { ask: { hours, at: at.toISOString(), forceAt: forceAt.toISOString() } });
  if ('error' in r) return r;
  log.info('node', `Someone at this PC asked the host: ${share.askText(hours)}. No new work from now; the work running has ${share.ASK_FORCE_MS / 1000} seconds to finish and save, then it is stopped.`);
  forceWhenDue();
  return { ok: true };
}

/** The timer that stops the work still running when a request's minute runs out. */
let forceTimer: ReturnType<typeof setTimeout> | null = null;
/** Sets (or sets again) the timer for the request; at start, one whose minute ran out while TOMLIN was closed stops at once. */
export function forceWhenDue(): void {
  if (forceTimer) clearTimeout(forceTimer);
  forceTimer = null;
  const a = shareState.ask;
  if (!a?.forceAt || a.forced) return;
  const left = Date.parse(a.forceAt) - Date.now();
  // At 55 s the work running is told to save and stop; at 60 s whatever still runs is ended.
  if (left > share.ASK_WRAP_MS) forceTimer = setTimeout(() => void wrapUp(a.at), left - share.ASK_WRAP_MS);
  else forceTimer = setTimeout(() => forceLogged(a.at), Math.max(0, left));
  forceTimer.unref?.();
}

/** 55 s: the work running for linked PCs is stopped as Stop does (an answer ends with what it wrote; a step saves what it has). */
function wrapUp(at: string): void {
  forceTimer = null;
  const a = shareState.ask;
  if (!a || a.at !== at || a.forced) return;
  const still = serving.size + lending.size;
  if (shareState.away && still) {
    box.stopAll();
    log.info('node', `${share.ASK_WRAP_MS / 1000} seconds left: the work still running for linked PCs (${still}) was told to save and stop.`);
  }
  forceTimer = setTimeout(() => forceLogged(at), Math.max(0, Date.parse(a.forceAt ?? '') - Date.now()));
  forceTimer.unref?.();
}

/**
 * The work this PC runs for linked PCs, ended as Stop would end it, and waited on up to 20 s to let go ("Update now
 * anyway" and "Shut down anyway" on the admin PC). Its own owner's work is never ended this way.
 */
async function endLinkedWork(): Promise<void> {
  box.stopAll();
  for (const t0 = Date.now(); (serving.size > 0 || lending.size > 0) && Date.now() - t0 < 20_000; ) await sleep(250);
}

/**
 * The minute's stop, run from its timer: a stop that fails is logged with why. Before, it was let go unseen, the request
 * was never marked stopped, and the node went on telling the main PC of it.
 */
function forceLogged(at: string): void {
  forceNow(at).catch(e => log.warn('node', `The stop at the end of the minute did not finish: ${(e as Error).message}`));
}

async function forceNow(at: string): Promise<void> {
  forceTimer = null;
  const a = shareState.ask;
  if (!a || a.at !== at || !share.askForceDue(a)) return;
  const still = serving.size + lending.size;
  // 60 s: what is still running is ended hard: its models are let go now, whatever they are doing. An unload that fails
  // is logged and the stop still counts, so the hours off start and the request is not told again.
  if (shareState.away && still) await d.unloadAll(() => !!shareState.away).catch(e => log.warn('node', `The minute is up, but the models could not all be let go: ${(e as Error).message}`));
  // The hours off count from now; kept as they are when the person extended them already.
  const until = share.askUntil(a.hours);
  const away = shareState.away;
  await share.changeSaved(shareState, { ask: { ...a, forced: new Date().toISOString() }, ...(away && (!away.until || Date.parse(away.until) < Date.parse(until)) ? { away: { ...away, until } } : {}) }, saveShare);
  log.info('node', `The minute is up: ${still ? `ended ${still} piece${still === 1 ? '' : 's'} of work still running for linked PCs` : 'nothing was still running'}; the models are let go. TOMLIN is off here until ${new Date(shareState.away?.until ?? until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`);
}

/** "Extend" on the lock screen while TOMLIN is off here: `hours` more, no PIN (the PC is its owner's for that time). */
export async function extendAway(hoursIn: unknown): Promise<{ ok: true } | { error: string }> {
  await shareLoaded;
  const hours = share.cleanAskHours(hoursIn);
  if (!hours) return { error: `Pick ${share.ASK_HOURS.join(', ')} hours.` };
  const away = shareState.away;
  if (!away) return { error: 'TOMLIN is not off here, so there is nothing to extend.' };
  const until = share.extendUntil(away.until, hours, Date.now(), away.since);
  const at = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  // At most 12 hours from when it began: an Extend that would not move the end later (or would end it now) changes nothing.
  if (Date.parse(until) <= Math.max(Date.now(), away.until ? Date.parse(away.until) : 0)) return { error: `A lockout can last at most 12 hours from when it began (${at(away.since)}), so it cannot be extended.${away.until ? ` It ends at ${at(new Date(share.awayEnds(away)).toISOString())}.` : ''}` };
  await share.changeSaved(shareState, { away: { ...away, until } }, saveShare);
  if (Date.parse(until) < Date.now() + hours * 3600_000 - 60_000 && Date.parse(until) - Date.parse(away.since) >= share.AWAY_MOST_MS - 60_000) log.info('node', `Extend stopped at the most a halt can run (12 hours from when it stopped): TOMLIN is off until ${at(until)}.`);
  log.info('node', `The person at this PC extended the time off by ${hours} hour${hours === 1 ? '' : 's'}: TOMLIN is off until ${new Date(until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`);
  return { ok: true };
}

/**
 * Change time on the admin's lockout card: a new end for the lockout here, sooner or later, but never past 12 hours from
 * when it began (share.awayEndAsked). From this PC's own page (with its app lock PIN, as Remove lock) or from an admin
 * PC over its link (/worker/away-end, refused to a guest as /worker/back is). `by`: who changed it, for the log.
 */
export async function setAwayEnd(untilIn: unknown, by: string): Promise<{ ok: true; until: string } | { error: string }> {
  await shareLoaded;
  const away = shareState.away;
  const asked = share.awayEndAsked(untilIn, away);
  if ('error' in asked || !away) return { error: 'error' in asked ? asked.error : 'TOMLIN is not locked out there.' };
  await share.changeSaved(shareState, { away: { ...away, until: asked.until } }, saveShare);
  log.info('node', `${by} changed the lockout here: TOMLIN is off until ${new Date(asked.until).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}, then starts again by itself.`);
  return { ok: true, until: asked.until };
}

/** When the TOMLIN running here was put here: its update from a linked PC, else when its folder was made. */
let folderMade: string | null = null;
function installedAt(): string | null {
  if (shareState.updated?.version === d.version) return shareState.updated.at;
  if (folderMade === null) {
    try {
      folderMade = statSync(d.update.root).birthtime.toISOString();
    } catch {
      folderMade = '';
    }
  }
  return folderMade || null;
}

/** Saves this PC's sharing state (`state`: a changed copy saved before it is made the state here, src/jobrun/giveway.ts). */
export async function saveShare(state: share.ShareState = shareState) {
  await d.store.writeJson('share.json', state);
}

/** Set once share.json has been read at start: a change asked for before that waits, so it never saves the defaults over it. */
let shareRead: () => void = () => undefined;
export const shareLoaded = new Promise<void>(r => (shareRead = r));

/** The setup code's key, worked out once per code and PIN (scrypt takes about 0.1 s and much memory). */
let pairKeyNow: { code: string; pin: string; key: Promise<Buffer> } | null = null;
function nodePairKey(): Promise<Buffer> {
  const pin = shareState.pinOn ? shareState.pin : '';
  if (!pairKeyNow || pairKeyNow.code !== shareState.code || pairKeyNow.pin !== pin) pairKeyNow = { code: shareState.code, pin, key: link.pairKey(shareState.code, pin) };
  return pairKeyNow.key;
}

/**
 * What a minted node adds to its whoami (Bootable USB): the tags of its admin keys (never the keys), that it runs from a
 * stick, and its hardware in one line, so the admin's scan lists its own nodes and can say which kind each is.
 */
export function whoamiExtra(): Record<string, unknown> {
  // The stick's id is not a secret: it names the stick on its admin's list, and only the stick's own key proves it.
  if (!usbStick && !shareState.usbNode) return {};
  // Installed on its own Debian (src/installkey.ts): its voucher, for the admin's waiting list (it proves nothing alone:
  // linking still needs this PC's own key).
  return { admin: usbStick ? [adminkey.keyTag(usbStick.adminPub)] : [], ...(usbStick ? { stick: usbStick.stick.id } : {}), ...(usbStick?.voucher ? { voucher: usbStick.voucher } : {}), usb: true, os: process.platform };
}

/**
 * Copying this PC's passes to the nodes it is linked to (src/jobrun/passsync.ts sets these when it starts): `changed`
 * sends them now; `nodes` is each PC a pass can be for, with its models and whether it holds the latest.
 */
/** Set by src/jobrun/peersync.ts (this PC as a host): introducing two linked PCs to each other, ending it, and the page's list. */
export const peerHooks: { introduce: (b: Record<string, unknown>) => Promise<{ status: number; body: Record<string, unknown> }>; remove: (b: Record<string, unknown>) => Promise<{ status: number; body: Record<string, unknown> }>; check: (b: Record<string, unknown>) => Promise<{ status: number; body: Record<string, unknown> }>; copy: (b: Record<string, unknown>) => Promise<{ status: number; body: Record<string, unknown> }>; view: () => unknown } = {
  copy: async () => ({ status: 409, body: { error: 'This PC is not ready to introduce PCs yet.' } }),
  check: async () => ({ status: 409, body: { error: 'This PC is not ready to introduce PCs yet.' } }),
  introduce: async () => ({ status: 409, body: { error: 'This PC is not ready to introduce PCs yet.' } }),
  remove: async () => ({ status: 409, body: { error: 'This PC is not ready to introduce PCs yet.' } }),
  view: () => ({ pairs: [], pcs: [], scopes: [] }),
};

export const passHooks: { changed: () => void; nodes: () => unknown[]; asks: () => unknown[]; answer: (pc: string, b: Record<string, unknown>) => Promise<{ status: number; body: Record<string, unknown> }> } = {
  changed: () => undefined,
  nodes: () => [],
  asks: () => [],
  answer: async () => ({ status: 409, body: { error: 'This PC is not ready to answer requests yet.' } }),
};

/** What a guest's hello says this PC can do (src/guestpass.ts GUEST_DOORS): using its pass's models and pulling updates. */
const GUEST_CAN = ['turns', 'draw', 'draw-outbox', DRAW_REFS_CAN, 'stats', 'models', 'draw-models', 'think', 'outbox', 'usage', 'web', 'give', 'give-signed', 'tooltalk', RULES_CAN];
/** A guest asking for a model its pass does not name. */
const notOnPass = () => ({ error: `your guest pass on "${shareState.name}" does not include that model. Its owner can make a pass that does.`, guest: 'scope' });

// ---- The line (src/nodeline.ts): every request for an answer or a picture from a linked PC waits its turn ----

/**
 * Answers on chat model `id` that may run together here (At once, src/slots.ts): the node's setting, but no more than
 * its runner was started with (1 until it loads again after the setting is turned up). 1: the line, one at a time.
 */
const atOnceFor = (id: string) => Math.min(slotsLib.cleanAtOnce(shareState.atOnce), d.slotsOf?.(id) ?? 1);
const line = new nodeline.NodeLine({ hostFirst: () => shareState.hostFirst !== false, slots: atOnceFor });
/** How long each model's work took here lately: the estimate a waiting PC is told. */
const answerTimes = new nodeline.AnswerTimes();
/** A turn's end, by its request: called once its work ends (or it never started). */
const lineEnds = new Map<ServerResponse, () => void>();
/** Requests whose work started (runFor or drawFor): their end comes from there. */
const lineStarted = new WeakSet<ServerResponse>();
/** The request of each entry still waiting its turn, so the line can see one that went away (the sweep below). */
const lineOwners = new Map<string, ServerResponse>();
/** Woken when the line moves (a turn ended, one left). */
let lineWaiters: (() => void)[] = [];
/** Wakes every request waiting in the line, so each looks again now (a turn ended, one left, or the PC gave way: N2). */
export function lineKick(): void {
  const w = lineWaiters;
  lineWaiters = [];
  for (const f of w) f();
}
function lineEnd(res: ServerResponse): void {
  const end = lineEnds.get(res);
  lineEnds.delete(res);
  end?.();
}
const lineNap = (ms: number) => new Promise<void>(r => {
  const t = setTimeout(r, ms);
  lineWaiters.push(() => { clearTimeout(t); r(); });
});

/** What a request at the head of the line is waiting for, if anything ('go': its turn has come). */
async function lineReady(what: 'chat' | 'picture', b: Record<string, unknown>, guest: boolean, forPc: string, forLink: string): Promise<'go' | { wait: string } | { refuse: string }> {
  const tuning = d.tuneBusy?.() ?? '';
  if (tuning) return { wait: `a speed test is running there (${tuning}).` };
  const want = typeof b.model === 'string' && b.model ? b.model : '';
  const recent = (id: string) => d.usedAt?.(id) ?? null;
  if (what === 'picture') {
    const v = d.imagePane.view;
    if (drawing || d.imageBusy() || (v.state === 'loading' && v.model !== want)) return { wait: 'the picture model there is drawing something else.' };
    // A guest's picture never takes the place of the owner's picture model in use (L3).
    const swap = want && v.state === 'connected' && v.model && v.model !== want && pictureFor?.id !== v.model ? v.model : '';
    if (guest && swap && (recent(swap) ?? 0) > Date.now() - nodeline.OWNER_IDLE_MS) return { wait: `the picture model there waits until its owner has not used theirs for ${nodeline.OWNER_IDLE_MS / 60_000} minutes.` };
    return 'go';
  }
  if (!want) return d.busy() || line.running().length > 0 ? { wait: 'its model is answering someone else there.' } : 'go';
  const runner = d.runnerFor(want);
  let at = runner ? null : d.place(want);
  if (at && 'error' in at && d.chatList().some(m => m.id === want)) at = await chatsMakeRoomFor(want, forPc, forLink, at);
  const swapped = at && !('error' in at) && !at.already && at.replaces ? d.runnerFor(at.replaces) : null;
  const replaces = at && !('error' in at) && !at.already && at.replaces ? { forLinked: loadedForPc.has(at.replaces), busy: !!swapped && d.busy(swapped), usedAt: recent(at.replaces) } : null;
  // At once: a runner with a slot free takes another answer beside the ones it writes.
  const slots = runner ? atOnceFor(want) : 1;
  const busy = slots > 1 ? lending.count(want) >= slots : lending.has(want) || (!!runner && d.busy(runner)) || (!!swapped && (d.busy(swapped) || lending.has(swapped.view.model ?? '')));
  const loadedOrBusy = d.chatList().some(m => d.runnerFor(m.id)?.view.state === 'connected' || d.runnerFor(m.id)?.view.state === 'loading') || serving.size > 0 || drawing || d.imagePane.view.state === 'connected';
  const name = d.chatList().find(m => m.id === want)?.name ?? want;
  // Models streamed into the memory folder hold RAM whether loaded or not: named when this one cannot be placed.
  const inMem = d.chatList().filter(m => (m as { memory?: boolean }).memory === true && m.id !== want);
  const memHeld = inMem.length ? { names: inMem.map(m => m.name), bytes: inMem.reduce((n, m) => n + (m.bytes ?? 0), 0) } : null;
  return nodeline.chatTurn({ placeError: at && 'error' in at ? at.error : null, busy, loadedOrBusy, guest, replaces, name, pc: shareState.name, memHeld }, Date.now());
}

/**
 * A request from a linked PC that knows the line: it joins, its answer is opened at once and it is told its place
 * (and again as it moves up); its work starts here when its turn comes. Gone (closed, Stopped) or waiting too long: it
 * leaves. False: not to be served (refused, said so, or gone, with nothing written); true: its turn came.
 */
async function lineTurn(res: ServerResponse, who: share.ShareState['paired'][number], b: Record<string, unknown>, what: 'chat' | 'picture'): Promise<boolean> {
  const model = typeof b.model === 'string' && b.model ? b.model : what === 'chat' ? d.chat.view.model ?? '' : d.imagePane.view.model ?? '';
  const guest = who.role === 'guest';
  // Gone already (closed while this PC read what it holds for that request id): it never joins. Its 'close' came
  // before a handler could hear it, so an entry made now stayed at the head of the line for good, and this PC served
  // no linked PC until it restarted (22 Dec 2026: Stop pressed as a fold summary was asked).
  if (res.destroyed || res.closed) return false;
  // `rid`: asked again with the same request id soon after its connection dropped, it gets its place back (N6).
  const rid = cleanRid(b.rid) ?? undefined;
  const entry = line.join({ link: keepOf(who), name: who.name, guest, what, model, ...(rid ? { rid } : {}) });
  if ('error' in entry) return workerJson(res, 409, { error: `${entry.error} (${nodeline.ordinal(entry.place)} in line).`, busy: true }), false;
  lineOwners.set(entry.id, res);
  let gone = false;
  let started = false;
  /** Its connection dropped while it waited, and its place is kept a moment for the same request asked again (N6). */
  let held = false;
  res.on('close', () => {
    if (lineStarted.has(res) || lineEnds.has(res)) return;
    gone = true;
    held = line.hold(entry.id);
    lineKick();
  });
  let send: ReturnType<typeof streamTo>;
  try {
    send = streamTo(res);
  } catch (e) {
    // Its answer could not be opened (no sealed link): it leaves the line before the fault goes on.
    lineOwners.delete(entry.id);
    line.leave(entry.id);
    lineKick();
    throw e;
  }
  const beat = setInterval(() => { if (!res.destroyed) res.write(': still waiting\n\n'); }, 20_000);
  let said = '';
  // `ahead`: how many are in front of it (running or waiting), for the asking PC to say in its own words; an older one reads only the text.
  const say = (text: string, ahead?: number) => {
    if (text === said) return;
    said = text;
    if (what === 'chat') send('status', { text, ...(ahead === undefined ? {} : { ahead }) });
    else send('progress', { state: 'queued', text });
  };
  /**
   * Someone at this PC pressed "I need to use the pc" while it waited (stable review N2): it starts nothing here, and
   * is told so in the door's words, so its work goes to other PCs; before, it still started when its turn came, up to
   * 20 minutes later, and could load a model over theirs. True when it was let go.
   */
  const awayNow = (): boolean => {
    const away = shareState.away;
    if (!away) return false;
    line.leave(entry.id);
    lineKick();
    send('error', { text: nodeline.awayWords(shareState.name, away.since, guest), away: away.since });
    res.end();
    return true;
  };
  try {
    for (;;) {
      if (gone || res.destroyed) return false;
      if (awayNow()) return false;
      if (Date.now() - entry.at > nodeline.LINE_WAIT_MS) {
        line.leave(entry.id);
        lineKick();
        send('error', { text: nodeline.STUCK_WORDS });
        res.end();
        return false;
      }
      if (line.mayStart(entry.id)) {
        const v = await lineReady(what, b, guest, who.name, keepOf(who));
        if (gone || res.destroyed) return false;
        // Taken out of the line while it waited for room (the sweep, past the wait limit): it starts nothing, or it
        // would run with no place and the next one would start beside it on the same card.
        if (!line.has(entry.id)) {
          send('error', { text: nodeline.STUCK_WORDS });
          res.end();
          return false;
        }
        // A guest's pass is checked again as its turn comes (guest audit P2-2): one removed or ended while it waited (up
        // to 20 minutes) starts nothing.
        if (awayNow()) return false;
        const ended = v === 'go' && guest ? guestpass.doorRefusal(shareState, who, what === 'chat' ? '/worker/run' : '/worker/draw') : null;
        if (ended) {
          line.leave(entry.id);
          lineKick();
          send('error', { text: ended.error });
          res.end();
          return false;
        }
        if (v === 'go') {
          line.start(entry.id);
          // Told it waits: told that the wait is over, so the waiting line does not stay up while the model reads.
          if (said && what === 'chat') say('Its turn has come: the answer starts now.', 0);
          const began = Date.now();
          lineEnds.set(res, () => {
            line.leave(entry.id);
            answerTimes.note(model, Date.now() - began);
            lineKick();
          });
          started = true;
          return true;
        }
        if ('refuse' in v) {
          line.leave(entry.id);
          lineKick();
          send('error', { text: v.refuse });
          res.end();
          return false;
        }
        say(`1st in line: ${v.wait} It starts when that is done (or press Stop).`);
      } else say(nodeline.lineWords(line.place(entry.id), line.running().length, answerTimes.average(model)), line.place(entry.id) - 1 + line.running().length);
      await lineNap(1000);
    }
  } finally {
    clearInterval(beat);
    // The place may be another request's now: the same one asked again took it back (N6).
    if (lineOwners.get(entry.id) === res) lineOwners.delete(entry.id);
    // Every way out that did not start its work leaves the line (gone, let go, refused, or a fault on the way), but
    // a place held for its request asked again.
    if (!started && !held) {
      line.leave(entry.id);
      lineKick();
    }
  }
}

/**
 * A linked PC from before the line: told busy, as before, while anyone is in it (it asks again by itself); else its
 * work counts in the line as running now.
 */
function lineOld(res: ServerResponse, who: share.ShareState['paired'][number], b: Record<string, unknown>, what: 'chat' | 'picture'): boolean {
  if (line.busyForOld()) return workerJson(res, 409, { error: what === 'chat' ? 'that PC is busy answering something else. Try again in a moment.' : 'that PC is drawing or answering something else. Try again in a minute.', busy: true }), false;
  const entry = line.join({ link: keepOf(who), name: who.name, guest: who.role === 'guest', what, model: typeof b.model === 'string' ? b.model : '' });
  if ('error' in entry) return workerJson(res, 409, { error: `${entry.error}.`, busy: true }), false;
  line.start(entry.id);
  lineEnds.set(res, () => {
    line.leave(entry.id);
    lineKick();
  });
  return true;
}

/** A turn whose work never started (refused on the way): it leaves the line. */
function lineNotStarted(res: ServerResponse): void {
  if (!lineStarted.has(res)) lineEnd(res);
}

// A request that waited too long is let go even when nothing wakes the line; one whose request is gone, or whose own
// wait ended without leaving, is taken out (a place held for nobody blocked every linked PC until a restart).
setInterval(() => {
  const out = line.sweep(id => { const r = lineOwners.get(id); return !r || r.destroyed || r.writableEnded; });
  for (const x of out) lineOwners.delete(x.id);
  if (out.length) log.warn('node', `Took ${out.length} place${out.length === 1 ? '' : 's'} out of the line: ${out.map(x => `${x.name} (${x.why === 'gone' ? 'its request was gone' : `waited past ${Math.round((nodeline.LINE_WAIT_MS + 60_000) / 60_000)} minutes`})`).join(', ')}.`);
  if (out.length || line.stuck().length) lineKick();
}, 30_000).unref();

/** Where a link's restore points and pushed update are kept here (see share.ts `keep`). */
const keepOf = (who: share.ShareState['paired'][number]) => who.keep ?? who.from ?? who.hash.slice(0, 16);
/** The links of the admin PCs linked to this PC now (not guests): the ones whose standing jobs run here. */
const hostLinks = () => shareState.paired.filter(x => x.role === undefined).map(keepOf);

/**
 * A PC started from a Bootable USB stick has no app lock (nobody sits at it; its screen is not TOMLIN's). There, a link
 * made with the admin key stands for the app lock PIN: the admin PC that holds the key may update its permissions, take
 * a host PIN, delete a model and turn it off. Any other link, and every PC with an app lock, is asked as before.
 */
function usbAdminCheck(check: (pin: unknown, who: string, host?: { pin: unknown; link: string | undefined }) => Promise<{ ok: true } | { status: number; error: string }>) {
  return (pin: unknown, who: string, host?: { pin: unknown; link: string | undefined }) => {
    if (usbStick && !d.appLockOn() && shareState.paired.some(x => x.byKey === true && keepOf(x) === who)) return Promise.resolve({ ok: true as const });
    return check(pin, who, host);
  };
}

/**
 * Where a Bootable USB stick keeps copies of TOMLIN sent to it (its persistent part), named by its start script
 * (tools/usbnode/start.sh); unset on a stick minted before 2.2.5, whose start script cannot start them.
 */
const stickApps = process.env.TOMLIN_USB_NODE ? process.env.TOMLIN_STICK_APPS || '' : '';
/** A stick takes an update only over the link made with its admin key, PIN or no PIN (plan step 7). */
const stickAdminOnly = (who: string) => Promise.resolve(usbStick && shareState.paired.some(x => x.byKey === true && keepOf(x) === who)
  ? { ok: true as const }
  : { status: 403, error: 'takes updates only from the admin PC it was minted for (the link made with its admin key)' });

// ---- A3 + A4 (src/owner.ts): whose backups a folder here holds, and a new PC asking for them ----

/** Wrong backup PINs and codes, as wrong setup codes are counted: 5 from one address, 20 from all, in 10 minutes. */
const claimGuard = new share.PinGuard();
const CLAIMS_FILE = 'claims.json';
/** Claims made here (the newest 50), read at start. */
let claims: owner.Claim[] = [];
const saveClaims = () => d.store.writeJson(CLAIMS_FILE, claims);

/** Claims waiting for this PC's owner (none older than 7 days), for the Network page and the pop-up. */
export function claimsWaiting() {
  return claims.filter(c => owner.claimState(c) === 'waiting').map(({ id, name, pc, linkedAt, at }) => ({ id, name, pc, linkedAt, at }));
}

/** What the new PC is told about its claim. */
function claimView(c: owner.Claim) {
  const state = owner.claimState(c);
  const here = `"${shareState.name}"`;
  const said = state === 'waiting' ? `Waiting for the owner of ${shareState.name} to allow it. They see it on that PC (a pop-up, and on its Network page) for ${owner.CLAIM_DAYS} days.`
    : state === 'allowed' ? `Allowed. The restore points and projects of "${c.name}" on ${here} are this PC's now: bring the newest one back below.`
    : state === 'denied' ? `The owner of ${here} did not allow it.`
    : `Nobody on ${here} answered within ${owner.CLAIM_DAYS} days. Ask again.`;
  return { id: c.id, state, name: c.name, said };
}

/** This PC's ticks as they count (a USB stick never keeps backups: carry.ownAllow). */
export const myAllow = () => carry.ownAllow(shareState.allow, !!usbStick || shareState.usbNode === true);

/** A3: a linked PC's backup name, backup PIN (a hash) and recovery codes (hashes), kept beside its restore points. */
async function ownerSet(b: Record<string, unknown>, who: share.ShareState['paired'][number]): Promise<{ status: number; json: Record<string, unknown> }> {
  if (!myAllow().backup) return { status: 403, json: { error: `"${shareState.name}" does not keep backups for other PCs now (its owner ticks "Enable backups" on This PC).` } };
  const keep = keepOf(who);
  const owners = await owner.readOwners(d.carry.keptRoot);
  const mine = owners.find(o => o.keep === keep);
  const codes = owner.cleanCodeHashes(b.codes ?? []);
  if (!codes) return { status: 400, json: { error: 'the recovery codes were not sent in the expected form.' } };
  const dir = carry.keptFolder(d.carry.keptRoot, keep);
  // The codes alone (a new set made, or one used, on that PC): only once a name is kept here.
  if (b.codesOnly === true) {
    if (!mine) return { status: 404, json: { error: 'no backup name is kept here for that PC yet.' } };
    await owner.writeOwnerFile(dir, { ...mine.file, codes: owner.mergeCodes(mine.file.codes, codes) });
    return { status: 200, json: { ok: true, name: mine.file.name } };
  }
  const name = owner.cleanBackupName(b.name);
  const pin = owner.cleanPinHash(b.pin);
  if (!name || !pin) return { status: 400, json: { error: 'the backup name or PIN was not sent in the expected form.' } };
  if (owner.nameTaken(owners, name, keep)) return { status: 409, json: { error: `the backup name "${name}" is taken on "${shareState.name}". Pick another one.`, taken: true } };
  await owner.writeOwnerFile(dir, { name, pin, codes: mine ? owner.mergeCodes(mine.file.codes, codes) : codes, at: new Date().toISOString() });
  return { status: 200, json: { ok: true, name } };
}

/**
 * A4: a new PC asks for the backups kept under a name, with the backup PIN or a recovery code. The try is counted
 * before the slow check, and a wrong name gets the same answer as a wrong PIN. A right one waits for this PC's owner.
 */
async function claimAsk(b: Record<string, unknown>, who: share.ShareState['paired'][number], ip: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const wait = claimGuard.lockedFor(ip) || claimGuard.pausedFor();
  if (wait) return { status: 429, json: { error: `too many wrong backup names, PINs or codes. Wait ${wait} minute${wait > 1 ? 's' : ''}, then try again.` } };
  const had = claims.find(c => c.newHash === who.hash && owner.claimState(c) === 'waiting');
  if (had) return { status: 200, json: claimView(had) };
  claimGuard.wrong(ip);
  const got = await owner.checkClaim(await owner.readOwners(d.carry.keptRoot), b.name, { pin: b.pin, code: b.code }, (keep, f) => owner.writeOwnerFile(carry.keptFolder(d.carry.keptRoot, keep), f));
  if (!got) return { status: 403, json: { error: `that backup name and PIN (or recovery code) do not match any backups on "${shareState.name}".` } };
  claimGuard.right(ip);
  if (got.keep === keepOf(who)) return { status: 409, json: { error: 'these backups are this PC\'s already.' } };
  const c: owner.Claim = { id: randomBytes(8).toString('hex'), name: got.name, oldKeep: got.keep, newHash: who.hash, pc: who.name, linkedAt: who.at, ip, at: new Date().toISOString(), state: 'waiting' };
  claims = [...claims.filter(x => x.newHash !== who.hash), c].slice(-50);
  await saveClaims();
  d.onClaim?.(c.name, c.pc);
  return { status: 200, json: claimView(c) };
}

/** This PC's owner answers a claim (Network page or the pop-up; the app lock PIN was checked). Don't allow counts as a wrong try. */
async function answerClaim(id: unknown, allow: boolean): Promise<{ ok: true } | { error: string }> {
  const c = claims.find(x => x.id === id);
  if (!c || owner.claimState(c) !== 'waiting') return { error: 'That request is not waiting any more (answered already, or older than 7 days).' };
  if (allow) {
    const next = owner.allowClaim(shareState.paired, c, keepOf);
    if ('error' in next) return next;
    shareState.paired = next;
    await saveShare();
    void readKept();
  } else claimGuard.wrong(c.ip);
  claims = claims.map(x => (x === c ? { ...x, state: allow ? 'allowed' : 'denied', answeredAt: new Date().toISOString() } : x));
  await saveClaims();
  return { ok: true };
}

/** The doors for copies between linked PCs (src/carry.ts): what this PC's owner lets them do is read at each request. Made by startNode. */
let carryNode: ReturnType<typeof carry.nodeSide>;
/** The doors for a runner a linked PC sends here (src/runnerpush.ts). */
let runnerNode: ReturnType<typeof runnerpush.runnerSide>;

/**
 * What this PC says about its runners in its hello: its NVIDIA card and driver, each CUDA build of the chat runner (how
 * it is here, why it cannot take it, the one that suits its card), its last chat start.
 */
function runnerHello(): runnerpush.RunnerHello {
  const s = runnerNode?.state('llama-cuda') ?? { state: 'none' as const, said: '' };
  const rt = d.runner.runtimes;
  // The picture and video runner's CUDA build too (sd-cuda), so a linked PC can send it here for a Videographer.
  const pins = Object.fromEntries([...rt.idsOf('llama', 'cuda'), ...rt.idsOf('sd', 'cuda')].map(id => [id, { state: runnerNode?.state(id).state ?? 'none', why: d.runner.why(id, shareState.name) }]));
  const best = rt.order('llama', 'cuda')[0];
  const said = Object.keys(pins).map(id => runnerNode?.state(id).said ?? '').find(Boolean) ?? s.said;
  return { nvidia: d.runner.nvidia(), driver: d.runner.driver(), why: d.runner.why('llama-cuda', shareState.name), cuda: s.state, pins, ...(best ? { best } : {}), ...(d.rpcBuilds ? { rpc: d.rpcBuilds() } : {}), ...(d.runner.options ? { can: d.runner.options() } : {}), ...(d.runner.check ? { check: d.runner.check() } : {}), said, last: lastStart ? { ...lastStart, lines: [...lastStart.lines] } : null, loads: loads.recent(5) };
}

/** Where a stick's start script says its root helper for Linux updates is ready (tools/usbnode/start.sh). */
const LINUX_RUN = '/run/tomlin-node/linux';
const LINUX_DOOR = `${LINUX_RUN}/door`;
/** A stick's doors for Linux updates (src/linuxupdate.ts). */
const linuxNode = linuxSide({
  pcName: () => shareState.name,
  mirror: join(process.env.TOMLIN_STATE || '/var/lib/tomlin-node', 'linux-mirror'),
  run: LINUX_RUN,
  helper: () => existsSync(LINUX_DOOR),
  admin: key => !!usbStick && shareState.paired.some(x => x.byKey === true && keepOf(x) === key),
});
/** The doors for updates pushed by a linked PC (src/update.ts). Made by startNode. */
let updateNode: ReturnType<typeof update.updateSide>;
/** A host turning this PC off (src/poweroff.ts). */
let powerOffNode: ReturnType<typeof powerOffSide>;
/**
 * When a linked PC last asked this PC for work (a chat, a load, a picture, a Stop: src/preload.ts LINKED_WORK_DOORS) or
 * last had an answer or a load end here; now while one runs. 0: never since TOMLIN started. Load early waits on it (P1-1).
 */
let linkedAt = 0;
export const linkedAskedAt = (): number => (lending.size || drawing || videoNode.working() ? Date.now() : linkedAt);
/** What this PC is busy with itself now (answering, drawing, a job, a model loading), or null; lending aside. Set by startNode. */
export let ownWorkNow: () => string | null = () => null;
/** How long one part of ownWorkList may take to read: an answer is never held up for long by it. */
const OWN_WORK_READ_MS = 4000;
/**
 * This PC's own work a restart or a turn-off would cut, in words (src/updatebusy.ts ownInProgress): its downloads, its
 * transfers with linked PCs, a move or copy of models between its drives, an update a linked PC is putting in. A part
 * that cannot be read is left out. Asked by Update now (src/server/selfupdate.ts) and a host's Shut down (U2, L3).
 */
export async function ownWorkList(): Promise<string[]> {
  // Each wait's timer is cleared once its part has answered (and never holds TOMLIN open): round 2 F9.
  const late = <T>(p: Promise<T>): Promise<T | null> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<null>(ok => {
      timer = setTimeout(() => ok(null), OWN_WORK_READ_MS);
      timer.unref?.();
    });
    return Promise.race([p.catch(() => null), limit]).finally(() => clearTimeout(timer));
  };
  const [dl, copies] = await Promise.all([late(d.fetch('/worker/dl-queue', {}, 'This PC')), late(import('./copies.ts'))]);
  const lines = Array.isArray(dl?.json?.lines) ? (dl.json.lines as unknown[]).map(x => (x && typeof x === 'object' ? (x as Record<string, unknown>) : {})) : null;
  let move: { state: string; to?: string; got?: number; bytes?: number } | null = null;
  try {
    move = d.driveMove?.() ?? null;
  } catch {
    // Not readable now: left out.
  }
  return ownInProgress({
    downloads: lines?.map(x => ({ name: String(x.name ?? ''), state: String(x.state ?? ''), got: Number(x.got) || 0, bytes: Number(x.bytes) || 0 })) ?? null,
    transfers: copies?.transfers.view() ?? null,
    driveMove: move,
    incoming: updateNode?.incoming() ?? null,
  });
}
let permNode: ReturnType<typeof permSetSide>;
/** The doors a linked PC pulls this PC's TOMLIN through, behind "Let linked PCs pull TOMLIN updates from here". Made by startNode. */
let giveNode: ReturnType<typeof update.giveSide>;
/** An update this PC pulls from the linked PC `from` (src/jobrun/copies.ts pullFrom): the same steps as one pushed here. */
export const pullHere: (from: string) => update.Here = from => (p, b, piece) => updateNode.here(p, b, from, piece);

/** A request's body as bytes (a piece of a file), refused past `limit`. */
async function rawBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  try {
    return await readBody(req, limit);
  } catch (e) {
    if (e instanceof TooLarge) throw new Error('a piece of a file was larger than a piece may be.');
    throw e;
  }
}

/** Each answer to a linked PC is sealed with that link's keys (src/link.ts); set per request once its token and seal are checked. */
const sealers = new WeakMap<ServerResponse, { keys: Buffer; id: string; n: number }>();
export const taken = new link.Seen();
taken.onSaveFault = (file, e) => notSaved('link', file)(e);

/**
 * The direct links on this PC, for its owner (Network, Direct links between PCs): one line a PC, nothing secret. A link in
 * both directions with one PC is one line; ended ones and the ones the owner removed are not listed.
 */
function peersHereView() {
  const hostName = (by: string) => shareState.paired.find(l => l.role === undefined && keepOf(l) === by)?.name ?? 'a host no longer linked';
  const out = new Map<string, { id: string; pc: string; name: string; host: string; scopes: string[]; expires: string | null; lastUsed: string | null }>();
  for (const p of [...(shareState.peers?.in ?? []), ...(shareState.peers?.out ?? [])]) {
    if (p.revoked || p.removedHere) continue;
    const had = out.get(p.pc);
    if (had) {
      for (const s of p.scopes) if (!had.scopes.includes(s)) had.scopes.push(s);
      if ('lastUsed' in p && p.lastUsed && (!had.lastUsed || p.lastUsed > had.lastUsed)) had.lastUsed = p.lastUsed;
      continue;
    }
    out.set(p.pc, { id: p.pc, pc: p.pc, name: p.name, host: hostName(p.by), scopes: [...p.scopes], expires: p.expires, lastUsed: 'lastUsed' in p ? p.lastUsed : null });
  }
  return [...out.values()];
}

/**
 * What a node hosting a cluster needs of a lender it reaches directly (a peer with the cluster scope): the same lending
 * facts a linked PC's hello carries, and no more (no models, drives, meter or anything of its owner's work).
 */
export function peerClusterHello(hash?: string) {
  const allow = carry.cleanAllow(shareState.allow);
  // loanEnded: how this PC's last loan to that node ended, so its runner's stop is said with this PC's reason.
  return { can: ['max'], memory: d.memory(), allow: { lend: allow.lend === true }, away: shareState.away ? shareState.away.since : null, runner: runnerHello(), lentTo: lentTo(), loanEnded: loanEndedFor(hash) };
}

/**
 * A request from a peer (src/peerlink.ts): a PC a host linked here introduced, found by its token's fingerprint. Sealed
 * with the peer keys both ways; one that does not open is refused. Then THE peer check, before anything is read or done:
 * the record, its host still linked here, the owner's tick, the home network, its end, and the door against its scopes.
 * Ping (with the lending facts for a cluster peer), copy reads and the Max mode stream (src/jobrun/maxnode.ts) are
 * answered; a door its scope allows but this TOMLIN does not carry for a peer yet says so.
 */
async function peerDoor(req: IncomingMessage, res: ServerResponse, p: string, peer: peerlink.PeerIn): Promise<void> {
  const keys = link.keysOf(peer.key);
  if (!keys) return workerJson(res, 401, { error: 'that PC no longer knows this one (it was removed there, or its host is no longer linked there)' });
  if (req.method !== 'POST') return workerJson(res, 405, { error: 'this PC only takes sealed messages.' });
  if (Number(req.headers['content-length']) > 16_384) return workerJson(res, 400, { error: 'that request is too large for this PC to take at once, so it was refused.' });
  const opened = link.openRequest(keys, await d.body(req, 16_384), p, taken);
  if ('error' in opened) return workerJson(res, 400, { error: opened.error });
  sealers.set(res, { keys, id: opened.id, n: 0 });
  const no = peerlink.peerRefusal({ id: shareState.id, name: shareState.name, allowPeers: carry.cleanAllow(shareState.allow).peer === true, paired: shareState.paired, passes: shareState.passes }, peer, p, req.socket.remoteAddress);
  if (no) return workerJson(res, no.status, no);
  if (peerlink.touchPeer(peer)) void saveShare().catch(notSaved('link', 'the sharing settings'));
  if (p === peerlink.PEER_HELLO) return workerJson(res, 200, { name: shareState.name, id: shareState.id, version: d.version, scopes: peer.scopes, expires: peer.expires, ...(peer.scopes.includes('cluster') ? peerClusterHello(peer.hash) : {}) });
  // The read side of a copy (a model this PC shares: its "Sharing of models" tick is asked inside, as for a linked PC):
  // what the model's files are, a piece of one, and the sum of a range of one so the PC that pulled it can check the copy.
  // Never the sending side: nothing is ever written here by a peer.
  if (p === '/worker/carry-files' || p === '/worker/carry-get' || p === '/worker/carry-sum') {
    if (shareState.away) return workerJson(res, 503, { error: `I need to log off for now: someone is using ${shareState.name}. Try again when it is started again.` });
    const a = await carryNode(p, p === '/worker/carry-sum' ? { ...opened.body, source: true } : opened.body, { key: `peer-${peer.pc}`, name: peer.name });
    if ('piece' in a) {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      return void res.end(link.sealBytes(link.toHost(keys), a.piece, `piece|${opened.id}`));
    }
    return workerJson(res, a.status, a.json);
  }
  return workerJson(res, 501, { error: `"${shareState.name}" cannot do that for a PC linked directly yet.` });
}

function workerJson(res: ServerResponse, status: number, value: unknown) {
  const s = sealers.get(res);
  // Its answer was opened already (it waited its turn in the line on it): a refusal now is that answer's error event.
  if (res.headersSent) {
    if (s && !res.writableEnded) {
      res.write(link.sealedEvent(s.keys, s.id, ++s.n, 'error', { text: String((value as { error?: unknown })?.error ?? `refused (${status})`) }));
      res.end();
    }
    return;
  }
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(s ? { v: link.LINK_VERSION, box: link.sealAnswer(s.keys, s.id, 0, value) } : value));
}

/**
 * How an error event sent to a linked PC goes in this PC's log: a fault as an error; work the asking PC stopped
 * (`stopped`) as a plain line, so a Stop pressed there is not shown here as a fault.
 */
export function linkErrorLog(text: unknown, stopped: boolean): { level: 'info' | 'error'; text: string } {
  const t = String(text ?? '');
  return stopped ? { level: 'info', text: `Stopped by the asking PC${t && t !== 'Stopped.' ? ` (${t.replace(/\.$/, '')})` : ''}.` } : { level: 'error', text: t };
}

/**
 * Starts a stream of events to a linked PC: every event is sealed, its name too. Never sent unsealed. `stopped`: true
 * once the asking PC stopped the work (its error line is then logged as info).
 */
function streamTo(res: ServerResponse, stopped: () => boolean = () => false): Send {
  const s = sealers.get(res);
  if (!s) throw new Error('no sealed link for this answer.');
  // Opened already when it waited in the line: the same answer goes on.
  if (!res.headersSent) res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
  return (event, data) => {
    if (event === 'error') {
      const l = linkErrorLog((data as { text?: unknown }).text, stopped());
      log[l.level]('serving a linked PC', l.text);
    }
    if (!res.destroyed) res.write(link.sealedEvent(s.keys, s.id, ++s.n, event, data));
  };
}

/** A linked PC following an answer here: its sealed stream, with a line every 20 s so it does not give up on a silence. */
function followerOf(res: ServerResponse, stopped?: () => boolean): Follower {
  const send = streamTo(res, stopped);
  const beat = setInterval(() => { if (!res.destroyed) res.write(': still working\n\n'); }, 20_000);
  res.on('close', () => clearInterval(beat));
  return { send, end: () => { clearInterval(beat); if (!res.writableEnded) res.end(); }, live: () => !res.destroyed && !res.writableEnded };
}

/** A finished answer or picture from the outbox, sent again as if it were being made (its words, then its last line or the fault). */
function replay(res: ServerResponse, k: Kept) {
  const send = streamTo(res);
  for (const [event, data] of replayOf(k)) send(event, data);
  res.end();
}

/**
 * Work asked before with this request id is handed back on `res`: followed while it still runs, or given at once when
 * it is kept (src/outbox.ts). False when neither is here. Asked at the door, and again when a turn in the line comes
 * (stable review N3): a copy asked again while the first still waited in the line got past the door, and its turn
 * started the answer a second time beside the first.
 */
const collectHere = (who: share.ShareState['paired'][number], rid: string, keys: Buffer, res: ServerResponse): Promise<boolean> => box.collect(keepOf(who), rid, lockOf(keys), () => followerOf(res), k => replay(res, k));

/**
 * Answers a linked PC asked for with a request id finish here even when that PC goes away, and wait in this outbox
 * (data/outbox, sealed with that link's keys) until it collects them (src/outbox.ts). Made by startNode.
 */
let box: Outbox;
const lockOf = (keys: Buffer): Lock => ({ seal: (plain, label) => link.sealBytes(link.toHost(keys), plain, label), open: (raw, label) => link.openBytes(link.toHost(keys), raw, label) });
type KeepAt = { owner: string; rid: string; lock: Lock };

/**
 * Runs work for a linked PC. With a request id (`keep`) it runs to its end when that PC goes away, and what it wrote is
 * kept for it; without (an older PC) it stops when that PC's connection closes, as before. `label`: this PC's page line.
 */
/**
 * Who work on this PC is for: the linked PC's name, its link (this PC logs the work under "for-<link>"), the project it
 * said, and the standing rules it sent (src/rules.ts rulesNow: this PC's own never go into its answers).
 */
type ForPc = { pc: string; link: string; project: string; rules?: unknown };

/** The project a linked PC says a request is for (its job id), or '' (it said none, or an older PC). */
const projectOf = (b: Record<string, unknown>) => (typeof b.project === 'string' && /^[\w-]{1,40}$/.test(b.project) ? b.project : '');

/** Says whether `work` started: false when the same request was running already and this one only follows it (F1). */
function runFor(res: ServerResponse, keep: KeepAt | null, label: string, forPc: ForPc, work: (send: Send, signal: AbortSignal) => Promise<void>): Promise<boolean> {
  lineStarted.add(res);
  const served0 = servingFor(label);
  const served = () => {
    served0();
    lineEnd(res);
  };
  // Work for a linked PC: what its answers use is added up for the done line (src/meter.ts), not to a project here.
  if (keep) {
    let sig: AbortSignal | null = null;
    const started = box.start(keep.owner, keep.rid, keep.lock, followerOf(res, () => !!sig?.aborted), (send, signal) => {
      sig = signal;
      return inScope({ project: '', forPc: forPc.pc, forLink: forPc.link, forProject: forPc.project }, () => withAskerRules(forPc.rules, () => work(send, signal))).finally(served);
    });
    // The same request was running here already (N3): this one follows it, and lets its own turn go.
    if (!started) served();
    return Promise.resolve(started);
  }
  const ac = new AbortController();
  const f = followerOf(res, () => ac.signal.aborted);
  res.on('close', () => ac.abort());
  return inScope({ project: '', forPc: forPc.pc, forLink: forPc.link, forProject: forPc.project }, () => withAskerRules(forPc.rules, () => work(f.send, ac.signal))).finally(() => {
    served();
    f.end();
  }).then(() => true);
}

/** What the answers of the work running now used on this PC (its scope's tally), for the done line; null when nothing. */
function usedHere(): { in: number; cached: number; out: number; ms: number } | null {
  const u = scope.getStore()?.used;
  return u && (u.in || u.cached || u.out) ? { in: u.in, cached: u.cached, out: u.out, ms: u.ms } : null;
}

/**
 * What this PC's page shows while it works for a linked PC (F7 E2): only who it is for, never the words or the
 * picture. One line per piece of work running.
 */
export const serving = new Map<symbol, string>();
function servingFor(text: string): () => void {
  const k = Symbol(text);
  serving.set(k, text);
  return () => void serving.delete(k);
}

/** What this PC's Images pane has, for a manager PC's hello. */
function imageHello() {
  const v = d.imagePane.view;
  const models = d.pictureModels();
  const loaded = v.state === 'connected' ? models.find(m => m.id === v.model) : undefined;
  return { model: loaded?.id ?? null, name: loaded ? String(v.modelName ?? loaded.name).replace(/\s*\(.*\)$/, '') : null, styles: loaded ? brains.STYLES.filter(st => loaded.modes.includes(brains.modeOfStyle(st))) : [], swaps: true, coverage: brains.styleCoverage(models) };
}

/** Models answering a linked PC now: one answer per model at a time (a second PC is told "busy" and asks again). */
/** Models answering for linked PCs now, each with how many answers (more than one with At once). */
class Counts implements Iterable<string> {
  private m = new Map<string, number>();
  add(k: string): this {
    this.m.set(k, (this.m.get(k) ?? 0) + 1);
    return this;
  }
  delete(k: string): boolean {
    const n = (this.m.get(k) ?? 0) - 1;
    if (n > 0) this.m.set(k, n);
    else this.m.delete(k);
    return true;
  }
  has(k: string): boolean {
    return this.m.has(k);
  }
  count(k: string): number {
    return this.m.get(k) ?? 0;
  }
  /** Answers in all. */
  get size(): number {
    let t = 0;
    for (const n of this.m.values()) t += n;
    return t;
  }
  [Symbol.iterator](): Iterator<string> {
    return this.m.keys();
  }
}
const lending = new Counts();
/**
 * Chat model `id` answers (or loads) for a linked PC now: for whom, as a load's window names it ('' when it does not).
 * A load beside it never cuts it (src/loadrules.ts).
 */
export function lendingFor(id: string): string {
  if (!lending.has(id)) return '';
  const pc = [...(loadedForPc.get(id)?.by ?? [])][0];
  return pc ? `"${pc}"` : 'a linked PC';
}
/** This PC was started from a Bootable USB stick (or set up as one): one chat model at a time (src/loadrules.ts). */
export const stickNode = (): boolean => !!usbStick || shareState.usbNode === true;
/** Tool calls this PC's model made for an asking PC, waiting for that PC to run them (src/jobrun/tooltalk.ts). */
const toolWaits = new tooltalk.ToolWaits();
/** Suspected loops put to the PC that asked, waiting for its answer through LOOP_DOOR (src/jobrun/loopask.ts, 2 Dec 2026). */
const loopWaits = new LoopWaits();

/**
 * Models this PC loaded because a linked PC asked for them (not loaded here by its owner), with the PCs using each and
 * when one last did: an answer, or the 3-second meters of a chat with it open there. After 10 minutes of neither, the
 * model is dropped by itself. Someone at this PC chatting on it makes it theirs: it then stays, as their models do.
 * Each PC is known by its link (keepOf), not its name: two PCs both called "TOMLIN" never keep each other's
 * models. `by` holds the names, for the Nodes page.
 */
const loadedForPc: nodestaff.LoadedFor = new Map();
function loadedFor(id: string, pc: string, link: string, fresh: boolean) {
  const had = loadedForPc.get(id);
  if (had) {
    had.by.add(pc);
    had.links.add(link);
    had.at = Date.now();
  } else if (fresh) loadedForPc.set(id, { by: new Set([pc]), links: new Set([link]), at: Date.now() });
}
/** The picture model this PC loaded because a linked PC asked to draw on it (one picture model loads at a time). */
let pictureFor: { id: string; by: Set<string>; links: Set<string>; at: number } | null = null;
// Which loaded models stay (src/nodestaff.ts): an answer keeps every chat model loaded for that PC; the meters of an
// open chat keep only the model that chat uses, never the picture model; a refused or failed run keeps none.

/**
 * The models linked PCs are using on this PC now: loaded for them (dropped by itself after 10 minutes unused, the same for a picture model) or answering
 * (drawing) for one now. Shown on this PC's Nodes page, and checked before someone here uses one of them.
 */
export function linkedUse(): { id: string; name: string; kind: 'chat' | 'image'; pcs: string[]; busy: boolean }[] {
  const out: { id: string; name: string; kind: 'chat' | 'image'; pcs: string[]; busy: boolean }[] = [];
  for (const [id, v] of loadedForPc) out.push({ id, name: d.chatList().find(m => m.id === id)?.name ?? id, kind: 'chat', pcs: [...v.by], busy: lending.has(id) });
  for (const id of lending) if (!loadedForPc.has(id)) out.push({ id, name: d.chatList().find(m => m.id === id)?.name ?? id, kind: 'chat', pcs: [], busy: true });
  if (pictureFor) out.push({ id: pictureFor.id, name: pictureName(d.pictureModels().find(m => m.id === pictureFor!.id)) ?? pictureFor.id, kind: 'image', pcs: [...pictureFor.by], busy: drawing });
  else if (drawing && d.imagePane.view.model) out.push({ id: d.imagePane.view.model, name: pictureName(d.pictureModels().find(m => m.id === d.imagePane.view.model)) ?? '', kind: 'image', pcs: [], busy: true });
  return out;
}

/**
 * What someone at this PC would do to linked PCs by using chat model `id` (or, `image`, the picture model): its use by
 * them, or the one it would push out of memory to load. Null when it touches nobody. Said in plain words.
 */
export function impactOf(id: string | null, image = false): string | null {
  const use = linkedUse();
  const who = (u: { pcs: string[] }) => (u.pcs.length ? u.pcs.map(p => `"${p}"`).join(' and ') : 'a linked PC');
  if (image) {
    const u = use.find(x => x.kind === 'image');
    if (!u) return null;
    return u.busy ? `${who(u)} is drawing on ${u.name} on this PC now: your picture waits until theirs is done, and theirs may be slower.` : `${who(u)} is using ${u.name} on this PC: a picture here can make theirs wait, or swap their model out.`;
  }
  if (!id) return null;
  const own = use.find(x => x.kind === 'chat' && x.id === id);
  if (own) return own.busy ? `${who(own)} is getting an answer from ${own.name} on this PC now: yours makes theirs stop or wait.` : `${who(own)} is using ${own.name} on this PC: while it answers you, theirs waits.`;
  if (d.runnerFor(id)) return null;
  const at = d.place(id);
  const out = !('error' in at) && !at.already && at.replaces ? use.find(x => x.kind === 'chat' && x.id === at.replaces) : undefined;
  return out ? `Loading this model here takes ${out.name} out of memory, and ${who(out)} is using it: their next answer has to load it again.` : null;
}

/** Every model on this PC: linked PCs may use any of them (share.json's old list of ticked models is no longer read). */
const onThisPc = () => [...d.chatList().map(m => m.id), ...d.pictureModels().filter(m => m.installed).map(m => m.id)];

type Room = { total: number; free: number };
/**
 * A disk's size and room as last read (null until the first read is in: "not known"), read again in the background at
 * most every `ms`, so a hello never waits for a disk (one block for the three below: J2-09).
 */
function roomEvery(ms: number): (dir: string) => Room | null {
  let kept: Room | null = null;
  let at = 0;
  let reading = false;
  return dir => {
    if (!reading && Date.now() - at > ms) {
      reading = true;
      void carry.diskOf(dir).then(x => {
        kept = x;
        at = Date.now();
      }, () => undefined).finally(() => {
        reading = false;
      });
    }
    return kept;
  };
}

/**
 * The backup disk's size and room as last read. A hello has 3 s and a hard disk that has spun down can take longer than
 * that to wake, which made an on PC look off: so a hello never waits for it (read again at most every 30 s).
 */
const keptDiskRoom = roomEvery(30_000);
const keptDiskNow = (): Room | null => keptDiskRoom(d.carry.keptRoot);
/** The room on the disk that holds the models folder, as last read (read again at most every 15 s). */
const modelsRoomNow = roomEvery(15_000);
/** The room in the memory folder streamed models are kept in (src/memmodels.ts), as last read (at most every 10 s). */
const memRoomNow = roomEvery(10_000);

/**
 * The video models downloaded here (each whole), told in the hello as their own list: `models` holds chat and picture
 * models only, and an older main PC reads any other kind there as a chat model. Not told to a guest.
 */
const videosNow = (): string[] => VIDEO_MODELS.filter(m => !!d.carry.videoFiles(m.id)).map(m => m.id);

/** The models linked PCs may use (all of them), as they stand now (asked fresh each hello). */
async function sharedNow(): Promise<nodestaff.SharedModel[]> {
  const s = await d.store.settings();
  const pictures = d.pictureModels().filter(m => m.installed);
  const isPicture = (id: string) => pictures.some(m => m.id === id);
  const v = d.imagePane.view;
  const chats = d.chatList();
  return nodestaff.sharedList({
    models: [...chats.map(m => ({ ...m, kind: 'chat' as const, memory: m.memory === true })), ...pictures.map(m => ({ id: m.id, name: pictureName(m)!, bytes: m.bytes ?? 0, kind: 'image' as const }))],
    ctxOf: id => {
      const p = d.runnerFor(id);
      return (p?.view.state === 'connected' ? d.runOn(p) : d.runOf(s, id)).ctx;
    },
    loaded: id => (isPicture(id) ? v.model === id && v.state === 'connected' : d.runnerFor(id)?.view.state === 'connected'),
    hidden: id => d.isHidden?.(id) === true,
    usedAt: id => d.usedAt?.(id) ?? null,
    assigned: id => assignedTo(d.staff.list(), id),
    runOf: id => {
      const m = chats.find(x => x.id === id);
      const run = d.runOf(s, id);
      return { draft: run.draft ?? '', guessers: m ? runset.guessersFor(m, chats) : [], cache: run.cache, kvRam: run.kvRam === true, read: m?.reading?.perSecond, trained: m?.trained ?? undefined, runner: run.runner ?? '', force: run.force === true };
    },
    // A model not loaded is not busy (busy() with no runner would mean "anything, anywhere").
    busy: id => {
      if (isPicture(id)) return drawing || d.imageBusy();
      const p = d.runnerFor(id);
      return lending.has(id) || (!!p && d.busy(p));
    },
  });
}

/**
 * Sets a model's Guessing model here for a linked PC, in this PC's own settings (the rest of its setup is kept). A
 * model loaded here and not answering is let go, so its next answer starts it with the new setting; one answering keeps
 * going and uses it from its next load.
 */
async function runSetHere(b: Record<string, unknown>, by: string): Promise<{ status: number; json: Record<string, unknown> }> {
  if (typeof b.runner === 'string' || typeof b.fallback === 'boolean') return runnerSetHere(b, by);
  if (b.cache !== undefined || b.kvRam !== undefined) return cacheSetHere(b, by);
  if (b.force !== undefined) return forceSetHere(b, by);
  const chats = d.chatList();
  const ask = runset.runSetAsk(b, chats);
  if ('error' in ask) return { status: ask.status, json: { error: ask.error } };
  const { model, draft } = ask;
  const s = await d.store.settings();
  const { draft: _was, spec: wasSpec, ...rest } = d.runOf(s, model.id);
  const builtIn = draft === runset.BUILT_IN;
  const spec = builtIn ? 'mtp' : wasSpec === 'mtp' ? undefined : wasSpec;
  await d.store.saveSettings({ run: { [model.id]: runset.asSaved(s, model.id, { ...rest, ...(spec ? { spec } : {}), ...(draft && !builtIn ? { draft } : {}) }) } });
  const draftName = builtIn ? 'its own built-in guesser (MTP)' : chats.find(m => m.id === draft)?.name ?? '';
  runChanges.unshift({ model: model.id, name: model.name, draft, draftName, by, at: new Date().toISOString() });
  runChanges.length = Math.min(runChanges.length, 5);
  noted(`${byLog(by)} set the guessing model for ${model.name} on this PC to ${draftName || 'none'}.`);
  const p = d.runnerFor(model.id);
  const letGo = !!p && p.view.state === 'connected' && !d.busy(p) && !lending.has(model.id);
  if (letGo) await p!.disconnect();
  const when = letGo ? 'It was loaded there and not answering, so it was let go: its next answer starts it with this.' : p ? 'It is answering there now: it uses this from its next load.' : 'It uses this from its next load.';
  return { status: 200, json: { said: `${model.name} on "${shareState.name}": guessing model ${draftName || 'none'}. ${when}`, letGo } };
}

/**
 * Holds one of this PC's models to a runner (or back to Auto) for a linked PC: the crash notice's "Use this runner",
 * after the person said yes there. Only a runner this PC pins, has unpacked and can use (src/runset.ts runnerSetAsk). A
 * model loaded here and not answering is let go, so its next answer starts on the new runner.
 */
async function runnerSetHere(b: Record<string, unknown>, by: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const rt = d.runner.runtimes;
  const ask = runset.runnerSetAsk(b, d.chatList(), rt.pins, id => rt.installedPin(id), id => d.runner.why(id, shareState.name));
  if ('error' in ask) return { status: ask.status, json: { error: ask.error } };
  const s = await d.store.settings();
  const { runner: was, fallback: wasFallback, ...rest } = d.runOf(s, ask.model.id);
  const runner = ask.runner === null ? was : ask.runner || undefined;
  const fallback = ask.fallback ?? wasFallback;
  await d.store.saveSettings({ run: { [ask.model.id]: runset.asSaved(s, ask.model.id, { ...rest, ...(runner ? { runner } : {}), ...(fallback ? { fallback: true } : {}) }) } });
  if (ask.runner === null) {
    noted(`${byLog(by)} turned the automatic runner fallback for ${ask.model.name} on this PC ${fallback ? 'on' : 'off'}.`);
    return { status: 200, json: { said: `${ask.model.name} on "${shareState.name}": ${fallback ? 'after a crash it moves to the next runner on its own, and says so' : 'after a crash the notice asks again'}.` } };
  }
  const name = ask.runner ? rt.pins[ask.runner]?.name ?? ask.runner : 'Auto';
  noted(`${byLog(by)} set the runner for ${ask.model.name} on this PC to ${name}.`);
  const p = d.runnerFor(ask.model.id);
  const letGo = !!p && p.view.state === 'connected' && !d.busy(p) && !lending.has(ask.model.id);
  if (letGo) await p!.disconnect();
  const when = letGo ? 'It was loaded there and not answering, so it was let go: its next answer starts it on this runner.' : p ? 'It is answering there now: it uses this runner from its next load.' : 'It uses this runner from its next load.';
  return { status: 200, json: { said: `${ask.model.name} on "${shareState.name}": runner ${name}. ${when}`, letGo } };
}

/**
 * "Load even if it does not seem to fit" for one of this PC's models, set by a linked PC (src/runset.ts forceSetAsk):
 * kept in this PC's own settings, as if ticked at its own Model settings. Nothing is let go: it only decides whether
 * the model's next load is refused for its size.
 */
async function forceSetHere(b: Record<string, unknown>, by: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const ask = runset.forceSetAsk(b, d.chatList());
  if ('error' in ask) return { status: ask.status, json: { error: ask.error } };
  const s = await d.store.settings();
  const { force: _was, ...rest } = d.runOf(s, ask.model.id);
  await d.store.saveSettings({ run: { [ask.model.id]: runset.asSaved(s, ask.model.id, { ...rest, ...(ask.force ? { force: true } : {}) }) } });
  noted(`${byLog(by)} set ${ask.model.name} on this PC to ${ask.force ? 'load even if it does not seem to fit' : 'load only when it fits'}.`);
  const said = ask.force
    ? `${ask.model.name} on "${shareState.name}": it loads even if it does not seem to fit. Parts of it are then read from the disk while it answers, so it can be very slow.`
    : `${ask.model.name} on "${shareState.name}": it loads only when it fits in the memory free there.`;
  return { status: 200, json: { said, force: ask.force } };
}

/**
 * How long the cache door watches a load of the model it set: a load already under way read the old settings. `graceMs`:
 * a load that read them just before the save may not show as loading for a moment, so it is watched that long anyway.
 */
export const cacheWatch = { stepMs: 500, graceMs: 5_000, watchMs: 20 * 60_000 };

/** A load of `id` under way here: loading, or held by the speed finder (a test, or the reload after Go with this config or Undo). */
const loadingNow = (id: string) => d.runnerFor(id)?.view.state === 'loading' || d.finderTesting?.() === id;

/**
 * After the cache door saved, a load of `id` that started before the save carries the old cache. Once that load is done,
 * the model loaded, not answering and not keeping its context as saved, it is let go, so its next answer starts with the
 * saved setting. True when it was let go. A model answering is left as it is (it uses the setting from its next load).
 */
export async function cacheAfterLoad(id: string): Promise<boolean> {
  const t0 = Date.now();
  let saw = false;
  for (;;) {
    if (loadingNow(id)) saw = true;
    else {
      const p = d.runnerFor(id);
      if (p && p.view.state === 'connected') {
        if (d.busy(p) || lending.has(id)) return false;
        const want = d.runOf(await d.store.settings(), id);
        const on = d.runOn(p);
        // q8_0 loaded where f16 is saved is the load's own pick when f16 crowds the card (src/runset.ts autoCache): kept.
        if ((on.cache === want.cache || (want.cache === 'f16' && on.cache === 'q8_0' && !want.kvRam)) && !!on.kvRam === !!want.kvRam) return false;
        await p.disconnect();
        noted(`${p.view.modelName ?? id} was loading with its old context setting when it was changed, so it was let go: its next answer starts it with a ${runset.cacheWords(want.cache, want.kvRam === true)}.`);
        return true;
      }
      // The load ended with nothing loaded (it failed, or was let go): the next load reads the saved setting.
      if (saw || Date.now() - t0 >= cacheWatch.graceMs) return false;
    }
    if (Date.now() - t0 >= cacheWatch.watchMs) return false;
    await sleep(cacheWatch.stepMs);
  }
}

/**
 * How one of this PC's models keeps its context, for a linked PC: the cache type (f16, q8_0, q4_0) and whether it is in
 * RAM or on the card (src/runset.ts cacheSetAsk). Kept in this PC's own settings, as if set at its own Model settings;
 * a model loaded here and not answering is let go, so its next answer starts with it. A model loading now (the speed
 * finder's reload, say) read the old setting: it is let go once loaded, so the setting is not lost (cacheAfterLoad).
 */
export async function cacheSetHere(b: Record<string, unknown>, by: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const ask = runset.cacheSetAsk(b, d.chatList());
  if ('error' in ask) return { status: ask.status, json: { error: ask.error } };
  const s = await d.store.settings();
  const { kvRam: wasRam, ...rest } = d.runOf(s, ask.model.id);
  const cache = ask.cache ?? rest.cache;
  const kvRam = ask.kvRam ?? wasRam === true;
  // A smaller cache needs flash attention, which the runner then turns on itself; "off" is kept only with f16.
  const fa = cache === 'f16' ? rest.fa : rest.fa === 'on' ? 'on' : undefined;
  const { fa: _fa, ...kept } = rest;
  await d.store.saveSettings({ run: { [ask.model.id]: runset.asSaved(s, ask.model.id, { ...kept, cache, ...(fa ? { fa } : {}), ...(kvRam ? { kvRam: true } : {}) }) } });
  const words = runset.cacheWords(cache, kvRam);
  noted(`${byLog(by)} set the context of ${ask.model.name} on this PC to a ${words}.`);
  const p = d.runnerFor(ask.model.id);
  const loading = loadingNow(ask.model.id);
  const letGo = !loading && !!p && p.view.state === 'connected' && !d.busy(p) && !lending.has(ask.model.id);
  if (letGo) await p!.disconnect();
  else void cacheAfterLoad(ask.model.id).catch(e => log.info('node', `The context setting of ${ask.model.name} could not be checked after its load: ${(e as Error).message}`));
  const when = letGo ? 'It was loaded there and not answering, so it was let go: its next answer starts it with this.' : loading ? 'It is loading there now with the setting it had: once that load is done, and it is not answering, it is let go, so its next answer starts with this.' : p ? 'It is answering there now: it uses this from its next load.' : 'It uses this from its next load.';
  return { status: 200, json: { said: `${ask.model.name} on "${shareState.name}": ${words}. ${when}`, cache, kvRam, letGo, ...(loading ? { loading: true } : {}) } };
}

/**
 * A larger context for one of this PC's chat models, asked for by a linked PC for the web. The size is worked out here
 * (src/webctx.ts) from this PC's own list, memory and the model's training, not taken as sent: the most that fits, up to
 * what was asked.
 */
async function ctxSetHere(b: Record<string, unknown>, by: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const id = typeof b.model === 'string' ? b.model : '';
  const model = d.chatList().find(m => m.id === id);
  if (!model) return { status: 404, json: { error: `${shareState.name} has no such model.` } };
  const asked = Number(b.ctx);
  if (!CONTEXT_SIZES.includes(asked)) return { status: 400, json: { error: 'That is not a context size TOMLIN offers.' } };
  const s = await d.store.settings();
  const run = d.runOf(s, id);
  const fits = (ctx: number) => d.fit(id, { ...run, ctx }).level === 'ok';
  // A model set to load even if it does not seem to fit has no size that fits: the size its settings ask for is kept
  // as asked (the web's own ask below still only grows a context that fits).
  const forced = run.force === true;
  // `exact` (a linked PC's chat settings, can word 'ctx-exact'): that size itself, larger or smaller, when it fits and the
  // model was trained for it. Without it, only ever larger (the web's ask).
  if (b.exact === true) {
    const trained = model.trained ?? 0;
    if (trained > 0 && asked > Math.max(8192, trained) && asked !== run.ctx) return { status: 200, json: { changed: false, exact: true, ctx: run.ctx, said: `${model.name} on "${shareState.name}" was trained for ${trained.toLocaleString('en-GB')} tokens at most, so ${asked.toLocaleString('en-GB')} was not set.` } };
    if (asked !== run.ctx && !forced && !fits(asked)) return { status: 200, json: { changed: false, exact: true, ctx: run.ctx, said: `${asked.toLocaleString('en-GB')} tokens would not fit in the memory free on "${shareState.name}", so ${model.name} stays at ${run.ctx.toLocaleString('en-GB')}.` } };
    if (asked === run.ctx) return { status: 200, json: { changed: false, exact: true, ctx: run.ctx, said: `${model.name} on "${shareState.name}" already runs with ${run.ctx.toLocaleString('en-GB')} tokens.` } };
    await d.store.saveSettings({ run: { [id]: { ...run, ctx: asked } } });
    noted(`${byLog(by)} set the context for ${model.name} on this PC to ${asked} (it was ${run.ctx}).`);
    const q = d.runnerFor(id);
    const let_ = !!q && q.view.state === 'connected' && !d.busy(q);
    if (let_) await q!.disconnect();
    return { status: 200, json: { changed: true, exact: true, ctx: asked, was: run.ctx, letGo: let_, said: `${model.name} on "${shareState.name}": context ${asked.toLocaleString('en-GB')} tokens (it was ${run.ctx.toLocaleString('en-GB')}). ${let_ ? 'It was loaded there and not answering, so it was let go: its next answer starts with this.' : 'It uses this from its next load.'}` } };
  }
  const plan = planWebContext({ current: run.ctx, contexts: CONTEXT_SIZES, trained: model.trained ?? null, fits, want: asked });
  if (!plan.change) return { status: 200, json: { changed: false, ctx: run.ctx, said: plan.limit || `${model.name} on "${shareState.name}" already runs with ${run.ctx.toLocaleString('en-GB')} tokens.` } };
  await d.store.saveSettings({ run: { [id]: { ...run, ctx: plan.ctx } } });
  noted(`${byLog(by)} set the context for ${model.name} on this PC to ${plan.ctx} (it was ${run.ctx}), for the web.`);
  const p = d.runnerFor(id);
  const letGo = !!p && p.view.state === 'connected' && !d.busy(p) && !lending.has(id);
  if (letGo) await p!.disconnect();
  return { status: 200, json: { changed: true, ctx: plan.ctx, was: run.ctx, letGo, said: `${model.name} on "${shareState.name}": context ${plan.ctx.toLocaleString('en-GB')} tokens (it was ${run.ctx.toLocaleString('en-GB')}). ${plan.limit} ${letGo ? 'It was loaded and not answering, so it was let go: its next answer starts it with this.' : p ? 'It is answering there now: it uses this from its next load.' : 'It uses this from its next load.'}`.replace(/\s+/g, ' ').trim() } };
}

/**
 * A linked PC moved a hire off one of this PC's models (or let them go): that model is let go now if it was loaded only
 * for that PC and is not answering or drawing. A worker nobody sits at never drops a model by itself, so without this
 * it stayed loaded until a restart. A model another linked PC uses, or this PC's own owner loaded, is left as it is.
 */
async function letGoHere(link: string, kind: 'chat' | 'image', id: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const onlyFor = (links: Set<string>) => links.size > 0 && [...links].every(l => l === link);
  if (kind === 'image') {
    const v = d.imagePane.view;
    if (!pictureFor || pictureFor.id !== id || v.model !== id || !onlyFor(pictureFor.links) || drawing || d.imageBusy()) return { status: 200, json: { letGo: false } };
    pictureFor = null;
    await d.imagePane.disconnect();
  } else {
    const v = loadedForPc.get(id);
    const r = d.runnerFor(id);
    if (!v || !onlyFor(v.links) || lending.has(id) || !r || r.view.state !== 'connected' || d.busy(r)) return { status: 200, json: { letGo: false } };
    loadedForPc.delete(id);
    await r.disconnect();
  }
  const name = kind === 'image' ? pictureName(d.pictureModels().find(m => m.id === id)) ?? id : d.chatList().find(m => m.id === id)?.name ?? id;
  noted(`Let go of ${name}: the linked PC that loaded it moved its hire off it.`);
  return { status: 200, json: { letGo: true, said: `${name} was let go on "${shareState.name}".` } };
}

/**
 * A linked PC asks this PC to let go of the models it loaded for linked PCs, now (not after the idle minutes), so another
 * model can load. A model answering or drawing is left to finish and named; a model this PC's own owner loaded is never
 * let go, only named.
 */
async function freeHere(by: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const freed: string[] = [];
  const busy: string[] = [];
  const testing: string[] = [];
  const v = d.imagePane.view;
  if (pictureFor && v.model === pictureFor.id && v.state === 'connected') {
    const name = pictureName(d.pictureModels().find(m => m.id === pictureFor!.id)) ?? pictureFor.id;
    if (drawing || d.imageBusy()) busy.push(name);
    else {
      pictureFor = null;
      await d.imagePane.disconnect();
      freed.push(name);
    }
  }
  for (const [id] of [...loadedForPc]) {
    const r = d.runnerFor(id);
    if (!r || r.view.state === 'disconnected') {
      loadedForPc.delete(id);
      continue;
    }
    const name = d.chatList().find(m => m.id === id)?.name ?? id;
    // A speed test on it is named as one (L8), not as an answer.
    if (d.finderTesting?.() === id) {
      testing.push(name);
      continue;
    }
    if (lending.has(id) || d.busy(r)) {
      busy.push(name);
      continue;
    }
    loadedForPc.delete(id);
    await r.disconnect();
    freed.push(name);
  }
  // A model this PC loaded early by itself that nobody has asked since is not its owner's own model yet: let go too,
  // and Load early holds until the next chat, so it is not loaded again at once.
  const early = d.earlyUnasked?.() ?? null;
  const er = early ? d.runnerFor(early) : null;
  if (early && er && er.view.state === 'connected' && !loadedForPc.has(early) && !d.busy(er) && d.finderTesting?.() !== early) {
    holdPreload();
    await er.disconnect();
    freed.push(`${d.chatList().find(m => m.id === early)?.name ?? early} (loaded early, not asked yet)`);
  }
  if (freed.length) await sleep(1500);
  // Still loaded and not let go: this PC's own owner loaded it (or it is the one being used).
  const own: string[] = [];
  if (d.imagePane.view.state === 'connected' && !busy.length && !freed.length) own.push(d.imagePane.view.modelName ?? d.imagePane.view.model ?? 'a picture model');
  for (const m of d.chatList()) {
    const r = d.runnerFor(m.id);
    if (!r || r.view.state === 'disconnected' || loadedForPc.has(m.id) || busy.includes(m.name) || testing.includes(m.name)) continue;
    if (d.finderTesting?.() === m.id) testing.push(m.name);
    else if (r.view.state === 'connected') own.push(m.name);
  }
  if (freed.length) noted(`${byLog(by)} asked this PC to let go of ${freed.join(' and ')}: done.`);
  const parts = [
    freed.length ? `Let go on "${shareState.name}": ${freed.join(', ')}.` : `Nothing to let go on "${shareState.name}" that a linked PC loaded.`,
    ...leftWords(busy, testing),
    own.length ? `Loaded by its own owner, left alone: ${own.join(', ')}.` : '',
  ].filter(Boolean);
  return { status: 200, json: { said: parts.join(' '), freed, busy, testing, own } };
}

/**
 * A linked PC's chat (or one prompt) on one of the models this PC lets linked PCs use: who answers (their name, role and
 * notebooks) was put in by that PC; this PC only loads the model when it is not loaded (beside the kept ones when they
 * fit, else in place of the least recently used one not answering) and answers. Busy: refused with busy, so it asks again.
 */
/** How a linked PC asked for its chat: plain (a Default hire), Think; the working streams back once a second. */
function askOpts(b: Record<string, unknown>, send: Send, link = '', rid: string | null | undefined = null, guest = true): AskOpts {
  // The PC that asked has someone watching the chat (it said loopAsk, 2 Dec 2026): a suspected loop is put to them up
  // this answer's stream and answered through LOOP_DOOR; with no answer in time it is stopped as before (loopask.ts).
  // Never a guest's answer: guests stay unattended.
  const loopAsk = nodeAsks(b, rid, guest) ? (seconds: number, over: AbortSignal) => loopWaits.ask(`${link}|${rid}`, seconds, over, send, LOOP_WAIT_MS, () => box.followed(link, rid!)) : null;
  // The context filled even after compacting: this PC's runner may be started again larger, only with its owner's tick
  // for run settings (src/jobrun/raise.ts), and never for a guest. What happens is said up the answer's stream.
  const raiseGate = guest ? null : { pc: shareState.name, why: () => (carry.cleanAllow(shareState.allow).tune ? '' : runset.tuneRefused(shareState.name)), say: (text: string) => send('status', { text }) };
  // A fold's summary from the host goes without this PC's rules; never a guest's ask.
  const noRules = b.noRules === true && !guest ? { noRules: true } : {};
  return {
    plain: b.plain === true, ...noRules, think: b.think === true, ...(loopAsk ? { loopAsk } : {}), ...(raiseGate ? { raiseGate } : {}),
    onThought: everyFew(1000, (text: string, seconds: number) => send('thinking', { text, seconds })), onReading: everyFew(1000, r => send('reading', r)), onCalling: everyFew(1000, (name: string, chars: number) => send('status', { text: callingWords(name, chars) })) };
}

/**
 * The web tools for an answer a linked PC asked with Web on: run here, with this PC's own search engine (Settings, Web
 * search) and its own home network kept out; what they did goes back with the answer. Null when it was not asked.
 */
/**
 * The tools the asking PC offered for this answer (it said `tools`, 2.0.82 on): this PC's model calls them, the asking PC
 * runs them and gives the results back (src/jobrun/tooltalk.ts). Null when none were offered, or the answer has no
 * request id (the results are matched by it).
 */
/** How long a call waits with the asking PC gone (TOMLIN_TOOL_GONE_SECONDS for tests; at least 1 s). */
const goneMsHere = (): number => {
  const s = Number(process.env.TOMLIN_TOOL_GONE_SECONDS);
  return Number.isFinite(s) && s >= 1 ? s * 1000 : tooltalk.TOOL_GONE_MS;
};

/** How long an answer waits for someone at this PC to finish with its model (TOMLIN_OWNER_WAIT_SECONDS for tests; at least 1 s). */
const ownerWaitMs = (): number => {
  const s = Number(process.env.TOMLIN_OWNER_WAIT_SECONDS);
  return Number.isFinite(s) && s >= 1 ? s * 1000 : nodeline.OWNER_WAIT_MS;
};

function hostToolsFor(b: Record<string, unknown>, send: Send, link: string, rid: string | undefined, guest = false, sees = false): ToolBox | null {
  const wire = tooltalk.cleanWire(b.tools);
  // A call waits only while the asking PC still follows this answer: gone for good, the answer is ended (tooltalk TOOL_GONE_MS).
  const asker: tooltalk.Asker | undefined = rid ? { present: () => box.followed(link, rid), giveUp: () => void box.stop(link, rid) } : undefined;
  return wire && rid ? tooltalk.nodeBox(wire, send, toolWaits, `${link}|${rid}|`, guest ? tooltalk.GUEST_TOOL_WAIT_MS : tooltalk.TOOL_WAIT_MS, asker, goneMsHere(), sees) : null;
}

/** Whether the model loaded at `base` can call tools (its chat format says so): the same question the asking PC puts to its own. */
async function callsTools(base: string | null | undefined): Promise<boolean> {
  if (!base) return false;
  try {
    const r = await runnerFetch(`${base}/props`, { headers: runnerHeaders(base), signal: AbortSignal.timeout(5000) });
    if (!r.ok) return false;
    const p = (await r.json()) as { chat_template?: unknown; chat_template_caps?: { supports_tools?: boolean } };
    // Whether its template takes enable_thinking, for the answer asked for after its working is stopped (2 Dec 2026).
    noteTemplate(base, p.chat_template);
    return p.chat_template_caps?.supports_tools === true;
  } catch {
    return false;
  }
}

async function webFor(b: Record<string, unknown>, send: Send): Promise<{ turn: WebTurn; box: ToolBox } | null> {
  const ask = cleanWebAsk(b.web);
  if (!ask) return null;
  const search = (await d.store.settings()).webSearch ?? { provider: 'duckduckgo' as const };
  const turn = new WebTurn(ask.seed, { search, perCall: ask.perCall, total: ask.total, onStatus: text => send('status', { text }) });
  // Each page read through the prompt scan (src/promptscan.ts): a flagged one is fenced as data and the web stops there,
  // since nobody here can be asked on a card.
  const run = webGuard((n: string, a: string, s: AbortSignal, r: number) => turn.run(n, a, s, r), why => send('status', { text: `A web page looked like it held orders for an AI (${why}): it was marked as data and no more pages are read for this answer.` }));
  return { turn, box: { defs: WEB_TOOLS, run, rounds: WEB_ROUNDS, onCall: (n, a) => send('status', { text: callWords(n, a) }) } };
}

/**
 * Work from a linked PC's queue (it said `queue`): the picture model this PC loaded for linked PCs makes way when a chat
 * model does not fit beside it (the queue sends one thing at a time to each PC, so the other model waits idle). Never one its owner loaded,
 * nor one drawing. True when it was unloaded.
 */
async function pictureMakesWay(): Promise<boolean> {
  const v = d.imagePane.view;
  if (!pictureFor || v.model !== pictureFor.id || v.state !== 'connected' || drawing || d.imageBusy()) return false;
  noted(`Unloading ${pictureName(d.pictureModels().find(m => m.id === pictureFor!.id)) ?? pictureFor.id} to make room for a chat model a linked PC's queue asked for.`);
  pictureFor = null;
  await d.imagePane.disconnect();
  await sleep(1500);
  return true;
}

/**
 * A chat model linked PC `pc` asked for does not fit: the chat models loaded only for that PC and not answering are
 * unloaded one at a time, oldest first, until it fits (P1-4, 3 Nov: one was unloaded, then Gemma 4 was refused with three
 * test models idle). Returns where it goes now, or `refused` when it still does not fit with all of them gone.
 */
async function chatsMakeRoomFor(id: string, pc: string, link: string, refused: Place): Promise<Place> {
  const out: string[] = [];
  let at = refused;
  const free = (x: string) => { const r = d.runnerFor(x); return !!r && r.view.state === 'connected' && !d.busy(r) && !lending.has(x); };
  for (const other of nodestaff.makeWayOrder(loadedForPc, link, id, free)) {
    // Looked at again before each: during the last one's 1.5 s an answer may have started on this one, or it was let go.
    const r = d.runnerFor(other);
    if (!r || !loadedForPc.has(other) || !free(other)) continue;
    out.push(d.chatList().find(m => m.id === other)?.name ?? other);
    loadedForPc.delete(other);
    await r.disconnect();
    await sleep(1500);
    at = d.place(id);
    if (!('error' in at)) break;
  }
  if (out.length) noted(`Unloaded ${out.join(' and ')} (loaded for ${byLog(pc)}, not answering) to make room for a chat model it asked for.`);
  return at;
}

/** The other way round: chat models this PC loaded for linked PCs, not answering, make way for a picture model that does not fit. */
async function chatsMakeWay(model: string, signal?: AbortSignal): Promise<string[]> {
  const out: string[] = [];
  for (const [id] of [...loadedForPc].sort((a, b) => a[1].at - b[1].at)) {
    // Stop pressed while they make way: no more are unloaded (the picture is not drawn either).
    if (signal?.aborted) break;
    // Room in RAM, and room on the card: chat models left on the card sent pictures to the CPU with no word (2 Nov).
    if (d.pictureFit(model) !== 'no' && d.pictureRoom(model)) break;
    const r = d.runnerFor(id);
    if (!r || lending.has(id) || d.busy(r) || r.view.state !== 'connected') continue;
    out.push(d.chatList().find(m => m.id === id)?.name ?? id);
    loadedForPc.delete(id);
    await r.disconnect();
    await sleep(1500);
  }
  if (out.length) noted(`Unloaded ${out.join(' and ')} to make room for a picture model a linked PC asked for.`);
  return out;
}

/** A guest's tools (src/nodeline.ts guestBox): fewer rounds, and their results count against its prompt cap. Others: as given. */
function boxFor(box: ToolBox | undefined, guestRoom: number | null): ToolBox | undefined {
  return box && guestRoom !== null ? nodeline.guestBox(box, guestRoom) : box;
}

async function modelChat(b: Record<string, unknown>, turns: ChatTurn[] | null, ask: { system: string; user: string }, maxTokens: number, res: ServerResponse, forPc: string, keep: KeepAt | null, link: string, guestRoom: number | null = null, isGuest = false) {
  const id = String(b.model ?? '');
  const runner = d.runnerFor(id);
  // Refused before anything is unloaded to make room for it (J2-03), as loadHere is: a model not shared or lent out, or
  // a message refused. Whether it is busy is asked again below, once its place is known.
  const first = nodestaff.modelRefusal(id, { onPc: x => d.chatList().find(m => m.id === x)?.name ?? null, busy: false, pcName: shareState.name, lentTo: lentTo() });
  if (first) return workerJson(res, first.busy || first.lent ? 409 : 403, first);
  const verdict = checkMessage(turns ? turns.at(-1)!.content : ask.user, { recent: [] });
  if (!verdict.ok) return workerJson(res, 400, { error: REFUSAL[verdict.reason] });
  let at = runner ? null : d.place(id);
  if (at && 'error' in at && b.queue === true && (await pictureMakesWay())) at = d.place(id);
  if (at && 'error' in at && d.chatList().some(m => m.id === id)) at = await chatsMakeRoomFor(id, forPc, link, at);
  const swapped = at && !('error' in at) && !at.already && at.replaces ? d.runnerFor(at.replaces) : null;
  // At once: a runner with a slot free takes another answer beside the ones it writes (the line let it in).
  const slots = runner ? atOnceFor(id) : 1;
  const busy = slots > 1 ? lending.count(id) >= slots : lending.has(id) || (!!runner && d.busy(runner)) || (!!swapped && (d.busy(swapped) || lending.has(swapped.view.model ?? '')));
  const why = nodestaff.modelRefusal(id, { onPc: x => d.chatList().find(m => m.id === x)?.name ?? null, busy, pcName: shareState.name, lentTo: lentTo() });
  if (why) return workerJson(res, why.busy || why.lent ? 409 : 403, why);
  // The asking PC names this one before it ("Worker PC": ...): said once, not twice.
  if (at && 'error' in at) return workerJson(res, 409, { error: at.error });
  const name = d.chatList().find(m => m.id === id)!.name;
  const fresh = runner?.view.state !== 'connected';
  let answered = false;
  const asked = Date.now();
  // Counted as answering while it runs; a copy of a request already running here only follows it, and its count goes at
  // once (src/jobrun/lendhold.ts, F1).
  await holdWhile(lending, id, () => runFor(res, keep, `Answering for ${forPc}`, { pc: forPc, link, project: projectOf(b), rules: b.rules }, async (send, signal) => {
    // The answer so far is sealed and sent as it grows, not at every word-piece (src/engine.ts paced).
    const words = paced(text => send('text', { text }));
    try {
      const got = await brainForRef(id, forPc, 'on that PC', (text, load) => send('status', { text, ...(load ? { load } : {}) }), signal);
      loadedFor(id, forPc, link, fresh);
      // Someone at this PC started a chat on it while it loaded: theirs finishes first (it is never cut for a linked PC).
      // Not for ever: a busy mark that never clears held this PC's line for good (TOMLIN_OWNER_WAIT_SECONDS for tests).
      const pane = slots <= 1 ? got.pane : null;
      if (pane) {
        const waited = await nodeline.waitForOwner(() => d.busy(pane), signal, { limitMs: ownerWaitMs(), sleep, told: () => send('status', { text: `${name} is answering someone at that PC first.` }) });
        if (waited === 'timeout') throw new Error(nodeline.ownerWaitWords(name));
      }
      // A model started without its own chat template (--no-jinja) is offered no tools: llama-server refuses them (T8).
      const plain = startedPlain(got.pane ?? d.runnerFor(id) ?? d.chat);
      const web = got.here && !plain ? await webFor(b, send) : null;
      // The asking PC's own tools (files, web, research ...): this model calls them, that PC runs them.
      // A picture a tool of the asking PC sends back is shown to this model when it was started with its vision add-on.
      const seat = got.pane ?? d.runnerFor(id);
      const offered = got.here && !plain ? hostToolsFor(b, send, link, keep?.rid, isGuest, !!seat && !!d.sees?.(seat)) : null;
      const hostTools = offered && (await callsTools(got.pane?.worker.base ?? d.runnerFor(id)?.worker.base ?? d.chat.worker.base)) ? offered : null;
      const box = boxFor(hostTools ?? web?.box, guestRoom);
      if (turns) await got.brain.chat(turns, maxTokens, words.push, signal, { ...askOpts(b, send, link, keep?.rid, isGuest), ...(box ? { tools: box } : {}) });
      else await got.brain.ask(ask.system, ask.user, maxTokens, words.push, signal, { ...(box ? { tools: box } : {}), ...(b.repeatSentences === false ? { repeatSentences: false } : {}) });
      words.flush();
      send('done', { model: name, speed: got.brain.last ?? null, thought: got.brain.thought ?? null, ...(got.brain.drafts?.length ? { drafts: got.brain.drafts } : {}), usage: usedHere(), ...(got.brain.cut ? { cut: true } : {}), ...(web?.turn.uses.length ? { tools: web.turn.uses } : {}), ...(offered && !hostTools ? { toolsOff: `${name} cannot call tools` } : {}) });
      answered = true;
    } catch (e) {
      words.flush();
      // The runner crashed here: the fault goes with the error, so the asking PC's notice names it (src/faults.ts).
      // Stopped by the asking PC: no error goes back to it (it asked for the stop), and none is logged as a fault here.
      if (!signal.aborted) {
        const fault = await faultHook.find?.(id, asked).catch(() => null);
        send('error', { text: (e as Error).message, ...(fault ? { fault } : {}) });
      }
    } finally {
      lending.delete(id);
      linkedAt = Date.now();
      // Stopped (or failed) after it had loaded but before it was counted: still loaded for that PC, so it drops too.
      if (fresh && !loadedForPc.has(id) && d.runnerFor(id)?.view.state === 'connected') loadedFor(id, forPc, link, true);
      nodestaff.afterRun(loadedForPc, link, answered, Date.now());
      if (answered && pictureFor?.links.has(link)) pictureFor.at = Date.now();
    }
  }));
}

/** Chat models a linked PC asked to have loaded before any question, while each loads or after it failed (and why). */
const loadsAsked = new Map<string, { state: 'loading' | 'failed'; error?: string }>();

/**
 * A linked PC asks for one of this PC's chat models to be loaded now, before any question (a hire just put on this PC):
 * the load is started and this answers at once; asked again with `only`, it says how the load stands (loaded, loading,
 * failed with why, or none). The model makes room as it does for an answer, counts as loaded for that PC (so it drops
 * when unused, like one loaded by a question), and one its owner already loaded is left as it is.
 */
async function loadHere(id: string, only: boolean, forPc: string, link: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const now = (): Record<string, unknown> => {
    const a = loadsAsked.get(id);
    if (a) return { state: a.state, ...(a.error ? { error: a.error } : {}) };
    const st = d.runnerFor(id)?.view.state;
    return { state: st === 'connected' ? 'loaded' : st === 'loading' ? 'loading' : 'none' };
  };
  if (only) return { status: 200, json: now() };
  const why = nodestaff.modelRefusal(id, { onPc: x => d.chatList().find(m => m.id === x)?.name ?? null, busy: false, pcName: shareState.name, lentTo: lentTo() });
  if (why) return { status: why.lent ? 409 : 403, json: why };
  const runner = d.runnerFor(id);
  if (runner?.view.state === 'connected') {
    loadsAsked.delete(id);
    loadedFor(id, forPc, link, false);
    return { status: 200, json: { state: 'loaded' } };
  }
  // Loading already (asked twice, or a question is loading it): followed, not started again.
  if (loadsAsked.get(id)?.state === 'loading' || lending.has(id)) return { status: 200, json: { state: 'loading' } };
  // Claimed before room is made (J2-08): a second ask meanwhile follows this load, never starts one beside it.
  loadsAsked.set(id, { state: 'loading' });
  let at = runner ? null : d.place(id);
  if (at && 'error' in at) at = await chatsMakeRoomFor(id, forPc, link, at).catch(e => { loadsAsked.delete(id); throw e; });
  if (at && 'error' in at) {
    loadsAsked.delete(id);
    return { status: 409, json: { error: at.error } };
  }
  lending.add(id);
  void (async () => {
    try {
      // In the asking PC's scope, so the load's log line names it, not this PC's owner (L33).
      await inScope({ project: '', forPc, forLink: link }, () => brainForRef(id, forPc, 'on that PC', () => undefined, new AbortController().signal));
      loadedFor(id, forPc, link, true);
      loadsAsked.delete(id);
    } catch (e) {
      loadsAsked.set(id, { state: 'failed', error: (e as Error).message });
    } finally {
      lending.delete(id);
      linkedAt = Date.now();
    }
  })();
  return { status: 200, json: { state: 'loading' } };
}

export let drawing = false;

/**
 * Clips for linked PCs (src/videolink.ts): none while its owner uses this PC ("I need to use the pc") or while a picture is
 * being drawn (a locked TOMLIN still makes them, as it draws pictures for linked PCs). Its video runner is given with videoNode.setRunner.
 */
export const videoNode = new VideoNode({
  name: () => shareState.name,
  away: () => shareState.away ?? null,
  // A chat model answering a linked PC holds the card too: the clip waits for it (the shot list holds and asks again).
  busy: () => (lentTo() ? `it is lending its card memory to "${lentTo()}" (Max mode)` : drawing || d.imageBusy() ? 'it is drawing a picture' : chatAnswering() ? 'it is answering a chat for a linked PC' : null),
  makeRoom: () => modelsMakeWayForClip(),
});

/** A chat model loaded for a linked PC is answering now. */
function chatAnswering(): boolean {
  for (const [id] of loadedForPc) {
    const r = d.runnerFor(id);
    if (lending.has(id) || (r && r.view.state === 'connected' && d.busy(r))) return true;
  }
  return false;
}

/**
 * Before a clip for a linked PC: the chat models and the picture model this PC loaded for linked PCs, doing nothing now,
 * are let go, so the video model has the card (they stay loaded 10 minutes after their last use, and a 720p clip stopped
 * with "exit code 1" beside one, 28 Nov). Its own owner's models are left as they are. The names let go.
 */
async function modelsMakeWayForClip(): Promise<string[]> {
  const out: string[] = [];
  for (const [id] of [...loadedForPc]) {
    const r = d.runnerFor(id);
    if (!r || r.view.state !== 'connected') {
      loadedForPc.delete(id);
      continue;
    }
    if (lending.has(id) || d.busy(r)) continue;
    out.push(d.chatList().find(m => m.id === id)?.name ?? id);
    loadedForPc.delete(id);
    await r.disconnect();
  }
  const v = d.imagePane.view;
  if (pictureFor && v.model === pictureFor.id && v.state === 'connected' && !drawing && !d.imageBusy()) {
    out.push(pictureName(d.pictureModels().find(m => m.id === pictureFor!.id)) ?? pictureFor.id);
    pictureFor = null;
    await d.imagePane.disconnect();
  }
  // The memory goes back to the card a moment after a runner ends.
  if (out.length) {
    await sleep(1500);
    noted(`Let go of ${out.join(' and ')} (loaded for a linked PC, not in use) to make room on the card for a clip.`);
  }
  return out;
}

/**
 * A picture for a linked PC. With `model`: one of the picture models this PC lets linked PCs use, loaded first when it
 * is not (in place of the picture model loaded here, when that one is not drawing), drawn as asked. Without (an older
 * PC): on the picture model connected here, or another of this PC's own for the style. One picture at a time: a second
 * PC is told busy and asks again.
 */
async function workerDraw(b: Record<string, unknown>, res: ServerResponse, forPc: string, link: string, keep: KeepAt | null = null, may: (id: string) => boolean = () => true) {
  // Up to the whole prompt with its cards' words (src/cards.ts PROMPT_MOST), as the PC that asked allows.
  const prompt = String(b.prompt ?? '').replace(/\s+/g, ' ').trim().slice(0, PROMPT_MOST);
  if (!prompt) return workerJson(res, 400, { error: 'no prompt was sent.' });
  if (b.staff !== undefined) return workerJson(res, 410, { error: nodestaff.RETIRED_NODE_HIRE });
  // A clip being made for a linked PC holds the card (src/videolink.ts).
  if (videoNode.working()) return workerJson(res, 409, { error: 'that PC is making a clip for a linked PC now. Try again when it is done.', busy: true });
  const style = brains.isStyle(b.style) ? b.style : null;
  const size = (n: unknown) => (Number.isInteger(n) && (n as number) >= 64 && (n as number) <= 2048 ? (n as number) : undefined);
  const choices = nodestaff.drawChoices(b);
  // A character's or a location's ticked pictures, sent as data (src/drawrefs.ts): checked, then given to the runner.
  const refData = cleanRefImages(b.refImages);
  const models = d.pictureModels();
  const want = typeof b.model === 'string' && b.model ? b.model : null;
  if (want && !may(want)) return workerJson(res, 403, notOnPass());
  if (want) {
    const v = d.imagePane.view;
    const busy = drawing || d.imageBusy() || (v.state === 'loading' && v.model !== want);
    const why = nodestaff.modelRefusal(want, { onPc: x => pictureName(models.find(m => m.id === x && m.installed)), busy, pcName: shareState.name, lentTo: lentTo() });
    if (why) return workerJson(res, why.busy || why.lent ? 409 : 403, why.busy ? { ...why, error: why.error.replace('is answering something else', 'is drawing something else') } : why);
    return drawShared(models.find(m => m.id === want)!, { prompt, style, width: size(b.width), height: size(b.height), ...choices, ...(refData.length ? { refData } : {}) }, res, forPc, link, keep);
  }
  const v = d.imagePane.view;
  if (v.state !== 'connected') return workerJson(res, 409, { error: 'no picture model is connected on that PC. Its owner connects one in an artist\'s chat there; nothing loads by itself.' });
  if (drawing) return workerJson(res, 409, { error: 'that PC is already drawing a picture for another PC. Try again in a minute.' });
  const loaded = models.find(m => m.id === v.model);
  if (!loaded) return workerJson(res, 409, { error: 'its connected picture model is not one TOMLIN knows.' });
  if (!may(loaded.id)) return workerJson(res, 403, notOnPass());
  // The connected picture model draws for them; a swap for the style goes to another installed one.
  const notLent = nodestaff.modelRefusal(loaded.id, { onPc: x => pictureName(models.find(m => m.id === x && m.installed)), busy: false, pcName: shareState.name, lentTo: lentTo() });
  if (notLent) return workerJson(res, notLent.lent ? 409 : 403, notLent);
  drawFor(res, keep, `Drawing for ${forPc}`, async (send, signal) => {
    try {
      // A guest's style swap goes only to a picture model its pass names.
      const plan = brains.modelForStyle(style, loaded, models.filter(m => m.installed && may(m.id)), true);
      if (plan.swap) {
        send('progress', { state: 'starting', text: `Switching to ${plan.use.name.replace(/\s*\(.*\)$/, '')} for the style` });
        if (!(await d.swapImage(plan.use.id))) throw new Error(`${plan.use.name} did not load there. Its owner can connect it in an artist's chat there.`);
      }
      const r = await d.draw({ prompt, mode: style ? brains.modeOfStyle(style) : 'custom', width: size(b.width), height: size(b.height), forPc, ...choices, ...(refData.length ? { refData } : {}) }, p => send('progress', p), signal);
      if ('error' in r) throw new Error(r.error);
      send('picture', { png: r.png.toString('base64'), modelName: r.modelName, modelPrompt: r.modelPrompt, mode: r.mode, seconds: r.seconds, made: r.made, note: [plan.note, r.note ? `says: ${r.note}` : ''].filter(Boolean).join('; ') });
    } catch (e) {
      send('error', { text: (e as Error).message });
    }
  });
}

/**
 * A drawing for a linked PC, one at a time. Asked with a request id (`keep`, 2.0.89 on) it runs to its end when that PC
 * goes away, and the picture waits in the outbox until that PC collects it (src/outbox.ts); without (an older PC),
 * closing the connection stops it, as before. `after` runs once it has ended either way.
 */
function drawFor(res: ServerResponse, keep: KeepAt | null, label: string, work: (send: Send, signal: AbortSignal) => Promise<void>, after?: () => void): void {
  drawing = true;
  lineStarted.add(res);
  const served = servingFor(label);
  const end = () => {
    drawing = false;
    served();
    lineEnd(res);
    after?.();
  };
  if (keep) {
    let sig: AbortSignal | null = null;
    const started = box.start(keep.owner, keep.rid, keep.lock, followerOf(res, () => !!sig?.aborted), (send, signal) => {
      sig = signal;
      return work(send, signal).finally(end);
    });
    // The same drawing was running here already (N3): this one follows it and lets its own turn go (the drawing mark
    // is that drawing's to clear).
    if (!started) {
      served();
      lineEnd(res);
    }
    return;
  }
  // The follower writes a line every 20 s while the model works, so the manager PC does not give up on a long silence.
  const ac = new AbortController();
  const f = followerOf(res, () => ac.signal.aborted);
  res.on('close', () => ac.abort());
  void work(f.send, ac.signal).finally(() => {
    end();
    f.end();
  });
}

/** A picture model's name as people read it ("DreamShaper 8", not its file details), or null when it is not here. */
const pictureName = (m: brains.PictureModel | undefined) => (m ? m.name.replace(/\s*\(.*\)$/, '') : null);

/**
 * A picture on one of the picture models this PC lets linked PCs use: loaded first when it is not (the picture model
 * loaded here makes way, it is not drawing: checked before), then drawn as the linked PC asked (its artist's words are
 * already in the prompt). A picture model loaded for a linked PC is dropped by itself 10 minutes after its last picture
 * (src/picturelock.ts PICTURE_DROP_MS): long enough for pictures one after another, short while the PC is locked.
 */
async function drawShared(model: brains.PictureModel, ask: { prompt: string; style: brains.Style | null; width?: number; height?: number; quality?: string; seed?: number; negative?: string; refData?: string[] }, res: ServerResponse, forPc: string, link: string, keep: KeepAt | null) {
  const name = pictureName(model)!;
  drawFor(res, keep, `Drawing for ${forPc}`, async (send, signal) => {
    // What happens to this picture goes in this PC's log (26 Nov: two pictures stopped part-way with nothing logged).
    const what = `Picture for "${forPc}" (${name}${ask.quality ? `, ${ask.quality}` : ''})`;
    const t0 = Date.now();
    log.info('picture', `${what}: started${keep ? '' : ' (an older PC: closing the link stops it)'}.`);
    const stopReadings = startReadings(what, line => log.info('picture', line));
    let lastNote = '';
    const noted = (p: Record<string, unknown>) => {
      if (typeof p.note === 'string' && p.note && p.note !== lastNote) log.warn('picture', `${what}: ${(lastNote = p.note)}`);
      send('progress', p);
    };
    signal.addEventListener('abort', () => log.warn('picture', `${what}: stopped after ${Math.round((Date.now() - t0) / 1000)} s (${keep ? 'Stop was pressed on that PC' : 'that PC closed the link'}).`), { once: true });
    try {
      const v = d.imagePane.view;
      const fresh = !(v.model === model.id && v.state === 'connected');
      // Chat models loaded here for linked PCs make way when it does not fit, in RAM or on the card. Before every picture,
      // not only a fresh load: a chat model loaded after the picture model shared the card with it, and a picture then
      // sat in "Turning it into pixels" for most of an hour.
      const made = await chatsMakeWay(model.id, signal);
      // Stop pressed while they made way: nothing is loaded and no picture is asked for.
      if (signal.aborted) throw new Error('Stopped.');
      if (!d.pictureRoom(model.id)) log.warn('picture', `${what}: the graphics card is shared with a chat model that could not be unloaded (its owner loaded it, or it is answering), so this picture may be slow.`);
      if (!fresh && made.length) send('progress', { state: 'starting', text: `Unloaded ${made.join(' and ')} there to make room on the graphics card` });
      if (fresh) {
        send('progress', { state: 'starting', text: `${made.length ? `Unloaded ${made.join(' and ')} there to make room. ` : ''}${v.state === 'connected' && v.model ? `Switching to ${name} there` : `Loading ${name} there`}` });
        if (!(await d.loadImage(model.id, signal))) throw new Error(signal.aborted ? 'Stopped.' : `${name} did not load on "${shareState.name}" (its owner may have started a picture there, or it is too big for that PC's memory now).`);
        pictureFor = { id: model.id, by: new Set([forPc]), links: new Set([link]), at: Date.now() };
      } else if (pictureFor?.id === model.id) {
        pictureFor.by.add(forPc);
        pictureFor.links.add(link);
      }
      const r = await d.draw({ prompt: ask.prompt, mode: ask.style ? brains.modeOfStyle(ask.style) : 'custom', width: ask.width, height: ask.height, forPc, quality: ask.quality, seed: ask.seed, negative: ask.negative, ...(ask.refData?.length ? { refData: ask.refData } : {}) }, p => noted(p as Record<string, unknown>), signal);
      if ('error' in r) throw new Error(r.error);
      log.info('picture', `${what}: done in ${Math.round((Date.now() - t0) / 1000)} s (${r.seconds} s drawing).`);
      send('picture', { png: r.png.toString('base64'), modelName: r.modelName || name, modelPrompt: r.modelPrompt, mode: r.mode, seconds: r.seconds, made: r.made, note: r.note ? `says: ${r.note}` : '' });
    } catch (e) {
      log.error('picture', `${what}: failed after ${Math.round((Date.now() - t0) / 1000)} s: ${(e as Error).message}`);
      send('error', { text: (e as Error).message });
    } finally {
      stopReadings();
    }
  }, () => {
    if (pictureFor?.id === model.id) pictureFor.at = Date.now();
  });
}

/**
 * What the doors (src/jobrun/doors) take from this file: its helpers, and its state read as it is at each use (the
 * share settings are replaced whole when they are saved, so a door never holds on to them).
 */
const nodeSide = {
  get shareState() { return shareState; },
  get usbStick() { return usbStick; },
  get box() { return box; },
  get claims() { return claims; },
  get giveNode() { return giveNode; },
  get powerOffNode() { return powerOffNode; },
  get permNode() { return permNode; },
  clockHere,
  workerJson, saveShare, keepOf, lockOf, noted, sharedNow, stickApps, LINUX_DOOR, line, lineKick, GUEST_CAN, installedAt,
  keptDiskNow, memRoomNow, modelsRoomNow, videosNow, runnerHello, imageHello, onThisPc, clusterHello, lanList, chatCharsHere, askReadByHost,
  loadedForPc, ownerSet, claimAsk, claimView, setAwayEnd, videoNode, followerOf, runSetHere, ctxSetHere, freeHere, letGoHere, loadHere,
  usbAdminCheck, notOnPass, lineTurn, lineOld, lineNotStarted, collectHere, workerDraw, modelChat, runFor, projectOf, webFor,
  hostToolsFor, callsTools, boxFor, askOpts, usedHere, toolWaits, loopWaits, guard, nodePairKey, usePairNonce,
  readPeerHellos: readNodeClusterHellos,
};
export type NodeSide = typeof nodeSide;

// ---- A cluster this node runs for the PC it works for (src/jobrun/peercluster.ts) ----

/** Whether the admin link that set a node cluster is still linked here (it counts only while it is). */
/** A host named by the name it is linked under here (`by`, as the doors pass it), in this PC's log: with its mode (src/pclog.ts hostLog). */
const byLog = (by: string): string => hostLog(shareState.paired.find(l => l.name === by) ?? { hash: '', name: by });
const adminHere = (by: string) => shareState.paired.some(l => l.role === undefined && keepOf(l) === by);
/** Asks each member of this node's cluster for its lending facts now. */
function readNodeClusterHellos(): Promise<void> {
  return peercluster.readPeerHellos(shareState.nodeCluster, shareState.peers ?? peerlink.NO_PEERS, adminHere);
}
/**
 * Max mode borrows from the members while the cluster is on (src/jobrun/maxhost.ts), and their facts are read again
 * each minute while it is, so a load never waits on them. Hooked up when sharing starts (startShare), not as the module
 * loads: maxhost.ts may still be loading then.
 */
let nodeClusterHooked = false;
function hookNodeCluster(): void {
  if (nodeClusterHooked) return;
  nodeClusterHooked = true;
  setNodeLenders(() => ({ on: peercluster.nodeClusterOn(shareState.nodeCluster, adminHere), lenders: peercluster.peerLenders(shareState.nodeCluster, shareState.peers ?? peerlink.NO_PEERS, adminHere), read: readNodeClusterHellos, plain: shareState.nodeCluster?.plain === true }));
  setInterval(() => void readNodeClusterHellos().catch(() => undefined), 60_000).unref();
  void readNodeClusterHellos().catch(() => undefined);
}

/** The worker side: pair, hello, run, draw. Home network only, no browser pages (no Origin), a paired token for all but pair. */
async function workerRoute(req: IncomingMessage, res: ServerResponse) {
  try {
    const ip = req.socket.remoteAddress ?? '';
    if (!share.isPrivateAddress(ip)) return workerJson(res, 403, { error: 'This worker only answers PCs on its own home network.' });
    if (req.headers.origin) return workerJson(res, 403, { error: 'Web pages cannot use this worker.' });
    const p = new URL(req.url ?? '/', 'http://worker').pathname;
    if (req.method === 'POST' && p === '/worker/pair') return await pair(req, res, ip, nodeSide);
    // Only enough to be found on the home network: that this is TOMLIN, its name, whether it asks for a PIN. Its id (no
    // secret: it is in every hello, and only the link's keys prove it) tells apart two systems on one box at one address.
    // `guests`: the guest networks this PC takes guests for (src/guestpass.ts guestNets), so a guest's scan finds a host's PCs as one.
    if (req.method === 'GET' && p === '/worker/whoami') {
      // Asked by this PC's address or a home network name only: a web page that points a public name at this PC is refused (S2).
      if (!share.homeHostOk(req.headers.host)) return workerJson(res, 403, { error: 'Ask this worker by its address or its name on the home network.' });
      const guests = shareState.on ? guestpass.guestNets(shareState) : [];
      return workerJson(res, 200, { app: 'smart-manager', name: shareState.name, version: d.version, pin: shareState.pinOn, link: link.LINK_VERSION, id: shareState.id, ...(guests.length ? { guests } : {}), ...whoamiExtra() });
    }
    // The link is named by its token's fingerprint: the token itself never crosses the network after linking.
    const named = /^Link ([0-9a-f]{64})$/.exec(req.headers.authorization ?? '')?.[1];
    const who = share.pairedByHash(shareState, named);
    if (!who) {
      // Not a link: a PC a host introduced to this one (src/peerlink.ts) has its own, much shorter, set of doors.
      const peer = peerlink.peerByHash(shareState.peers ?? peerlink.NO_PEERS, named);
      if (peer) return peerDoor(req, res, p, peer);
      return workerJson(res, 401, { error: 'that PC no longer knows this one (it was removed there, or set up again)' });
    }
    // Every message from here on is sealed both ways (F7 E1): one that does not open is refused.
    const keys = link.keysOf(who.key);
    if (!keys) return workerJson(res, 401, { error: 'this link was made before links were encrypted. Link this PC again from the main PC (Settings, Add another PC, Find PCs on my network, then the setup code).' });
    if (req.method !== 'POST') return workerJson(res, 405, { error: 'this PC only takes sealed messages. Update TOMLIN on the main PC.' });
    // A piece of a file (a model or a restore point sent here): the request rides in a header, the piece is the body.
    const putDoor = p === '/worker/carry-put' || p === '/worker/backup-put' || p === '/worker/backups-put' || p === '/worker/update-put' || p === '/worker/git-put' || p === '/worker/runner-put' || p === '/worker/linux-put';
    // A project backup's file list and the ids asked about are long (up to 100,000 files); a clip's job may carry its start picture.
    const limit = p === COMPUTE_DOOR ? COMPUTE_BODY : p === GPU_DOOR ? GPU_BODY : p === '/worker/run' ? chatBytesFor(await chatCharsHere()) : p === '/worker/tool-result' ? chatBytesFor(await chatCharsHere()) + TOOL_RESULT_PICS_BODY : p === '/worker/update-offer' ? 4 << 20 : p === VIDEO_MAKE ? VIDEO_MAKE_BODY : p === '/worker/draw' ? DRAW_BODY : p === '/worker/git-commit' ? 32 << 20 : p === '/worker/git-have' || p === '/worker/passes-put' || p === '/worker/peer-put' ? 1 << 20 : 16_384;
    // Read whole before the seal can be checked: refused at once when it says it is larger than this door takes, or when
    // this link (or all of them) already has that much being read (S4). A piece is read only after its header opens.
    const declared = Number(req.headers['content-length']);
    if (!putDoor && declared > limit) return workerJson(res, 400, { error: 'that request is too large for this PC to take at once, so it was refused.' });
    // The room comes from this link's own budget only when the request proves the link's keys first (link.BODY_PROOF):
    // the fingerprint alone (seen on the network) cannot hold it. A host too old to send the proof draws on a small room
    // of its own, kept apart, so holding that never refuses an up-to-date host.
    const wants = declared >= 0 && declared <= limit ? declared : limit;
    const giveBack = putDoor || limit <= 16_384 ? () => undefined : link.bodyProven(keys, req.headers[link.BODY_PROOF], p, taken) ? bodies.take(who.hash, wants) : unprovenBodies.take(who.hash, wants);
    if (!giveBack) return workerJson(res, 429, { error: 'this PC is taking in other large requests from linked PCs now. Try again in a minute.' });
    let sent: Record<string, unknown> | { box: string };
    try {
      sent = putDoor ? { box: String(req.headers['x-link'] ?? '') } : await d.body(req, limit);
    } finally {
      giveBack();
    }
    const opened = link.openRequest(keys, sent, p, taken);
    if ('error' in opened) return workerJson(res, 400, { error: opened.error });
    // Guests (src/guestpass.ts): THE check of role and end date, for every door, before anything here is read or done.
    const refusedHere = guestpass.doorRefusal(shareState, who, p);
    if (refusedHere) {
      sealers.set(res, { keys, id: opened.id, n: 0 });
      // An expired (or blocked) guest is told whether it may ask its host, and what became of its last request.
      const told = refusedHere.guest === 'expired' || refusedHere.guest === 'blocked' ? { ...refusedHere, ...guestpass.askState(shareState.passAsks ?? [], who) } : refusedHere;
      return workerJson(res, refusedHere.status, told);
    }
    const guest = who.role === 'guest';
    if (guest) {
      const used = guestpass.passOf(shareState, who);
      if (used && guestpass.touchSeen(used)) void saveShare().catch(notSaved('link', 'the sharing settings'));
    }
    /** Whether this link may use model `id` here (a guest: only its pass's). */
    const may = (id: string | null | undefined) => guestpass.modelAllowed(shareState, who, id);
    // A piece (up to 16 MB) is read only once its sealed request has opened: the fingerprint alone gets nothing read.
    const raw = putDoor ? await rawBody(req, carry.PIECE + 1024) : null;
    sealers.set(res, { keys, id: opened.id, n: 0 });
    const piece = raw ? link.openBytes(link.toNode(keys), raw, `piece|${opened.id}`) : undefined;
    if (raw && !piece) {
      // Said in the log and to the sender with why (2 Dec 2026): on 1 Dec every piece from one host was refused here
      // with no line on either PC. The host's check (link.PIECE_SUM) tells a cut, a change on the network and a piece
      // sealed wrongly apart; a host from before it sends none, and is answered as before.
      const sent = link.openPieceSum(keys, req.headers[link.PIECE_SUM], opened.id);
      const { why, got } = link.pieceWhy(raw, sent);
      log.warn('link', `A piece from ${hostLog(who)} for ${p} did not open (${why ?? 'no check sent'}): ${got.len} bytes came${sent ? ` of ${sent.len} sent` : ''}, content-length ${String(req.headers['content-length'] ?? 'none')}, crc ${got.crc}${sent ? ` (sent ${sent.crc})` : ''}, from ${String(opened.body.from ?? '?')}.`);
      return workerJson(res, 400, { error: link.pieceRefusedWords(why), ...(why ? { why, got } : {}) });
    }
    const body = opened.body;
    // F7 E5: someone at this PC pressed "I need to use the pc": no new work until the main PC starts it again.
    const away = shareState.away;
    const carryDoor = p.startsWith('/worker/carry-') || p.startsWith('/worker/backup-') || p.startsWith('/worker/update-') || p.startsWith('/worker/git-');
    // Work asked before with a request id is handed back first: followed while it still runs, or given at once when it
    // is kept (src/outbox.ts). Also while this PC's owner uses it, or a speed test runs: it is done (or being done)
    // already, so a host that was away gets what it is owed whatever this PC is doing now.
    const askedRid = p === '/worker/run' || p === '/worker/draw' ? cleanRid(body.rid) : null;
    if (LINKED_WORK_DOORS.has(p)) linkedAt = Date.now();
    // A RAM test running here stops for work that comes in; a copy that failed its check has the kernel's log read (src/jobrun/ramnode.ts).
    ramSeen(p);
    if (askedRid && (await collectHere(who, askedRid, keys, res))) return;
    // A guest is told only that this PC is busy, not when its owner came to it.
    if (away && guest && (p === '/worker/draw' || p === '/worker/run')) return workerJson(res, 503, { error: nodeline.awayWords(shareState.name, away.since, true) });
    if (away && (carryDoor || ['/worker/switch', '/worker/draw', '/worker/run'].includes(p))) return workerJson(res, 503, { error: nodeline.awayWords(shareState.name, away.since, false), away: away.since });
    // Each door answered by its exact path is in the table (src/jobrun/doors): the checks above come first for all of them.
    if (Object.hasOwn(DOORS, p)) return await DOORS[p]({ req, res, p, ip, body, who, keys, sealId: opened.id, guest, may, away, askedRid, piece: piece ?? undefined }, nodeSide);
    // The doors matched by how their path starts come after the table, in this order.
    // Linux updates sent by the admin PC (src/linuxupdate.ts): a stick only, the admin key's link only.
    if (p.startsWith('/worker/linux-')) {
      if (!usbStick) return workerJson(res, 404, { error: 'only a Bootable USB stick takes Linux updates from another PC.' });
      const a = await linuxNode.handle(p, body, { key: keepOf(who) }, piece ?? undefined);
      return workerJson(res, a.status, 'json' in a ? a.json : { error: 'a Linux update door sent a piece.' });
    }
    // A runner a linked PC sends here (only the build this PC pins, checked before it is unpacked), not while someone
    // here is using it.
    if (p.startsWith('/worker/runner-')) {
      if (away && (p === '/worker/runner-offer' || p === '/worker/runner-put')) return workerJson(res, 503, { error: `${shareState.name} is being used by its owner for now. Try again later.` });
      const a = await runnerNode.handle(p, body, { key: keepOf(who), name: who.name }, piece ?? undefined);
      return workerJson(res, a.status, 'json' in a ? a.json : { error: 'a runner door sent a piece.' });
    }
    // The speed finder, asked by a linked PC: only with this PC's owner's tick, not while someone here is using it; the
    // node picks and runs its own tries on its own models (src/server/finder.ts), only ids and sizes cross.
    if (p.startsWith('/worker/tune-')) {
      const action = p.slice('/worker/tune-'.length);
      if (!carry.cleanAllow(shareState.allow).tune) return workerJson(res, 403, { error: runset.tuneRefused(shareState.name) });
      if (away && (action === 'start' || action === 'apply' || action === 'undo' || action === 'smaller' || action === 'guesser' || action === 'guesser-drop' || action === 'runner-check-start' || action === 'runner-test-start')) return workerJson(res, 503, { error: `${shareState.name} is being used by its owner for now. Try again later.` });
      if (!d.tune) return workerJson(res, 404, { error: `${shareState.name} cannot test setups.` });
      const a = await d.tune(action, body, who.name);
      return workerJson(res, a.status, a.json);
    }
    if (p.startsWith('/worker/update-')) {
      const a = await updateNode(p, body, { key: keepOf(who), name: who.name, link: who.hash }, piece ?? undefined);
      return workerJson(res, a.status, a.json);
    }
    if (carryDoor) {
      const a = await carryNode(p, body, { key: keepOf(who), name: who.name }, piece ?? undefined);
      if (p === '/worker/backup-put' && 'json' in a && a.json.done === true) void readKept();
      if ('piece' in a) {
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        return void res.end(link.sealBytes(link.toHost(keys), a.piece, `piece|${opened.id}`));
      }
      return workerJson(res, a.status, a.json);
    }
    return workerJson(res, 404, { error: 'Not found.' });
  } catch (e) {
    // Every fault is said plainly over the link; its detail, with this PC's folders, stays in this log.
    console.error(`A linked PC's request (${String(req.url ?? '').split('?')[0]}) failed here:`, e);
    const said = carry.doorFaultAnswer(e);
    if (!res.headersSent) workerJson(res, said.status, { error: said.error });
    else res.end();
  }
}

/** One change of the link part at a time (two quick port changes never leave a false "could not open"). */
let applying: Promise<void> = Promise.resolve();
export function applyShare(): Promise<void> {
  applying = applying.then(applyNow, applyNow);
  return applying;
}

async function applyNow(): Promise<void> {
  if (shareServer) {
    const s = shareServer;
    shareServer = null;
    await endLoan(shareState.on ? 'its link part started again' : 'sharing was turned off there');
    // A step still streaming would hold the port open: sharing off means off now.
    await new Promise<void>(r => { s.close(() => r()); s.closeAllConnections(); });
  }
  shareError = '';
  if (!shareState.on) return;
  // A node must have the app lock (F7 E3): other PCs reach it, so it is never open without one. Without its PIN (the file deleted), the node does not listen.
  // A Bootable USB node has none: nobody sits at it, its screen is not TOMLIN's, and the admin key guards its link.
  // Nor one whose owner refused a PIN at this PC and acknowledged the risks (shareState.noPin).
  if (!d.appLockOn() && !usbStick && !shareState.noPin) {
    shareError = 'a node must have the app lock. Set a PIN with the padlock (top right) and the node starts again.';
    return;
  }
  const srv = createServer(workerRoute);
  keepLinkSocketsOpen(srv);
  // Max mode's sealed stream (src/jobrun/maxnode.ts) opens as an Upgrade on the same port, and so does the cluster test
  // door (src/cluster/testdoor.ts: timing the network and this PC's RPC server for the cluster engine).
  srv.on('upgrade', (req, socket, head) => void (isClusterTest(req) ? clusterTestUpgrade(req, socket, head, nodeTestDeps()) : maxUpgrade(req, socket, head)));
  await new Promise<void>(resolve => {
    srv.once('error', e => {
      shareError = `Could not open port ${shareState.port}: ${(e as NodeJS.ErrnoException).code === 'EADDRINUSE' ? 'another program is using it. Choose another port.' : (e as Error).message}`;
      resolve();
    });
    srv.listen(shareState.port, '0.0.0.0', () => {
      shareServer = srv;
      resolve();
    });
  });
}

export async function startShare() {
  try {
    const saved = await d.store.readJson<Partial<share.ShareState> | null>('share.json', null, { kind: 'object' });
    // The node's old "Allow unencrypted cluster links" (2.3.45 and before) is read no more and dropped: the host decides
    // for the streams it opens here (src/jobrun/maxhost.ts plainWanted). The next save writes share.json without it.
    const { plainLinks: _gone, ...kept } = (saved ?? {}) as Partial<share.ShareState> & { plainLinks?: unknown };
    shareState = { ...share.DEFAULT_SHARE, ...kept };
    // Started from a Bootable USB stick: node mode on and the admin key from the stick (src/usbnode.ts).
    const stick = usbnode.readStick();
    if (stick) {
      shareState = usbnode.applyStick(shareState, stick, !saved);
      usbStick = stick;
    }
    // Guest passes as kept (src/guestpass.ts): one that is not whole is dropped.
    shareState.passes = guestpass.cleanPasses(shareState.passes);
    shareState.passAsks = guestpass.keepAsks(guestpass.cleanAsks(shareState.passAsks));
    shareState.paired = guestpass.dropEnded(shareState.paired ?? []);
    const last = guestpass.cleanRenew(shareState.passLastLength);
    if (last) shareState.passLastLength = last;
    else delete shareState.passLastLength;
    const counts = (v: unknown) => Object.fromEntries(Object.entries(v && typeof v === 'object' ? v : {}).filter(([k, n]) => /^[\w-]{1,64}$/.test(k) && Number.isSafeInteger(n) && (n as number) > 0)) as Record<string, number>;
    shareState.passAcks = counts(shareState.passAcks);
    shareState.passGens = counts(shareState.passGens);
    // Peers as kept (src/peerlink.ts): one that is not whole is dropped.
    shareState.peers = peerlink.cleanPeers(shareState.peers);
    shareState.nodeCluster = peercluster.cleanNodeCluster(shareState.nodeCluster);
    if (!shareState.nodeCluster) delete shareState.nodeCluster;
    hookNodeCluster();
    shareState.peerGens = counts(shareState.peerGens);
    shareState.intros = peerlink.cleanIntros(shareState.intros);
    shareState.introAcks = counts(shareState.introAcks);
    if (!Number.isSafeInteger(shareState.introGen)) delete shareState.introGen;
    if (!Number.isSafeInteger(shareState.passGen)) delete shareState.passGen;
  } finally {
    shareRead();
    // A request from the lock screen whose minute ran out while TOMLIN was closed stops hosting now; one still in its minute keeps its timer.
    forceWhenDue();
    // The links read: a job set over a link that is not here any more (removed while TOMLIN was closed, pushed out by a
    // newer link, or dropped as it started) does not run from now (AJ3). Nothing is deleted here: a share.json that
    // could not be read reads as no links at all, and the person deletes such a job on its card. Set here even when the
    // read failed part-way, so linked jobs never wait for ever.
    agentDoor.hostLinks = hostLinks;
    linksAreRead();
  }
  claims = owner.cleanClaims(await d.store.readJson<unknown>(CLAIMS_FILE, []).catch(() => []));
  // Each PC has its own setup code, made the first time and kept.
  if (!shareState.code || !/^[0-9a-f]{8}$/.test(shareState.id) || usbStick) {
    shareState.code ||= share.newCode();
    if (!/^[0-9a-f]{8}$/.test(shareState.id)) shareState.id = randomBytes(4).toString('hex');
    await saveShare();
  }
  autostart = await d.autostart.on().catch(() => false);
  if (shareState.on) await applyShare();
  // A copy sent to this stick that started and opened its link port: the one to start from now on (start.sh).
  if (usbStick && stickApps && shareServer && process.env.TOMLIN_STICK_COPY) {
    const said = stickupdate.confirmCopy(stickApps, process.env.TOMLIN_STICK_COPY);
    if (said) noted(said);
  }
  // A Bootable USB node: its own screen on tty1 (src/usbscreen.ts), since the PC has no desktop.
  if (usbStick && process.env.TOMLIN_SCREEN) {
    const stick = usbStick;
    const hw = usbadmin.hardwareKind({ cpu: { name: cpus()[0]?.model ?? '' }, ramBytes: totalmem() }).label;
    startScreen(process.env.TOMLIN_SCREEN, () => {
      const lent = lendView() as { to?: string } | null;
      return {
        name: shareState.name, version: d.version, admin: stick.admin, tag: adminkey.keyTag(stick.adminPub), hardware: hw, now: new Date(),
        addresses: lanList().map(n => `${n.address}:${shareState.port}`),
        linked: shareState.paired.filter(x => !x.role).map(x => x.name),
        models: d.chatList().filter(m => d.runnerFor(m.id)?.view.state === 'connected').map(m => m.name),
        lending: lent?.to ? `card and memory lent to "${lent.to}"` : '',
        fault: shareError,
      };
    });
  }
  // A node in use (a model loaded for a linked PC, or a request running) asks Windows to stay awake; idle, it may sleep and be woken (src/keepawake.ts).
  // An agent's run keeps it awake too, node or not (src/agentdoor.ts).
  setInterval(() => awake.set((shareState.on && nodeBusy({ linkedModels: loadedForPc.size + (pictureFor ? 1 : 0), requests: serving.size + lending.size + (drawing ? 1 : 0) })) || agentDoor.running > 0), 15_000).unref();
}

/** The stick this PC started from (Bootable USB), or null. */
export let usbStick: usbnode.StickConfig | null = null;

/** "Start TOMLIN when this PC starts" is ticked (read at start and after each change). */
let autostart = false;

/**
 * Takes a linked PC's projects out of their backup on this PC (its newest one), into a new folder beside the Smart
 * Manager data: "projects from other PCs/<PC> <date time>". For when that PC is gone; it needs nothing from it.
 */
export async function projectsCopy(b: Record<string, unknown>) {
  const k = projectsNow.find(x => x.key === b.key);
  if (!k) return { status: 404, body: { error: 'No projects of that PC are kept here any more.' } };
  const t = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  const stamp = `${t.getFullYear()}-${two(t.getMonth() + 1)}-${two(t.getDate())} ${two(t.getHours())}${two(t.getMinutes())}`;
  const dest = join(dirname(d.carry.keptRoot), 'projects from other PCs', `${k.name.replace(/[^\w .()-]+/g, '-').slice(0, 40)} ${stamp}`);
  try {
    const n = await carry.projectsOut(d.carry.keptRoot, k.key, dest);
    return { status: 200, body: { said: `${n} file${n === 1 ? '' : 's'} of "${k.name}" saved in ${dest}`, folder: dest } };
  } catch (e) {
    return { status: 500, body: { error: `The projects could not be saved: ${(e as Error).message}.` } };
  }
}

/**
 * The PCs a new pass is for, each with its models, as asked (`nodes`: [{ id, models }]) and checked: this PC only when it
 * is a node, a linked node by its id, a model only one that PC has. An older page sends `models` alone: this PC.
 */
async function passScope(ask: Record<string, unknown>): Promise<{ scope: { id: string; models: string[] }[] } | { error: string }> {
  const remotes = (await d.store.settings()).remotes;
  // A PC this one is a guest on is not one it makes passes for.
  const admin = remotes.filter(r => r.role !== 'guest');
  const modelsOf = (id: string): string[] | null => (id === shareState.id ? (shareState.on ? onThisPc() : null) : admin.find(r => r.id === id)?.models?.map(m => m.id) ?? (admin.some(r => r.id === id) ? [] : null));
  const asked = Array.isArray(ask.nodes) ? ask.nodes.slice(0, 50) : [{ id: shareState.id, models: ask.models }];
  const scope: { id: string; models: string[] }[] = [];
  for (const x of asked) {
    const id = String((x as { id?: unknown })?.id ?? '');
    const has = modelsOf(id);
    if (!has) return { error: id === shareState.id ? 'Turn on sharing first: this PC is not a node, so a pass cannot be for it.' : 'One of the PCs picked is not linked to this one any more. Open the page again.' };
    if (scope.some(s => s.id === id)) continue;
    const want = (x as { models?: unknown })?.models;
    scope.push({ id, models: (Array.isArray(want) ? want : []).filter((m): m is string => typeof m === 'string' && has.includes(m)) });
  }
  if (!scope.length) return { error: 'Pick at least one PC the pass is for.' };
  return { scope };
}

export async function setShare(b: Record<string, unknown>) {
  // A node must have the app lock (F7 E3): other PCs reach it, so it is never open without one. Turning it on needs a PIN
  // set AND typed (it opens this PC to the network: once it went on with no PIN asked while turning it off asked for
  // one); while it is a node, a change here (turning it off too) needs that PIN: the page unlocked here has given it.
  const turningOn = b.on === true && !shareState.on;
  // What the link part listens with, before this change: it restarts only when one of them changes (below).
  const was = { on: shareState.on, port: shareState.port };
  await shareLoaded;
  // A copy between two linked PCs, and whether two linked PCs reach each other: orders to those PCs, nothing of this PC's
  // own settings changes, so no PIN is asked (as for Send a copy or an update from here; the app lock already opened it).
  if (b.peerCopy && typeof b.peerCopy === 'object') {
    const r = await peerHooks.copy(b.peerCopy as Record<string, unknown>);
    return r.status === 200 ? { status: 200, body: { ...shareView(), ...r.body } } : r;
  }
  if (b.peerCheck && typeof b.peerCheck === 'object') {
    const r = await peerHooks.check(b.peerCheck as Record<string, unknown>);
    return r.status === 200 ? { status: 200, body: { ...shareView(), ...r.body } } : r;
  }
  // Or its owner, here, refuses one and acknowledges the risks (the tick on This PC): only with the switch turned on.
  const refusing = turningOn && !d.appLockOn() && b.refusePin === true;
  if (turningOn && !d.appLockOn() && !refusing && !shareState.noPin) return { status: 409, body: { error: 'A node must have the app lock: set a PIN first (Settings, Data and lock), or refuse one and acknowledge the risks.', needAppLock: true } };
  // Checked before anything is changed, so a refused port never leaves half of the other changes made.
  const port = 'port' in b ? Math.floor(Number(b.port)) : shareState.port;
  if ('port' in b && (!(port >= 1024 && port <= 65535) || port === Number(process.env.TOMLIN_PORT ?? 8740))) return { status: 400, body: { error: 'Use a port number from 1024 to 65535, not TOMLIN\'s own.' } };
  // A node with no PIN (refused) has none to type: its changes are made by whoever is at this PC.
  const pinChecked = (shareState.on || turningOn) && !(!d.appLockOn() && (refusing || !!shareState.noPin));
  // What the file holds now: a change the disk refuses to save (a full disk) is undone here too, so it never shows as
  // made, and is never saved later by another change.
  const asSaved = structuredClone(shareState);
  if (pinChecked) {
    const ok = await d.appPinCheck(b.appPin);
    if ('error' in ok) return { status: ok.status, body: { error: ok.error, needAppPin: true } };
  }
  // A guest pass (src/guestpass.ts) lets another PC in: made or removed only with the app lock PIN when there is one,
  // whether or not this PC is a node itself (a host makes passes for the nodes it is linked to).
  const removeHere = typeof b.peerRemoveHere === 'string' && !!b.peerRemoveHere;
  const peerChange = (!!b.peerIntroduce && typeof b.peerIntroduce === 'object') || (!!b.peerRemove && typeof b.peerRemove === 'object') || removeHere;
  const passChange = peerChange || (b.passMake && typeof b.passMake === 'object') || (typeof b.passRemove === 'string' && !!b.passRemove) || (!!b.passFolders && typeof b.passFolders === 'object') || (!!b.passAnswer && typeof b.passAnswer === 'object');
  // And "CPU threads apps may use" on a PC that is not a node (Settings, API): with the PIN, as a key's change is there.
  if ((passChange || 'computeThreads' in b) && !pinChecked && d.appLockOn()) {
    const ok = await d.appPinCheck(b.appPin);
    if ('error' in ok) return { status: ok.status, body: { error: ok.error, needAppPin: true } };
  }
  // Two linked PCs introduced to each other, or that ended (src/jobrun/peersync.ts): with the app lock PIN, as for a
  // guest pass, and nothing else changes in the same request.
  // The owner of this PC ends its direct links with one PC (named by that PC's id) here, at once: both directions go, their
  // keys too, and the host cannot put them back.
  if (removeHere) {
    const ids = [...(shareState.peers?.in ?? []), ...(shareState.peers?.out ?? [])].filter(p => p.pc === b.peerRemoveHere && !p.revoked && !p.removedHere).map(p => p.id);
    if (!ids.length) return { status: 404, body: { error: 'That direct link is not on this PC (it ended already).' } };
    shareState.peers = ids.reduce((t, id) => peerlink.removeHere(t, id), shareState.peers ?? peerlink.NO_PEERS);
    await saveShare();
    return { status: 200, body: shareView() };
  }
  if (peerChange) {
    const r = b.peerIntroduce ? await peerHooks.introduce(b.peerIntroduce as Record<string, unknown>) : await peerHooks.remove(b.peerRemove as Record<string, unknown>);
    return r.status === 200 ? { status: 200, body: shareView() } : r;
  }
  // Made here, for this PC (when it is a node) and the nodes it is linked to, each with the models picked for it;
  // checked before anything changes. Its code is in this answer only: kept nowhere, shown once.
  let made: { pass: guestpass.GuestPass; code: string } | null = null;
  let ownChanged = false;
  if (b.passMake && typeof b.passMake === 'object') {
    const live = (shareState.passes ?? []).filter(x => guestpass.passLive(x) && !x.by);
    if (live.length >= guestpass.MAX_PASSES) return { status: 409, body: { error: `There are ${guestpass.MAX_PASSES} guest passes already. Remove one first.` } };
    const ask = b.passMake as Record<string, unknown>;
    const scope = await passScope(ask);
    if ('error' in scope) return { status: 400, body: scope };
    const m = await guestpass.makePass({ label: ask.label, length: ask.length, scope: scope.scope }, shareState.id, Date.now(), { codes: [shareState.code], keys: live.map(x => x.key) });
    if ('error' in m) return { status: 400, body: m };
    made = m;
  }
  if (made) {
    shareState.passes = [...(shareState.passes ?? []), made.pass];
    ownChanged = true;
  }
  // Remove: the pass ends now and the links made with it go (a guest is not told why). One this PC made is removed on
  // its nodes too (sent at once, and again until each says it has it); one a host gave ends here only.
  if (typeof b.passRemove === 'string' && b.passRemove) {
    const gone = (shareState.passes ?? []).find(x => x.id === b.passRemove);
    const r = guestpass.revokePass(shareState.passes ?? [], shareState.paired, b.passRemove);
    shareState.passes = r.passes;
    shareState.paired = r.paired;
    if (gone && !gone.by) ownChanged = true;
  }
  // Use existing folders (src/externalfolder.ts): the owner switches it on for a pass made here and names the folders a
  // guest may pick inside; PIN-checked above like the other pass changes. Kept on this PC only (never sent to a node).
  if (b.passFolders && typeof b.passFolders === 'object') {
    const a = b.passFolders as Record<string, unknown>;
    const r = guestpass.setFolders(shareState.passes ?? [], a.id, a);
    if ('error' in r) return { status: 404, body: r };
    shareState.passes = r.passes;
  }
  if (ownChanged) shareState.passGen = guestpass.nextGen(shareState.passGen);
  // A guest's request answered: on a pass made here, here; on a pass this PC made for a node, on that node (sent now).
  if (b.passAnswer && typeof b.passAnswer === 'object') {
    const a = b.passAnswer as Record<string, unknown>;
    const length = guestpass.cleanRenew(a.length);
    if (a.answer === 'renew' && length) shareState.passLastLength = length;
    if (typeof a.pc === 'string' && a.pc) {
      const r = await passHooks.answer(a.pc, a);
      if (r.status !== 200) return r;
      // Renewed there: noted on this PC's pass, so its list shows that guest's new end (not only the ended pass).
      if (a.answer === 'renew' && typeof r.body.passId === 'string') shareState.passes = guestpass.noteRenewal(shareState.passes ?? [], r.body.passId, { pc: a.pc, pcName: String(r.body.pcName ?? ''), name: String(r.body.name ?? ''), until: typeof r.body.until === 'string' ? r.body.until : null });
    } else {
      const q = (shareState.passAsks ?? []).find(x => x.id === a.id && !x.by);
      if (!q) return { status: 404, body: { error: 'That request is not here any more.' } };
      const done = guestpass.answerAsk(shareState.passAsks ?? [], shareState.paired, a.id, { answer: a.answer, length: a.length, reason: a.reason });
      if ('error' in done) return { status: 409, body: done };
      shareState.passAsks = done.asks;
      shareState.paired = done.paired;
      if (done.ask.answer === 'renewed') shareState.passes = guestpass.noteRenewal(shareState.passes ?? [], done.ask.passId, { pc: null, pcName: shareState.name, name: done.ask.name, until: done.paired.find(x => x.role === 'guest' && x.hash === done.ask.link)?.expires ?? null });
    }
  }
  // A4: Allow / Don't allow a new PC's request for a linked PC's backups.
  if (typeof b.claimId === 'string') {
    const r = await answerClaim(b.claimId, b.claimAllow === true);
    if ('error' in r) return { status: 409, body: r };
  }
  if (b.away === true) {
    const r = await goAway();
    if ('error' in r) return { status: 409, body: r };
  }
  if (b.back === true) await comeBack(true, 'this PC');
  // Change time on the lockout card: a new end, up to 12 hours from when the lockout began, with the PIN as Remove lock.
  if ('awayUntil' in b && b.back !== true) {
    const r = await setAwayEnd(b.awayUntil, 'The admin at this PC');
    if ('error' in r) return { status: 409, body: r };
  }
  if ('autostart' in b) {
    try {
      await d.autostart.set(b.autostart === true);
    } catch (e) {
      return { status: 500, body: { error: `Could not change "Start when this PC starts": ${(e as Error).message}` } };
    }
    autostart = await d.autostart.on().catch(() => false);
  }
  if ('on' in b && b.on !== true) shareState.away = null;
  if ('name' in b) shareState.name = share.cleanName(b.name) || 'Worker PC';
  shareState.port = port;
  if ('pinOn' in b) shareState.pinOn = b.pinOn === true;
  // "Set up clock sync" (Windows): one Windows prompt makes the task that may set this PC's clock (src/clocksync.ts).
  // Only at this PC, never from a linked one; the rest of this change is saved whatever the prompt's answer.
  let clockSaid: { said: string } | { error: string } | null = null;
  if (b.clockSetup === true) clockSaid = await clockHere.setup();
  // "Agree and turn on" (GPU compute, on Windows): Microsoft's shader compiler is copied from this PC's Windows folder,
  // the agreement kept, then GPU compute turned on (src/gpucompiler.ts). Only at this PC, never from a linked one.
  let gpuSaid = '';
  if (b.gpuAgree === true && process.platform === 'win32') {
    const r = await agreeGpu({ allow: { ...carry.cleanAllow(shareState.allow), ...('allow' in b ? carry.cleanAllow(b.allow) : {}) }, gpuCompilerAgreed: shareState.gpuCompilerAgreed }, compilerPlaces());
    shareState.gpuCompilerAgreed = r.state.gpuCompilerAgreed;
    b = { ...b, allow: r.state.allow };
    gpuSaid = r.said;
    log.info('gpu', `${r.said} (This PC's owner agreed to Microsoft's terms for d3dcompiler_47.dll.)`);
  }
  if ('allow' in b) {
    const was = carry.cleanAllow(shareState.allow).lend === true;
    shareState.allow = carry.cleanAllow(b.allow);
    // Ticked into the cluster: its speed test runs now when its figures are missing or stale (src/speedtest.ts).
    if (!was && shareState.allow.lend === true) void checkSpeed('ticked');
  }
  if ('lendIdle' in b) shareState.lendIdle = cleanLendIdle(b.lendIdle);
  // "CPU threads apps may use" (src/compute.ts): for an app's job here, from this PC's apps or a linked admin PC's.
  if ('computeThreads' in b) shareState.computeThreads = cleanThreadsChoice(b.computeThreads);
  // "clock outdate sync [auto]" (src/clocksync.ts): Auto, Ask first or Only warn; Auto unless changed.
  if ('clockSync' in b) shareState.clockSync = cleanClockMode(b.clockSync);
  if ('freeUnused' in b) shareState.freeUnused = nodestaff.cleanFreeUnused(b.freeUnused);
  if ('guestCaps' in b) shareState.guestCaps = nodeline.cleanCaps(b.guestCaps);
  if ('hostFirst' in b) shareState.hostFirst = b.hostFirst !== false;
  if ('atOnce' in b) shareState.atOnce = slotsLib.cleanAtOnce(b.atOnce);
  if (b.newPin === true || (shareState.pinOn && !shareState.pin)) shareState.pin = share.newPin();
  if (b.newCode === true) shareState.code = share.newCode();
  // This PC's owner takes a linked host's key away (src/hostpin.ts), by the link's id: that host asks this PC's own PIN
  // again, and does not get a key back with nothing typed (HostPins wasTaken).
  if (typeof b.hostPinDrop === 'string' && b.hostPinDrop) await d.hostPinDrop(b.hostPinDrop, true);
  // By the link's own id (its token's fingerprint): the list can change while the page shows it (a PC links meanwhile).
  const before = shareState.paired;
  if (typeof b.unpairId === 'string' && b.unpairId) shareState.paired = shareState.paired.filter(x => String(x.hash ?? '').slice(0, 12) !== b.unpairId);
  else if ('unpair' in b) shareState.paired = shareState.paired.filter((_, k) => k !== Number(b.unpair));
  if (b.unpairAll === true) shareState.paired = [];
  // A host's link removed: the guest passes it gave end here now (their guests may collect work for a while).
  for (const gone of before.filter(x => x.role === undefined && !shareState.paired.includes(x))) {
    const r = guestpass.endGiver(shareState.passes ?? [], shareState.paired, keepOf(gone));
    shareState.passes = r.passes;
    shareState.paired = r.paired;
    // The peers it introduced end with it too.
    shareState.peers = peerlink.endPeerGiver(shareState.peers ?? peerlink.NO_PEERS, keepOf(gone));
    // Its host PIN goes with it (it could never be used again: it was good only from that link).
    if (gone.hash) await d.hostPinDrop(gone.hash).catch(() => false);
  }
  shareState.paired = guestpass.dropEnded(shareState.paired);
  // The first time this PC becomes a node, its permissions start as "Allow all" (the seven ticks that box sets, turning
  // it off as before, and letting PCs its host introduces connect directly): nothing can link yet, as a PC needs the
  // setup code just made, and the owner can untick any of them on This PC. A node that had its own ticks keeps them.
  if (turningOn && shareState.allow === undefined && !('allow' in b)) {
    shareState.allow = carry.cleanAllow({ pull: true, backup: true, update: true, tune: true, receive: true, give: true, lend: true, off: true, peer: true });
  }
  if ('on' in b) shareState.on = b.on === true;
  if (refusing) shareState.noPin = new Date().toISOString();
  try {
    await saveShare();
  } catch (e) {
    shareState = asSaved;
    throw e;
  }
  const unlinked = before.filter(x => !shareState.paired.includes(x)).map(x => hostLog(x));
  if (unlinked.length) log.info('link', `The link${unlinked.length > 1 ? 's' : ''} to ${unlinked.join(', ')} ended on this PC (removed under Network, or a guest pass ran out).`);
  // An admin PC's link removed: the standing jobs it set here end with it, so none runs again (AJ3).
  for (const gone of before.filter(x => x.role === undefined && !shareState.paired.includes(x))) await agentDoor.linkGone(keepOf(gone), hostLinks()).catch(() => 0);
  // A PC borrowing this one's card whose link was just removed: its loan ends now, not at the next check. A peer of a
  // node-hosted cluster is never in the paired list: it is read as the per-second check reads it (MX5).
  const borrower = lentTo();
  if (borrower && !borrowerStillLinked()) await endLoan(`the link to "${borrower}" was removed`);
  // The link part restarts only when it has to (turned on or off, a new port, or not listening): a restart cuts every
  // answer, step and picture the host is waiting for, and a name, a code or "Start when this PC starts" is read live.
  if (shareState.on !== was.on || shareState.port !== was.port || (shareState.on && !shareServer)) await applyShare();
  if (ownChanged) passHooks.changed();
  if (clockSaid) return { status: 'error' in clockSaid ? 409 : 200, body: { ...shareView(), ...('error' in clockSaid ? { error: clockSaid.error } : { clockSaid: clockSaid.said }) } };
  return { status: 200, body: made ? { ...shareView(), madePass: { id: made.pass.id, code: made.code, label: made.pass.label, expires: made.pass.expires } } : gpuSaid ? { ...shareView(), gpuSaid } : shareView() };
}

/** What creating the jobs started: the restore points read once a minute, the copy and update doors, the drop of unused models. */
export function startNode(): void {
  // A chat model loads with as many slots as At once asks (src/slots.ts), when this PC is a node.
  slotsLib.slotWant.want = () => (shareState.on ? slotsLib.cleanAtOnce(shareState.atOnce) : 1);
  // The requests taken on the link are kept on the disk too, so none can be sent again after a restart (src/link.ts).
  taken.keepIn(join(d.store.dir, 'link-seen.txt'));
  keepPairNonces(join(d.store.dir, 'link-asks-seen.txt'));
  // A guest's link may keep only a few answers here; a host's own many (src/outbox.ts).
  box = new Outbox(join(d.store.dir, 'outbox'), owner => (shareState.paired.some(l => l.role === 'guest' && keepOf(l) === owner) ? GUEST_KEPT : HOST_KEPT));
  // The weight cache is brought down to its limit at every start and once an hour, even on a PC that never lends again
  // (122.6 GB on one node, 17 Nov 2026). Not while a loan runs: the RPC server has its files open then.
  const tidyCache = () => {
    if (lentTo()) return;
    void pruneCache(join(cacheDirOf(d.store.dir), 'rpc')).then(r => { if (r.files) log.info('max', `Weight cache: removed ${r.files} old file${r.files > 1 ? 's' : ''} (${(r.bytes / 2 ** 30).toFixed(1)} GB) to keep it under ${Math.round(r.limit / 2 ** 30)} GB.`); });
  };
  setTimeout(tidyCache, 20_000).unref();
  setInterval(tidyCache, 3600_000).unref();
  // A line about drive space and the weight cache in the log, soon after the start and every 6 hours (src/disklog.ts).
  startDiskLog({ dataDir: d.store.dir, modelsDir: () => d.carry.chatDir, cacheDir: cacheDirOf(d.store.dir), say: line => log.info('disk', line), firstMs: 30_000 });
  // On Linux (a stick): what the memory in use is made of, once settled after the start (src/memlog.ts).
  setTimeout(() => void memBreakdown().then(line => { if (line) log.info('memory', line); }), 45_000).unref();
  // On a stick: what it keeps over a power-off, as its start script found it (none is a warning: copies live in RAM).
  void stickKeeps().then(line => {
    if (line && /^Persistence: none/.test(line)) log.warn('stick', line);
    else if (line) log.info('stick', line);
  });
  // Answers no linked PC came back for in three days are removed (at the start, then once an hour).
  void box.sweep();
  setInterval(() => void box.sweep(), 3600_000).unref();
  void readKept();
  setInterval(readKept, 60_000).unref();
  carryNode = carry.nodeSide({
    allow: () => (shareState.allow ? myAllow() : carry.NO_ALLOW),
    shared: onThisPc,
    pcName: () => shareState.name,
    chatFiles: d.carry.chatFiles,
    chatMissing: id => d.carry.chatMissing?.(id) ?? null,
    pictureFiles: d.carry.pictureFiles,
    // Read each time: the folder models are kept in can be changed while TOMLIN runs.
    get chatDir() { return d.carry.chatDir; },
    memDir: () => d.carry.memDir?.() ?? null,
    chatHas: d.carry.chatHas,
    pictureDest: d.carry.pictureDest,
    pictureMemDest: d.carry.pictureMemDest,
    onPictureHeld: d.carry.onPictureHeld,
    onPictureDrive: d.carry.onPictureDrive,
    freeMemory: d.carry.freeMemory,
    videoDest: d.carry.videoDest,
    // Read each time: the folder other PCs' backups are kept in can be changed while TOMLIN runs (src/server/backuphome.ts).
    get keptRoot() { return d.carry.keptRoot; },
    // A stick's own folder is a persistence file of about 4 GB: less is kept free there (src/carry.ts STICK_SPARE).
    get spare() { return usbStick ? carry.STICK_SPARE : carry.SPARE; },
    onProjects: () => void readKept(),
    onInstalled: (name, model) => {
      noted(`A linked PC installed ${name} on this PC.`);
      d.carry.onInstalled();
    },
    onSetAside: (name, aside) => {
      noted(`A linked PC's copy of ${name} did not match its own file, so it was set aside here as ${aside}.`);
      d.carry.onInstalled();
    },
    // This PC's download record of a model it shares, for a PC that pulls it to move it (src/jobrun/peercopy.ts).
    recordedSums: async (kind, id) => {
      if (!d.recordedSums) return {};
      const name = kind === 'chat' ? d.chatList().find(m => m.id === id)?.name ?? id.replace(/\\/g, '/').split('/').pop()!.replace(/\.gguf$/i, '') : id;
      return (await d.recordedSums(kind, name, id)).sums;
    },
  });

  runnerNode = runnerpush.runnerSide({
    runtimes: d.runner.runtimes,
    pcName: () => shareState.name,
    why: id => d.runner.why(id, shareState.name),
    inUse: device => d.runner.inUse(device),
    onChange: () => noted(`The CUDA runner on this PC changed (a linked PC sent it, or took it away).`),
  });

  // Logged out for the hours asked for: it starts again by itself when they are up. One with no end set (from an older
  // TOMLIN, or "I need to use the pc") ends 12 hours from when it began (and one set later than that, from when the most
  // was 24 hours, ends then too), as far as Extend ever goes: one ran for weeks.
  // A request whose hours have passed is let go too, whatever became of it, so the hello never says it again.
  setInterval(() => {
    const away = shareState.away;
    if (away && Date.now() >= share.awayEnds(away)) {
      const asked = !!away.until && Date.now() >= Date.parse(away.until);
      if (!asked) log.info('node', `TOMLIN was off here for 12 hours${away.until ? ' (the most a lockout runs)' : ' with no end set'}: it starts again by itself now.`);
      void comeBack(true, asked ? 'the end of the time asked for' : 'the end of 12 hours off').catch(() => undefined);
    } else if (shareState.ask && share.askOver(shareState.ask)) {
      void share.changeSaved(shareState, { ask: null }, saveShare).catch(e => log.warn('node', `An old request could not be let go: ${(e as Error).message}`));
    }
  }, 30_000).unref();
  /** Why this PC cannot restart or go off now (someone at it, or work for a linked PC), or null. */
  // A speed test running here is named as one (L12): its tries answer on the model, which read as someone getting an answer.
  ownWorkNow = () => ownWorkWords({ serving: [...serving.values()][0], speedTest: d.tuneBusy?.() ?? '', lending: lending.size > 0 || drawing, busy: d.busy(), imageBusy: d.imageBusy(), job: actionBusy(), loading: d.chat.view.state === 'loading' || d.imagePane.view.state === 'loading' });
  const nodeBusyNow = () => loanBusyNow() ?? ownWorkNow();
  // RAM checks on a Linux node (src/jobrun/ramnode.ts): the kernel's memory errors in the log once settled after the
  // start, and the admin PC's RAM test, never while this PC works, loads, or runs a speed test.
  hookRam({
    // Not `&& usbStick`: startNode runs before startShare has read the stick, so usbStick is still null here and no stick
    // ever got a tester ("cannot run the RAM test"). The door asks for a stick itself, when it is asked.
    linux: process.platform === 'linux',
    busy: async () => {
      const why = nodeBusyNow() ?? (speedTestRunning() ? 'its speed test is running' : null);
      if (why) return why;
      const job = d.tune ? ((await d.tune('state', {}, '').catch(() => null))?.json.job as { run?: { state?: string } | null } | null | undefined) : null;
      return job && (!job.run || job.run.state === 'running') ? 'a speed test is running there' : null;
    },
  });
  // "Anyway" on the admin PC (Update now anyway, Shut down anyway): the work this PC runs for linked PCs is ended, as
  // Stop would end it, and waited on up to 20 s to let go. Its own owner's work is never ended this way. An answer stuck
  // for hours held an update and a shutdown both (5 Dec 2026).
  const endWork = endLinkedWork;
  updateNode = update.updateSide({
    root: d.update.root,
    version: d.version,
    build: d.build,
    // A Bootable USB stick: its admin key is the lock (stickAdminOnly), not the tick.
    allowed: () => (usbStick ? !!stickApps : shareState.allow?.update === true),
    pcName: () => shareState.name,
    restarts: d.update.restarts || !!stickApps,
    pinCheck: (pin, who, host) => (usbStick ? stickAdminOnly(who) : d.updatePinCheck(pin, who, false, host)),
    // A stick minted before 2.2.5: its start script runs only the TOMLIN on the stick.
    blocked: () => (usbStick && !stickApps ? `"${shareState.name}" runs TOMLIN from a Bootable USB stick minted before 2.2.5, so it is updated by minting the stick again (Settings, Bootable USB, Mint). From then on, Update works for it.` : null),
    // A pushed TOMLIN is taken by the release's signed app list it comes with, or with this PC's own PIN typed for one
    // with none: the admin key alone never starts unsigned code here (security audit L-1).
    appList: (raw, version, files) => stickupdate.signedOfferWhy(files, stickupdate.checkAppList(raw, version)),
    // And the signed lists file that comes with them carries that very list (P3-7).
    appFile: (sent, text, version) => stickupdate.appFileWhy(sent, text, version),
    // A stick takes only the release-signed list of a stick's files (src/stickupdate.ts), into its persistent part.
    ...(stickApps ? {
      stick: {
        parent: stickApps,
        keepOwn: stickupdate.STICK_KEEP_OWN,
        list: (b: Record<string, unknown>) => {
          if (!usbStick) return 'this PC was not started from a Bootable USB stick.';
          const l = stickupdate.checkStickList(b.signed, String(b.version ?? ''));
          return typeof l === 'string' ? l : l.files;
        },
      },
    } : {}),
    // A restart cuts what is running: someone at this PC, or work for a linked PC, finishes first.
    busy: nodeBusyNow,
    endWork,
    done: async (dir, version, by, pulled) => {
      shareState.updated = { version, by: String(by).slice(0, 40), at: new Date().toISOString(), ...(pulled ? { pulled: true } : {}) };
      await saveShare();
      noted(pulled ? `TOMLIN ${version} was pulled here from ${byLog(by)}: starting it from ${dir}.` : `${byLog(by)} updated TOMLIN here to ${version}: starting it from ${dir}.`);
      // A stick: its start script reads "next" and starts that copy (after the service's 30 seconds), and goes back to
      // the copy before it if the new one never says it started (stickupdate.confirmCopy).
      if (usbStick && stickApps) {
        await writeFileNow(join(stickApps, 'next'), basename(dir));
        setTimeout(() => process.exit(update.RESTART_INTO), 1500).unref();
        return;
      }
      await d.update.switchTo(dir);
    },
  });
  // Whether someone is at this PC (keys, mouse, Windows locked), read only when a turn-off is asked for.
  const offPresence = new PresenceReader();
  powerOffNode = powerOffSide({
    allowed: () => carry.cleanAllow(shareState.allow).off,
    pcName: () => shareState.name,
    away: () => !!shareState.away,
    busy: nodeBusyNow,
    endWork,
    // Its own downloads, copies, moves and transfers, and an update coming in (L3); on a Linux node also the jobs its
    // start script runs as root: Linux updates, NVIDIA's driver, an install onto a drive (unread-areas audit ST4).
    held: async () => [...(await ownWorkList()), ...(process.platform === 'linux' ? await rootJobsNow(rel => readFile(`/run/tomlin-node/${rel}`, 'utf8')) : [])],
    inUse: async () => {
      const p = offPresence.now() ?? (await offPresence.first(4000));
      return p && !nobodyThere(p, USED_MINUTES) ? presenceWords(p) : null;
    },
    pinCheck: usbAdminCheck((pin, who, host) => d.updatePinCheck(pin, who, 'power', host)),
    // A stick node (Linux) turns off with systemd; the service is let do it by polkit's rule for its user (start.sh).
    // Read when asked: startNode runs before startShare finds the stick, so a value fixed here was always false on a stick.
    get supported() { return process.platform === 'win32' || !!usbStick; },
    windows: process.platform === 'win32',
    // Linux with no desktop running: in use can only be a terminal (src/poweroff.ts), and Shut down anyway may pass it.
    terminalOnly: () => process.platform !== 'win32' && !linuxDesktop(),
    noted,
    // Linux: the stick's start script turns it off as root when asked (no question to answer); a stick minted before that
    // asks logind, which says first whether it would.
    cannot: async () => {
      if (process.platform === 'win32' || (await access(STICK_OFF_DOOR).then(() => true, () => false))) return null;
      return new Promise<string | null>(done => execFile('busctl', ['call', 'org.freedesktop.login1', '/org/freedesktop/login1', 'org.freedesktop.login1.Manager', 'CanPowerOff'], { timeout: 4000 }, (e, out) => done(e ? null : linuxOffWhy(String(out)))));
    },
    run: (seconds, by) => {
      noted(`${byLog(by)} turned this PC off: it shuts down in ${seconds} seconds.`);
      const failed = (how: string) => (e: Error | null, _out?: unknown, err?: unknown) => { if (e) noted(`This PC did not turn off (${how}): ${String(err || e.message).trim().slice(0, 300)}`); };
      if (process.platform === 'win32') execFile('shutdown.exe', shutdownArgs(seconds, by), { windowsHide: true }, failed('shutdown.exe'));
      else setTimeout(() => void access(STICK_OFF_DOOR).then(() => true, () => false).then(there => {
        if (there) writeFile(STICK_OFF_ASK, `${by}\n`, e => failed('the stick\'s turn-off')(e));
        else execFile('systemctl', ['poweroff'], failed('systemctl poweroff'));
      }), seconds * 1000).unref();
    },
  });
  // GPU compute (src/gpu.ts): a GPU job puts Microsoft's shader compiler back into a new app folder only when this PC's
  // owner agreed here (src/gpucompiler.ts), and says so in the log.
  gpuHooks.compilerAgreed = () => !!shareState.gpuCompilerAgreed;
  gpuHooks.said = line => log.info('gpu', line);
  permNode = permSetSide({
    allowed: () => carry.cleanAllow(shareState.allow).tune,
    pcName: () => shareState.name,
    pinCheck: usbAdminCheck((pin, who, host) => d.updatePinCheck(pin, who, 'perms', host)),
    current: () => {
      const a = carry.cleanAllow(shareState.allow);
      return Object.fromEntries(PERM_KEYS.map(k => [k, a[k] === true])) as Record<PermKey, boolean>;
    },
    apply: async (set, said) => {
      const asSaved = shareState;
      const was = carry.cleanAllow(shareState.allow);
      shareState = { ...shareState, allow: carry.cleanAllow({ ...was, ...set }) };
      try {
        await saveShare();
      } catch (e) {
        shareState = asSaved;
        throw e;
      }
      if (!said) return;
      noted(said);
      permChanges.unshift({ said, at: new Date().toISOString() });
      permChanges.length = Math.min(permChanges.length, 5);
      // Ticked into the cluster from the host: its speed test runs now when its figures are missing or stale, as at this PC.
      if (!was.lend && carry.cleanAllow(shareState.allow).lend) void checkSpeed('ticked');
    },
  });
  giveNode = update.giveSide({
    root: d.update.root,
    version: d.version,
    build: d.build,
    allowed: () => carry.cleanAllow(shareState.allow).give,
    pcName: () => shareState.name,
  });
  // When the picture model last drew, or was loaded (src/picturelock.ts: unloaded while locked after a while with nothing drawn).
  let pictureUsedAt = Date.now();
  setInterval(() => {
    const v = d.imagePane.view;
    // When a model loaded for a linked PC is let go for being unused (src/nodestaff.ts unusedRule); read only while one is loaded.
    const rule = loadedForPc.size || pictureFor
      ? nodestaff.unusedRule({ stick: !!usbStick || shareState.usbNode === true, freeUnused: nodestaff.cleanFreeUnused(shareState.freeUnused), nobodyThere: ((p) => (p ? nobodyThere(p, cleanLendIdle(shareState.lendIdle)) : null))(offPresence.now()), freeBytes: freemem(), totalBytes: totalmem() })
      : null;
    if (v.state !== 'connected' || drawing || d.imageBusy()) pictureUsedAt = Date.now();
    let dropped = false;
    // Drawing, but not for a linked PC: someone at this PC uses it now, so it is theirs (src/nodestaff.ts pictureVerdict).
    const picture = pictureFor ? nodestaff.pictureVerdict({ id: pictureFor.id, model: v.model, state: v.state, drawing, busyHere: d.imageBusy(), idleMs: Date.now() - pictureFor.at, dropMs: v.state === 'connected' ? rule?.ms ?? Infinity : PICTURE_DROP_MS }) : null;
    if (pictureFor && picture === 'keep') pictureFor.at = Date.now();
    else if (picture === 'gone' || picture === 'theirs') pictureFor = null;
    else if (pictureFor && picture === 'drop') {
      noted(`Dropping ${v.modelName ?? pictureFor.id}: loaded for a linked PC, and ${rule?.why ?? 'it was unused'}.`);
      pictureFor = null;
      dropped = true;
      void d.imagePane.disconnect().catch(() => undefined);
    }
    // sd-server takes no key: while TOMLIN is locked, a picture model of this PC's own does not stay loaded with nothing to do.
    if (!dropped && unloadWhileLocked({ locked: d.appLocked(), state: v.state, forLinked: !!pictureFor, busy: drawing || d.imageBusy(), idleMs: Date.now() - pictureUsedAt })) {
      noted(`Unloading ${v.modelName ?? v.model}: TOMLIN is locked, and the picture runner takes no key. It loads again for the next picture.`);
      void d.imagePane.disconnect().catch(() => undefined);
    }
    for (const [id, v] of loadedForPc) {
      const r = d.runnerFor(id);
      // Answering, but not for a linked PC: someone at this PC uses it now, so it is theirs (src/nodestaff.ts chatVerdict).
      const verdict = nodestaff.chatVerdict({ state: r?.view.state ?? 'disconnected', lending: lending.has(id), busyHere: !!r && d.busy(r), testing: d.finderTesting?.() === id, idleMs: Date.now() - v.at, dropMs: rule?.ms ?? Infinity });
      if (verdict === 'keep') v.at = Date.now();
      else if (verdict === 'gone' || verdict === 'theirs') loadedForPc.delete(id);
      else if (verdict === 'drop' && r) {
        loadedForPc.delete(id);
        noted(`Dropping ${r.view.modelName ?? id}: loaded for a linked PC, and ${rule?.why ?? 'it was unused'}.`);
        void r.disconnect().catch(() => undefined);
      }
    }
  }, 5000).unref();
}
