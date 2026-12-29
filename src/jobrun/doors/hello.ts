// Doors of the network door that say how this PC is: hello (what it is, what it can do, its models), its meters, and
// reading its hardware again.
import { access, readFile } from 'node:fs/promises';
import { KEPT_AS } from '../../memlog.ts';
import { availableParallelism, uptime } from 'node:os';
import * as share from '../../share.ts';

/**
 * When this PC's lockout ends, as the main PC's padlock says it: its end time, or for one with none set the 12 hours it
 * ends by itself (share.awayEnds: never past 12 hours from its start). Sent as null only if neither can be read, so the
 * padlock never says "its TOMLIN is older" of a PC on this version.
 */
const awayUntilOf = (away: { since: string; until?: string | null }): string | null => {
  const t = share.awayEnds(away);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};
import * as guestpass from '../../guestpass.ts';
import * as nodeline from '../../nodeline.ts';
import * as nodestaff from '../../nodestaff.ts';
import * as carry from '../../carry.ts';
import * as hostpin from '../../hostpin.ts';
import * as stickupdate from '../../stickupdate.ts';
import { LINUX_CAN } from '../../linuxupdate.ts';
import { DRIVE_CAN, DRIVE_RUN } from '../../driveinstall.ts';
import { NVFIX_CAN, NVFIX_RUN } from '../../nvfix.ts';
import { RAM_CAN } from '../../ramtest.ts';
import { PERM_CAN } from '../../permset.ts';
import { COMPUTE_CAN, appThreads, computeNow } from '../../compute.ts';
import { GPU_CAN, gpuNow, gpuProbeNow } from '../../gpu.ts';
import { driveOf, driveReportNow } from '../../modelhome.ts';
import { failedNow } from '../../failedcopies.ts';
import { copyDrivesOfModels, drivesOfModels, seedingOf } from '../modelmap.ts';
import { torrentDrivesNow } from '../../torrentdirs.ts';
import { jobsHere } from '../../drivejobs.ts';
import { forHello, speedNow } from '../../speedtest.ts';
import { DRAW_REFS_CAN } from '../../drawrefs.ts';
import { RULES_CAN } from '../../rules.ts';
import { BACKUP_CAN, type HelloBackupDrive } from '../../backups.ts';
import { MEMORY_CAN, PICTURE_MEMORY_CAN } from '../../memmodels.ts';
import { loadingOf } from '../../loadline.ts';
import { LOOP_CAN } from '../loopask.ts';
import { ROUNDS_CAN } from '../tooltalk.ts';
import { bootHere, sawHostBoot } from '../../pclog.ts';
import { lentTo, loanEndedFor } from '../maxnode.ts';
import { d } from '../shared.ts';
import { MELODY_CAN } from '../../melodyswitch.ts';
import { melodyHere } from './melody.ts';
import type { Door } from './door.ts';

export const hello: Door = async (c, n) => {
  const { req, res, who, guest, may, away } = c;
  const { workerJson, keepOf, sharedNow, stickApps, LINUX_DOOR, line, GUEST_CAN, installedAt, keptDiskNow, memRoomNow, modelsRoomNow, videosNow, runnerHello, imageHello, onThisPc, clusterHello, lanList, chatCharsHere, askReadByHost } = n;
  const v = d.chat.view;
  const models = (await sharedNow()).filter(m => may(m.id));
  const allow = carry.ownAllow(n.shareState.allow, !!n.usbStick || n.shareState.usbNode === true);
  // Whether the stick's Linux update helper is running (its door is there), looked at without holding up the thread.
  const linuxHelper = !guest && !!n.usbStick && (await access(LINUX_DOOR).then(() => true, () => false));
  // And its root helper for installing onto a drive (src/driveinstall.ts), set up on a live stick only.
  const driveHelper = !guest && !!n.usbStick && (await access(`${DRIVE_RUN}/door`).then(() => true, () => false));
  // And its root helper for NVIDIA's driver fix (src/nvfix.ts), set up on a PC with Debian installed only.
  const nvfixHelper = !guest && !!n.usbStick && (await access(`${NVFIX_RUN}/door`).then(() => true, () => false));
  // What a stick keeps over a power-off, as its start script wrote it (src/memlog.ts): the host says why a hire's model
  // cannot be saved to its drive when it keeps nothing (src/stickmodel.ts).
  const keptSaid = !guest && n.usbStick ? (await readFile(KEPT_AS, 'utf8').catch(() => '')).trim() : '';
  const kept = keptSaid === 'live' || keptSaid === 'file' || keptSaid === 'none' ? keptSaid : '';
  // Its Melody on startup, and whether it can be switched from there (src/melodyswitch.ts): told to the admin PC it was
  // minted for only (the link made with its admin key), the one PC its door takes the switch from.
  const byAdmin = !guest && !!n.usbStick && who.byKey === true;
  const melody = byAdmin ? await melodyHere(n).catch(() => null) : null;
  // A guest is told only what it may use: its pass's models, no tick but pulling updates, nothing about other links,
  // drives or backups, and what it may not do left out of "can" (the doors refuse it anyway). Nor this PC's memory
  // (it holds the Windows computer name and every loaded model's name), its total meter, its runner, speed, how
  // long it has been up, or when its owner is at it: only whether it is busy. Its own tally is at /worker/usage.
  const asGuest = <T extends Record<string, unknown>>(h: T) => {
    // A host's link may give this PC a host PIN (src/hostpin.ts): it is told so, and whether it holds one here now.
    // LOOP_CAN (2 Dec 2026): a suspected loop in an answer for that PC can be put to it; never said to a guest.
    // FREE_CAN (2.2.56): it takes the admin key from this link with nothing typed, unless its owner took that key away;
    // since the security audit (L-1) only in the minutes after this link was made, or in place of a key it holds.
    // COMPUTE_CAN (2.2.84): it has the compute doors; `computing` is the app job running here now, if any;
    // `computeThreads` the threads a job here may use, by its owner's "CPU threads apps may use".
    // GPU_CAN (2.2.88): the GPU door; `gpu` its card check (src/gpu.ts), `gpuComputing` an app's GPU job here now.
    // SIGNED_PUSH (security audit L-1): a pushed TOMLIN is checked by the release's signed app list sent with it.
    if (!guest) return { ...h, can: [...(h.can as string[]), hostpin.CAN, ...((d.hostKeyFree ? d.hostKeyFree(who) : !d.hostKeyTaken?.(who.hash)) ? [hostpin.FREE_CAN] : []), LOOP_CAN, COMPUTE_CAN, GPU_CAN, stickupdate.SIGNED_PUSH, ...(n.usbStick && stickApps ? [stickupdate.CAN] : []), ...(linuxHelper ? [LINUX_CAN] : []), ...(driveHelper ? [DRIVE_CAN] : []), ...(nvfixHelper ? [NVFIX_CAN] : []), ...(n.usbStick && process.platform === 'linux' ? [RAM_CAN] : []), ...(melody?.can ? [MELODY_CAN] : [])], hostPin: d.hostPinHeld(who.hash), hostKey: d.hostKeyHeld(who.hash), clock: n.clockHere.hello(), computing: computeNow(), computeThreads: appThreads(availableParallelism(), n.shareState.computeThreads), gpu: gpuProbeNow(), gpuComputing: gpuNow(), ...(n.usbStick ? { usb: true } : {}), boot: bootHere(), ...(kept ? { kept } : {}), ...(melody ? { melody } : {}) };
    const pass = guestpass.passOf(n.shareState, who);
    const busy = !!away || line.running().length > 0 || line.waiting().length > 0;
    // Each pass model without what it says of the owner (guest audit P2-1): when it was last used here, the hires on
    // it, and the ids of models not on the pass that it guesses with.
    const bare = (Array.isArray(h.models) ? h.models : []).map((m: Record<string, unknown>) => {
      const { usedAt: _u, assigned: _a, guessers: _g, draft: _d, read: _r, trained: _t, runner: _n, ...rest } = m;
      return rest;
    });
    return { ...h, models: bare, state: h.state === 'away' ? 'busy' : h.state, busy, away: null, awayUntil: null, memory: null, meter: null, up: null, installed: null, restarts: false, runner: null, speed: null, can: (h.can as string[]).filter(c => GUEST_CAN.includes(c)), allow: { ...carry.NO_ALLOW, give: allow.give, off: false, compute: false, gpu: false }, plainLinks: false, ask: null, lentTo: null, cluster: null, disk: null, drives: [], modelsDrive: '', modelsRoom: null, cpu: null, memModels: null, passAsks: [], loading: null, guest: { label: pass?.label ?? '', expires: pass ? guestpass.linkEnds(who, pass) : who.expires ?? null, caps: nodeline.cleanCaps(n.shareState.guestCaps) } };
  };
  // A host's hello carries its time: the gap between the two clocks is learned here, for this PC's window and log
  // (src/clocksync.ts K1). Its switch, and whether it can set its clock, go back in "clock" (never to a guest).
  if (!guest) n.clockHere.saw(c.body.now, who.name, c.body.zone);
  // And how it started, for this PC's log lines about it (src/pclog.ts hostLog); an older host says nothing of it.
  if (!guest) sawHostBoot(who.hash, c.body.boot);
  const up = { since: d.startedAt, pc: Math.round(uptime()) };
  const installed = installedAt();
  // Requests from guests whose pass this host made: its own to answer (on its screen).
  const giver = keepOf(who);
  const passAsks = (n.shareState.passAsks ?? []).filter(a => !a.answer && a.by === giver).map(a => ({ id: a.id, name: a.name, expired: a.expired, text: a.text, at: a.at }));
  // The disk that keeps other PCs' backups here, so they see the room left: as last read, never waited for.
  const disk = keptDiskNow();
  // As last read, never waited for (src/modelhome.ts driveReportNow): this answer has 3 s.
  const driveJobs = jobsHere();
  const drives = driveReportNow().map(x => ({ ...x, jobs: driveJobs[x.drive] ?? [] }));
  // The drive a model sent here is written to (its models folder): the Move window's free space is that drive's.
  const modelsDrive = driveOf(d.carry.chatDir);
  // The drive each model's files are on ("chat:<id>" -> "D:"), for the host's Model storage page (src/jobrun/modelmap.ts).
  const modelDrives = guest ? {} : drivesOfModels(models);
  // The other drives that hold a whole copy of a model too, so Model storage shows it under each (an older host ignores it).
  const modelCopyDrives = guest ? {} : copyDrivesOfModels(models, modelDrives);
  // Files a linked PC sent here that failed its check, set aside as <name>.failed: shown on the host's Model storage,
  // to delete from there (src/failedcopies.ts). As last read, never waited for; never told to a guest.
  const failed = guest ? [] : failedNow(d.carry.chatDir);
  // Its drives with a torrents folder (as last looked, never waited for), and the models kept for seeding in one (src/torrentdirs.ts).
  const torrentDrivesHere = guest ? [] : torrentDrivesNow(drives);
  const seeding = guest ? [] : seedingOf(models);
  // Its move between its own drives now or last (src/server/modelhome.ts), so the admin's Model storage shows it.
  const dm = guest ? null : d.driveMove?.() ?? null;
  const driveMove = dm ? { state: dm.state, to: dm.to, got: dm.got, bytes: dm.bytes, moved: dm.moved, now: dm.now, said: dm.said, skipped: dm.skipped.slice(0, 10), ...(dm.id ? { id: dm.id } : {}) } : null;
  // Its backup drives (Model storage, Backups), as last read: never told to a guest; an older TOMLIN sends none.
  const backupDrives: HelloBackupDrive[] | undefined = guest || !d.backupDrives ? undefined : await Promise.race([d.backupDrives().catch(() => []), new Promise<HelloBackupDrive[]>(r => setTimeout(() => r([]), 1500).unref())]);
  const backupCan = backupDrives ? [BACKUP_CAN] : [];
  // The room on the disk that holds that folder, whatever the system (a Linux node has no drive letters): as last read.
  const modelsRoom = modelsRoomNow(d.carry.chatDir);
  // The folder in RAM a model streamed here is held in (src/memmodels.ts), and its room: a tmpfs answers at once.
  // Its room as last read, never waited for (as the backup disk's): null until the first read is in.
  const memDir = guest ? null : d.carry.memDir?.() ?? null;
  const memModels = memDir ? memRoomNow(memDir) : null;
  const memCan = memDir ? [MEMORY_CAN, PICTURE_MEMORY_CAN] : [];
  // A release that carries the signed app list: a PC that is a guest here may take this TOMLIN (deep audit SEC-01).
  const signedCan = stickupdate.hasAppList(d.update.root) ? [stickupdate.GIVE_SIGNED] : [];
  // Its processor: name, cores and threads, for the host's Cluster page (not told to a guest: asGuest).
  const cpu = d.cpu?.() ?? null;
  // build: what code this copy is (src/update.ts buildId), so the main PC tells one version with other files apart.
  // loanEnded: how this PC's last loan to the PC asking ended (src/loanend.ts), so its runner's stop is said with this PC's reason.
  // plainLinks: always true: this PC takes an unencrypted Max mode or Cluster stream when its host asks (the host decides;
  // no permission here). An older TOMLIN says its own tick, and the host keeps a load encrypted when one says false.
  // Off since the lock screen's "Send now": the main PC reading this hello has the request (logged here once).
  if (away && !guest && n.shareState.ask && !n.shareState.ask.forced) askReadByHost(n.shareState.ask.at, who?.name || 'The host');
  if (away) return workerJson(res, 200, asGuest({ name: n.shareState.name, version: d.version, build: d.build(), model: null, ctx: d.runNow().ctx, state: 'away', away: away.since, awayUntil: awayUntilOf(away), ask: null, memory: d.memory(), can: ['models', 'draw-models', 'carry', 'update', 'outbox', 'usage', 'git', 'fetch', 'runner', 'tune', 'max', 'receive', 'model-remove', 'ctx-set', 'ctx-exact', 'update-pin', 'give', 'tooltalk', 'carry-sum', 'model-staff', 'passes', 'power-off', PERM_CAN, 'peers', 'peer-copy', 'drive-jobs', 'dl-queue', 'models-where', 'cache-set', 'hardware-rescan', 'video-carry', 'force-set', 'dl-remove', 'torrent-folder', 'model-to-drive', 'drive-copy', DRAW_REFS_CAN, RULES_CAN].concat(memCan, backupCan).concat(signedCan), image: null, models: models.map(x => ({ ...x, loaded: false, busy: false })), videos: guest ? [] : videosNow(), allow, plainLinks: true, chatChars: await chatCharsHere(), restarts: d.update.restarts, up, meter: d.meter(), installed, disk, drives, modelsDrive, modelDrives, modelCopyDrives, failed, torrentDrives: torrentDrivesHere, seeding, ...(backupDrives ? { backupDrives } : {}), driveMove, modelsRoom, runner: runnerHello(), cpu, lentTo: lentTo(), ...(guest ? {} : { loanEnded: loanEndedFor(who.hash) }), speed: forHello(speedNow()), passAsks, memModels, line: { running: line.running().length, waiting: line.waiting().length } }));
  // The connected models are named (every model here is lent; to a guest, only its pass's).
  const lent = (id: string | null | undefined) => !!id && onThisPc().includes(id) && may(id);
  const img = imageHello();
  // The lock screen's request, read now by the main PC: logged here once, and the lock screen says the host has it.
  const pending = guest ? null : share.askPending(n.shareState.ask);
  if (pending) askReadByHost(pending.at, who?.name || 'The host');
  return workerJson(res, 200, asGuest({ name: n.shareState.name, version: d.version, build: d.build(), ask: share.askPending(n.shareState.ask), model: v.state === 'connected' && lent(v.model) ? v.modelName : null, ctx: d.runNow().ctx, state: v.state, memory: d.memory(), can: ['turns', 'draw', 'draw-outbox', 'stats', 'models', 'draw-models', 'think', 'carry', 'update', 'outbox', 'usage', 'git', 'fetch', 'runner', 'tune', 'max', 'web', 'receive', 'model-remove', 'ctx-set', 'ctx-exact', 'update-pin', 'give', 'tooltalk', ROUNDS_CAN, 'carry-sum', 'model-staff', 'passes', 'power-off', PERM_CAN, 'peers', 'peer-copy', 'drive-jobs', 'dl-queue', 'models-where', 'cache-set', 'hardware-rescan', 'video-carry', 'force-set', 'dl-remove', 'torrent-folder', 'model-to-drive', 'drive-copy', DRAW_REFS_CAN, RULES_CAN].concat(memCan, backupCan).concat(signedCan), image: lent(img.model) ? img : { ...img, model: null, name: null, styles: [] }, models, videos: guest ? [] : videosNow(), away: null, loading: lent(v.model) && (!v.model || d.earlyLoading?.() !== v.model) ? loadingOf(v) : null, allow, plainLinks: true, chatChars: await chatCharsHere(), restarts: d.update.restarts, up, meter: d.meter(), installed, disk, drives, modelsDrive, modelDrives, modelCopyDrives, failed, torrentDrives: torrentDrivesHere, seeding, ...(backupDrives ? { backupDrives } : {}), driveMove, modelsRoom, runner: runnerHello(), cpu, lentTo: lentTo(), ...(guest ? {} : { loanEnded: loanEndedFor(who.hash) }), speed: forHello(speedNow()), passAsks, memModels, line: { running: line.running().length, waiting: line.waiting().length }, cluster: guest ? null : clusterHello(req.socket.localAddress), addrs: guest ? [] : lanList().map(n => n.address) }));
};

// The admin's "Scan for hardware changes" (Network): this PC reads its processor, RAM and cards again and says what
// changed; the next hello carries the new figures. A host's door only (src/guestpass.ts HOST_ONLY_DOORS).
export const hardwareRescan: Door = async (c, n) => {
  const { res } = c;
  const { workerJson } = n;
  const changes = d.rescanHardware ? await d.rescanHardware() : [];
  return workerJson(res, 200, { changes, memory: d.memory() });
};

// This PC's meters for the head of a paired PC's chat with someone here: read from what the sampler measured in
// the last second for this PC's own top bar, so asking every few seconds adds no measuring here.
export const stats: Door = async (c, n) => {
  const { res, body, who, guest, may } = c;
  const { workerJson, keepOf, sharedNow, loadedForPc } = n;
  // A guest's asking keeps nothing loaded (security audit G-3): its answers do (nodestaff.afterRun), so a chat left open
  // there no longer holds a pass model for good by asking for these every few seconds.
  if (!guest) nodestaff.keepChat(loadedForPc, keepOf(who), typeof body.model === 'string' ? body.model : '', Date.now());
  // What is loaded here now, by name (a guest hears only of its pass's models), so the asking PC's bar is true.
  // A guest is told how busy the processor is, never this PC's memory or its graphics card (as hello leaves them out).
  const meters = d.stats();
  return workerJson(res, 200, { ...meters, ...(guest ? { ram: null, gpu: null } : {}), loaded: nodestaff.loadedOf((await sharedNow()).filter(m => may(m.id))) });
};
