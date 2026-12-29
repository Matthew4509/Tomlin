// The chat runners and the image pane: what is loaded, where a model goes, whether it fits, how each was started.
import { usedFromTimings } from '../meter.ts';
import { cardFit, neededBytes, pictureFactsOf, pictureFit, picturePcOf, withMeasured } from '../calc.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { stat } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { freemem, totalmem } from 'node:os';
import { dirname, join } from 'node:path';
import { programFor, type RpcProgram } from '../maxlend.ts';
import { builtInListed, cardLabels, cardsOf, listDevices, listSdDevices, mixedIds, mixedWords, pickSdDevice, startCards, type Card } from '../devices.ts';
import { mixedExe } from '../mixedrunner.ts';
import { cardRetry, pinFound, pinNote, pinWords } from '../cardpin.ts';
import { READY_ASK_MS, runnerEnv } from '../worker.ts';
import { fileTime, oldRunnerNote, type StartedWith } from '../oldrunner.ts';
import { ctxWarn as ctxWarnOf, gotOfProps, keptKey, type CtxWarn } from '../ctxgot.ts';
import { log } from '../log.ts';
import { step } from '../loopwatch.ts';
import { PLACE_CAP_MS, PlaceLine } from '../placeline.ts';
import { quietWatch } from '../quietwatch.ts';
import { memBreakdown } from '../memlog.ts';
import * as picmemory from '../picmemory.ts';
import { videoBusy } from '../video.ts';
import type { Gpu } from '../hardware.ts';
import { buildFits, ccFromName, crashedHere, cudaOrder, type Device, type GpuFacts, firstStartNote, missingCardRunner, pinOfRunner, RUNNER_PINS, runnerDevice, runnerOfPin, type RunnerName, tccNote, testedHere } from '../runtimes.ts';
import type { Option } from '../runnermatch.ts';
import { noCardStart } from '../runnerpush.ts';
import { chatArgs, fileFault, notePlainStart, TEMPLATE_FAULT, VISION_FAULT, whyItFailed, type ChatRun } from '../llama.ts';
import { startSeconds } from '../loadlimit.ts';
import { buildNeededFor, buildNo, latestHint, needWith, needWords, pinForNeed } from '../runnerneed.ts';
import { Pane } from '../pane.ts';
import * as runnersOf from '../runners.ts';
import { readings, runnerFetch, runnerJson, streamChat } from '../engine.ts';
import { runnerHeaders } from '../runnerkeys.ts';
import { earlyGivesWay, earlyLetGo, holdPreload, REPEAT_LOADS, RepeatFaults } from '../preload.ts';
import type { Asked } from '../worker.ts';
import { Images } from '../images.ts';
import { TONES } from '../persona.ts';
import { cacheBytes, knownLookupTables, lookupTables, modelShape, tensorParts, type ModelShape } from '../gguf.ts';
import { cardRestOf, computeBytes, MOE_MARGIN, moeSplit, moeWords, placesMoe } from '../moeplace.ts';
import { drafterPathFor, modelCaps, templatePathFor, visionPathFor, type Caps } from '../capabilities.ts';
import { toolGroup } from '../toolgroups.ts';
import { asSaved, autoCache, bigContextNote, cleanRunWith, devicesForRun, guessersFor, hasLazyMode, lazyOffFor, loadWayLine, pickRoomyCtx, readInFor, withLendersRoomy } from '../runset.ts';
import { cleanFoldWait } from '../layers.ts';
import { plainModelName } from '../llama.ts';
import { incompleteWords } from '../models.ts';
import { DEFAULT_RUN, type RunOptions, type Settings } from '../store.ts';
import { shortBuild } from '../update.ts';
import { BUILD, GB, HOME, ROOT, type Routes, VERSION, apiError, body, cachedCopies, chatModels, gbText, hardware, hidden, hwKey, json, modelsHome, objectBody, publicSettings, runnerChecks, runtimes, sampler, shortName, store, toolGroups } from './core.ts';
import { answeringBusy, answeringFor, endAnswer, stepHolds, stopOn, takeChat, takeTurn } from './answering.ts';
import { askOf, cancelWords, cleanDecision, makeWay, waitWords, type Decision, type Held, type LoadAsk } from '../loadrules.ts';
import { lendingFor, stickNode } from '../jobrun/node.ts';
import { linkedModel, modelNamer } from '../v1model.ts';
import { whoList } from './people.ts';
import { alsoDrawing, paneJob } from './pictures.ts';
import { readSpeedsNow } from './thispc.ts';
import { jobRoutes } from './jobs.ts';
import { finderBusy } from './finder.ts';
import { proofWaits } from '../copyproof.ts';
import { labelOf, lenderEndOf, loanBusyWhy, maxCandidates, maxLent, maxLoad, optionsOf, plainStatus, shareAll } from '../jobrun/maxhost.ts';
import { LENDER_NOT_CRASH, RPC_GONE } from '../loanend.ts';
import { lastHello } from '../jobrun/links.ts';
import { hasCluster } from '../cluster/members.ts';
import { aloneRefusal, fitsOnePc, type AloneFacts } from '../cluster/engine.ts';
import { MaxSpeeds, maxEngine, maxGate, maxReload, maxRoute, reloadWhy, swapOutFor, type Engine, type Gate } from '../maxmode.ts';
import { writeAtomic } from '../atomic.ts';
import { maxPlaced, maxSplit } from '../jobrun/maxplaced.ts';
import { maxExperts } from '../jobrun/epload.ts';
import { CONTEXT_SIZES } from '../webctx.ts';
import { LoadSpeeds, estimateSeconds, learned, lentShare, planLoad, START_SECONDS } from '../loadeta.ts';
import { COLD, expectFor, keepLoad, warmNow, WARM } from '../loadwarm.ts';
import { driveKinds, driveOf, driveReadSpeeds, kindsKnown, setDriveRates, setLoadingNow } from '../modelhome.ts';
import { probeRead } from '../diskprobe.ts';
import * as slotsLib from '../slots.ts';
import { freeCredit } from '../memmodels.ts';
import { CardLoads } from '../loadshort.ts';

/** Each drive's read speed and each lending PC's link speed, measured by the loads before (src/loadeta.ts). */
export const loadSpeeds = LoadSpeeds.open(HOME.data);
// Model storage shows each drive's speed, here and on the linked PCs this PC tells (src/modelhome.ts driveSpeed).
setDriveRates(() => Object.fromEntries(Object.entries(loadSpeeds.figures().drives).map(([d, f]) => [d.toUpperCase(), f.rate])));

// The chat runners (src/runners.ts): one llama-server per chat model loaded at once. A loaded model stays until it is
// dropped or another needs its place: the next model goes beside it when it fits, else the least recently used goes.
export const runners: Pane[] = [];
/** How each runner's model was started (context, cache), and when each last answered. */
const runnerRun = new Map<Pane, RunOptions>();
/** Each runner's last start: whether it was given its model's vision add-on (--mmproj), so it can look at pictures. */
const runnerSees = new WeakMap<Pane, boolean>();
/** The runner is connected and was started with its model's vision add-on: a picture sent with a message reaches the model. */
export const seesPictures = (runner: Pane): boolean => runner.view.state === 'connected' && runnerSees.get(runner) === true;
/** The runner build each runner's start had to use (Max mode: the lending PCs' build), for the old-runner check. */
const runnerWant = new Map<Pane, Want | undefined>();
/** The program each runner's model was started from (src/oldrunner.ts), once it connected. */
const runnerStart = new Map<Pane, StartedWith & { model: string }>();
/** A loaded chat model whose runner got less context than asked (src/ctxgot.ts): said on its pane until kept or tried again. */
const ctxWarns = new Map<Pane, CtxWarn & { model: string }>();
export const runnerUsed = new Map<Pane, number>();
/** Runners asked at least once (a chat message, a job step or the API) since their model loaded. Idle unload waits for
 * this: a model loaded by Connect or Load early and never asked stays loaded. The warm-up does not count. */
export const runnerAsked = new Set<Pane>();
/** Whether each runner's load now is warm (its model loaded since the PC started: src/loadwarm.ts). */
const runnerWarm = new Map<Pane, boolean>();
/** The file size of the model each runner is loading, kept with its load time (src/loadwarm.ts BYTES). */
const runnerBytes = new Map<Pane, number>();
function addRunner(): Pane {
  const p = new Pane('chat');
  // A crash with automatic fallback on for the model moves it to the next runner from its next answer (src/server/faults.ts):
  // it is not started again on the runner that just stopped.
  p.restartWhy = model => {
    const s = store.peek();
    return s && runOf(s, model).fallback ? 'automatic fallback is on for it, so its next answer starts it on the next runner' : '';
  };
  p.onChange = view => {
    sampler.watch(watchedPids());
    if (view.state === 'connected') {
      runnerUsed.set(p, Date.now());
      runnerAsked.delete(p);
      // Kept as a cold or a warm load (src/loadwarm.ts), with when it ended, so the next estimate takes the right kind.
      const warm = runnerWarm.get(p) ?? false;
      if (view.model && view.loadSeconds) void store.saveSettings({ loadSeconds: keepLoad(`chat:${view.model}`, view.loadSeconds, warm, Date.now(), runnerBytes.get(p) ?? 0) }).catch(e => console.error('Could not save the load time:', e));
      // The speeds this load measured, kept for the next estimate (once: the track is let go).
      const t = p.worker.track;
      if (t && view.loadSeconds) loadSpeeds.keep(t.plan, learned(t.plan, view.loadSeconds, t.measuredRate(), t.driveBytes(), warm));
      p.worker.track = null;
    } else {
      // A load that read at least half the weights and then failed, was stopped, or started again still measured its drive.
      const t = p.worker.track;
      const rate = t ? (t.lesson ?? (view.state === 'failed' || view.state === 'disconnected' ? t.measuredRate() : null)) : null;
      if (t && rate) {
        t.lesson = null;
        loadSpeeds.keep(t.plan, { read: rate });
      }
    }
  };
  runners.push(p);
  return p;
}
addRunner();
// While a chat or picture model loads, the hello's drive reading starts no program (src/modelhome.ts setLoadingNow).
setLoadingNow(() => runners.some(p => p.view.state === 'loading') || images.pane.view.state === 'loading');
// Proving another copy of a model the same as the listed one (src/copyproof.ts) waits while a model loads or answers
// (a picture or video job too) and while a speed test runs: its reads would slow the answer and skew the figures.
chatModels.proof.busy = () => proofWaits({ loading: runners.some(p => p.view.state === 'loading') || images.pane.view.state === 'loading', answering: answeringBusy() || images.busy() || videoBusy(), testing: !!finderBusy() });
export const watchedPids = () => [...runners.map(p => p.worker.pid), images.pane.worker.pid].filter((p): p is number => !!p);
/** Every runner as src/runners.ts sees it: the model, the memory it holds now, when it last answered, answering now. */
/** A loaded model's file size, which it holds in RAM (src/runners.ts RunnerLook.file); 0 for one in the memory folder, already counted as used there. */
function fileHeld(model: string | null | undefined): number {
  const m = model ? chatModels.list().find(x => x.id === model) : undefined;
  return m && !m.memory ? m.bytes : 0;
}
function runnerLooks(): runnersOf.RunnerLook[] {
  return runners.map(p => {
    const v = p.view;
    return { model: v.model ?? null, name: shortName(v.modelName ?? v.model ?? ''), state: v.state, ram: v.pid ? sampler.latest.processes[v.pid]?.ram ?? 0 : 0, usedAt: runnerUsed.get(p) ?? 0, busy: answeringBusy(p), file: fileHeld(v.model), card: v.pid ? sampler.latest.processes[v.pid]?.gpuDedicated ?? 0 : 0 };
  });
}
/**
 * A model loaded on this PC's graphics card now (for an app's GPU job, src/gpu.ts): its name, or ''. A runner on the
 * card (not the CPU build) counts while it loads (its memory shows only as the weights arrive), and once loaded when it
 * holds over 256 MB of the card's own memory or when that was not read for it. The figure was not read in the first
 * seconds after a model started (the counters start again) and on a node nobody has open: a GPU job sent the moment an
 * app's chat on a linked PC ended ran beside an 8B model holding 9 GB of its card (13 Dec 2026, F2). The picture model counts
 * the same way when this PC has a card.
 */
const onCard = (v: { state: string; pid?: number | null; device?: string | null }): boolean => {
  if (v.device === 'cpu') return false;
  if (v.state === 'loading') return true;
  const use = v.pid ? sampler.latest.processes[v.pid] : undefined;
  return !use || use.gpuRead !== true || use.gpuDedicated > 256 * 2 ** 20;
};
export function modelOnCard(): string {
  for (const p of runners) {
    const v = p.view;
    if (!v.model || (v.state !== 'connected' && v.state !== 'loading')) continue;
    if (onCard(v)) return shortName(v.modelName ?? v.model) || v.model;
  }
  const img = images.pane.view;
  if (img.model && (img.state === 'connected' || img.state === 'loading') && hardware.gpus.some(g => !g.integrated) && onCard(img)) return 'the picture model';
  return '';
}
/** The runner that answers a chat with no model of its own (the manager, enhance, alt text, /v1 without a model). */
export const main = (): Pane => runners[runnersOf.mainIndex(runnerLooks(), store.peek()?.chat.model ?? null)];
/** How many answers each runner was started to write together (src/slots.ts), and why fewer than asked, by model. */
export const runnerSlots = new WeakMap<Pane, number>();
export const slotNotes = new Map<string, string>();
/** The slots of the runner that has model `id` (1 when none, or started as before). */
export const slotsOf = (id: string) => {
  const p = runnerFor(id);
  return p ? runnerSlots.get(p) ?? 1 : 1;
};
/** The runner holding model `id` (connected or loading), or null. */
export const runnerFor = (id: string | null | undefined): Pane | null => (id ? runners.find(p => p.view.model === id && (p.view.state === 'connected' || p.view.state === 'loading')) ?? null : null);
/** What a runner's model was started with. */
export const runOn = (p: Pane): RunOptions => runnerRun.get(p) ?? { ...DEFAULT_RUN };
/** "The chat pane" for everything that has one model in mind: the main runner. */
export const chat = {
  get view() { return main().view; },
  get worker() { return main().worker; },
  disconnect: () => main().disconnect(),
  busy: () => main().busy(),
};
export const images = new Images({ root: ROOT, models: modelsHome.dir(), data: HOME.data, store, runtimes, hardware, sampler, chatPane: chat, devicesFor: (e, a) => devicesFor(e, a), sdDevice: d => sdDevice(d), fit: (b, p) => fit(b, p), version: VERSION, clipOnCard: () => videoBusy(), beforeLoad: () => earlyGivesWayTo('a picture model') });
/**
 * The picture models' file sizes are kept 10 s and then read again in the background (src/registry.ts memoMs): the
 * model lists and every linked PC's hello look at each file several times, and on TOMLIN's thread each look waited
 * behind a big model's load from the same disk. Whatever tells the chat models' list that files came, went or moved (a
 * download, a delete, a move of the models folder) tells this list too.
 */
export const REGISTRY_MEMO_MS = 10_000;
images.registry.memoMs = REGISTRY_MEMO_MS;
{
  const forgetBefore = chatModels.forget.bind(chatModels);
  chatModels.forget = () => {
    forgetBefore();
    images.registry.forget();
  };
}
// The folder chosen under Models > "Models in another folder" is searched for picture-model files too.
// So are the folders models were kept in before another was chosen (Where models are kept), until their models are moved.
images.registry.copies = () => [...cachedCopies(), ...modelsHome.others(), ...chatModels.others()];
// Picture models streamed into this PC's memory (src/picmemory.ts): read there last; a restart empties them (no half model is left
// looking installed); one loaded and then unloaded, or never used for a while, or in the way of another stream, is let go.
images.registry.inMemory = name => picmemory.heldPath(chatModels.memory, name);
picmemory.sweep(chatModels.memory);
export const pictureMemory = picmemory.watcher({
  mem: () => chatModels.memory,
  loaded: () => images.holding(),
  letGo: (id, files) => log.info('models', `Picture model ${id} was let go from this PC's memory (${files.length} file${files.length === 1 ? '' : 's'}): it was streamed here, and is copied again when next needed.`),
});
setInterval(() => pictureMemory.tick(), 5000).unref();
const panes = { chat, image: images.pane };
/** When each pane was last used; "chat" is the main runner's (a hire's runner is marked where it answers). */
export const lastUsed = {
  image: 0,
  get chat() { return runnerUsed.get(main()) ?? 0; },
  set chat(t: number) { runnerUsed.set(main(), t); },
};

/** When the picture model last finished loading: idle unload waits until it has drawn once after that. */
let imageLoadedAt = 0;
images.pane.onChange = view => {
  sampler.watch(watchedPids());
  if (view.state === 'connected') {
    lastUsed.image = Date.now();
    imageLoadedAt = lastUsed.image;
    if (view.model && view.loadSeconds) void store.saveSettings({ loadSeconds: { [`image:${view.model}`]: view.loadSeconds } }).catch(e => console.error('Could not save the load time:', e));
  }
};

// ---- Status ----

/**
 * A runner's memory: `ram` (what Windows counts in its RAM), `gpu` (on a graphics card's own memory) and `borrowed` (the
 * graphics memory Windows calls shared: RAM the chip works from, already inside `ram`). In use = ram + gpu. Measured
 * 5 Oct 2026 on the HD 520: Gemma 2 2B held 2.76 GB of RAM and 2.67 GB shared, and Windows lost 2.7-2.8 GB, not 5.4.
 */
function paneStatus(pane: Pane) {
  const v = pane.view;
  const use = v.pid ? sampler.latest.processes[v.pid] : undefined;
  const old = runners.includes(pane) ? oldRunnerOf(pane) : '';
  const track = v.state === 'loading' ? pane.worker.track : null;
  const load = track ? track.view(Date.now(), use ? use.ram + use.gpuDedicated : undefined, v.stage) : null;
  const cw = v.state === 'connected' ? ctxWarns.get(pane) : undefined;
  return { ...v, ctxWarn: cw && cw.model === v.model ? cw : null, note: [v.note, old].filter(Boolean).join(' ') || null, memory: use ? { ram: use.ram, gpu: use.gpuDedicated, borrowed: use.gpuShared } : null, idleMinutes: 0, load };
}

/**
 * A connected chat model on a runner other than the one a start would pick now (a runner installed, updated or picked
 * for it since it loaded): the line saying so (src/oldrunner.ts), else ''. It is shown, not acted on: freeing it on its
 * own could cut off an answer or a job step, and a big model takes many minutes to load again.
 */
function oldRunnerOf(p: Pane): string {
  const v = p.view;
  const was = runnerStart.get(p);
  if (v.state !== 'connected' || !v.model || !v.device || !was || was.model !== v.model || was.device !== v.device) return '';
  try {
    // The model's settings now, not the ones it was loaded with: a runner picked for it since (its gear, the speed
    // finder, the crash notice's "Use this runner") is what a start would use now.
    const s = store.peek();
    const run = s ? runOf(s, v.model) : runOn(p);
    const now = chatExe(v.device, heldRunner(run), run, runnerWant.get(p));
    return oldRunnerNote(was, now.exe ? now : null, now.exe ? fileTime(now.exe) : null);
  } catch {
    return '';
  }
}

/**
 * The chat pane as the open chat sees it: the runner of the model this chat answers on (the one picked for it). When
 * that model is not loaded, the pane says Disconnected for it, and a model loaded for someone else is listed beside it,
 * not shown as this chat's (it would read as Connected, and Disconnect would drop someone else's model).
 */
function chatPaneFor(s: Settings) {
  const m = main();
  const want = s.chat.model;
  const elsewhere = !!want && !!m.view.model && m.view.model !== want && m.view.state !== 'disconnected';
  const base = { idleMinutes: s.chat.idleMinutes, threadsSetting: s.chat.threads };
  if (!elsewhere) return { pane: { ...paneStatus(m), ...base, working: answeringBusy(m) }, beside: (p: Pane) => p !== m };
  // This chat's model failed to load while another loads or is loaded beside it: its own runner says failed, and why
  // (it showed Disconnected with no reason: stress test DL-S28, 5 Dec 2026).
  const failed = runners.find(p => p.view.model === want && p.view.state === 'failed');
  if (failed) return { pane: { ...paneStatus(failed), ...base, working: false }, beside: (p: Pane) => p !== failed };
  const name = want.split('/').pop()?.replace(/\.gguf$/i, '') ?? null;
  return {
    pane: { ...paneStatus(m), ...base, state: 'disconnected' as const, model: want, modelName: name, pid: null, device: null, error: null, detail: null, note: null, stage: null, lastUnload: null, loadStartedAt: null, memory: null, working: false, load: null },
    beside: () => true,
  };
}

/** App jobs on this PC and whether its owner paused them (src/server/apps.ts sets it; read here without importing it). */
let appsHereHook: () => unknown = () => null;
export const setAppsHereHook = (f: () => unknown) => { appsHereHook = f; };
async function status() {
  // Watch the worker processes from the moment they start (their memory shows while they load, too).
  sampler.watch(watchedPids());
  const s = await store.settings();
  const here = chatPaneFor(s);
  return {
    version: VERSION,
    // What code this copy is, 7 characters (src/update.ts buildId; '' for the first moment after start).
    build: shortBuild(BUILD),
    hardware: sampler.latest,
    gpus: hardware.gpus,
    // The top bar's API row: the app jobs running here, and Pause / Resume.
    apps: appsHereHook(),
    panes: {
      // working: answering, running a job step or drawing now (the top bar asks before dropping it).
      chat: here.pane,
      // The chat models loaded beside the open chat's (two or more chat models on this PC).
      chatAlso: runners.filter(p => here.beside(p) && p.view.model && (p.view.state === 'connected' || p.view.state === 'loading')).map(p => { const st = paneStatus(p); return { model: st.model, modelName: st.modelName, state: st.state, device: st.device, memory: st.memory, working: answeringBusy(p), oldRunner: oldRunnerOf(p) || null }; }),
      image: { ...paneStatus(images.pane), idleMinutes: s.image.idleMinutes, threadsSetting: s.image.threads, ...((job) => ({ job, also: alsoDrawing(job?.id ?? null) }))(paneJob()), working: images.busy() },
    },
    serving: jobRoutes.servingNow(),
    // The chat's Max switch: why it is greyed on the lenders' side now ('' when it can run), and the PCs it would borrow.
    max: maxStatus(),
    // A4: new PCs asking for a linked PC's backups kept here, for the pop-up (the Network page lists them too).
    claims: jobRoutes.claimsWaiting(),
  };
}

// ---- Models and fit ----

/** Will a model of `bytes` fit in what is free now? Counts back what this pane's own loaded model would free. */
/**
 * Card choice (src/devices.ts): the graphics cards this PC's card runners can use, biggest first, read once from each
 * installed runner (and again when the runners installed change). Empty until read, or with no card of its own.
 */
let cardList: Card[] = [];
let cardsRead: { key: string; done: Promise<Card[]> } | null = null;
/** A runner lists a chip built into the processor: a chat start then names the cards (devices.ts startCards). */
let builtInHere = false;
/**
 * A card runner that cannot use any card here, and why: its own device list was empty (a CUDA build with no NVIDIA
 * driver, or none for the card), or a start of it said so (runnerpush.noCardStart). Auto skips it until the runners
 * installed here change; it is never tried only to load the model on the CPU.
 */
const noCard = new Map<Device, string>();
export function readCards(): Promise<Card[]> {
  const exes = (['cuda', 'vulkan', 'rocm'] as const).map(d => ({ d, exe: hardware.gpus.length ? runtimes.exe('llama', d) : null })).filter((x): x is { d: 'cuda' | 'vulkan' | 'rocm'; exe: string } => !!x.exe && (x.d === 'vulkan' || hardware.gpus.some(g => g.vendor === (x.d === 'cuda' ? 'nvidia' : 'amd'))));
  const key = exes.map(x => x.exe).join('|');
  if (cardsRead?.key !== key) {
    noCard.clear();
    cardsRead = {
      key,
      done: Promise.all(exes.map(x => listDevices(x.exe, runnerEnv(x.d)))).then(lists => {
        // An NVIDIA card here that the CUDA runner does not list: that runner cannot use it.
        const at = exes.findIndex(x => x.d === 'cuda');
        if (at >= 0 && !lists[at].length && cardsRead?.key === key) noCard.set('cuda', `the CUDA runner (${runtimes.pins[runtimes.id('llama', 'cuda')]?.name ?? 'CUDA'}) lists no card it can use on this PC`);
        // An AMD card the ROCm runner does not list (a card its build has no code for): Vulkan runs it.
        const rocmAt = exes.findIndex(x => x.d === 'rocm');
        if (rocmAt >= 0 && !lists[rocmAt].length && cardsRead?.key === key) noCard.set('rocm', `the ROCm runner (${runtimes.pins[runtimes.id('llama', 'rocm')]?.name ?? 'ROCm'}) lists no card it can use on this PC`);
        const integrated = hardware.gpus.filter(g => g.integrated).map(g => g.name);
        builtInHere = builtInListed(lists, integrated);
        return (cardList = cardsOf(lists, integrated));
      }),
    };
  }
  return cardsRead.done;
}
/**
 * The picture runner's own device list per installed card build (sd-server --list-devices), read once per program.
 * A CUDA picture runner that lists no CUDA device cannot use any card here: pictures skip it (audit C6), as chat does
 * with noCard, instead of a failed start before Vulkan at every Connect.
 */
const sdLists = new Map<string, Promise<{ name: string; desc: string }[]>>();
const noPictureCard = new Map<Device, string>();
function sdDevices(device: Device): Promise<{ name: string; desc: string }[]> {
  const exe = device === 'cpu' ? null : runtimes.exe('sd', device);
  if (!exe) return Promise.resolve([]);
  let read = sdLists.get(exe);
  if (!read) {
    read = listSdDevices(exe, runnerEnv(device)).then(list => {
      if (device === 'cuda' && !list.some(d => /^CUDA\d/i.test(d.name))) noPictureCard.set('cuda', `the CUDA picture runner lists no card it can use on this PC`);
      else noPictureCard.delete(device);
      return list;
    });
    sdLists.set(exe, read);
  }
  return read;
}
/** The device a picture model is held to on `device`'s runner (src/devices.ts pickSdDevice), or null. */
export const sdDevice = async (device: Device) => pickSdDevice(await sdDevices(device), hardware.gpus);

/** The cards as last read (reading them again in the background when the runners changed). */
export function cardsNow(): Card[] {
  void readCards();
  return cardList;
}
/** The memory of the cards a model may use: the ones chosen for it when any of them is here, else every chat card. */
function cardBytesFor(ids: string[] | undefined): number[] {
  const chosen = ids?.length ? cardList.filter(c => c.ids.some(id => ids.includes(id))) : [];
  return chosen.length ? chosen.map(c => c.total) : chatCards().map(g => g.total ?? 0);
}

/** What the loaded chat models hold on the graphics cards now, as the sampler last read it (bytes). */
export const chatCardBytes = () => runners.reduce((n, p) => n + (p.view.pid ? sampler.latest.processes[p.view.pid]?.gpuDedicated ?? 0 : 0), 0);

/**
 * `lent` false: the lending PCs' memory left out (how the model fits this PC alone, for Max mode's borrowRule). `self`:
 * the chat model asked about; when it is loaded, its own memory counts as free (not the least recently used model's).
 */
export function fit(bytes: number, pane: 'chat' | 'image', cardIds?: string[], lent = true, self?: string, inRam = 0) {
  // Chat: what the model that would be swapped out frees (the least recently used one not answering), or `self`'s own.
  const out = pane === 'chat' ? swapOutFor(runnerLooks(), self) ?? null : null;
  const own = pane === 'chat' ? out?.ram ?? 0 : panes[pane].view.pid ? sampler.latest.processes[panes[pane].view.pid!]?.ram ?? 0 : 0;
  // `inRam`: its file already held in the memory folder, free for it as in placeFacts (src/memmodels.ts freeCredit).
  const credit = freeCredit(own, inRam, !!out && !!self && out.model === self);
  // Max mode: the memory the lending PCs add counts here as it does in chatPlace (the list showed "no" for a model that loads).
  const free = freemem() + credit + (pane === 'chat' && lent ? maxLent() : 0);
  // A chat model on a card of its own needs RAM only for what does not fit on the card (PLAN F8): the cards' memory,
  // less llama.cpp's margin of 1 GB on each, less what the other loaded models already hold there. An estimate:
  // other programs on the card are not counted, and llama.cpp's own fit reads the real free memory when it loads.
  const cards = pane === 'chat' ? cardBytesFor(cardIds) : [];
  const held = cards.length ? [...runners.filter(p => p.view.model && p.view.model !== out?.model), images.pane].reduce((n, p) => n + (p.view.pid ? sampler.latest.processes[p.view.pid]?.gpuDedicated ?? 0 : 0), 0) : 0;
  const card = Math.max(0, cards.reduce((n, total) => n + total - GB, 0) - held);
  const need = Math.max(0.8 * GB, bytes * 1.1 + 0.8 * GB - card);
  const other = pane === 'chat' ? images.pane : chat;
  const otherOn = other.view.state === 'connected' || other.view.state === 'loading';
  if (need <= free) return { level: 'ok' as const, need, free, otherOn, card };
  if (need <= free + 2 * GB) return { level: 'tight' as const, need, free, otherOn, card };
  return { level: 'no' as const, need, free, otherOn, card };
}

/** The bytes of chat model `id`'s file already held in the memory folder (0 for a model on a drive). */
export const heldInRam = (id: string): number => {
  const e = chatModels.list().find(m => m.id === id);
  return e?.memory ? e.bytes : 0;
};

/**
 * How chat model `id` with `run` (its context, cards) fits this PC: its file and context cache, with a file streamed
 * into the memory folder counted as already in RAM (a stick refused 128k for a 19.8 GiB model it held in memory).
 */
export function chatFit(id: string, run: RunOptions, lent = true) {
  const bytes = chatModels.list().find(m => m.id === id)?.bytes ?? 0;
  return fit(fitBytes(id, bytes) + contextBytes(id, run), 'chat', run.cards, lent, id, heldInRam(id));
}

// ---- Max mode, the chat's switch (src/maxmode.ts) ----

/** How chat model `id` fits this PC by itself, the lending PCs not counted (Max mode and Cluster both read it). */
function aloneOf(id: string, run: RunOptions, asked: Asked): AloneFacts | null {
  const entry = chatModels.list().find(m => m.id === id);
  if (!entry) return null;
  // Its own memory counts back when it is loaded: two chat models loaded, the one just answered still fits alone.
  const here = fit(0, 'chat', run.cards, false, id, heldInRam(id));
  return { need: chatNeed(fitBytes(id, entry.bytes) + draftBytes(run), contextBytes(id, run)), card: asked === 'cpu' ? 0 : here.card, ram: here.free, moe: (shapes.get(id)?.experts ?? 0) > 0 };
}

/** Whether chat model `id` fits this PC alone (Max mode's model) or not (Cluster's); null when it is not here. */
export function fitsAloneNow(id: string): boolean | null {
  const s = store.peek();
  const f = aloneOf(id, s ? runOf(s, id) : { ...DEFAULT_RUN }, s?.chat.asked ?? 'auto');
  return f ? fitsOnePc(f) : null;
}

/** The speeds Max mode decides by (data/max-speeds.json). */
export const maxSpeeds = new MaxSpeeds(() => join(HOME.data, 'max-speeds.json'), writeAtomic);

/**
 * Whether Max mode can borrow now (the lenders' side; the model's side is fitsAloneNow), with the PCs it would use.
 * `host`: the runners this PC may use for the model; by default the ones for the chat's own model (a model held to one
 * runner offers only that one, as placeChat reads it).
 */
export function maxGateNow(host?: Option[]): Gate {
  const s = store.peek();
  host ??= runnerOptions(s?.chat.model ? heldRunner(runOf(s, s.chat.model)) : undefined);
  const remotes = s?.remotes ?? [];
  const pcs = maxCandidates(remotes, s?.cluster).map(r => {
    const h = lastHello(r.id);
    return { id: r.id, name: labelOf(r), hello: h ? { can: h.can, allow: h.allow ?? null } : null, ...optionsOf(h?.runner, pin => runtimes.buildOfPin(pin)) };
  });
  return maxGate({ pcs, linked: remotes.length, clusterOff: hasCluster(s?.cluster) && !s!.cluster!.on, clusterOut: hasCluster(s?.cluster) && s!.cluster!.out === true, host });
}

/** What Max mode would do for chat model `id` now, with the gate passed (dense, no CUDA, or measured slower: alone). */
export function maxEngineFor(id: string, gate: Gate): Engine {
  const entry = chatModels.list().find(m => m.id === id);
  const asked = store.peek()?.chat.asked ?? 'auto';
  return maxEngine({ model: entry ? plainModelName(entry.file) : id, moe: (shapes.get(id)?.experts ?? 0) > 0, cuda: devicesFor('llama', asked).includes('cuda'), measured: maxSpeeds.get(id, gate.ids) });
}

/** How each runner's model was loaded with regard to linked PCs: the chat line under each answer reads it. */
export interface MaxRun {
  /** The Max switch asked for this load. */
  asked: boolean;
  /** The PCs that lent (names and ids) and how: expert parallel, the layer split (Cluster's path), or none (this PC alone). */
  lent: string[];
  ids: string[];
  engine: 'experts' | 'layers' | null;
  /** What Max mode said about this load ('' when it was not asked). */
  words: string;
}
const runnerMax = new Map<Pane, MaxRun>();
export const maxRunOf = (p: Pane): MaxRun | null => runnerMax.get(p) ?? null;
/** A Max mode start whose expert parallel failed: started again on this PC alone (never the layer split), and said so. */
function maxAlone(p: Pane, name: string): void {
  const words = `Max mode: not used for ${name}: the expert parallel start failed, so it was started again on this PC alone (a layer split is never used for Max mode).`;
  runnerMax.set(p, { asked: true, lent: [], ids: [], engine: null, words });
  log.info('max', words);
}

/**
 * For the page: why the Max switch is greyed now on the lenders' side ('' when it can run), and the PCs it would borrow.
 * Worked out at most every few seconds: every open window asks for the status each second. `lock`: the padlock beside
 * the switch (src/jobrun/maxhost.ts plainStatus), read fresh each time, so a choice just made shows at once.
 */
let maxStatusKept: { at: number; v: { why: string; lenders: string[] } } | null = null;
export function maxStatus(): { why: string; lenders: string[]; lock: ReturnType<typeof plainStatus> } {
  if (!maxStatusKept || Date.now() - maxStatusKept.at >= 5000) {
    const g = maxGateNow();
    maxStatusKept = { at: Date.now(), v: { why: g.why, lenders: g.names } };
  }
  return { ...maxStatusKept.v, lock: plainStatus() };
}

/** The linked PCs the gate passed, as saved here (Max mode lends from exactly these, so its speeds are kept under their ids). */
const gateRemotes = (g: Gate) => (store.peek()?.remotes ?? []).filter(r => g.ids.includes(r.id));

/** Why a Max reload of loaded chat model `id` must not unload it ('' when the Max load can start): src/maxmode.ts reloadWhy. */
function maxReloadWhy(id: string): string {
  const entry = chatModels.list().find(m => m.id === id);
  const s = store.peek();
  if (!entry || !s) return 'The model is not in the models folder any more';
  const gate = maxGateNow(runnerOptions(heldRunner(runOf(s, id))));
  const engine = gate.why ? null : maxEngineFor(id, gate);
  return reloadWhy({ fitsAlone: fitsAloneNow(id), gate, engine, loanBusy: loanBusyWhy(plainModelName(entry.file)) });
}

/**
 * About how long a Max load of chat model `id` with `lenders` takes (seconds, src/loadeta.ts: this drive's speed and each
 * link's, as measured by the loads before; an even share of the experts sent to each lender). Null when it is not here.
 */
export function maxLoadEta(id: string, lenders: string[]): number | null {
  const entry = chatModels.list().find(m => m.id === id);
  const path = chatModels.path(id);
  if (!entry || !path) return null;
  const drive = driveOf(path);
  return estimateSeconds(planLoad({ bytes: entry.bytes, drive, kind: kindsKnown()[drive] ?? 'unknown', speeds: loadSpeeds, lenders, mapped: false, card: true }));
}

// ---- How each chat model is started: context size, cache type, experts in RAM ----

/** Context sizes offered (tokens). */
export const CONTEXTS = CONTEXT_SIZES;
/** Each chat model's shape (layers, heads...), read from its header once; null when it could not be read. */
const shapes = new Map<string, ModelShape | null>();
/** Each chat model's capabilities (reads pictures, has a place for tools), read from its header once; null when it could not be read. */
const capsOf = new Map<string, Caps | null>();
export async function loadShapes(): Promise<void> {
  for (const m of chatModels.list()) {
    // A header that could not be read is read again next time (null is not kept for good): read while the file was still
    // arriving from another PC, Qwen3-4B on the other Z240 counted its context cache as 0.0 GB all night, so 64K was
    // placed as if 9 GB of cache took nothing and wrote at 1 to 10 tok/s (overnight test, 26-27 Dec 2026).
    if (shapes.get(m.id) && capsOf.get(m.id)) continue;
    await shapeNow(m.id);
  }
}
/** A chat model's shape, read now when it is not known (none yet, or the last read failed); null when it still cannot be. */
export async function shapeNow(id: string): Promise<ModelShape | null> {
  const known = shapes.get(id);
  if (known) return known;
  const path = chatModels.path(id);
  const got = path ? await modelShape(path) : null;
  shapes.set(id, got);
  if (!capsOf.get(id)) capsOf.set(id, path ? await modelCaps(path) : null);
  return got;
}
void loadShapes().catch(() => undefined);
/** This PC's chat models with the Tools mark (their chat format has a place for tools), for the wrong-model-for-tools notice. */
/** A chat model's tool group (src/toolgroups.ts): from its file's chat format, or a test run here. Null for an id that is not a model file here. */
export function toolGroupOf(id: string) {
  const m = chatModels.list().find(x => x.id === id);
  return m ? toolGroup(m.file, capsOf.get(id) ?? null, toolGroups.get(m.file, m.bytes)) : null;
}
/**
 * A chat model on a linked PC: its tool group as this PC can judge it, from a test of that file run here, else this
 * PC's own copy of the same file (same name and size: its chat format says whether it has a place for tools). A linked
 * PC's hello says nothing of tools per model, so with neither this PC does not know (null): it is not called "none".
 */
export function linkedToolGroup(file: string, bytes?: number) {
  const base = (f: string) => f.split(/[\\/]/).pop()!.toLowerCase();
  const mine = chatModels.list().find(x => base(x.file) === base(file) && (!bytes || !x.bytes || x.bytes === bytes));
  const rec = toolGroups.get(file, bytes) ?? (mine ? toolGroups.get(mine.file, mine.bytes) : null);
  if (!rec && !mine) return null;
  return toolGroup(file, mine ? capsOf.get(mine.id) ?? null : null, rec);
}
export const toolsModels = () => chatModels.list().filter(m => capsOf.get(m.id)?.tools).map(m => ({ id: m.id, name: m.file.split('/').pop()!.replace(/\.gguf$/i, ''), loaded: !!runnerFor(m.id) }));

/** This PC's chat models as src/runset.ts checks them (a guessing model counts only while it is still on this PC). */
/**
 * Whether a model has a built-in guesser (spec 'mtp'): an MTP head in its file, or an MTP drafter downloaded beside it
 * (2.4.2, src/capabilities.ts drafterPathFor). The folder is read at most every 10 s for each model, not on every list.
 */
const drafterSeen = new Map<string, { at: number; has: boolean }>();
export function hasMtp(id: string): boolean {
  if ((shapes.get(id)?.mtp ?? 0) > 0) return true;
  const path = chatModels.path(id);
  if (!path) return false;
  const seen = drafterSeen.get(path);
  if (seen && Date.now() - seen.at < 10_000) return seen.has;
  const has = !!drafterPathFor(path);
  drafterSeen.set(path, { at: Date.now(), has });
  return has;
}
const listed = () => chatModels.list().map(m => ({ id: m.id, name: plainModelName(m.file), bytes: m.bytes, ...(m.missing?.length ? { incomplete: true } : {}), ...(hasMtp(m.id) ? { mtp: true } : {}), ...(shapes.get(m.id)?.vocab ? { vocab: shapes.get(m.id)!.vocab } : {}) }));
/**
 * The context a model starts with when nobody chose one for it: 8,192, or 16,384 or 32,768 when the model was trained for it
 * and still fits this PC with 4 GB to spare at that size. At 8,192 an answer may run to 2,048 word-pieces and then stops
 * mid-file (a game or a program is longer than that); the cost is the context cache, which the fit counts.
 */
export function roomyCtx(id: string, withLenders = false): number {
  const m = chatModels.list().find(x => x.id === id);
  const shape = shapes.get(id);
  if (!m || !shape) return DEFAULT_RUN.ctx;
  return pickRoomyCtx(shape.trainedContext || 0, n => {
    const f = fit(m.bytes + cacheBytes(shape, n, DEFAULT_RUN.cache), 'chat', undefined, withLenders, id, heldInRam(id));
    return f.level === 'ok' && f.need + 4 * GB <= f.free;
  });
}
/**
 * A model that does not fit this PC alone and is loaded with the linked PCs' memory (Max mode, or a cluster): the roomy
 * context counts what they lend. A model that fits alone, a context somebody chose, and a load with no lender keep the
 * run as it is (a Max load of Qwen3.8-Flash-Next ran at 8,192 and refused a 12,000-word-piece message).
 */
export function roomyWithLenders(run: RunOptions, id: string, saved: unknown, lentBytes: number): RunOptions {
  const m = chatModels.list().find(x => x.id === id);
  const shape = shapes.get(id);
  if (!m || !shape) return run;
  const fitsAlone = () => fit(m.bytes + cacheBytes(shape, DEFAULT_RUN.ctx, DEFAULT_RUN.cache), 'chat', undefined, false, id, heldInRam(id)).level === 'ok';
  return withLendersRoomy(run, saved, { lentBytes, fitsAlone, roomy: () => roomyCtx(id, true) });
}
export const runOf = (s: Settings, id: string): RunOptions => {
  if (!s.run[id]) return { ...DEFAULT_RUN, ctx: roomyCtx(id) };
  const run = cleanRunWith(s.run[id], id, listed(), CONTEXTS);
  // Saved settings that never named a context get the same default as no settings.
  return (s.run[id] as { ctx?: unknown }).ctx === undefined ? { ...run, ctx: roomyCtx(id) } : run;
};
/** The guessing model's file and its own context cache (0 with none): counted wherever the model's memory is. */
const draftBytes = (run: RunOptions) => {
  const d = run.draft ? chatModels.list().find(m => m.id === run.draft) : undefined;
  return d ? d.bytes + contextBytes(d.id, { ...run, draft: '' }) : 0;
};

/** Graphics cards with memory of their own that chat can use now (CUDA: NVIDIA only); none when Run on is CPU. */
export function chatCards(): Gpu[] {
  const asked = store.peek()?.chat.asked ?? 'auto';
  if (asked === 'cpu') return [];
  const devices = devicesFor('llama', asked);
  return hardware.gpus.filter(g => !g.integrated && (g.total ?? 0) > 0 && ((devices.includes('cuda') && g.vendor === 'nvidia') || (devices.includes('rocm') && g.vendor === 'amd') || devices.includes('vulkan')));
}
/**
 * The biggest NVIDIA card here that no runner of `engine` (chat, or pictures) can use yet, because its CUDA runner is
 * not installed (every fresh install: the Setup has none), or null. Models, Model runners installs it; nothing here does.
 */
export function idleCard(engine: 'llama' | 'sd'): Gpu | null {
  if (devicesFor(engine, 'gpu').length || runtimes.usable(engine, 'cuda')) return null;
  return hardware.gpus.filter(g => g.vendor === 'nvidia' && !g.integrated && (g.total ?? 0) > 0).sort((a, b) => (b.total ?? 0) - (a.total ?? 0))[0] ?? null;
}
/** The cards chat can use, counted and their memory added up (the Models page's "Fits my card"). */
export const cardMem = () => (cards => ({ n: cards.length, total: cards.reduce((n, g) => n + (g.total ?? 0), 0) }))(chatCards());
/** True when `device` is a graphics card with memory of its own (Auto lets llama.cpp fit the model to it). */
const cardFor = (device: Device) => device !== 'cpu' && hardware.gpus.some(g => !g.integrated && (g.total ?? 0) > 0 && (device !== 'cuda' || g.vendor === 'nvidia'));
/** A model's run settings as sent or saved, only known values kept (src/runset.ts cleanRunWith). */
export const cleanRun = (raw: unknown, id: string): RunOptions => cleanRunWith(raw, id, listed(), CONTEXTS);

/** Bytes the context cache takes for this model and options (0 when its shape is unknown). */
export function contextBytes(id: string, run: RunOptions): number {
  const s = shapes.get(id);
  return s ? cacheBytes(s, run.ctx, run.cache) : 0;
}

/**
 * Words for a context so big it costs this model writing speed on this PC's card ('' when it does not): shown where the
 * context is chosen and with the load (src/runset.ts bigContextNote).
 */
export function contextNote(id: string, run: RunOptions, asked: Asked): string {
  const m = chatModels.list().find(x => x.id === id);
  const cardBytes = asked === 'cpu' ? 0 : cardMem().total;
  if (!m || !cardBytes) return '';
  const kept = (ctx: number) => autoCache({ ...run, ctx }, { f16Bytes: contextBytes(id, { ...run, ctx, cache: 'f16' }), cardBytes }).run;
  return bigContextNote({ ctx: run.ctx, place: run.place, kvRam: run.kvRam, modelBytes: m.bytes, cardBytes, bytesAt: ctx => contextBytes(id, kept(ctx)) });
}

export function chatList() {
  const s = store.peek();
  return chatModels.list().map(m => {
    const run = s ? runOf(s, m.id) : { ...DEFAULT_RUN };
    const shape = shapes.get(m.id);
    // What each context size costs in memory, for the settings hint (only sizes the model was trained for, and 8k).
    const cost = shape ? Object.fromEntries((['f16', 'q8_0', 'q4_0'] as const).map(c => [c, Object.fromEntries(CONTEXTS.filter(n => n <= Math.max(8192, shape.trainedContext || 8192)).map(n => [n, Math.round(cacheBytes(shape, n, c))]))])) : null;
    // A split model by its plain name (not "...-00001-of-00004"); `incomplete`: why one with a part missing cannot load.
    return { id: m.id, name: plainModelName(m.file), incomplete: incompleteWords(plainModelName(m.file), m), bytes: m.bytes, where: m.where, ...(m.memory ? { memory: true as const } : {}), fit: fit(fitBytes(m.id, m.bytes) + contextBytes(m.id, run) + draftBytes(run), 'chat', run.cards), fitsAlone: (f => (f ? fitsOnePc(f) : null))(aloneOf(m.id, run, s?.chat.asked ?? 'auto')), run, ctxNote: contextNote(m.id, run, s?.chat.asked ?? 'auto'), trained: shape?.trainedContext ?? null, moe: (shape?.experts ?? 0) > 0, caps: capsOf.get(m.id) ?? null, toolGroup: toolGroupOf(m.id), mtp: hasMtp(m.id), guessers: guessersFor(listed().find(x => x.id === m.id) ?? { id: m.id, name: '', bytes: m.bytes }, listed()), places: placesHere(m.id), cost, reading: readSpeedsNow()[m.id] ?? null, foldWait: cleanFoldWait(s?.foldWait?.[m.id]) };
  });
}

/**
 * Devices to try, best first. Auto skips a graphics chip built into the processor for chat: on the Intel HD 520 the
 * CPU read prompts four times faster and wrote faster too (measured 3 Oct 2026); GPU still uses it when chosen.
 */
function devicesFor(engine: 'llama' | 'sd', asked: Asked): Device[] {
  const gpu: Device[] = [];
  const found = (d: Device) => !(engine === 'llama' ? noCard : noPictureCard).has(d);
  if (hardware.gpus.some(g => g.vendor === 'nvidia') && runtimes.usable(engine, 'cuda') && found('cuda')) gpu.push('cuda');
  if (hardware.gpus.length && runtimes.usable(engine, 'vulkan') && found('vulkan')) gpu.push('vulkan');
  // ROCm after Vulkan: Vulkan stays Auto's first for an AMD card (the one every AMD card runs), and the speed finder
  // measures ROCm against it; a model it measured faster there is held to it (RunOptions.runner).
  if (hardware.gpus.some(g => g.vendor === 'amd' && !g.integrated) && runtimes.usable(engine, 'rocm') && found('rocm')) gpu.push('rocm');
  const cpu: Device[] = runtimes.installed(engine, 'cpu') ? ['cpu'] : [];
  if (asked === 'cpu') return cpu;
  if (asked === 'gpu') return gpu;
  if (autoSkipsGpu(engine)) return cpu.length ? cpu : gpu;
  return [...gpu, ...cpu];
}

/**
 * Max mode on a node (src/maxlend.ts): the RPC server beside the chat runner Auto would start here (a card's first, the
 * CPU's with no card, or with only one built into the processor), or null when no runner here has one.
 */
export function rpcProgram(want = ''): RpcProgram | null {
  // A borrower asks for its build: another build cannot talk to it, so no other is offered in its place.
  return programFor(rpcPrograms(), want);
}

/**
 * Every RPC server this PC could lend with, the one Auto would use first, then the other builds installed (a borrower's
 * llama.cpp build must be the same as the lender's: b11284 and b12250 could not talk, 12 Nov 2026).
 */
export function rpcPrograms(): RpcProgram[] {
  const out: RpcProgram[] = [];
  for (const device of devicesFor('llama', 'auto')) {
    const exes = safePins(device).map(id => runtimes.exePin(id)).filter((e, i, a): e is string => !!e && a.indexOf(e) === i);
    for (const exe of exes) {
      const rpc = rpcBeside(exe);
      if (runtimes.fileThere(rpc) && !out.some(p => p.exe === rpc)) out.push({ exe: rpc, device, threads: store.peek()?.chat.threads ?? 0, build: runtimes.buildOfExe(exe) });
    }
  }
  return out;
}

/** The llama.cpp builds this PC can lend with (Max mode's hello), the first one Auto would use first. */
export const rpcBuilds = (): string[] => [...new Set(rpcPrograms().map(p => p.build).filter((b): b is string => !!b))];

/**
 * The chat runners of one device this PC can use SAFELY, in Auto's order (unpacked or not): the ones it has code for with a
 * driver that suits, minus any known to crash on its cards (runtimes.json crashedOn) and any its own test failed.
 */
export function safePins(device: Device): string[] {
  if (device === 'cuda') return hardware.gpus.some(g => g.vendor === 'nvidia' && !g.integrated) ? runtimes.order('llama', 'cuda').filter(id => !crashedHere(runtimes.pins[id], hardware.gpus, hardware.nvidiaDriver ?? null)) : [];
  if (device === 'vulkan') return hardware.gpus.length ? runtimes.order('llama', 'vulkan') : [];
  if (device === 'rocm') return hardware.gpus.some(g => g.vendor === 'amd' && !g.integrated) ? runtimes.order('llama', 'rocm').filter(id => !runnerChecks.failed(hwKey()).has(id)) : [];
  return runtimes.order('llama', 'cpu');
}

const rpcBeside = (exe: string) => join(dirname(exe), process.platform === 'win32' ? 'ggml-rpc-server.exe' : 'ggml-rpc-server');

/**
 * Every way this PC can run the chat runner safely, best first (Auto's order of devices), for its hello (runner.can) and
 * for Max mode on this PC. `have`: unpacked here with its RPC server. Not unpacked: only a card runner, which can be
 * downloaded here or sent from another PC (the CPU one comes with TOMLIN). `only`: a model held to one runner.
 */
export function runnerOptions(only?: string): Option[] {
  const out: Option[] = [];
  const passed = runnerChecks.passed(hwKey());
  const devices: Device[] = autoSkipsGpu('llama') ? ['cpu', 'vulkan'] : ['cuda', 'vulkan', 'rocm', 'cpu'];
  for (const device of devices) {
    for (const pin of safePins(device)) {
      const build = runtimes.buildOfPin(pin);
      if (!build || (only && pin !== only)) continue;
      const exe = runtimes.exePin(pin);
      if (!exe && device === 'cpu') continue;
      out.push({ build, device, pin, have: !!exe && runtimes.fileThere(rpcBeside(exe)), tested: passed.has(pin) || testedHere(runtimes.pins[pin], hardware.gpus, hardware.nvidiaDriver ?? null) });
    }
  }
  return out.slice(0, 12);
}

/**
 * The card runners installed here for chat, in the order Auto tries them (the CUDA builds this PC can use, the one that
 * suits its card first, then Vulkan): the speed finder tries each one against the one in use.
 */
export function cardRunners(): RunnerName[] {
  const out: RunnerName[] = [];
  for (const d of devicesFor('llama', 'gpu')) {
    if (d === 'vulkan') out.push('vulkan');
    if (d === 'rocm' && runtimes.installedPin(RUNNER_PINS.rocm)) out.push('rocm');
    if (d === 'cuda') for (const id of runtimes.order('llama', 'cuda')) if (runtimes.installedPin(id) && runnerOfPin(id)) out.push(runnerOfPin(id) as RunnerName);
  }
  return out;
}

const nameKey = (s: string) => s.toLowerCase().replace(/\(r\)|\(tm\)/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
/** A card as the runners list it, with its compute level from this PC's hardware list (else from its name). */
function gpuOfCard(c: Card): GpuFacts {
  const g = hardware.gpus.find(x => x.vendor === 'nvidia' && nameKey(x.name) === nameKey(c.label) && (!x.total || Math.abs(x.total - c.total) <= x.total * 0.15));
  return { name: c.label, vendor: c.ids.some(id => id.startsWith('CUDA')) ? 'nvidia' : g?.vendor ?? 'other', integrated: false, total: c.total, cc: g?.cc ?? ccFromName(c.label) };
}
/** The NVIDIA cards a model with these settings is spread over: the ones it is held to, else every one here. */
function gpusFor(run: RunOptions): GpuFacts[] {
  const every = hardware.gpus.filter(g => g.vendor === 'nvidia' && !g.integrated);
  const held = run.cards?.length ? cardList.filter(c => c.ids.some(id => run.cards!.includes(id))) : [];
  return held.length ? held.map(gpuOfCard).filter(g => g.vendor === 'nvidia') : every;
}
/** The card runners with code for this card (a CUDA build may have none for an older one): the speed finder's rows. */
export function runnersForCard(c: Card): RunnerName[] {
  return cardRunners().filter(r => {
    const d = runnerDevice(r);
    // ROCm only on a card its own list named (an AMD card it has code for).
    if (d === 'rocm') return c.ids.some(id => id.startsWith('ROCm'));
    return d !== 'cuda' || (c.ids.some(id => id.startsWith('CUDA')) && buildFits(runtimes.pins[RUNNER_PINS[r]], [gpuOfCard(c)], hardware.nvidiaDriver ?? null));
  });
}

/**
 * The runner a model is held to (its runtimes.json id) when that build is installed here, this PC can use it (Auto's
 * own list for its device: not one known to crash here or one whose test failed), and (for a CUDA build) it has code
 * for every card the model is held to: CUDA 13 held to a GTX 1060 beside an RTX 5080 is not. Undefined: Auto.
 */
function heldRunner(run: RunOptions): string | undefined {
  const pin = pinOfRunner(run.runner);
  const device = runtimes.pins[pin]?.device;
  if (!pin || !device || device === 'cpu' || !runtimes.installedPin(pin) || !devicesFor('llama', 'gpu').includes(device) || !runtimes.order('llama', device).includes(pin)) return undefined;
  return device !== 'cuda' || buildFits(runtimes.pins[pin], gpusFor(run), hardware.nvidiaDriver ?? null) ? pin : undefined;
}

/**
 * The program a chat start on `device` runs: the build the model is held to, or the one Auto picks for the cards it is
 * held to (or every card here).
 */
function chatExe(device: Device, held: string | undefined, run: RunOptions, want?: Want): { exe: string; runner?: string; id: string } {
  const wanted = want?.pin ?? (want?.build ? pinForBuild(device, want.build, run) : undefined);
  if (wanted) {
    const exe = runtimes.exePin(wanted);
    if (exe) return { exe, ...(runnerOfPin(wanted) ? { runner: runnerOfPin(wanted) } : {}), id: wanted };
  }
  if (held && runtimes.pins[held]?.device === device) {
    const exe = runtimes.exePin(held);
    if (exe) return { exe, runner: runnerOfPin(held) || held, id: held };
  }
  // A model held to some cards: those cards' order, without a runner this PC's test failed or one that crashes on them (MAX-P1-1).
  const fits = device === 'cuda' && run.cards?.length ? runnersOf.heldCardsCuda(runtimes.pins, gpusFor(run), hardware.nvidiaDriver ?? null, runnerChecks.failed(hwKey()), id => runtimes.installedPin(id)) : undefined;
  const id = fits ?? runtimes.id('llama', device);
  const named = runnerOfPin(id);
  return { exe: runtimes.exePin(id)!, ...(named ? { runner: named } : {}), id };
}

/**
 * A start that must use a particular runner. `pin`: exactly that runner, on its device only (the first-run test: a card
 * start that goes to the CPU fails and is not hidden by a fallback). `build`: any runner of that llama.cpp build, on the
 * devices that have one (Max mode: the host's runner must be the build the lending PCs run).
 */
export interface Want {
  pin?: string;
  build?: string;
}

/** The unpacked runner of `build` on `device` that is safe here (for the cards a model is held to, the order those cards want). */
function pinForBuild(device: Device, build: string, run?: RunOptions): string | undefined {
  const ids = device === 'cuda' && run?.cards?.length ? cudaOrder(runtimes.pins, 'llama', gpusFor(run), hardware.nvidiaDriver ?? null, { avoid: runnerChecks.failed(hwKey()) }).filter(id => !crashedHere(runtimes.pins[id], gpusFor(run), hardware.nvidiaDriver ?? null)) : safePins(device);
  return ids.find(id => runtimes.buildOfPin(id) === build && runtimes.installedPin(id));
}

/** The CUDA builds that have started on this PC since TOMLIN started: the "first start compiles" note is said before. */
const cudaStarted = new Set<string>();

/** True when Auto should use the CPU even though a graphics chip is there (only a built-in one, for chat). */
function autoSkipsGpu(engine: 'llama' | 'sd'): boolean {
  return engine === 'llama' && hardware.gpus.length > 0 && hardware.gpus.every(g => g.integrated);
}

function runtimeList() {
  return Object.entries(runtimes.pins).map(([id, p]) => ({ id, engine: p.engine, device: p.device, name: p.name, bytes: runtimes.bytes(p.engine, p.device), installed: runtimes.installed(p.engine, p.device) }));
}

/**
 * Where a chat model would load (src/runners.ts): the runner that has it, a runner beside the loaded ones when it fits,
 * or the place of the least recently used one not answering. An error in plain words when it does not fit. With Max mode
 * on, the memory the lending PCs add counts as free here (P1-4). A model set to load even if it does not seem to fit
 * (its run's `force`) is never refused for its size here, so every door that asks this (a chat, a job step, a linked
 * PC's ask and its line) lets it through alike.
 */
export function chatPlace(id: string): runnersOf.Place {
  return chatPlaceWith(id, []).at;
}

/**
 * chatPlace for Start the day's plan (src/startday.ts): models planned before this one, not loaded yet, count as
 * loading in a runner each (an empty one first, as they would go), and their memory as taken, so the answer is the
 * place this model would get once they are in. `need`: what it needs with its context, for the plan's memory bars.
 * With none planned it is chatPlace: the one place every load asks (it reads the model's own "load even if it does not
 * seem to fit" setting).
 */
export function chatPlaceWith(id: string, planned: { model: string; name: string; need: number }[]): { at: runnersOf.Place; need: number } {
  const f = placeFacts(id);
  if (!f) return { at: { error: `The model ${id} is not in the models folder any more. Pick another.` }, need: 0 };
  const looks = runnerLooks();
  for (const p of planned) {
    const look = { model: p.model, name: p.name, state: 'loading', ram: p.need, usedAt: Date.now(), busy: true, file: p.need };
    const empty = looks.findIndex(r => !r.model || (r.state !== 'connected' && r.state !== 'loading'));
    if (empty >= 0) looks[empty] = look;
    else looks.push(look);
  }
  const free = f.free - planned.reduce((n, p) => n + p.need, 0);
  return { at: runnersOf.place(id, f.name, f.need, free, looks, runnersOf.MAX_RUNNERS, f.force), need: f.need };
}

/**
 * For an early load (src/server/preload.ts): the loaded models a load of `id` now would let go of, by name ('' when none),
 * counted as placeChat counts them for `o.keep`.
 */
export function chatLetGo(id: string, asked: Asked): string {
  const at = chatPlace(id);
  const entry = chatModels.list().find(m => m.id === id);
  if (!entry || 'error' in at) return '';
  const s = store.peek();
  const saved = s ? runOf(s, id) : { ...DEFAULT_RUN };
  const run = autoCache(saved, { f16Bytes: contextBytes(id, { ...saved, cache: 'f16' }), cardBytes: asked === 'cpu' ? 0 : cardMem().total }).run;
  return earlyLetGo(at, runnerLooks(), asked === 'cpu' ? 0 : entry.bytes + contextBytes(id, run), cardMem().total);
}

/** What placing chat model `id` goes by: its short name, the memory it needs with its context, what is free, and its `force`. */
function placeFacts(id: string): { name: string; need: number; free: number; force: boolean } | null {
  const entry = chatModels.list().find(m => m.id === id);
  if (!entry) return null;
  const s = store.peek();
  const saved = s ? runOf(s, id) : { ...DEFAULT_RUN };
  const run = autoCache(saved, { f16Bytes: contextBytes(id, { ...saved, cache: 'f16' }), cardBytes: s?.chat.asked === 'cpu' ? 0 : cardMem().total }).run;
  // A model streamed into the memory folder (src/memmodels.ts) is in RAM already, and counts as used there: its file is
  // read from that memory where it is, not loaded a second time, so its size is free for it (a node counted it twice).
  const inRam = entry.memory ? entry.bytes : 0;
  return { name: shortName(entry.file.split('/').pop()!.replace(/\.gguf$/i, '')), need: chatNeed(fitBytes(id, entry.bytes) + draftBytes(run), contextBytes(id, run)), free: freemem() + maxLent() + inRam, force: saved.force === true };
}

/** The memory a chat model is expected to need: its file and context cache, a tenth more, and 0.8 GB for the runner. */
const chatNeed = (file: number, cache: number) => (file + cache) * 1.1 + 0.8 * GB;
/** The file bytes chat model `id`'s fit counts: a lookup table stays on the disk, read as needed (src/calc.ts neededBytes). */
const fitBytes = (id: string, bytes: number) => neededBytes(bytes, knownLookupTables(chatModels.path(id)));

/**
 * What a lasting fault is kept against: the model file's size and time (a fresh copy changes them) and the runners
 * installed here with their builds (a new llama.cpp may read the file).
 */
export function stampOf(model: string, bytes: number): string {
  const path = chatModels.path(model);
  let time = 'gone';
  try {
    if (path) time = String(statSync(path).mtimeMs);
  } catch {
    // Not readable now: kept as gone, so its coming back changes the stamp.
  }
  const pins = Object.keys(runtimes.pins).filter(id => runtimes.installedPin(id)).map(id => `${id}@${runtimes.buildOfPin(id)}`).sort().join(',');
  return `${bytes}|${time}|${pins}`;
}

/** L19: loads that failed the same way in a row, by model (src/preload.ts RepeatFaults). */
const repeats = new RepeatFaults();

/**
 * One placement at a time: two loads asked together (a job step and a node's switch) never pick the same runner. Each
 * turn holds the line for PLACE_CAP_MS at most (src/placeline.ts): one stuck on a drive that does not answer is given up,
 * said so to its caller, and the loads after it go on (S6).
 */
const placing = new PlaceLine();
/**
 * The early load now (src/server/preload.ts), until a chat with its model joins it or it gives way: a load of another
 * model asked while it still loads stops it first (src/preload.ts earlyGivesWay, P1-1).
 */
let earlyLoad: { model: string; runner: Pane } | null = null;
/**
 * The model loaded early and loaded now that nobody has asked anything since (no chat, job step or API call: runnerAsked):
 * not the owner's own model yet, so a linked admin PC's Drop may let it go (27 Dec 2026: the Z820's 90 GB early load
 * could not be dropped from the admin PC, as "loaded by its own owner"). Null when there is none.
 */
/** The model being loaded early now (nobody asked for it: stopping it loses nothing), or null. */
export const earlyLoading = (): string | null => (earlyLoad && earlyLoad.runner.view.state === 'loading' && earlyLoad.runner.view.model === earlyLoad.model ? earlyLoad.model : null);
export const earlyUnasked = (): string | null => (earlyLoad && earlyLoad.runner.view.state === 'connected' && earlyLoad.runner.view.model === earlyLoad.model && !runnerAsked.has(earlyLoad.runner) ? earlyLoad.model : null);
/**
 * An early load still loading stops first when `name` is to load (a chat model, or a picture model), so the two never
 * read one drive onto one card side by side. `early`: the model of another early load, which never stops one.
 */
async function earlyGivesWayTo(name: string, early?: string): Promise<void> {
  const e = earlyLoad;
  if (!e || !earlyGivesWay({ model: e.model, state: e.runner.view.state, loading: e.runner.view.model ?? null }, early ?? '', early !== undefined)) return;
  earlyLoad = null;
  log.info('chat', `Stopped loading ${plainModelName(e.model.split('/').pop() ?? e.model)} early: ${name} was asked for, and an early load never loads beside one asked for.`);
  await e.runner.disconnect().catch(() => undefined);
}
/**
 * Starts loading a chat model in the runner chatPlace picks (returns at once; the runner's state shows progress).
 * `main`: picked in the chat pane, so the manager answers on it from now on (a hire's model loads beside it or swaps).
 * `o.keep` (an early load, src/server/preload.ts): no loaded model is let go for it, neither the one whose place it would
 * take nor those let go for the graphics card's room; it is refused instead, before anything changes.
 */
export async function connectChat(id: string, asked: Asked, threads: number, main = false, tryRun?: RunOptions, want?: Want, o: { max?: boolean; ctx?: number; keep?: boolean; manual?: boolean; side?: boolean; early?: boolean; decide?: Decision | null; ruled?: boolean } = {}): Promise<{ ok: true; runner: Pane } | { error: string }> {
  // The load rules first (src/loadrules.ts), outside the placement line: a wait for an answer to end, or the 20 s before
  // an idle model is dropped, never holds another load's placement. Not for an early load (it lets nothing go), a Max
  // load (src/maxmode.ts has its own), a reload of a model at a size it had (`o.ctx`), or one already ruled.
  if (!o.keep && !o.max && !o.ctx && !o.ruled) {
    const way = await loadWay(id, o.decide);
    if ('error' in way) return way;
  }
  // Its shape before it is placed: the context cache it needs is counted from it (0 when it is not known).
  await shapeNow(id).catch(() => null);
  return placing.run(late => placeChat(id, asked, threads, main, tryRun, want, o, late), () => {
    const why = placeGivenUp(id);
    log.warn('chat', why);
    return { error: why };
  });
}
/**
 * The chat models loaded now beside `id` (connected; one still loading is left to its own load, and is never dropped):
 * their short names as the page shows them, and whether and for whom each answers (a linked PC's answer counts).
 */
export function heldBeside(id: string): Held[] {
  return runners.filter(p => p.view.state === 'connected' && !!p.view.model && p.view.model !== id).map(p => {
    const model = p.view.model!;
    const lent = lendingFor(model);
    const busy = answeringBusy(p) || !!lent;
    return { id: model, name: shortName(p.view.modelName ?? model), busy, who: busy ? answeringFor(p) || lent : '' };
  });
}

/**
 * Set by src/server/queue.ts at start (it imports this file, so this file cannot import it): adds the Load line that
 * "Load when it's done" makes, or says why not. `again`: one for this model was in line already.
 */
export const loadHooks: { queue: null | ((o: { model: string; name: string; device: Asked; threads: number; main: boolean; busy: Held | null }) => Promise<{ id: string; paused: boolean; again?: true } | { error: string }>) } = { queue: null };

/** The short name a load of `id` is said with. */
const loadName = (id: string) => placeFacts(id)?.name ?? plainModelName(id.split('/').pop() ?? id);

/** Seconds from the environment for tests (at least 1 s), else the rule's own. */
const envMs = (name: string, ms: number): number => {
  const s = Number(process.env[name]);
  return Number.isFinite(s) && s >= 1 ? s * 1000 : ms;
};

/** What the window asks before a load of `id` by hand on this PC (null: nothing to ask; a USB stick node never asks). */
export function loadAskFor(id: string): (LoadAsk & { cancel: string }) | null {
  if (stickNode() || runnerFor(id)) return null;
  const ask = askOf(heldBeside(id), loadName(id));
  return ask ? { ...ask, cancel: cancelWords(ask, ask.model) } : null;
}

/** A load by hand that waits for an answer to end (Load when it's done, or a stick): said on the card at once. */
export function loadWaits(id: string, decide: Decision | null): string {
  if (decide !== 'when-done' && !stickNode()) return '';
  const busy = heldBeside(id).find(h => h.busy);
  return busy ? waitWords(busy, loadName(id)) : '';
}

/**
 * The load rules for chat model `id` (src/loadrules.ts makeWay): a stick keeps one model at a time; a Windows or Linux
 * PC does what the window answered (`decide`), or with nobody to ask drops an idle model after 20 s and waits a few
 * minutes for one answering. Nothing when `id` is loaded (or loading) already.
 */
async function loadWay(id: string, decide: Decision | null | undefined): Promise<{ ok: true } | { error: string }> {
  if (runnerFor(id) || !heldBeside(id).length) return { ok: true };
  const model = loadName(id);
  const room = () => chatPlace(id);
  const way = await makeWay(model, {
    stick: stickNode(),
    held: () => heldBeside(id),
    fitsBeside: () => {
      const at = room();
      return !('error' in at) && (at.already || (!at.replaces && at.level === 'ok'));
    },
    drop: async ids => {
      for (const p of runners) {
        // Looked at again before each: an answer may have started on it meanwhile (never cut).
        if (p.view.state !== 'connected' || !p.view.model || !ids.includes(p.view.model) || answeringBusy(p) || lendingFor(p.view.model)) continue;
        await p.disconnect().catch(() => undefined);
      }
      // The memory goes back a moment after a runner ends.
      await new Promise(r => setTimeout(r, 1500));
    },
    roomShort: () => {
      const at = room();
      return 'error' in at || (!at.already && at.level !== 'ok');
    },
    freeStreamed: async ids => {
      const { deleteModelHere } = await import('./thispc.ts');
      const freed: string[] = [];
      for (const x of ids) {
        const entry = chatModels.list().find(m => m.id === x);
        if (!entry?.memory || runnerFor(x)) continue;
        const r = await deleteModelHere('chat', x).catch(() => null);
        if (r?.status === 200) freed.push(shortName(plainModelName(entry.file)));
      }
      return freed;
    },
    sleep: ms => new Promise(r => setTimeout(r, ms)),
    now: () => Date.now(),
    said: line => log.info('chat', line),
    idleMs: envMs('TOMLIN_LOAD_IDLE_SECONDS', 20_000),
    waitMs: envMs('TOMLIN_LOAD_WAIT_SECONDS', 3 * 60_000),
  }, decide ?? null);
  return 'error' in way ? { error: way.error } : { ok: true };
}
/** Said when a placement ran past PLACE_CAP_MS (S6). */
const placeGivenUp = (id: string) => `Loading ${plainModelName(id.split('/').pop() ?? id)} was given up: getting it ready took over ${Math.round(PLACE_CAP_MS / 60_000)} minutes (often a drive that does not answer). Try again; if it keeps happening, look at the drive the model is kept on.`;
// A chat runner that stopped on its own is started again as a turn of the same line, so no load is placed beside it in
// that moment (src/pane.ts afterCrash, S5).
Pane.placeTurn = start => placing.run(() => start());

/** The devices a start with a wanted runner may use: its own device only, or the ones that have a runner of the wanted build. */
function wantDevices(devices: Device[], want: Want | undefined, run: RunOptions): Device[] {
  if (want?.pin) return [runtimes.pins[want.pin]?.device ?? 'cpu'];
  if (want?.build) {
    const some = devices.filter(d => pinForBuild(d, want.build!, run));
    return some.length ? some : devices;
  }
  return devices;
}

/** `tryRun`: the speed finder's try, used for this load only (nothing is saved). */
async function placeChat(id: string, asked: Asked, threads: number, main: boolean, tryRun?: RunOptions, forced?: Want, o: { max?: boolean; ctx?: number; keep?: boolean; manual?: boolean; side?: boolean; early?: boolean } = {}, late: () => boolean = () => false): Promise<{ ok: true; runner: Pane } | { error: string }> {
  // Each step of a start that may wait on a disk is noted: a stop of TOMLIN's thread names it (src/loopwatch.ts).
  step(`a chat model's start: finding ${id}`);
  const listedAt = chatModels.path(id);
  if (!listedAt) {
    // A model from the other folder whose drive is not there now: the folder is named, so it is clear what to plug in.
    const gone = id.startsWith('*/') ? chatModels.otherMissing() : null;
    if (gone) return { error: `The model ${id.slice(2)} is kept in ${gone}, and that folder is not there now. Plug its drive in (or choose the folder again under Models, Import models), then try again.` };
    return { error: `The model ${id} is not in the models folder any more. Pick another.` };
  }
  // The same file on a faster drive is loaded from there (src/models.ts loadPath), unless only the listed copy has the
  // picture-reading file beside it.
  const fast = chatModels.loadPath(id) ?? listedAt;
  const path = fast !== listedAt && visionPathFor(listedAt) && !visionPathFor(fast) ? listedAt : fast;
  if (path !== listedAt) log.info('models', `${id} loads from the copy on the faster drive ${driveOf(path)}: ${path} (listed at ${listedAt}).`);
  const entry = chatModels.list().find(m => m.id === id)!;
  const name = plainModelName(entry.file);
  // A split model with a part missing: llama.cpp would stop part-way through the load; said plainly instead.
  const incomplete = incompleteWords(name, entry);
  if (incomplete) return { error: incomplete };
  // `o.side`: a load for Help (src/server/help.ts) never becomes the chat's own model, even when none is set yet.
  // L19: a load asked by hand (Connect) is always tried; one asked on its own (a message, a step) is refused after
  // REPEAT_LOADS same failures in a row, until the file or the runners change. A speed test's try, and a runner test (a pin asked for), go by their own rules.
  const stamp = stampOf(id, entry.bytes);
  if (o.manual) repeats.forget(id);
  else if (!tryRun && !forced?.pin) {
    const no = repeats.refusal(id, name, stamp);
    if (no) return { error: no };
  }
  // An early load still loading gives way to this load of another model (P1-1): stopped first, so the two never read one
  // drive onto one card side by side. A load of its own model joins it, and it is no longer early from then on.
  if (!o.early && earlyLoad?.model === id) earlyLoad = null;
  else await earlyGivesWayTo(name, o.early === true ? id : undefined);
  const s = await store.settings();
  const at = chatPlace(id);
  // A clip holds the graphics card: no chat model is loaded onto it beside the clip (max round 2). One loaded already
  // loads nothing: Connect on it, or Try again on the context warning, goes on as before. Said before a place that does
  // not fit now: the clip holds that memory, and the queue tries a clip refusal again later, never a "too big" one.
  const clipNo = !('error' in at) && at.already ? '' : runnersOf.clipRefusal(videoBusy(), asked, name);
  if (clipNo) return { error: clipNo };
  if ('error' in at) return at;
  // The speed finder's try is used as it is; a normal load gets q8_0 when an f16 cache would crowd the card (autoCache).
  const own = tryRun ?? roomyWithLenders(runOf(s, id), id, s.run[id], maxLent());
  // `o.ctx`: the context it had before (a speed test putting it back): the automatic one is picked from the memory free
  // now, which another model held before the test and not after (gemma-4-E4B went from 8,192 to 32,768 on a 4 GB card).
  const saved = o.ctx && !tryRun ? { ...own, ctx: o.ctx } : own;
  const picked = tryRun ? { run: tryRun, why: '' } : autoCache(saved, { f16Bytes: contextBytes(id, { ...saved, cache: 'f16' }), cardBytes: asked === 'cpu' ? 0 : cardMem().total });
  const run = picked.run;
  // An early load lets nothing go (`o.keep`): asked here, before the settings, a runner or anything loaded is touched.
  if (o.keep && !at.already) {
    const names = earlyLetGo(at, runnerLooks(), asked === 'cpu' ? 0 : entry.bytes + contextBytes(id, run), cardMem().total);
    if (names) return { error: `it would let go of ${names}, which is loaded, and an early load never lets a loaded model go` };
  }
  // Said once, at the load the size check would have refused: why it is slow is then in the log.
  if (!at.already && at.forced) {
    const f = placeFacts(id);
    if (f) log.info('chat', `${name} is set to load even if it does not seem to fit: it needs about ${gbText(f.need)} and ${gbText(f.free)} of RAM is free, so parts of it will be read from the disk as it answers, slowly.`);
  }
  // Given up while it waited on a drive (S6): the line went on without it, so nothing is changed now.
  if (late()) return { error: placeGivenUp(id) };
  await store.saveSettings({ chat: main || (!s.chat.model && !o.side) ? { model: id, asked, threads } : { asked, threads } });
  const runner = runners[at.index] ?? addRunner();
  if (at.already) return { ok: true, runner };
  // Cold (from the drive) or warm (loaded since the PC started, so mostly in memory): each kind's own time (L1).
  const warm = warmNow(s.loadSeconds, `chat:${id}`, entry.bytes, totalmem());
  runnerWarm.set(runner, warm);
  runnerBytes.set(runner, entry.bytes);
  const expected = expectFor(s.loadSeconds, `chat:${id}`, warm, Math.round(entry.bytes / (150 * 2 ** 20)) + 4);
  // Each ask has its own limit: a runner that takes the connection and never answers held the load past its own (DL-S18).
  const ready = async (port: number) => (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(READY_ASK_MS) })).ok;
  if (picked.why) log.info('chat', `${name} at ${run.ctx.toLocaleString('en-GB')}: ${picked.why}.`);
  // Room on the graphics card: idle models holding part of it are let go first, so this one is not squeezed onto the
  // processor beside them (src/runners.ts cardRoomFor). RAM room is placement's (chatPlace) as before.
  // The runners whose card memory comes back for this load (let go here, or the one it replaces): src/moeplace.ts counts it as free.
  const gone: number[] = runner.view.pid && runner.view.model !== id ? [runner.view.pid] : [];
  if (asked !== 'cpu') {
    const letGo = runnersOf.cardRoomFor(entry.bytes + contextBytes(id, run), cardMem().total, runnerLooks(), at.index);
    if (letGo.length && late()) return { error: placeGivenUp(id) };
    if (letGo.length) {
      const names = runnersOf.namesOf(letGo.map(i => runnerLooks()[i]));
      for (const i of letGo) {
        if (runners[i].view.pid) gone.push(runners[i].view.pid!);
        await runners[i].disconnect();
      }
      // The memory goes back to the card a moment after a runner ends.
      await new Promise(r => setTimeout(r, 1500));
      log.info('chat', `Let go of ${names} (loaded, not answering) so ${name} gets the graphics card's room.`);
    }
  }
  // How many processor threads it writes with, for setting a chat's speed beside a speed test's (src/speedline.ts).
  const useThreads = run.threads && run.threads > 0 ? run.threads : threads;
  log.info('chat', `${name} starts with ${useThreads > 0 ? `${useThreads} processor threads` : "llama.cpp's own number of processor threads"}${tryRun ? ' (speed test)' : ''} on a PC with ${hardware.cores} cores.`);
  let timeLimit = startSeconds(entry.bytes, false);
  runnerRun.set(runner, run);
  const draftPath = run.draft ? chatModels.path(run.draft) : null;
  // Max mode (the linked PCs that allow it, less any ticked "Don't borrow from it", or those TOMLIN_MAX names): their cards join this load as more devices. The build every PC in
  // the set can run decides this PC's runner too (src/runnermatch.ts); a model held to one runner offers only that one.
  let held = heldRunner(run);
  // A model only a newer llama.cpp reads (Qwen 4: b12977) starts on a runner that new, or is refused here with the one
  // to install: an older runner would stop within seconds on "unknown pre-tokenizer" (src/runnerneed.ts).
  const need = needWith(id, await buildNeededFor(path));
  if (need && !(held && buildNo(runtimes.buildOfPin(held)) >= buildNo(need))) {
    const devices = devicesFor('llama', asked);
    let pick = pinForNeed(runtimes.pins, need, devices, safePins, id => runtimes.installedPin(id));
    // An NVIDIA card with no CUDA runner installed yet (an older Quadro, say): the CUDA runner that new is the one to install,
    // not "none of this PC's runners is that new".
    if ('none' in pick && asked !== 'cpu' && !devices.includes('cuda') && hardware.gpus.some(g => g.vendor === 'nvidia')) {
      const cuda = pinForNeed(runtimes.pins, need, ['cuda'], safePins, id => runtimes.installedPin(id));
      if ('install' in cuda) pick = cuda;
    }
    // None that new here: a newer llama.cpp runner on GitHub may be (Updates, Newer llama.cpp runners).
    if (!('pin' in pick)) return { error: needWords(name, need, pick, runtimes.pins, process.platform !== 'win32', 'none' in pick && (await latestHint.reads(need).catch(() => false))) };
    held = pick.pin;
    log.info('chat', `${name} needs llama.cpp ${need} or newer: it starts on ${runtimes.pins[held].name}.`);
  }
  // Borrowed only when the model does not fit this PC well alone (src/cluster/engine.ts borrowRule: a split is slower otherwise).
  const alone = aloneOf(id, run, asked)!;
  // The chat's Max switch (src/maxmode.ts), for a model that fits this PC alone: expert parallel with the lenders when
  // nothing measured says this PC alone is faster (maxRoute 'experts'), never the layer split. Everything else goes the
  // automatic way below (borrowRule) with the switch on: a model Max mode does not take (dense, no CUDA card, measured
  // slower, no lender ready), so Max on never loads it worse than Max off. With the switch off nothing is borrowed unless
  // a Cluster is saved (src/jobrun/maxhost.ts maxLoad maxOff).
  const asksMax = !!o.max && !forced && fitsOnePc(alone);
  // The expert-parallel runner crashed with this model before (data/max-crashes.json): expert parallel is not used for it
  // until Max is switched on again in a chat or another build of that runner is installed (then the crash is forgotten
  // here). Until the person loads it themselves (Connect, a chat's send, Reload with linked PCs: `main` or Max asked), no
  // load of it starts by itself (a hire's step, a give-way reload): after such a crash a load started on its own lent
  // from whichever PCs answered.
  const epCrash = maxSpeeds.epCrash(id, runtimes.expertStamp());
  if (epCrash?.held) {
    if (main || o.max) maxSpeeds.epLetGo(id);
    else if (!tryRun && !forced) {
      const said = MaxSpeeds.heldWords(epCrash);
      log.info('max', said);
      return { error: said };
    }
  }
  const gate = asksMax ? maxGateNow(runnerOptions(held)) : null;
  // Max mode's "is it faster than this PC alone?" compares like with like: a load starts an empty chat at this context,
  // so only speeds measured at this context in a short chat count (a full 64k chat's speed is not this PC alone at 32k).
  const engine = gate && !gate.why ? maxEngine({ model: name, moe: (shapes.get(id)?.experts ?? 0) > 0, cuda: devicesFor('llama', asked).includes('cuda'), measured: maxSpeeds.get(id, gate.ids, { ctx: run.ctx, full: 0 }) }) : null;
  const maxPath = maxRoute({ asked: asksMax, fits: true, gate, engine }) === 'experts';
  let maxWords = !asksMax || maxPath ? '' : `${gate!.why ? `Max mode: not used: ${gate!.why}` : engine!.words}; it loads as it would with Max off.`;
  let max: Awaited<ReturnType<typeof maxLoad>>;
  if (maxPath) {
    maxWords = `${engine!.words}.`;
    // No `alone` given: borrowRule is not asked; the lenders are exactly the PCs the gate checked (its speeds' key).
    max = await maxLoad(name, undefined, gateRemotes(gate!), undefined, runnerOptions(held), { lend: entry.bytes });
    // Asked, and no PC lent after all (refused, not answering, a build to install): this PC alone, said so.
    if (!max?.refuse && !max?.endpoints.length) maxWords = `Max mode: not used for ${name}: no linked PC lent for this load, so it runs on this PC alone.`;
  } else max = forced?.pin ? null : await maxLoad(name, undefined, undefined, undefined, runnerOptions(held), { alone, maxOff: !o.max, lend: entry.bytes });
  if (asksMax) log.info('max', `${name}: the chat's Max switch asked for this load. ${maxWords}`);
  if (max?.refuse) return { error: max.refuse };
  const want: Want | undefined = forced ?? (max?.build && max.endpoints.length ? { build: max.build } : need ? { build: runtimes.buildOfPin(held!) } : undefined);
  // The start limit follows the file size (src/loadlimit.ts); a model sent to lending PCs gets the slower rate.
  timeLimit = startSeconds(entry.bytes, !!max?.endpoints.length);
  // A laptop's built-in chip beside its card: Vulkan would spread the layers over both, so the cards are named.
  const cardsHere = await readCards();
  // A saved setup found on one card, with more cards here now: it runs on that card alone (src/cardpin.ts).
  const pinned = asked === 'cpu' ? null : pinFound(run, cardsHere, { trying: !!tryRun, lent: !!max?.endpoints.length });
  if (pinned) log.info('chat', pinWords(name, run.found!.card, cardsHere));
  let cardNote = pinned ? pinNote(pinned, cardsHere) : '';
  const cards = pinned ? pinned.ids : startCards(run.cards, cardsHere, builtInHere);
  // The model's vision add-on beside it (an mmproj file): started with it, it can look at pictures sent in a chat.
  const mmproj = visionPathFor(path);
  // The chat template its repo keeps beside it, downloaded with it (2.4.2): used in place of the one inside the file.
  const template = templatePathFor(path);
  // The built-in guesser (spec 'mtp') of a file with no MTP head of its own: the drafter downloaded beside it (2.4.2).
  const mtpDraft = run.spec === 'mtp' && !run.draft && !((shapes.get(id)?.mtp ?? 0) > 0) ? drafterPathFor(path) : null;
  let started: ChatRun = { ...run, cards, draft: draftPath ?? undefined, moe: (shapes.get(id)?.experts ?? 0) > 0, ...(max?.endpoints.length ? { rpc: max.endpoints } : {}), ...(mmproj ? { mmproj } : {}), ...(template ? { template } : {}), ...(mtpDraft ? { mtpDraft } : {}) };
  const draftName = draftPath ? draftPath.split(/[\\/]/).pop()!.replace(/\.gguf$/i, '') : '';
  const beside = at.replaces === null ? runners.filter(p => p !== runner && p.view.state === 'connected').map(p => ({ name: shortName(p.view.modelName ?? '') })) : [];
  const runnerWords: Record<RunnerName, string> = { cuda: 'CUDA 12', cuda13: 'CUDA 13', vulkan: 'Vulkan', rocm: 'ROCm' };
  const devices = wantDevices(devicesForRun(devicesFor('llama', asked), held && runtimes.pins[held].device), want, run);
  // The CUDA build this load would start, for the words about the card: a Pascal card compiles its code at the first
  // start; a card in compute-only mode (TCC) is out of the Vulkan runner's sight.
  const cudaPin = devices.includes('cuda') ? chatExe('cuda', held, run, want).id : '';
  // An NVIDIA card and another card (AMD, Intel Arc): one start over both, each card through its faster engine
  // (src/devices.ts mixedIds, src/mixedrunner.ts). Not with lenders, whose layers Max mode places itself.
  const mixIds = devices.includes('cuda') && !max?.endpoints.length ? mixedIds(cardsHere, pinned ? pinned.ids : run.cards) : [];
  const vulkanExe = mixIds.length ? runtimes.exe('llama', 'vulkan') : null;
  const cudaExe = vulkanExe ? chatExe('cuda', held, run, want).exe : '';
  const mixed = vulkanExe ? await mixedExe({ cudaExe, cudaBuild: runtimes.buildOfExe(cudaExe), vulkanExe, vulkanBuild: runtimes.buildOfExe(vulkanExe) }) : null;
  if (mixed && 'why' in mixed) log.info('chat', `${name}: not started over ${cardLabels(cardList, mixIds).join(' and ')} with each card's own engine: ${mixed.why}.`);
  const mixExe = mixed && 'exe' in mixed ? mixed.exe : null;
  // Max mode "all" with a mixture-of-experts model: experts in the lenders' RAM, the rest on cards (src/maxplace.ts).
  const cardDevice = devices.find((x): x is 'cuda' | 'vulkan' | 'rocm' => x !== 'cpu');
  // Expert parallel first (cluster part 2, phase 6): on the patched runner, each PC works through its own run of every
  // layer's experts at the same time. Measured 15 Nov 2026 on two PCs: DeepSeek-V4-Flash 1.84 tok/s against 1.16 for
  // the layer split, Qwen3.8 2.45 against 1.69. Null (the layer split below) without the patched runner or a plan.
  const shape = shapes.get(id);
  // Its expert-parallel runner crashed with this model (kept above): not tried again, said in the load's note and the log
  // (a load the chat's Max switch did not ask for says "Cluster:", as every note of its borrowing does).
  if (epCrash && started.moe && cardDevice === 'cuda' && max?.endpoints.length && !forced) {
    const said = `${MaxSpeeds.crashWords(epCrash)}.`;
    log.info('max', `${name}: ${said}`);
    if (!asksMax) max = { ...max, notes: [...(max.notes ?? []), said] };
  }
  const epGot = !epCrash && started.moe && cardDevice === 'cuda' && max?.endpoints.length && !forced ? await maxExperts({ runtimeDir: [runtimes.kept, runtimes.dir], path, name, experts: shape?.experts ?? 0, used: shape?.expertsUsed ?? 0, cache: contextBytes(id, run), cards, fitsAlone: fitsAloneNow(id), max }).catch(e => (log.info('max', `${name}: expert parallel not used: ${(e as Error).message}.`), null)) : null;
  const ep = epGot && 'exe' in epGot ? epGot : null;
  // The split would be slower than this PC alone by the speed tests (review C3): it is not loaded, and the note says why.
  const epSlower = epGot && 'alone' in epGot ? epGot.alone : '';
  const epElsewhere = epGot && 'alone' in epGot && epGot.elsewhere ? ` Note: ${epGot.elsewhere}.` : '';
  if (ep) started = { ...started, ...ep.run };
  // An expert-parallel start that failed on its runner (not a chat template the runner could not read): kept as a crash
  // with this model and build, so it is not tried again by itself (src/server/faults.ts keeps one once it was loaded).
  // A runner that stopped on a lender's RPC server going away ("Remote RPC server crashed"): the lenders are asked how
  // their loan to this PC ended (src/loanend.ts). A lender that ended it (its disk nearly full, its owner back) or fell
  // away is said by name with its reason, in the load's note and the log, and nothing is kept against expert parallel.
  let lendNote = '';
  const epFailed = (tail: string) => {
    if (!ep || TEMPLATE_FAULT.test(tail)) return;
    const mark = () => {
      const c = maxSpeeds.epCrashed(id, { name, build: max?.build || runtimes.buildOfPin(chatExe('cuda', held, run, want).id), stamp: runtimes.expertStamp(), when: 'loading' });
      log.info('max', `${name}: ${MaxSpeeds.crashWords(c)}.`);
    };
    if (!RPC_GONE.test(tail)) return mark();
    void lenderEndOf(max?.ids ?? [], Date.now()).then(e => {
      if (!e.lender) return mark();
      lendNote = `${maxPath ? 'Max mode' : 'Cluster'}: ${e.words} ${LENDER_NOT_CRASH}`;
      log.info('max', `${name}: ${lendNote}`);
      // Started again on this PC alone (maxAlone): the line under its answers gives the lender's reason.
      const m = runnerMax.get(runner);
      if (m?.asked && !m.lent.length) m.words = lendNote;
    }).catch(() => undefined);
  };
  // Max mode and expert parallel did not start (no patched runner, no plan, a card that is not CUDA): this PC alone, said
  // so. The layer split below is never used for Max mode: it was slower than one PC every time it was measured.
  if ((maxPath || epSlower) && !ep && max?.endpoints.length) {
    const { rpc: _lent, ...rest } = started;
    started = rest;
    max = { ...max, endpoints: [], lent: [], ids: [] };
    maxWords = epSlower ? `Max mode: not used for ${name}: ${epSlower}, so it runs on this PC alone.${epElsewhere}` : `Max mode: not used for ${name}: expert parallel could not start (the log says why), so it runs on this PC alone (a layer split is never used for Max mode).`;
    timeLimit = startSeconds(entry.bytes, false);
  }
  const placed = ep ? null : started.moe && cardDevice ? await maxPlaced({ path, name, layers: shapes.get(id)?.layers ?? 0, cache: contextBytes(id, run), exe: chatExe(cardDevice, held, run, want).exe, device: cardDevice, cards, max }) : null;
  if (placed?.refuse) return { error: placed.refuse };
  if (placed?.maxPlace) started = { ...started, rpc: placed.rpc, maxPlace: placed.maxPlace };
  // Any other Max mode load: the layers dealt by each device's room, every PC keeping its free RAM (src/layersplit.ts).
  // A PC with no card plans on its processor's runner: the lenders still keep to the RAM policy.
  const splitDevice = cardDevice ?? (devices.includes('cpu') ? 'cpu' as const : undefined);
  const spread = !ep && !placed?.maxPlace && splitDevice && max?.endpoints.length ? await maxSplit({ name, layers: shapes.get(id)?.layers ?? 0, bytes: entry.bytes, cache: contextBytes(id, run), exe: chatExe(splitDevice, held, run, want).exe, device: splitDevice, cards, max, path, experts: shapes.get(id)?.experts ? { count: shapes.get(id)!.experts, used: shapes.get(id)!.expertsUsed ?? 0 } : null }) : null;
  if (spread?.refuse) return { error: spread.refuse };
  if (spread?.maxPlace) started = { ...started, maxPlace: spread.maxPlace };
  else if (!ep && max?.endpoints.length && !started.maxPlace) {
    // No plan (the devices could not be listed, or the model's size read): llama.cpp's own fit would place layers on
    // the lenders past their RAM limits (14 Nov 2026: a 24 GB PC given about 16 GB hung), so it loads on this PC alone,
    // when it fits here by itself.
    const refused = aloneRefusal(name, alone, run.load === 'lazy');
    if (refused) {
      log.info('max', refused);
      return { error: refused };
    }
    const { rpc: _lent, ...rest } = started;
    started = rest;
    max = { ...max, endpoints: [], lent: [], ids: [] };
    maxWords = `Max mode: not used for ${name}: the layers could not be dealt by each PC's room (the log says why), so it runs on this PC alone.`;
    timeLimit = startSeconds(entry.bytes, false);
  }
  // The lending notes are shared by both ways of borrowing: a load the chat's Max switch did not ask for is Cluster's
  // borrowing (by itself), so its notes say "Cluster:", never "Max mode:".
  const lendWords = (n: string) => (maxPath || !n || n === maxWords ? n : n.replace(/^Max mode: /, 'Cluster: '));
  // A mixture-of-experts model on Auto on one graphics card: TOMLIN works out how many layers' experts stay in RAM from
  // the card's free memory and the model's sizes (src/moeplace.ts), not llama.cpp's own fit (measured faster to write and
  // read, Dec 2026). Not for a setup the speed finder saved (found), llama.cpp's fit asked with a margin, the CPU, lenders,
  // expert parallel, a start over two cards or more, or an NVIDIA card with another card in one runner.
  const moeCard = (device: Device, ids: string[] | undefined): Card | null => {
    const prefix = device === 'cuda' ? 'CUDA' : device === 'vulkan' ? 'Vulkan' : device === 'rocm' ? 'ROCm' : '';
    const mine = prefix ? cardsHere.filter(c => c.ids.some(i => i.startsWith(prefix) && (!ids?.length || ids.includes(i)))) : [];
    return mine.length === 1 ? mine[0] : null;
  };
  const moeHere = (device: Device | undefined, r: ChatRun & { found?: unknown }) => asked !== 'cpu' && !!device && placesMoe(r, { moe: !!r.moe, device, card: cardFor(device), cards: moeCard(device, r.cards) ? 1 : 0, experts: !!ep, mixed: mixIds.length > 0 });
  const moeParts = moeHere(cardDevice, { ...started, found: run.found }) ? await tensorParts(path) : null;
  const moeExtra = moeParts && mmproj ? await stat(mmproj).then(x => x.size, () => 0) : 0;
  /** The card's free memory now, with the runners let go for this load counted free; null when the reading is not of this card. */
  const freeOn = (card: Card): number | null => {
    const g = sampler.latest.gpu;
    if (!g || g.shared || !g.total) return null;
    const a = nameKey(g.name);
    const b = nameKey(card.label);
    if (!a || !b || !(a.includes(b) || b.includes(a))) return null;
    const back = gone.reduce((n, pid) => n + (sampler.latest.processes[pid]?.gpuDedicated ?? 0), 0);
    return Math.max(0, g.total - g.used + back);
  };
  const moeSaid = new Set<string>();
  let moeNote = '';
  /** The experts' split moeFor makes for `r` (with its slots' contexts) on `device`'s one card; null when it does not place it. */
  const moeFit = (device: Device, r: ChatRun) => {
    if (!moeParts || !moeHere(device, { ...r, found: run.found })) return null;
    const card = moeCard(device, r.cards);
    const free = card ? freeOn(card) : null;
    if (!card || free === null) return null;
    const layers = moeParts.layerRest.length;
    const slots = r.slots && r.slots > 1 ? r.slots : 1;
    const draftHere = r.draft && r.draftOn !== 'ram' && (!r.draftCard?.length || r.draftCard.some(i => card.ids.includes(i)));
    return { card, layers, fit: moeSplit({ layers, expertLayer: moeParts.expertLayer, cardRest: cardRestOf(moeParts) }, { cardFree: free, cache: r.kvRam ? 0 : contextBytes(id, { ...run, ctx: r.ctx * slots }), ubatch: r.batch && r.batch > 0 ? r.batch : r.smallBatch ? 512 : 2048, extra: (draftHere ? draftBytes(run) + 0.3 * GB : 0) + (r.mmproj ? moeExtra : 0) }) };
  };
  const moeFor = (device: Device, r: ChatRun): ChatRun => {
    const placedHere = moeFit(device, r);
    if (!placedHere?.fit) return r;
    const { card, layers, fit } = placedHere;
    const key = `${device}|${card.label}|${fit.n}`;
    if (!moeSaid.has(key)) {
      moeSaid.add(key);
      log.info('chat', moeWords(name, fit.n, layers, card.label, fit.left));
    }
    moeNote = `Auto: the experts of the first ${fit.n} of ${layers} layers in RAM, the rest on the ${card.label} (worked out from its sizes).`;
    return { ...r, place: 'layers', moeCpu: fit.n };
  };
  const notes = [
    asked !== 'cpu' && run.runner && !held ? `This model is set to the ${runnerWords[run.runner as RunnerName] ?? runtimes.pins[pinOfRunner(run.runner)]?.name ?? run.runner} runner, which is not installed here or has no code for ${run.cards?.length ? 'the cards it is held to' : 'this PC\'s cards'}: Auto picked the runner instead.` : '',
    asked !== 'cpu' ? missingCardRunner('llama', hardware.gpus, d => runtimes.installed('llama', d)) : '',
    asked !== 'cpu' && noCard.size ? `Skipped: ${[...noCard.values()].join('; ')}.` : '',
    asked === 'auto' && autoSkipsGpu('llama') ? `Auto picked the CPU: faster for chat than the built-in graphics chip (choose GPU to use it anyway).` : '',
    asked !== 'cpu' ? tccNote(hardware.gpus, !!cudaPin, 'chat') : '',
    cudaPin && !cudaStarted.has(cudaPin) ? firstStartNote(runtimes.pins[cudaPin], run.cards?.length ? gpusFor(run) : hardware.gpus) : '',
    run.ctx !== DEFAULT_RUN.ctx || run.cache !== 'f16' ? `Context ${run.ctx.toLocaleString()} tokens${run.cache !== 'f16' ? `, ${run.cache} cache` : ''}.` : '',
    run.kvRam && asked !== 'cpu' ? 'Context cache in RAM: the graphics card keeps its room for the model.' : '',
    tryRun || max?.endpoints.length ? '' : contextNote(id, saved, asked),
    asked === 'cpu' ? '' : run.place === 'ram' ? 'Expert weights in RAM, the rest on the graphics card.' : run.place === 'layers' ? `The experts of the first ${run.moeCpu} layers in RAM, the rest on the graphics card.` : run.place === 'card' ? 'Every layer on the graphics chip.' : moeParts ? '' : chatCards().length ? `Auto: llama.cpp fills ${chatCards().length > 1 ? `the ${chatCards().length} graphics cards` : 'the graphics card'} and puts what does not fit in RAM.` : '',
    beside.length ? `Loaded beside ${runnersOf.namesOf(beside)}.` : '',
    draftName ? `Guessing model: ${draftName} (it guesses the next few words, this model checks them; the answer is this model's own).` : '',
    max?.lent.length ? `Max mode: borrowing the ${shareAll() ? 'card, RAM and cores' : 'card memory'} of ${max.lent.map(n => `"${n}"`).join(' and ')}.` : '',
    ...(max?.notes ?? []),
    maxWords,
    ep?.note ?? '',
    placed?.note ?? '',
    spread?.note ?? '',
  ].filter(Boolean).map(lendWords);
  // The loading screen's estimate (src/loadeta.ts): the file over this drive's speed, plus what the lenders are sent.
  const drive = driveOf(path);
  void driveKinds().catch(() => undefined);
  const timed = s.loadSeconds ?? {};
  // Only loads from the drive say its speed: a cold one, or one kept before cold and warm were told apart.
  const coldOf = (k: string) => timed[k + COLD] ?? (timed[k + WARM] ? 0 : timed[k]);
  const earlier = driveReadSpeeds(chatModels.list().flatMap(m => {
    const mp = coldOf(`chat:${m.id}`) > 0 ? chatModels.path(m.id) : null;
    return mp ? [{ drive: driveOf(mp), bytes: m.bytes, seconds: coldOf(`chat:${m.id}`) }] : [];
  }));
  // No measured speed for this drive yet (and none from an earlier timed load): a short read of the file measures it now,
  // so the first estimate is the drive's own, not a fixed figure for its kind (src/diskprobe.ts).
  if (loadSpeeds.read(drive) === null && !(earlier[drive] > 0)) {
    step(`a chat model's start: measuring the drive's speed (${name})`);
    const probed = await probeRead(path);
    if (probed) earlier[drive] = probed;
  }
  const lenders = max?.lent.length ? max.lent : [];
  // Read whole into RAM, not mapped (-lm none), where this PC has the RAM for the whole file (src/runset.ts readInFor);
  // with lenders it is read in anyway (llama.ts). Free RAM is read once here, for this and for lazy mode below.
  const ramFree = freemem();
  // readInAlone: the same on this PC alone, for a start without lenders (the Max retry on this PC alone included).
  const readInAlone = readInFor(run, { bytes: entry.bytes, ramFree, inMemory: !!entry.memory });
  const readIn = !started.rpc?.length && readInAlone;
  const planned = planLoad({
    bytes: entry.bytes + draftBytes(run),
    drive,
    kind: kindsKnown()[drive] ?? 'unknown',
    speeds: loadSpeeds,
    earlier,
    lenders,
    // Expert parallel sends the lenders their runs of experts (the layers stay here): their share of the experts.
    lentShare: ep ? ep.layout.shares.slice(1).reduce((n, s) => n + s.to - s.from, 0) / Math.max(1, shape?.experts ?? 1) : lentShare(lenders.length, shapes.get(id)?.layers ?? 0, started.maxPlace),
    mapped: !started.rpc?.length && !readIn,
    card: !!devices.length && devices[0] !== 'cpu',
  });
  // Warm, on this PC alone: read at the speed its last warm load came in at, not the drive's (src/loadwarm.ts).
  const plan = warm && !lenders.length && expected > START_SECONDS + 1 ? { ...planned, read: Math.max(planned.read, planned.bytes / (expected - START_SECONDS)) } : planned;
  // At once (src/slots.ts): as many slots as the node asks for, that fit in memory with the whole context each, on a
  // runner build that takes them, and not with Max mode or expert parallel. 1: started exactly as before.
  // On a graphics card (review C7): each slot's context sits on the card beside the layers, so only as many as leave
  // the card holding all it holds with one slot. Undefined (RAM alone decides): a start on the processor or a chip
  // sharing the RAM, the context kept in RAM, or no card read. A card whose free memory is not read is taken at its size.
  const slotCard = async (device: Device): Promise<{ keeps: (n: number) => boolean; name: string } | undefined> => {
    const prefix = device === 'cuda' ? 'CUDA' : device === 'vulkan' ? 'Vulkan' : device === 'rocm' ? 'ROCm' : '';
    if (!prefix || !cardFor(device) || started.kvRam) return undefined;
    const ids = device === 'cuda' && mixExe && !ep ? mixIds : null;
    const used = cardsHere.filter(c => c.ids.some(i => (ids ? ids.includes(i) : i.startsWith(prefix) && (!started.cards?.length || started.cards.includes(i)))));
    if (!used.length) return undefined;
    const name = used.length === 1 ? used[0].label : 'graphics cards';
    const small = !!runtimes.pins[chatExe(device, held, run, want).id]?.cuda?.mmqIdsFault;
    // A mixture-of-experts model TOMLIN places itself (moeFor): n slots keep it only if as few experts go to RAM as with one.
    const one = moeFit(device, { ...started, slots: 1, smallBatch: small });
    if (one?.fit) {
      const base = one.fit.n;
      return { name, keeps: n => moeFit(device, { ...started, slots: n, smallBatch: small })?.fit?.n === base };
    }
    // Otherwise what the card holds with one slot: the weights it takes (a mixture-of-experts model with its experts in
    // RAM, all or some, takes only the rest), the compute buffer, a guessing model and vision add-on on it, and the room
    // llama.cpp's fit keeps free (1024 MB unless set) or the margin a start with every layer set keeps.
    const parts = started.moe && (started.place === 'ram' || started.place === 'layers') ? moeParts ?? (await tensorParts(path)) : null;
    const weights = parts ? cardRestOf(parts) + (started.place === 'layers' ? Math.max(0, parts.layerRest.length - (started.moeCpu ?? 0)) * parts.expertLayer : 0) : fitBytes(id, entry.bytes);
    const guesser = started.draft && run.draftOn !== 'ram' ? chatModels.list().find(m => m.id === run.draft) : undefined;
    const vision = started.mmproj ? await stat(started.mmproj).then(x => x.size, () => 0) : 0;
    const ubatch = started.batch && started.batch > 0 ? started.batch : started.moe && !small ? 2048 : 512;
    const autoFit = started.place === 'auto';
    const need = slotsLib.cardNeed({
      onCard: weights + (guesser ? guesser.bytes + 0.3 * GB : 0) + vision + computeBytes(ubatch),
      perSlot: contextBytes(id, run) + (guesser ? contextBytes(guesser.id, { ...run, draft: '' }) : 0),
      margin: autoFit ? (started.fitMargin ?? 1024) * 2 ** 20 : MOE_MARGIN,
    });
    const free = used.length === 1 ? freeOn(used[0]) ?? used[0].total : used.reduce((n, c) => n + c.total, 0);
    return { name, keeps: n => need(n) <= free };
  };
  const wantSlots = slotsLib.slotWant.want(id);
  // More than one slot only for a plain load (nothing borrowed), whose every context lives on this PC: so only this
  // PC's free memory counts, never what lending PCs offer (Codex cluster audit, finding 1).
  if (wantSlots > 1) {
    const exe = devices[0] ? chatExe(devices[0] as Device, held, run, want).exe : '';
    const support = exe ? slotsLib.parallelSupport(await slotsLib.runnerHelp(exe)) : { parallel: false, split: false };
    const plan = slotsLib.slotPlan({ want: wantSlots, support, need: n => chatNeed(fitBytes(id, entry.bytes) + draftBytes(run), contextBytes(id, { ...run, ctx: run.ctx * n })), free: freemem(), plain: !ep && !placed && !started.rpc?.length && !started.maxPlace, card: devices[0] ? await slotCard(devices[0] as Device) : undefined });
    started = { ...started, ...(plan.n > 1 ? { slots: plan.n, slotSplit: support.split } : {}) };
    runnerSlots.set(runner, plan.n);
    if (plan.note) slotNotes.set(id, plan.note);
    else slotNotes.delete(id);
  } else {
    runnerSlots.set(runner, 1);
    slotNotes.delete(id);
  }
  // A runner build with the MMQ expert-matrix padding fault (pin `mmqIdsFault`, src/runtimes.ts) is not given the big prompt chunks.
  // Each start's arguments say whether it had the vision add-on (the last start is the one that runs).
  // A model held in the memory folder is in RAM already: no repacked second copy of its weights (a runner build that has the switch).
  // Read before the start (a stick's first read after boot can take many seconds): each device's runner, once. The
  // pattern was once written with a real backspace in place of \b, so it never matched and --no-repack was never passed.
  step(`a chat model's start: asking the runner what it can do (${name})`);
  const repackOff = new Map<Device, boolean>();
  if (entry.memory) for (const device of devices as Device[]) repackOff.set(device, slotsLib.hasNoRepack(await slotsLib.runnerHelp(chatExe(device, held, run, want).exe)));
  // Lazy mode off (no weights left on the disk to be read as a word needs them) where this PC has the RAM for the
  // whole file, on a build that has the switch (src/runset.ts lazyOffFor).
  const lazyOff = new Map<Device, boolean>();
  for (const device of devices as Device[]) lazyOff.set(device, lazyOffFor(run, { bytes: entry.bytes, ramFree, lazySwitch: hasLazyMode(await slotsLib.runnerHelp(chatExe(device, held, run, want).exe)) }));
  const wayLine = loadWayLine(name, { readIn: readIn || !!started.rpc?.length, lenders: !!started.rpc?.length, lazyOff: [...lazyOff.values()].some(Boolean), load: run.load, inMemory: !!entry.memory });
  if (wayLine) log.info('chat', wayLine);
  // Y5: a model on a hard disk that is not read in: parts of it come off the disk while it answers.
  if (kindsKnown()[drive] === 'hdd' && !readIn && !started.rpc?.length && !entry.memory) log.warn('chat', `${name}: it is on ${drive}, a hard disk, and is mapped, not read into RAM (${run.load ? 'as set in its gear' : 'this PC does not have the RAM free for the whole file'}): answers can wait on the disk. On an SSD it would run faster.`);
  // A lookup table (src/gguf.ts isLookupTable) always stays in RAM, never on a card (llama.ts tableOverrides). With lazy
  // mode on it stays on the disk, read a few rows a word; off (room for the whole file), it is read into RAM.
  const tables = await lookupTables(path);
  const tableBytes = tables.reduce((n, t) => n + t.bytes, 0);
  const tableLazy = tables.length > 0 && !readIn && ![...lazyOff.values()].some(Boolean);
  if (tables.length) log.info('chat', `${name}: its ${gbText(tableBytes)} lookup table (${tables.map(t => t.name).join(', ')}) is kept in RAM, off the graphics cards; ${tableLazy ? 'lazy mode is not turned off, so it stays on the disk and the rows each word needs are read as needed' : `it is read into RAM at the start (${readIn ? 'the whole file read in' : 'lazy mode off'})`}.`);
  const inMemory = (device: Device, r0: ChatRun): ChatRun => { const r1 = tables.length ? { ...r0, ramTables: tables.map(t => t.name) } : r0; const r2 = lazyOff.get(device) ? { ...r1, lazyOff: true } : r1; const r = readInAlone && !r0.rpc?.length ? { ...r2, readIn: true } : r2; return entry.memory && repackOff.get(device) ? { ...r, noRepack: true } : r; };
  const ubFor = (device: Device, r0: ChatRun): ChatRun => { const r = inMemory(device, r0); return (runnerSees.set(runner, !!r.mmproj), moeFor(device, runtimes.pins[chatExe(device, held, run, want).id]?.cuda?.mmqIdsFault ? { ...r, smallBatch: true } : r)); };
  // The mixed runner (above) for a CUDA start, unless expert parallel runs its own program.
  const mixHere = (device: Device) => !ep && device === 'cuda' && !!mixExe;
  if (mixExe && !ep) log.info('chat', `${name}: started over ${mixedWords(cardList, run.cards)}, in one runner.`);
  step(`a chat model's start: starting the runner (${name})`);
  const build = (device: Device) => ({ ...(ep && device === 'cuda' ? { ...chatExe(device, held, run, want), exe: ep.exe, env: started.env } : mixHere(device) ? { ...chatExe(device, held, run, want), exe: mixExe! } : chatExe(device, held, run, want)), args: (port: number, key: string) => (notePlainStart(runner, false), chatArgs(path, port, device, threads, false, mixHere(device) ? { ...ubFor(device, started), mixedCards: mixIds } : ubFor(device, started), cardFor(device), key)), ready, device, timeoutSeconds: timeLimit });
  // A card that ran out of memory on Auto cards: started once more on the biggest card alone; held to its found card:
  // once more on every card (src/cardpin.ts). Asked once per device by the pane, so never more than one more start.
  const cardsAgain = (device: Device, tail: string) => {
    const again = cardRetry({ model: name, device, tail, chosen: run.cards, pinned, cards: cardsHere, lent: !!started.rpc?.length, trying: !!tryRun, moeCpu: started.place === 'layers' ? started.moeCpu : undefined });
    if (!again) return null;
    log.info('chat', again.log);
    cardNote = again.note;
    const on: ChatRun = { ...started, cards: again.cards.flatMap(c => c.ids), ...(again.moeCpu ? { moeCpu: again.moeCpu } : {}) };
    return { ...chatExe(device, held, run, want), args: (port: number, key: string) => (notePlainStart(runner, false), chatArgs(path, port, device, threads, false, ubFor(device, on), cardFor(device), key)), ready, device, timeoutSeconds: timeLimit };
  };
  if (late()) return { error: placeGivenUp(id) };
  // Why a failed split was not started again on this PC alone (it does not fit here), said as the load's fault.
  let aloneNo: string | null = null;
  const loading = runner.connect({
    model: id,
    modelName: name,
    asked,
    threads,
    // A runner saved for this model (the speed finder's CUDA 12, CUDA 13 or Vulkan row) is the only one it starts on,
    // when it is installed and this PC can use it.
    devices,
    expectedSeconds: expected,
    plan,
    // Expert parallel starts the patched runner (same build as the stock one, b11284) with its split in the environment.
    build,
    // A start that failed with the expert placement (or expert parallel) is tried again on the stock runner with llama.cpp's own layer split.
    // One that would not open the vision add-on is started again without it: the model loads, and cannot look at pictures.
    retry: (device, tail) => {
      // Written as plain steps (S1-31); what each fallback does is unchanged.
      aloneNo = null;
      if (started.mmproj && VISION_FAULT.test(tail) && !TEMPLATE_FAULT.test(tail)) {
        log.info('chat', `${name}: it would not start with its vision add-on (${started.mmproj.split(/[\\/]/).pop()}), so it is started again without it.`);
        started = { ...started, mmproj: undefined };
        return build(device);
      }
      // One that failed with its MTP drafter (a llama.cpp too old for its kind, or one that aborts with the card's
      // settings) is started again without the guesser: the model answers as it would with none, only not sped up.
      if (started.mtpDraft) {
        log.info('chat', `${name}: it would not start with its MTP drafter (${started.mtpDraft.split(/[\\/]/).pop()}), so it is started again without the guesser. The runner's last words: ${tail.replace(/\s+/g, ' ').trim().slice(-600) || '(none)'}`);
        started = { ...started, mtpDraft: undefined, spec: undefined, draftMax: undefined };
        return build(device);
      }
      if (ep) {
        log.info('max', `${name}: the expert parallel start failed, so ${maxPath ? 'it is started again on this PC alone (Max mode never uses the layer split)' : 'llama.cpp\'s own layer split is tried'}. The runner's last words: ${tail.replace(/\s+/g, ' ').trim().slice(-1500) || '(none)'}`);
        epFailed(tail);
      }
      // The repo's chat template that the runner would not take: started again with the one inside the model file first,
      // before llama.cpp's plain formats (which lose a template's tool calls).
      if (started.template && TEMPLATE_FAULT.test(tail)) {
        log.info('chat', `${name}: it would not start with its repo's chat template (${started.template.split(/[\\/]/).pop()}), so it is started again with the template inside the model file.`);
        started = { ...started, template: undefined };
        return build(device);
      }
      if (TEMPLATE_FAULT.test(tail)) return { ...(ep && device === 'cuda' ? { ...chatExe(device, held, run, want), exe: ep.exe, env: started.env } : chatExe(device, held, run, want)), args: (port, key) => (notePlainStart(runner, true), chatArgs(path, port, device, threads, true, ubFor(device, started), cardFor(device), key)), ready, device, timeoutSeconds: timeLimit };
      if (!started.maxPlace) return cardsAgain(device, tail);
      // Started again alone only when it fits here by itself, read again now the failed start has ended: Cluster
      // borrowed for a model that does not fit, and loading that alone takes as long again, then reads from disk on
      // every word or runs out of memory late (Codex cluster audit, finding 2). The reason is the load's fault (why).
      const fresh = aloneOf(id, run, asked);
      aloneNo = fresh ? aloneRefusal(name, fresh, run.load === 'lazy') : null;
      if (aloneNo) {
        log.info('max', aloneNo);
        return null;
      }
      // Worked out as the runner asks for its words, as before: this PC alone, without the layers dealt by room.
      const soloStart = () => {
        if (maxPath) maxAlone(runner, name);
        else log.info('max', `${name}: the start with the layers dealt by room failed, so it is started again on this PC alone (llama.cpp's own fit ignores the lenders' RAM limits).`);
        return { ...started, maxPlace: undefined, env: undefined, batch: undefined, rpc: undefined };
      };
      return { ...chatExe(device, held, run, want), args: (port, key) => (notePlainStart(runner, false), chatArgs(path, port, device, threads, false, ubFor(device, soloStart()), cardFor(device), key)), ready, device, timeoutSeconds: timeLimit };
    },
    // The build named is the one that start used (its pin), as the runner fault names it; a split not started again
    // alone because it does not fit here says that first.
    why: (tail, pin) => aloneNo ?? whyItFailed(tail, entry.file, runtimes.buildOfPin(pin ?? '')),
    fileFault,
    // A card start that put the model on the CPU counts as failed (Max mode's lent cards aside): the next device is
    // tried, and Auto skips that runner from now on.
    started: (device, facts) => {
      const why = started.rpc?.length ? '' : noCardStart(device, facts);
      // The first-run test (a runner forced on its device) keeps its own record: Auto does not skip a device for it.
      if (why && !forced?.pin) noCard.set(device, why);
      else if (device === 'cuda' && cudaPin) cudaStarted.add(cudaPin);
      return why;
    },
    note: notes.join(' ') || undefined,
    noteLater: () => [cardNote, moeNote, lendNote].filter(Boolean).join(' ') || undefined,
  });
  // The program each device starts from (the same choice build makes), kept once it connects: a runner installed,
  // updated or picked for this model later is then said to be newer than the one it runs on (src/oldrunner.ts).
  runnerWant.set(runner, want);
  runnerStart.delete(runner);
  runnerMax.set(runner, { asked: !!o.max, lent: max?.lent ?? [], ids: max?.ids ?? [], engine: ep ? 'experts' : started.rpc?.length || started.maxPlace ? 'layers' : null, words: maxWords });
  const startsOn = new Map(devices.map(d => { const x = chatExe(d, held, run, want); return [d, { exe: x.exe ?? '', ...(x.runner ? { runner: x.runner } : {}), device: d, mtimeMs: fileTime(x.exe), model: id }] as const; }));
  // L19: a load that failed is counted against the model (the same way, the same file and runners); one that worked clears it.
  if (!tryRun) void loading.then(v => {
    if (v.model !== id) return;
    if (v.state === 'connected') repeats.forget(id);
    else if (v.state === 'failed' && v.error && repeats.failed(id, v.error, stamp) === REPEAT_LOADS) log.info('chat', `${name} did not load ${REPEAT_LOADS} times in a row the same way: it is not tried on its own again until its file or this PC's model runners change, or Connect is pressed.`);
  }).catch(() => undefined);
  void loading.then(v => {
    const got = v.state === 'connected' && v.model === id && v.device ? startsOn.get(v.device) : undefined;
    if (got) runnerStart.set(runner, got);
  }).catch(() => undefined);
  // The context it really got (/props), beside the one asked: a smaller one is said on the pane (not for a speed test's try).
  ctxWarns.delete(runner);
  if (!tryRun) void loading.then(async v => {
    const base = runner.worker.base;
    if (v.state !== 'connected' || v.model !== id || !base) return;
    const r = await runnerFetch(`${base}/props`, { headers: runnerHeaders(base), signal: AbortSignal.timeout(5000) });
    if (!r.ok) return;
    const gotCtx = gotOfProps(await r.json());
    const w = gotCtx ? ctxWarnOf(run.ctx, gotCtx, shapes.get(id)?.trainedContext ?? 0) : null;
    if (!w) return;
    log.info('chat', `${name}: ${w.words}`);
    if (store.peek()?.ctxKept?.[id] === keptKey(w)) return;
    if (runner.view.state === 'connected' && runner.view.model === id) ctxWarns.set(runner, { ...w, model: id });
  }).catch(() => undefined);
  // What it holds once loaded, beside what was expected, goes in the log: a fit refusal that looked wrong (a model
  // refused, then loaded once memory was freed) can be checked against the real figure.
  void loading.then(async () => {
    await new Promise(r => setTimeout(r, 15_000));
    step(`a chat model's start: reading what it holds (${name})`);
    const use = runner.view.pid && runner.view.model === id ? sampler.latest.processes[runner.view.pid] : undefined;
    if (!use) return;
    const cache = contextBytes(id, run);
    log.info('fit', `${name}: expected ${gbText(chatNeed(tableLazy ? neededBytes(entry.bytes, tables) : entry.bytes, cache))} (file ${gbText(entry.bytes)}, ${tables.length ? `of it ${gbText(tableBytes)} a lookup table ${tableLazy ? 'read as needed' : 'read into RAM'}, ` : ''}context cache ${gbText(cache)} for ${run.ctx.toLocaleString()} tokens); holds ${gbText(use.ram + use.gpuDedicated)} once loaded (${gbText(use.ram)} in RAM, ${gbText(use.gpuDedicated)} on a graphics card).`);
    // Well short of the card bytes of its last good load set up the same way: said as a warning (src/loadshort.ts).
    const short = runner.view.device && runner.view.device !== 'cpu' ? cardLoads.check(name, { model: id, device: runner.view.device, ctx: run.ctx, cache: run.cache, place: `${run.place}${run.moeCpu ?? ''}${run.kvRam ? ' kv-ram' : ''}`, lent: max?.lent.length ?? 0, more: JSON.stringify([started.cards ?? null, started.batch ?? null, started.smallBatch ?? null, !!started.draft, !!started.mmproj]) }, use.gpuDedicated) : '';
    if (short) log.warn('fit', short);
    // On Linux (a stick): the memory in use with it loaded, by what holds it (src/memlog.ts); nothing on Windows.
    const mem = await memBreakdown();
    if (mem) log.info('memory', mem);
  }).catch(() => undefined);
  // The next placement waits until this runner shows as loading (after any old model is unloaded), or 30 s at most.
  let settled = false;
  void loading.catch(() => undefined).finally(() => { settled = true; });
  for (let t = 0; !settled && runner.view.state !== 'loading' && t < 600; t++) await new Promise(r => setTimeout(r, 50));
  if (o.early) earlyLoad = { model: id, runner };
  return { ok: true, runner };
}

/** The card bytes of each model's last good load, by how it was set up: a load well short of it is warned of. */
const cardLoads = new CardLoads();

// ---- Try each way (PLAN F8 M3): load a chat model each way it can be placed on this PC, measure, keep the fastest ----

const PLACE_WORDS: Record<RunOptions['place'], string> = { auto: 'Auto (fill the card, the rest in RAM)', card: 'Every layer on the graphics chip', ram: 'Expert weights in RAM', layers: 'The experts of some layers in RAM, the rest on the card' };
type TryRow = { place: RunOptions['place']; words: string; perSecond: number | null; note: string };
let tryJob: { id: string; name: string; rows: TryRow[]; state: 'running' | 'done' | 'stopped'; now: string; was: RunOptions['place']; best: RunOptions['place'] | null } | null = null;
let tryStopped = false;
/** The measuring answer of the try running now: Stop ends it at once. */
let tryAnswer: AbortController | null = null;

/** The ways a chat model can be placed here that really differ: none without a card of its own (or with Run on: CPU). */
function placesHere(id: string): RunOptions['place'][] {
  // TOMLIN_TRY_ALL: a test copy on a PC without such a card still runs the steps (each way then loads the same).
  if (!chatCards().length && process.env.TOMLIN_TRY_ALL !== '1') return [];
  return (shapes.get(id)?.experts ?? 0) > 0 ? ['auto', 'card', 'ram'] : ['auto', 'card'];
}

function tryView() {
  return tryJob ? { ...tryJob, rows: tryJob.rows } : null;
}

/** Loads `id` each way in turn on the main runner, asks for about 80 words each time, then keeps the fastest way. */
async function tryPlaces(id: string): Promise<void> {
  const entry = chatModels.list().find(m => m.id === id)!;
  const places = placesHere(id);
  tryJob = { id, name: shortName(entry.file), rows: [], state: 'running', now: 'Starting…', was: runOf(store.peek()!, id).place, best: null };
  tryStopped = false;
  const job = tryJob;
  const setPlace = async (place: RunOptions['place']) => {
    const s = await store.settings();
    return store.saveSettings({ run: { [id]: asSaved(s, id, { ...runOf(s, id), place }) } });
  };
  const load = async (place: RunOptions['place']) => {
    await setPlace(place);
    const holder = runnerFor(id);
    // A chat (or a step) answering on this model now is never cut off for a measurement: the try stops instead.
    if (holder && answeringBusy(holder)) return { error: 'busy' as const };
    if (holder) await holder.disconnect();
    const s = await store.settings();
    const c = await connectChat(id, s.chat.asked, s.chat.threads, true);
    if ('error' in c) return { error: c.error };
    for (let t = 0; t < 1800 && c.runner.view.state === 'loading' && !tryStopped; t++) await new Promise(r => setTimeout(r, 500));
    return c.runner.view.state === 'connected' && c.runner.worker.base ? { runner: c.runner } : { error: c.runner.view.error ?? 'It did not load this way.' };
  };
  try {
    for (const place of places) {
      if (tryStopped) break;
      job.now = `Loading it: ${PLACE_WORDS[place]}…`;
      const l = await load(place);
      if ('error' in l && l.error === 'busy') {
        tryStopped = true;
        job.rows.push({ place, words: PLACE_WORDS[place], perSecond: null, note: 'Stopped: someone started answering on this model, and a measurement would have cut them off.' });
        break;
      }
      if ('error' in l) {
        job.rows.push({ place, words: PLACE_WORDS[place], perSecond: null, note: tryStopped ? 'Stopped.' : l.error ?? 'It did not load this way.' });
        continue;
      }
      if (tryStopped) break;
      job.now = `Measuring: ${PLACE_WORDS[place]}…`;
      const ac = new AbortController();
      tryAnswer = ac;
      takeChat(ac, l.runner, '', '', 'Try each way');
      const timer = setTimeout(() => ac.abort(), 300_000);
      try {
        const r = await streamChat(l.runner.worker.base!, id, [{ role: 'user', content: 'Write about 80 words on why people bake their own bread. Plain sentences.' }], () => undefined, ac.signal, 100);
        const st = paneStatus(l.runner).memory;
        const where = st ? [st.gpu > 64 * 2 ** 20 ? `${gbText(st.gpu)} on the graphics card` : '', `${gbText(st.ram)} in RAM${st.borrowed > 64 * 2 ** 20 ? ` (${gbText(st.borrowed)} of it for the graphics chip)` : ''}`].filter(Boolean).join(', ') : '';
        job.rows.push({ place, words: PLACE_WORDS[place], perSecond: r.perSecond ? Math.round(r.perSecond * 10) / 10 : null, note: where });
      } catch (error) {
        job.rows.push({ place, words: PLACE_WORDS[place], perSecond: null, note: tryStopped ? 'Stopped.' : `The measuring stopped: ${(error as Error).message}` });
      } finally {
        clearTimeout(timer);
        endAnswer(ac);
        tryAnswer = null;
      }
    }
    // The fastest, unless the way chosen before is within 5% of it (a difference that small is noise).
    const fastest = [...job.rows].filter(r => r.perSecond).sort((a, b) => b.perSecond! - a.perSecond!)[0] ?? null;
    const before = job.rows.find(r => r.place === job.was && r.perSecond);
    job.best = tryStopped || !fastest ? null : before && before.perSecond! * 1.05 >= fastest.perSecond! ? before.place : fastest.place;
    if (tryStopped) {
      // Stopped: the way chosen before is kept (from the next Connect); whatever is loaded stays as it is.
      await setPlace(job.was);
    } else {
      // Kept: the fastest way (the one before when nothing could be measured), loaded that way if it is not already.
      const keep = job.best ?? job.was;
      if (runOf(await store.settings(), id).place !== keep) {
        job.now = `Loading it again: ${PLACE_WORDS[keep]}…`;
        await load(keep);
      }
    }
    job.state = tryStopped ? 'stopped' : 'done';
    job.now = '';
  } catch (error) {
    job.state = 'stopped';
    job.now = `Stopped: ${(error as Error).message}`;
    await setPlace(job.was).catch(() => undefined);
  }
}

/** OpenAI-compatible chat for other apps: passed through to the connected model. Never loads one by itself. */
export async function openAiChat(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const b = await objectBody(req);
  // "model" names one of the chat models loaded here (two or more can be). None named, or a name TOMLIN does not have
  // at all ("gpt-3.5-turbo", many clients' default): the main one answers, and the answer names it (src/v1model.ts). A
  // TOMLIN model that is not loaded is said, never answered by another (GET /v1/models lists the loaded ones).
  const named = typeof b.model === 'string' && b.model ? b.model : '';
  const ours = !!named && (chatList().some(m => m.id === named) || images.has(named));
  if (ours && images.has(named)) return apiError(res, 404, `"${named.slice(0, 200)}" is a picture model: ask it through POST /v1/images/generations.`, 'model_not_found');
  if (linkedModel(named)) return apiError(res, 404, `"${named.slice(0, 200)}" is a model on a linked PC, and /v1 answers only with a model loaded on this PC (GET /v1/models lists them). Ask that PC's model through TOMLIN's chat or a hire on that PC.`, 'model_not_found');
  const runner = ours ? runners.find(p => p.view.state === 'connected' && p.view.model === named) : main();
  if (!runner) {
    const loaded = runners.filter(p => p.view.state === 'connected' && p.view.model).map(p => p.view.model).join(', ');
    return apiError(res, 404, `The model "${named.slice(0, 200)}" is not loaded here. ${loaded ? `Loaded now: ${loaded} (GET /v1/models lists them).` : 'No chat model is loaded: connect one in TOMLIN first; nothing loads by itself.'}`, 'model_not_found');
  }
  if (runner.view.state !== 'connected' || !runner.worker.base) return apiError(res, 409, 'TOMLIN\'s chat pane is not connected. Connect a model in TOMLIN (or POST /api/models/{id}/load) first; nothing loads by itself.', 'model_not_loaded');
  // A job step answering on a runner with one slot is not stopped for a program: it is told to try again.
  const stepBusy = () => apiError(res, 409, 'A job step is answering on this model now, and it answers one thing at a time. Try again when the step has finished.', 'model_busy');
  if (stepHolds(runner)) return stepBusy();
  runnerUsed.set(runner, Date.now());
  runnerAsked.add(runner);
  // Counted as answering on its runner (idle unload and placing a new model leave it alone), and ended when the
  // program stops asking. It waits its turn behind a chat answering there, as another chat does (takeTurn).
  const ac = new AbortController();
  res.once('close', () => ac.abort());
  takeChat(ac, null, '', '', 'A program asking through /v1');
  await takeTurn(ac, runner, '', '', () => undefined, false);
  if (ac.signal.aborted || stepHolds(runner) || runner.view.state !== 'connected' || !runner.worker.base) {
    endAnswer(ac);
    if (ac.signal.aborted || res.writableEnded) return;
    if (stepHolds(runner)) return stepBusy();
    return apiError(res, 409, 'The model was let go while this waited for its turn. Connect it again in TOMLIN, then try again.', 'model_not_loaded');
  }
  // A runner that goes quiet past the chat's own limit (src/quietwatch.ts) is let go: a program that never gives up then
  // cannot keep it counted as answering, holding off idle unload and making chats wait, for ever (S7).
  const quiet = quietWatch(seconds => {
    log.warn('chat', `${runner.view.modelName ?? runner.view.model ?? 'The model'}: an answer asked through /v1 sent nothing for ${seconds} s, so it was ended.`);
    ac.abort();
  });
  try {
    const answering = runner.view.model ?? '';
    const upstream = await runnerFetch(`${runner.worker.base}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', ...runnerHeaders(runner.worker.base) }, body: runnerJson({ ...b, model: answering }), signal: ac.signal });
    const type = upstream.headers.get('content-type') ?? 'application/json';
    const streamed = /event-stream/i.test(type);
    // A stream's head goes at once; an answer not streamed is sent only when it is whole, so a model that fails part
    // way through it is answered 502 (or 504), never 200 with an empty body.
    const head = () => void (res.headersSent || res.writeHead(upstream.status, { 'content-type': type, 'cache-control': 'no-store' }));
    if (streamed) head();
    // Passed through as it comes, each piece's `model` naming the model that answered; its end is kept to read
    // llama.cpp's timings, so the answer counts on this PC (src/meter.ts).
    const dec = new TextDecoder();
    const namer = modelNamer(answering, streamed);
    let tail = '';
    // Only the body's bytes count as the model speaking: the head comes at once, before the first word (F3).
    if (upstream.body) for await (const c of upstream.body as unknown as AsyncIterable<Uint8Array>) {
      quiet.heard();
      const text = dec.decode(c, { stream: true });
      const out = namer.push(text);
      if (out) res.write(out);
      tail = (tail + text).slice(-8000);
    }
    const last = namer.push(dec.decode()) + namer.end();
    head();
    if (last) res.write(last);
    const t = [...tail.matchAll(/"timings"\s*:\s*(\{[^{}]*\})/g)].at(-1)?.[1];
    const used = t ? usedFromTimings((() => { try { return JSON.parse(t); } catch { return null; } })()) : null;
    if (used) readings.used?.(runner.view.model ?? '', used);
  } catch (error) {
    if (quiet.stalled && !res.headersSent) return apiError(res, 504, `The model sent nothing for ${quiet.stalled} s, so the answer was ended.`, 'model_stalled');
    if (!ac.signal.aborted && !res.headersSent) return apiError(res, 502, `The model stopped answering: ${(error as Error).message}`, 'model_failed');
    // A stream under way that the model dropped, or that went quiet too long, ends with an error piece (as llama-server
    // and OpenAI send one), so a program does not take the part it got for the whole answer. Not when the program left.
    if (res.headersSent && !res.writableEnded && !res.destroyed && (quiet.stalled || !ac.signal.aborted)) {
      const message = quiet.stalled ? `The model sent nothing for ${quiet.stalled} s, so the answer was ended.` : `The model stopped answering part way: ${(error as Error).message}`;
      const code = quiet.stalled ? 'model_stalled' : 'model_failed';
      res.write(`\ndata: ${JSON.stringify({ error: { message, type: code, code } })}\n\n`);
    }
  } finally {
    quiet.stop();
    endAnswer(ac);
    runnerUsed.set(runner, Date.now());
    if (!res.writableEnded) res.end();
  }
}

// ---- Idle unload: off unless the owner picks a time (models stay loaded by default), and only after one ask ----

setInterval(async () => {
  const s = await store.settings();
  // Every chat runner on its own clock (the chat idle setting), and the image pane.
  for (const [name, pane] of [...runners.map(p => ['chat', p] as const), ['image', images.pane] as const]) {
    const minutes = s[name].idleMinutes;
    const busy = name === 'chat' ? answeringBusy(pane) : images.busy();
    const used = name === 'chat' ? runnerUsed.get(pane) ?? 0 : lastUsed.image;
    // Only after it was asked once since it loaded (a chat message, a job step, the API; a picture drawn).
    const asked = name === 'chat' ? runnerAsked.has(pane) : images.lastUsedAt('image') > imageLoadedAt;
    if (minutes > 0 && asked && pane.view.state === 'connected' && !busy && Date.now() - Math.max(used, images.lastUsedAt(name)) > minutes * 60_000) {
      console.log(`Unloading the ${name} model after ${minutes} idle minutes.`);
      // Not loaded early again straight after: it waits for the next chat (src/preload.ts).
      if (name === 'chat') holdPreload();
      await pane.disconnect();
    }
  }
}, 30_000).unref();

export const threadsOf = (v: unknown) => Math.max(0, Math.min(hardware.threads, Math.floor(Number(v) || 0)));
export const askedOf = (v: unknown): Asked => (v === 'gpu' || v === 'cpu' ? v : 'auto');

/** Load or unload one model: POST /api/models/<id>/load or /unload. */
export async function loadModel(id: string, what: 'load' | 'unload', req: IncomingMessage, res: ServerResponse): Promise<void> {
  const b = await body(req);
  const pane = images.has(id) ? 'image' : chatModels.path(id) ? 'chat' : null;
  if (!pane) return json(res, 404, { error: `There is no model ${id}.` });
  // A chat model is in the runner that holds it (two or more chat models can be loaded at once).
  const held = pane === 'chat' ? runnerFor(id) : panes.image.view.model === id ? panes.image : null;
  if (what === 'unload') {
    if (!held) return json(res, 409, { error: `${id} is not loaded.` });
    // Unloaded, it stays unloaded: a picture being drawn is cancelled without loading the model again.
    if (pane === 'image') await images.cancel(undefined, { restart: false });
    else (stopOn(held), holdPreload());
    return json(res, 200, await held.disconnect());
  }
  if (held?.busy() || (pane === 'image' && panes.image.busy())) return json(res, 409, { error: `The ${pane} pane is busy (${(held ?? panes.image).view.state}). Wait a moment.` });
  // Loading a picture model (the loaded one again too) would end the picture being drawn now.
  if (pane === 'image' && images.busy()) return json(res, 409, { error: 'A picture is being drawn. Wait for it to finish (or press Cancel), then load another picture model.' });
  // This PC is a node and the load would push out a model a linked PC is using: asked first (the page shows why).
  const impact = jobRoutes.shareOn() && b.agree !== true && !held ? jobRoutes.impactOf(pane === 'chat' ? id : null, pane === 'image') : null;
  if (impact) return json(res, 409, { error: impact, impact });
  const asked = askedOf(b.device);
  const threads = threadsOf(b.threads);
  // The chat's Max switch is on (max: true): "Reload with linked PCs" on the card under an answer, or a load from a chat
  // with Max on. A model loaded already is unloaded only once the Max load can start (src/maxmode.ts maxReload): the
  // gate, the lenders free of another model, and a linked PC using this model asked first; else it stays loaded.
  const maxAsked = pane === 'chat' && b.max === true;
  if (maxAsked && held) {
    const stop = await maxReload({
      model: id,
      answering: answeringBusy(held),
      why: () => maxReloadWhy(id),
      impact: () => (jobRoutes.shareOn() && b.agree !== true ? jobRoutes.impactOf(id, false) : null),
      unload: async () => {
        stopOn(held);
        await held.disconnect();
      },
    });
    if (stop) return json(res, stop.status, stop.body);
  }
  // Load asks first (src/loadrules.ts): another chat model answering, or one loaded and idle, is put to the person in a
  // window, and the load is sent again with what they chose (`decide`). Only the page asks for the window (`ask`): an
  // app's load has nobody to ask, and follows the same rules with none. A USB stick node never asks: one at a time.
  const decide = cleanDecision(b.decide);
  if (pane === 'chat' && !maxAsked && !held) {
    const ask = decide || b.ask !== true ? null : loadAskFor(id);
    if (ask) return json(res, 409, { error: ask.text, loadAsk: ask });
    // Waiting for an answer to end (Load when it's done, or a stick): the load goes on by itself, and the card says so now.
    const waits = loadWaits(id, decide);
    // Load when it's done: a Load line on this PC's queue, behind what is answering, that loads by the load rules when its
    // turn comes (src/server/queue.ts runLoad). It shows on the Queue page, where Cancel takes it out. A stick's wait (no
    // window) goes on by itself as before.
    if (waits && decide === 'when-done' && loadHooks.queue) {
      const busy = heldBeside(id).find(h => h.busy) ?? null;
      const got = await loadHooks.queue({ model: id, name: loadName(id), device: asked, threads, main: b.main !== false, busy });
      if ('error' in got) return json(res, 409, got);
      const said = `${got.again ? `Load ${loadName(id)} is in the queue already` : `Load ${loadName(id)} is in the queue`}: ${waits} Cancel it in the Queue to call it off.${got.paused ? ' The queue is stopped now: press Resume for it to run.' : ''}`;
      return json(res, 202, { ok: true, pane, state: 'queued', queued: got.id, said });
    }
    if (waits) {
      void connectChat(id, asked, threads, b.main !== false, undefined, undefined, { manual: true, decide }).then(r => {
        if ('error' in r) log.warn('chat', r.error);
      }, e => log.warn('chat', (e as Error).message));
      return json(res, 202, { ok: true, pane, state: 'waiting', said: waits });
    }
  }
  // From the chat pane (or a program): the manager answers on it. main: false (a hire's Load it) loads it for them only.
  const r = pane === 'chat' ? await connectChat(id, asked, threads, b.main !== false, undefined, undefined, { max: maxAsked, manual: true, decide }) : await images.connect(id, asked, threads);
  if ('error' in r) return json(res, 400, r);
  const held2 = pane === 'chat' && 'runner' in r ? (r as { runner: Pane }).runner : panes.image;
  return json(res, 202, { ok: true, pane, state: held2.view.state });
}

/** POST /api/panes/<chat|image>/unload. */
export async function unloadPane(paneOff: RegExpExecArray, res: ServerResponse): Promise<void> {
  if (paneOff[1] === 'image') await images.cancel(undefined, { restart: false });
  if (paneOff[1] === 'chat') (stopOn(main()), holdPreload());
  return json(res, 200, await panes[paneOff[1] as 'chat' | 'image'].disconnect());
}

// ---- Routes ----

/** GET requests answered here, by path. */
export const panesGet: Routes = {
  '/api/status': async ({ res }) => json(res, 200, await status()),
  '/api/models': async ({ res }) => {
    await loadShapes();
    const cards = cardMem();
    const tookHere = await images.gallery.secondsHere().catch(() => new Map<string, number>());
    return json(res, 200, { cards, cardList: cardsNow(), cardMix: mixedWords(cardList), chat: chatList().map(m => ({ ...m, hidden: hidden.has(m.id), card: cardFit(m.bytes, cards) })), image: images.list().map(m => ({ ...m, hidden: hidden.has(m.id), cardFit: withMeasured(((f) => (f ? pictureFit(f, picturePcOf(hardware)) : null))(pictureFactsOf(images.registry.get(m.id), m.bytes)), tookHere.get(m.id)) })), runtimes: runtimeList(), folder: chatModels.other(), folderMissing: chatModels.otherMissing(), folders: chatModels.outside(), ownFolder: chatModels.own, copies: cachedCopies(), hardware, settings: publicSettings(await store.settings()), who: whoList(), tones: TONES.map(({ id, name }) => ({ id, name })), contexts: CONTEXTS });
  },
  '/api/place/try': async ({ res }) => json(res, 200, { job: tryView() }),
  // Every chat model loaded (each one /v1/chat/completions takes by name), then the picture model, marked as one.
  '/v1/models': async ({ res }) => json(res, 200, { object: 'list', data: [...runners.map(x => ({ x, kind: 'chat' })), { x: images.pane, kind: 'image' }].filter(({ x }) => x.view.state === 'connected' && x.view.model).map(({ x, kind }) => ({ id: x.view.model, object: 'model', owned_by: 'tomlin', kind })) }),
};

/** POST requests answered here, by path (the body is read already). */
export const panesPost: Routes = {
  // The smaller-context warning on a loaded chat model: Keep it (not said again for that model and size) or Try again.
  '/api/ctx-warn': async ({ res, b }) => {
    const model = String(b.model ?? '');
    const hit = [...ctxWarns].find(([p, w]) => w.model === model && p.view.model === model);
    if (!hit) return json(res, 404, { error: 'That warning is no longer shown.' });
    const [runner, w] = hit;
    if (b.action !== 'keep' && b.action !== 'retry') return json(res, 400, { error: 'Keep it or Try again only.' });
    // Try again lets the model go: not while it answers (the warning stays).
    if (b.action === 'retry' && answeringBusy(runner)) return json(res, 409, { error: 'The model is answering. Wait for it to finish, then try again.' });
    ctxWarns.delete(runner);
    if (b.action === 'keep') {
      await store.saveSettings({ ctxKept: { [model]: keptKey(w) } });
      return json(res, 200, { ok: true });
    }
    // S1-28: loaded, the model's place is "already" (src/runners.ts place) and connectChat would change nothing, so it
    // is let go first and loaded again at the size its settings ask.
    const { asked, threads } = runner.view;
    const isMain = runner === main();
    await runner.disconnect();
    const r = await connectChat(model, asked, threads, isMain, undefined, undefined, { manual: true, ruled: true });
    return json(res, 'error' in r ? 409 : 200, 'error' in r ? r : { ok: true });
  },
  '/api/place/try': async ({ res, b }) => {
    if (b.stop === true) {
      tryStopped = true;
      tryAnswer?.abort();
      return json(res, 200, { job: tryView() });
    }
    if (tryJob?.state === 'running') return json(res, 409, { error: 'A try is already running. Wait for it, or stop it first.' });
    const id = String(b.id ?? '');
    if (!chatModels.list().some(m => m.id === id)) return json(res, 400, { error: 'Pick a chat model first.' });
    await loadShapes();
    if (placesHere(id).length < 2) return json(res, 400, { error: 'On this PC the model can only run one way (it needs a graphics card with memory of its own, and Run on: Auto or GPU).' });
    if ((main().view.state === 'connected' && answeringBusy(main())) || answeringBusy(runnerFor(id))) return json(res, 409, { error: 'The chat model is answering something. Wait for it to finish, then try again.' });
    void tryPlaces(id).catch(() => undefined);
    return json(res, 202, { job: tryView() });
  },
};
