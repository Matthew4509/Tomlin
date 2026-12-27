// Copies between linked PCs (src/carry.ts), this PC's side: models both ways, restore points, and updates pushed.
import { backupAsk } from '../backupask.ts';
import type { Store } from '../store.ts';
import { createHash } from 'node:crypto';
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import * as git from '../gitstore.ts';
import * as share from '../share.ts';
import * as link from '../link.ts';
import * as carry from '../carry.ts';
import * as modelcopies from '../modelcopies.ts';
import { assignedTo, staffLines, type Assigned } from '../assigned.ts';
import * as update from '../update.ts';
import { HELD_KNOWN } from '../poweroff.ts';
import * as stickupdate from '../stickupdate.ts';
import * as hostpin from '../hostpin.ts';
import { PERM_CAN, PERM_DOOR } from '../permset.ts';
import * as guestpass from '../guestpass.ts';
import * as runnerpush from '../runnerpush.ts';
import * as runset from '../runset.ts';
import { CONTEXT_SIZES, WEB_CTX, webCtxFarWords, webCtxFarWhy } from '../webctx.ts';
import * as brains from '../brains.ts';
import { VIDEO_MODELS, shortVideoName } from '../videomodels.ts';
import * as pb from '../projectbackup.ts';
import { broughtBackWhy, recordBrought, recordSent } from '../keep.ts';
import { cleanPin, hashSecret } from '../lock.ts';
import { cleanBackupName, NUDGE_CHECKS } from '../owner.ts';
import type { Remote } from '../store.ts';
import { d, sleep } from './shared.ts';
import { asksTo, clusterHeld, freshHello, hello, helloHooks, lastHello, onHomeNetwork, remoteStatus, workerPost } from './links.ts';
import * as stick from '../stickmodel.ts';
import { computeNow } from '../compute.ts';
import { checkPublished, publishedSentence, shippedHashes, withRecorded, type HashIndex } from '../hfhashes.ts';
import { gpuNow } from '../gpu.ts';
import * as ub from '../updatebusy.ts';
import { keyIdHeld, keyUsable, ownPinTaken, pinTyped } from './hostpins.ts';
import { pullHere } from './node.ts';
import type { Hello } from '../jobrun.ts';
import { pictureStreamWhy, streamRoomWhy, streamWhy, whereOf } from '../memmodels.ts';
import { cacheBytes, modelShape } from '../gguf.ts';
import * as linux from '../linuxupdate.ts';
import { NVFIX_CAN } from '../nvfix.ts';
import { log } from '../log.ts';
import { failNote, logCheck, rangesOf, timed, type How } from './streamlog.ts';
import { setStreams } from './pcsnap.ts';
import { failedName } from '../failedcopies.ts';
import { labelOf } from './maxhost.ts';
import { cardName, pcLog, pcLogId } from '../pclog.ts';
import { carried, cleanKept, followFetch, isOff, keptDue, neverSent, plainAsk, unreached, type CarriedKind, type CarriedMeta, type KeptAsk } from './comeback.ts';

// ---- Copies between linked PCs (src/carry.ts): this PC's side ----

/** How this PC talks to a linked PC for copies: sealed requests, a piece of a file each way as sealed bytes. */
/** `once`: no second try when the network drops (a call that may already have run there, such as an MCP tool call). */
export function wireFor(r: Remote, o: { once?: boolean } = {}): carry.Wire {
  const keys = link.keysOf(r.key);
  // Two linked PCs with one name are told apart in what is said and logged (src/brains.ts pcLabels).
  const label = labelOf(r);
  if (!keys) throw new Error(`"${label}" was linked before links were encrypted. Link it again: Settings, Add another PC, Find PCs on my network, then its setup code.`);
  const said = async (res: Response, id: string): Promise<Record<string, unknown>> => {
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const v = (typeof data.box === 'string' ? link.openAnswer(keys, id, 0, data.box) : data) as Record<string, unknown>;
    return v && typeof v === 'object' ? v : {};
  };
  // The last request ids of this wire, for the log when a piece is refused as sealed wrongly (2 Dec 2026).
  const ids: string[] = [];
  const call = async (path: string, body: Record<string, unknown>, piece?: Buffer) => {
    const headers: Record<string, string> = { authorization: `Link ${share.hashToken(r.token)}` };
    // A piece is 16 MB: 5 minutes is 55 KB a second, slower than any home network that works.
    let tries = 0;
    await onHomeNetwork(r);
    // Inside a transfer, its Stop ends the request at once (and its answer, still coming), and no try follows.
    const stop = carry.transferStop.getStore();
    for (;;) {
      if (stop?.aborted) throw new Error('Stopped.');
      // Sealed afresh for each try: the node takes each sealed request once, so a resend of the same one is refused.
      const req = link.sealRequest(keys, path, body, link.nodeNow(r.url));
      const id = link.requestId(req.box);
      ids.push(id);
      if (ids.length > 8) ids.shift();
      // A piece sent: the request rides in a header and the piece, sealed, is the body, with its length and CRC
      // sealed beside it (link.PIECE_SUM) so the node can say why a piece that does not open failed.
      const sealed = piece ? sealChecked(keys, piece, `piece|${id}`) : null;
      const sum = sealed ? link.pieceSum(sealed) : null;
      const init: RequestInit = sealed && sum
        ? { method: 'POST', headers: { ...headers, 'x-link': req.box, [link.PIECE_SUM]: link.sealPieceSum(keys, id, sum), 'content-type': 'application/octet-stream' }, body: new Uint8Array(sealed) }
        : { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(req) };
      try {
        const res = await fetch(`${r.url}${path}`, { ...init, signal: stop ? AbortSignal.any([stop, AbortSignal.timeout(300_000)]) : AbortSignal.timeout(300_000) });
        link.noteClock(r.url, res.headers.get('date'));
        return { res, id, sealed, sum };
      } catch (e) {
        if (stop?.aborted) throw new Error('Stopped.');
        // The network dropped for a moment: twice more, a few seconds apart, before it counts.
        // `unreached`: the link was lost, not refused, so what was asked may wait for that PC to come back (src/jobrun/comeback.ts).
        // Asked once only (`once`: a delete): still tried again when it never left this PC (that PC refused the connection
        // or is not on the network), since nothing can then happen twice there (round 2 F8). Such a fault says off.
        const off = neverSent(e);
        if (++tries > (o.once && !off ? 0 : 2)) throw Object.assign(new Error(`"${label}" could not be reached at ${r.url} (${(e as Error).message}). Press it again to carry on from where it stopped.`), { unreached: true, ...(off ? { off: true } : {}) });
        await sleep(3000);
      }
    }
  };
  // The node's status and its own words ride along, for a door that passes them on (runSetOn).
  const fault = (v: Record<string, unknown>, status: number) => Object.assign(new Error(`"${label}": ${String(v.error ?? `it answered ${status}`)}`), { status, said: String(v.error ?? ''), data: v });
  return {
    async ask(path, body) {
      const { res, id } = await call(path, body);
      const v = await said(res, id);
      if (!res.ok) throw fault(v, res.status);
      return v;
    },
    async getPiece(path, body) {
      const { res, id } = await call(path, body);
      if (!res.ok || !(res.headers.get('content-type') ?? '').startsWith('application/octet-stream')) throw fault(await said(res, id), res.status);
      // That PC went off while its piece was still coming: the link was lost, as when it does not answer at all.
      const sealed = await res.arrayBuffer().catch(e => {
        if (carry.transferStop.getStore()?.aborted) throw new Error('Stopped.');
        throw Object.assign(new Error(`"${label}" stopped answering part way through a piece (${(e as Error).message}). Press it again to carry on from where it stopped.`), { unreached: true });
      });
      const piece = link.openBytes(link.toHost(keys), Buffer.from(sealed), `piece|${id}`);
      if (!piece) throw new Error(`a piece from "${label}" could not be opened (changed on the way), so it was refused. Press it again to carry on.`);
      return piece;
    },
    async putPiece(path, body, piece) {
      // A piece the node says came cut short, changed between the PCs, or sealed wrongly is sealed afresh and sent again,
      // twice at most, a short wait apart. A node from before it says no why: refused at once, as before.
      for (let again = 0; ; again++) {
        if (again) await sleep(pieceWaits.ms[Math.min(again, pieceWaits.ms.length) - 1] ?? 0);
        if (carry.transferStop.getStore()?.aborted) throw new Error('Stopped.');
        const { res, id, sealed, sum } = await call(path, body, piece);
        const v = await said(res, id);
        // Out of place (a piece that crossed twice after a dropped answer): it says where it is, and the copy carries on from there.
        if (res.status === 409 && typeof v.at === 'number') {
          sealRefusedInRow.delete(r.id);
          return v;
        }
        if (res.ok) {
          sealRefusedInRow.delete(r.id);
          return v;
        }
        const why = res.status === 400 && (v.why === 'short' || v.why === 'wire' || v.why === 'seal') ? v.why : null;
        if (why) pieceRefused(r, keys, { why, said: v, sum, sealed, id, ids, again });
        if (why && again < 2) continue;
        throw fault(v, res.status);
      }
    },
  };
}

/** The waits before a refused piece is sent again (first, second); tests shorten them. */
export const pieceWaits = { ms: [1000, 3000] };

/** Seals pieces sent to a linked PC; tests swap it to spoil a seal. */
export const pieceSealer = { seal: (key: Buffer, plain: Buffer, aad: string): Buffer => link.sealBytes(key, plain, aad) };

/**
 * A piece sealed for a linked PC, checked to open here with the same key before it goes: a seal that does not open
 * here is made again (twice at most). Never opening means this PC's memory or processor spoils what it seals.
 */
export function sealChecked(keys: Buffer, piece: Buffer, aad: string): Buffer {
  const key = link.toNode(keys);
  for (let k = 0; k < 3; k++) {
    const sealed = pieceSealer.seal(key, piece, aad);
    const back = link.openBytes(key, sealed, aad);
    if (back && back.equals(piece)) return sealed;
    log.warn('link', `A piece sealed here did not open here with the same key (try ${k + 1}): sealed again.`);
  }
  throw new Error("A piece of the file could not be sealed so that it opens again on this PC. This PC's memory or processor may be faulty: run a memory test on it.");
}

/** Pieces refused as sealed wrongly in a row, by linked PC (across presses: the 1 Dec fault lasted press after press). */
const sealRefusedInRow = new Map<string, number>();

/**
 * A piece the node refused, said in the log with what was sent and what it read (2 Dec 2026: on 1 Dec neither PC said
 * anything). Refused as sealed wrongly twice in a row, this PC's own state is said too, so the next time shows what
 * differs: the fetch dispatcher, the clock offset to that PC, a short fingerprint of the link's keys (never the keys),
 * whether the piece opens here with the same key, and the last request ids.
 */
function pieceRefused(r: Remote, keys: Buffer, o: { why: link.PieceWhy; said: Record<string, unknown>; sum: link.PieceSum | null; sealed: Buffer | null; id: string; ids: string[]; again: number }): void {
  const got = (o.said.got && typeof o.said.got === 'object' ? o.said.got : {}) as { len?: unknown; crc?: unknown };
  log.warn('link', `A piece sent to ${pcLog(r)} was refused as ${o.why} (try ${o.again + 1}): sent ${o.sum?.len ?? '?'} bytes, crc ${o.sum?.crc ?? '?'}; it read ${String(got.len ?? '?')} bytes, crc ${String(got.crc ?? '?')}; request ${o.id}.`);
  if (o.why !== 'seal') {
    sealRefusedInRow.delete(r.id);
    return;
  }
  // Counted by piece, not by try: the tries of one piece are one refusal in the row.
  if (o.again) return;
  const n = (sealRefusedInRow.get(r.id) ?? 0) + 1;
  sealRefusedInRow.set(r.id, n);
  if (n < 2) return;
  const dispatcher = (globalThis as unknown as Record<symbol, { constructor?: { name?: string } } | undefined>)[Symbol.for('undici.globalDispatcher.1')];
  const opensHere = o.sealed ? (link.openBytes(link.toNode(keys), o.sealed, `piece|${o.id}`) ? 'yes' : 'no') : 'not kept';
  const crcNow = o.sealed ? link.pieceSum(o.sealed).crc : '?';
  const fingerprint = createHash('sha256').update(keys).digest('hex').slice(0, 12);
  log.warn('link', `Pieces to ${pcLog(r)} were refused as sealed wrongly ${n} times in a row. This PC's state: fetch dispatcher ${dispatcher?.constructor?.name ?? 'none'}, fetch ${globalThis.fetch.name || 'unnamed'}, clock offset to it ${link.nodeNow(r.url) - Date.now()} ms, keys fingerprint ${fingerprint} (${keys.length} bytes, sending key ${link.toNode(keys).length} bytes), the piece opens here with the same key: ${opensHere}, its crc now ${crcNow} (sent ${o.sum?.crc ?? '?'}), last request ids ${o.ids.join(' ')}.`);
}

/** Forgets the pieces refused in a row (tests). */
export const forgetSealRefused = () => sealRefusedInRow.clear();

/** The transfers with linked PCs; a failure is logged with the PC as its card names it and its mode (src/pclog.ts). */
export const transfers = new carry.Transfers((pc, name) => pcLogId(pc, name));
// What this PC streams now, for the picture of it in a check's log line (src/jobrun/pcsnap.ts).
setStreams(() => transfers.view());

// ---- Asks carried on when their PC went off and came back, or this PC started again (src/jobrun/comeback.ts) ----

/** What one of the carried doors would start now, or why it cannot (as the door answers it). `keep: false`: not carried on. */
type Plan = { status: number; body: { error: string } } | { meta: CarriedMeta; run: carry.TransferRun; keep?: boolean };
const PLANS: Record<CarriedKind, (b: Record<string, unknown>, again?: boolean) => Promise<Plan>> = { copy: b => copyPlan(b), send: b => sendPlan(b), move: b => movePlan(b), fetch: (b, again) => fetchPlan(b, again), runner: b => runnerPlan(b) };

/** The asks still going (data folder): read when this PC starts, so they are picked up again. */
const KEPT_FILE = 'asks-carried.json';
const keptChange = (change: (now: KeptAsk[]) => KeptAsk[]) => d.store.updateJson<unknown>(KEPT_FILE, [], now => change(cleanKept(now))).then(() => undefined, e => log.warn('transfer', `the list of asks to carry on could not be saved: ${(e as Error).message}`));
let keptN = 0;

/** Whether a linked PC answers its hello now; 'gone' when it is not linked any more. */
async function answersNow(pc: string, signal: AbortSignal): Promise<boolean | 'gone'> {
  const r = (await d.store.settings()).remotes.find(x => x.id === pc);
  if (!r) return 'gone';
  return hello(r, 4000, signal).then(() => true, () => false);
}

/**
 * The run of a kept ask: written to the file while it goes (taken out when it ends: done, failed, stopped or given up),
 * and carried on when its PC went off and came back. `run` null: picked up after a restart of this PC.
 */
function keptRun(ask: KeptAsk, run: carry.TransferRun | null): carry.TransferRun {
  const go = carried({
    pcName: ask.pcName,
    run,
    ...(run ? {} : { since: ask.at }),
    answers: signal => answersNow(ask.pc, signal),
    again: async () => {
      const p = await PLANS[ask.kind](ask.b, true);
      return 'status' in p ? p.body.error : p.run;
    },
  });
  return async (progress, signal) => {
    if (run) await keptChange(now => [...now.filter(x => x.id !== ask.id), ask]);
    try {
      return await go(progress, signal);
    } finally {
      await keptChange(now => now.filter(x => x.id !== ask.id));
    }
  };
}

/** One of the carried doors: its plan is started as a transfer, kept so it is carried on. */
async function begin(kind: CarriedKind, b: Record<string, unknown>) {
  const plan = await PLANS[kind](b);
  if ('status' in plan) return plan;
  const ask: KeptAsk = { id: `k${Date.now().toString(36)}${++keptN}`, kind, what: plan.meta.what, pc: plan.meta.pc, pcName: plan.meta.pcName, b: plainAsk(b), at: Date.now() };
  const t = transfers.start(plan.meta, plan.keep === false ? plan.run : keptRun(ask, plan.run));
  return 'error' in t ? { status: 409, body: t } : { status: 200, body: { transfer: t } };
}

/** The asks that were going when this PC stopped: each is a transfer again (waiting for its PC first when that is off). */
export async function resumeKept(): Promise<number> {
  const { due, old } = keptDue(cleanKept(await d.store.readJson<unknown>(KEPT_FILE, [])), Date.now());
  let n = 0;
  for (const ask of old) log.warn('transfer', `${ask.kind} of "${ask.what}" with ${pcLogId(ask.pc, ask.pcName)} was asked more than a day ago and is not carried on.`);
  const dropped = new Set(old.map(x => x.id));
  for (const ask of due) {
    const t = transfers.start({ kind: ask.kind, what: ask.what, pc: ask.pc, pcName: ask.pcName }, keptRun(ask, null));
    if ('error' in t) dropped.add(ask.id);
    else n++;
  }
  if (dropped.size) await keptChange(now => now.filter(x => !dropped.has(x.id)));
  return n;
}

/** Shortly after this PC starts (its links are up by then), the asks that were going are picked up. */
export function startKeptAsks(): void {
  setTimeout(() => void resumeKept().catch(e => log.warn('transfer', `the asks to carry on could not be read: ${(e as Error).message}`)), 15_000).unref();
}

/**
 * The update going to linked PC `pc` now (Update it, Fast update), or this PC taking one from it (a pull): its id, so
 * the left panel turns a wheel on that PC's card and its windows say "Updating" with a way back to the steps screen,
 * not Update it a second time. Null when none is under way.
 */
export function updatingTo(pc: string): { id: string; kind: 'update' | 'pull'; what: string } | null {
  const t = transfers.view().find(x => x.pc === pc && x.state === 'working' && (x.kind === 'update' || x.kind === 'pull'));
  return t ? { id: t.id, kind: t.kind as 'update' | 'pull', what: t.what } : null;
}

/** Every linked PC as the copies need it: what it shares and lets this PC do (kept models when it is off). */
export async function netPcs(known = false): Promise<carry.NetPc[]> {
  const s = await d.store.settings();
  // Each PC by the name that tells it apart, in every reason said about it ("Worker PC (192.168.1.21)" is off).
  const labels = brains.pcLabels(s.remotes);
  return (await remoteStatus({ known })).map(r => ('allow' in r && r.ok
    ? { id: r.id, name: labels[r.id] ?? r.name, ok: true, away: r.away ?? null, can: r.can ?? [], allow: r.allow ?? null, models: r.models ?? [], held: r.held ?? null, backupsOnly: r.backupsOnly, disk: r.disk ?? null, drives: r.drives ?? [], modelsDrive: r.modelsDrive ?? '', modelsRoom: r.modelsRoom ?? null, memModels: r.memModels ?? null, memory: r.memory, runner: r.runner ?? null, usb: r.usb === true }
    : { id: r.id, name: labels[r.id] ?? r.name, ok: false, away: null, can: [], allow: null, models: s.remotes.find(x => x.id === r.id)?.models ?? [], backupsOnly: r.backupsOnly, disk: null, memory: null, runner: null }));
}

/** What tells one PC from another in a list: its RAM, its graphics card and that card's memory (from its hello). */
function specsOf(memory: unknown): { ram: number | null; gpu: string | null; vram: number | null } {
  const m = (memory && typeof memory === 'object' ? memory : {}) as { ram?: { total?: unknown }; gpu?: { name?: unknown; total?: unknown } | null };
  const num = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
  return { ram: num(m.ram?.total), gpu: m.gpu && typeof m.gpu.name === 'string' ? m.gpu.name.slice(0, 80) : null, vram: num(m.gpu?.total) };
}

/** Why a backup of `bytes` would not fit on that PC's backup disk now ('' when it fits, or its disk is not known). */
function roomOn(pc: carry.NetPc, bytes: number): string {
  return pc.disk ? carry.roomWhy(bytes, pc.disk.free, `"${pc.name}"`, carry.spareOf(pc)) ?? '' : '';
}

/** "Models on my other PCs": every model the linked PCs share, and what this PC can send them. */
export async function network(known = false) {
  const pcs = await netPcs(known);
  const pictures = d.pictureModels();
  const chats = d.chatList();
  return {
    // Free space where this PC keeps its chat models (null when the disk does not say).
    free: await carry.freeBytes(d.carry.chatDir).then(n => (Number.isFinite(n) ? n : null)).catch(() => null),
    spare: carry.SPARE,
    rows: carry.networkList(pcs, { chatFiles: chats.map(m => m.id), pictures: pictures.filter(m => m.installed).map(m => m.id) }),
    pcs: await Promise.all(pcs.map(async pc => ({ id: pc.id, name: pc.name, ok: pc.ok, send: carry.sendWhy(pc), sendVideo: carry.sendVideoWhy(pc), fetch: carry.fetchWhy(pc), fetchCode: carry.fetchCode(pc), backup: carry.backupWhy(pc), projects: carry.projectsWhy(pc), projectsDone: (await projectsDone())[pc.id] ?? null, shares: pc.models.length,
      // Free space on the drive its models go to, as its hello said it (null: not known), for "Insufficient space" on a copy.
      free: carry.modelRoom(pc)?.free ?? null,
      // What is kept free on that drive after a copy: less on a stick (src/carry.ts spareOf).
      spare: carry.spareOf(pc),
      // "Stream on demand": why a model cannot be held in its memory ('' when it can), and the room there (null: not known).
      stream: streamWhy(pc), videoWhy: carry.videoRoomWhy(pc, 0), streamImage: pictureStreamWhy(pc), memFree: pc.memModels?.free ?? null,
      // Its video models, as its hello says (null: a TOMLIN before 2.1.34 does not say), each marked when this PC has it too.
      videos: videoList(pc.id),
      // What tells the PCs apart (shown on hover), and when an off one last answered: both from its last hello.
      specs: specsOf(pc.memory ?? lastHello(pc.id)?.memory), cpu: lastHello(pc.id)?.cpu ?? null, seenAt: lastHello(pc.id)?.at ?? null, runner: pc.runner ?? null, runnerWhy: runnerpush.sendRunnerWhy({ ...pc, runner: pc.runner ?? null }), runnerWhys: Object.fromEntries(sendableRunners().map(id => [id, runnerpush.sendRunnerWhy({ ...pc, runner: pc.runner ?? null }, id)])) }))),
    mine: [
      // A chat model's context cost (bytes per 1,000 tokens at f16, from its file's header) and how far it was trained:
      // the move window says how much context a PC leaves room for (null when the file cannot be read).
      ...(await Promise.all(chats.filter(m => !m.id.startsWith('ollama:')).map(async m => {
        const file = d.carry.chatFiles(m.id)?.[0];
        const shape = file ? await modelShape(file.path).catch(() => null) : null;
        return { kind: 'chat' as const, id: m.id, name: m.name, bytes: m.bytes, kv: shape ? Math.round(cacheBytes(shape, 1000)) : null, trained: shape?.trainedContext || null };
      }))),
      ...pictures.filter(m => m.installed).map(m => ({ kind: 'image' as const, id: m.id, name: m.name.replace(/\s*\(.*\)$/, ''), bytes: m.bytes ?? 0 })),
      ...videosHere(),
    ],
    transfers: transfers.view(),
  };
}

/** A linked PC's video models as its last hello said them, or null when it does not say (before 2.1.34). */
function videoList(pc: string): { id: string; name: string; here: boolean }[] | null {
  const ids = lastHello(pc)?.videos;
  if (!ids) return null;
  return ids.flatMap(id => {
    const m = VIDEO_MODELS.find(x => x.id === id);
    return m ? [{ id, name: shortVideoName(m), here: !!d.carry.videoFiles(id) }] : [];
  });
}

/** This PC's downloaded video models, for what it can send (each whole: every file here). */
const videosHere = () => VIDEO_MODELS.flatMap(m => {
  const files = d.carry.videoFiles(m.id);
  return files ? [{ kind: 'video' as const, id: m.id, name: shortVideoName(m), bytes: files.reduce((n, f) => n + f.bytes, 0) }] : [];
});

/** The runner builds that can be sent to a linked PC: the CUDA chat runners, and the CUDA one that makes pictures and video. */
const sendableRunners = () => [...d.runner.runtimes.idsOf('llama', 'cuda'), ...d.runner.runtimes.idsOf('sd', 'cuda')];

const GBs = (n: number) => (n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 2 ** 20))} MB`);

// ---- G4: every Send and Copy is checked byte for byte, as a Move is ----

/**
 * What a check after a Send or a Copy proved: every byte, or nothing beyond the size (and why it could not finish).
 * `sums`: each file's whole SHA-256, worked out by the check itself (no second read), for TOMLIN's list of published
 * files (src/hfhashes.ts); `published`: what that list says of them, in plain words.
 */
export type Proof = { checked: true; sums: { name: string; bytes: number; sha256: string }[]; published: string; disk: boolean } | { checked: false; why: string };

/** A proved check: its sums, and what TOMLIN's list of published files says of them (read from disk, never online). */
function proved(sums: { name: string; bytes: number; sha256: string }[], index: HashIndex = shippedHashes(), disk = false): Proof {
  return { checked: true, sums, published: publishedSentence(index, sums), disk };
}

/**
 * "Checked byte for byte", and whether the new copy was proved read back from its drive (src/diskread.ts). When it was
 * not (an older TOMLIN on the other PC, or a drive or system that cannot be read directly), the bytes may have come
 * from the memory the system keeps of a file just written, or from the drive: which is not known, so neither is claimed.
 * `memory`: streamed into that PC's memory ("Stream on demand"), never written to a drive, so it is read back from there.
 */
export function checkedWords(disk: boolean, memory = false): string {
  if (memory) return 'checked byte for byte, read back from the memory it is held in';
  return disk ? 'checked byte for byte, read back from its drive' : 'checked byte for byte (not proved read from its drive: it may have come from memory)';
}

/** What this PC wrote down of a model at download (src/server/backups.ts recordedHere): never throws. */
async function recordedOf(kind: 'chat' | 'image', name: string, id: string): Promise<{ repo: string; sums: Record<string, string> }> {
  const none = { repo: '', sums: {} as Record<string, string> };
  return (await d.recordedSums?.(kind, name, id).catch(() => none)) ?? none;
}

/** TOMLIN's list of published files with this PC's download record of the model added (hfhashes withRecorded). */
export async function publishedFor(kind: 'chat' | 'image', name: string, id: string): Promise<HashIndex> {
  const r = await recordedOf(kind, name, id);
  return withRecorded(shippedHashes(), r.repo, r.sums);
}

/**
 * Before a move deletes the file a copy came from: each file's whole SHA-256 as the check read it, held against what
 * this PC wrote down when it was downloaded (Hugging Face's) and against TOMLIN's list of published files. The check
 * compares the two PCs' reads, and both reads on the sending PC usually come from the same memory: one bad memory bit
 * there gives a wrong copy that still "matches". A hash known to be the file's catches that. '' when nothing says the
 * file is wrong (or nothing is known of it); else why the file it came from must stay. `sums`: one per file, or fewer
 * when a read was not steady (then it stays too).
 */
export async function removeRisk(kind: 'chat' | 'image', id: string, name: string, files: number, sums: { name: string; bytes: number; sha256: string }[], theirs: Record<string, string> = {}): Promise<string> {
  if (sums.length < files) return 'a part of it read differently once on this PC, so its whole SHA-256 is not sure';
  // `theirs`: the download record of the PC the file came from (a Move from a linked PC), which this PC may not have.
  return sumsRisk(files, sums, { ...(await recordedOf(kind, name, id)).sums, ...theirs }, shippedHashes(), 'on this PC');
}

/**
 * removeRisk's test, pure: each file's whole SHA-256 as read (`sums`, one per file; fewer when a read was not steady)
 * against `recorded` (a download record: lower-case file name -> SHA-256) and, for a file with no record, TOMLIN's list
 * of published files. '' when nothing says a file is wrong (or nothing is known of it); else why the file a copy came
 * from must stay. `where`: where the read that was not steady happened, in words.
 */
export function sumsRisk(files: number, sums: { name: string; bytes: number; sha256: string }[], recorded: Record<string, string>, index: HashIndex, where: string): string {
  if (sums.length < files) return `a part of it read differently once ${where}, so its whole SHA-256 is not sure`;
  for (const s of sums) {
    const want = recorded[basename(s.name).toLowerCase()];
    if (want && want !== s.sha256) return `${basename(s.name)} as read now does not match the SHA-256 written down when it was downloaded (a memory slip, or a damaged file)`;
    if (!want && checkPublished(index, { name: basename(s.name), bytes: s.bytes, sha256: s.sha256 }).kind === 'differs') return `${basename(s.name)} as read now matches no published version of it (a memory slip, or a damaged file)`;
  }
  return '';
}

/** A download record as another PC said it (carry-files with `sums`): lower-case file names to SHA-256s, nothing else. */
export function cleanSums(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!v || typeof v !== 'object') return out;
  for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 200)) if (typeof x === 'string' && /^[0-9a-f]{64}$/i.test(x) && k.length <= 300) out[basename(k).toLowerCase()] = x.toLowerCase();
  return out;
}

/** Why a check could not finish, in plain words: Stop pressed, the link dropped, or what that PC answered (an older TOMLIN cannot check). */
export function uncheckedWhy(e: unknown, signal: AbortSignal, pcName: string): string {
  if (signal.aborted) return 'Stop was pressed during the check';
  if (unreached(e)) return `"${pcName}" stopped answering during the check`;
  const said = String((e as Error)?.message ?? e).replace(/[.\s]+$/, '');
  return `the check could not finish: ${said}. A TOMLIN there older than this one cannot check: update it there`;
}

/**
 * What a failed check of a sent copy says (Send, Move): what the second read of both PCs and TOMLIN's list of published
 * files showed, and what to do. Never tells anyone to delete a file that is not proved damaged: the file on the other PC
 * may be that PC's own model of the same name (another version or build), which is fine as it is.
 * `which`: what verifySent's onWhich said (null: the sizes differed, so the files were not read again).
 */
export function failedWords(o: { pc: string; bad: string; aside: string; which: carry.SentVerdict | null; move: boolean; dropped?: boolean; also?: string[] }): string {
  const head = `The copy on "${o.pc}" is not the same as this PC's file (${o.bad}), read twice on both PCs${o.move ? ', so nothing was removed from this PC' : ''}.`;
  const w = o.which ? carry.whichSide(o.which) : null;
  const pub = w?.repo ? `the published file of ${w.repo} on Hugging Face` : 'the published file';
  // Streamed into that PC's memory: the copy was let go there, so its memory is free for the next try.
  if (o.dropped) {
    // A split model: its other parts there were let go too, as a model cannot be loaded from some of its parts.
    const n = o.also?.length ?? 0;
    const parts = n ? `, and so ${n === 1 ? 'was its other part' : `were its other ${n} parts`} there (${o.also!.join(', ')}), as the model cannot be loaded without every part` : '';
    const gone = ` The copy this PC streamed into the memory of "${o.pc}" was let go there${parts}, so that memory is free again.`;
    if (w?.side === 'there' || w?.hereDamaged) return `${head}${gone} This PC's file is the damaged one: download the model again on this PC, then stream it again.`;
    if (w?.side === 'here') return `${head}${gone} This PC's file is ${pub}, so the bytes were damaged on the way or in that PC's memory: stream it again. If it fails again at another place, that PC's memory or the network may be at fault.`;
    return `${head}${gone} Which side went wrong was not worked out: stream it again. If it fails again at another place, that PC's memory or the network may be at fault; at the same place, this PC's file.`;
  }
  const set = o.aside ? ` The copy this PC sent was set aside on "${o.pc}" as ${o.aside}: it is not listed there and is not counted as a copy.` : '';
  const again = o.move ? 'move it again' : 'send it again';
  const keep = ` Nothing was deleted on either PC. If the file on "${o.pc}" is that PC's own model of the same name, it is fine as it is; to replace it, delete it there yourself first, then ${again}.`;
  if (w?.side === 'there') return `${head} The file on "${o.pc}" is ${pub} and this PC's file is not: this PC's file is the damaged one${w.hereDamaged ? '' : ' (or another build)'}. Nothing was set aside or deleted on either PC. Download the model again on this PC, or copy it here from "${o.pc}".`;
  if (w?.side === 'both') return `${head} Both are published files (${w.repo} on Hugging Face), two versions with one name: neither is damaged.${set}${o.aside ? '' : keep}`;
  if (w?.side === 'here') {
    if (o.aside) return `${head} This PC's file is ${pub}; the copy there is not.${set} Delete it there when you like, then ${again}.`;
    if (w.thereDamaged) return `${head} This PC's file is ${pub}; the file on "${o.pc}" matches no published version of it, so it is damaged. Delete it on "${o.pc}" (its Models list), then ${again}.`;
    return `${head} This PC's file is ${pub}; the file on "${o.pc}" is not: it is damaged, or another build of a model with this name.${keep}`;
  }
  if (w?.hereDamaged) return `${head} This PC's file matches no published version of it (${w.repo} on Hugging Face), so this PC's file is damaged: download it again here.${set}${o.aside ? '' : keep}`;
  const unknown = o.which ? " Which of the two is right is not known: TOMLIN's list of published files cannot tell for this file." : ' Which of the two is right was not worked out.';
  return o.aside ? `${head}${set}${unknown} This PC's file is as it was: ${again}.` : `${head}${unknown}${keep}`;
}

/**
 * Checks a model this PC has just sent to a linked PC (Send, Copy file or Stream on demand), every byte: both PCs hash the
 * same ranges (carry.verifySent). A copy that differs is set aside there (as <name>.failed, so it is not listed or counted
 * as a copy) and this throws what happened and what to do. A check that cannot finish gives back why, never a pass.
 */
export async function proveSent(w: carry.Wire, o: { kind: carry.CarryKind; model: string; name: string; files: carry.FileRef[]; pcName: string; progress: Parameters<carry.TransferRun>[0]; signal: AbortSignal; where?: 'memory'; range?: number; published?: HashIndex; sent?: { bytes: number; ms: number } | null; logName?: string }): Promise<Proof> {
  const total = o.files.reduce((n, f) => n + f.bytes, 0);
  const began = Date.now();
  // The log line of this check on both PCs (src/jobrun/streamlog.ts): a pass as well as a failure. `logName`: the PC as
  // the log names it (src/pclog.ts pcLog); its quoted name without one.
  const note = (ok: boolean, bad?: string, diff?: carry.RangeDiff | null) => logCheck(w, { ok, how: o.where === 'memory' ? 'stream' : 'send', name: o.name, bytes: total, ranges: rangesOf(o.files, o.range), sent: o.sent ?? null, checkMs: Date.now() - began, ...(bad ? failNote(bad, diff ?? null, o.pcName) : {}) }, o.logName ?? `"${o.pcName}"`);
  o.progress({ stage: 'check', done: 0, bytes: total });
  const sentFiles = o.files.map(f => ({ name: f.name, bytes: f.bytes }));
  const where = o.where === 'memory' ? { where: o.where } : {};
  let aside = '';
  let dropped = false;
  let also: string[] = [];
  const onBad = async (k: number) => {
    const a = await w.ask('/worker/carry-aside', { kind: o.kind, model: o.model, name: o.name, files: sentFiles, file: k, ...where }).catch(() => null);
    aside = a?.aside === true ? String(a.file ?? '') : '';
    dropped = a?.dropped === true;
    // The names it let go of besides (a split model's other parts in memory): only names of this model's files.
    also = Array.isArray(a?.also) ? (a.also as unknown[]).filter((x): x is string => typeof x === 'string' && sentFiles.some(f => f.name === x)) : [];
  };
  let bad: string | null;
  const sums: { name: string; bytes: number; sha256: string }[] = [];
  const onWhole = (k: number, sha256: string) => void sums.push({ name: o.files[k].name, bytes: o.files[k].bytes, sha256 });
  let which: carry.SentVerdict | null = null;
  const onWhich = (v: carry.SentVerdict) => void (which = v);
  let disk = false;
  const onDisk = (all: boolean) => void (disk = all);
  // A range that still differs is looked at closer (carry.narrowDiff): what it shows is said after the words, and kept as `diff`.
  let diff: carry.RangeDiff | null = null;
  const onDiff = (x: carry.RangeDiff) => void (diff = x);
  try {
    bad = await carry.verifySent(w, { kind: o.kind, model: o.model, name: o.name, files: o.files, progress: o.progress, signal: o.signal, onBad, onWhole, onWhich, onDisk, onDiff, ...where, ...(o.range ? { range: o.range } : {}), ...(o.published ? { published: o.published } : {}) });
  } catch (e) {
    return { checked: false, why: uncheckedWhy(e, o.signal, o.pcName) };
  }
  if (!bad) {
    await sayChecked(w, { kind: o.kind, model: o.model, name: o.name, files: sentFiles, ...where });
    await note(true);
    return proved(sums, o.published, disk);
  }
  await note(false, bad, diff);
  throw Object.assign(new Error(carry.withDiff(failedWords({ pc: o.pcName, bad, aside, which, move: false, dropped, ...(also.length ? { also } : {}) }), diff, o.pcName)), { diff });
}

/**
 * Tells the PC a model was sent to that its check passed, so it lists the files from now (src/checking.ts): until then
 * it does not, and an older TOMLIN there lists them as soon as they are in (it does not know this door). Never throws.
 */
export async function sayChecked(w: carry.Wire, ask: Record<string, unknown>): Promise<void> {
  await w.ask('/worker/carry-checked', ask).catch(() => undefined);
}

/**
 * Checks a model this PC has just copied from a linked PC (Copy, not a Move), every byte: both PCs hash the same ranges
 * (carry.verifyPulled). A copy that differs is not kept: the file that differs goes back to a part (verifyPulled), and
 * the rest this copy wrote are deleted (carry.dropPulled), so nothing damaged is listed or counted here; this throws
 * what happened and what to do. A check that cannot finish gives back why, never a pass.
 */
export async function provePulled(w: carry.Wire, o: { kind: 'chat' | 'image'; model: string; got: { files: string[]; wrote: string[] }; bytes: number; pcName: string; progress: Parameters<carry.TransferRun>[0]; signal: AbortSignal; range?: number; name?: string; how?: How; sent?: { bytes: number; ms: number } | null; logName?: string }): Promise<Proof> {
  o.progress({ stage: 'check', done: 0, bytes: o.bytes });
  const began = Date.now();
  const note = async (ok: boolean, bad?: string, diff?: carry.RangeDiff | null) => logCheck(w, { ok, how: o.how ?? 'copy', name: o.name ?? basename(o.got.files[0] ?? o.model), bytes: o.bytes, ranges: rangesOf(await Promise.all(o.got.files.map(async f => ({ bytes: await carry.sizeOf(f) }))), o.range), sent: o.sent ?? null, checkMs: Date.now() - began, ...(bad ? failNote(bad, diff ?? null, o.pcName) : {}) }, o.logName ?? `"${o.pcName}"`);
  let bad: string | null;
  const sums: { name: string; bytes: number; sha256: string }[] = [];
  const onWhole = (k: number, name: string, sha256: string) => void sums.push({ name: basename(o.got.files[k] ?? name), bytes: 0, sha256 });
  let disk = false;
  const onDisk = (all: boolean) => void (disk = all);
  let diff: carry.RangeDiff | null = null;
  const onDiff = (x: carry.RangeDiff) => void (diff = x);
  try {
    bad = await carry.verifyPulled(w, { kind: o.kind, model: o.model, paths: o.got.files, wrote: o.got.wrote, progress: o.progress, signal: o.signal, onWhole, onDisk, onDiff, ...(o.range ? { range: o.range } : {}) });
  } catch (e) {
    return { checked: false, why: uncheckedWhy(e, o.signal, o.pcName) };
  }
  if (!bad) {
    for (const [k, x] of sums.entries()) x.bytes = await carry.sizeOf(o.got.files[k]);
    await note(true);
    return proved(sums, undefined, disk);
  }
  await note(false, bad, diff);
  const dropped = await carry.dropPulled(o.got);
  throw Object.assign(new Error(carry.withDiff(`The copy here is not the same as the file on "${o.pcName}" (${bad}), so it is not used and not listed here. ${dropped ? 'The copy here was deleted: copy it again.' : 'Delete what is left of it here (Models), then copy it again.'}`, diff, o.pcName)), { diff });
}

/** The words for a copy whose check could not finish: plainly not proved, and how to prove it. */
const notChecked = (why: string) => `copied, NOT checked (${why}). Its size is right, but its bytes were not compared with the file it came from, so do not count on it as a good copy yet.`;

/** Starts a copy of a linked PC's shared model to this PC. */
export const copyFrom = (b: Record<string, unknown>) => begin('copy', b);

/** What copyFrom starts, checked now: asked again when that PC went off and came back. */
async function copyPlan(b: Record<string, unknown>): Promise<Plan> {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more. Close this window and open it again.' } };
  const kind = b.kind === 'image' ? 'image' : 'chat';
  const model = String(b.model ?? '');
  const pc = (await netPcs()).find(x => x.id === r.id)!;
  // A Backups only PC's kept models can be copied from it too (src/carry.ts networkList).
  const shared = [...pc.models, ...(pc.backupsOnly ? pc.held ?? [] : [])].find(m => m.id === model && m.kind === kind);
  const why = !shared ? `"${cardName(r)}" no longer shares that model.` : carry.copyWhy(pc, model);
  if (why) return { status: 409, body: { error: `${why.charAt(0).toUpperCase()}${why.slice(1)}.`.replace(/\.\.$/, '.') } };
  const w = wireFor(r);
  const dest = destFor(kind, model, r.name);
  // Model storage's Move from a linked PC: copied here, checked range by range against its file, then deleted there.
  const thenRemove = b.thenRemove === true;
  return { meta: { kind: thenRemove ? 'move' : 'copy', what: shared!.name, pc: r.id, pcName: labelOf(r) }, run: async (progress, signal) => {
    progress({ stage: 'get' });
    // How many bytes came and how fast, for the check's log line (src/jobrun/streamlog.ts).
    const pulling = timed(progress);
    const got = await carry.pull(w, { kind, model, dest, progress: pulling.progress, signal });
    if (!thenRemove) {
      // G4: a Copy is checked byte for byte too, and listed here only once it is proved (or said plainly not to be).
      const proof = await provePulled(w, { kind, model, got, bytes: shared!.bytes, pcName: labelOf(r), logName: pcLog(r), progress, signal, name: shared!.name, sent: pulling.took() }).catch(e => {
        d.carry.onInstalled();
        throw e;
      });
      d.carry.onInstalled();
      if (!proof.checked) return `${shared!.name} is on this PC now (${GBs(shared!.bytes)}) from "${cardName(r)}": ${notChecked(proof.why)} To prove it, delete it here and copy it again.`;
      return `${shared!.name} is on this PC now (${GBs(shared!.bytes)}), copied from "${cardName(r)}" and ${checkedWords(proof.disk)}. ${proof.published} ${kind === 'image' ? 'An artist can draw with it.' : 'Pick it in the chat or for a hire.'}`;
    }
    d.carry.onInstalled();
    const pulledSums: { name: string; bytes: number; sha256: string }[] = [];
    const onPulled = (k: number, name: string, sha256: string) => void pulledSums.push({ name: basename(got.files[k] ?? name), bytes: 0, sha256 });
    const came = pulling.took();
    const checking = Date.now();
    let pulledDiff: carry.RangeDiff | null = null;
    const bad = await carry.verifyPulled(w, { kind, model, paths: got.files, wrote: got.wrote, progress, signal, onWhole: onPulled, onDiff: x => void (pulledDiff = x) });
    await logCheck(w, { ok: !bad, how: 'move-here', name: shared!.name, bytes: shared!.bytes, ranges: rangesOf(await Promise.all(got.files.map(async f => ({ bytes: await carry.sizeOf(f) })))), sent: came, checkMs: Date.now() - checking, ...(bad ? failNote(bad, pulledDiff, r.name) : {}) }, pcLog(r));
    if (bad) {
      const dropped = await carry.dropPulled(got);
      d.carry.onInstalled();
      throw Object.assign(new Error(carry.withDiff(`The copy here did not check out against the file on "${cardName(r)}" (${bad}), so nothing was deleted there. ${dropped ? 'The copy here was deleted: try again.' : 'Delete the copy here, then try again.'}`, pulledDiff, r.name)), { diff: pulledDiff });
    }
    for (const [k, x] of pulledSums.entries()) x.bytes = await carry.sizeOf(got.files[k]);
    // Held against the download record of the PC it came from too (an older TOMLIN there says none): this PC seldom has one.
    const theirs = cleanSums(await w.ask('/worker/carry-files', { kind, model, sums: true }).then(a => a.sums).catch(() => null));
    const risk = await removeRisk(kind, model, shared!.name, got.files.length, pulledSums, theirs);
    if (risk) {
      log.warn('carry', `Move of ${shared!.name} from ${pcLog(r)}: kept there: ${risk}`);
      return `${shared!.name} is on this PC now and matched the file on "${cardName(r)}" byte for byte, but it stays on "${cardName(r)}": ${risk}. Check both before you delete either.`;
    }
    // Only the files copied and checked go there (an older PC there ignores the list: the copy here was whole, see pull).
    const gone = await removeModelOn({ pc: r.id, kind, id: model, files: got.files.map(f => basename(f)), ...(typeof b.nodePin === 'string' ? { nodePin: b.nodePin } : {}) });
    // Its answer was lost and that PC could not be looked at since (N5): not said to stay there, as it may be gone.
    if ((gone.body as { unknown?: unknown }).unknown === true) return `${shared!.name} is on this PC now, copied and checked. ${String((gone.body as { error?: unknown }).error)}`;
    if (gone.status !== 200) return `${shared!.name} is on this PC now, copied and checked, but it stays on "${cardName(r)}": ${String((gone.body as { error?: unknown }).error ?? 'it could not be deleted there')} Select it there on Model storage and press Delete when you are ready.`;
    return `${shared!.name} is on this PC now, checked against its file, and deleted from "${cardName(r)}" (${GBs(shared!.bytes)} freed there).`;
  } };
}

/**
 * Where the files of a model pulled from the PC called `from` go on this PC, or why they cannot (no room, a name that is not
 * a model file, already here). One function for both ways of pulling: from a linked PC, and directly from a peer.
 */
export function destFor(kind: 'chat' | 'image', model: string, from: string) {
  return async (files: { name: string; bytes: number }[]): Promise<string[] | string> => {
    const need = files.reduce((n, f) => n + f.bytes, 0);
    if (kind === 'image') {
      const here = d.carry.pictureDest(model);
      if (!here) return 'this PC does not know that picture model: update TOMLIN here first.';
      if (here.length !== files.length || here.some((f, k) => f.bytes !== files[k].bytes)) return `"${from}" has another version of that picture model: update TOMLIN on both PCs.`;
      if (here.every(f => f.have)) return 'it is on this PC already.';
      const room = carry.roomWhy(need, await carry.freeBytes(here[0].path), 'this PC');
      return room ?? here.map(f => f.path);
    }
    const names = files.map(f => carry.safeModelFile(f.name));
    if (names.some(n => !n)) return `"${from}" named a file that is not a model file, so nothing was copied.`;
    // There only when every part is whole: a split model cut off part way is carried on with.
    if ((await Promise.all(names.map((n, k) => carry.sizeOf(join(d.carry.chatDir, n!))))).every((n, k) => n === files[k].bytes)) return 'it is on this PC already (Models).';
    // Another model here under the same file name (another size): kept, never replaced by the copy.
    const other = await carry.otherModelAt(names.map((n, k) => ({ path: join(d.carry.chatDir, n!), bytes: files[k].bytes })));
    if (other) return carry.otherModelWords(other, 'this PC');
    const room = carry.roomWhy(need, await carry.freeBytes(d.carry.chatDir), 'this PC');
    return room ?? names.map(n => join(d.carry.chatDir, n!));
  };
}

/** Starts sending one of this PC's models to a linked PC (installed in its models folder). */
export const sendTo = (b: Record<string, unknown>) => begin('send', b);

/** What sendTo starts, checked now. A stream into that PC's memory is not carried on (a restart there empties it; it is streamed again when needed). */
async function sendPlan(b: Record<string, unknown>): Promise<Plan> {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more. Close this window and open it again.' } };
  const kind = carry.carryKind(b.kind);
  const model = String(b.model ?? '');
  const pc = (await netPcs()).find(x => x.id === r.id)!;
  const why = kind === 'video' ? carry.sendVideoWhy(pc) : carry.sendWhy(pc);
  if (why) return { status: 409, body: { error: `${why.charAt(0).toUpperCase()}${why.slice(1)}.` } };
  // A split chat model goes whole only, never part 1 alone.
  const gap = kind === 'chat' ? d.carry.chatMissing?.(model) ?? null : null;
  if (gap) return { status: 409, body: { error: carry.incompleteWhy(gap.name, gap.missing, 'sent') } };
  // A video model goes whole only: every file of it, once all of them are downloaded here.
  const files = kind === 'video' ? d.carry.videoFiles(model) : kind === 'image' ? d.carry.pictureFiles(model) : d.carry.chatFiles(model);
  if (!files?.length) return { status: 404, body: { error: kind === 'video' ? 'That video model is not all downloaded on this PC (Models), so nothing was sent.' : 'That model is not on this PC any more (or it is an Ollama model, which cannot be sent).' } };
  const video = kind === 'video' ? VIDEO_MODELS.find(m => m.id === model) : undefined;
  const name = video ? shortVideoName(video) : kind === 'image' ? (d.pictureModels().find(m => m.id === model)?.name.replace(/\s*\(.*\)$/, '') ?? model) : (d.chatList().find(m => m.id === model)?.name ?? model);
  // "Stream on demand": into that PC's memory, nothing written to its drive (a chat model, on a PC that says it can).
  const where = whereOf(b.where);
  if (where === 'memory') {
    // A video is written to the drive of the PC that makes it, so it needs room there: it is never streamed.
    if (kind === 'video') return { status: 409, body: { error: carry.VIDEO_NO_STREAM } };
    const cannot = kind === 'image' ? pictureStreamWhy(pc) : streamWhy(pc);
    if (cannot) return { status: 409, body: { error: `${cannot.charAt(0).toUpperCase()}${cannot.slice(1)}. ${kind === 'image' && !streamWhy(pc) ? '' : 'Use Copy file.'}`.trim() } };
    const room = streamRoomWhy(pc, files.reduce((n, f) => n + f.bytes, 0), carry.SPARE, kind === 'image' ? 'image' : 'chat');
    if (room) return { status: 409, body: { error: `${room.charAt(0).toUpperCase()}${room.slice(1)}.` } };
  }
  // A video model on a USB node: its drive must have room for the model and the clip written beside it.
  if (kind === 'video') {
    const vw = carry.videoRoomWhy(pc, files.reduce((n, f) => n + f.bytes, 0));
    if (vw) return { status: 409, body: { error: vw } };
  }
  const w = wireFor(r);
  // A hire to put on it once it has arrived (the move window): done here, so the window may be closed while it copies.
  const hire = kind === 'chat' && typeof b.hire === 'string' && d.staff.get(b.hire) ? b.hire : '';
  return { meta: { kind: 'send', what: name, pc: r.id, pcName: labelOf(r) }, keep: where !== 'memory', run: async (progress, signal) => {
    progress({ stage: 'send', done: 0, bytes: files.reduce((n, f) => n + f.bytes, 0) });
    // How many bytes went and how fast, for the check's log line (src/jobrun/streamlog.ts).
    const sending = timed(progress);
    const sent = await carry.push(w, { kind, model, name, files, progress: sending.progress, signal, ...(where === 'memory' ? { where } : {}) });
    const went = sending.took();
    const memory = where === 'memory';
    // G4: every byte of what is there is checked against this PC's file, as a Move does. A copy on its drive is checked
    // even when nothing was sent (one left by an earlier send that was cut short, or one not proved then, is proved now).
    // Held in its memory already: that may be its drive's copy, which this send did not make, so it is left as it is.
    // A copy that fails its check throws here, before a hire is put on it.
    // Held against this PC's download record of it as well as the list that ships with TOMLIN, so its words can say it is the published file.
    const published = kind === 'chat' || kind === 'image' ? await publishedFor(kind, name, model) : undefined;
    const proof = memory && !sent ? null : await proveSent(w, { kind, model, name, files, pcName: labelOf(r), logName: pcLog(r), progress, signal, sent: went, ...(memory ? { where: 'memory' as const } : {}), ...(published ? { published } : {}) });
    const moved = hire ? await moveHireThere(r, files[0].name, hire) : '';
    if (!proof) return moved ? `${name} is on "${cardName(r)}" now.${moved}` : `${name} was on "${cardName(r)}" already: nothing was sent.`;
    // Checked: said so. Not checked: said plainly first, with how to prove it last.
    const said = proof.checked ? `${checkedWords(proof.disk, memory)}.${proof.published ? ` ${proof.published}` : ''}` : notChecked(proof.why);
    const tail = proof.checked ? '' : ' Press Copy file again to check it: nothing is sent again, both PCs read it through.';
    if (moved) return `${name} is on "${cardName(r)}" now, ${said}${moved}${tail}`;
    if (!sent) return proof.checked ? `${name} was on "${cardName(r)}" already: nothing was sent, and it was ${checkedWords(proof.disk)} against this PC's file.${proof.published ? ` ${proof.published}` : ''}` : `${name} was on "${cardName(r)}" already: nothing was sent, and it is NOT checked (${proof.why}).${tail}`;
    if (memory) return proof.checked
      ? `${name} is in the memory of "${cardName(r)}" now, ${said} Nothing was written to its drive. It is gone when "${cardName(r)}" is turned off, and is copied again when next needed.`
      : `${name} is in the memory of "${cardName(r)}" now, with nothing written to its drive: ${said} It is gone when "${cardName(r)}" is turned off, and is copied again, and checked, when next needed.`;
    if (kind === 'video') return `${name} is on "${cardName(r)}" now, ${said} A Videographer there can make clips with it once it has the video runner (Models, Model runners).${tail}`;
    return `${name} is on "${cardName(r)}" now, ${said} This PC can use it.${tail}`;
  } };
}

/**
 * Puts a hire on a model that has just arrived on linked PC `r` (its file name `file`), once that PC lists it (asked
 * every two seconds, for a minute at most). Gives back what is said, or '' when it is not listed in time or the hire is gone.
 */
async function moveHireThere(r: Remote, file: string, hireId: string): Promise<string> {
  const base = (x: string) => x.replace(/\\/g, '/').split('/').pop()!.toLowerCase();
  const want = base(file);
  for (let i = 0; i < 30; i++) {
    const h = await hello(r, 4000).catch(() => null);
    const m = h?.models.find(x => x.kind === 'chat' && base(x.id) === want);
    const who = d.staff.get(hireId);
    if (!who) return '';
    if (m) {
      const ref = `remote:${r.id}:${m.id}`;
      if (who.model !== ref) await d.staff.change(hireId, { model: ref });
      return ` ${who.name.split(/\s+/)[0]} is on "${cardName(r)}" now.`;
    }
    await sleep(2000);
  }
  return '';
}

/** A hire's model that is gone from a linked PC, offered back from this PC with one press (the chat's gone window). */
export interface LoadBack {
  pc: string;
  pcName: string;
  /** This PC's model id, and its name and size. */
  model: string;
  name: string;
  bytes: number;
  /** Streamed into that PC's memory when it can hold it there, else copied to its drive. */
  where: 'memory' | 'drive';
  /** A PC that can hold models in memory, but not this one now: why (its memory free against the size). */
  roomWhy?: string;
}

/**
 * The same model as the one gone from linked PC `pcId`, on this PC and sendable there now: streamed when that PC can
 * hold it in memory with room, else copied. Null when this PC has no such model, or that PC cannot take one now.
 */
export async function loadBackOffer(pcId: string, goneName: string): Promise<LoadBack | null> {
  const mine = d.chatList().find(x => brains.sameModel(x.name, goneName));
  if (!mine) return null;
  const files = d.carry.chatFiles(mine.id);
  if (!files?.length) return null;
  const pc = (await netPcs()).find(x => x.id === pcId);
  if (!pc || carry.sendWhy(pc)) return null;
  const bytes = files.reduce((n, f) => n + f.bytes, 0);
  const roomWhy = streamWhy(pc) ? '' : streamRoomWhy(pc, bytes, carry.SPARE);
  const where = !streamWhy(pc) && !roomWhy ? 'memory' : 'drive';
  return { pc: pc.id, pcName: pc.name, model: mine.id, name: mine.name, bytes, where, ...(roomWhy ? { roomWhy } : {}) };
}

/**
 * Linux (Debian) updates for a Bootable USB stick (src/linuxupdate.ts), only when asked: {pc, action: 'check'} sends
 * Debian's signed lists and has the stick work out what is newer; {pc, action: 'install'} downloads those packages here
 * once (kept in the backup folder, "Linux updates", for every stick), sends them, and has the stick install them. One
 * transfer each; the stick itself never reaches the internet.
 */
export async function linuxOn(b: Record<string, unknown>) {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  let h: Hello;
  try {
    h = await hello(r, 5000);
  } catch (e) {
    return { status: 502, body: { error: `"${cardName(r)}" could not be reached (${(e as Error).message}).` } };
  }
  if (h.usb !== true) return { status: 409, body: { error: `"${cardName(r)}" is not a Bootable USB stick: its own system updates itself (Windows Update), not through TOMLIN.` } };
  // The helper is set up on a live stick only (tools/usbnode/start.sh, T9-01): a PC with Debian installed (it has the NVIDIA
  // fix door, which is set up there only) updates itself with Debian's own updates.
  if (!h.can.includes(linux.LINUX_CAN)) return { status: 409, body: { error: h.can.includes(NVFIX_CAN) ? `"${cardName(r)}" runs TOMLIN on its own installed Debian, which updates itself: run "sudo apt update && sudo apt upgrade" there. TOMLIN does not hold or send its updates.` : `"${cardName(r)}" does not take Linux updates through TOMLIN: a stick minted before it could (mint it again, Settings, Bootable USB, then Check works for it), or a PC with Debian installed, which updates itself with "sudo apt upgrade".` } };
  const install = b.action === 'install';
  const w = wireFor(r);
  const cache = join(d.carry.keptRoot, 'Linux updates');
  const t = transfers.start({ kind: 'linux', what: install ? 'Linux updates: install' : 'Linux updates: check', pc: r.id, pcName: labelOf(r) }, async (progress, signal) => {
    const now = await w.ask('/worker/linux-state', {});
    const codename = linux.cleanCodename(now.codename);
    if (!codename) throw new Error(`"${cardName(r)}" did not say which Debian release it runs.`);
    const send = async (files: { path: string; file: string; bytes: number; sha256: string }[]) => {
      const total = files.reduce((n, f) => n + f.bytes, 0);
      let before = 0;
      for (const f of files) {
        await linux.pushFile(w, f.file, f.path, f.bytes, f.sha256, signal, at => progress({ stage: 'send', done: before + at, bytes: total }));
        before += f.bytes;
      }
    };
    if (!install) {
      // Debian's lists, fresh (an hour old at most), from here: one download for every stick checked in that hour.
      progress({ stage: 'get', done: 0, bytes: 0 });
      for (const path of linux.indexFiles(codename)) await linux.fetchToCache(cache, path, { signal });
      await send(await linux.listFacts(cache, codename));
      await w.ask('/worker/linux-plan', {});
      progress({ stage: 'check', done: 0, bytes: 0 });
      const end = await linux.follow(w, signal);
      if (end.state !== 'planned') throw new Error(end.said || `"${cardName(r)}" could not work out its Linux updates.`);
      return linux.planWords(cardName(r), end.plan);
    }
    if (now.state !== 'planned') throw new Error(`Press Check for "${cardName(r)}" first: it has no list of Linux updates to install.`);
    const plan = linux.cleanPlan(now.plan);
    if (!plan.length) return `Linux is up to date on "${cardName(r)}": nothing to install.`;
    // Each package once: one another stick fetched already is taken from the backup folder.
    const total = plan.reduce((n, f) => n + f.bytes, 0);
    const files: { path: string; file: string; bytes: number; sha256: string }[] = [];
    let got = 0;
    for (const f of plan) {
      progress({ stage: 'get', done: got, bytes: total });
      files.push({ path: f.path, file: await linux.fetchToCache(cache, f.path, { sha256: f.sha256, bytes: f.bytes, signal }), bytes: f.bytes, sha256: f.sha256 });
      got += f.bytes;
    }
    await send(files);
    await w.ask('/worker/linux-install', {});
    progress({ stage: 'start', done: total, bytes: total });
    const end = await linux.follow(w, signal);
    if (end.state !== 'installed') throw new Error(end.said || `Not all of the Linux updates installed on "${cardName(r)}".`);
    return `"${cardName(r)}": ${end.said}`;
  });
  return 'error' in t ? { status: 409, body: t } : { status: 200, body: { transfer: t } };
}

/** Streams already started, once per start of that stick: `${pc} ${since} ${model}`. */
const aheadTried = new Set<string>();
/** Why a model was not streamed ahead, said once per start of that stick and reason. */
const aheadSaid = new Set<string>();
/** Sticks being worked through now (hellos come often, and a nested one must not start a second round beside it). */
const aheadBusy = new Set<string>();

/** What one round of stream-ahead needs (the real ones below; tests give their own). */
export interface AheadDeps {
  offer: (pcId: string, name: string) => Promise<LoadBack | null>;
  send: (o: LoadBack) => Promise<{ status: number; body: unknown }>;
  say: (line: string) => void;
}

/**
 * One round for a stick that said hello: the models its hires want (in staff order, not held there now) are tried in
 * turn; the first that can be streamed into its memory is sent, and the round ends (one stream at a time: the next
 * hello takes the next). One that cannot go now (no copy here, no room in its memory) is said in the log once and
 * tried again at the next hello, so it is not lost for the rest of that start (1 Dec: Test Stick Two's model was never
 * streamed ahead, and why went only to the window). Returns the model sent, or ''.
 */
export async function streamAheadRound(pc: { id: string; name: string; since: string }, models: string[], deps: AheadDeps, want: Record<string, 'memory' | 'drive'> = {}): Promise<string> {
  for (const model of models) {
    const key = `${pc.id} ${pc.since} ${model}`;
    if (aheadTried.has(key)) continue;
    const name = model.replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/, '');
    const got = await deps.offer(pc.id, name);
    // A hire set to "Save model to USB drive" (src/stickmodel.ts): copied to the stick's drive whatever its RAM has room for.
    const offer: LoadBack | null = got && want[model] === 'drive' ? (({ roomWhy: _r, ...o }) => ({ ...o, where: 'drive' as const }))(got) : got;
    // A node installed onto its own drive holds no models in memory (no roomWhy: it has no such folder): a copy on its
    // drive, once, stays there for every start after. A hire set to "load to ram" is never copied to the drive instead.
    const toDrive = !!offer && offer.where === 'drive' && !offer.roomWhy && want[model] !== 'memory';
    const why = !offer ? `this PC has no copy of it to send, or "${pc.name}" takes no models now` : offer.where !== 'memory' && !toDrive ? `it does not fit the memory free on "${pc.name}" now` : '';
    if (why) {
      if (!aheadSaid.has(`${key} ${why}`)) {
        aheadSaid.add(`${key} ${why}`);
        deps.say(`${name} was not streamed back to "${pc.name}" yet: ${why}. It is tried again at its next hello, and before a chat that needs it.`);
      }
      continue;
    }
    aheadTried.add(key);
    const sent = await deps.send(offer!);
    if (sent.status === 200) {
      deps.say(toDrive ? `${offer!.name}: "${pc.name}" does not have it, so it is copied to its drive now, once (a hire works on it).` : `${offer!.name}: "${pc.name}" started without it, so it is streamed back into its memory now, before anyone asks (a hire works on it).`);
      return offer!.model;
    }
    // Refused (another stream there, the PC busy): tried again at a later hello.
    aheadTried.delete(key);
    deps.say(`${offer!.name} was not streamed back to "${pc.name}" yet: ${String((sent.body as { error?: unknown }).error ?? 'it could not be sent')}`);
    return '';
  }
  return '';
}

/** Forgets every round (tests). */
export function forgetAhead(): void {
  aheadTried.clear();
  aheadSaid.clear();
  aheadBusy.clear();
}

/**
 * A Bootable USB stick has said hello, and a hire here works on a model it no longer holds (its memory folder is empty
 * at every start): that model is streamed back into its memory now, before anyone asks, so it is there by the time it
 * is wanted. Only on a stick, only into memory with room, once for each start of that stick (a model deleted there on
 * purpose during the same run is not brought back), and one at a time (streamAheadRound). Never throws.
 */
export function streamAheadOnHello(r: Remote, h: Hello, deps: { round?: typeof streamAheadRound; load?: (pc: string, model: string) => Promise<unknown>; drop?: (pc: string, model: string) => Promise<unknown>; heldByCluster?: boolean } = {}): void {
  if (h.usb !== true || !h.up?.since || h.guest) return;
  // A stick that lends its memory now: the models in its RAM no hire set to "load to ram" uses are given back, once each.
  for (const id of stick.dropOnLend(r.id, h, d.staff.list())) {
    const key = `${r.id} ${h.up.since} drop ${id}`;
    if (aheadTried.has(key)) continue;
    aheadTried.add(key);
    log.info('stick', `${id}: let go from the RAM of ${pcLog(r)} while it lends its memory (no hire has it set to load to ram there; it is streamed again when a chat needs it).`);
    void (deps.drop ?? ((pc: string, model: string) => dropFromStick(r, model)))(r.id, id).catch(() => undefined);
  }
  if (aheadBusy.has(r.id) || transfers.view().some(t => t.pc === r.id && t.state === 'working')) return;
  // What each hire's choice wants there (src/stickmodel.ts): "Stream on demand" (the default) sends nothing now.
  const plan = stick.aheadPlan(r.id, r.name, h, d.staff.list(), model => d.chatList().find(x => brains.sameModel(x.name, model.replace(/\.gguf$/i, '')))?.bytes ?? 0);
  for (const s of plan.skipped) {
    const key = `${r.id} ${h.up.since} ${s.model} ${s.why}`;
    if (aheadSaid.has(key)) continue;
    aheadSaid.add(key);
    log.info('stick', `${s.model} was not saved to the drive of ${pcLog(r)}: ${s.why}. It is streamed into its RAM when a chat needs it.`);
  }
  // "Stream model, load to ram when pc is on": once it is there, it is loaded (once each start), never while the stick
  // lends its memory or is busy.
  const busy = stick.loadWhy(cardName(r), h, deps.heldByCluster ?? clusterHeld(r.id));
  for (const model of busy ? [] : plan.load.slice(0, 1)) {
    const key = `${r.id} ${h.up.since} load ${model}`;
    if (aheadTried.has(key)) continue;
    aheadTried.add(key);
    log.info('stick', `${model}: loaded on ${pcLog(r)} now, so the first chat does not wait (a hire has it set to load to ram there).`);
    void (deps.load ?? ((pc: string, m: string) => loadOn({ pc, model: m })))(r.id, model).catch(() => undefined);
  }
  if (!plan.send.length) return;
  const want: Record<string, 'memory' | 'drive'> = {};
  for (const s of plan.send) if (s.where) want[s.model] = s.where;
  aheadBusy.add(r.id);
  void (deps.round ?? streamAheadRound)({ id: r.id, name: r.name, since: h.up.since }, plan.send.map(s => s.model), {
    offer: loadBackOffer,
    send: o => sendTo({ pc: o.pc, kind: 'chat', model: o.model, where: o.where }),
    say: line => log.info('stick', line),
  }, want).catch(() => '').finally(() => aheadBusy.delete(r.id));
}
helloHooks.push(streamAheadOnHello);

/** Deletes a model streamed into a stick's RAM (the stick's own check refuses one loaded or in use). */
async function dropFromStick(r: Remote, id: string): Promise<void> {
  await wireFor(r).ask('/worker/model-remove', { kind: 'chat', id });
}

/**
 * A hire's model was streamed into a Bootable USB stick's memory, and the stick was turned off or restarted since (its
 * memory folder is empty at every start): the same model on this PC is streamed there again, the chat told how far it
 * is, and this waits until that PC lists it. Only a stick (it forgets by design, so a deliberate delete is not undone on
 * a Windows PC) and only into memory with room. Throws what went wrong; Stop stops the stream.
 */
export async function streamBack(offer: LoadBack, stage: (text: string) => void, signal: AbortSignal): Promise<void> {
  if (offer.where !== 'memory' || lastHello(offer.pc)?.usb !== true) {
    // A stick whose memory is full of other streamed models: said, not left as "it may have been deleted" (1 Dec).
    if (offer.roomWhy && lastHello(offer.pc)?.usb === true) throw new Error(`${offer.name} is not in the memory of "${offer.pcName}" any more, and it does not fit there now: ${offer.roomWhy}. Let go of a model streamed there (move its hire to another model, or delete it in Network), or copy this one to its drive instead`);
    throw new Error('not a model a stick holds in memory');
  }
  // Already on its way (streamed ahead when the stick said hello): that stream is waited for, not a second one.
  const going = transfers.view().find(t => t.pc === offer.pc && t.kind === 'send' && t.state === 'working' && t.what === offer.name);
  let id = going?.id ?? '';
  if (!going) {
    const sent = await sendTo({ pc: offer.pc, kind: 'chat', model: offer.model, where: 'memory' });
    if (sent.status !== 200) throw new Error(String((sent.body as { error?: unknown }).error ?? 'it could not be sent'));
    id = (sent.body as { transfer: { id: string } }).transfer.id;
  }
  // Stop ends only a stream this call started; one it joined (streamed ahead, or another chat's) goes on, and this
  // only stops waiting. A Stop pressed while the send was being asked is not missed.
  const mine = !going;
  const stop = () => { if (mine) transfers.stop(id); };
  if (signal.aborted) {
    stop();
    throw new Error('Stopped.');
  }
  signal.addEventListener('abort', stop, { once: true });
  try {
    let told = -1;
    for (;;) {
      await new Promise(r => setTimeout(r, 1000));
      if (signal.aborted) break;
      const t = transfers.view().find(x => x.id === id);
      if (!t) throw new Error('the stream was lost from the list');
      if (t.state === 'done') break;
      if (t.state !== 'working') throw new Error(t.said || 'the stream stopped');
      const pct = t.bytes ? Math.floor((t.done / t.bytes) * 100) : 0;
      if (pct >= told + 10 || told < 0) {
        told = pct;
        stage(`${offer.name} is not in the memory of "${offer.pcName}" any more (it was restarted, or let go of it): streaming it there again, ${pct}% of ${GBs(offer.bytes)}…`);
      }
    }
  } finally {
    signal.removeEventListener('abort', stop);
  }
  if (signal.aborted) throw new Error('Stopped.');
  // Its hello is read again until it lists the model, so the chat does not ask on the list from before. One try with a
  // 10 s limit was not enough with the stick busy answering another chat: the chat then said the model "may have been
  // deleted" right after it arrived (1 Dec, 2.2.17).
  const r = (await d.store.settings()).remotes.find(x => x.id === offer.pc);
  if (r && !(await heldAfterStream(() => hello(r, 15_000), offer.model, signal))) {
    throw new Error(`${offer.name} reached "${offer.pcName}", but it has not said so yet (it may be busy answering): press Send again in a moment`);
  }
}

/**
 * Asks a PC's hello until it lists `model` (as its own file), up to `ms`; false when it never did. A hello that fails or
 * is slow is asked again after a short wait. Matched by file name: this PC's id for a model in its other models folder
 * is "*\/name.gguf", and that PC lists the file as "name.gguf" (1 Dec, 2.2.18: the stick listed gemma 4 s after the
 * stream, and the chat still waited the whole minute and said it had not arrived).
 */
export async function heldAfterStream(ask: () => Promise<{ models: { id: string }[] }>, model: string, signal?: AbortSignal, ms = 60_000, wait = 2000): Promise<boolean> {
  const until = Date.now() + ms;
  const fileOf = (id: string) => id.replace(/\\/g, '/').split('/').pop()!.toLowerCase();
  const want = fileOf(model);
  for (;;) {
    if (signal?.aborted) throw new Error('Stopped.');
    const h = await ask().catch(() => null);
    if (h?.models.some(x => fileOf(x.id) === want)) return true;
    if (Date.now() + wait > until) return false;
    await new Promise(res => setTimeout(res, wait));
  }
}

/**
 * Moves one of this PC's models to a linked PC: sent (the same path as Send a copy), then checked byte for byte (size and
 * SHA-256, both PCs hashing the same ranges), and only then deleted here. Whatever goes wrong first leaves this PC's
 * files as they were: a stop, a dropped link, no room there, a wrong size or a range that differs. Nothing is ever asked
 * to be deleted on the other PC, so its app lock PIN is not involved.
 */
export const moveTo = (b: Record<string, unknown>) => begin('move', b);

/** What moveTo starts, checked now. */
async function movePlan(b: Record<string, unknown>): Promise<Plan> {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more. Close this window and open it again.' } };
  const kind = b.kind === 'image' ? 'image' : 'chat';
  const model = String(b.model ?? '');
  const pc = (await netPcs()).find(x => x.id === r.id)!;
  const why = carry.moveWhy(pc);
  if (why) return { status: 409, body: { error: `${why.charAt(0).toUpperCase()}${why.slice(1)}.` } };
  const gap = kind === 'chat' ? d.carry.chatMissing?.(model) ?? null : null;
  if (gap) return { status: 409, body: { error: carry.incompleteWhy(gap.name, gap.missing, 'moved') } };
  const files = kind === 'image' ? d.carry.pictureFiles(model) : d.carry.chatFiles(model);
  if (!files?.length) return { status: 404, body: { error: 'That model is not on this PC any more (or it is an Ollama model, which cannot be moved).' } };
  // Refused now, before gigabytes are copied for a model that could not be removed here at the end.
  const block = (await d.removeBlock?.(kind, model)) ?? '';
  if (block) return { status: 409, body: { error: block } };
  if (!d.removeModel) return { status: 409, body: { error: 'This PC cannot remove a model here, so nothing is moved.' } };
  const name = kind === 'image' ? (d.pictureModels().find(m => m.id === model)?.name.replace(/\s*\(.*\)$/, '') ?? model) : (d.chatList().find(m => m.id === model)?.name ?? model);
  const total = files.reduce((n, f) => n + f.bytes, 0);
  const w = wireFor(r);
  return { meta: { kind: 'move', what: name, pc: r.id, pcName: labelOf(r) }, run: async (progress, signal) => {
    progress({ stage: 'send', done: 0, bytes: total });
    const sending = timed(progress);
    await carry.push(w, { kind, model, name, files, progress: sending.progress, signal });
    const went = sending.took();
    progress({ stage: 'check', done: 0, bytes: total });
    const checking = Date.now();
    // G3: the copy that failed is set aside there (as <name>.failed), so it is never listed or counted as another copy
    // of this model, and a later Delete here is never told it is safe because of it. An older TOMLIN there cannot.
    let aside = '';
    const sentFiles = files.map(f => ({ name: f.name, bytes: f.bytes }));
    const onBad = async (k: number) => {
      const a = await w.ask('/worker/carry-aside', { kind, model, name, files: sentFiles, file: k }).catch(() => null);
      aside = a?.aside === true ? String(a.file ?? '') : '';
    };
    // A range that differs is read again on both PCs, then both whole files are held against the list of published
    // files: the words say which side is damaged when that is known, and never to delete a file that is not proved so.
    let which: carry.SentVerdict | null = null;
    const onWhich = (v: carry.SentVerdict) => void (which = v);
    const sums: { name: string; bytes: number; sha256: string }[] = [];
    const onWhole = (k: number, sha256: string) => void sums.push({ name: files[k].name, bytes: files[k].bytes, sha256 });
    let disk = false;
    const onDisk = (all: boolean) => void (disk = all);
    let diff: carry.RangeDiff | null = null;
    const bad = await carry.verifySent(w, { kind, model, name, files, progress, signal, onDiff: x => void (diff = x), onBad, onWhich, onWhole, onDisk, published: await publishedFor(kind, name, model) });
    await logCheck(w, { ok: !bad, how: 'move', name, bytes: total, ranges: rangesOf(files), sent: went, checkMs: Date.now() - checking, ...(bad ? failNote(bad, diff, r.name) : {}) }, pcLog(r));
    if (bad) throw Object.assign(new Error(carry.withDiff(failedWords({ pc: cardName(r), bad, aside, which, move: true }), diff, cardName(r))), { diff });
    const risk = await removeRisk(kind, model, name, files.length, sums);
    if (risk) {
      log.warn('carry', `Move of ${name} to ${pcLog(r)}: kept on this PC: ${risk}`);
      return `${name} is on "${cardName(r)}" now and matched this PC's file byte for byte, but it stays on this PC: ${risk}. Check the copy on "${cardName(r)}" before you delete either (Model storage, or a model check with --hash).`;
    }
    // Proved alike on both PCs, and nothing says this PC's read was wrong: listed there from now (with a risk it is
    // not said, so the copy there is listed only once nothing has read it for a while, src/checking.ts).
    await sayChecked(w, { kind, model, name, files: sentFiles });
    // Only the files sent and checked go here: when any other file of the model is here, none do.
    const gone = await d.removeModel!(kind, model, files.map(f => f.name));
    if (gone.status !== 200) return `${name} is on "${cardName(r)}" now, copied and checked, but it stays on this PC: ${String(gone.body.error ?? 'it could not be removed')} Delete it here when you are ready.`;
    return `${name} is on "${cardName(r)}" now, ${checkedWords(disk)}, and removed from this PC (${GBs(total)} freed).`;
  } };
}

/**
 * Where else each of the given models is held (linked PCs' model lists as their last hello said them, and Backups only
 * PCs' lists kept apart), for the confirm before a delete and for Free up space. `pc`: 'here' (default) or a linked PC's id
 * when the models are that PC's. A place that cannot be read says so (src/modelcopies.ts); nothing is guessed.
 */
export async function copiesOn(b: Record<string, unknown>) {
  const asked = (Array.isArray(b.models) ? b.models : []).slice(0, 300).map(x => (x && typeof x === 'object' ? x : {}) as Record<string, unknown>);
  const pcs = await netPcs();
  const onPc = typeof b.pc === 'string' && b.pc && b.pc !== 'here' ? b.pc : null;
  const from = onPc ? pcs.find(x => x.id === onPc) : null;
  if (onPc && !from) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  const mine: modelcopies.HereModels = {
    name: 'This PC',
    models: [
      ...d.chatList().filter(m => !m.id.startsWith('ollama:')).map(m => ({ kind: 'chat' as const, id: m.id, bytes: m.bytes })),
      ...d.pictureModels().filter(m => m.installed).map(m => ({ kind: 'image' as const, id: m.id, bytes: m.bytes ?? 0 })),
    ],
  };
  const copies: Record<string, modelcopies.Copies & { ask: string; staff: string; staffWarning: string; summary: string }> = {};
  for (const x of asked) {
    const kind = x.kind === 'image' ? 'image' : 'chat';
    const id = String(x.id ?? '').slice(0, 300);
    const known = (from ? (from.models.length ? from.models : from.held ?? []) : mine.models).find(m => m.kind === kind && m.id === id);
    const c = modelcopies.copiesOf({ kind, id, bytes: known?.bytes ?? 0 }, pcs, from ? { skip: from.id, here: mine } : {});
    // The hires on it (this PC's, and a linked PC's own: it says them in its hello), told in the same message as the copies.
    const staff = staffLines({ mine: assignedTo(d.staff.list(), from ? `remote:${from.id}:${id}` : id), theirs: from ? (known as { assigned?: Assigned[] } | undefined)?.assigned ?? null : undefined, pcName: from?.name });
    copies[`${kind}:${id}`] = { ...c, staff: staff.note, staffWarning: staff.warning, summary: [staff.note, c.words].filter(Boolean).join(' '), ask: [staff.note, staff.warning, modelcopies.deleteWords(c, !from)].filter(Boolean).join(' ') };
  }
  // Where a model of this PC could be moved now, and why the others cannot take it (a model on a linked PC is not moved from here).
  // Each with what tells it apart in a tile (RAM, graphics card, free space as its hello said them). The free space is
  // the drive the model would be written to there (its models folder's), not its backup disk (carry.modelRoom).
  const targets = from ? [] : pcs.filter(pc => !carry.moveWhy(pc)).map(pc => ({ id: pc.id, name: pc.name, backup: pc.backupsOnly === true, ...specsOf(pc.memory), disk: carry.modelRoom(pc) }));
  const refused = from ? [] : pcs.filter(pc => carry.moveWhy(pc)).map(pc => ({ id: pc.id, name: pc.name, why: carry.moveWhy(pc) }));
  return { status: 200, body: { copies, targets, refused } };
}

/**
 * Download to a linked PC (Download, To that PC, on the Models page): that PC adds it to its own downloads list and
 * downloads it itself, from the internet, into its own models folder; nothing passes through this PC. Followed here as a transfer (Models on my other PCs
 * shows it, with Stop), asking that PC how far it is every 2 seconds.
 */
export const fetchOn = (b: Record<string, unknown>) => begin('fetch', b);

/** What fetchOn starts, checked now. `again`: that PC went off and came back, so it is asked how the download stands first. */
async function fetchPlan(b: Record<string, unknown>, again = false): Promise<Plan> {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more. Open Network to link it again.' } };
  const pc = (await netPcs()).find(x => x.id === r.id)!;
  const why = carry.fetchWhy(pc);
  if (why) return { status: 409, body: { error: `${why.charAt(0).toUpperCase()}${why.slice(1)}.` } };
  const image = b.kind === 'image';
  const ask = image ? { kind: 'image', id: String(b.id ?? '') } : { kind: 'chat', repo: String(b.repo ?? ''), rev: String(b.rev ?? ''), name: String(b.name ?? '') };
  const what = String(b.what ?? '').slice(0, 120) || (image ? ask.id : ask.name) || 'A model';
  const w = wireFor(r);
  return { meta: { kind: 'fetch', what, pc: r.id, pcName: labelOf(r) }, run: (progress, signal) => followFetch(w, { ask, what, pcName: labelOf(r), progress, signal, again }) };
}

/**
 * Asks a linked PC to load one of its chat models now, before any question (a hire just moved there), or with
 * `only: 'state'` how that load stands: { state: 'loaded' | 'loading' | 'failed' | 'none', error? }. A PC on a TOMLIN
 * from before this door answers 'old': the model loads at the first message, as it always has.
 */
export async function loadOn(b: Record<string, unknown>) {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more. Open Network to link it again.' } };
  try {
    const a = await wireFor(r).ask('/worker/load', { model: String(b.model ?? '').slice(0, 300), ...(b.only === 'state' ? { only: 'state' } : {}) });
    const state = a.state === 'loaded' || a.state === 'loading' || a.state === 'failed' ? a.state : 'none';
    return { status: 200, body: { state, ...(typeof a.error === 'string' && a.error ? { error: a.error.slice(0, 600) } : {}) } };
  } catch (e) {
    const { status, said } = e as { status?: number; said?: string };
    if (status === 404) return { status: 200, body: { state: 'old' } };
    return { status: status === 403 || status === 503 ? status : 409, body: { error: said || (e as Error).message } };
  }
}

/**
 * Sends the CUDA runner to a linked PC with an NVIDIA card: downloaded here first when its zips are not here (checked,
 * then kept for the next PC), sent in sealed pieces, then checked and unpacked there (src/runnerpush.ts).
 */
export const runnerTo = (b: Record<string, unknown>) => begin('runner', b);

/** What runnerTo starts, checked now. */
async function runnerPlan(b: Record<string, unknown>): Promise<Plan> {
  const id = String(b.id ?? '');
  const pin = d.runner.runtimes.pins[id];
  // A runner that PC pins and this one does not (the crash notice suggests from that PC's own list): this PC has nothing to send.
  if (!pin && /^(llama|sd)-cuda\d{0,2}$/.test(id)) return { status: 409, body: { error: `This PC's TOMLIN does not pin ${id}, so it cannot send it: update TOMLIN on this PC first, or download it on that PC (Models, Model runners).` } };
  if (!pin || pin.device !== 'cuda' || (pin.engine !== 'llama' && pin.engine !== 'sd')) return { status: 400, body: { error: 'Only the NVIDIA (CUDA) runners can be sent to a linked PC; the others come with TOMLIN.' } };
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more. Open Network to link it again.' } };
  const pc = (await netPcs()).find(x => x.id === r.id)!;
  const why = runnerpush.sendRunnerWhy({ ...pc, runner: pc.runner ?? null }, id);
  if (why) return { status: 409, body: { error: why } };
  const w = wireFor(r);
  const rt = d.runner.runtimes;
  const total = pin.parts.reduce((n, p) => n + p.bytes, 0);
  return { meta: { kind: 'runner', what: pin.name, pc: r.id, pcName: labelOf(r) }, run: async (progress, signal) => {
    if (!rt.zipsHerePin(id)) {
      progress({ stage: 'get', done: 0, bytes: total });
      await rt.fetchZipsPin(id, p => progress({ done: p.got, bytes: p.bytes }), signal);
    }
    progress({ stage: 'send', done: 0, bytes: total });
    const files = pin.parts.map((p, k) => ({ path: rt.zipOfPin(id, k), bytes: p.bytes, sha256: p.sha256 }));
    const sent = await runnerpush.pushRunner(w, { id, files, progress, signal });
    if (sent === 'had') return `"${cardName(r)}" has ${pin.name} already.`;
    return `${pin.name} is on "${cardName(r)}" now, checked and unpacked: the next model loaded there uses it. Its files stay on this PC (${GBs(total)}) for another PC; Remove takes them away.`;
  } };
}

/**
 * A hire left a model that was streamed into a linked PC's memory ("Stream on demand"): when no hire here uses it any
 * more, nobody there was given it, and it is not loaded, it is deleted there, so its RAM is free for the next model. Only
 * on a Bootable USB stick, where this PC's admin link deletes without a PIN; anything else is left as it is. Gives back
 * what was said, or ''.
 */
export async function freeStreamLeft(ref: string | null | undefined, stillUsed: (ref: string) => boolean): Promise<string> {
  const b = brains.parseRef(ref ?? '');
  if (b.kind !== 'remote' || !b.model || stillUsed(ref!)) return '';
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  const h = r ? lastHello(r.id) : null;
  const m = h?.models.find(x => x.id === b.model && x.kind === 'chat');
  if (!r || !h || !h.usb || !m || m.memory !== true || m.loaded || (m.assigned?.length ?? 0) > 0) return '';
  try {
    await wireFor(r).ask('/worker/model-remove', { kind: 'chat', id: m.id });
    const said = (pc: string) => `${m.name} was let go from the memory of ${pc}: no hire uses it now.`;
    console.log(said(pcLog(r)));
    return said(`"${cardName(r)}"`);
  } catch (e) {
    console.log(`${m.name} stays in the memory of ${pcLog(r)}: ${(e as Error).message}`);
    return '';
  }
}

/**
 * A hire moved off (or let go from) a model on a linked PC that no hire here uses now: that PC is asked to let it go if
 * it loaded it only for this PC and it is idle (src/jobrun/node.ts letGoHere). A worker nobody sits at keeps a model
 * loaded for linked PCs until it is told, so it held the memory until a restart. An older PC without the door, or one
 * that is off, is left as it is. Gives back what was said, or ''.
 */
export async function letGoOn(ref: string | null | undefined, kind: 'chat' | 'image', stillUsed: (ref: string) => boolean): Promise<string> {
  const b = brains.parseRef(ref ?? '');
  if (b.kind !== 'remote' || !b.model || stillUsed(ref!)) return '';
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return '';
  try {
    const a = await wireFor(r).ask('/worker/let-go', { kind, model: b.model });
    const said = a.letGo === true ? String(a.said ?? '') : '';
    if (said) console.log(said);
    return said;
  } catch {
    return '';
  }
}

/**
 * What is said of a delete on a linked PC whose answer was lost on the way (stable review N5), by what is there now
 * (`there`: the model's files are still there, are gone, or null: it could not be looked at). The delete is asked once
 * only: asked again after a lost answer, it was refused (the model was gone, or a typed PIN used), and a move said the
 * model "stays" on that PC when it had been deleted.
 */
export function lostRemoveAnswer(pcName: string, there: boolean | null): { status: number; body: { said?: string; error?: string; unknown?: true } } {
  if (there === false) return { status: 200, body: { said: `Deleted from "${pcName}" (its answer was lost on the way, but the model is no longer there).` } };
  if (there === true) return { status: 409, body: { error: `"${pcName}" did not answer in time, and the model is still there. Try again.` } };
  return { status: 409, body: { error: `The connection to "${pcName}" was lost as it was asked to delete the model, and it could not be looked at since, so it is not known here whether it was deleted. Look at it on Model storage for "${pcName}" before you try again.`, unknown: true } };
}

/** A delete that never reached that PC (round 2 F8). */
export const offRemoveWords = (pcName: string) => `"${pcName}" is off or not on the network now, so the model was not deleted there. Try again once it is on.`;

/** That PC's own words for a model it does not have (src/carry.ts shared): the files are gone. */
export const NOT_THERE = /^that model is not on ".*" any more\.$/;

/** Whether a model's files are still on a linked PC: asked of its copy door (null: that could not be told). */
async function filesThere(r: Remote, kind: 'chat' | 'image', model: string): Promise<boolean | null> {
  try {
    const a = await wireFor(r, { once: true }).ask('/worker/carry-files', { kind, model });
    return Array.isArray(a.files) && a.files.length > 0;
  } catch (e) {
    return NOT_THERE.test(String((e as { said?: unknown }).said ?? '')) ? false : null;
  }
}

/**
 * Deletes a model from a linked PC's disk (kind and id only; that PC checks the id against its own models and its
 * owner's "Accept models from linked PCs" tick, and refuses a hidden, loaded or Ollama model in its own words).
 */
export async function removeModelOn(b: Record<string, unknown>) {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more. Open Network to link it again.' } };
  const pc = (await netPcs()).find(x => x.id === r.id)!;
  const why = carry.removeWhy(pc);
  if (why) return { status: 409, body: { error: `${why.charAt(0).toUpperCase()}${why.slice(1)}.` } };
  try {
    const sent = await pinTyped(b, keyIdHeld(r), r);
    // `files`: the end of a move, the file names it copied and checked: that PC deletes only those, and none when it holds more.
    const proved = Array.isArray(b.files) ? { files: b.files.filter((x): x is string => typeof x === 'string') } : {};
    // Sent once (N5): its answer lost, what is there is looked at below rather than asking again.
    const a = await wireFor(r, { once: true }).ask('/worker/model-remove', { kind: b.kind === 'image' ? 'image' : 'chat', id: String(b.id ?? ''), ...proved, ...sent });
    await ownPinTaken(sent, r);
    log.info('storage', `${String(b.id ?? 'A model')} deleted from ${pcLog(r)}${proved.files ? ' at the end of a move' : ''}.`);
    // That PC says "this PC" of itself: here it is named (1 Dec: a stick's delete read as one on the admin PC).
    return { status: 200, body: { said: String(a.said ?? `Deleted from "${cardName(r)}".`).replace(/\bfrom this PC\b/, `from "${cardName(r)}"`) } };
  } catch (e) {
    // It never reached that PC (off, asleep, or not on the network): nothing was deleted, said so.
    if (unreached(e) && isOff(e)) return { status: 409, body: { error: offRemoveWords(cardName(r)) } };
    if (unreached(e)) {
      const there = await filesThere(r, b.kind === 'image' ? 'image' : 'chat', String(b.id ?? ''));
      log.info('storage', `The answer to deleting ${String(b.id ?? 'a model')} from ${pcLog(r)} was lost; looked at since: ${there === null ? 'not known' : there ? 'still there' : 'gone'}.`);
      return lostRemoveAnswer(cardName(r), there);
    }
    const { status, said, data } = e as { status?: number; said?: string; data?: Record<string, unknown> };
    // Its app lock PIN is asked on this page and checked there (a wrong one is counted there, per link).
    if (data?.needPin === true) return { status: 403, body: { error: said || (e as Error).message, needNodePin: true } };
    if (status === 403 && said) return { status: 403, body: { error: said } };
    return { status: status === 400 || status === 404 ? status : 409, body: { error: (e as Error).message } };
  }
}

/**
 * Deletes a file a linked PC set aside after a send failed its check (<name>.failed in its models folder, never listed
 * as a model there): Model storage shows it from that PC's hello. As removeModelOn: that PC's "Accept models from linked
 * PCs" tick and its app lock PIN typed here; only the file name crosses, and that PC deletes only a .failed file it lists.
 */
export async function removeFailedOn(b: Record<string, unknown>) {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more. Open Network to link it again.' } };
  const name = failedName(b.name);
  if (!name) return { status: 400, body: { error: 'Only a file set aside after a failed check (its name ends in .failed) can be deleted this way.' } };
  const pc = (await netPcs()).find(x => x.id === r.id)!;
  const why = carry.removeWhy(pc);
  if (why) return { status: 409, body: { error: `${why.charAt(0).toUpperCase()}${why.slice(1)}.` } };
  try {
    const sent = await pinTyped(b, keyIdHeld(r), r);
    const a = await wireFor(r, { once: true }).ask('/worker/failed-remove', { name, ...sent });
    await ownPinTaken(sent, r);
    log.info('storage', `${name} (set aside after a failed check) deleted from ${pcLog(r)}.`);
    return { status: 200, body: { said: String(a.said ?? `Deleted from "${cardName(r)}".`).replace(/\bfrom this PC\b/, `from "${cardName(r)}"`) } };
  } catch (e) {
    if (unreached(e) && isOff(e)) return { status: 409, body: { error: offRemoveWords(cardName(r)) } };
    if (unreached(e)) return { status: 409, body: { error: `The answer from "${cardName(r)}" was lost, so whether ${name} was deleted is not known. Press Look again on Model storage in a moment.` } };
    const { status, said, data } = e as { status?: number; said?: string; data?: Record<string, unknown> };
    if (data?.needPin === true) return { status: 403, body: { error: said || (e as Error).message, needNodePin: true } };
    if (status === 403 && said) return { status: 403, body: { error: said } };
    return { status: status === 400 || status === 404 ? status : 409, body: { error: (e as Error).message } };
  }
}

/**
 * Changes a linked PC's sharing permissions from here (src/permset.ts): that PC checks its owner's tick "Allow host to test
 * and change model run settings" and its app lock PIN typed here (`nodePin`), or this PC's admin key when it holds it. One PC,
 * one change per call; `set` is { lend: true, plainLinks: false, ... }.
 */
export async function permSetOn(b: Record<string, unknown>) {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more. Open Network to link it again.' } };
  let h: Hello;
  try {
    h = await hello(r, 5000);
  } catch (e) {
    return { status: 502, body: { error: `"${cardName(r)}" could not be reached (${(e as Error).message}).` } };
  }
  if (!Array.isArray(h.can) || !h.can.includes(PERM_CAN)) return { status: 409, body: { error: `"${cardName(r)}" runs a TOMLIN whose permissions cannot be changed from another PC: update it first.` } };
  if (h.allow?.tune !== true) return { status: 409, body: { error: `"${cardName(r)}" does not let a host change its permissions: its owner ticks "Allow host to test and change model run settings" there (This PC, Sharing and cluster permissions).` } };
  try {
    const sent = await pinTyped(b, keyIdHeld(r), r);
    const a = await wireFor(r).ask(PERM_DOOR, { ...sent, set: b.set });
    await ownPinTaken(sent, r);
    return { status: 200, body: { said: String(a.said ?? `"${cardName(r)}" saved its permissions.`), now: a.now ?? null } };
  } catch (e) {
    const { status, said, data } = e as { status?: number; said?: string; data?: Record<string, unknown> };
    // Its app lock PIN is asked on this page and checked there (a wrong one is counted there, per link).
    if (data?.needPin === true) return { status: 403, body: { error: said || (e as Error).message, needNodePin: true } };
    if (said && status) return { status, body: { error: said } };
    return { status: status === 400 || status === 404 ? status : 409, body: { error: (e as Error).message } };
  }
}

/**
 * Turns one linked PC off (src/poweroff.ts): that PC checks its owner's tick (on unless unticked), that nobody is using it,
 * and its app lock PIN typed here (`nodePin`). One PC per call: a cluster is turned off by asking each of its PCs in turn.
 */
export async function powerOffOn(b: Record<string, unknown>) {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more. Open Network to link it again.' } };
  const pc = (await netPcs()).find(x => x.id === r.id)!;
  const why = carry.powerOffWhy(pc);
  if (why) return { status: 409, body: { error: `${why.charAt(0).toUpperCase()}${why.slice(1)}.` } };
  try {
    const sent = await pinTyped(b, keyIdHeld(r), r);
    const a = await wireFor(r).ask('/worker/power-off', { ...sent, [HELD_KNOWN]: true, ...(b.anyway === true ? { anyway: true } : {}), ...(b.anywayInUse === true ? { anywayInUse: true } : {}), ...(b.anywayHeld === true ? { anywayHeld: true } : {}) });
    await ownPinTaken(sent, r);
    log.info('power', `${pcLog(r)} was asked from here to turn off${b.anyway === true || b.anywayInUse === true || b.anywayHeld === true ? ' (Shut down anyway)' : ''}: it said yes.`);
    return { status: 200, body: { said: String(a.said ?? `"${cardName(r)}" is turning off.`) } };
  } catch (e) {
    const { status, said, data } = e as { status?: number; said?: string; data?: Record<string, unknown> };
    // Said in the log too: two refusals once left no trace on either PC, and the page's words were missed.
    if (data?.needPin !== true) log.info('power', `${pcLog(r)} was asked from here to turn off: it said no (${String(said || (e as Error).message).slice(0, 300)})`);
    // Its app lock PIN is asked on this page and checked there (a wrong one is counted there, per link).
    if (data?.needPin === true) return { status: 403, body: { error: said || (e as Error).message, needNodePin: true } };
    // Busy with work for linked PCs, or (a Linux PC with no desktop) a terminal in use there: the page offers Shut down anyway for each.
    if (said && status) return { status, body: { error: said, ...(data?.busy === true ? { busy: true } : {}), ...(data?.inUse === true ? { inUse: true } : {}), ...(data?.held === true ? { held: true } : {}) } };
    return { status: status === 400 || status === 404 ? status : 409, body: { error: (e as Error).message } };
  }
}

/** Takes the CUDA runner away from a linked PC (Vulkan runs its models again from the next load). */
export async function runnerOff(b: Record<string, unknown>) {
  const id = String(b.id ?? '');
  const pin = d.runner.runtimes.pins[id];
  if (!pin || pin.device !== 'cuda' || pin.engine !== 'llama') return { status: 400, body: { error: 'Only the NVIDIA (CUDA) chat runner can be taken away from a linked PC.' } };
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more. Open Network to link it again.' } };
  try {
    await wireFor(r).ask('/worker/runner-remove', { id });
  } catch (e) {
    return { status: 409, body: { error: (e as Error).message } };
  }
  return { status: 200, body: { said: `${pin.name} was taken away from "${cardName(r)}": its models run on the graphics chip (Vulkan) from their next load.` } };
}

/**
 * Web on, the model on a linked PC runs with a context too small for pages: that PC is asked to run it with a larger
 * one (its owner's tick for run settings decides, /worker/ctx-set), and what happened is said in plain words. `ref` is the
 * hire's brain reference (remote:<pc>[:<model>]). Null when nothing is needed; `ctx` is the context to plan with.
 */
export async function widenFar(ref: string): Promise<{ ctx: number; words: string } | { note: string } | null> {
  const at = brains.parseRef(ref);
  if (at.kind !== 'remote') return null;
  const remotes = (await d.store.settings()).remotes;
  const r = remotes.find(x => x.id === at.pc);
  if (!r) return null;
  // The PC by the name this PC shows it by (its own name may be "Worker PC", the same on several PCs).
  const name = brains.pcLabels(remotes)[r.id] ?? r.name;
  const pick = (h: Hello) => (at.model ? h.models.find(m => m.id === at.model && m.kind !== 'image') : h.models.find(m => m.loaded && m.kind !== 'image'));
  // What it said a moment ago (the chat's own hello, review C9) settles it when its context is already large enough;
  // anything to change is asked afresh, as before.
  const recent = freshHello(r.id);
  if (recent && (pick(recent)?.ctx ?? 0) >= WEB_CTX) return null;
  let h: Hello;
  try {
    h = await hello(r, 5000);
  } catch {
    return null;
  }
  const sh = pick(h);
  if (!sh || sh.ctx >= WEB_CTX) return null;
  const why = webCtxFarWhy(name, h.allow?.tune === true, h.can.includes('ctx-set'), sh.ctx);
  if (why) return { note: why };
  try {
    const a = await wireFor(r).ask('/worker/ctx-set', { model: sh.id, ctx: WEB_CTX });
    const ctx = Number(a.ctx) || sh.ctx;
    // That PC's own words may already say that pages fill it (src/webctx.ts planWebContext): said once, not twice.
    const said = a.said ? String(a.said) : '';
    if (a.changed !== true || ctx <= sh.ctx) return { note: `"${name}" keeps this model at ${sh.ctx.toLocaleString('en-GB')} tokens${said ? `: ${said}` : ''}${/fill it after a page or two/.test(said) ? '' : ' Pages will fill it after a page or two.'}` };
    return { ctx, words: webCtxFarWords(sh.ctx, ctx, name) };
  } catch (e) {
    return { note: `"${name}" could not be given a larger context for the web (${(e as { said?: string }).said || (e as Error).message}). Pages will fill ${sh.ctx.toLocaleString('en-GB')} tokens after a page or two.` };
  }
}

/**
 * Sets the Guessing model of one of a linked PC's chat models (its own settings there): only the two model ids are sent,
 * and that PC checks them against its own models and its owner's tick ("Allow host to test and change model run
 * settings"), saying why not in its own words.
 */
export async function runSetOn(b: Record<string, unknown>) {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more. Open Network to link it again.' } };
  const pc = (await netPcs()).find(x => x.id === r.id)!;
  const why = runset.tuneWhy(pc);
  if (why) return { status: 409, body: { error: `${why.charAt(0).toUpperCase()}${why.slice(1)}.` } };
  // How a model keeps its context there (cache type, RAM or card): only for a PC that says it can (2.1.10), so an older
  // one is never sent an ask it would read as a guessing model.
  const cacheAsk = b.cache !== undefined || typeof b.kvRam === 'boolean';
  if (cacheAsk && !runset.CACHE_TYPES.some(c => c === b.cache) && typeof b.kvRam !== 'boolean') return { status: 400, body: { error: 'Say f16, q8_0 or q4_0 for its context, or whether it is kept in RAM.' } };
  if (cacheAsk && !pc.can.includes('cache-set')) return { status: 409, body: { error: `"${pc.name}" runs an older TOMLIN that cannot change its context cache from here: update it there first.` } };
  // "Load even if it does not seem to fit": only for a PC that says it has the door, so an older one is never sent an
  // ask it would read as a guessing model.
  const forceAsk = typeof b.force === 'boolean';
  if (forceAsk && !pc.can.includes('force-set')) return { status: 409, body: { error: `"${pc.name}" runs an older TOMLIN that cannot be told to load a model that does not seem to fit: update it there first.` } };
  try {
    if (forceAsk) {
      const a = await wireFor(r).ask('/worker/run-set', { model: String(b.model ?? ''), force: b.force });
      return { status: 200, body: { said: String(a.said ?? 'Saved there.'), letGo: false } };
    }
    if (cacheAsk) {
      const a = await wireFor(r).ask('/worker/run-set', { model: String(b.model ?? ''), ...(runset.CACHE_TYPES.some(c => c === b.cache) ? { cache: b.cache } : {}), ...(typeof b.kvRam === 'boolean' ? { kvRam: b.kvRam } : {}) });
      // `loading`: that PC was loading the model with the old setting, and lets it go once that load is done.
      return { status: 200, body: { said: String(a.said ?? 'Saved there.'), letGo: a.letGo === true, ...(a.loading === true ? { loading: true } : {}) } };
    }
    // A runner (the crash notice's "Use this runner") or a guessing model: only ids cross, that PC checks them.
    const a = await wireFor(r).ask('/worker/run-set', typeof b.runner === 'string' || typeof b.fallback === 'boolean' ?{ model: String(b.model ?? ''), ...(typeof b.runner === 'string' ? { runner: b.runner.slice(0, 40) } : {}), ...(typeof b.fallback === 'boolean' ? { fallback: b.fallback } : {}) } : { model: String(b.model ?? ''), draft: String(b.draft ?? '') });
    return { status: 200, body: { said: String(a.said ?? 'Saved there.'), letGo: a.letGo === true } };
  } catch (e) {
    const { status, said } = e as { status?: number; said?: string };
    if (status === 403 && said) return { status: 403, body: { error: said } };
    return { status: status === 400 || status === 404 ? status : 409, body: { error: (e as Error).message } };
  }
}

/** The CUDA runner builds a linked PC says it pins, in words (the ids are from its hello). */
const FAR_RUNNER_NAMES: Record<string, string> = { 'llama-cuda': 'CUDA 12 runner', 'llama-cuda13': 'CUDA 13 runner' };

/**
 * What the chat settings of a hire whose model runs on linked PC `b.pc` (model `b.model` there) show: that PC's own
 * figures for the model, from its hello (its cores, the reading speed it measured, the context, cache, guessing model
 * and runner it keeps, which runners it has), and which of them can be changed from here (what its TOMLIN version has
 * doors for, and its owner's run-settings tick). Nothing is guessed: a figure an older PC does not tell is left out, and
 * `can` says what could not be read or saved there.
 */
export async function farSettings(b: Record<string, unknown>) {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more. Open Network to link it again.' } };
  let h: Hello;
  try {
    h = await hello(r, 5000);
  } catch (e) {
    return { status: 200, body: { pc: r.name, reachable: false, said: `"${cardName(r)}" is off or not answering, so its settings cannot be read now (${(e as Error).message}).` } };
  }
  const id = typeof b.model === 'string' ? b.model : '';
  const m = h.models.find(x => x.id === id && x.kind !== 'image') ?? null;
  const admin = r.role !== 'guest' && !h.guest;
  const tune = admin && h.allow?.tune === true && !h.away && h.can.includes('tune');
  const pins = Object.entries(h.runner?.pins ?? {}).filter(([k]) => k.startsWith('llama-'));
  const runners = pins.map(([pin, p]) => ({ pin, name: FAR_RUNNER_NAMES[pin] ?? pin, installed: p.state === 'installed', why: p.why || '' }));
  return { status: 200, body: {
    pc: r.name, reachable: true, version: h.version, away: !!h.away, guest: !admin,
    // Where the PC's own owner stands: nothing here can be saved until its run-settings tick is on.
    tune, tuneOff: admin && h.allow?.tune !== true,
    cpu: h.cpu ?? null,
    model: m ? { id: m.id, name: m.name, bytes: m.bytes, ctx: m.ctx, loaded: m.loaded, cache: m.cache ?? null, kvRam: m.kvRam === true, draft: m.draft ?? null, guessers: (m.guessers ?? []).map(g => ({ id: g, name: h.models.find(x => x.id === g)?.name ?? g })), read: m.read ?? null, trained: m.trained ?? null, runner: m.runner ?? null, force: m.force === true } : null,
    contexts: CONTEXT_SIZES,
    runners: h.runner?.pins ? runners : null,
    can: {
      ctx: h.can.includes('ctx-exact'),
      cache: h.can.includes('cache-set') && !!m?.cache,
      draft: !!m && Array.isArray(m.guessers),
      runner: h.can.includes('cache-set') && !!h.runner?.pins,
      force: !!m && h.can.includes('force-set'),
    },
  } };
}

/** A linked PC's context for one of its chat models, set to exactly the size asked (a TOMLIN with 'ctx-exact'); it checks the size against its memory and the model's training, and its owner's tick. */
export async function ctxSetOn(b: Record<string, unknown>) {
  // This PC is not a linked PC: said so, not "not linked any more" (an overnight script asked it for 'here', 26 Dec 2026).
  if (b.pc === 'here') return { status: 400, body: { error: 'That is this PC: set its context in the chat\'s gear beside Connect (Context), not as a linked PC.' } };
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more. Open Network to link it again.' } };
  const pc = (await netPcs()).find(x => x.id === r.id)!;
  const why = runset.tuneWhy(pc);
  if (why) return { status: 409, body: { error: `${why.charAt(0).toUpperCase()}${why.slice(1)}.` } };
  if (!pc.can.includes('ctx-exact')) return { status: 409, body: { error: `"${pc.name}" runs an older TOMLIN that cannot change its context from here: update it there first.` } };
  try {
    const a = await wireFor(r).ask('/worker/ctx-set', { model: String(b.model ?? ''), ctx: Number(b.ctx), exact: true });
    // `was`: the context before, when that PC changed it (2.2.x on sends it).
    const was = Number(a.was);
    return { status: 200, body: { said: String(a.said ?? 'Saved there.'), ctx: Number(a.ctx) || 0, changed: a.changed === true, letGo: a.letGo === true, ...(Number.isFinite(was) && was > 0 ? { was } : {}) } };
  } catch (e) {
    const { status, said } = e as { status?: number; said?: string };
    if (status === 403 && said) return { status: 403, body: { error: said } };
    return { status: status === 400 || status === 404 ? status : 409, body: { error: (e as Error).message } };
  }
}

/**
 * Asks a linked PC to let go of the models it loaded for linked PCs, now, so another can load. That PC decides what it
 * may let go (never one answering or drawing, never one its owner loaded) and says what it did in its own words; it needs
 * its owner's tick ("Allow host to test and change model run settings").
 */
export async function freeOn(b: Record<string, unknown>) {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more. Open Network to link it again.' } };
  const pc = (await netPcs()).find(x => x.id === r.id)!;
  const why = runset.tuneWhy(pc);
  if (why) return { status: 409, body: { error: `${why.charAt(0).toUpperCase()}${why.slice(1)}.` } };
  try {
    const a = await wireFor(r).ask('/worker/free', {});
    return { status: 200, body: { said: String(a.said ?? 'Done there.'), freed: Array.isArray(a.freed) ? a.freed : [], busy: Array.isArray(a.busy) ? a.busy : [], own: Array.isArray(a.own) ? a.own : [] } };
  } catch (e) {
    const { status, said } = e as { status?: number; said?: string };
    if (status === 403 && said) return { status: 403, body: { error: said } };
    return { status: status === 400 || status === 404 ? status : 409, body: { error: (e as Error).message } };
  }
}

/**
 * The speed finder on a linked PC (its own tries, on its own models, run there): preview, start, state, stop, apply or
 * undo, and the first-run runner test (runner-check-start|state|stop: src/server/runnercheck.ts, no model named), passed on with only the model id, the size, the context sizes ticked and a row id from that PC's own last test;
 * and the smaller file or guessing model that PC offered (smaller, guesser: its repo, file name and size, with his yes),
 * which that PC downloads itself, and its delete offer for a guesser that did not win (guesser-drop: its id, drop or keep).
 */
export async function tuneOn(b: Record<string, unknown>) {
  const action = String(b.action ?? '');
  if (!['preview', 'start', 'state', 'stop', 'apply', 'undo', 'smaller', 'guesser', 'guesser-drop'].includes(action) && !['runner-check-start', 'runner-check-state', 'runner-check-stop', 'runner-test-start', 'runner-test-state', 'runner-test-stop'].includes(action)) return { status: 400, body: { error: 'No such speed test step.' } };
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more. Open Network to link it again.' } };
  // The page reads each linked PC's test every 5 seconds: that read takes the hellos already known (a stale one is asked
  // again in the background) and answers "no test" at once for a PC that is not answering, never waiting on every linked
  // PC's hello first (with PCs off, each read took 40-50 s and they piled up past the browser's six connections, W2).
  const reading = action === 'state';
  const pc = (await netPcs(reading)).find(x => x.id === r.id)!;
  if (reading && !pc.ok) return { status: 200, body: { job: null, off: true, pc: r.id, pcName: labelOf(r) } };
  const why = runset.tuneWhy(pc);
  if (why && action !== 'state' && action !== 'stop') return { status: 409, body: { error: `${why.charAt(0).toUpperCase()}${why.slice(1)}.` } };
  const ask = { model: String(b.model ?? ''), size: b.size === 'full' ? 'full' : 'quick', contexts: Array.isArray(b.contexts) ? b.contexts.map(Number).filter(Number.isFinite).slice(0, 6) : [], ...(b.offers === false ? { offers: false } : {}), row: String(b.row ?? ''), ...(action.startsWith('runner-test-') ? { runner: String(b.runner ?? '').slice(0, 40) } : {}), ...(action === 'smaller' || action === 'guesser' ? { yes: b.yes === true, repo: String(b.repo ?? ''), name: String(b.name ?? ''), bytes: Number(b.bytes) || 0 } : {}), ...(action === 'guesser-drop' ? { id: String(b.id ?? '').slice(0, 300), drop: b.drop === true } : {}) };
  try {
    return { status: 200, body: { ...(await wireFor(r).ask(`/worker/tune-${action}`, ask)), pc: r.id, pcName: labelOf(r) } };
  } catch (e) {
    const { status, said } = e as { status?: number; said?: string };
    if (status === 403 && said) return { status: 403, body: { error: said } };
    return { status: status === 400 || status === 404 ? status : 409, body: { error: (e as Error).message } };
  }
}

/** A linked PC's restore points of this PC's data. */
export async function keptOn(pcId: string | null) {
  const r = (await d.store.settings()).remotes.find(x => x.id === pcId);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  try {
    const v = await wireFor(r).ask('/worker/backup-list', {});
    return { status: 200, body: { backups: Array.isArray(v.backups) ? v.backups : [], allowed: v.allowed === true } };
  } catch (e) {
    return { status: 502, body: { error: (e as Error).message } };
  }
}

/** Makes a backup of this PC's data now and keeps it on a linked PC too. */
export async function backupTo(b: Record<string, unknown>) {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  const pc = (await netPcs()).find(x => x.id === r.id)!;
  const why = carry.backupWhy(pc);
  if (why) return { status: 409, body: { error: `${why.charAt(0).toUpperCase()}${why.slice(1)}.` } };
  const w = wireFor(r);
  const t = transfers.start({ kind: 'backup', what: 'A restore point of your data', pc: r.id, pcName: labelOf(r) }, async (progress, signal) => {
    // Without this PC's keys to its linked PCs, sharing code and PIN (src/keep.ts); what was sent is noted, so what
    // comes back can be checked.
    const name = await d.carry.makeBackup(`kept on ${cardName(r)}`, { forOtherPc: true });
    const file = join(d.carry.backupsDir, name);
    await recordSent(d.carry.backupsDir, name, file);
    await carry.pushBackup(w, { file, name, progress, signal });
    return `Backed up as "${name.replace(/\.zip$/, '')}": one copy in this PC's backups, one on "${labelOf(r)}" (it keeps your newest ${carry.KEEP_FOR_PC}).`;
  });
  return 'error' in t ? { status: 409, body: t } : { status: 200, body: { transfer: t } };
}

/** This copy's app files with their hashes, kept between updates (hashing 300 MB takes a few seconds). */
const ownHashes = new Map<string, { key: string; sha: string }>();

// ---- Work in progress on a linked PC that an update would interrupt (src/updatebusy.ts) ----

/** Each of that PC's doors is given this long to say what runs there; one that is slower is not listed. */
const BUSY_ASK_MS = 4000;
const soon = <T>(p: Promise<T>): Promise<T | null> => Promise.race([p.catch(() => null), new Promise<null>(ok => void setTimeout(() => ok(null), BUSY_ASK_MS).unref())]);
const obj = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

/**
 * What is in progress on linked PC `r` now, in words (empty: nothing known). From its hello `h` (asked just now), the
 * doors it already has (its downloads list, its speed test and runner tests, its agents), and what this PC itself
 * knows: the transfers between the two, and the answers it waits for from it. No new door: a PC that does not say
 * something has it left out.
 */
export async function busyOn(r: Remote, h: Hello): Promise<string[]> {
  let w: carry.Wire | null = null;
  try {
    w = wireFor(r);
  } catch {
    // A link from before links were encrypted: only what its hello says.
  }
  const admin = r.role !== 'guest' && !h.guest;
  const ask = (word: string, path: string) => (w && admin && h.can.includes(word) ? soon(w.ask(path, {})) : null);
  const [dl, tune, test, check, agents] = await Promise.all([
    ask('dl-queue', '/worker/dl-queue'),
    ask('tune', '/worker/tune-state'),
    ask('tune', '/worker/tune-runner-test-state'),
    ask('tune', '/worker/tune-runner-check-state'),
    admin ? soon(workerPost(r, '/worker/agents', { action: 'list' }, AbortSignal.timeout(BUSY_ASK_MS)).then(res => (res.ok ? (res.json() as Promise<unknown>) : null))) : null,
  ]);
  const job = obj(obj(tune).job);
  const run = job.run && typeof job.run === 'object' ? (job.run as Record<string, unknown>) : null;
  const runs = Array.isArray(obj(agents).runs) ? (obj(agents).runs as unknown[]).map(obj) : [];
  return ub.inProgress({
    line: h.line ?? null,
    loading: h.loading ?? null,
    models: [...h.models, ...(h.held ?? [])],
    downloads: Array.isArray(obj(dl).lines) ? (obj(dl).lines as unknown[]).map(obj).map(x => ({ name: String(x.name ?? ''), state: String(x.state ?? ''), got: Number(x.got) || 0, bytes: Number(x.bytes) || 0 })) : null,
    transfers: transfers.view().filter(t => t.pc === r.id),
    asks: asksTo(r.id),
    speedTest: job.name && (!run || run.state === 'running') ? String(job.name) : null,
    runnerTest: obj(obj(test).test).state === 'running' || obj(obj(check).job).state === 'running',
    agentRuns: runs.filter(x => x.state === 'running').map(x => String(x.name ?? 'an agent')),
  });
}

const behindWhy = (r: Remote, h: Hello) => update.updateWhy({ name: r.name, ok: true, version: h.version, build: h.build, away: h.away, can: h.can, restarts: h.restarts, allowUpdate: h.allow?.update === true, usb: h.usb === true }, d.version, d.build());
/** That PC asks for something typed on this page before an update (its own PIN, with no key of this PC held there). */
const asksTyped = async (h: Hello) => h.usb !== true && h.can.includes('update-pin') && !(h.can.includes(hostpin.FREE_CAN) && (await keyUsable())) && !('hostPin' in (await pinTyped({}, h.hostKey ?? '')));

/**
 * "Update once it's done": the asks kept on this PC, one per linked PC, in memory only (a restart of TOMLIN here drops
 * them: Update it is pressed again). Each PC is looked at every 30 seconds, and its update starts when nothing is in
 * progress there; after 24 hours the ask gives up and says so.
 */
const laters = new Map<string, ub.Later>();
let laterTimer: ReturnType<typeof setInterval> | null = null;
let laterLooking = false;

/** The waiting ask for linked PC `pc`, with its words for that PC's card; null when there is none. */
export function updateWaiting(pc: string): { since: number; doing: string[]; ended: boolean; words: string } | null {
  const l = laters.get(pc);
  return l ? { since: l.since, doing: l.doing, ended: !!l.ended, words: ub.laterWords(l) } : null;
}

async function laterRound(): Promise<void> {
  if (laterLooking) return;
  laterLooking = true;
  try {
    for (const l of [...laters.values()]) {
      if (l.ended) continue;
      const r = (await d.store.settings()).remotes.find(x => x.id === l.pc);
      if (!r) {
        laters.delete(l.pc);
        continue;
      }
      let look: ub.Look;
      try {
        const h = await hello(r, 5000);
        const why = behindWhy(r, h);
        const items = why === '' ? await busyOn(r, h) : [];
        look = why === null ? { state: 'current' } : why ? { state: 'cannot', why } : items.length ? { state: 'busy', items } : { state: 'free' };
      } catch {
        look = { state: 'off' };
      }
      // Stopped, or started by hand, while that PC was asked.
      if (laters.get(l.pc) !== l || updatingTo(l.pc)) continue;
      const step = ub.laterStep(l, look, Date.now());
      if (step.act === 'wait') l.doing = step.doing;
      else if (step.act === 'end') {
        if (step.drop) laters.delete(l.pc);
        else {
          l.ended = step.said;
          log.warn('transfer', step.said);
        }
      } else {
        // Asked as Update it is: checked once more there, so work that began in between holds it again.
        const got = await updatePc({ pc: l.pc }).catch(e => ({ status: 500, body: { error: (e as Error).message } }));
        const body = got.body as { error?: string; busy?: string[] };
        if (got.status === 200) laters.delete(l.pc);
        else if (Array.isArray(body.busy)) l.doing = body.busy;
        else {
          l.ended = `${l.pcName} had nothing in progress any more, but its update could not start: ${body.error ?? 'no reason was given'} Press Update it to try again.`;
          log.warn('transfer', l.ended);
        }
      }
    }
  } finally {
    laterLooking = false;
    if (laterTimer && ![...laters.values()].some(l => !l.ended)) {
      clearInterval(laterTimer);
      laterTimer = null;
    }
  }
}

/** POST /api/network/update-later { pc }: the update is asked for once nothing is in progress on that PC. */
export async function updateLater(b: Record<string, unknown>) {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  let h: Hello;
  try {
    h = await hello(r, 5000);
  } catch (e) {
    return { status: 502, body: { error: `"${labelOf(r)}" could not be reached (${(e as Error).message}).` } };
  }
  const why = behindWhy(r, h);
  if (why === null) return { status: 409, body: { error: `"${labelOf(r)}" already runs this PC's TOMLIN.` } };
  if (why) return { status: 409, body: { error: `${why.charAt(0).toUpperCase()}${why.slice(1)}.` } };
  if (updatingTo(r.id)) return { status: 409, body: { error: `"${labelOf(r)}" is being updated now.` } };
  // Its PIN would have to be kept until that PC is done, and a PIN is never kept.
  if (await asksTyped(h)) return { status: 409, body: { error: `"${labelOf(r)}" asks its own PIN for an update, and TOMLIN never keeps a PIN to use later. Press Update now anyway and type it, or press Update it again once that PC is done.` } };
  laters.set(r.id, { pc: r.id, pcName: labelOf(r), since: Date.now(), doing: await busyOn(r, h), ended: '' });
  laterTimer ??= setInterval(() => void laterRound().catch(e => log.warn('transfer', `the PCs waiting for an update could not be looked at: ${(e as Error).message}`)), ub.LATER_EVERY_MS);
  laterTimer.unref();
  return { status: 200, body: { waiting: updateWaiting(r.id) } };
}

/** POST /api/network/update-later-stop { pc }: Stop on a waiting ask (or its last words cleared). */
export function updateLaterStop(b: Record<string, unknown>) {
  return { status: 200, body: { stopped: laters.delete(String(b.pc ?? '')) } };
}

/**
 * Sends this PC's TOMLIN to a linked PC that runs an older one; it starts the new version by itself. Not started while
 * work is in progress there that it would interrupt (said, with what it is), unless `anyway` is sent with it.
 */
export async function updatePc(b: Record<string, unknown>) {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  let h: Hello;
  try {
    h = await hello(r, 5000);
  } catch (e) {
    return { status: 502, body: { error: `"${labelOf(r)}" could not be reached (${(e as Error).message}).` } };
  }
  const why = behindWhy(r, h);
  if (why === null) return { status: 409, body: { error: `"${labelOf(r)}" already runs TOMLIN ${h.version || d.version}${h.build && h.build === d.build() ? `, the same files as this PC (build ${update.shortBuild(h.build)})` : ''}.` } };
  if (why) return { status: 409, body: { error: `${why.charAt(0).toUpperCase()}${why.slice(1)}.` } };
  // The version sent is the one this copy runs, but the files are read from its folder: a folder changed since this
  // copy started (a newer version unzipped or built over it) would send files that say another version, and that PC
  // refuses them at the very end. Said here, before anything is sent.
  const onDisk = await update.versionIn(d.update.root);
  if (onDisk && onDisk !== d.version) return { status: 409, body: { error: `This PC runs TOMLIN ${d.version}, but its folder now holds ${onDisk}: it changed after TOMLIN started here, so the files would not match the version sent. Close TOMLIN on this PC and start it again, then press Update it.` } };
  const w = wireFor(r);
  // A Bootable USB stick (src/stickupdate.ts) takes the stick's file list that this release carries, signed with the
  // release key, and asks no PIN: the link made with the admin key is its lock.
  const stick = h.usb === true;
  let signed: stickupdate.StickList | null = null;
  if (stick) {
    const own = await stickupdate.ownStickList(d.update.root, d.version, () => update.appFiles(d.update.root, ownHashes));
    if (typeof own === 'string') return { status: 409, body: { error: `${own.charAt(0).toUpperCase()}${own.slice(1)}.` } };
    signed = own;
  }
  // A Windows PC: this copy's release-signed app list goes with the files (security audit L-1), and only the files it
  // names (and stick-files.json) are sent. A copy that is not one (run from its source, or changed) is sent whole as
  // before, and a PC that checks the list then asks its own PIN for it, not this PC's admin key.
  let app: { list: stickupdate.AppList; files: update.AppFile[] } | null = null;
  let unsignedWhy = '';
  if (!stick) {
    const own = await stickupdate.ownAppList(d.update.root, d.version, () => update.appFiles(d.update.root, ownHashes));
    if (typeof own === 'string') unsignedWhy = own;
    else if (d.build() && update.buildIdOf(own.files) !== d.build()) unsignedWhy = 'this PC holds code files its release does not';
    else app = own;
  }
  const checksSigned = !stick && Array.isArray(h.can) && h.can.includes(stickupdate.SIGNED_PUSH);
  // That PC asks its own app lock PIN for an update (audit X2): typed on this page, checked there at once, so a wrong
  // one is said before anything starts. An older PC asks none.
  const asksPin = !stick && Array.isArray(h.can) && h.can.includes('update-pin');
  // Or this PC's admin key (src/hostpin.ts HostKey) in its place, with nothing typed, to a PC that holds it from this one.
  const typed = stick ? { appPin: '' } : await pinTyped(b, h.hostKey ?? '', r);
  const pin = 'appPin' in typed ? typed.appPin : '';
  const hostPin = 'hostPin' in typed ? typed.hostPin : '';
  // (Given just now when that PC takes the key with nothing typed, so its hello above does not say it holds one yet.)
  if (hostPin && !h.can.includes(hostpin.CAN)) return { status: 409, body: { error: `"${labelOf(r)}" holds no host PIN from this PC: type its own app lock PIN to update it.`, needNodePin: true } };
  // Not a signed release here: the admin key is not enough there (security audit L-1), so its own PIN is asked now.
  if (checksSigned && !app && hostPin) return { status: 409, body: { error: `This PC's TOMLIN is not a signed release as it stands (${unsignedWhy}), so "${labelOf(r)}" takes it only with its own app lock PIN typed for it, not this PC's admin key. Type that PIN to update it.`, needNodePin: true } };
  // Work in progress there that the update would end: said before any PIN is asked or anything is sent, with what it
  // is. The page then offers Update now anyway (this again with `anyway`) and Update once it's done (updateLater).
  if (b.anyway !== true) {
    const items = await busyOn(r, h);
    if (items.length) return { status: 409, body: { error: ub.busyWords(labelOf(r), items), busy: items, pcName: labelOf(r), canWait: !(await asksTyped(h)) } };
  }
  if (asksPin) {
    if (!pin && !hostPin) return { status: 409, body: { error: `Type the app lock PIN of "${labelOf(r)}" (the one that opens TOMLIN there) to update it.`, needNodePin: true } };
    try {
      await w.ask('/worker/update-pin', hostPin ? { hostPin } : { appPin: pin });
      await ownPinTaken(typed, r);
    } catch (e) {
      // Its own words (they name it); the wire's message when it said none (not reached, an older answer).
      return { status: 403, body: { error: (e as { said?: string }).said || (e as Error).message, needNodePin: true } };
    }
  }
  const t = transfers.start({ kind: 'update', what: `TOMLIN ${d.version}`, pc: r.id, pcName: labelOf(r) }, async (progress, signal) => {
    const files = signed ? signed.files : app ? app.files : await update.appFiles(d.update.root, ownHashes);
    // What is sent is what this copy runs: its build id, read at start, must still be its folder's (else the PC there
    // would run other files than this one, and still look different from it afterwards).
    const sent = update.buildIdOf(files);
    const mine = d.build();
    if (mine && sent !== mine) throw new Error(`this PC's folder changed after TOMLIN started here (its files are no longer build ${update.shortBuild(mine)}, the one that runs), so nothing was sent. Close TOMLIN on this PC and start it again, then press Update it.`);
    const before = h.up?.since ?? null;
    const push = (list: update.AppFile[]) => update.pushUpdate(w, { version: d.version, root: d.update.root, files: list, ...(asksPin ? (hostPin ? { hostPin } : { pin }) : {}), ...(signed ? { signed } : {}), ...(app ? { app: app.list } : {}), progress, signal, waiting: busy => progress({ wait: busy }), ...(b.anyway === true ? { anyway: true } : {}) });
    // An older PC refuses a copy that names a file it does not know (nothing is kept there yet): a PC from before
    // 2.0.50 the welcome page. The same copy again without it (update.retryFor), until it is taken or refused for
    // another reason.
    const send = async (list: update.AppFile[], tries: number): Promise<string> => {
      try {
        return await push(list);
      } catch (e) {
        const again = tries > 0 ? update.retryFor(list, e) : null;
        if (!again) throw e;
        return send(again, tries - 1);
      }
    };
    // A stick's list is the signed one as it is: never cut down (the stick checks it whole).
    const folder = signed ? await push(files) : await send(files, 1);
    progress({ stage: 'check', wait: '' });
    // It ends and starts the new copy: asked again until it answers with the new version and the files sent (about 10 to
    // 30 seconds; a stick's service waits 30 seconds, then runs its setup again). Before it ends it still answers with the
    // same version when only the files differ, so its build id must be the one sent; an older TOMLIN that says none goes
    // by the version.
    for (let t0 = Date.now(); Date.now() - t0 < (stick ? 360_000 : 180_000); await sleep(3000)) {
      const now = await hello(r, 3000).catch(() => null);
      if (now?.version !== d.version) continue;
      // One short line (the window puts "Sent: <size>." before it); the folder and the backup are as every update does.
      if (!now.build || now.build === sent) return '';
      if (now.up?.since && now.up.since !== before) throw new Error(`"${labelOf(r)}" started again with TOMLIN ${now.version}, but its files are build ${update.shortBuild(now.build)}, not ${update.shortBuild(sent)} as sent. Look in "${folder}" on that PC, then press Update it again.`);
    }
    throw new Error(`the new version is in "${folder}" on "${labelOf(r)}", but it has not answered for 3 minutes. Look at that PC: its TOMLIN window says what happened.`);
  });
  // Started by hand while an ask waited for that PC: the ask is done.
  if (!('error' in t)) laters.delete(r.id);
  return 'error' in t ? { status: 409, body: t } : { status: 200, body: { transfer: t } };
}

/**
 * Takes a linked PC's newer TOMLIN into this PC (Update this PC from it), asked by someone at this PC: that PC gives its
 * own app files only when its owner ticked "Let linked PCs pull TOMLIN updates from here", and asks no PIN (nothing
 * changes there). This PC builds and checks the new copy as it would a pushed one, then starts it by itself.
 */
export async function pullFrom(b: Record<string, unknown>) {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  let h: Hello;
  try {
    h = await hello(r, 5000);
  } catch (e) {
    return { status: 502, body: { error: `"${labelOf(r)}" could not be reached (${(e as Error).message}).` } };
  }
  const why = update.pullWhy({ name: labelOf(r), ok: true, version: h.version, build: h.build, away: h.away, can: h.can, allowGive: h.allow?.give === true }, d.version, d.build(), d.update.restarts);
  if (why === null) return { status: 409, body: { error: `"${labelOf(r)}" runs TOMLIN ${h.version || 'older than this PC'}${h.build && h.build === d.build() ? `, the same files as this PC (build ${update.shortBuild(h.build)})` : ''}: there is nothing newer to take from there.` } };
  if (why) return { status: 409, body: { error: `${why.charAt(0).toUpperCase()}${why.slice(1)}.` } };
  // A network this PC is a guest on: only a newer TOMLIN, and over its own (admin) PCs only when chosen here.
  const guest = !!h.guest || r.role === 'guest';
  const guestWhy = guestpass.guestPullWhy({ id: r.id, role: h.guest || r.role === 'guest' ? 'guest' : r.role }, (await d.store.settings()).remotes, h.version, d.version, b.guestOk === true);
  if (guestWhy) return { status: 409, body: { error: `${guestWhy.charAt(0).toUpperCase()}${guestWhy.slice(1)}.`, needGuestOk: /^this PC is also linked/.test(guestWhy) } };
  // From this owner's own PCs too (security audit U-1): a PC that carries the release's signed list is taken by it, as
  // a guest network is. One with none is said first, as a hand-picked zip that is not signed is: Install anyway, and
  // with an app lock here only with its PIN typed (a program on this PC, or a linked PC turned hostile, cannot).
  // One that carries a list but whose files differ from it is offered the same way, with the reason (P3-6).
  const w = wireFor(r);
  let bySigned = guest || h.can.includes(stickupdate.GIVE_SIGNED);
  if (!guest && bySigned && b.anyway !== true) {
    let why: string;
    try {
      why = await update.signedPullWhy(w, (raw, version) => stickupdate.checkAppList(raw, version));
    } catch (e) {
      return { status: 502, body: { error: `"${labelOf(r)}" could not be asked for its files (${(e as Error).message}).` } };
    }
    if (why) return { status: 409, body: { error: `${why.charAt(0).toUpperCase()}${why.slice(1)}. Take it only if you trust that PC and where its TOMLIN came from: else update from GitHub.`, needAnyway: true } };
  }
  if (!guest && (!bySigned || b.anyway === true)) {
    const refused = await unsignedPullRefusal(labelOf(r), h.version, b);
    if (refused) return refused;
    bySigned = false;
  }
  const t = transfers.start({ kind: 'pull', what: `TOMLIN ${h.version}`, pc: r.id, pcName: labelOf(r) }, async (progress, signal) => {
    // The busy words are this PC's own here ("someone at that PC…" is how a pushing PC hears them). Only what the release
    // key signed (deep audit SEC-01, security audit U-1), unless this PC's owner chose Install anyway for one with none.
    const got = await update.pullUpdate(w, pullHere(r.name), { progress, signal, waiting: busy => progress({ wait: busy.replace(/\bthat PC\b/g, 'this PC') }), ...(bySigned ? { signed: (raw: unknown, version: string) => stickupdate.checkAppList(raw, version), ...(guest ? {} : { from: 'that PC' }) } : {}) });
    return `TOMLIN ${got.version} (build ${update.shortBuild(got.build)}) from "${labelOf(r)}" is in "${got.folder}" beside this copy, and this PC starts it now. This page opens again by itself; the old version stays in its folder.`;
  });
  return 'error' in t ? { status: 409, body: t } : { status: 200, body: { transfer: t } };
}

/**
 * Why a TOMLIN with no signed list is not pulled from linked PC `name` yet (security audit U-1), or null when its owner
 * chose it: Install anyway (`b.anyway`), and with an app lock on this PC its PIN (`b.appPin`), as for a hand-picked zip.
 */
export async function unsignedPullRefusal(name: string, version: string, b: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> } | null> {
  if (b.anyway !== true) return { status: 409, body: { error: `${version ? `TOMLIN ${version}` : 'The TOMLIN'} on "${name}" is not a signed release (a copy run from its source, or a release from before signed lists), so its files cannot be checked against what TOMLIN's maker released. Take it only if you trust that PC and where its TOMLIN came from: else update from GitHub.`, needAnyway: true } };
  if (!d.appLockOn()) return null;
  const ok = await d.appPinCheck(b.appPin);
  if ('ok' in ok) return null;
  return { status: ok.status, body: { error: ok.status === 403 ? `A TOMLIN that is not signed by TOMLIN's maker is taken from another PC only with this PC's app lock PIN (or password) typed with Install anyway. Nothing was changed.` : ok.error, needPin: true } };
}

/** Brings a restore point kept on a linked PC back into this PC's backups (Your data then puts it back as any other). */
export async function bringBack(b: Record<string, unknown>) {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  const name = carry.safeBackupName(b.name);
  const bytes = Number(b.bytes);
  if (!name || !Number.isSafeInteger(bytes) || bytes <= 0) return { status: 400, body: { error: 'That is not one of the restore points kept there. Close this window and open it again.' } };
  const dest = join(d.carry.backupsDir, name);
  const here = await carry.sizeOf(dest);
  if (here === bytes) return { status: 409, body: { error: 'That one is in this PC\'s backups already: Settings, Your data and updates, then Put back.' } };
  // Another file of that name here is never written over (J2-12), checked or not.
  const other = 'Another backup of that name is in this PC\'s backups already, and it was not written over. Move it out of the backups folder first, then bring this one back.';
  if (here > 0) return { status: 409, body: { error: other } };
  const room = carry.roomWhy(bytes, await carry.freeBytes(d.carry.backupsDir), 'this PC');
  if (room) return { status: 507, body: { error: `${room.charAt(0).toUpperCase()}${room.slice(1)}` } };
  const w = wireFor(r);
  const t = transfers.start({ kind: 'bring', what: name.replace(/\.zip$/, ''), pc: r.id, pcName: labelOf(r) }, async (progress, signal) => {
    // Into a file beside it first (not listed: no .zip ending), checked against what was sent, then moved in: one
    // changed on that PC is never kept, and never takes the place of a copy here.
    const coming = `${dest}.coming`;
    try {
      await carry.pullBackup(w, { name, bytes, dest: coming, progress, signal });
    } catch (e) {
      await rm(coming, { force: true });
      throw e;
    }
    const why = await broughtBackWhy(d.carry.backupsDir, name, coming);
    if (why && why !== 'unchecked') {
      await rm(coming, { force: true });
      throw new Error(why);
    }
    if ((await carry.sizeOf(dest)) > 0) {
      await rm(coming, { force: true });
      throw new Error(other);
    }
    await rename(coming, dest);
    // Noted here, not trusted from inside the zip: putting it back then keeps this PC's PIN, sharing and link keys.
    await recordBrought(d.carry.backupsDir, name);
    return `It is in this PC's backups now: Settings, Your data and updates, then Put back beside it.${why === 'unchecked' ? ' It could not be checked against what was sent (it was sent before this check, or this PC\'s record of it is gone); Put back asks first, checks it is a plain backup, and keeps this PC\'s chat permissions, linked helpers and job approvals as they are.' : ''}`;
  });
  return 'error' in t ? { status: 409, body: t } : { status: 200, body: { transfer: t } };
}

// ---- A3 + A4 (src/owner.ts): this PC's backup name and PIN on a linked PC, and getting backups back on a new PC ----

/** The backup name sent to each linked PC, by its id (data/backup-owner.json): shown on its row, and where codes go. */
const OWNER_SENT = 'backup-owner.json';
const ownersSent = () => d.store.readJson<Record<string, { name: string; at: string }>>(OWNER_SENT, {});
/** A linked PC's fault as this PC's answer: its own words and status when it said why (a name taken, a wrong PIN). */
const passOn = (e: unknown) => {
  const { status, said } = e as { status?: number; said?: string };
  return status && said && [400, 403, 404, 409, 429].includes(status) ? { status, body: { error: `${said.charAt(0).toUpperCase()}${said.slice(1)}` } } : { status: 502, body: { error: (e as Error).message } };
};

/** The backup name this PC sent to a linked PC, or null. */
export async function ownerOn(pcId: string | null) {
  const r = (await d.store.settings()).remotes.find(x => x.id === pcId);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  return { status: 200, body: (await ownersSent())[r.id] ?? null };
}

/**
 * A3: the backup name (2-40 characters) and backup PIN (4-12 digits, typed twice) for a linked PC that keeps this PC's
 * backups. The PIN is hashed here; the recovery codes go as their hashes. A PIN that is also the screen lock's gets the
 * nudge first and is sent only with `anyway` ("Keep it anyway"); nothing is refused.
 */
export async function ownerSetOn(b: Record<string, unknown>) {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  const name = cleanBackupName(b.name);
  if (!name) return { status: 400, body: { error: 'Use 2 to 40 characters for the backup name.' } };
  const pin = cleanPin(b.pin);
  if (!pin) return { status: 400, body: { error: 'Use 4 to 12 digits for the backup PIN (numbers only).' } };
  if (cleanPin(b.pin2) !== pin) return { status: 400, body: { error: 'The two backup PINs are not the same. Type it in both boxes.' } };
  const same = b.anyway === true ? null : await d.sameAsLock?.(pin);
  if (same && typeof same === 'object') return { status: 429, body: { error: `The backup PIN was set ${NUDGE_CHECKS} times in a few minutes, and each time it is checked against your screen PIN. Wait ${same.wait} minute${same.wait > 1 ? 's' : ''}, then set it again.` } };
  if (same) return { status: 200, body: { same: true, said: `This is the same as your screen ${same === 'password' ? 'password' : 'PIN'}. Anyone with access to the backup PC's disk could work it out. A different one is safer.` } };
  try {
    await wireFor(r).ask('/worker/owner-set', { name, pin: await hashSecret(pin), codes: d.recoveryHashes?.() ?? [] });
  } catch (e) {
    return passOn(e);
  }
  const sent = await ownersSent();
  await d.store.writeJson(OWNER_SENT, { ...sent, [r.id]: { name, at: new Date().toISOString() } });
  return { status: 200, body: { ok: true, name, said: `Your backup name on "${cardName(r)}" is "${name}". On a new PC, link it to "${cardName(r)}", then use Get my backups with this name and your backup PIN (or a recovery code).` } };
}

/** A new set of recovery codes, or one used: sent (as hashes) to each linked PC that keeps this PC's backup name. */
export async function resendCodes(): Promise<void> {
  const codes = d.recoveryHashes?.() ?? [];
  const remotes = (await d.store.settings()).remotes;
  for (const id of Object.keys(await ownersSent())) {
    const r = remotes.find(x => x.id === id);
    if (r) await wireFor(r).ask('/worker/owner-set', { codesOnly: true, codes }).catch(e => console.log(`The recovery codes could not be sent to ${pcLog(r)} now (${(e as Error).message}); they go with the next change.`));
  }
}

/** A4: asks a linked PC for the backups kept there under a backup name, with the backup PIN or a recovery code. */
export async function claimOn(b: Record<string, unknown>) {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  const name = cleanBackupName(b.name);
  if (!name) return { status: 400, body: { error: 'Type your backup name (2 to 40 characters).' } };
  const code = typeof b.code === 'string' && b.code.trim() ? b.code.trim() : null;
  const pin = code ? null : cleanPin(b.pin);
  if (!code && !pin) return { status: 400, body: { error: 'Type your backup PIN (4 to 12 digits), or one of your recovery codes.' } };
  try {
    return { status: 200, body: await wireFor(r).ask('/worker/claim', code ? { name, code } : { name, pin }) };
  } catch (e) {
    return passOn(e);
  }
}

/** Where this PC's request to a linked PC stands (waiting, allowed, denied, expired), or state null when none was made. */
export async function claimStateOn(pcId: string | null) {
  const r = (await d.store.settings()).remotes.find(x => x.id === pcId);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  try {
    return { status: 200, body: await wireFor(r).ask('/worker/claim-state', {}) };
  } catch (e) {
    if ((e as { status?: number }).status === 404) return { status: 200, body: { state: null } };
    return passOn(e);
  }
}

// ---- Project backups to linked PCs (src/gitstore.ts): the workspace, and the Bridge projects ticked "Copy to my
// nodes" (src/projectbackup.ts, each under "Bridge projects/<name>/"), as one commit in a git repository there ----

/** What the last project backup to each linked PC did, by its id (data/project-backups.json). */
export interface ProjectsDone {
  at: number;
  commit: string;
  files: number;
  bytes: number;
  /** The workspace as it was then (paths, sizes, times): the same now = nothing to back up. */
  sig: string;
  /** Each Bridge project in that backup, by its folder (lower case): its own signature then, and its size. */
  parts?: Record<string, DonePart>;
}
/** carried: its folder was not there, so its files are those of the backup made then (when), kept unchanged. */
export interface DonePart { name: string; sig: string; files: number; bytes: number; carried?: number }
const DONE_FILE = 'project-backups.json';
/** Each file's git id by path, kept while its size and time stay the same (hashing every file each time is slow). */
const HASH_FILE = 'project-hashes.json';
/** How often the projects are checked for changes and backed up to the PCs that allow it. */
const EVERY_MS = 10 * 60_000;
/** The first round, a while after start (the PCs answer their first hello by then). */
const FIRST_MS = 2 * 60_000;
// TOMLIN_PROJECT_ROUND_SECONDS: a test copy runs its rounds every few seconds (the first one too), so a test sees them.
const ROUND_TEST_MS = Math.max(1000, Math.round(Number(process.env.TOMLIN_PROJECT_ROUND_SECONDS) * 1000)) || 0;

const projectsDone = () => d.store.readJson<Record<string, ProjectsDone>>(DONE_FILE, {});

/** What one backup takes: the workspace at the top, each ticked Bridge project in its own folder. */
interface BackupSet {
  files: git.WorkFile[];
  more: boolean;
  /** Ticked projects whose folder is not there now: each backup carries its last copy on unchanged (carryMissing), so
   * none records it as emptied, and the other projects are still backed up. */
  missing: string[];
  /** Workspace folders that are there but could not be listed: no backup is made while any is (their files would be
   * recorded as deleted, and drop out of the PC's copy once its older backups are trimmed; outside audit C4, 17 Dec 2026). */
  unread: string[];
  /** The whole set: the same now as at the last backup = nothing to send. */
  sig: string;
  parts: Record<string, { name: string; dir: string; sig: string; files: number; bytes: number; left: { path: string; bytes: number }[]; how: 'git' | 'folder'; note?: string; missing?: true }>;
}
const chosen = async () => pb.cleanChosen(await d.store.readJson(pb.CHOSEN_FILE, {}));
/** A whole backup's size: what a PC's disk needs room for the first time (later ones send only what changed). */
const setBytes = (set: { files: { bytes: number }[] }) => set.files.reduce((n, f) => n + f.bytes, 0);
async function backupSet(): Promise<BackupSet> {
  const ws = await git.workFiles(await d.workspaceDir());
  const files = [...ws.files];
  let more = ws.more;
  const unread = ws.unread.map(rel => rel || 'the TOMLIN workspace folder');
  const parts: BackupSet['parts'] = {};
  const missing: string[] = [];
  const { dirs } = await chosen();
  const names = pb.namesOf(dirs);
  for (const dir of dirs) {
    const name = names.get(pb.keyOf(dir))!;
    const got = await pb.projectFiles(dir);
    if (got.missing) missing.push(name);
    for (const rel of got.unread ?? []) unread.push(rel ? `${name}/${rel}` : name);
    more ||= got.more;
    for (const f of got.files) files.push({ ...f, path: `${pb.PREFIX}/${name}/${f.path}` });
    parts[pb.keyOf(dir)] = { name, dir, sig: pb.signatureOf(got.files), files: got.files.length, bytes: got.files.reduce((n, f) => n + f.bytes, 0), left: got.left, how: got.how, note: got.note, ...(got.missing ? { missing: true as const } : {}) };
  }
  return { files, more, missing, unread, sig: git.signature(files), parts };
}

/** The set's files with their git ids (those unchanged since the last time from the kept list). */
async function hashed(set: BackupSet, signal: AbortSignal) {
  const kept = await d.store.readJson<Record<string, pb.HashKept>>(HASH_FILE, {});
  const got = await pb.hashFiles(set.files, kept, git.blobIdOfFile, signal);
  await d.store.writeJson(HASH_FILE, got.now);
  return got;
}

/** A file of a project backup with its git id. */
type IdFile = git.WorkFile & { id: string };

/** The line a backup ends with when files changed while it was sent ('' when none did). */
export function changedWords(changed: string[]): string {
  if (!changed.length) return '';
  const named = changed.slice(0, 3).join(', ');
  const rest = changed.length > 3 ? ` and ${changed.length - 3} more` : '';
  return ` ${changed.length} file${changed.length === 1 ? '' : 's'} kept changing while ${changed.length === 1 ? 'it was' : 'they were'} backed up, so the newest version is not in this backup: ${named}${rest}. They are tried again at the next backup.`;
}

/**
 * Sends a project backup's files the linked PC lacks (`missing` ids), one copy of each id. Each file's size and time are
 * checked first: one that changed since it was hashed is hashed again and sent as it is now; each piece is cut at the
 * size that was hashed, so a file growing meanwhile never sends more than it said. A file that keeps changing (twice)
 * is left out (`changed`), so the backup still finishes. `files`: those to commit, with their ids as sent.
 */
export async function sendBackupFiles(w: carry.Wire, o: { files: IdFile[]; missing: Set<string>; pcName: string; logName?: string; signal: AbortSignal; progress: (p: { done: number; bytes: number }) => void; idOf?: (file: string) => Promise<{ id: string; bytes: number }> }): Promise<{ files: IdFile[]; changed: string[]; bytes: number; sent: number }> {
  const idOf = o.idOf ?? git.blobIdOfFile;
  const files = o.files.map(f => ({ ...f }));
  const firsts = new Map<string, IdFile>();
  for (const f of files) if (o.missing.has(f.id) && !firsts.has(f.id)) firsts.set(f.id, f);
  let bytes = [...firsts.values()].reduce((n, f) => n + f.bytes, 0);
  let done = 0;
  o.progress({ done, bytes });
  const have = new Set<string>();
  const changed: string[] = [];
  const stopped = () => {
    if (o.signal.aborted) throw new Error('Stopped.');
  };
  const sameNow = async (f: IdFile) => {
    const s = await stat(f.full).catch(() => null);
    return !!s && s.isFile() && s.size === f.bytes && s.mtimeMs === f.mtime;
  };
  const putFile = async (f: IdFile) => {
    let at = 0;
    do {
      stopped();
      const piece = f.bytes ? await carry.readPiece(f.full, at, Math.min(carry.PIECE, f.bytes - at)) : Buffer.alloc(0);
      if (f.bytes && !piece.length) throw new Error(`${f.path} got shorter while it was sent: back up again`);
      const v = await w.putPiece('/worker/git-put', { id: f.id, bytes: f.bytes, from: at }, piece);
      if (v.done === true) break;
      const next = Number(v.at);
      if (!Number.isSafeInteger(next) || next <= at) throw new Error(`"${o.pcName}" did not take ${f.path}: back up again`);
      at = next;
      o.progress({ done: done + at, bytes });
    } while (at < f.bytes);
  };
  for (const f of files) {
    if (!o.missing.has(f.id) || have.has(f.id)) continue;
    let ok = false;
    for (let tries = 0; tries < 2 && !ok; tries++) {
      stopped();
      if (!(await sameNow(f))) {
        const h = await idOf(f.full).catch(() => null);
        const now = await stat(f.full).catch(() => null);
        // Still changing while it was hashed: tried once more, then left for the next backup.
        if (!h || !now || !now.isFile() || now.size !== h.bytes) continue;
        log.info('projects', `${f.path} changed since it was looked at (${f.bytes} bytes then, ${h.bytes} now): hashed again and sent as it is now.`);
        bytes += h.bytes - f.bytes;
        Object.assign(f, { id: h.id, bytes: h.bytes, mtime: now.mtimeMs });
        if (have.has(f.id)) {
          ok = true;
          break;
        }
      }
      try {
        await putFile(f);
        ok = true;
      } catch (e) {
        stopped();
        // Refused for another reason than the file changing: the backup fails as before.
        if (await sameNow(f)) throw e;
      }
    }
    if (!ok) {
      changed.push(f.path);
      log.warn('projects', `${f.path} kept changing while it was backed up to ${o.logName ?? `"${o.pcName}"`}: left out of this backup, tried again at the next.`);
      continue;
    }
    have.add(f.id);
    done += f.bytes;
    o.progress({ done, bytes });
  }
  const out = files.filter(f => !changed.includes(f.path));
  return { files: out, changed, bytes, sent: have.size };
}

/** A carried project's files as that PC keeps them. */
export interface CarriedFile { path: string; id: string; bytes: number }
/**
 * The ticked projects whose folder is not there now (`gone`), carried on in this backup from the PC's last one, unchanged:
 * their files are taken from that backup by the name the done record gave them there (names can gain a mark,
 * pb.namesOf), so the new backup does not record them as emptied and the other projects are still backed up (J2-11).
 * One the PC has no earlier copy of is left out and said. One its last backup holds but the PC no longer keeps, or
 * could not list, stops the backup to that PC: it would drop out of the copies there.
 */
export async function carryMissing(ask: (p: string, b: Record<string, unknown>) => Promise<Record<string, unknown>>, o: { gone: { key: string; name: string }[]; prev: ProjectsDone | undefined; taken: Set<string>; pcName: string }): Promise<{ files: CarriedFile[]; parts: Record<string, DonePart>; lines: string[] }> {
  const files: CarriedFile[] = [];
  const parts: Record<string, DonePart> = {};
  const lines: string[] = [];
  if (!o.gone.length) return { files, parts, lines };
  const day = (at: number) => new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
  const stop = (name: string, why: string) => new Error(`Not backed up: the folder of "${name}" is not there now, and its last backup on "${o.pcName}" ${why}, so it cannot be carried on unchanged. Plug it in, then back up again.`);
  let last: { at: number; files: CarriedFile[] } | null = null;
  try {
    const v = await ask('/worker/git-files', o.prev && git.isId(o.prev.commit) ? { commit: o.prev.commit } : {});
    const listed = (Array.isArray(v.files) ? v.files : []).map(f => f as Record<string, unknown>).filter(f => git.safePath(f.path) && git.isId(f.id));
    last = { at: Number(v.at) || 0, files: listed.map(f => ({ path: String(f.path), id: String(f.id), bytes: Number(f.bytes) || 0 })) };
  } catch (e) {
    // No backup there at all is no earlier copy; one the done record names but that cannot be read is a stop.
    const was = o.gone.find(g => o.prev?.parts?.[g.key]);
    if (was) throw stop(was.name, `could not be read (${(e as Error).message})`);
  }
  for (const g of o.gone) {
    const was = o.prev?.parts?.[g.key];
    const from = `${pb.PREFIX}/${was?.name ?? g.name}/`;
    const got = (last?.files ?? []).filter(f => f.path.startsWith(from));
    if (!got.length) {
      if (was && was.files > 0) throw stop(g.name, 'is not kept there any more');
      lines.push(`"${g.name}" is not in this backup: its folder is not there now, and "${o.pcName}" has no earlier copy of it.`);
      continue;
    }
    if (got.some(f => o.taken.has(f.path.toLowerCase()))) throw stop(g.name, 'has files at the same place as another project now');
    // Dated from the backup its files came from, however many backups have carried it since.
    const at = was?.carried ?? (was ? o.prev!.at : last!.at);
    files.push(...got);
    parts[g.key] = { name: was?.name ?? g.name, sig: was?.sig ?? '', files: got.length, bytes: got.reduce((n, f) => n + f.bytes, 0), carried: at };
    lines.push(`"${g.name}" carried from ${day(at)}, folder not there.`);
  }
  return { files, parts, lines };
}

/** Backs up the workspace and the ticked Bridge projects to one linked PC: only the files it does not have cross, then one commit there. */
async function sendProjects(r: Remote, progress: (p: Partial<Pick<carry.Transfer, 'done' | 'bytes'>>) => void, signal: AbortSignal): Promise<string> {
  const w = wireFor(r);
  const set = await backupSet();
  if (set.unread.length) throw new Error(`Not backed up: TOMLIN could not read ${set.unread.length === 1 ? 'the folder' : 'the folders'} ${set.unread.slice(0, 3).map(n => `"${n}"`).join(', ')}${set.unread.length > 3 ? ` and ${set.unread.length - 3} more` : ''} (access refused, or the drive did not answer), so a backup now would leave ${set.unread.length === 1 ? 'its' : 'their'} files out. Check the folder can be opened, then back up again.`);
  const { more } = set;
  // A ticked project whose folder is not there: carried on from this PC's last backup there, unchanged.
  const gone = Object.entries(set.parts).filter(([, v]) => v.missing).map(([key, v]) => ({ key, name: v.name }));
  const carried = await carryMissing((p, b) => w.ask(p, b), { gone, prev: (await projectsDone())[r.id], taken: new Set(set.files.map(f => f.path.toLowerCase())), pcName: labelOf(r) });
  const { out, unread } = await hashed(set, signal);
  const ids = [...new Set([...out, ...carried.files].map(f => f.id))];
  const missing = new Set<string>();
  for (let k = 0; k < ids.length; k += carry.MAX_IDS) {
    if (signal.aborted) throw new Error('Stopped.');
    const v = await w.ask('/worker/git-have', { ids: ids.slice(k, k + carry.MAX_IDS) });
    for (const id of Array.isArray(v.missing) ? v.missing : []) if (git.isId(id)) missing.add(id);
  }
  // Carried files come from that PC's own backup, never from here: one it no longer has stops the backup.
  const lost = carried.files.find(f => missing.has(f.id));
  if (lost) throw new Error(`Not backed up: "${labelOf(r)}" no longer has ${lost.path} of the last backup there, so a project whose folder is not there now cannot be carried on unchanged. Plug its folder in, then back up again.`);
  // A file that cannot be read now and whose last good copy this PC does not have: it cannot go in this backup.
  // A file that changes while it is backed up is hashed again and sent as it is then, or left for the next backup.
  const sent = await sendBackupFiles(w, { files: out.filter(f => !(unread.includes(f.path) && missing.has(f.id))), missing, pcName: labelOf(r), logName: pcLog(r), signal, progress });
  const { changed, bytes } = sent;
  const files: CarriedFile[] = [...sent.files, ...carried.files];
  const skipped = [...unread, ...changed];
  const when = new Date().toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  const c = await w.ask('/worker/git-commit', { files: files.map(f => ({ path: f.path, id: f.id })), message: `Projects backed up ${when}: ${files.length} file${files.length === 1 ? '' : 's'}` });
  if (!git.isId(c.id)) throw new Error(`"${labelOf(r)}" did not say it kept the backup`);
  const finished = pb.doneSignatures({ sig: set.sig, parts: Object.fromEntries(Object.entries(set.parts).filter(([, v]) => !v.missing).map(([k, v]) => [k, { name: v.name, sig: v.sig, files: v.files, bytes: v.bytes }])) }, skipped);
  const parts: Record<string, DonePart> = { ...finished.parts, ...carried.parts };
  await d.store.updateJson<Record<string, ProjectsDone>>(DONE_FILE, {}, all => ({ ...all, [r.id]: { at: Date.now(), commit: c.id as string, files: files.length, bytes: files.reduce((n, f) => n + f.bytes, 0), sig: finished.sig, parts } }));
  bridgeCache = null;
  const left = `${more ? ` Only the first ${files.length.toLocaleString('en')} files were taken (a backup holds at most that many).` : ''}${carried.lines.map(l => ` ${l}`).join('')}${pb.unreadWords(unread)}${changedWords(changed)}`;
  if (c.same === true) return `Nothing changed since the last backup on "${labelOf(r)}".${left}`;
  return `Backed up ${files.length} file${files.length === 1 ? '' : 's'} to "${labelOf(r)}" (${sent.sent ? `${bytes >= 2 ** 20 ? GBs(bytes) : `${Math.max(1, Math.round(bytes / 1024))} KB`} sent` : 'nothing new to send'}).${left}`;
}

/** "Back up projects now" in Models on my other PCs. */
export async function projectsTo(b: Record<string, unknown>) {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  const pc = (await netPcs()).find(x => x.id === r.id)!;
  const why = carry.projectsWhy(pc);
  if (why) return { status: 409, body: { error: `${why.charAt(0).toUpperCase()}${why.slice(1)}.` } };
  const t = transfers.start({ kind: 'projects', what: 'Your projects', pc: r.id, pcName: labelOf(r) }, (progress, signal) => sendProjects(r, progress, signal));
  return 'error' in t ? { status: 409, body: t } : { status: 200, body: { transfer: t } };
}

/** The project backups kept on a linked PC (newest first), and when this PC last sent one there. */
export async function projectsOn(pcId: string | null) {
  const r = (await d.store.settings()).remotes.find(x => x.id === pcId);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  try {
    const v = await wireFor(r).ask('/worker/git-log', {});
    return { status: 200, body: { commits: Array.isArray(v.commits) ? v.commits : [], allowed: v.allowed === true, done: (await projectsDone())[r.id] ?? null } };
  } catch (e) {
    return { status: 502, body: { error: (e as Error).message } };
  }
}

/** A project file brought back made whole at its place once its git id is the one the backup lists, or why not. */
export async function restoredWhy(part: string, file: string, bytes: number, id: string): Promise<string | null> {
  if ((await carry.sizeOf(part)) !== bytes) return 'came in at the wrong size';
  if ((await git.blobIdOfFile(part)).id !== id) {
    await rm(part, { force: true });
    return 'differs from the copy in the backup';
  }
  if (!(await carry.finish(part, file, bytes))) return 'came in at the wrong size';
  return null;
}

/**
 * Brings the projects of a backup on a linked PC back into a new folder here ("restored projects"); nothing is replaced.
 * With `only` (the folder name a Bridge project has in the backup), only that project comes back, into a folder named
 * after it.
 */
export async function projectsBack(b: Record<string, unknown>) {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  const only = typeof b.only === 'string' && !b.only.includes('/') && git.safePath(`${pb.PREFIX}/${b.only}`) ? `${pb.PREFIX}/${b.only}/` : null;
  const w = wireFor(r);
  const t0 = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  const pcLabel = r.name.replace(/[^\w .()-]+/g, '-');
  const label = only ? `${String(b.only).slice(0, 40)} from ${pcLabel.slice(0, 30)}` : pcLabel.slice(0, 40);
  const dest = join(dirname(d.carry.backupsDir), 'restored projects', `${label} ${t0.getFullYear()}-${two(t0.getMonth() + 1)}-${two(t0.getDate())} ${two(t0.getHours())}${two(t0.getMinutes())}`);
  const t = transfers.start({ kind: 'restore', what: only ? String(b.only) : 'Your projects', pc: r.id, pcName: labelOf(r) }, async (progress, signal) => {
    const v = await w.ask('/worker/git-files', git.isId(b.commit) ? { commit: b.commit } : {});
    const all = (Array.isArray(v.files) ? v.files : []).map(f => f as Record<string, unknown>).filter(f => git.safePath(f.path) && git.isId(f.id));
    const files: Record<string, unknown>[] = only ? all.filter(f => String(f.path).startsWith(only)).map(f => ({ ...f, path: String(f.path).slice(only.length) })) : all;
    if (only && !files.length) throw new Error(`The newest backup on "${cardName(r)}" has no copy of ${String(b.only)} yet: back it up first (Back up now).`);
    const bytes = files.reduce((n, f) => n + (Number(f.bytes) || 0), 0);
    const room = carry.roomWhy(bytes, await carry.freeBytes(dirname(dest)), 'this PC');
    if (room) throw new Error(room);
    let done = 0;
    for (const f of files) {
      const file = join(dest, ...String(f.path).split('/'));
      const size = Number(f.bytes) || 0;
      await mkdir(dirname(file), { recursive: true });
      const part = carry.partOf(file);
      await rm(part, { force: true });
      await writeFile(part, '');
      for (let at = 0; at < size;) {
        if (signal.aborted) throw new Error('Stopped.');
        progress({ done: done + at, bytes });
        const piece = await w.getPiece('/worker/git-get', { id: f.id, from: at });
        if (!piece.length) throw new Error(`"${cardName(r)}" sent an empty piece of ${String(f.path)}`);
        const a = await carry.addPiece(part, at, piece);
        if ('error' in a) throw new Error(`${String(f.path)} changed here while it came in: bring them back again`);
        at = a.at;
      }
      const why = await restoredWhy(part, file, size, String(f.id));
      if (why) throw new Error(`${String(f.path)} ${why}: bring them back again`);
      done += size;
    }
    progress({ done: bytes, bytes });
    return `Brought back ${files.length} file${files.length === 1 ? '' : 's'} into ${dest}. Nothing in your ${only ? 'project' : 'workspace'} was changed: copy what you need from there.`;
  });
  return 'error' in t ? { status: 409, body: t } : { status: 200, body: { transfer: t } };
}

/** Every 10 minutes, an hour or a day (Settings, Data and lock): the projects go to each linked PC that keeps backups, when something changed since the last one. */
/**
 * Why the automatic project backups wait now ('' when they do not): a folder that is there but could not be listed.
 * Said in the log once when it starts (and when it ends), not every round, and given with the Project backups view. The
 * other projects are not backed up without it meanwhile: a backup is one whole set, and one that left its files out
 * would record them as deleted, and they would drop out of the linked PC's copy once its older backups are trimmed.
 * A ticked project whose folder is not there holds nothing (J2-11): each backup carries its last copy on unchanged
 * (carryMissing) and says so.
 */
let autoHeld = '';
/** What unticking a project does, said beside the hold when unticking it is a way on. */
const UNTICK = 'To back up the others without it, untick "Copy this project to my other PCs" in its git window: the next backup leaves it out. The copies of it already made stay in the older backups on your other PCs until they are let go (each keeps the newest 30), but Bring back takes only the newest backup.';
export function autoHeldWhy(set: Pick<BackupSet, 'unread'> & { missing?: string[]; parts?: Record<string, { name: string }> }): string {
  const list = (names: string[]) => `${names.slice(0, 3).map(n => `"${n}"`).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;
  if (set.unread.length) {
    // A folder of a ticked project (not of the workspace): unticking that project is a way on.
    const names = Object.values(set.parts ?? {}).map(p => p.name);
    const inProject = set.unread.some(u => names.some(n => u === n || u.startsWith(`${n}/`)));
    return `TOMLIN could not read ${list(set.unread)} (access refused, or the drive did not answer). The automatic backups of every project wait until it can, so its files are not left out.${inProject ? ` ${UNTICK}` : ''}`;
  }
  return '';
}
function noteAutoHeld(why: string): void {
  if (why && why !== autoHeld) log.warn('projects', `Automatic project backups are waiting: ${why}`);
  else if (!why && autoHeld) log.info('projects', 'Automatic project backups go on again.');
  autoHeld = why;
}

export function startProjectBackups(): void {
  let running = false;
  const round = async () => {
    if (running) return;
    // Off unless the person picked how often under Settings, Data and lock (it starts off). An install that had them on
    // before has them turned off once, here at the latest, until Home's question is answered (src/backupask.ts).
    if (!ROUND_TEST_MS) await backupAsk(d.store as Store).catch(() => undefined);
    if (!ROUND_TEST_MS && !(await d.store.settings()).projectBackupMinutes) return;
    running = true;
    try {
      // The PCs as they said in their last hello (asked once a minute, src/jobrun/links.ts startLinks), not asked again
      // here; with none that keeps backups, the workspace is not read at all (it was walked every 10 minutes for nothing).
      const keeping = (await netPcs(true)).filter(pc => !carry.projectsWhy(pc));
      if (!keeping.length) return;
      // This PC busy with an app's compute job: no backup this round (it would slow that job); the next round tries again.
      if (carry.backupBusyWhy({ computing: computeNow(), gpuComputing: gpuNow() }, 'this PC')) return;
      const set = await backupSet();
      // A folder that could not be listed: no backup this round (its files would be left out). Tried again next time, and
      // said. A ticked project whose folder is not there does not stop it: sendProjects carries its last copy on.
      noteAutoHeld(autoHeldWhy(set));
      if (set.unread.length) return;
      const pcs = carry.backupOrder(keeping.filter(pc => !roomOn(pc, setBytes(set))));
      if (!pcs.length) return;
      const done = await projectsDone();
      const sig = set.sig;
      // How often, as chosen under Settings, Data and lock: a PC backed up less than that long ago waits (the check stays
      // every 10 minutes, so a change of choice counts at once).
      const every = ROUND_TEST_MS ? 0 : (await d.store.settings()).projectBackupMinutes * 60_000;
      for (const pc of pcs) {
        if (done[pc.id]?.sig === sig) continue;
        if (Date.now() - (done[pc.id]?.at ?? 0) < every - 60_000) continue;
        // That PC busy (an app's job, a model loading): it waits for a later round.
        if (carry.backupBusyWhy(lastHello(pc.id) as Parameters<typeof carry.backupBusyWhy>[0], pc.name)) continue;
        const r = (await d.store.settings()).remotes.find(x => x.id === pc.id);
        if (!r) continue;
        const t = transfers.start({ kind: 'projects', what: 'Your projects', pc: r.id, pcName: labelOf(r) }, (progress, signal) => sendProjects(r, progress, signal));
        if ('error' in t) continue; // that PC is busy with another copy: the next round
        while (transfers.view().find(x => x.id === t.id)?.state === 'working') await sleep(2000);
      }
    } catch {
      // a PC that went off, a folder that could not be read: the next round tries again
    } finally {
      running = false;
    }
  };
  setTimeout(() => void round(), ROUND_TEST_MS || FIRST_MS).unref();
  setInterval(() => void round(), ROUND_TEST_MS || EVERY_MS).unref();
}

// ---- The Bridge's view of these backups (its project rows and each project's git window, src/server/bridge.ts) ----

/** where: the PC's address on the home network (two PCs can have the same name). */
export interface BridgeCopy { pc: string; pcName: string; where: string; at: number; current: boolean; carried?: number }
export interface BridgeProject {
  name: string;
  /** What a backup would take now. */
  files: number;
  bytes: number;
  left: { path: string; bytes: number }[];
  how: 'git' | 'folder';
  note?: string;
  /** The newest copy on each linked PC; current = nothing in the project changed since. */
  copies: BridgeCopy[];
  /** Its folder is not there now: each backup carries its last copy on unchanged. */
  missing?: true;
}
export interface BridgeBackups {
  /** Linked PCs, and why each cannot take a backup now ('' when it can). */
  pcs: { id: string; name: string; where: string; why: string; backupsOnly: boolean; ram: number | null; gpu: string | null; vram: number | null; disk: { total: number; free: number } | null }[];
  /** The ticked projects, by folder (lower case). */
  projects: Record<string, BridgeProject>;
  /** Why the automatic backups wait now ('' when they do not): autoHeldWhy. */
  held: string;
  at: number;
}
let bridgeCache: { at: number; view: BridgeBackups } | null = null;
let bridgeBusy: Promise<BridgeBackups> | null = null;

/** Read afresh: the linked PCs (asked over the network) and what each ticked project holds now. */
export function bridgeBackups(): Promise<BridgeBackups> {
  bridgeBusy ??= (async () => {
    const [pcs, set, done, settings] = await Promise.all([netPcs().catch(() => [] as carry.NetPc[]), backupSet(), projectsDone(), d.store.settings()]);
    const nameOf = (id: string) => pcs.find(x => x.id === id)?.name ?? settings.remotes.find(x => x.id === id)?.name ?? 'a PC no longer linked';
    const whereOf = (id: string) => hostOf(settings.remotes.find(x => x.id === id)?.url);
    const projects: Record<string, BridgeProject> = {};
    for (const [k, v] of Object.entries(set.parts)) {
      const copies: BridgeCopy[] = [];
      for (const [pcId, dn] of Object.entries(done)) {
        const was = dn.parts?.[k];
        if (was) copies.push({ pc: pcId, pcName: nameOf(pcId), where: whereOf(pcId), at: dn.at, current: was.sig === v.sig, ...(was.carried ? { carried: was.carried } : {}) });
      }
      copies.sort((a, b) => b.at - a.at);
      projects[k] = { name: v.name, files: v.files, bytes: v.bytes, left: v.left, how: v.how, note: v.note, copies, ...(v.missing ? { missing: true as const } : {}) };
    }
    const view: BridgeBackups = { pcs: carry.backupOrder(pcs.map(pc => ({ id: pc.id, name: pc.name, where: whereOf(pc.id), why: carry.projectsWhy(pc) || roomOn(pc, setBytes(set)), backupsOnly: pc.backupsOnly === true, ...specsOf(pc.memory), disk: pc.disk ?? null }))), projects, held: autoHeldWhy(set), at: Date.now() };
    bridgeCache = { at: view.at, view };
    return view;
  })().finally(() => { bridgeBusy = null; });
  return bridgeBusy;
}
/** The last view at once (the list is drawn every few seconds), read again in the background once a minute old. */
export function bridgeBackupsNow(): BridgeBackups | null {
  if (!bridgeCache || Date.now() - bridgeCache.at > 60_000) void bridgeBackups().catch(() => undefined);
  return bridgeCache?.view ?? null;
}

/** "Copy to my nodes" ticked or not for one project. */
export async function bridgeBackupSet(dir: string, on: boolean): Promise<BridgeBackups> {
  await d.store.updateJson(pb.CHOSEN_FILE, {}, now => {
    const rest = pb.cleanChosen(now).dirs.filter(x => pb.keyOf(x) !== pb.keyOf(dir));
    return { dirs: on ? [...rest, dir] : rest };
  });
  return bridgeBackups();
}

/** A linked PC's address without the port ("192.168.0.40"), or '' when it has none. */
function hostOf(url: string | undefined): string {
  try { return url ? new URL(url).hostname : ''; } catch { return ''; }
}

/**
 * "Back up now": a backup to every linked PC that keeps them, or only to the ones chosen (by id). Says where it went,
 * with each copy's transfer id so the window can follow it (bridgeBackupProgress).
 */
export async function bridgeBackupNow(only?: string[]): Promise<{ ok: boolean; started: string[]; ids: string[]; error?: string }> {
  const pcs = await netPcs();
  const bytes = setBytes(await backupSet());
  const can = carry.backupOrder(pcs.filter(pc => !carry.projectsWhy(pc) && !roomOn(pc, bytes) && (!only || only.includes(pc.id))));
  if (only && !only.length) return { ok: false, started: [], ids: [], error: 'No PC is chosen. Tick at least one PC to back up to.' };
  if (!can.length) {
    return { ok: false, started: [], ids: [], error: only && pcs.length ? 'None of the chosen PCs can take a backup now: read the line under each one.' : pcs.length ? `No linked PC can take a backup now: ${pcs.map(pc => carry.projectsWhy(pc)).join('; ')}.` : 'No PC is linked yet. Link one (TOMLIN, Network, Connect a PC), then tick "Enable backups" on it.' };
  }
  const started: string[] = [];
  const ids: string[] = [];
  const settings = await d.store.settings();
  for (const pc of can) {
    const r = settings.remotes.find(x => x.id === pc.id);
    if (!r) continue;
    const t = transfers.start({ kind: 'projects', what: 'Your projects', pc: r.id, pcName: labelOf(r) }, (progress, signal) => sendProjects(r, progress, signal));
    if (!('error' in t)) { started.push(r.name); ids.push(t.id); }
    else {
      // already backing up to that PC (the 10-minute round, or a press a moment ago): follow that copy instead
      const busy = transfers.view().find(x => x.pc === r.id && x.state === 'working' && x.kind === 'projects');
      if (busy) { started.push(r.name); ids.push(busy.id); }
    }
  }
  return started.length ? { ok: true, started, ids } : { ok: false, started, ids, error: 'Every linked PC that keeps backups is busy with another copy now. Try again in a minute.' };
}

/** How the copies Back up now started are going: each one's PC, state (working, done, failed, stopped) and words. */
export function bridgeBackupProgress(ids: string[]) {
  return transfers.view().filter(t => ids.includes(t.id)).map(t => ({ id: t.id, pc: t.pc, pcName: t.pcName, state: t.state, done: t.done, bytes: t.bytes, said: t.said }));
}

/** "Bring back": one project from the newest backup on a linked PC, into a new folder ("restored projects"). */
export async function bridgeBackupBack(dir: string, pc: string): Promise<{ ok: boolean; error?: string; to?: string }> {
  const name = (await projectsDone())[pc]?.parts?.[pb.keyOf(dir)]?.name;
  if (!name) return { ok: false, error: 'That PC has no backup of this project yet.' };
  const r = await projectsBack({ pc, only: name });
  return r.status === 200 ? { ok: true, to: join(dirname(d.carry.backupsDir), 'restored projects') } : { ok: false, error: String((r.body as { error?: unknown }).error ?? 'It could not start.') };
}
