// The jobs, the linking of PCs and this PC's worker door (src/jobrun.ts), given the server's parts.
import { askText } from '../share.ts';
import { log } from '../log.ts';
import { runnerTesting } from '../faults.ts';
import { readdirSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { toneOf } from '../persona.ts';
import { staffSystem } from '../staff.ts';
import { createJobs } from '../jobrun.ts';
import * as keep from '../keep.ts';
import * as carry from '../carry.ts';
import { pinWhy } from '../runtimes.ts';
import { BUILD, GB, HOME, ROOT, SECURITY_HEADERS, restartInto, STARTED_AT, VERSION, body, chatModels, hidden, lastUsed, byModel, byStaff, hardware, rescanHardware, json, ledger, meter, notebooks, notifier, runtimes, sampler, speeds, staff, startupOf, store, uptime, workspaceDir, backupsHome } from './core.ts';
import { scope } from '../meter.ts';
import { appLock, appLockOn, appPinCheck, hostPinDoor, hostPinDrop, hostKeyFree, hostKeyHeld, hostKeyTaken, hostPinHeld, recoveryHashes, sameAsLock, updatePinCheck, whenCodesChange } from './locks.ts';
import { chat, chatCardBytes, chatList, chatFit, chatPlace, connectChat, images, loadShapes, main, pictureMemory, rpcBuilds, rpcProgram, runOf, runOn, runnerAsked, runnerFor, earlyUnasked, earlyLoading, runnerOptions, runnerUsed, runners, seesPictures } from './panes.ts';
import { visionPathFor } from '../capabilities.ts';
import { dataUrlOf, noVisionWords } from '../askpics.ts';
import * as panesSlots from './panes.ts';
import * as picmemory from '../picmemory.ts';
import { checkBusy, checkState, checkTesting, checkTuneDoor, unsafeWhy } from './runnercheck.ts';
import { answeringBusy, answersOn, stepAnswers, stopOn } from './answering.ts';
import { holdPreload } from '../preload.ts';
import { drawForPc, loadImage, pictureModels, swapImage } from './pictures.ts';
import { tellJob } from './notices.ts';
import { cpuHere, memoryNow } from './thispc.ts';
import { fetchHere } from './hf.ts';
import { videoRegistry } from './videomodels.ts';
import { videoReceiveDest, videoSendFiles } from '../videomodels.ts';
import { finderBusy, finderTesting, tuneDoor } from './finder.ts';
import { SPEED_FILE, benchBeside, ramPass, runFor, useSpeedTest, type BenchModel, type Figures } from '../speedtest.ts';
import { modelShape, quantFamily, wordBytes } from '../gguf.ts';
import { shareState } from '../jobrun/node.ts';
import { lentTo } from '../jobrun/maxnode.ts';
import { maxPcs } from '../jobrun/maxhost.ts';

// The move between this PC's drives, for the hello: modelhome.ts is loaded later (it imports from here), so it is asked once it is in.
let driveMoveNow: () => import('../modelhome.ts').MoveState | null = () => null;
void import('./modelhome.ts').then(m => { driveMoveNow = m.moveNow; }).catch(() => undefined);

// ---- Jobs (src/jobrun.ts) ----

/** Made by startJobs once every part of the server is in place; unset until then. */
export let jobRoutes: ReturnType<typeof createJobs>;

export function startJobs(): void {
  jobRoutes = createJobs({
    store,
    speeds,
    notebooks,
    chat,
    staff,
    version: VERSION,
    build: () => BUILD,
    headers: SECURITY_HEADERS,
    json,
    body,
    workspaceDir,
    chatList,
    connectChat,
    runnerFor,
    sees: seesPictures,
    runOn,
    place: chatPlace,
    loadedChats: () => runners.filter(p => p.view.state === 'connected' && p.view.model).map(p => p.view.model!),
    runNow: () => runOn(main()),
    runOf,
    fit: (id, run) => chatFit(id, run),
    claim: (ac, pane) => {
      const p = pane ?? main();
      // One slot: the answer there makes way, as always. A runner started with more (At once, src/slots.ts): beside it.
      if ((panesSlots.runnerSlots.get(p) ?? 1) <= 1) stopOn(p);
      stepAnswers.set(ac, p);
    },
    release: ac => {
      stepAnswers.delete(ac);
    },
    busy: pane => answeringBusy(pane),
    onPane: pane => answersOn(pane),
    touch: p => {
      runnerUsed.set(p ?? main(), Date.now());
      runnerAsked.add(p ?? main());
    },
    memory: () => memoryNow(),
    rescanHardware: () => rescanHardware(),
    cpu: () => cpuHere(),
    meter: () => meter.view(),
    startedAt: STARTED_AT,
    // A linked PC's answer for work here: counted for that PC, under the project it was for (src/meter.ts).
    usage: (pc, u, model) => {
      ledger.add(pc, scope.getStore()?.project ?? '', u);
      byStaff.add(scope.getStore()?.staff, u);
      if (model) byModel.add(pc, model, u);
    },
    uptimeMark: (pc, ok) => uptime.mark(pc, ok),
    ledgerRows: key => ledger.forPc(key),
    usageTake: (pc, rows) => ledger.takeFrom(pc, rows),
    stats: () => {
      const h = sampler.latest;
      return { at: h.at, cpu: h.cpu.percent, ram: h.ram, gpu: h.gpu ? { name: h.gpu.name, busy: h.gpu.busy, used: h.gpu.used, total: h.gpu.total, shared: h.gpu.shared } : null };
    },
    imagePane: images.pane,
    pictureModels,
    isHidden: id => hidden.has(id),
    removeModel: async (kind, id, proved) => (await import('./thispc.ts')).deleteModelHere(kind, id, proved),
    removeBlock: async (kind, id) => (await import('./thispc.ts')).removeBlock(kind, id),
    recordedSums: async (kind, name, id) => (await import('./backups.ts')).recordedHere(kind, name, id),
    modelsDrive: async drive => (await import('./modelhome.ts')).chooseModelsDrive(drive),
    toDrive: async b => (await import('./modelhome.ts')).moveToDrive(b),
    backupDrives: async () => (await import('./backups.ts')).helloDrives(),
    backupsDoor: async (p, b, who, o) => (await import('./backups.ts')).backupsDoor(p, b, who, o),
    driveMove: () => driveMoveNow(),
    usedAt: id => lastUsed.get(id),
    // The final check's picture review (src/jobrun/judge.ts): a chat model loaded here with its vision add-on first, else
    // one on this PC with its mmproj file beside it, loaded when it is asked. A linked PC's model is never used: the link
    // carries text only.
    lookAt: async () => {
      const seeing = runners.find(p => seesPictures(p) && !!p.view.model);
      const id = seeing?.view.model ?? chatList().map(m => m.id).find(x => {
        const path = x.startsWith('ollama:') ? null : chatModels.path(x);
        return !!path && !!visionPathFor(path);
      }) ?? null;
      if (!id) return null;
      const label = seeing?.view.modelName || chatList().find(m => m.id === id)?.name || id;
      return {
        label,
        ask: async (system, user, picture, stage, signal) => {
          const got = await jobRoutes.brainForRef(id, 'the picture check', 'under Settings, Models', stage, signal);
          const pane = got.pane ?? runnerFor(id);
          if (!pane || !seesPictures(pane)) throw new Error(noVisionWords(label, true));
          return got.brain.ask(system, user, 400, () => undefined, signal, { pictures: [{ text: user, url: dataUrlOf(picture) }] });
        },
      };
    },
    pictureFit: id => images.list().find(m => m.id === id)?.fit.level ?? 'ok',
    pictureRoom: id => images.cardRoom(id, chatCardBytes()),
    draw: drawForPc,
    swapImage,
    loadImage,
    imageBusy: () => images.busy(),
    connectImage: async id => {
      const a = (await store.settings()).image;
      return !('error' in (await images.connect(id, a.asked, a.threads)));
    },
    hireSystem: async m => staffSystem(m, toneOf(m.tone ?? (await store.settings()).tone).prompt),
    recipeOf: id => images.recipe?.(id) ?? null,
    onEvent: (id, e) => void tellJob(id, e),
    appLockOn,
    appLocked: () => appLockOn() && !appLock.isOpen(),
    appPinCheck,
    updatePinCheck,
    hostPinDoor,
    hostPinHeld,
    hostKeyHeld,
    hostKeyTaken,
    hostKeyFree,
    hostPinDrop,
    unloadAll: async (still = () => true) => {
      for (const p of [...runners]) if (still() && (p.view.state === 'connected' || p.view.state === 'loading')) await p.disconnect();
      if (still() && (images.pane.view.state === 'connected' || images.pane.view.state === 'loading')) await images.pane.disconnect();
    },
    onNodeAway: name => {
      // Logged as it arrives (2.4.2): the lock screen's "Send now" and "I need to use the pc" both come this way.
      log.info('node', `"${name}": I need to log off for now. Its work goes to other PCs; what runs there now has a minute to finish.`);
      void notifier.tell('stuck', `${name}: I need to log off for now. Its work goes to other PCs.`, 'nodes:').catch(() => undefined);
    },
    slotsOf: id => panesSlots.slotsOf(id),
    slotNote: id => panesSlots.slotNotes.get(id) ?? '',
    onPassAsk: (pc, guest) => void notifier.tell('question', `"${guest}" asks for more time with its guest pass${pc ? ` on "${pc}"` : ''}. Answer it on the Network page (Guest passes).`, 'nodes:').catch(() => undefined),
    onNodeAsk: (name, hours) => {
      // Logged as it arrives, so both PCs' logs show the request (its sending is logged on that PC).
      log.info('node', `"${name}": ${askText(hours)}. It stops hosting by itself within a minute; Log out on Home ends it at once.`);
      void notifier.tell('stuck', `${name}: ${askText(hours)}. Answer it on Home.`, 'nodes:').catch(() => undefined);
    },
    onClaim: (name, pc) => void notifier.tell('question', `${name} wants their backups on a new PC (${pc}). Allow or Don't allow it on the Network page.`, 'nodes:').catch(() => undefined),
    onLinked: (name, dropped, guest) => void notifier.tell('question', guest
      ? `"${name}" linked to this PC with the guest pass "${guest}". To stop it, remove the pass on the Network page (Guest passes).${dropped ? ` Its oldest link with that pass, "${dropped}", was removed (3 at most).` : ''}`
      : `"${name}" linked to this PC. Not you? Remove it on the Network page (PCs linked to this one). The setup code is a new one now.${dropped ? ` The oldest link, "${dropped}", was removed (10 at most).` : ''}`, 'nodes:').catch(() => undefined),
    sameAsLock,
    recoveryHashes,
    autostart: startupOf,
    fetch: fetchHere,
    // Test now (one model on one runner, the crash notice): loaded when first asked, so the faults module stays out of this one's imports.
    tune: (action, b, by) => (action.startsWith('runner-test-') ? import('./faults.ts').then(m => m.testTuneDoor(action.slice('runner-test-'.length), b, by)) : action.startsWith('runner-check-') ? checkTuneDoor(action.slice('runner-check-'.length), by) : tuneDoor(action, b, by)),
    tuneBusy: () => finderBusy() || checkBusy() || runnerTesting.busy(),
    finderTesting: () => finderTesting() ?? checkTesting(),
    earlyUnasked: () => earlyUnasked(),
    earlyLoading: () => earlyLoading(),
    rpcProgram,
    rpcBuilds,
    carry: {
      // A chat model's files: its first part and every part beside it. Ollama keeps its own (named by Ollama): not sent.
      // A split model with a part missing gives none (never part 1 alone): chatMissing says which parts.
      chatFiles: id => {
        const path = id.startsWith('ollama:') ? null : chatModels.path(id);
        if (!path) return null;
        const dir = dirname(path);
        let names: string[] = [];
        try {
          names = readdirSync(dir);
        } catch {
          return null;
        }
        try {
          return carry.wholeParts(basename(path), names)?.map(name => ({ name, path: join(dir, name), bytes: statSync(join(dir, name)).size })) ?? null;
        } catch {
          return null;
        }
      },
      chatMissing: id => {
        const path = id.startsWith('ollama:') ? null : chatModels.path(id);
        if (!path) return null;
        let names: string[] = [];
        try {
          names = readdirSync(dirname(path));
        } catch {
          return null;
        }
        const missing = carry.missingParts(basename(path), names);
        return missing.length ? { name: basename(path).replace(/-\d{5}-of-\d{5}\.gguf$/i, ''), missing } : null;
      },
      chatPaths: id => {
        const path = id.startsWith('ollama:') ? null : chatModels.path(id);
        return path ? carry.partPaths(path) : null;
      },
      chatCopies: id => chatModels.copiesOf(id),
      // Read each time: the folder models are kept in can be changed while TOMLIN runs (src/server/modelhome.ts).
      get chatDir() { return chatModels.own; },
      memDir: () => chatModels.memory,
      chatHas: name => chatModels.has(name),
      pictureFiles: id => {
        const m = images.registry.get(id);
        if (!m || m.kind !== 'image' || !images.registry.installed(m)) return null;
        return m.files.map(f => ({ name: images.registry.fileName(f), path: images.registry.filePath(m, f), bytes: f.bytes }));
      },
      pictureDest: id => {
        const m = images.registry.get(id);
        if (!m || m.kind !== 'image') return null;
        return m.files.map(f => {
          // A file this PC holds already (another picture model shares it, or it is in another folder TOMLIN reads) is
          // named where it is, so a copy skips it (Q2: 12.4 GB were sent for 7.1 GB new); one not here goes in the
          // models folder.
          const at = images.registry.filePath(m, f, false);
          let have = false;
          try {
            have = statSync(at).size === f.bytes;
          } catch {
            // not here
          }
          return { name: images.registry.fileName(f), path: have ? at : images.registry.ownPath(m, f), bytes: f.bytes, have, sha256: f.sha256 };
        });
      },
      // A picture model streamed into memory: a file whole on a drive stays there (it wins), the others go to the memory folder.
      pictureMemDest: id => (chatModels.memory ? picmemory.memDest(images.registry, chatModels.memory, id) : null),
      onPictureHeld: (id, names) => { if (chatModels.memory) picmemory.record(chatModels.memory, id, names); },
      onPictureDrive: id => picmemory.forget(chatModels.memory, id),
      freeMemory: () => pictureMemory.makeRoom(),
      // A video model: all its files from the video Registry, placed in models/video as that Registry expects them.
      videoFiles: id => videoSendFiles(videoRegistry(), id),
      videoDest: id => videoReceiveDest(videoRegistry(), id, path => {
        try {
          return statSync(path).size;
        } catch {
          return -1;
        }
      }),
      // Read each time it is used: the folder can be changed while the app runs (src/server/backuphome.ts).
      get keptRoot() { return backupsHome.dir(); },
      backupsDir: HOME.backups,
      makeBackup: (label, o) => keep.backup(HOME, label, o),
      onInstalled: () => {
        // A picture or video model sent here is seen whole at once (their sizes are otherwise kept a while).
        images.registry.forget();
        videoRegistry().forget();
        void loadShapes().catch(() => undefined);
      },
    },
    update: {
      root: ROOT,
      restarts: process.env.TOMLIN_LOOP === '1',
      switchTo: restartInto,
    },
    runner: {
      runtimes,
      nvidia: () => hardware.gpus.some(g => g.vendor === 'nvidia' && !g.integrated),
      driver: () => hardware.nvidiaDriver ?? null,
      why: (id, pc) => pinWhy(runtimes.pins[id], hardware.gpus, hardware.nvidiaDriver ?? null, pc, Object.values(runtimes.pins)) || unsafeWhy(id, pc),
      options: runnerOptions,
      check: () => checkState().word,
      // A model running (or loading) on that device holds its runner's files open.
      inUse: device => [...runners, images.pane].some(p => p.view.device === device && (p.view.state === 'connected' || p.view.state === 'loading')),
    },
  });
  // A3: a new set of recovery codes, or one used, goes on (as hashes) to the PCs that keep this PC's backup name.
  whenCodesChange(() => void jobRoutes.resendCodes().catch(() => undefined));
  startSpeedTest();
}

/** What the speed test reads of each chat model file (its kind, bytes read a word), kept by path and size: read once. */
const benchFacts = new Map<string, BenchModel>();
async function benchModel(path: string, bytes: number, moe: boolean): Promise<BenchModel> {
  const key = `${path}|${bytes}`;
  const had = benchFacts.get(key);
  if (had) return had;
  const kind = await quantFamily(path);
  // What a word reads: the chosen experts only, and one row of the token table (src/gguf.ts wordBytes).
  const shape = moe ? await modelShape(path) : null;
  if (moe && !(shape?.experts && shape.expertsUsed)) return remember(key, { path, bytes, kind, read: 0 });
  const read = (await wordBytes(path, moe ? { experts: shape!.experts, used: shape!.expertsUsed! } : null)) ?? 0;
  return remember(key, { path, bytes, kind, read });
}
const remember = (key: string, m: BenchModel): BenchModel => (benchFacts.set(key, m), m);

/** Max mode's speed test (src/speedtest.ts): this PC's model work per kind of quantisation, for the layer split by speed. */
function startSpeedTest(): void {
  const cardName = () => hardware.gpus.find(g => !g.integrated)?.name ?? '';
  void useSpeedTest({
    read: () => store.readJson<Figures | null>(SPEED_FILE, null),
    write: f => store.writeJson(SPEED_FILE, f),
    busy: () => {
      const to = lentTo();
      if (to) return `lending to "${to}" now`;
      // A model loaded early that nobody has asked since is let go for the test (and Load early holds until the next chat):
      // with Load early on, a model was always loaded, and the test waited all day (26 Dec 2026, every 30 minutes).
      const early = earlyUnasked();
      const loaded = [...runners, images.pane].filter(p => p.view.state === 'connected' || p.view.state === 'loading');
      if (early && loaded.length === 1 && loaded[0] === runnerFor(early) && !answeringBusy(loaded[0] as Parameters<typeof answeringBusy>[0])) {
        holdPreload();
        void loaded[0].disconnect().catch(() => undefined);
        return 'the model loaded early is being let go first';
      }
      if (loaded.length) return 'a model is loaded here';
      if (finderBusy() || checkBusy() || runnerTesting.busy()) return 'a runner test is going';
      return '';
    },
    // Another program keeping the processor busy spoils the reading too (L35).
    // `last`, not `latest`: the processor reading stays at most 10 s old while nothing asks, and this wakes no costly readings.
    cpuPercent: () => sampler.last?.cpu?.percent ?? null,
    // It lends to the cluster here, or borrows from a linked PC that does.
    wanted: () => shareState.allow?.lend === true || maxPcs().length > 0,
    hw: () => ({ cpu: hardware.cpuName, cardName: cardName() }),
    models: async () => {
      const out: BenchModel[] = [];
      for (const m of chatList()) {
        const path = m.id.startsWith('ollama:') ? null : chatModels.path(m.id);
        // Only files a test could run (16 GB at most): the others are not read.
        if (path && m.bytes <= 16 * GB) out.push(await benchModel(path, m.bytes, m.moe));
      }
      return out;
    },
    deps: models => {
      const prog = rpcProgram();
      const gpu = sampler.latest.gpu;
      return {
        bench: benchBeside(prog?.exe),
        models,
        card: !!prog && prog.device !== 'cpu' && !!cardName(),
        cardFree: gpu && gpu.total ? Math.max(0, gpu.total - gpu.used) : 0,
        cpu: hardware.cpuName,
        cardName: cardName(),
        run: (exe, args) => runFor(exe, args),
        pass: () => ramPass(),
      };
    },
  }).catch(() => undefined);
}
