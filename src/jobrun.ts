// Running jobs: who does each step (a local model, swapped in and out of memory, or a paired worker PC), the steps
// themselves with automatic syntax checks and retries, "run the rest" until something needs the person, the reviewer,
// tests on a button press, the end-of-job report, and the worker side for other PCs (off unless turned on).
// The plain parts live in jobs.ts, checks.ts and share.ts, which have tests; this file joins them to the server.
// Its parts are in src/jobrun/ by area; createJobs gives them the server's parts and starts them.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ToolUse } from './webtools.ts';
import * as jobs from './jobs.ts';
import type { Step } from './jobs.ts';
import type { PictureLooker } from './redo.ts';
import type { CheckResult } from './checks.ts';
import * as firewall from './firewall.ts';
import * as nodewin from './nodewin.ts';
import * as linkhelp from './linkhelp.ts';
import * as netfacts from './netfacts.ts';
import type { AskOpts, ChatTurn, ThoughtStop } from './engine.ts';
import type { RoundsSummary } from './speedline.ts';
import type { SentRecord } from './sentlast.ts';
import type { DeliveryRead } from './delivery.ts';
import * as brains from './brains.ts';
import type { Staff, StaffMember } from './staff.ts';
import * as nodestaff from './nodestaff.ts';
import * as carry from './carry.ts';
import * as home from './home.ts';
import * as memory from './memory.ts';
import * as speedKeys from './speed.ts';
import type { Speeds } from './speed.ts';
import { inScope, type ComputeTally, type Tally, type Used } from './meter.ts';
import type { Pane } from './pane.ts';
import type { Place } from './runners.ts';
import type { Made } from './sources.ts';
import type { RunOptions, Settings, Store } from './store.ts';
import type { RunnerHello } from './runnerpush.ts';
import type { Device, Runtimes } from './runtimes.ts';
import { d, useDeps } from './jobrun/shared.ts';
import { canGrow, canKeep, canThink, canTools, canWeb, drawOn, hello, lastHello, pcAsks, lastSaid, linkCount, lostOf, syncUsage, nodeStats, nodeLog, owedNow, owedTaken, pictureDrawer, remoteStatus, sharedName, startLinks } from './jobrun/links.ts';
import { backupChoices, brainForRef, hireBrain } from './jobrun/who.ts';
import { laneOfRef, nextLane, planLane, setup, strongestHire } from './jobrun/sizing.ts';
import { backupTo, bringBack, claimOn, claimStateOn, copiesOn, copyFrom, loadOn, moveTo, fetchOn, freeOn, keptOn, removeFailedOn, removeModelOn, freeStreamLeft, linuxOn, powerOffOn, permSetOn, widenFar, network, ownerOn, ownerSetOn, resendCodes, projectsBack, projectsOn, projectsTo, runnerOff, runnerTo, runSetOn, farSettings, ctxSetOn, sendTo, tuneOn, startProjectBackups, startKeptAsks, transfers, updatePc, updateLater, updateLaterStop, updateWaiting, updatingTo, pullFrom } from './jobrun/copies.ts';
import { melodySetOn } from './jobrun/melodyhost.ts';
import { clockSetOn, startClockHost } from './jobrun/clockhost.ts';
import { driveInstallOn, driveListOn } from './jobrun/drivehost.ts';
import { gpuCheckOn, gpuFixOn } from './jobrun/nvfixhost.ts';
import { ramTestOn } from './jobrun/ramhost.ts';
import { jobView, listJobs, listJobsAndMore, loadJob, loadWaiting, projectCards } from './jobrun/jobfiles.ts';
import { hardwareScan } from './jobrun/hwscan.ts';
import { actionBusy, change, finalReview, homeJobs, plan, planQueued, review, runQueued, runRest, step, tests, unplanned } from './jobrun/actions.ts';
import { startPassSync } from './jobrun/passsync.ts';
import { startPeerSync } from './jobrun/peersync.ts';
import { hostPinOn, notFromPage } from './jobrun/hostpins.ts';
import { goingAdd, queueAsk, modelMap, modelsDriveHere, moveOnPc, torrentFolderOn } from './jobrun/modelmap.ts';
import { driveJobsOn, modelsWhereOn, poolModeOn, storageView } from './jobrun/storage.ts';
import { downloadLineOn, downloadsView, storeGetOn } from './jobrun/downloads.ts';
import { applyShare, askHost, claimsWaiting, extendAway, computeThreadsHere, computeThreadsView, impactOf, lanList, linkedUse, nodeView, peerHooks, projectsCopy, serving, setShare, shareListening, shareState, shareView, startNode, startShare } from './jobrun/node.ts';
import { remotes, startStickRelink } from './jobrun/linking.ts';
import { goAway } from './jobrun/giveway.ts';
import { clusterGaps, labelOf, membersFacts } from './jobrun/maxhost.ts';
import { linksNeeded, loaderModelWhy, loaderWhy, type ClusterHello } from './cluster/loader.ts';
import { modelHost } from './cluster/modelhost.ts';
import type { GpuProbe } from './gpu.ts';

/**
 * The saved cluster for the pages, with a line for each member of a switched-on cluster that cannot lend now (public/home.js
 * shows them). With this PC taking part: `linksNeeded`, what "This PC takes part" off would need first (from what each
 * member said last). With this PC out of it: the loader's name and the chat models on its disk (the only ones it can load).
 */
function clusterNow() {
  const c = d.store.peek()?.cluster ?? { on: false, members: [] as string[] };
  if (!c.out || !c.loader) {
    // Only when something is missing: the answer stays as it was otherwise.
    const need = linksNeeded(membersFacts(c, d.store.peek()?.remotes ?? []));
    return { ...c, gaps: clusterGaps(), ...(need ? { linksNeeded: need } : {}) };
  }
  const r = d.store.peek()?.remotes.find(x => x.id === c.loader);
  const models = (lastHello(c.loader)?.models ?? []).filter(m => m.kind === 'chat');
  const name = r ? labelOf(r) : c.loader;
  return { ...c, gaps: clusterGaps(), loaderName: name, loaderModels: models.map(m => ({ id: `remote:${c.loader}:${m.id}`, name: m.name })), loaderNoModel: loaderModelWhy(name, models) };
}

/**
 * The Cluster page's Model host (src/cluster/modelhost.ts): where chat model `want` is on your PCs (Model storage's map)
 * and the PC and drive the cluster should load it from. While this PC stays out, the nodes that could load are the
 * members the loader choice finds nothing against now.
 */
async function modelHostNow(want: string) {
  const c = d.store.peek()?.cluster ?? { on: false, members: [] as string[] };
  const facts = membersFacts(c, d.store.peek()?.remotes ?? []);
  const canLoad = c.out ? facts.filter(f => !loaderWhy(f, facts).length).map(f => f.id) : [];
  return modelHost((await modelMap()).pcs, { want, out: c.out === true, loader: c.out ? c.loader : undefined, canLoad });
}

/** The main chat runner as the jobs see it (the one a step with no model of its own runs on). */
export type ChatSeat = Pick<Pane, 'view' | 'worker' | 'disconnect' | 'busy'>;

/** A move between one PC's drives, as its hello tells it (`id`: that move's own, as its start answer gave it; an older TOMLIN sends none). */
export interface DriveMove { state: string; to: string; got: number; bytes: number; moved: number; now: string; said: string; skipped: { name: string; why: string }[]; id?: string }

export interface JobDeps {
  store: Store;
  /** How fast each model answers, here and on linked PCs (src/speed.ts). */
  speeds: Speeds;
  chat: ChatSeat;
  /** The runner holding chat model `id` (connected or loading), or null (two or more chat models can be loaded). */
  runnerFor: (id: string) => Pane | null;
  /** Whether a runner was started with its model's vision add-on, so it can look at pictures (src/server/panes.ts seesPictures). */
  sees?: (p: Pane) => boolean;
  /** What a runner's model was started with (its context size). */
  runOn: (p: Pane) => RunOptions;
  /** Where a chat model would load (src/runners.ts), or why it cannot, in plain words. */
  place: (id: string) => Place;
  /** Every chat model connected on this PC now. */
  loadedChats: () => string[];
  staff: Staff;
  version: string;
  /** What code this copy is (src/update.ts buildId); '' until it is read at start. */
  build: () => string;
  headers: Record<string, string>;
  json: (res: ServerResponse, status: number, value: unknown) => void;
  body: (req: IncomingMessage, limit?: number) => Promise<Record<string, unknown>>;
  workspaceDir: () => Promise<string>;
  chatList: () => { id: string; name: string; bytes: number; trained?: number | null; memory?: boolean; reading?: { perSecond: number } | null; /** Why a split model with a part missing cannot load ('' or absent: whole). */ incomplete?: string }[];
  /** Starts loading a chat model in the runner `place` picks (returns at once; the runner's state shows progress). */
  connectChat: (id: string, asked: Settings['chat']['asked'], threads: number, main?: boolean, tryRun?: RunOptions, want?: undefined, o?: { ctx?: number }) => Promise<{ ok: true; runner: Pane } | { error: string }>;
  /** How many answers (chat, steps, a linked PC's) use `pane` now: an emergency context raise needs it to be one (src/jobrun/raise.ts). */
  onPane?: (pane: Pane) => number;
  /** How the connected chat model was started. */
  runNow: () => RunOptions;
  runOf: (s: Settings, id: string) => RunOptions;
  /** Memory a model needs with its context, against what is free now. */
  fit: (id: string, run: RunOptions) => { level: 'ok' | 'tight' | 'no'; need: number; free: number; otherOn: boolean };
  /** The single "someone is using the chat model" slot shared with the chat window. */
  /** A job step answers on `pane` (the main runner when none): it stops only what answers on that runner. */
  claim: (ac: AbortController, pane?: Pane) => void;
  release: (ac: AbortController) => void;
  /** True while the chat window or a job step is answering: on this runner when one is named, else anywhere. */
  busy: (pane?: Pane | null) => boolean;
  /** Marks a runner (the main one when none is given) as just used, for the idle unload. */
  touch: (p?: Pane) => void;
  /** This PC's own totals (src/meter.ts), told in the worker's hello with when this copy started. */
  meter: () => { since: string; total: Tally; compute?: ComputeTally };
  startedAt: string;
  /** A linked PC's answer brought its usage back: counted for that PC (under the project it was for). */
  usage: (pc: string, u: Used, model?: string) => void;
  /** The minute's check of a linked PC: did it answer? */
  uptimeMark: (pc: string, ok: boolean) => void;
  /** This PC's usage log rows for one key (a node's "for-<link>": the work it did for that linked PC). */
  ledgerRows: (key: string) => { project: string; tally: Tally; last: string }[];
  /** A linked PC's own log of its work for this PC: the final tally for that PC (src/meter.ts Ledger.takeFrom). */
  usageTake: (pc: string, rows: { project: string; tally: Tally; last?: string }[]) => void;
  /** This PC's memory now, told to a manager PC in the worker's hello (for its memory bar). */
  memory: () => unknown;
  /** Reads this PC's hardware again (Network, Scan for hardware changes): what changed, in words ([] when nothing). */
  rescanHardware?: () => Promise<string[]>;
  /** This PC's processor (name, physical cores, threads), told to a host in the hello for its Cluster page. */
  cpu?: () => { name: string; cores: number; threads: number };
  /** This PC's meters as the sampler last read them (it reads every second anyway): for a paired PC's chat head. */
  stats: () => nodestaff.NodeStats;
  /** The Images pane, for a manager PC asking this one to draw. */
  imagePane: Pane;
  /** Every picture model in the registry, with the styles it is made for and whether it is on this PC. */
  pictureModels: () => brains.PictureModel[];
  /** A model hidden by this PC's owner (Models on this PC, Hide): told to linked PCs so their pick lists leave it out. */
  isHidden?: (id: string) => boolean;
  /**
   * Deletes a model's files from this PC for a linked PC (src/server/thispc.ts deleteModelHere). `proved`: after a move,
   * the file names the move copied and checked: only those may go, and when any other file of the model is here, none do.
   */
  removeModel?: (kind: string, id: string, proved?: string[]) => Promise<{ status: number; body: Record<string, unknown> }>;
  /**
   * The SHA-256 this PC wrote down for a model's files (Hugging Face's, from when it was downloaded), by file name in
   * lower case ({} when none), and the repo it came from ('' when not known): a move holds each file's whole SHA-256, as its check read it, against these before the
   * file it came from is deleted (src/server/backups.ts sumsHere).
   */
  recordedSums?: (kind: 'chat' | 'image', name: string, id: string) => Promise<{ repo: string; sums: Record<string, string> }>;
  /** Why a model of this PC cannot be deleted now (hidden, loaded, kept by Ollama, not here), or '' when it can: asked before a Move copies anything. */
  removeBlock?: (kind: string, id: string) => Promise<string>;
  /** Sets which of this PC's drives new models go to, for a linked admin PC (src/server/modelhome.ts chooseModelsDrive). */
  modelsDrive?: (drive: string) => Promise<{ status: number; body: Record<string, unknown> }>;
  /** Moves one chat model of this PC to another of its drives ({ id, drive }): Model storage, here or from a linked admin PC. */
  toDrive?: (b: Record<string, unknown>) => Promise<{ status: number; body: Record<string, unknown> }>;
  /** The move between this PC's drives now or last, for the hello (null: none). */
  driveMove?: () => DriveMove | null;
  /** This PC's backup drives for the hello, as last read (never waited for long): src/server/backups.ts. */
  backupDrives?: () => Promise<import('./backups.ts').HelloBackupDrive[]>;
  /** The backup doors a linked admin PC calls (src/jobrun/doors/backups.ts): src/server/backups.ts backupsDoor. `peer`: a wire to the PC a backup is copied from. */
  backupsDoor?: (p: string, b: Record<string, unknown>, who: { key: string; name: string }, o: { piece?: Buffer; peer?: () => import('./carry.ts').Wire | string }) => Promise<{ status: number; body: Record<string, unknown> }>;
  /** When a model last answered or drew here (ms), told to linked PCs for Free up space; null when not recorded. */
  usedAt?: (id: string) => number | null;
  /** Whether picture model `id` fits in the memory free now (counting what the picture model loaded frees). */
  /**
   * A model on this PC that reads pictures, for the final check's picture review (src/jobrun/judge.ts); null when this PC
   * has none. Unset: none (a test gives its own).
   */
  lookAt?: () => Promise<PictureLooker | null>;
  pictureFit: (id: string) => 'ok' | 'tight' | 'no';
  /** Whether picture model `id` fits on the graphics card beside the chat models loaded there now. */
  pictureRoom: (id: string) => boolean;
  /** Draws one picture on this PC's connected picture model (nothing is loaded for it), with progress. */
  draw: (o: { prompt: string; mode: string; width?: number; height?: number; forPc: string; quality?: string; seed?: number; negative?: string; refData?: string[] }, progress: (p: unknown) => void, signal: AbortSignal) => Promise<{ png: Buffer; modelName: string; modelPrompt: string; mode: string; seconds: number; note?: string; made?: Made } | { error: string }>;
  /** Swaps the connected picture model for another on this PC (same device and cores); true when it is connected. */
  swapImage: (id: string) => Promise<boolean>;
  /** A hire's system prompt (who they are, the role, the level, the writing tone chosen here), for a paired PC's chat with them. */
  hireSystem: (m: StaffMember) => Promise<string>;
  /** Loads a picture model in the Images pane (returns at once; the pane's state shows progress). */
  connectImage: (id: string) => Promise<boolean>;
  /** Loads a picture model in the Images pane, in place of the one connected (if any), and waits: true once connected. */
  loadImage: (id: string, signal?: AbortSignal) => Promise<boolean>;
  /** True while this PC's Images pane is drawing. */
  imageBusy: () => boolean;
  /** A picture hire's way of working (the words added to every picture), or null. */
  recipeOf: (id: string) => { mode?: string; boost: string } | null;
  /** Told after every job event is written (notifications: src/notify.ts). */
  onEvent?: (jobId: string, e: home.JobEvent) => void;
  /** The team notebook and one per hire (src/memory.ts): their lines go to the front of every job packet. */
  notebooks: memory.Notebooks;
  /** Whether the app lock has a PIN (F7 E3: a node must have one). */
  appLockOn: () => boolean;
  /** The app lock is on and no browser has TOMLIN open. */
  appLocked: () => boolean;
  /** Checks the app lock PIN (wrong tries are counted there). */
  appPinCheck: (pin: unknown) => Promise<{ ok: true } | { status: number; error: string }>;
  /** This PC's app lock PIN typed on a linked PC sending it an update (audit X2), counted per link (src/server/locks.ts); or the host PIN that link gave (`host`). */
  updatePinCheck: (pin: unknown, who: string, forDelete?: boolean | 'power' | 'host' | 'perms', host?: { pin: unknown; link: string | undefined }) => Promise<{ ok: true } | { status: number; error: string }>;
  /** The host PIN doors (src/hostpin.ts): a linked host gives this PC its host PIN, or takes it away. */
  hostPinDoor: (p: string, b: Record<string, unknown>, who: { key: string; link: string; name: string; guest: boolean; at?: string; byKey?: boolean }, pcName: () => string) => Promise<{ status: number; json: Record<string, unknown> }>;
  /** Whether that link (its whole id) gave this PC a host PIN. */
  hostPinHeld: (link: string | undefined) => boolean;
  /** The short id of the host key that link gave this PC, or empty. */
  hostKeyHeld: (link: string | undefined) => string;
  /** This PC's owner took that link's key away here: it is asked this PC's own PIN again before it holds one. */
  hostKeyTaken?: (link: string | undefined) => boolean;
  /** That link may take a host key now with nothing typed: linked minutes ago, or it holds one already (security audit L-1). */
  hostKeyFree?: (who: { hash?: string; at?: string; byKey?: boolean }) => boolean;
  /** This PC's owner takes a host PIN away, by the link's id as the page shows it. */
  hostPinDrop: (id: string, byOwner?: boolean) => Promise<boolean>;
  /** Unloads every model on this PC (F7 E5: the node gives way). */
  /** Unloads every model here; `still` is asked before each one (the node may be started again part-way). */
  unloadAll: (still?: () => boolean) => Promise<void>;
  /**
   * A download a linked main PC asks this node to make itself (/worker/fetch-start, -state, -stop), and this node's
   * downloads list (/worker/dl-queue, -cancel, -again, -clear); src/server/hf.ts fetchHere. `by`: that PC's name.
   */
  fetch: (path: string, b: Record<string, unknown>, by: string) => Promise<{ status: number; json: Record<string, unknown> }>;
  /** The speed finder a linked PC asks for (/worker/tune-*; src/server/finder.ts tuneDoor), and what it says while one runs here. */
  tune?: (action: string, b: Record<string, unknown>, by: string) => Promise<{ status: number; json: Record<string, unknown> }>;
  tuneBusy?: () => string;
  /** The chat model the speed finder is testing here now, or null: it stays counted as loaded for a linked PC while it reloads. */
  finderTesting?: () => string | null;
  /** The model this PC loaded early that nobody has asked since (src/server/panes.ts earlyUnasked), or null. */
  earlyUnasked?: () => string | null;
  /** The model being loaded early now (src/server/panes.ts earlyLoading), or null: not work an update would cut. */
  earlyLoading?: () => string | null;
  /** Max mode (src/maxlend.ts): the RPC server beside this PC's best chat runner, what it lends, its threads; null with none. */
  rpcProgram?: (want?: string) => import('./maxlend.ts').RpcProgram | null;
  /** The llama.cpp builds this PC can lend with ("b12250"), told in its hello so a borrower can check before it loads. */
  rpcBuilds?: () => string[];
  /** Told when a linked PC says "I need to log off for now" (its name). */
  onNodeAway?: (name: string) => void;
  /** Told when someone at a linked PC sends "I need to use this PC, halt all use for N hours" (its name, the hours). */
  onNodeAsk?: (name: string, hours: number) => void;
  /** A guest whose pass expired asks for more (`pc`: the node it is linked to; '' when this PC is that node). */
  onPassAsk?: (pc: string, guest: string) => void;
  /** At once (src/slots.ts): the slots the runner with model `id` was started with (1: as before), and why fewer than asked. */
  slotsOf?: (id: string) => number;
  slotNote?: (id: string) => string;
  /** A4: a new PC asks for a linked PC's backups kept here (the backup name, the new PC's name): the owner is told. */
  onClaim?: (name: string, pc: string) => void;
  /** A PC linked here (its setup code was used, and a new one made); `dropped`: the oldest link it pushed out. */
  /** A PC linked here; `guest`: the label of the guest pass it used (src/guestpass.ts), not the setup code. */
  onLinked?: (name: string, dropped: string, guest?: string) => void;
  /** A3: the app lock's kind when `pin` is also what opens TOMLIN here (the "same as your screen PIN" nudge), else null. */
  sameAsLock?: (pin: string) => Promise<'pin' | 'password' | null | { wait: number }>;
  /** A3: this PC's recovery codes as their hashes (src/recovery.ts), or null when it has none. */
  recoveryHashes?: () => import('./recovery.ts').CodeHash[] | null;
  /** "Start when this PC starts" (src/autostart.ts). */
  autostart: { on: () => Promise<boolean>; set: (on: boolean) => Promise<void> };
  /** Copies between linked PCs (src/carry.ts): this PC's model files, where models and restore points go. */
  carry: CarryDeps;
  /** Updates pushed to nodes (src/update.ts): this copy's folder, whether Start TOMLIN.cmd can start another, the switch. */
  update: UpdateDeps;
  /** Runners sent between linked PCs (src/runnerpush.ts): this PC's runners, its NVIDIA card and driver. */
  runner: RunnerDeps;
}

/** What sending runners between linked PCs needs from the server (src/runnerpush.ts). */
export interface RunnerDeps {
  runtimes: Runtimes;
  /** This PC has an NVIDIA card of its own. */
  nvidia: () => boolean;
  /** Its NVIDIA driver's version, when nvidia-smi gave one. */
  driver: () => string | null;
  /** Why this PC (named `pc` in the words) cannot use the runner build `id` ('' when it can). */
  why: (id: string, pc: string) => string;
  /** True while a model runs (or loads) on that device here. */
  inUse: (device: Device) => boolean;
  /** Every way this PC can run the chat runner safely, best first (src/runnermatch.ts): told in its hello as runner.can. */
  options?: () => import('./runnermatch.ts').Option[];
  /** How this PC's first-run runner test stands (src/runnercheck.ts checkWord), told in its hello. */
  check?: () => 'none' | 'due' | 'passed' | 'failed' | 'skipped';
}

/** What a paired PC said in its last hello: what it has loaded and what it can do. */
/** What copies between linked PCs need from the server: model files and folders, and backups (src/carry.ts). */
export interface CarryDeps {
  /** A chat model's files, every part; null when it is not here or a part of it is missing (never part 1 alone). */
  chatFiles: (id: string) => carry.FileRef[] | null;
  /** A split chat model with parts missing here: its name and those part numbers; null when whole. */
  chatMissing?: (id: string) => { name: string; missing: number[] } | null;
  /**
   * A chat model's file paths as last listed (its first part and the parts its name says it has), without a look at the
   * disk: for the hello, which a big load from the same disk held up when it read the folder for every model.
   */
  chatPaths?: (id: string) => string[] | null;
  /** Every whole copy of a chat model's first file in the drive folders, as last listed (src/models.ts copiesOf): for Model storage. */
  chatCopies?: (id: string) => string[];
  chatDir: string;
  /** The folder in RAM a model streamed here is kept in (src/memmodels.ts); null: this PC has none. */
  memDir?: () => string | null;
  chatHas: (name: string) => boolean;
  pictureFiles: (id: string) => carry.FileRef[] | null;
  pictureDest: (id: string) => { name: string; path: string; bytes: number; have: boolean; sha256?: string }[] | null;
  /** As pictureDest, for a picture model streamed into memory (src/picmemory.ts); with the three that follow. */
  pictureMemDest?: (id: string) => { name: string; path: string; bytes: number; have: boolean; sha256?: string }[] | null;
  onPictureHeld?: (id: string, names: string[]) => void;
  onPictureDrive?: (id: string) => void;
  freeMemory?: () => boolean;
  /** A downloaded video model's files (all of them, each whole) by its id; null when it is not all here. */
  videoFiles: (id: string) => carry.FileRef[] | null;
  /** Where each file of video model `id` goes here (models/video), as pictureDest. */
  videoDest: (id: string) => { name: string; path: string; bytes: number; have: boolean; sha256?: string }[] | null;
  /** Restore points kept on this PC for linked PCs. */
  keptRoot: string;
  /** This PC's own backups folder. */
  backupsDir: string;
  /** Makes a backup of this PC's data now; gives its file name. forOtherPc: to keep on a linked PC, without keys. */
  makeBackup: (label: string, o?: { forOtherPc?: boolean }) => Promise<string>;
  /** A model came in from a linked PC (copied, or sent here): the model lists are read again. */
  onInstalled: () => void;
}

/** What updates pushed to nodes need from the server (src/update.ts). */
export interface UpdateDeps {
  /** This copy's app folder. */
  root: string;
  /** Started by Start TOMLIN.cmd (TOMLIN_LOOP), which can start the new copy. */
  restarts: boolean;
  /** The new copy is whole in `dir`: point "start with Windows" at it, name it in next-copy.txt, end so it starts. */
  switchTo: (dir: string) => Promise<void>;
}

export interface Hello {
  name: string;
  model: string | null;
  ctx: number;
  version: string;
  /** What code that PC runs (src/update.ts buildId): '' from an older TOMLIN, which is then judged by its version alone. */
  build: string;
  memory: unknown;
  /** It runs from a Bootable USB stick (Linux): updated by minting the stick again, not by an update sent from here. */
  usb?: boolean;
  /** How it started (src/pclog.ts bootOfHello): from TOMLIN 2.4 on; an older one says nothing of it. */
  boot?: import('./pclog.ts').BootMode;
  /** What this worker understands: 'turns' (a whole chat), 'draw' (pictures). An older worker sends none. */
  can: string[];
  image: { model: string | null; name: string | null; styles: string[]; swaps: boolean; coverage: ReturnType<typeof brains.styleCoverage> } | null;
  /** The models that PC lets linked PCs use (ticked there): this PC's hires can run on them (an older PC sends none). */
  models: nodestaff.SharedModel[];
  /** The video models downloaded there (ids); absent from a TOMLIN before 2.1.34, which does not say which it has. */
  videos?: string[];
  /** Set while someone at that PC pressed "I need to use the pc": when they pressed it. */
  away: string | null;
  /** When that halt ends by itself (its hours, extended or not), while it is on; null with no end, or from a TOMLIN before 2.4.3. */
  awayUntil?: string | null;
  /** "I need to use this PC, halt all use for N hours", sent from that PC's lock screen and not answered yet (2.0.44 on). */
  ask: { hours: number; at: string } | null;
  /** What that PC lets linked PCs do there (copy shared models, keep restore points, send models); null from one before 2.0.32. */
  allow: carry.Allow | null;
  /**
   * It takes an unencrypted Max mode or Cluster stream when the host asks (true from every TOMLIN since 26 Nov 2026; an
   * older one says its owner's own tick there, false from one older still). Read by the host's all-or-nothing rule.
   */
  plainLinks?: boolean;
  /** The most characters of a whole chat it takes in one request (src/brains.ts chatCharsFor); 0 from a TOMLIN before 2.1.9 (it takes 230,000). */
  chatChars?: number;
  /** Started by Start TOMLIN.cmd, so it can start a newer copy by itself (2.0.33 on). */
  restarts: boolean;
  /** When its TOMLIN started, and how long the PC has been on (seconds); null from one before 2.0.39. */
  up: { since: string; pc: number } | null;
  /** Everything its chat models did, since it started counting (2.0.39 on). */
  meter: { since: string; total: Tally; compute?: ComputeTally } | null;
  /** When the TOMLIN it runs was put there (updated from a linked PC, or unzipped/installed); null before 2.0.44. */
  installed: string | null;
  /** The disk that keeps other PCs' backups there: its size and what is free (bytes); null before 2.0.47. */
  disk: { total: number; free: number } | null;
  /** Every drive there with its free space (the My PC window's "Free space" line); empty before 2.0.89. */
  drives: { drive: string; label: string; total: number; free: number }[];
  /** The drive its models folder is on ("D:"), where a model sent there is written; '' from an older TOMLIN. */
  modelsDrive: string;
  /** The drive each of its models is on ("chat:<id>" -> "D:"); absent from a TOMLIN before 2.2.66. */
  modelDrives?: Record<string, string>;
  /** The other drives that hold a whole copy of a model too ("chat:<id>" -> ["E:"]); absent from an older TOMLIN. */
  modelCopyDrives?: Record<string, string[]>;
  /** Files set aside in its models folder after a send failed its check (<name>.failed); absent from an older TOMLIN. */
  failed?: import('./failedcopies.ts').FailedFile[];
  /** Its move between its own drives now or last (Model storage shows how far and why a file stayed); absent before 2.2.71. */
  driveMove?: DriveMove | null;
  /** Its drives with a torrents folder, and its models kept for seeding there ("chat:<id>"); absent before 2.2.67. */
  torrentDrives?: string[];
  seeding?: string[];
  /** Its backup drives (Model storage, Backups), each with what it holds; absent from an older TOMLIN, which cannot back up to its drives from here. */
  backupDrives?: import('./backups.ts').HelloBackupDrive[];
  /** The room on the disk that holds its models folder, on any system (null: not known, or an older TOMLIN). */
  modelsRoom?: { total: number; free: number } | null;
  /** The room in the memory folder it keeps streamed models in (src/memmodels.ts); null: it has none, or an older TOMLIN. */
  memModels?: { total: number; free: number } | null;
  /** A Bootable USB stick: what it keeps over a power-off, as its start script found it (src/memlog.ts KEPT_AS); absent from an older TOMLIN or another PC. */
  kept?: 'live' | 'file' | 'none';
  /** A Bootable USB stick's Melody on startup and whether this PC may switch it there (src/melodyswitch.ts); absent from an older TOMLIN, another PC, or to a PC that is not its admin. */
  melody?: import('./melodyswitch.ts').MelodyHello;
  /** The PC it lends its card or RAM to now (Max mode, a cluster); null: none, or an older TOMLIN. */
  lentTo?: string | null;
  /** A chat model it is loading now, with how long so far and how long expected (src/loadline.ts); null: none, or an older TOMLIN. */
  loading?: import('./loadline.ts').Loading | null;
  /** An app's compute job running there now (src/compute.ts); null: none, or an older TOMLIN. */
  computing?: { job: string; threads: number } | null;
  /** The threads an app's CPU job may use there, by its owner's "CPU threads apps may use"; null from an older TOMLIN. */
  computeThreads?: number | null;
  /** Its graphics card as Dawn saw it (src/gpu.ts); absent or null from an older TOMLIN. */
  gpu?: GpuProbe | null;
  gpuComputing?: { job: string } | null;
  /** Its processor: name, physical cores and threads; null from an older TOMLIN (or to a guest). */
  cpu?: { name: string; cores: number; threads: number } | null;
  /** A Backups only PC lends no model (`models` is empty); what it said it holds is kept here, for "where else is this model" only. */
  held?: nodestaff.SharedModel[];
  /** Its NVIDIA card, driver and CUDA runner, and its last chat start (2.0.56 on); null from an older TOMLIN. */
  runner: RunnerHello | null;
  /** How fast it reads model weights on its card and in its RAM (Max mode's speed test, src/speedtest.ts); null from an older TOMLIN or before its test. */
  speed?: import('./speedtest.ts').HelloSpeed | null;
  /** This PC is a guest there: its pass's name and end (null: no end). Absent: an admin link. */
  guest?: { label: string; expires: string | null; caps?: { answer: number; prompt: number; web?: boolean; tools?: boolean } } | null;
  /** Its line (src/nodeline.ts): how many run and wait there now (2.0.97 guest passes on). */
  line?: { running: number; waiting: number } | null;
  /** Its switch "clock outdate sync [auto]" and whether it can set its clock (src/clocksync.ts); null from an older TOMLIN or a guest link. */
  clock?: import('./clocksync.ts').ClockHello | null;
  /** Requests from guests whose pass, made here, expired there: waiting for an answer from this PC. */
  passAsks?: { id: string; name: string; expired: string; text: string; at: string }[];
  /** Which PCs it would borrow from for a big model, and the adapter this PC reached it on (src/cluster/loader.ts); null from an older TOMLIN or a guest link. */
  cluster?: ClusterHello | null;
  /** Its home-network addresses, as it says them (for a PC introduced to it, src/peerlink.ts); none from an older TOMLIN or a guest link. */
  addrs?: string[];
  /** It holds this PC's host PIN (src/hostpin.ts); false from one that does not, or from an older TOMLIN. */
  hostPin?: boolean;
  /** How its last loan of its card or RAM to this PC ended (src/loanend.ts); null: none did; absent from an older TOMLIN. */
  loanEnded?: import('./loanend.ts').LoanEnded | null;
  /** The short id of the host key it holds from this PC (empty for none or a typed PIN, src/hostpin.ts). */
  hostKey?: string;
}

/** Something that answers: the local chat model, or a worker PC's. */
export interface Brain {
  label: string;
  ctx: number;
  /** A model on this PC: its id now (null when none is connected). Not set for a linked PC's model. */
  model?: () => string | null;
  ask: (system: string, user: string, maxTokens: number, onText: (t: string) => void, signal: AbortSignal, opts?: AskOpts) => Promise<string>;
  /**
   * A whole conversation (system line first). `plain`: a Default hire's, asked with the model's own settings (engine.ts
   * plainStyle). `think`: Think was chosen; the working so far goes to `onThought`.
   */
  chat: (turns: ChatTurn[], maxTokens: number, onText: (t: string) => void, signal: AbortSignal, opts?: AskOpts) => Promise<string>;
  /**
   * What the model worked out before its last answer, when it thought first (null otherwise, or a linked PC is older).
   * `stopped`: why the working was stopped before the answer (engine.ts ThoughtStop).
   */
  thought?: { text: string; seconds: number; stopped?: ThoughtStop } | null;
  /** Words written before its tool calls in the last answer (engine.ts Streamed.drafts); null when none, or a linked PC is older. */
  drafts?: string[] | null;
  /** How fast the last answer was written and its prompt read (null when the model did not say, or a linked PC is older). */
  last?: { write: number; tokens: number; read?: number; readTokens?: number; /** Every round summed (a node newer than 2.2.40 says; src/speedline.ts). */ rounds?: RoundsSummary; /** What the runner was sent, without the person's messages (src/sentlast.ts). */ sent?: SentRecord } | null;
  /** What a linked PC's last answer looked like as it reached this PC (src/delivery.ts); not set for a model here. */
  delivery?: DeliveryRead | null;
  /** The last answer stopped at its length limit, so Continue can carry it on (a linked PC says so from 2.0.43). */
  cut?: boolean;
  /** What the last answer searched for and read on the web there (Web on, a linked PC from 2.0.58); null for none. */
  tools?: ToolUse[] | null;
  /** Tools were offered and that PC's model cannot call them (a linked PC from 2.0.82): why, in words. */
  toolsOff?: string;
}

/** The brain that answers for a hire, and where it is. */
export interface HireBrain {
  brain: Brain;
  ref: string;
  /** 'this PC' or the paired PC's name. */
  pc: string;
  /** The model's name as that PC knows it. */
  model: string;
  here: boolean;
  /** The runner it answers in, when it is a model on this PC (two or more chat models can be loaded). */
  pane?: Pane;
  /** Set when the preferred brain could not answer and another one did. */
  note: string;
  /** A backup smaller than the hire's own model answered: an intern, drafts only. */
  intern: boolean;
}

export interface StepResult extends jobs.Result {
  raw: string;
  checks: CheckResult[];
  /** What failed and could not be fixed by the retries (syntax checks, no file in the agreed form). */
  problems: string[];
  /** The plain cross-file check, as the files would be after saving. */
  warnings: string[];
  /** A web page read for the step looked like orders for an AI (src/promptscan.ts webGuard): said, and never saved unseen. */
  risky?: string;
  exists: Record<string, boolean>;
  /** Each step file's fingerprint when the step read it: saving is refused when the file has changed since. */
  base?: Record<string, string>;
  tries: number;
  worker: string;
  review?: { ok: boolean | null; problems: string[]; text: string };
  /** What the step's model searched for and read on the web (Web on for the job). */
  web?: ToolUse[];
}

export function createJobs(deps: JobDeps) {
  useDeps(deps);
  startNode();
  startLinks();
  startClockHost();
  startStickRelink();
  startPassSync();
  startPeerSync();
  startProjectBackups();
  startKeptAsks();
  return { getRoutes, postRoutes, startShare, clusterView: clusterNow, loadJob, homeJobs, runQueued, planQueued, listJobs, unplanned, strongestHire, projectInfo: async (id: string) => { const c = await projectCards(id); return 'error' in c ? null : { name: c.name, goal: c.goal, folder: c.folder }; }, changeJob: change, actionBusy, laneOfRef, nextLane: async (id: string, skip = -1) => { const job = await loadJob(id); if (job) return nextLane(job, skip); const c = await projectCards(id); return 'error' in c ? null : planLane(c.team); }, shareView, remoteStatus, linkCount, hireBrain, brainForRef, widenFar, backupChoices, pictureDrawer, drawOn, lastHello, sharedName, nodeStats, nodeLog, hello, linkedUse, impactOf, nodeView, computeThreadsHere, computeThreadsView, goAway, askHost, extendAway, pcAsks, applyShare, canGrow, canKeep, canThink, canTools, canWeb, lostOf, owedNow, owedTaken, syncUsage, lastSaid: (id: string) => lastSaid.get(id) ?? null, servingNow: () => [...serving.values()], shareOn: () => shareState.on, claimsWaiting, resendCodes, updatingTo, updateWaiting, freeStreamLeft };
}

// ---- Routes ----

/** A request as a jobs route sees it (src/server.ts hands it the whole Ask). */
type JobAsk = { req?: IncomingMessage; res: ServerResponse; url: URL; b: Record<string, unknown> };
/**
 * An ask that may send this PC's admin key to a linked PC: marked when it came from a program on this PC rather than
 * TOMLIN's own page (no Origin header), so the key is not sent for it while this PC has no app lock (src/jobrun/hostpins.ts).
 */
const keyAsk = (a: JobAsk) => {
  if (!a.req?.headers.origin) notFromPage(a.b);
  return a;
};

/** GET routes by path. src/server.ts joins them with every other area's, and a path two areas answer stops the start. */
const getRoutes: Record<string, (a: JobAsk) => Promise<unknown>> = {
  // The projects saved on Home and not planned yet come too: a chat can be put in one (Chats, Tools).
  // `more`: how many older jobs are not in `jobs` (the newest 30 are), so a list can say so.
  '/api/jobs': async ({ res }) => { const { jobs, more } = await listJobsAndMore(); d.json(res, 200, { jobs, more, unplanned: await unplanned() }); },
  '/api/jobs/get': async ({ res, url }) => {
    const job = await loadJob(url.searchParams.get('id'));
    return void (job ? d.json(res, 200, { ...(await jobView(job)), waiting: await loadWaiting(job.id) }) : d.json(res, 404, { error: 'There is no such job in this workspace.' }));
  },
  '/api/jobs/setup': async ({ res }) => void (d.json(res, 200, await setup())),
  '/api/remotes': async ({ res }) => void (d.json(res, 200, { remotes: await remoteStatus() })),
  // known=1: the linked PCs as each said last, at once (Hire staff draws that first, then asks for the full list).
  '/api/network': async ({ res, url }) => void (d.json(res, 200, await network(url.searchParams.get('known') === '1'))),
  // Every PC's drives with their jobs, and the Model store and Backups pools (src/jobrun/storage.ts).
  '/api/network/storage': async ({ res }) => void (d.json(res, 200, await storageView())),
  '/api/storage/map': async ({ res }) => void (d.json(res, 200, await modelMap())),
  '/api/cluster/model-host': async ({ res, url }) => void (d.json(res, 200, await modelHostNow(url.searchParams.get('model') ?? ''))),
  // Every PC's downloads list (src/jobrun/downloads.ts).
  '/api/network/downloads': async ({ res }) => void (d.json(res, 200, await downloadsView())),
  '/api/network/transfers': async ({ res }) => void (d.json(res, 200, { transfers: transfers.view() })),
  '/api/network/backups': async ({ res, url }) => void (reply(res, await keptOn(url.searchParams.get('pc')))),
  '/api/network/projects': async ({ res, url }) => void (reply(res, await projectsOn(url.searchParams.get('pc')))),
  '/api/network/owner': async ({ res, url }) => void (reply(res, await ownerOn(url.searchParams.get('pc')))),
  '/api/network/claim': async ({ res, url }) => void (reply(res, await claimStateOn(url.searchParams.get('pc')))),
  // The node's own checklist (the link helper, 2.0.64): its connection, how its address was set, its router, network
  // type, firewall, other security programs, VPNs; and which address to type on the main PC.
  '/api/share/reach': async ({ res }) => {
    const [adapters, facts] = await Promise.all([netfacts.readAdapters(), firewall.read(shareState.port, process.execPath)]);
    const judged = facts ? firewall.judge(facts, shareState.port, process.execPath) : null;
    const known = adapters ?? lanList().map(n => ({ alias: n.via, address: n.address, prefix: 24, dhcp: null, gateway: null, gatewayAnswers: null }));
    const report = linkhelp.nodeChecklist({ on: shareState.on, listening: shareListening(), port: shareState.port, adapters: known, firewall: judged, others: facts?.others ?? [] });
    return void (d.json(res, 200, { ...report, fix: judged && !judged.ok ? judged.fix : '', run: judged && !judged.ok ? judged.run : '', port: shareState.port }));
  },
  // This PC's Windows settings for a node on its own (This PC, Check): read, never changed (src/nodewin.ts).
  '/api/share/windows': async ({ res }) => {
    const facts = await nodewin.read();
    return void (d.json(res, 200, facts ? { steps: nodewin.judge(facts) } : { unknown: true }));
  },
  '/api/share/firewall': async ({ res }) => {
    const facts = await firewall.read(shareState.port, process.execPath);
    return void (d.json(res, 200, facts ? { ...firewall.judge(facts, shareState.port, process.execPath), port: shareState.port } : { unknown: true, port: shareState.port }));
  },
  '/api/home/pcs': async ({ res, url }) => void (d.json(res, 200, { cluster: clusterNow(), pcs: (await remoteStatus()).map(r => ({ id: r.id, name: r.name, url: r.url, model: r.ok ? r.model : null, awayUntil: r.ok && r.away ? r.awayUntil ?? null : null, awaySince: r.ok && r.away ? r.away : null, picture: r.ok ? r.image?.name ?? null : null, speed: r.ok && r.model ? d.speeds.get(speedKeys.pcKey(r.id, r.model)) : null, ...pcMemory(r), backupsOnly: r.backupsOnly === true, inCluster: r.inCluster, heldByCluster: r.heldByCluster, disk: r.ok ? r.disk ?? null : null, outdated: r.ok && r.update ? { version: r.version, mine: r.update.mine, other: r.update.other } : null, newer: r.ok && r.pull && !r.pull.why ? { version: r.version, build: r.build ?? '', mine: r.pull.mine, other: r.pull.other } : null, updating: updatingTo(r.id), ...home.pcLook(r), ...(r.ok && r.loadWord ? { word: r.loadWord } : {}), ...pcComputer(r), ...pcTwin(r), ...(r.role === 'guest' ? { guest: true, expires: r.expires ?? null, passEnded: !r.ok && 'passEnd' in r && !!r.passEnd } : {}) })) })),
};

/** POST routes by path, joined the same way. */
const postRoutes: Record<string, (a: JobAsk) => Promise<unknown>> = {
  // Every model answer under these counts for the project (src/meter.ts).
  '/api/jobs/plan': async ({ res, b }) => { await inScope({ project: jobs.validId(b.project) ? b.project : '' }, () => plan(res, b)); },
  '/api/jobs/step': async ({ res, b }) => { await inScope({ project: jobs.validId(b.id) ? b.id : '' }, () => step(res, b)); },
  '/api/jobs/run': async ({ res, b }) => { await inScope({ project: jobs.validId(b.id) ? b.id : '' }, () => runRest(res, b)); },
  '/api/jobs/review': async ({ res, b }) => { await inScope({ project: jobs.validId(b.id) ? b.id : '' }, () => review(res, b)); },
  '/api/jobs/final': async ({ res, b }) => { await inScope({ project: jobs.validId(b.id) ? b.id : '' }, () => finalReview(res, b)); },
  '/api/jobs/change': async ({ res, b }) => { reply(res, await change(b)); },
  '/api/jobs/test': async ({ res, b }) => { reply(res, await tests(b)); },
  '/api/remotes': async ({ res, b }) => { reply(res, await remotes(b)); },
  '/api/share': async ({ res, b }) => { reply(res, await setShare(b)); },
  '/api/share/projects-out': async ({ res, b }) => { reply(res, await projectsCopy(b)); },
  '/api/network/projects': async ({ res, b }) => { reply(res, await projectsTo(b)); },
  '/api/network/projects-back': async ({ res, b }) => { reply(res, await projectsBack(b)); },
  '/api/network/copy': async ({ res, b }) => { reply(res, await copyFrom(b)); },
  // { from, to, kind, model, action?: 'start' | 'state' | 'stop' }: a model copied straight from one linked PC to another
  // (Move staff, when their model is on a linked PC and not on this one; src/jobrun/peersync.ts copyOrder).
  '/api/network/peer-copy': async ({ res, b }) => { reply(res, await peerHooks.copy(b)); },
  '/api/storage/models-drive': async ({ res, b }) => { reply(res, await modelsDriveHere(b)); },
  '/api/storage/torrent-folder': async ({ res, b }) => { reply(res, await torrentFolderOn(b)); },
  '/api/storage/move-on': async ({ res, b }) => { reply(res, await moveOnPc(b)); },
  '/api/storage/going': async ({ res, b }) => { reply(res, goingAdd(b)); },
  '/api/storage/queue': async ({ res, b }) => { reply(res, await queueAsk(b)); },
  '/api/network/send': async ({ res, b }) => { reply(res, await sendTo(b)); },
  // { pc, kind, model }: sent to a linked PC, checked there byte for byte, and only then removed from this PC.
  '/api/network/move': async ({ res, b }) => { reply(res, await moveTo(b)); },
  // { pc?: 'here' | a linked PC's id, models: [{ kind, id }] }: where else each model is held.
  '/api/network/copies': async ({ res, b }) => { reply(res, await copiesOn(b)); },
  '/api/network/fetch': async ({ res, b }) => { reply(res, await fetchOn(b)); },
  // { pc, model, only?: 'state' }: that PC loads one of its chat models now, or says how the load stands.
  '/api/network/load': async ({ res, b }) => { reply(res, await loadOn(b)); },
  '/api/network/backup': async ({ res, b }) => { reply(res, await backupTo(b)); },
  '/api/network/bring': async ({ res, b }) => { reply(res, await bringBack(b)); },
  '/api/network/owner': async ({ res, b }) => { reply(res, await ownerSetOn(b)); },
  '/api/network/claim': async ({ res, b }) => { reply(res, await claimOn(b)); },
  '/api/network/update': async a => { const { res, b } = keyAsk(a); reply(res, await updatePc(b)); },
  // Update once it's done (src/updatebusy.ts): the ask waits on this PC until nothing is in progress there; and its Stop.
  '/api/network/update-later': async a => { const { res, b } = keyAsk(a); reply(res, await updateLater(b)); },
  '/api/network/update-later-stop': async ({ res, b }) => { reply(res, updateLaterStop(b)); },
  '/api/network/pull': async ({ res, b }) => { reply(res, await pullFrom(b)); },
  '/api/network/runner': async ({ res, b }) => { reply(res, await runnerTo(b)); },
  '/api/network/runner-remove': async ({ res, b }) => { reply(res, await runnerOff(b)); },
  '/api/network/run-set': async ({ res, b }) => { reply(res, await runSetOn(b)); },
  // A hire's chat settings when their model runs on a linked PC: that PC's figures, and a context saved there.
  '/api/network/far-settings': async ({ res, b }) => { reply(res, await farSettings(b)); },
  '/api/network/ctx-set': async ({ res, b }) => { reply(res, await ctxSetOn(b)); },
  '/api/network/tune': async ({ res, b }) => { reply(res, await tuneOn(b)); },
  '/api/network/model-remove': async a => { const { res, b } = keyAsk(a); reply(res, await removeModelOn(b)); },
  // { pc, name, nodePin? }: a <name>.failed file set aside on that PC after a send failed its check (Model storage).
  '/api/network/failed-remove': async a => { const { res, b } = keyAsk(a); reply(res, await removeFailedOn(b)); },
  '/api/network/power-off': async a => { const { res, b } = keyAsk(a); reply(res, await powerOffOn(b)); },
  // { pc, on, nodePin? }: a linked Bootable USB stick's Melody on startup, from its next start (src/jobrun/melodyhost.ts).
  '/api/network/melody-set': async a => { const { res, b } = keyAsk(a); reply(res, await melodySetOn(b)); },
  // { pc }: sets that linked PC's clock to this PC's time (its card's button; src/jobrun/clockhost.ts).
  '/api/network/clock-set': async ({ res, b }) => { reply(res, await clockSetOn(b)); },
  // {pc, action: 'check' | 'install'}: Linux updates for a Bootable USB stick, through this PC (src/linuxupdate.ts).
  '/api/network/linux': async ({ res, b }) => { reply(res, await linuxOn(b)); },
  // { pc }: a Bootable USB stick's drives, for installing TOMLIN onto one (src/jobrun/drivehost.ts, src/driveinstall.ts).
  '/api/network/drive-list': async a => { const { res, b } = keyAsk(a); reply(res, await driveListOn(b)); },
  // {pc, path, serial, word}: TOMLIN installed onto that drive of a Bootable USB stick's PC, wiping it; word must be eraseall (src/jobrun/drivehost.ts).
  '/api/network/drive-install': async a => { const { res, b } = keyAsk(a); reply(res, await driveInstallOn(b)); },
  // { pc }: a linked Linux node's NVIDIA card, driver and CUDA, and the fix when one helps there (src/nvfix.ts).
  '/api/network/gpu-check': async ({ res, b }) => { reply(res, await gpuCheckOn(b)); },
  // { pc, agree: true }: NVIDIA's driver put in on that node by its root helper, after the page's warning (src/jobrun/nvfixhost.ts).
  '/api/network/gpu-fix': async a => { const { res, b } = keyAsk(a); reply(res, await gpuFixOn(b)); },
  // { pc, action: state | start | stop, gb?, passes? }: a linked Linux node's RAM test and its kernel's memory errors (src/jobrun/ramhost.ts).
  '/api/network/ram-test': async ({ res, b }) => { reply(res, await ramTestOn(b)); },
  '/api/network/perm-set': async a => { const { res, b } = keyAsk(a); reply(res, await permSetOn(b)); },
  // { action: view | set | check | give | off }: the host PIN, one PIN for the linked PCs (src/jobrun/hostpins.ts).
  '/api/network/host-pin': async a => { const { res, b } = keyAsk(a); reply(res, await hostPinOn(b)); },
  '/api/network/free': async ({ res, b }) => { reply(res, await freeOn(b)); },
  // { pc, drive, jobs }: a drive's jobs here or on a linked PC; { pool, mode }: Spread or Mirror (src/jobrun/storage.ts).
  '/api/network/drive-jobs': async ({ res, b }) => { reply(res, await driveJobsOn(b)); },
  '/api/network/models-where': async ({ res, b }) => { reply(res, await modelsWhereOn(b)); },
  '/api/network/pool': async ({ res, b }) => { reply(res, await poolModeOn(b)); },
  // Network, Scan for hardware changes: this PC's processor, RAM and cards read again, then each linked PC's (src/jobrun/hwscan.ts).
  // { pc }: only that linked PC (its own window's Scan).
  '/api/network/hardware-scan': async ({ res, b }) => { reply(res, await hardwareScan(typeof b.pc === 'string' ? b.pc : '')); },
  // { pc, id, act }: Cancel, Download again or Clear on a PC's downloads list; { repo, rev, name, bytes }: into the Model store.
  '/api/network/download-line': async ({ res, b }) => { reply(res, await downloadLineOn(b)); },
  '/api/network/store-get': async ({ res, b }) => { reply(res, await storeGetOn(b)); },
  // { pc, model? }: a larger context for a linked PC's model, for the web (src/webctx.ts); what happened, in words.
  '/api/network/web-context': async ({ res, b }) => { reply(res, { status: 200, body: (await widenFar(brains.remoteRef(String(b.pc ?? ''), typeof b.model === 'string' ? b.model : null))) ?? { note: 'Nothing to change: the context there is large enough, or that PC or model is not there.' } }); },
  '/api/network/stop': async ({ res, b }) => { d.json(res, 200, { stopped: transfers.stop(String(b.id ?? '')) }); },
};

const reply = (res: ServerResponse, r: { status: number; body: unknown }) => d.json(res, r.status, r.body);

/**
 * The computer's own name (Windows') a linked PC said in its hello (kept from the last one while it is off), so two PCs
 * that both call themselves "Worker PC" are told apart. '' from an older TOMLIN, which does not say it.
 */
function pcComputer(r: { id: string; ok: boolean; memory?: unknown }): { computer: string } {
  const said = (m: unknown) => (m && typeof m === 'object' ? (m as { computer?: unknown }).computer : undefined);
  return { computer: brains.cleanComputer(said(r.ok ? r.memory : null) ?? said(lastHello(r.id)?.memory)) || brains.cleanComputer(d.store.peek()?.remotes.find(x => x.id === r.id)?.computer) };
}

/**
 * The linked PC that answers now at this one's address or network card, when this one is the other system of that box
 * (src/jobrun/links.ts sameBoxOff): the pages fold it into that PC's row (public/lib/pcwords.js foldTwins; UI walk P1-1).
 */
export const pcTwin = (r: object): { twinOf?: string } => ('sameBoxId' in r && typeof r.sameBoxId === 'string' && r.sameBoxId ? { twinOf: r.sameBoxId } : {});

/** A linked PC's total RAM and graphics-card memory, as it said in its last answer: null when it is off, VRAM 0 when it has no card of its own. */
function pcMemory(r: { ok: boolean; memory?: unknown }): { ram: number | null; vram: number | null; ramUsed: number | null } {
  const m = r.ok ? (r.memory as { ram?: { total?: unknown; used?: unknown }; gpu?: { total?: unknown } | null } | null | undefined) : null;
  const ram = typeof m?.ram?.total === 'number' ? m.ram.total : null;
  // RAM in use now (its card shows a (!) when it is nearly full, src/calc.ts RAM_FULL).
  const ramUsed = ram !== null && typeof m?.ram?.used === 'number' ? m.ram.used : null;
  return { ram, vram: ram === null ? null : typeof m?.gpu?.total === 'number' ? m.gpu.total : 0, ramUsed };
}

export type { Step };
