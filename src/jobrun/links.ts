// Talking to linked PCs over the encrypted link: hellos, their models as brains, pictures drawn there, their meters.
import { cleanMelody } from '../melodyswitch.ts';
import * as share from '../share.ts';
import { cleanUse, type ToolUse } from '../webtools.ts';
import * as link from '../link.ts';
import * as guestpass from '../guestpass.ts';
import { cleanReading, type AskOpts, type ToolBox } from '../engine.ts';
import { boxForPc, GUEST_SIDE_TOOLS, hostHandler, hostNotes, onlyTools, postTaken, ROUNDS_CAN, TOOL_NOTE, toWire } from './tooltalk.ts';
import { LOOP_DOOR, linkAsks, loopRelay } from './loopask.ts';
import { givenNames } from '../pcnames.ts';
import { bootHere, bootOfHello, cardName, cleanBoot, pcLog } from '../pclog.ts';
import * as brains from '../brains.ts';
import * as nodestaff from '../nodestaff.ts';
import * as carry from '../carry.ts';
import * as update from '../update.ts';
import * as runnerpush from '../runnerpush.ts';
import * as speedKeys from '../speed.ts';
import { cleanRid, ridOf } from '../outbox.ts';
import { cleanComputeTally, cleanTally, cleanUsed, scope } from '../meter.ts';
import type { Remote } from '../store.ts';
import { cleanLogFind, logAnswer } from '../log.ts';
import { cleanCpu } from '../nodecpu.ts';
import { collectPicture, saidOf, type Drawn } from './pictureback.ts';
import * as wake from '../wake.ts';
import * as hostpin from '../hostpin.ts';
import { heldFor, heldWhy, isMember } from '../cluster/members.ts';
import { cleanClusterHello } from '../cluster/loader.ts';
import { cardFix } from '../pccards.ts';
import { cleanSpeed } from '../speedtest.ts';
import { cleanRounds } from '../speedline.ts';
import { cleanSent, noteSent } from '../sentlast.ts';
import { cleanFailed } from '../failedcopies.ts';
import { d, sleep } from './shared.ts';
import { deliveryWatch } from '../delivery.ts';
import { RULES_CAN, rulesNow, rulesToSend } from '../rules.ts';
import { plainNow } from './plainlinks.ts';
import { DRAW_REFS_CAN } from '../drawrefs.ts';
import { cleanBackupDrives } from '../backups.ts';
import type { Brain, Hello } from '../jobrun.ts';
import { cleanLiveLoad, cleanLoading, liveLoadPatienceMs, liveLoadWords, loadingWords } from '../loadline.ts';
import type { AskNow } from '../updatebusy.ts';
import { cleanProbe } from '../gpu.ts';
import { noAnswerWords } from '../farfault.ts';
import * as clock from '../clocksync.ts';
import { cleanLoanEnded } from '../loanend.ts';

/** A node's "running since" and how long that PC has been on, as it said (2.0.39 on). */
function upOf(raw: unknown): Hello['up'] {
  const u = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  return u && typeof u.since === 'string' && !Number.isNaN(Date.parse(u.since)) ? { since: u.since, pc: Math.max(0, Math.round(Number(u.pc) || 0)) } : null;
}
function meterOf(raw: unknown): Hello['meter'] {
  const m = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (!m || typeof m.since !== 'string' || Number.isNaN(Date.parse(m.since))) return null;
  const compute = cleanComputeTally(m.compute);
  return { since: m.since, total: cleanTally(m.total), ...(compute ? { compute } : {}) };
}
/** What each linked PC last said about its uptime and its work, kept while it is off (the PC window shows it). */
export const lastSaid = new Map<string, { up: Hello['up']; meter: Hello['meter']; at: number }>();

/** What each paired PC said last (Home and the team read it without asking again). */
export const seen = new Map<string, Hello & { at: number }>();
/** When each linked PC last said "I need to log off for now" (told once per press). */
const awayTold = new Map<string, string>();
/** The request from each linked PC's lock screen already told (by when it was sent), so it is told once. */
const askTold = new Map<string, string>();
/** The chat model each linked PC had loaded when it last answered (kept while it is off, to name a hire's own model). */
export const lastModel = new Map<string, string>();

/** A linked PC's address given as a name must still point inside the home network (S6): checked before each request. */
export async function onHomeNetwork(r: Pick<Remote, 'id' | 'name' | 'url'>): Promise<void> {
  const why = await share.homeNetworkWhy(r.url);
  if (why) throw new Error(`"${cardName(r)}": ${why}`);
}

/** The standing rules that go with work asked of a linked PC: this PC's own, or (work done here for a linked PC) what it sent. */
const askingRules = () => rulesToSend(rulesNow(!!scope.getStore()?.forPc));

/** Each opened stream's bytes, as they came sealed and once opened (src/delivery.ts): read as the stream is read. */
const streamBytes = new WeakMap<Response, link.StreamBytes>();

/**
 * One call to a linked PC over the encrypted link (src/link.ts): the request is sealed, and the answer comes back
 * opened, as a plain Response, so the readers stay as they are. Only a refusal may come back unsealed (one made
 * before the link was checked: it carries no work); any other answer that is not sealed is refused.
 */
async function linkFetch(r: Remote, path: string, payload: unknown, signal?: AbortSignal): Promise<Response> {
  // The last lock for a "Backups only" PC: nothing that is work for it, whatever asked (read now, not from `r`).
  if (WORK_PATHS.has(path) && backupsOnly(r.id)) throw new Error(backupsOnlyWhy(cardName(r)));
  if (WORK_PATHS.has(path) && clusterHeld(r.id)) throw new Error(heldWhy(cardName(r)));
  const keys = link.keysOf(r.key);
  if (!keys) throw Object.assign(new Error(`"${cardName(r)}" was linked before links were encrypted. Link it again: Settings, Add another PC, Find PCs on my network, then its setup code.`), { relink: true });
  await onHomeNetwork(r);
  // Stamped in that PC's own time (link.nodeNow); a refusal for the time teaches its clock, and the request goes once more.
  let req = link.sealRequest(keys, path, payload, link.nodeNow(r.url));
  // The proof in the header is made anew for each sending (it is good once); the sealed request is whatever `req` is.
  const post = () => fetch(`${r.url}${path}`, { method: 'POST', headers: { authorization: `Link ${share.hashToken(r.token)}`, 'content-type': 'application/json', [link.BODY_PROOF]: link.bodyProof(keys, path, link.nodeNow(r.url)) }, body: JSON.stringify(req), signal });
  const refusal = async () => ((await link.readCapped(res.clone(), 64 << 10).then(t => JSON.parse(t)).catch(() => ({}))) as { error?: unknown }).error;
  let res: Response;
  let again = false;
  try {
    res = await post();
  } catch (e) {
    if (signal?.aborted || !closedUnanswered(e)) throw e;
    // The connection was closed before a byte of an answer came: mostly a kept-open connection that PC was closing as
    // this request went out on it, so the request never arrived. The SAME sealed request goes once more on a new
    // connection: that PC takes each sealed request once (link.Seen), so if the first copy did arrive and was acted
    // on, this copy is refused there and nothing is done twice.
    again = true;
    res = await post();
  }
  link.noteClock(r.url, res.headers.get('date'));
  if (again && res.status === 400 && link.copyRefused(await refusal())) {
    // That PC did take the first copy, and its answer was lost with the connection. Asking afresh is right only where
    // asking twice does nothing twice: a look, or work asked with a request id (that PC follows the work it already
    // has under that id: src/outbox.ts). Anything else is said, never sent a second time.
    if (!ASK_TWICE.has(path) && !(RID_PATHS.has(path) && cleanRid((payload as { rid?: unknown } | null)?.rid))) throw Object.assign(new Error(`"${cardName(r)}" took this request, but the connection closed before its answer came, so it is not known here whether it was done. It was not sent a second time: look at that PC, then try again if it is still needed.`), { tookIt: true });
    req = link.sealRequest(keys, path, payload, link.nodeNow(r.url));
    res = await post();
    link.noteClock(r.url, res.headers.get('date'));
  }
  if (res.status === 403 || res.status === 401 || res.status === 400) {
    if (link.clockRefused(await refusal())) {
      req = link.sealRequest(keys, path, payload, link.nodeNow(r.url));
      res = await post();
    }
  }
  const id = link.requestId(req.box);
  if ((res.headers.get('content-type') ?? '').startsWith('text/event-stream')) {
    if (!res.body) throw new Error(`"${cardName(r)}" sent nothing back.`);
    const count: link.StreamBytes = { wire: 0, opened: 0 };
    const opened = new Response(link.openStream(keys, id, res.body, count), { status: res.status, headers: { 'content-type': 'text/event-stream' } });
    streamBytes.set(opened, count);
    return opened;
  }
  let cut = false;
  // Read to at most the largest answer there can be, and given up when it goes quiet (U1).
  let text = '';
  try {
    text = await link.readCapped(res);
  } catch (e) {
    if (signal?.aborted) throw new Error('Stopped.');
    if (e instanceof link.AnswerCut && e.why === 'big') throw new Error(`"${cardName(r)}" sent an answer larger than any it could send, so it was refused.`);
    cut = true;
  }
  let data: Record<string, unknown> = {};
  try {
    const v = cut ? {} : (JSON.parse(text) as unknown);
    data = v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    cut = true;
  }
  if (typeof data.box === 'string') return Response.json(link.openAnswer(keys, id, 0, data.box), { status: res.status });
  // An answer that stopped part way (the network dropped, the PC went to sleep) is not one without the link.
  if (res.ok && cut) throw new Error(`"${cardName(r)}" stopped part way through its answer (the connection was cut or went quiet). Try again.`);
  if (res.ok) throw new Error(`"${cardName(r)}" answered without the encrypted link, so the answer was not used. Update TOMLIN there, then link it again.`);
  return Response.json(data, { status: res.status });
}
/**
 * The connection to a linked PC was closed under a request before any byte of an answer came back (fetch gives no
 * answer at all then). Not: refused at the door (nothing listens there), out of time, or stopped.
 */
export const closedUnanswered = (e: unknown): boolean => /^(UND_ERR_SOCKET|ECONNRESET|EPIPE|ECONNABORTED)$/.test(String((e as { cause?: { code?: unknown } } | null)?.cause?.code ?? ''));
/** That PC said it took the request and the answer was lost: it was not sent again (it is not "could not be reached"). */
const tookIt = (e: unknown) => (e as { tookIt?: boolean } | null)?.tookIt === true;
/** Doors that only look, or that ask for something already so (Stop, "I have it"): asked twice, nothing is done twice. */
const ASK_TWICE = new Set(['/worker/hello', '/worker/stats', '/worker/usage', '/worker/log', '/worker/result', '/worker/taken', '/worker/stop']);
/** Doors whose work goes by a request id: asked again with the same id, that PC follows the work it has, never a second. */
const RID_PATHS = new Set(['/worker/run', '/worker/draw']);
/** What is work for a linked PC: answering, drawing, loading a model, and taking a copy of a model. */
const WORK_PATHS = new Set(['/worker/run', '/worker/draw', '/worker/switch', '/worker/carry-offer', '/worker/carry-put']);
/** Set to "Backups only" on this PC (as saved now). */
export const backupsOnly = (id: string) => d.store.peek()?.remotes.find(x => x.id === id)?.backupsOnly === true;
/** In the cluster while it is switched on (src/cluster/members.ts): held for borrowing, no work of this PC's own goes there. */
export const clusterHeld = (id: string) => heldFor(d.store.peek()?.cluster, id);
export const backupsOnlyWhy = (name: string) => `"${name}" is set to Backups only: it keeps backups and does no other work. To use it for staff again, untick Backups only on its card (Network, Linked PCs).`;

/** PCs whose network card address was looked up this run, and when (once each: it is kept with the link). */
const macTried = new Map<string, number>();
/** A PC whose address the ARP table did not hold (one behind a router, or this PC itself) is looked up again after this
 * long, not at every hello: each look starts arp.exe, once a minute for each such PC. */
export const MAC_RETRY_MS = 3600_000;
/** A PC that has just answered is in this PC's ARP table: its MAC is kept with the link so it can be woken when it sleeps. */
function learnMac(r: Remote): void {
  const ip = wake.ipOf(r.url);
  const had = d.store.peek()?.remotes.find(x => x.id === r.id)?.mac;
  if (!ip || had || Date.now() - (macTried.get(r.id) ?? -Infinity) < MAC_RETRY_MS) return;
  macTried.set(r.id, Date.now());
  void wake.lookupMac(ip).then(async mac => {
    if (!mac) return;
    const s = await d.store.settings();
    await d.store.saveSettings({ remotes: s.remotes.map(x => (x.id === r.id ? { ...x, mac } : x)) });
  }).catch(() => undefined);
}

/** A PC that does not answer is sent the wake-on-LAN packet (when its address is known) and waited for. Throws plain words if it does not come back. */
async function wakeUp(r: Remote, stage?: (text: string) => void, signal?: AbortSignal): Promise<boolean> {
  const mac = wake.cleanMac(d.store.peek()?.remotes.find(x => x.id === r.id)?.mac);
  if (!mac) return false;
  stage?.(`"${cardName(r)}" is not answering. Waking it (wake-on-LAN) and waiting up to ${wake.WAKE_WAIT_MS / 1000} seconds…`);
  const back = await wake.wakeNode({ mac, send: wake.sendMagic, reached: () => hello(r, 3000).then(() => true), waitMs: wake.WAKE_WAIT_MS, stepMs: 5000, sleep: async ms => {
    // Stop is heard between the tries, not only after the whole wait.
    await sleep(ms);
    if (signal?.aborted) throw new Error('Stopped.');
  }, now: Date.now });
  if (signal?.aborted) throw new Error('Stopped.');
  if (!back) throw Object.assign(new Error(wake.wakeFailed(r.name, wake.WAKE_WAIT_MS / 1000, true)), { unreached: true });
  return true;
}
/** The request did not get through (as against a refusal, a stop or a missing key): the PC may be asleep. */
const notAnswering = (e: unknown) => /fetch failed|ECONN|ENETUNREACH|EHOSTUNREACH|UND_ERR|timed? ?out|timeout/i.test(`${(e as Error).message} ${(e as { cause?: { code?: string } }).cause?.code ?? ''}`);

/** A link from before the encryption: said as it is, not as "could not be reached". */
const relink = (e: unknown) => (e as { relink?: boolean }).relink === true;

/**
 * A request from a linked PC's lock screen, as its hello says it (anything else is none). One sent longer ago than its
 * own hours is none: an older node keeps saying a request it never had answered, and the "told" list here is lost at
 * each start, so it was told again every time this PC started.
 */
export function askOf(v: unknown, now = Date.now()): Hello['ask'] {
  if (!v || typeof v !== 'object') return null;
  const x = v as Record<string, unknown>;
  const hours = share.cleanAskHours(x.hours);
  return hours && typeof x.at === 'string' && !Number.isNaN(Date.parse(x.at)) && !share.askOver({ hours, at: x.at }, now) ? { hours, at: x.at } : null;
}

/** Every linked PC that asked to be logged out and is waiting for an answer (as it said in its last hello). */
export function pcAsks(): { pc: string; name: string; hours: number; at: string }[] {
  // One whose hours have passed since its last hello (that PC not heard from since) is not waiting any more.
  return [...seen.entries()].filter(([, h]) => h.ask && !h.away && !share.askOver(h.ask)).map(([pc, h]) => ({ pc, name: h.name, hours: h.ask!.hours, at: h.ask!.at }));
}

/**
 * Whether this linked PC answers at another address over its own sealed link (src/findagain.ts): only the same PC holds
 * that link's keys, so another PC there cannot pass. Nothing is saved and nothing of what it says is kept.
 */
export async function answersAt(r: Remote, url: string, ms = 4000): Promise<boolean> {
  try {
    const res = await linkFetch({ ...r, url }, '/worker/hello', {}, AbortSignal.timeout(ms));
    if (!res.ok) return false;
    const data = (await res.json().catch(() => null)) as unknown;
    return !!data && typeof data === 'object';
  } catch {
    return false;
  }
}

/** Called after each hello a linked PC answered (src/jobrun/passsync.ts: its guest passes go when it is behind). */
export const helloHooks: ((r: Remote, h: Hello) => void)[] = [];

/** Called after each hello a linked PC answered with a refusal (src/jobrun/linking.ts: a stick of this admin's started again). */
export const refusedHooks: ((r: Remote, status: number) => void)[] = [];

/** `stop` (a chat's Stop): ends the wait at once; what the PC said before stays as it was. */
export async function hello(r: Remote, ms = 4000, stop?: AbortSignal): Promise<Hello> {
  let res: Response;
  // `signal`: out of time. `either`: that, or Stop.
  const signal = AbortSignal.timeout(ms);
  const either = stop ? AbortSignal.any([signal, stop]) : signal;
  try {
    if (stop?.aborted) throw new Error('Stopped.');
    // This PC's time rides along: a node whose clock is out by more than 2 minutes says so in its window and its log (src/clocksync.ts).
    // And its time zone, which a stick takes as its own (L5).
    res = await linkFetch(r, '/worker/hello', { now: Date.now(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone || '', boot: bootHere() }, either);
  } catch (e) {
    // Stop was pressed while it was asked: that says nothing about the PC.
    if (stop?.aborted) throw new Error('Stopped.');
    // Out of time: the PC may be on and busy (a long chat, a disk waking), so what it said is kept until a check with
    // more time says otherwise (checkSlow). Not answering at all, or refused: it no longer counts as "on".
    if (!signal.aborted) seen.delete(r.id);
    else if (ms < SLOW_MS) checkSlow(r);
    throw Object.assign(e instanceof Error ? e : new Error(String(e)), { timedOut: signal.aborted });
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    // Unlinked there, or refusing: it no longer counts as on. It did answer, so what it said is shown (not "not answering").
    seen.delete(r.id);
    // A guest pass there that ended (expired: its host may be asked) or was removed: kept, for Search and its staff.
    await notePassEnd(r, res.status, data).catch(() => undefined);
    for (const f of refusedHooks) f(r, res.status);
    throw Object.assign(new Error(String(data.error ?? `it answered ${res.status}`)), { answered: true, status: res.status });
  }
  learnMac(r);
  const img = data.image && typeof data.image === 'object' ? (data.image as Record<string, unknown>) : null;
  // An older worker sends no memory, no "can" and no picture part: the manager says so instead of guessing.
  const h: Hello = {
    name: String(data.name ?? r.name),
    model: data.model ? String(data.model) : null,
    ctx: Number(data.ctx) || 8192,
    version: String(data.version ?? ''),
    // An older TOMLIN sends no build id: it is then judged by its version alone (src/update.ts standing).
    build: update.isBuild(data.build) ? data.build : '',
    ...(data.usb === true ? { usb: true } : {}),
    // How it started (src/pclog.ts): absent from a TOMLIN before 2.4, whose mode is then read from what else it said (remember).
    ...(cleanBoot(data.boot) ? { boot: cleanBoot(data.boot) } : {}),
    // Its card as TOMLIN would use it: an older TOMLIN named the first card Windows listed (src/pccards.ts).
    memory: data.memory && typeof data.memory === 'object' ? cardFix(data.memory, runnerpush.cleanRunner(data.runner)) : null,
    can: Array.isArray(data.can) ? data.can.map(String) : [],
    image: img
      ? {
        model: img.model ? String(img.model) : null,
        name: img.name ? String(img.name) : null,
        styles: Array.isArray(img.styles) ? img.styles.map(String) : [],
        swaps: img.swaps === true,
        coverage: Array.isArray(img.coverage) ? (img.coverage as ReturnType<typeof brains.styleCoverage>) : [],
      }
      : null,
    models: nodestaff.cleanShared(data.models),
    // Its downloaded video models' ids (src/videomodels.ts); absent from a TOMLIN before 2.1.34, which does not say.
    ...(Array.isArray(data.videos) ? { videos: (data.videos as unknown[]).filter((x): x is string => typeof x === 'string' && /^[\w.-]{1,80}$/.test(x)).slice(0, 40) } : {}),
    away: typeof data.away === 'string' && !Number.isNaN(Date.parse(data.away)) ? data.away : null,
    // When that halt ends by itself (2.4.3 on): the padlock on the server list says it.
    awayUntil: typeof data.awayUntil === 'string' && !Number.isNaN(Date.parse(data.awayUntil)) ? data.awayUntil : null,
    ask: askOf(data.ask),
    allow: data.allow && typeof data.allow === 'object' ? carry.cleanAllow(data.allow) : null,
    // Whether that PC takes an unencrypted Max mode or Cluster stream when this PC asks: every TOMLIN since 26 Nov 2026
    // says true; an older one says its owner's own tick there. False keeps a cluster's or Max mode's whole load encrypted.
    plainLinks: data.plainLinks === true,
    chatChars: Number.isSafeInteger(data.chatChars) && (data.chatChars as number) > 0 ? (data.chatChars as number) : 0,
    restarts: data.restarts === true,
    up: upOf(data.up),
    meter: meterOf(data.meter),
    installed: typeof data.installed === 'string' && !Number.isNaN(Date.parse(data.installed)) ? data.installed : null,
    disk: carry.cleanDisk(data.disk),
    drives: carry.cleanDrives(data.drives),
    modelsDrive: carry.cleanDriveLetter(data.modelsDrive),
    modelDrives: cleanModelDrives(data.modelDrives),
    // The other drives holding a copy of a model too: absent from an older TOMLIN (each model is then shown on one drive).
    ...(data.modelCopyDrives && typeof data.modelCopyDrives === 'object' ? { modelCopyDrives: cleanCopyDrives(data.modelCopyDrives) } : {}),
    // Its files set aside after a send failed its check (src/failedcopies.ts): absent from an older TOMLIN.
    ...(Array.isArray(data.failed) ? { failed: cleanFailed(data.failed) } : {}),
    driveMove: cleanDriveMove(data.driveMove),
    torrentDrives: Array.isArray(data.torrentDrives) ? (data.torrentDrives as unknown[]).filter((x): x is string => typeof x === 'string' && /^[A-Za-z]:$/.test(x)).map(x => x.toUpperCase()).slice(0, 26) : [],
    seeding: Array.isArray(data.seeding) ? (data.seeding as unknown[]).filter((x): x is string => typeof x === 'string' && /^(chat|image):.{1,300}$/.test(x)).slice(0, 2000) : [],
    // Its backup drives (src/backups.ts): absent from an older TOMLIN, which is then shown greyed ("update it to back up here").
    ...(Array.isArray(data.backupDrives) ? { backupDrives: cleanBackupDrives(data.backupDrives) } : {}),
    modelsRoom: carry.cleanDisk(data.modelsRoom),
    memModels: carry.cleanDisk(data.memModels),
    // A stick's persistence (src/stickmodel.ts driveWhy), and whom it lends to now: absent from an older TOMLIN.
    ...(data.kept === 'live' || data.kept === 'file' || data.kept === 'none' ? { kept: data.kept } : {}),
    // A stick's Melody on startup, told to its admin PC only (src/melodyswitch.ts): absent from an older TOMLIN or another PC.
    ...(cleanMelody(data.melody) ? { melody: cleanMelody(data.melody)! } : {}),
    lentTo: typeof data.lentTo === 'string' && data.lentTo ? data.lentTo.slice(0, 80) : null,
    // A chat model it is loading now (src/loadline.ts): null from an older TOMLIN, which does not say.
    loading: cleanLoading(data.loading),
    // An app's compute job running there (src/compute.ts), as it said last; null from an older TOMLIN or when none runs.
    computing: data.computing && typeof data.computing === 'object' ? { job: String((data.computing as Record<string, unknown>).job ?? '').slice(0, 12), threads: Number((data.computing as Record<string, unknown>).threads) || 0 } : null,
    // The threads an app's CPU job may use there (its "CPU threads apps may use"): null from an older TOMLIN.
    computeThreads: Number.isInteger(data.computeThreads) && (data.computeThreads as number) >= 1 && (data.computeThreads as number) <= 4096 ? (data.computeThreads as number) : null,
    // Its graphics card as Dawn saw it (src/gpu.ts): null from an older TOMLIN or before its check ended; and its app GPU job now.
    gpu: cleanProbe(data.gpu),
    gpuComputing: data.gpuComputing && typeof data.gpuComputing === 'object' ? { job: String((data.gpuComputing as Record<string, unknown>).job ?? '').slice(0, 12) } : null,
    // Its processor: null from an older TOMLIN, which the Cluster page shows as "not known".
    cpu: cleanCpu(data.cpu),
    runner: runnerpush.cleanRunner(data.runner),
    // An older TOMLIN sends no speed field (undefined); a newer one null until its speed test has run.
    ...('speed' in data ? { speed: cleanSpeed(data.speed) } : {}),
    guest: guestOf(data.guest),
    passAsks: passAsksOf(data.passAsks),
    cluster: cleanClusterHello(data.cluster),
    addrs: (Array.isArray(data.addrs) ? data.addrs : []).filter((x): x is string => typeof x === 'string' && share.isPrivateAddress(x)).slice(0, 8),
    hostPin: data.hostPin === true,
    // How its last loan to this PC ended (src/loanend.ts): absent from an older TOMLIN, which cannot say.
    ...('loanEnded' in data ? { loanEnded: cleanLoanEnded(data.loanEnded) ?? null } : {}),
    hostKey: hostpin.isKeyId(data.hostKey) ? data.hostKey : '',
    // Its switch "clock outdate sync [auto]" and whether it can set its clock (src/clocksync.ts); null from an older TOMLIN.
    clock: clock.cleanClockHello(data.clock),
    line: data.line && typeof data.line === 'object' ? { running: Math.max(0, Math.floor(Number((data.line as Record<string, unknown>).running) || 0)), waiting: Math.max(0, Math.floor(Number((data.line as Record<string, unknown>).waiting) || 0)) } : null,
  };
  // A "Backups only" PC lends nothing here: no model of it is offered for a hire, a chat, a job or a picture.
  if (backupsOnly(r.id) || clusterHeld(r.id)) Object.assign(h, { held: h.models, models: [], image: null });
  // "I need to log off for now": told once each time someone at that PC presses it.
  if (h.away && awayTold.get(r.id) !== h.away) d.onNodeAway?.(r.name);
  if (h.away) awayTold.set(r.id, h.away);
  else awayTold.delete(r.id);
  // "I need to use this PC, halt all use for N hours": told once for each request sent there.
  if (h.ask && askTold.get(r.id) !== h.ask.at) d.onNodeAsk?.(h.name, h.ask.hours);
  if (h.ask) askTold.set(r.id, h.ask.at);
  else askTold.delete(r.id);
  seen.set(r.id, { ...h, at: Date.now() });
  if (h.up || h.meter) lastSaid.set(r.id, { up: h.up, meter: h.meter, at: Date.now() });
  if (h.model) lastModel.set(r.id, h.model);
  // The PC answered: a note that cannot be saved must not make it look switched off.
  await remember(r, h).catch(() => undefined);
  for (const f of helloHooks) f(r, h);
  return h;
}

/** This PC's guest pass there, as its hello says it (null: an admin link). */
function guestOf(v: unknown): Hello['guest'] {
  if (!v || typeof v !== 'object') return null;
  const g = v as Record<string, unknown>;
  const caps = g.caps && typeof g.caps === 'object' ? (g.caps as Record<string, unknown>) : null;
  return { label: share.cleanName(g.label), expires: typeof g.expires === 'string' && !Number.isNaN(Date.parse(g.expires)) ? g.expires : null, ...(caps ? { caps: { answer: Math.max(0, Math.floor(Number(caps.answer) || 0)), prompt: Math.max(0, Math.floor(Number(caps.prompt) || 0)), web: caps.web !== false, tools: caps.tools !== false } } : {}) };
}

/** Requests from guests on passes this PC made, as that node's hello lists them (each cleaned again here). */
function passAsksOf(v: unknown): NonNullable<Hello['passAsks']> {
  return (Array.isArray(v) ? v.slice(0, 200) : []).flatMap(x => {
    const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    if (typeof o.id !== 'string' || !/^[0-9a-f]{8}$/.test(o.id) || typeof o.at !== 'string' || typeof o.expired !== 'string') return [];
    return [{ id: o.id, name: share.cleanName(o.name) || 'A guest PC', expired: o.expired, text: guestpass.cleanAskText(o.text), at: o.at }];
  });
}

/** Saves a few fields of one linked PC (read again first, so a change made meanwhile stays). */
async function saveRemote(id: string, patch: Partial<Remote>): Promise<void> {
  const s = await d.store.settings();
  if (!s.remotes.some(x => x.id === id)) return;
  await d.store.saveSettings({ remotes: s.remotes.map(x => (x.id === id ? { ...x, ...patch } : x)) });
}

/** A refusal from a PC this one is a guest on: its pass expired (with what became of a request) or was removed. */
async function notePassEnd(r: Remote, status: number, data: Record<string, unknown>): Promise<void> {
  let end: Remote['passEnd'] | undefined;
  if (data.guest === 'expired' || data.guest === 'blocked') {
    const a = data.ask && typeof data.ask === 'object' ? (data.ask as Record<string, unknown>) : null;
    end = { state: 'expired', at: typeof data.expired === 'string' ? data.expired : r.passEnd?.at ?? new Date().toISOString(), canAsk: data.canAsk === true, ask: a ? { state: String(a.state ?? ''), at: String(a.at ?? ''), reason: guestpass.cleanAskText(a.reason) } : null };
  } else if ((status === 401 || data.guest === 'removed') && r.role === 'guest') end = { state: 'removed', at: r.passEnd?.state === 'removed' ? r.passEnd.at : new Date().toISOString() };
  if (!end) return;
  r.passEnd = end;
  await saveRemote(r.id, { passEnd: end });
}

/**
 * A request to the host of a guest pass that ended, from this PC: sent now, or, when that PC does not answer, kept here
 * and sent at its next hello ("sent, waiting" either way).
 */
export async function sendPassAsk(r: Remote, text: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const at = new Date().toISOString();
  let res: Response;
  try {
    res = await workerPost(r, guestpass.ASK_DOOR, { text }, AbortSignal.timeout(8000));
  } catch {
    r.askOut = { text, at };
    await saveRemote(r.id, { askOut: r.askOut });
    return { status: 200, body: { state: 'waiting', held: true, said: `"${cardName(r)}" is not answering now: your request is kept here and sent when it is back.` } };
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  r.askOut = null;
  if (!res.ok) {
    await saveRemote(r.id, { askOut: null });
    return { status: res.status === 403 || res.status === 409 ? res.status : 400, body: { error: `"${cardName(r)}" said: ${String(data.error ?? `no (${res.status})`)}`, blocked: data.guest === 'blocked' } };
  }
  r.passEnd = { state: 'expired', at: r.passEnd?.at ?? at, canAsk: false, ask: { state: 'waiting', at, reason: '' } };
  await saveRemote(r.id, { askOut: null, passEnd: r.passEnd });
  return { status: 200, body: { state: 'waiting' } };
}

/**
 * Keeps what a linked PC said about itself: its own name (the host cannot rename a node) and the models it lets this PC
 * use, so hires on them keep their model names while it is off. Written only when something changed.
 */
async function remember(r: Remote, h: Hello): Promise<void> {
  const name = share.cleanName(h.name) || r.name;
  // An older PC says nothing about shared models: what was kept stays.
  const models = h.can.includes('models') ? h.models.map(x => ({ ...x, loaded: false, busy: false })) : r.models ?? [];
  // The computer's own name (in its memory part from 2.0.89): kept, so two PCs with one name stay told apart while off.
  const computer = brains.cleanComputer((h.memory as { computer?: unknown } | null)?.computer) || r.computer || '';
  // A guest there (its hello says so), with its pass's end; an answer means a pass that had ended works again.
  // Once a guest, always a guest on this link: a hello without "guest" never makes it an admin link (guest audit P0).
  // Linking again with that PC's setup code makes a new link, and only that can.
  const role = h.guest || r.role === 'guest' ? 'guest' as const : undefined;
  const expires = h.guest ? h.guest.expires : undefined;
  const sameRole = role === r.role && (expires ?? null) === (r.expires ?? null) && !r.passEnd && !r.askOut;
  // A Bootable USB node says so: kept, so another system on its box (Windows, at the same address) is told apart from it.
  const usb = h.usb === true ? true : undefined;
  // How it started (the log names it so, src/pclog.ts): its own word, or what an older TOMLIN said; what was kept stays.
  const boot = bootOfHello(h) ?? r.boot;
  // When it last answered, saved at most once an hour (not at every hello).
  const seenOld = !r.seenAt || Date.now() - Date.parse(r.seenAt) > SEEN_SAVE_MS || Number.isNaN(Date.parse(r.seenAt));
  if (name === r.name && computer === (r.computer ?? '') && JSON.stringify(models) === JSON.stringify(r.models ?? []) && sameRole && usb === r.usb && boot === r.boot && !seenOld) return;
  const seenAt = seenOld ? new Date().toISOString() : r.seenAt;
  r.seenAt = seenAt;
  const s = await d.store.settings();
  if (!s.remotes.some(x => x.id === r.id)) return;
  r.name = name;
  r.models = models;
  r.role = role;
  r.expires = expires;
  r.passEnd = null;
  r.askOut = null;
  r.usb = usb;
  r.boot = boot;
  if (computer) r.computer = computer;
  await d.store.saveSettings({ remotes: s.remotes.map(x => (x.id === r.id ? { ...x, name, models, ...(computer ? { computer } : {}), role, expires, passEnd: null, askOut: null, usb, boot, seenAt } : x)) });
}
const SEEN_SAVE_MS = 60 * 60_000;

/**
 * A linked PC's model as a brain: what it has loaded, or (`shared`) one of the models it lets linked PCs use, which it
 * loads first when it is not loaded. While that model answers someone else there, this waits and asks again (told
 * through `stage`), up to 10 minutes or until Stop.
 */
/** How long an answer cut part-way is asked for again before the chat (or the step) is told and offered Reconnect. */
/** TOMLIN_RECONNECT_MS shortens it, for tests. */
export const RECONNECT_MS = Number(process.env.TOMLIN_RECONNECT_MS) > 0 ? Number(process.env.TOMLIN_RECONNECT_MS) : 2 * 60_000;

/** The wait before try `n` (from 0) to reach a linked PC again after the link was lost: soon, then every 5 s. */
export const retryWaitMs = (n: number) => [500, 1000, 2000][n] ?? 5000;

/** The error when the connection to a linked PC was lost part-way and did not come back: the answer is still owed. */
export type Lost = Error & { lost: { pc: string; name: string; rid: string } };
export const lostOf = (e: unknown): Lost['lost'] | null => (e as Partial<Lost>)?.lost ?? null;

/**
 * The answers this PC is waiting for from each linked PC now, each with what it is for: an update of that PC would end
 * them, so "Update it" names them first (src/updatebusy.ts).
 */
const asksNow = new Map<string, Set<AskNow>>();
export const asksTo = (pc: string): AskNow[] => [...(asksNow.get(pc) ?? [])];
function askBegins(pc: string): () => void {
  const s = scope.getStore();
  const ask: AskNow = { chat: s?.chat ?? '', job: !!s?.project && s?.chat === undefined, agent: !s?.project && s?.queue === true };
  const set = asksNow.get(pc) ?? new Set<AskNow>();
  asksNow.set(pc, set.add(ask));
  return () => {
    set.delete(ask);
    if (!set.size && asksNow.get(pc) === set) asksNow.delete(pc);
  };
}

/**
 * A linked PC's status line as the chat here shows it. While the answer waits in that PC's line behind others (it says
 * how many are ahead) the chat says that it waits and for what, with that PC's own estimate; anything else,
 * and an older PC's words, are shown as that PC said them.
 */
export function lineWaitWords(pc: string, data: Record<string, unknown>): string {
  const text = String(data.text ?? '');
  const ahead = data.ahead;
  if (typeof ahead !== 'number' || !Number.isInteger(ahead) || ahead < 1 || ahead > 9999) return `"${pc}": ${text}`;
  const about = /, (about \d+ (?:s|min))\./.exec(text)?.[1];
  return `Waiting for "${pc}": it is busy with ${ahead === 1 ? 'another request' : `${ahead} other requests`} first (${ahead} ahead${about ? `, ${about}` : ''}). This answer starts when its turn comes (or press Stop).`;
}

export function remoteBrain(r: Remote, h: Hello, shared?: nodestaff.SharedModel, stage?: (text: string) => void): Brain {
  // The name the person gave this PC on its card, if any (src/pcnames.ts): said the same in every line of the answer.
  const pcName = givenNames.get(r.id) || r.name;
  /** One ask, waiting while the model there answers someone else (up to 10 minutes, or Stop). */
  // Woken once for each answer (set back at its start): each reconnect try does not wait for another wake-on-LAN round.
  let woken = false;
  const once = async (body: Record<string, unknown>, signal: AbortSignal): Promise<Response> => {
    const until = Date.now() + 10 * 60_000;
    let told = false;
    const began = Date.now();
    for (;;) {
      let res: Response;
      try {
        res = await linkFetch(r, '/worker/run', body, signal);
      } catch (e) {
        if (signal.aborted) throw new Error('Stopped.');
        if (relink(e) || tookIt(e)) throw e;
        // Asleep, perhaps: woken by the wake-on-LAN packet once, then asked again.
        if (!woken && notAnswering(e)) {
          woken = true;
          if (await wakeUp(r, stage, signal)) continue;
        }
        // Nothing came back for a minute or more before the link closed (undici gives up after 5 minutes with "fetch failed"): said as silence.
        if (notAnswering(e) && Date.now() - began >= wake.SILENT_WARN_MS) throw Object.assign(new Error(`${wake.silentWords(pcName, Date.now() - began)} The link then closed. Press Send again once it is awake.`), { unreached: true });
        throw Object.assign(new Error(`The linked PC "${pcName}" could not be reached at ${r.url} (${(e as Error).message}). Is TOMLIN running there, with Node picked at the top of its This PC page?`), { unreached: true });
      }
      if (res.ok || res.status !== 409 || !shared) return res;
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (data.busy !== true || Date.now() > until) throw new Error(`"${pcName}": ${String(data.error ?? 'busy')}`);
      if (!told) stage?.(data.lent === true ? `"${pcName}": ${String(data.error ?? '')} This answer starts when it ends (or press Stop).` : `${shared.name} on "${pcName}" is answering something else. This answer starts when it is free (or press Stop).`);
      told = true;
      await sleep(3000);
      if (signal.aborted) throw new Error('Stopped.');
    }
  };
  const run = async (payload: Record<string, unknown>, onText: (t: string) => void, signal: AbortSignal, onThought?: AskOpts['onThought'], askedRid?: string, onReading?: AskOpts['onReading'], allTools?: ToolBox, loopAsk?: AskOpts['loopAsk']) => {
    // This PC is only a guest there: that PC's owner is not this one's, so its model gets none of this PC's file tools.
    // A link kept as a guest stays one, whatever a later hello says (guest audit P0: a node that stopped saying "guest"
    // got this PC's file, screen and command tools).
    // An MCP answer grows there only on a PC that says it can (ROUNDS_CAN); else it keeps to the rounds given (tooltalk boxForPc).
    const tools = allTools && (h.guest || r.role === 'guest') ? onlyTools(allTools, GUEST_SIDE_TOOLS) ?? undefined : allTools && boxForPc(allTools, h.can);
    // `line`: this PC waits its turn in that node's line on the open answer, told its place (src/nodeline.ts); an older node ignores it.
    const body: Record<string, unknown> = shared ? { ...payload, model: shared.id, line: true } : { ...payload, line: true };
    // This PC's tools for the model there to call (2.0.82 on): the calls come back on the answer and are run here.
    if (tools && h.can.includes('tooltalk')) body.tools = toWire(tools);
    // The standing rules of the person asking go with it, and a node that says so applies only those, never its owner's
    // (SEC-02); an older node does not read them. Work this PC does for a linked PC passes on what that PC sent.
    if (h.can.includes(RULES_CAN)) body.rules = askingRules();
    // The project this is for, so that PC logs its work under it (its log is the final tally: src/meter.ts).
    const project = scope.getStore()?.project;
    if (project) body.project = project;
    // Work from the queue: that PC may unload a model it loaded for linked PCs to make room (src/jobrun/node.ts).
    if (scope.getStore()?.queue) body.queue = true;
    // A PC that keeps answers (2.0.38 on) is asked with a request id: if the connection is lost part-way, it finishes
    // the answer and keeps it, and asking again with the same id follows it or gets it (src/outbox.ts).
    const rid = h.can.includes('outbox') ? cleanRid(askedRid) ?? ridOf(body) : null;
    if (rid) body.rid = rid;
    // Stop here stops it there too (a closed connection alone no longer does).
    const stop = () => void workerPost(r, '/worker/stop', { rid }, AbortSignal.timeout(5000)).catch(() => undefined);
    if (rid) signal.addEventListener('abort', stop, { once: true });
    // Each call the model there makes is run here once, whichever connection brings it, and its result posted back
    // (again after a lost post or a refusal there that may pass: postTaken; RB3).
    const onTool = tools && body.tools && rid ? hostHandler(tools, signal, (id, result, pictures) => workerPost(r, '/worker/tool-result', { rid, id, result, ...(pictures?.length ? { pictures } : {}) }, AbortSignal.timeout(60_000)).then(postTaken), undefined, rid) : null;
    // A call the model there made that its engine answered itself (not readable, or a repeat): said here as for a call
    // of this PC's own (TOOL_NOTE; an older PC sends none).
    const onNote = onTool && tools ? hostNotes(tools) : null;
    // Someone watching the chat here (2 Dec 2026): a suspected loop in that PC's working is put to them, and their answer
    // goes back through its door (src/jobrun/loopask.ts). Only a node that says it can, never on a guest's link.
    if (linkAsks(h.can, rid, !!h.guest || r.role === 'guest', loopAsk)) body.loopAsk = true;
    const loop = body.loopAsk === true && loopAsk && rid ? loopRelay(loopAsk, answer => workerPost(r, LOOP_DOOR, { rid, answer }, AbortSignal.timeout(10_000))) : null;
    // How long that PC has said nothing: told in the chat after a minute, and named when the link then closes.
    let lastWord = Date.now();
    /** Until when that PC is loading a model, by its own words (0: it is not). */
    let loadingUntil = 0;
    const quiet = () => Date.now() - lastWord;
    // While a load it announced is under way, its silence is that load: not "asleep or off the network".
    const watch = setInterval(() => quiet() >= wake.SILENT_WARN_MS && stage?.(Date.now() < loadingUntil ? wake.loadingQuietWords(pcName, loadingUntil - Date.now()) : wake.silentWords(pcName, quiet())), 15_000);
    const cutBy = (e: unknown) => (quiet() >= wake.SILENT_WARN_MS && nodestaff.cutWords(pcName, (e as Error).message) !== (e as Error).message ? new Error(`${wake.silentWords(pcName, quiet())} The link then closed. Press Send again once it is awake.`) : e);
    const askEnds = askBegins(r.id);
    // What reaches this PC, beside what that PC says it wrote (review C4): counted over every reconnect of this answer,
    // the bytes as they came sealed and once opened, and when that PC's done came.
    const delivered = deliveryWatch();
    brain.delivery = null;
    try {
      // A new answer may wake that PC again (once for the answer, its reconnect tries included).
      woken = false;
      let res = await once(body, signal);
      // That PC may be loading the model for this answer now: what it says is asked again at once (F3), not in a minute.
      helloSoon(r);
      if (!res.ok) throw new Error(`"${pcName}": ${String(((await res.json().catch(() => ({}))) as Record<string, unknown>).error ?? `answered ${res.status}`)}${res.status === 401 ? '. Link it again under Network, Find other PCs.' : ''}`);
      let lostAt = 0;
      // Whether that PC wrote anything of this answer (its words, or its working): a connection lost before it did, that
      // never came back, is said as an error, not kept as an answer owed with nothing in it.
      let wrote = false;
      for (;;) {
        try {
          brain.last = null;
          brain.thought = null;
          brain.drafts = null;
          brain.cut = false;
          brain.tools = null;
          brain.toolsOff = undefined;
          lastWord = Date.now();
          // A linked PC's speed comes back on its done line (an older PC sends none), and is kept here for that PC; so
          // does its working when it thought first (Think), which streams while it thinks.
          delivered.bytes(streamBytes.get(res));
          // A tool call this PC runs for the model there (and its card, which may wait minutes for the person) is not a
          // stall on the link: the wait before the next words is not counted as a gap (seen 23 Dec 2026: "largest gap 86 s").
          let afterTool = false;
          const text = await share.readStream(res, t => { lastWord = Date.now(); wrote = true; delivered.text(undefined, !afterTool); afterTool = false; onText(t); }, (ev, data) => {
            // A heartbeat is not a word from that PC: it would reset the clock the silence warning reads.
            if (ev !== 'quiet') lastWord = Date.now();
            if (ev === 'tool') afterTool = true;
            if (ev === 'status') {
              // A load's live estimate (a newer PC sends it beside the words): said here as "Loading X on "PC": about
              // N min left, reading at M MB/s", and its silence waited out while that is left. An older PC's words as they are.
              const live = cleanLiveLoad(data.load);
              stage?.(live ? liveLoadWords(pcName, live) : lineWaitWords(pcName, data));
              // It said it is loading and for about how long: a connection lost meanwhile is waited out that long.
              const patience = live ? liveLoadPatienceMs(live) : wake.loadingPatienceMs(String(data.text ?? ''));
              loadingUntil = patience ? Date.now() + patience : /\bloaded in [\d.]+ s\.$/.test(String(data.text ?? '')) ? 0 : loadingUntil;
            }
            // Only heartbeats for a minute or more: said plainly, not left as a silent chat.
            if (ev === 'quiet') stage?.(`"${pcName}" has sent nothing for ${Number(data.seconds) || 60} s: it is loading the model, reading a long prompt, or not answering. Still waiting (or press Stop).`);
            if (ev === 'tool') onTool?.(data);
            if (ev === TOOL_NOTE) onNote?.(data);
            if (ev === 'loopask' || ev === 'loopend') loop?.on(ev, data);
            if (ev === 'thinking') {
              wrote = true;
              onThought?.(String(data.text ?? ''), Number(data.seconds) || 0);
            }
            // How far that PC's model is through reading the chat (2.0.49 on).
            if (ev === 'reading') {
              const r = cleanReading(data);
              if (r) onReading?.(r);
            }
            if (ev === 'done') {
              delivered.done();
              brain.last = keepRemoteSpeed(r, String(data.model ?? shared?.name ?? h.model ?? ''), data.speed);
              // Stopped at its length limit there (2.0.43 on): Continue is offered here.
              brain.cut = data.cut === true;
              // That PC's model cannot call tools: the answer was written without them.
              if (typeof data.toolsOff === 'string') brain.toolsOff = data.toolsOff.slice(0, 200);
              // What it searched for and read on the web there (Web on, 2.0.58 on).
              const tools = (Array.isArray(data.tools) ? data.tools : []).slice(0, 40).map(cleanUse).filter((u): u is ToolUse => !!u);
              if (tools.length) brain.tools = tools;
              // What that PC used for it (2.0.39 on), counted for that PC under the project this is for.
              const used = cleanUsed(data.usage);
              if (used) d.usage(r.id, used, String(data.model ?? shared?.name ?? ''));
              const t = data.thought as { text?: unknown; seconds?: unknown; stopped?: unknown } | null | undefined;
              const stopped = (['loop', 'long', 'hurry'] as const).find(x => x === t?.stopped);
              if (t && typeof t.text === 'string' && t.text) brain.thought = { text: t.text.slice(-40_000), seconds: Math.max(0, Math.round(Number(t.seconds) || 0)), ...(stopped ? { stopped } : {}) };
              // Words it wrote before its tool calls (2.3.4 on): text only, at most 8, each cut to 20,000 characters.
              const drafts = (Array.isArray(data.drafts) ? data.drafts : []).filter((x): x is string => typeof x === 'string' && !!x.trim()).slice(0, 8).map(x => x.slice(0, 20_000));
              if (drafts.length) brain.drafts = drafts;
            }
          });
          // It came in whole: that PC need not keep it any longer.
          if (rid) void workerPost(r, '/worker/taken', { rids: [rid] }, AbortSignal.timeout(5000)).catch(() => undefined);
          brain.delivery = delivered.result();
          return text;
        } catch (cut) {
          // The question goes with the stream: that PC stops the working itself when no answer comes (loopask.ts LOOP_WAIT_MS).
          loop?.close();
          const e = cutBy(cut);
          if (signal.aborted) throw new Error('Stopped.');
          // What that PC said went wrong (a fault there) is not a lost connection. It has been read, so that PC need
          // not keep it: kept, asking again with the same id (the same step, run again) would get the old fault back.
          const said = /^The worker said/.test((e as Error).message);
          if (rid && said) void workerPost(r, '/worker/taken', { rids: [rid] }, AbortSignal.timeout(5000)).catch(() => undefined);
          if (!rid || said) throw e;
          if (!lostAt && quiet() >= wake.SILENT_WARN_MS) stage?.(wake.silentWords(pcName, quiet()));
          lostAt ||= Date.now();
        }
        // The connection was lost part-way: that PC carries on. It is asked again with the same id (after 0.5, 1 and
        // 2 s, then every 5 s), which follows the answer there (or gets it, once done); after two minutes the chat is
        // told, with Reconnect.
        for (let tries = 0; ; tries++) {
          if (Date.now() - lostAt > RECONNECT_MS && Date.now() > loadingUntil && !wrote) {
            // Nothing will be collected: that PC is told to stop it (it may be frozen; this is not waited for).
            stop();
            throw new Error(noAnswerWords(pcName));
          }
          if (Date.now() - lostAt > RECONNECT_MS && Date.now() > loadingUntil) throw Object.assign(new Error(`Lost the connection to "${pcName}" part-way: it is still working on it.`), { lost: { pc: r.id, name: pcName, rid } });
          stage?.(Date.now() < loadingUntil ? wake.loadingQuietWords(pcName, loadingUntil - Date.now()) : `Lost the connection to "${pcName}": it is still working on it. Reconnecting…`);
          await sleep(retryWaitMs(tries));
          if (signal.aborted) throw new Error('Stopped.');
          try {
            res = await once(body, signal);
          } catch (e) {
            if (signal.aborted || !(e as { unreached?: boolean }).unreached) throw e;
            continue;
          }
          if (res.ok) break;
          throw new Error(`"${pcName}": ${String(((await res.json().catch(() => ({}))) as Record<string, unknown>).error ?? `answered ${res.status}`)}`);
        }
      }
    } finally {
      askEnds();
      // The answer ended: the model stays loaded there, idle; asked again at once so GET /app/v1/pcs says so (F3).
      helloSoon(r);
      clearInterval(watch);
      loop?.close();
      signal.removeEventListener('abort', stop);
    }
  };
  const brain: Brain = {
    label: `${shared?.name ?? h.model} on ${pcName}`,
    ctx: shared?.ctx ?? h.ctx,
    ask: (system, user, maxTokens, onText, signal, opts) => run({ system, user, maxTokens, ...(opts?.web && h.can.includes('web') ? { web: opts.web } : {}), ...(opts?.repeatSentences === false ? { repeatSentences: false } : {}) }, onText, signal),
    // An older worker takes one message: the conversation is written into it.
    // `plain` and `think` go with it; an older PC does not read them and asks with its own settings.
    chat: (turns, maxTokens, onText, signal, opts) => run(h.can.includes('turns') ? { turns, maxTokens, ...(opts?.plain ? { plain: true } : {}), ...(opts?.noRules ? { noRules: true } : {}), ...(opts?.think ? { think: true } : {}), ...(opts?.web && h.can.includes('web') ? { web: opts.web } : {}) } : { ...brains.flatten(turns), maxTokens }, onText, signal, opts?.onThought, opts?.rid, opts?.onReading, opts?.tools, h.can.includes('turns') ? opts?.loopAsk : undefined),
    last: null,
  };
  return brain;
}

/**
 * Where an answer owed by a linked PC is now (src/outbox.ts): still being written (its words so far), finished, or not
 * there any more; null when that PC does not answer.
 */
export async function owedNow(r: Remote, rid: string): Promise<{ state: 'working'; text: string } | { state: 'done' | 'error'; text: string; done?: Record<string, unknown>; error?: string; at: string } | { state: 'gone'; why: string } | null> {
  let res: Response;
  try {
    res = await linkFetch(r, '/worker/result', { rid }, AbortSignal.timeout(6000));
  } catch {
    return null;
  }
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 404 && data.gone === true) return { state: 'gone', why: String(data.error ?? `"${cardName(r)}" does not have that answer any more. Send your message again.`) };
  if (!res.ok) return null;
  if (data.state === 'working') return { state: 'working', text: String(data.text ?? '') };
  if (data.state === 'done' || data.state === 'error') return { state: data.state, text: String(data.text ?? ''), done: data.done && typeof data.done === 'object' ? (data.done as Record<string, unknown>) : undefined, error: data.error ? String(data.error) : undefined, at: String(data.at ?? '') };
  return null;
}

/** That PC has the owed answers now: it need not keep them. */
export const owedTaken = (r: Remote, rids: string[]) => workerPost(r, '/worker/taken', { rids }, AbortSignal.timeout(5000)).then(() => undefined, () => undefined);

/** A linked PC's figures for one answer: kept for that PC and model (src/speed.ts), and handed back for the speed line. */
function keepRemoteSpeed(r: Remote, model: string, raw: unknown): Brain['last'] {
  const s = raw && typeof raw === 'object' ? (raw as { write?: unknown; tokens?: unknown; read?: unknown; readTokens?: unknown; rounds?: unknown }) : null;
  const write = Number(s?.write);
  // What that PC sent its runner (its tools, and the rules this PC sent, are added there; a node before 2.2.49 sends none).
  const sent = cleanSent((raw as { sent?: unknown } | null)?.sent, r.name);
  if (sent) noteSent(sent);
  if (!s || !(write > 0)) return null;
  // readTokens: how much it read this turn (a node from 2.0.58 says; an older one does not, and its read speed is then
  // never used to size a chat's layers).
  const readTokens = Math.round(Number(s.readTokens) || 0);
  const speed = { write, tokens: Math.round(Number(s.tokens) || 0), ...(Number(s.read) > 0 ? { read: Number(s.read) } : {}), ...(readTokens > 0 ? { readTokens } : {}) };
  if (model) d.speeds.add(speedKeys.pcKey(r.id, model), model, r.name, speed, 'answer');
  // Every round of the answer summed, as that PC measured them (an older one sends none); not kept with the speeds.
  const rounds = cleanRounds((raw as { rounds?: unknown }).rounds);
  return rounds ? { ...speed, rounds } : speed;
}

export async function workerPost(r: Remote, path: string, payload: unknown, signal?: AbortSignal): Promise<Response> {
  try {
    return await linkFetch(r, path, payload, signal);
  } catch (e) {
    if (signal?.aborted) throw new Error('Stopped.');
    if (relink(e) || tookIt(e)) throw e;
    throw new Error(`"${cardName(r)}" could not be reached at ${r.url} (${(e as Error).message}). Is TOMLIN running there with sharing on?`);
  }
}

/** Why one of a linked PC's shared models cannot answer for this PC now ('' when it can: loaded there or loadable). */
export function sharedWhy(r: Remote, h: Hello, model: string): string {
  const name = sharedName(r.id, model);
  if (backupsOnly(r.id)) return backupsOnlyWhy(cardName(r));
  if (clusterHeld(r.id)) return heldWhy(cardName(r));
  if (h.away) return `"${cardName(r)}" is being used by its owner for now (they pressed "I need to use the pc")`;
  if (!h.can.includes('models')) return `"${cardName(r)}" runs an older TOMLIN that cannot lend its models by name: update it there`;
  if (!h.models.some(x => x.id === model && x.kind === 'chat')) return `${name} is no longer on "${cardName(r)}"`;
  return '';
}

/** Whether a linked PC that answered no longer has the model (not: off, busy with its owner, older, or Backups only). */
export function sharedGone(r: Remote, h: Hello, model: string): boolean {
  return !backupsOnly(r.id) && !clusterHeld(r.id) && !h.away && h.can.includes('models') && !h.models.some(x => x.id === model && x.kind === 'chat');
}

/** A linked PC's shared model by name: as it last said, else as kept, else from its file name. */
export function sharedName(pc: string, model: string): string {
  return seen.get(pc)?.models.find(x => x.id === model)?.name
    ?? d.store.peek()?.remotes.find(x => x.id === pc)?.models?.find(x => x.id === model)?.name
    ?? model.split(/[\\/]/).pop()!.replace(/\.gguf$/i, '');
}

// ---- Pictures on a paired PC ----

/**
 * A linked PC that can draw now. A ref naming one of its shared picture models (`remote:<pc>:<model>`): that PC, when it
 * still lets this one use it (it loads there when asked). A ref naming only the PC, or (anyPc) any linked PC: one with a
 * picture model loaded. `why`: what was found wrong with the named ones, for the message when none can draw.
 */
export async function pictureDrawer(refs: string[], anyPc: boolean, why: string[] = []): Promise<{ r: Remote; h: Hello; model?: string } | null> {
  const s = await d.store.settings();
  const named = refs.map(brains.parseRef).flatMap(b => (b.kind === 'remote' ? s.remotes.filter(r => r.id === b.pc).map(r => ({ r, model: b.model })) : []));
  for (const { r, model } of named.length ? named : anyPc ? s.remotes.map(r => ({ r, model: undefined })) : []) {
    if (r.backupsOnly) {
      if (model || named.length) why.push(backupsOnlyWhy(cardName(r)));
      continue;
    }
    // A PC busy reading a large model from its disk can take longer than 3 s to answer (the Z820 loading a 28 GB model,
    // 27 Nov, was called off): asked once more, with longer to answer, before it is said to be off.
    // Only a PC that ran out of time is asked again; one that refused or is not there is off at once.
    let slow = false;
    const h = (await hello(r, 3000).catch(e => ((slow = !!(e as { timedOut?: boolean }).timedOut), null))) ?? (slow ? await hello(r, 20_000).catch(() => null) : null);
    if (!h) {
      why.push(`"${cardName(r)}" is off or not answering`);
      continue;
    }
    if (model) {
      const no = h.away ? `"${cardName(r)}" is being used by its owner for now`
        : !h.can.includes('draw-models') ? `"${cardName(r)}" runs an older TOMLIN that cannot lend its picture models: update it there`
        : !h.models.some(x => x.id === model && x.kind === 'image') ? `${sharedName(r.id, model)} is no longer on "${cardName(r)}"` : '';
      if (!no) return { r, h, model };
      why.push(no);
    } else if (h.can.includes('draw') && h.image?.model) return { r, h };
  }
  return null;
}

/**
 * Asks a linked PC to draw: a prompt and a style in, the picture back. With `model` (one it lets this PC use) it draws on
 * that, loading it first, and while it draws for someone else this waits and asks again every 3 s (up to 10 minutes or
 * Stop); without, it uses its own loaded model (or another of its own for the style).
 * With `rid` and a PC that keeps pictures (2.0.89 on), a connection lost part-way is collected again with the same id
 * (src/jobrun/pictureback.ts); `taken` then tells that PC it may forget the picture: call it once the picture is saved here.
 */
export async function drawOn(r: Remote, ask: { prompt: string; style: string | null; width?: number; height?: number; quality?: string; seed?: number; negative?: string; model?: string; queue?: boolean; rid?: string; keepMs?: number; refImages?: string[] }, progress: (p: Record<string, unknown>) => void, signal: AbortSignal): Promise<Drawn & { taken: () => Promise<void> }> {
  // keepMs: how long a cut stream is asked for again (this PC's own wait, not sent).
  const { rid: askedRid, keepMs, refImages, ...rest } = ask;
  const rid = askedRid && cleanRid(askedRid) && seen.get(r.id)?.can.includes('draw-outbox') ? askedRid : null;
  // Reference pictures go only to a PC that takes them (2.1.33 on): an older one would refuse the larger request.
  const refsGo = !!refImages?.length && !!seen.get(r.id)?.can.includes(DRAW_REFS_CAN);
  const refsLeft = !!refImages?.length && !refsGo;
  const body: Record<string, unknown> = { ...(rid ? { ...rest, rid } : rest), ...(refsGo ? { refImages } : {}) };
  // `line`: waits its turn in that node's line (src/nodeline.ts); an older node ignores it.
  Object.assign(body, { line: true });
  const once = async (): Promise<Response> => {
    const until = Date.now() + 10 * 60_000;
    let told = false;
    for (;;) {
      let res: Response;
      try {
        res = await linkFetch(r, '/worker/draw', body, signal);
      } catch (e) {
        if (signal.aborted) throw new Error('Stopped.');
        if (relink(e)) throw e;
        throw new Error(`"${cardName(r)}" could not be reached at ${r.url} (${(e as Error).message}).`);
      }
      if (res.ok || res.status !== 409 || !ask.model) return res;
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (data.busy !== true || Date.now() > until) throw new Error(`"${cardName(r)}": ${String(data.error ?? 'busy')}`);
      if (!told) progress({ text: data.lent === true ? `"${cardName(r)}": ${String(data.error ?? '').replace(/\.$/, '')}. This picture starts when it ends (or press Stop)` : `${sharedName(r.id, ask.model)} is drawing something else there. This picture starts when it is free (or press Stop)` });
      told = true;
      await sleep(3000);
      if (signal.aborted) throw new Error('Stopped.');
    }
  };
  // Stop here stops it there too (a closed connection alone no longer does, once it is kept).
  const stop = () => void workerPost(r, '/worker/stop', { rid }, AbortSignal.timeout(5000)).catch(() => undefined);
  if (rid) signal.addEventListener('abort', stop, { once: true });
  const taken = () => (rid ? workerPost(r, '/worker/taken', { rids: [rid] }, AbortSignal.timeout(5000)).then(() => undefined, () => undefined) : Promise.resolve());
  try {
    const got = await collectPicture({ name: cardName(r), logName: pcLog(r), rid, ask: once, progress, signal, cutWords: m => nodestaff.cutWords(cardName(r), m), ...(keepMs ? { giveUpMs: keepMs } : {}) });
    const left = refsLeft ? 'drew it without the reference pictures: it runs an older TOMLIN (update it to send them)' : '';
    return { ...got, ...(left ? { note: [got.note, left].filter(Boolean).join('; ') } : {}), taken };
  } catch (e) {
    // A fault that PC said has been read: it need not keep it (asking again would only bring the old fault back).
    if (saidOf(e)) void taken();
    throw e;
  } finally {
    signal.removeEventListener('abort', stop);
  }
}

/**
 * Reads a linked PC's own log of the work it did for this PC, per project, and takes it as the final tally for that PC
 * (src/meter.ts). False when it did not answer, or keeps no log (before 2.0.40).
 */
export async function syncUsage(r: Remote, ms = 4000): Promise<boolean> {
  try {
    const res = await linkFetch(r, '/worker/usage', {}, AbortSignal.timeout(ms));
    if (!res.ok) return false;
    const data = (await res.json().catch(() => ({}))) as { rows?: unknown };
    const rows = (Array.isArray(data.rows) ? data.rows : []).flatMap((x: Record<string, unknown>) => (typeof x?.project === 'string' && /^[\w-]{0,40}$/.test(x.project) ? [{ project: x.project, tally: cleanTally(x.tally), last: String(x.last ?? '') }] : []));
    d.usageTake(r.id, rows);
    return true;
  } catch {
    return false;
  }
}

/** Each paired worker PC, asked whether it is there and what model it has loaded. */
/** Linked PCs whose saved link can work, and those linked before links were encrypted (they need linking again). */
export async function linkCount(): Promise<{ working: number; broken: string[] }> {
  const s = await d.store.settings();
  return { working: s.remotes.filter(r => link.keysOf(r.key)).length, broken: s.remotes.filter(r => !link.keysOf(r.key)).map(r => r.name) };
}

/**
 * A linked PC ahead of this one (a newer version, or the same with other files): whether Update this PC from it can take
 * its TOMLIN here (why '' ), or why not; null when it is not ahead. other: the same version with other files.
 */
export function pullOf(h: Pick<Hello, 'name' | 'version' | 'build' | 'away' | 'can' | 'allow'>, name = h.name) {
  const why = update.pullWhy({ name, ok: true, version: h.version, build: h.build, away: h.away, can: h.can ?? [], allowGive: h.allow?.give === true }, d.version, d.build(), d.update.restarts);
  return why === null ? null : { why, mine: d.version, build: update.shortBuild(d.build()), other: !update.newer(h.version, d.version) };
}

/** A hello answered within this long counts as what the PC says now, for a list drawn without asking (`known`). */
export const KNOWN_MS = 5 * 60_000;
/** The hellos on their way now, by PC: two lists asked at once (Hire staff's PCs and its models) share one asking. */
const asking = new Map<string, Promise<Hello>>();
/** When each PC last failed to answer a hello asked here (it is off, or not answering). */
const missed = new Map<string, number>();
/** Whether a linked PC missed the last hello asked of it (after the last it answered): it is off, or not answering now. */
export const missedLast = (id: string) => (missed.get(id) ?? 0) > (seen.get(id)?.at ?? 0);
/**
 * A linked PC's hello asked again now, in the background (shared with one already on its way, never waited for): after
 * something this PC did there changed what it has loaded or is doing (an answer begun or ended, a model loaded, an app's
 * job ended), so GET /app/v1/pcs and /models do not read what it said up to a minute before for its next ask (F3).
 */
export function helloSoon(r: Remote): void {
  void helloShared(r).catch(() => undefined);
}

function helloShared(r: Remote): Promise<Hello> {
  const now = asking.get(r.id);
  if (now) return now;
  const p = hello(r, 3000).then(h => {
    missed.delete(r.id);
    slowAt.delete(r.id);
    return h;
  }, (e: unknown) => {
    // Out of time is not "off": hello() has asked again with more time, which decides.
    if (!timedOut(e)) missed.set(r.id, Date.now());
    throw e;
  }).finally(() => asking.delete(r.id));
  asking.set(r.id, p);
  return p;
}

const timedOut = (e: unknown) => (e as { timedOut?: boolean } | null)?.timedOut === true;
/** A check with this long, after a 3 s one ran out of time: a PC that answers within it is on, only slow. */
export const SLOW_MS = 30_000;
const slowAsking = new Map<string, Promise<void>>();
/** When each PC last answered only the longer check (shown as "slow to answer" until it answers in time again). */
const slowAt = new Map<string, number>();
/**
 * After a 3 s hello ran out of time: one more with 30 s, in the background. Answered: the PC is on (what it said is
 * kept, marked slow). Not answered then either: it is off, and what it said before no longer counts.
 */
function checkSlow(r: Remote): void {
  if (slowAsking.has(r.id)) return;
  const p = hello(r, SLOW_MS).then(() => {
    missed.delete(r.id);
    slowAt.set(r.id, Date.now());
  }, () => {
    seen.delete(r.id);
    slowAt.delete(r.id);
    missed.set(r.id, Date.now());
  }).finally(() => slowAsking.delete(r.id));
  slowAsking.set(r.id, p);
}
/** Whether a PC is on but slow now: it last answered only the longer check, or is being asked with it now. */
export const isSlow = (id: string) => slowAsking.has(id) || slowAt.has(id);

/**
 * Each linked PC as it is now: asked (a hello each, 3 s at most for one that is off). `known`: from what each said last
 * instead, at once, for a page drawn first and again once they are asked: a PC that did not answer last time is off,
 * one not heard from lately is "asking" (and is asked now, in the background).
 */
export async function remoteStatus(o: { known?: boolean } = {}) {
  const s = await d.store.settings();
  return sameBoxOff(await Promise.all(s.remotes.map(async r => {
    try {
      const was = o.known ? seen.get(r.id) : undefined;
      if (o.known && (!was || Date.now() - was.at > KNOWN_MS)) {
        void helloShared(r).catch(() => undefined);
        const off = (missed.get(r.id) ?? 0) > (was?.at ?? 0);
        throw Object.assign(new Error(off ? `"${cardName(r)}" did not answer` : `"${cardName(r)}" has not answered yet`), { asking: !off });
      }
      let h: Hello & { at?: number };
      try {
        h = was ?? await helloShared(r);
      } catch (e) {
        // Out of time but it answered before (and a check with more time is under way): on, as it said last, and slow.
        // Never answered yet: "asking", not off, until that longer check says. Once it has said (no answer in 30 s either:
        // missed), off, as the known read says (W6: Hire staff showed every off PC as "Asking it…" for good).
        const last = seen.get(r.id);
        if (!timedOut(e)) throw e;
        if (!last && missed.has(r.id)) throw new Error(`"${cardName(r)}" did not answer`);
        if (!last) throw Object.assign(new Error(`"${cardName(r)}" is slow to answer: asked again with more time`), { asking: true });
        h = last;
      }
      const slow = isSlow(r.id);
      const behind = update.updateWhy({ name: r.name, ok: true, version: h.version, build: h.build, away: h.away, can: h.can, restarts: h.restarts, allowUpdate: h.allow?.update === true, usb: h.usb === true }, d.version, d.build());
      // build: the 7 characters shown beside its version ('' from an older TOMLIN); update.other: the same version with
      // different files, and update.build this PC's, for "Runs 2.0.48 but different files from this PC (build x there, y here)".
      return { id: r.id, name: r.name, url: r.url, ok: true, slow, role: r.role, expires: h.guest?.expires ?? r.expires ?? null, caps: h.guest?.caps ?? null, line: h.line ?? null, model: h.model, ctx: h.ctx, version: h.version, build: update.shortBuild(h.build), memory: h.memory, usb: h.usb === true, melody: h.melody ?? null, can: h.can, image: h.image, away: h.away, awayUntil: h.awayUntil ?? null, models: h.models?.map(m => (m.kind === 'image' ? m : { ...m, write: d.speeds.expect(speedKeys.pcKey(r.id, m.name)) ?? d.speeds.expect(speedKeys.pcKey(r.id, m.id.replace(/\.gguf$/i, ''))) ?? undefined })), allow: h.allow, disk: h.disk, drives: h.drives, modelsDrive: h.modelsDrive, modelDrives: h.modelDrives ?? {}, modelsRoom: h.modelsRoom ?? null, cpu: h.cpu ?? null, memModels: h.memModels ?? null, gpu: h.gpu ?? null, runner: h.runner, held: h.held, backupsOnly: r.backupsOnly === true, noBorrow: r.noBorrow === true, plainOk: h.plainLinks === true, plainNow: plainNow.has(r.id), inCluster: isMember(d.store.peek()?.cluster, r.id), heldByCluster: clusterHeld(r.id), update: behind === null ? null : { why: behind, mine: d.version, build: update.shortBuild(d.build()), other: update.standing(h, d.version, d.build()) === 'other' }, pull: pullOf(h, r.name), loadWord: loadingWords(h.loading), api: !!h.computing || !!h.gpuComputing, clock: clock.clockCard(r.name, link.clockGapOf(r.url), h.clock ?? null, clock.clockTries.get(r.id)) };
    } catch (e) {
      return { id: r.id, name: r.name, url: r.url, ok: false, role: r.role, expires: r.expires ?? null, passEnd: r.passEnd ?? null, canAsk: r.passEnd?.canAsk === true && !r.askOut, ask: r.askOut ? { state: 'waiting', at: r.askOut.at, reason: '', held: true } : r.passEnd?.ask ?? null, backupsOnly: r.backupsOnly === true, noBorrow: r.noBorrow === true, inCluster: isMember(d.store.peek()?.cluster, r.id), heldByCluster: clusterHeld(r.id), seenAt: seen.get(r.id)?.at ?? null, error: (e as Error).message, relink: relink(e), answered: (e as { answered?: boolean }).answered === true, asking: (e as { asking?: boolean }).asking === true };
    }
  })), id => {
    const r = s.remotes.find(x => x.id === id);
    return { mac: r?.mac, computer: brains.cleanComputer((seen.get(id)?.memory as { computer?: unknown } | null | undefined)?.computer) || r?.computer };
  });
}

/**
 * One box, two systems (Windows with its own TOMLIN, and a Bootable USB stick) at one address, or with one network card
 * (`markOf`, as saved for each link; L41): while one of them answers, the other is off, as a PC that is switched off is,
 * not refused or "not linked any more" (`sameBox`: the name that answers there now). Only links of one kind are
 * compared (a guest link is never one of your own PCs).
 * It is the same box only by its marks: the same network card, or the same address and the same computer name (an
 * old link of that PC). Then each carries the other's id (`sameBoxId`, `sameBoxAlsoIds`, the one that answers naming
 * the others in `sameBoxAlso`), and the pages fold the off one into it (public/lib/pcwords.js foldTwins; UI walk
 * P1-1). The same address alone is not the same box: the router may have given an HP 800 that is off the address the
 * Z820 has now, and the HP 800 keeps its own row and name ("its address now answers as "Z820""; UI walk round 2, P2-B).
 */
export function sameBoxOff<T extends { id: string; name: string; url: string; ok: boolean; role?: string }>(rows: T[], markOf: (id: string) => string | { mac?: string; computer?: string } | undefined = () => undefined): (T | (T & { error: string; answered: false; relink: false; asking: false; sameBox: string; sameBoxId?: string }) | (T & { sameBoxAlso: string[]; sameBoxAlsoIds: string[] }))[] {
  const marks = (id: string) => {
    const m = markOf(id);
    return typeof m === 'string' || m === undefined ? { mac: (m ?? '').toLowerCase(), computer: '' } : { mac: (m.mac ?? '').toLowerCase(), computer: (m.computer ?? '').trim().toLowerCase() };
  };
  const sameKind = (a: T, b: T) => (a.role ?? '') === (b.role ?? '');
  const sameUrl = (a: T, b: T) => a.url === b.url;
  const sameCard = (a: T, b: T) => marks(a.id).mac !== '' && marks(a.id).mac === marks(b.id).mac;
  const sameName = (a: T, b: T) => marks(a.id).computer !== '' && marks(a.id).computer === marks(b.id).computer;
  /** Truly one box: its network card, or its address and its computer name. */
  const oneBox = (a: T, b: T) => sameCard(a, b) || (sameUrl(a, b) && sameName(a, b));
  return rows.map(p => {
    const near = (x: T) => x.id !== p.id && sameKind(p, x) && (sameUrl(p, x) || sameCard(p, x));
    const on = p.ok ? undefined : rows.find(x => x.ok && near(x) && oneBox(p, x)) ?? rows.find(x => x.ok && near(x));
    if (on && oneBox(p, on)) return { ...p, error: `"${p.name}" is off: "${on.name}" runs on that PC now (another system ${sameCard(p, on) ? 'with the same network card' : 'at the same address'}).`, answered: false as const, relink: false as const, asking: false as const, sameBox: on.name, sameBoxId: on.id };
    if (on) return { ...p, error: `"${p.name}" is off: its address now answers as "${on.name}" (another PC or system there now).`, answered: false as const, relink: false as const, asking: false as const, sameBox: on.name };
    const also = p.ok ? rows.filter(x => !x.ok && near(x) && oneBox(p, x)) : [];
    return also.length ? { ...p, sameBoxAlso: also.map(x => x.name), sameBoxAlsoIds: also.map(x => x.id) } : p;
  });
}

/** What a paired PC said last, without asking again (null when it has not been asked yet). */
export const lastHello = (id: string) => seen.get(id) ?? null;

/**
 * How long what a linked PC said is used again before an answer, in place of asking it afresh (review C9): /worker/run
 * loads the model or refuses itself, so a hello this new cannot give a wrong answer. Longer, and its busy and away
 * states would be stale.
 */
export const HELLO_FRESH_MS = 5000;

/** What a linked PC said under HELLO_FRESH_MS ago, or null (then it is asked). */
export function freshHello(id: string, now = Date.now()): (Hello & { at: number }) | null {
  const h = seen.get(id);
  return h && now >= h.at && now - h.at < HELLO_FRESH_MS ? h : null;
}

/**
 * A paired PC's meters now, for the top bar while a chat with someone on it is open: 'on' with the figures, 'old' when
 * its TOMLIN is from before meters were shared, 'off' when it does not answer in 2.5 s, 'gone' when it is not linked.
 * `loaded`: what that PC itself says is loaded there (src/nodestaff.ts loadedThere), null when it is not known.
 * `chatModel`: the model the open chat uses there (its id on that PC, '' for none): the only one the asking keeps
 * loaded there. `chosen`: that model's name (null for none): the hire's choice, loaded or not.
 */
export async function nodeStats(pc: string, chatModel = ''): Promise<{ state: 'on'; stats: nodestaff.NodeStats; name: string; loaded: nodestaff.LoadedThere | null; chosen: string | null } | { state: 'old' | 'off' | 'gone'; name: string; loaded: nodestaff.LoadedThere | null; chosen: string | null }> {
  const r = (await d.store.settings()).remotes.find(x => x.id === pc);
  if (!r) return { state: 'gone', name: '', loaded: null, chosen: null };
  const h = seen.get(pc);
  const chosen = chatModel ? (h?.models?.find(m => m.id === chatModel)?.name ?? chatModel) : null;
  try {
    const res = await linkFetch(r, '/worker/stats', { model: chatModel }, AbortSignal.timeout(2500));
    if (res.status === 404) return { state: 'old', name: givenNames.get(r.id) || r.name, loaded: nodestaff.loadedThere(null, h, Date.now()), chosen };
    const raw = res.ok ? await res.json().catch(() => null) : null;
    const stats = nodestaff.cleanStats(raw);
    return stats ? { state: 'on', stats, name: givenNames.get(r.id) || r.name, loaded: nodestaff.loadedThere(raw, h, Date.now()), chosen } : { state: 'off', name: givenNames.get(r.id) || r.name, loaded: null, chosen };
  } catch {
    return { state: 'off', name: givenNames.get(r.id) || r.name, loaded: null, chosen };
  }
}

/**
 * A linked PC's log, its last `lines` lines: today's, or `ask.day` (one of the 7 days it keeps), only the lines holding
 * `ask.find` when given. 'on' with them, 'old' when its TOMLIN is from before the door, 'off' when it does not answer in
 * 10 s, 'gone' when it is not linked. Its lines are its own words: kept as text, trimmed. A TOMLIN from before days and
 * search sends today's lines whatever was asked: `todayOnly` says so, and the search is then done here on what came.
 */
export async function nodeLog(pc: string, lines = 300, ask: { day?: string; find?: string } = {}): Promise<{ state: 'on'; name: string; day: string; lines: string[]; days: string[]; todayOnly?: true } | { state: 'old' | 'off' | 'gone'; name: string; error?: string }> {
  const r = (await d.store.settings()).remotes.find(x => x.id === pc || x.name.toLowerCase() === pc.toLowerCase());
  if (!r) return { state: 'gone', name: '' };
  const day = /^\d{4}-\d{2}-\d{2}$/.test(ask.day ?? '') ? ask.day! : '';
  const find = cleanLogFind(ask.find);
  try {
    const res = await linkFetch(r, '/worker/log', { lines, ...(day ? { day } : {}), ...(find ? { find } : {}) }, AbortSignal.timeout(10_000));
    if (res.status === 404) return { state: 'old', name: r.name };
    return { name: r.name, ...logAnswer(res.status, await res.json().catch(() => null), { day, find }) };
  } catch (e) {
    return { state: 'off', name: r.name, error: (e as Error).message };
  }
}

/** A hire's linked PC keeps an answer when the connection is lost (src/outbox.ts): it said so in its last hello (2.0.38 on). */
export const canKeep = (ref: string) => {
  const x = brains.parseRef(ref);
  return x.kind === 'remote' && !!seen.get(x.pc)?.can.includes('outbox');
};

/** A hire's linked PC can run the web tools for an answer (Web on): it said so in its last hello (2.0.58 on). */
export const canWeb = (ref: string) => {
  const x = brains.parseRef(ref);
  return x.kind === 'remote' && !!seen.get(x.pc)?.can.includes('web');
};

/** A hire's linked PC can call this PC's tools for an answer (files, web, research ...): it said so in its last hello (2.0.82 on). */
export const canTools = (ref: string) => {
  const x = brains.parseRef(ref);
  return x.kind === 'remote' && !!seen.get(x.pc)?.can.includes('tooltalk');
};

/** A hire's linked PC grows an MCP answer's rounds there and says when they ran out (ROUNDS_CAN): it said so in its last hello. */
export const canGrow = (ref: string) => {
  const x = brains.parseRef(ref);
  return x.kind === 'remote' && !!seen.get(x.pc)?.can.includes(ROUNDS_CAN);
};

/** A hire's linked PC can think first when asked (Think): it said so in its last hello (2.0.31 on). */
export const canThink = (ref: string) => {
  const x = brains.parseRef(ref);
  return x.kind === 'remote' && !!seen.get(x.pc)?.can.includes('think');
};

export function startLinks(): void {
  // The main PC asks each linked PC once a minute, so "I need to log off for now" is told even with no page open.
  // Each answer (or not) is that PC's uptime check (src/meter.ts Uptime).
  // Each answer (or not) is that PC's uptime check; one that keeps a log of its work for this PC is read too.
  setInterval(() => void d.store.settings().then(s => Promise.all(s.remotes.map(r => hello(r, 3000).then(h => {
    d.uptimeMark(r.id, true);
    if (h.can.includes('usage')) return syncUsage(r);
  }, () => {
    d.uptimeMark(r.id, false);
    if (r.askOut && r.passEnd?.state === 'expired') void sendPassAsk(r, r.askOut.text).catch(() => undefined);
  })))).catch(() => undefined), 60_000).unref();
}

/** A hello's model drives ("chat:<id>" -> "D:"), kept only when each is a plain drive letter; {} from an older TOMLIN. */
function cleanModelDrives(x: unknown): Record<string, string> {
  if (!x || typeof x !== 'object') return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(x as Record<string, unknown>).slice(0, 2000)) {
    if (/^(chat|image):.{1,300}$/.test(k) && typeof v === 'string' && /^[A-Za-z]:$/.test(v)) out[k] = v.toUpperCase();
  }
  return out;
}

/** A hello's other drives per model: model keys as modelDrives, each a short list of drive letters (at most 26). */
export function cleanCopyDrives(x: unknown): Record<string, string[]> {
  if (!x || typeof x !== 'object') return {};
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(x as Record<string, unknown>).slice(0, 2000)) {
    if (!/^(chat|image):.{1,300}$/.test(k) || !Array.isArray(v)) continue;
    const drives = [...new Set(v.filter((y): y is string => typeof y === 'string' && /^[A-Za-z]:$/.test(y)).map(y => y.toUpperCase()))].slice(0, 26);
    if (drives.length) out[k] = drives;
  }
  return out;
}

/** A hello's move between that PC's drives: numbers and short words only; null when absent or not that shape. */
function cleanDriveMove(x: unknown): import('../jobrun.ts').DriveMove | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  const n = (v: unknown) => (Number.isFinite(v) && (v as number) >= 0 ? (v as number) : 0);
  const t = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');
  const skipped = Array.isArray(o.skipped) ? o.skipped.slice(0, 10).map(y => ({ name: t((y as Record<string, unknown>)?.name, 200), why: t((y as Record<string, unknown>)?.why, 300) })) : [];
  const id = t(o.id, 80);
  return { state: t(o.state, 20), to: t(o.to, 300), got: n(o.got), bytes: n(o.bytes), moved: n(o.moved), now: t(o.now, 200), said: t(o.said, 600), skipped, ...(id ? { id } : {}) };
}
