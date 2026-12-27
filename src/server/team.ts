// The staff: the roster, Home, waking someone, speed tests and auditions.
import { backupAsk, everyWords } from '../backupask.ts';
import { readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import type { Asked } from '../worker.ts';
import { log, notSaved } from '../log.ts';
import { exists } from './disk.ts';
import { askText } from '../share.ts';
import { join } from 'node:path';
import { streamChat, type ChatTurn } from '../engine.ts';
import * as brains from '../brains.ts';
import { stickView } from '../stickmodel.ts';
import sharp from 'sharp';
import { nickname } from '../nicknames.ts';
import { LEVEL_CHOICES, LEVELS, ROLES, IMAGE_TIERS, levelOfSize, paramsB, sizeB, modelsOf, modelLeft, nowModel, staffSystem, rolePreview, hasRoleText, cleanAnswer, levelOfHire, roleOf, drawAsChange, isPlain, makesVideo, workKind, matchModel, matchImageModel, runChecks, type Audition, type StaffMember } from '../staff.ts';
import { staffState as homeState, activityOf, awardBehind, awardPeriods, bookAfter, buy, cleanAwards, cleanBook, doingOf, DOING_WORDS, ENERGY_SECONDS, energyLive, purseOf, roomsOf, SHOP, shopView, undoAward, winnerOf, type Award } from '../home.ts';
import { DamagedFile, markMended, readData, updateData, writeAtomic } from '../atomic.ts';
import * as mute from '../mute.ts';
import * as nodestaff from '../nodestaff.ts';
import * as memory from '../memory.ts';
import { hereKey, pcKey, quantOf, TEST_PROMPT, TEST_TOKENS, type ModelInfo, type Sample, type Snap, type Summary as SpeedSummary } from '../speed.ts';
import { onShow, sameFiles } from '../models.ts';
import { HOME, HOST_ON, type Routes, chatModels, byStaff, chats, chats as chatStore, faultWords, hardware, hidden, json, mutes, notifier, pcProfiles, publicSettings, shortName, speeds, withQuant, staff, staffId, store } from './core.ts';
import { gbShort as gb } from '../bytes.ts';
import { shownName } from '../pcprofile.ts';
import { toolGroupOf, chat, chatList, chatLetGo, chatPlace, chatPlaceWith, connectChat, images, lastUsed, main, runOf, runnerFor, runners } from './panes.ts';
import { answerPhases, answeringBusy, endAnswer, lastWorked, reserve, stopChats, takeChat } from './answering.ts';
import { answeringNow, hireModelOf, offHost, setWho, whoList } from './people.ts';
import { fileStem, hireModelShort, sameFileHere } from '../hiremodel.ts';
import { jobRoutes } from './jobs.ts';
import { resetRoleDefault, rolesView, saveRoleDefault } from '../roles.ts';

/** Whether any hire of this PC still uses this model (first choice, fallback, or a backup picked in a chat). */
const usedByHire = (ref: string): boolean => staff.list().some(m => m.model === ref || m.fallback === ref || m.cover?.ref === ref);

/**
 * A picture model an artist left, when no other hire draws with it (modelLeft): on a linked PC that PC is asked to let
 * it go; here it is unloaded when it is not drawing, so it does not hold the card until a restart.
 */
async function pictureLeft(left: string | null, who: string): Promise<void> {
  if (!left) return;
  if (left.startsWith('remote:')) return void letGoOn(left, 'image', usedByHire).catch(() => undefined);
  // Loaded here for a linked PC's artist too: that PC's use keeps it, and it drops by itself after.
  if (images.pane.view.model !== left || images.pane.view.state !== 'connected' || images.busy() || jobRoutes.linkedUse().some(x => x.kind === 'image' && x.id === left)) return;
  console.log(`Unloading ${left}: ${who} no longer draws with it and nobody else does.`);
  await images.pane.disconnect();
}
import { freeOn, letGoOn, loadOn } from '../jobrun/copies.ts';
import { MAX_RUNNERS } from '../runners.ts';
import { replyLine, replyWaiting, runsOf } from '../helpers.ts';
import * as day from '../startday.ts';
import { officeFeed } from './notices.ts';
import { queueHome } from './queue.ts';
import { agentHome } from './agents.ts';
import { staffUsage } from './costs.ts';
import { memoryNow } from './thispc.ts';
import { chatNeed, memOfReport, moveWontFit, pictureFactsOf, pictureFit, picturePcOf, ramFit, withMeasured } from '../calc.ts';
import { cardHere, videoList } from './videomodels.ts';
import { VIDEO_MODELS, shortVideoName, videoModel, videoState } from '../videomodels.ts';
import { drawingFor } from './queue.ts';
import { drawingStaff } from './pictures.ts';
import { sampleStyles } from '../styles.ts';
import { helloRecordFor, type HelloRecord, type RecordView } from '../speedrecords.ts';
import { keepRecord, recordNow } from './speedrecs.ts';
import { holdSpeedTest, stopSpeedTest } from '../speedstop.ts';

// ---- Staff ----

/** The roster for the page: each hire with every installed chat model laid against their level (suggestion, never a limit). */
async function staffView(o: { known?: boolean } = {}) {
  const models = chatList();
  // Read once: each read checks every picture model's files on disk (once per artist, 99 staff took 0.7 s).
  const pictures = images.list();
  const done = staff.auditions();
  const s = await store.settings();
  // Each paired PC as a brain (asked now, a few seconds at most; `known`: as each said last, at once, for Hire staff's
  // first drawing): the chat models it lets linked PCs use, by name (they load there when asked); and what it has
  // loaded, for an older PC, a PC that shares none, or a hire already on it.
  const pcs = s.remotes.length ? await jobRoutes.remoteStatus({ known: o.known }) : [];
  const inUse = (ref: string) => staff.list().some(m => m.model === ref || m.fallback === ref);
  // The same model file found twice (TOMLIN's folder and the other folder): offered once; a hire on one sees theirs.
  const twins = sameFiles(chatModels.list(), ids => ids.find(inUse));
  // A split model with a part missing says so in its name: it cannot be loaded (src/models.ts incompleteWords).
  const marked = (name: string, x: { incomplete?: string }) => (x.incomplete ? `${name}, not complete` : name);
  // Two linked PCs with one name ("Worker PC") are told apart (src/brains.ts pcLabels).
  const labels = brains.pcLabels(s.remotes);
  // A chat hire on a USB stick that holds models in RAM: where their model lives there (src/stickmodel.ts), and the
  // stick's RAM line. None on any other PC (a node installed onto its own drive keeps its models on that drive).
  const stickFor = (m: StaffMember) => {
    const b = brains.parseRef(m.model);
    if (b.kind !== 'remote' || !b.model) return null;
    const here = models.find(x => brains.sameModel(x.name, b.model!.replace(/\.gguf$/i, '')));
    return stickView(m, b.pc, labels[b.pc] ?? s.remotes.find(r => r.id === b.pc)?.name ?? 'that PC', jobRoutes.lastHello(b.pc), here?.bytes ?? 0);
  };
  const pcBrains = (image: boolean) => pcs.flatMap(r => {
    // A "Backups only" PC takes no staff: it is not offered at all.
    if (r.backupsOnly || r.heldByCluster) return [];
    const loaded = r.ok ? (image ? r.image?.name ?? null : r.model ?? null) : null;
    const now = !r.ok ? 'off now' : image && !r.can?.includes('draw') ? 'its TOMLIN is too old to draw for this PC' : loaded ? `now ${shortName(loaded)}${image && r.image?.styles.length ? `, draws ${r.image.styles.join(', ')}` : ''}` : 'nothing loaded now';
    const old = { id: `remote:${r.id}`, name: `On "${labels[r.id] ?? r.name}": the model it has loaded (${now})`, ok: !!loaded, nick: loaded ? nickname(loaded) : '', audition: null as ReturnType<typeof summary>, hidden: false, label: loaded ? shortName(loaded) : 'The model it has loaded', bytes: 0, loaded: !!loaded, busy: false };
    // While it is off, the list it sent last (kept), so a hire on one of them still shows by name. Chat models for chat
    // hires, picture models for artists (an older node shares chat models only).
    const shared = ((r.ok ? r.models : s.remotes.find(x => x.id === r.id)?.models) ?? []).filter(x => (x.kind === 'image') === image);
    const busyWord = image ? ' (drawing now)' : ' (answering now)';
    // Each with its quant and variant (four Qwen 4 files on one PC are told apart: src/shortnames.ts withQuant).
    const shown = shared.map(x => withQuant(x.name) || x.name);
    const named = shared.map((x, i) => ({ id: brains.remoteRef(r.id, x.id), name: `${shown[i]} on "${labels[r.id] ?? r.name}"${!r.ok ? ' (off now)' : x.busy ? busyWord : x.loaded ? ' (loaded there)' : ' (loads there when asked)'}`, ok: r.ok, nick: nickname(x.name), audition: null as ReturnType<typeof summary>, hidden: x.hidden === true, label: shown[i], bytes: x.bytes || 0, loaded: r.ok && !!x.loaded, busy: r.ok && !!x.busy, memory: r.ok && x.memory === true, force: x.force === true }));
    return [...named, ...(!named.length || inUse(old.id) ? [old] : [])];
  });
  const usage = Object.fromEntries(await Promise.all(staff.list().map(async m => [m.id, await staffUsage(m.id)] as const)));
  // For the Hire staff window: each PC's memory, and each model's PC, size, the memory it needs, whether it fits there,
  // and the level its size suggests (the level picker starts there; it can be changed).
  const mem = memoryNow();
  const memOf = memOfReport;
  const pcMem = new Map(pcs.map(r => [r.id, memOf(r.ok ? r.memory : null)]));
  /** Whether a model needing `need` bytes fits a linked PC: on its card, else in its RAM (3 GB kept for Windows); null = not known. */
  const fitThere = (pc: string, need: number) => {
    const m = pcMem.get(pc);
    return m ? ramFit(need, m) : null;
  };
  const here = memOf(mem);
  const chatLevel = (name: string, bytes: number) => (bytes || paramsB(name) !== null ? levelOfSize(sizeB(name, bytes)).id : null);
  const imageLevel = (bytes: number) => (bytes ? LEVELS.find(l => bytes / 2 ** 30 <= IMAGE_TIERS[l.id].maxGB)?.id ?? null : null);
  /**
   * A Videographer's choices on one PC ('' = this PC): every video model in the list with the fits guide for that PC's
   * card (Fits, Tight fit, Not enough memory). On this PC, `here` says whether it is downloaded; a linked PC does not
   * say which video models it has yet, so its choices are the list with its card's fit (`here` null).
   */
  // Whether a linked PC has video model `id`, as its hello says (null: a TOMLIN before 2.1.34, which does not say).
  const videosThere = (pc: string, id: string): boolean | null => {
    const v = jobRoutes.lastHello(pc)?.videos;
    return v ? v.includes(id) : null;
  };
  const videoChoices = (pc: string) => {
    const mem = pc ? pcMem.get(pc) : null;
    const card = pc ? (mem?.vram ? Math.round((mem.vram / 2 ** 30) * 10) / 10 : mem?.ram ? 0 : null) : cardHere();
    const where = pc ? `"${labels[pc] ?? pcs.find(r => r.id === pc)?.name ?? 'that PC'}"` : 'this PC';
    return videoList(card, where).map(x => ({ id: pc ? brains.remoteRef(pc, x.id) : x.id, name: x.name, nick: '', hidden: false, pc, label: x.short, bytes: x.bytes, need: x.vramGB * 2 ** 30, fit: x.fit === 'Not enough memory' ? 'no' : x.fit === 'Tight fit' ? 'tight' : 'ok', ramFit: x.fit === 'Not enough memory' ? 'no' : 'ok', videoFit: x.fit, fitLine: x.fitLine, here: pc ? videosThere(pc, x.id) : x.installed, loaded: false, busy: false, level: null }));
  };
  /**
   * How a picture model fits a PC's graphics card and RAM (src/calc.ts pictureFit): on its card, tight, or drawing on
   * the processor with about how long a picture takes. '' = this PC (its biggest card); a linked PC by all the card
   * memory it reports. null when the model is not in the registry or the PC's memory is not known.
   */
  const tookHere = await images.gallery.secondsHere().catch(() => new Map<string, number>());
  const pictureFitOn = (pc: string, id: string, bytes: number) => {
    const reg = images.registry.get(id);
    const facts = reg?.kind === 'image' ? pictureFactsOf(reg, bytes || images.registry.bytes(reg)) : null;
    const m = pc ? pcMem.get(pc) : picturePcOf(hardware);
    const fit = facts && m ? pictureFit(facts, m, pc ? `"${labels[pc] ?? pcs.find(r => r.id === pc)?.name ?? 'that PC'}"` : 'this PC') : null;
    // This PC: the time its pictures really took, when it has drawn with that model.
    return pc ? fit : withMeasured(fit, tookHere.get(id));
  };
  const remoteChoice = (image: boolean) => (b: ReturnType<typeof pcBrains>[number]) => {
    const r = brains.parseRef(b.id);
    const pc = r.kind === 'remote' ? r.pc : '';
    const need = image ? b.bytes : b.bytes ? Math.round(chatNeed(b.bytes)) : 0;
    const model = r.kind === 'remote' ? r.model : '';
    const reg = image && model ? images.registry.get(model) : undefined;
    // A picture model on a linked PC: its fit on that PC's card, and its licence (the same registry entry as here).
    const extra = image ? { cardFit: model ? pictureFitOn(pc, model, b.bytes) : null, licence: reg?.licence ?? '', nonCommercial: !!reg?.nonCommercial } : {};
    return { id: b.id, name: b.name, nick: b.nick, ok: b.ok, hidden: b.hidden, pc, label: b.label, bytes: b.bytes, need, fit: fitThere(pc, need), ramFit: fitThere(pc, need), loaded: b.loaded, busy: b.busy, level: image ? imageLevel(b.bytes) : chatLevel(b.label, b.bytes), ...(!image && 'force' in b && b.force ? { force: true as const } : {}), ...extra };
  };
  // This PC's chat models, each with its quant and variant (src/shortnames.ts withQuant).
  const hereShown = new Map(models.map(x => [x.id, withQuant(x.name) || x.name]));
  return {
    sharing: jobRoutes.shareView().on,
    pcs: pcs.map(r => ({ id: r.id, name: r.name, label: labels[r.id] ?? r.name, ok: r.ok, away: r.ok && !!r.away, asking: !r.ok && 'asking' in r && r.asking === true, ...pcMem.get(r.id)! })),
    // The PCs as each said last, not asked now: the page asks again for the full list (public/hire.js).
    known: o.known === true,
    here,
    roles: ROLES.map(({ id, name, hint, examples, kind }) => ({ id, name, hint, examples, kind: kind ?? 'chat', ...(hasRoleText(id) ? { text: true } : {}) })),
    levels: LEVEL_CHOICES.map(({ id, name, size, suggest }) => ({ id, name, size, suggest, imageSuggest: IMAGE_TIERS[id].suggest, imageSize: IMAGE_TIERS[id].size })),
    connected: chat.view.state === 'connected' ? chat.view.model : null,
    // For Hire staff (public/hire.js): every model a new hire can start on, with the short name the name box offers (src/nicknames.ts).
    hireChoices: {
      chat: [...models.filter(x => onShow(x.id, twins)).map(x => ({ id: x.id, name: marked(hereShown.get(x.id) ?? x.name, x), nick: nickname(x.name), hidden: hidden.has(x.id), pc: '', label: hereShown.get(x.id) ?? x.name, bytes: x.bytes, need: Math.round(chatNeed(x.bytes)), fit: x.fit.level, ramFit: ramFit(Math.round(chatNeed(x.bytes)), here), loaded: runnerFor(x.id)?.view.state === 'connected', busy: false, level: chatLevel(x.name, x.bytes), toolGroup: toolGroupOf(x.id), ...(runOf(s, x.id).force ? { force: true as const } : {}) })), ...pcBrains(false).map(remoteChoice(false))],
      video: [...videoChoices(''), ...pcs.filter(r => !r.backupsOnly && !r.heldByCluster).flatMap(r => videoChoices(r.id))],
      // Every picture model in the list, as the video list is: one not downloaded says so and cannot be picked (Get it).
      image: [...pictures.map(x => ({ id: x.id, name: x.name, nick: nickname(x.name), hidden: hidden.has(x.id), pc: '', label: x.name, bytes: x.bytes, need: x.bytes, fit: x.fit.level, ramFit: ramFit(x.bytes, here), loaded: images.pane.view.model === x.id && images.pane.view.state === 'connected', busy: false, level: imageLevel(x.bytes), here: x.installed, licence: x.licence ?? '', nonCommercial: x.nonCommercial, cardFit: pictureFitOn('', x.id, x.bytes) })), ...pcBrains(true).map(remoteChoice(true))],
    },
    connectedAll: runners.filter(p => p.view.state === 'connected').map(p => p.view.model),
    connectedImage: images.pane.view.state === 'connected' ? images.pane.view.model : null,
    staff: staff.list().map(m => makesVideo(m.role)
      ? {
        ...m,
        kind: 'video',
        use: hireModelOf(m),
        // Every video model in the list, with the fits guide for this PC's card; one not downloaded says so.
        models: videoList().map(x => ({ id: x.id, name: x.name, bytes: x.bytes, installed: x.installed, hidden: false, unit: 'GB', against: 'any', sizeB: Math.round((x.bytes / 2 ** 30) * 10) / 10, moe: false, rank: 2, videoFit: x.fit, fitLine: x.fitLine, fit: x.fit === 'Not enough memory' ? 'no' : x.fit === 'Tight fit' ? 'tight' : 'ok', audition: null })),
        // The video models on each linked PC, with that PC's fit (it does not say which it has yet).
        pcBrains: pcs.filter(r => !r.backupsOnly && !r.heldByCluster).flatMap(r => videoChoices(r.id)).map(c => ({ id: c.id, name: `${c.label} on "${labels[c.pc] ?? c.pc}" · ${c.videoFit ?? 'card not known'}`, ok: true, hidden: false, audition: null, videoFit: c.videoFit })),
      }
      : roleOf(m.role).kind
      ? {
        ...m,
        kind: 'image',
        use: hireModelOf(m),
        // The linked PC they draw on, by the name every screen gives it (F4: the artist list said "a linked PC" for all).
        ...(() => {
          const b = brains.parseRef(m.model);
          return b.kind === 'remote' ? { pcName: labels[b.pc] ?? s.remotes.find(r => r.id === b.pc)?.name ?? 'a linked PC' } : {};
        })(),
        pcBrains: pcBrains(true),
        // The same styles as the style tiles in the Images window (Auto is "Any: as the words ask").
        styles: sampleStyles().map(st => ({ id: st.id, name: st.name })),
        models: pictures.map(x => ({ id: x.id, name: x.name, bytes: x.bytes, fit: x.fit.level, cardFit: pictureFitOn('', x.id, x.bytes), installed: x.installed, hidden: hidden.has(x.id), unit: 'GB', ...matchImageModel(m, x.bytes), audition: summary(done[roleOf(m.role).id + ':' + x.id]) }))
          .sort((a, b) => Number(b.installed) - Number(a.installed) || b.rank - a.rank || a.bytes - b.bytes),
      }
      : {
        ...m,
        kind: 'chat',
        use: hireModelOf(m),
        pcBrains: pcBrains(false).map(b => ({ ...b, audition: summary(done[`${roleOf(m.role).id}:${b.id}`]) })),
        speed: speedOfRef(nowModel(m) ?? m.model),
        usage: usage[m.id],
        stick: stickFor(m),
        models: models.filter(x => onShow(x.id, twins, [m.model, m.fallback, nowModel(m)])).map(x => ({ id: x.id, name: marked(x.name, x), bytes: x.bytes, fit: x.fit.level, hidden: hidden.has(x.id), toolGroup: toolGroupOf(x.id), unit: 'B', ...matchModel(m, x), audition: summary(done[roleOf(m.role).id + ':' + x.id]) }))
          .sort((a, b) => b.rank - a.rank || a.bytes - b.bytes),
      }),
  };
}
const summary = (a: Audition | undefined) => (a ? { score: a.score, of: a.of, seconds: a.seconds, at: a.at, model: a.model } : null);

/** A hire whose preferred brain is on a paired PC: that PC's state as it last answered (Home asks it every poll). */
function remoteState(ref: string | null | undefined, image: boolean, video = false): { state: 'on' | 'asleep' | 'off' | 'none'; text: string; modelName: string; pc: string; owner?: boolean; busy?: boolean } | null {
  const b = brains.parseRef(ref);
  if (b.kind !== 'remote') return null;
  // A chat model's name keeps its quant (four Qwen 4 files on one PC are told apart); a picture model's is cut short.
  const nm = (n: string) => (image ? shortName(n) : withQuant(n));
  const r = store.peek()?.remotes.find(x => x.id === b.pc);
  if (!r) return { state: 'none', text: 'Its PC is no longer paired', modelName: '', pc: '' };
  // The PC as its card names it, never its own name (src/brains.ts pcShown).
  const pcName = brains.pcShown(r, store.peek()?.remotes ?? []);
  // On a PC this one is a guest on: said where and as what; once the pass ended, kept to read, with the way on.
  if (r.role === 'guest' && r.passEnd) return { state: 'off', text: r.passEnd.state === 'expired' ? `On "${pcName}", guest: the guest pass there ended. Kept to read; ask its host for more time (Settings, Add another PC, Find PCs on my network)` : `On "${pcName}", guest: that PC no longer lets this one in. Kept to read`, modelName: b.model ? nm(jobRoutes.sharedName(r.id, b.model)) : '', pc: `${pcName}, guest` };
  const h = jobRoutes.lastHello(r.id);
  const loaded = image ? h?.image?.name : h?.model;
  if (!h || Date.now() - h.at > 5 * 60_000) return { state: 'off', text: `On "${pcName}": not heard from lately`, modelName: b.model ? nm(jobRoutes.sharedName(r.id, b.model)) : '', pc: pcName };
  // A Videographer's model is no chat or picture model there: its own list says it (a TOMLIN before 2.1.34 does not,
  // and the clip itself finds out), and it loads when a clip is made.
  if (video && b.model) {
    const meta = VIDEO_MODELS.find(x => x.id === b.model);
    const name = meta ? shortVideoName(meta) : b.model;
    if (h.away) return { state: 'off', text: `"${pcName}": its owner is using it for now`, modelName: name, pc: pcName, owner: true };
    if (h.videos && !h.videos.includes(b.model)) return { state: 'none', text: `${name} is not on "${pcName}": send it there (Models, Send to)`, modelName: name, pc: pcName };
    return { state: 'asleep', text: `Asleep: ${name} loads on "${pcName}" when a clip is made`, modelName: name, pc: pcName };
  }
  if (b.model) {
    const name = nm(jobRoutes.sharedName(r.id, b.model));
    const sh = h.models.find(x => x.id === b.model && (x.kind === 'image') === image);
    if (h.away) return { state: 'off', text: `"${pcName}": its owner is using it for now`, modelName: name, pc: pcName, owner: true };
    if (!sh) return { state: 'none', text: `${name} is no longer on "${pcName}"`, modelName: name, pc: pcName };
    if (sh.busy) return { state: 'on', text: `${name} on "${pcName}" is ${image ? 'drawing' : 'answering'} for someone else now: yours waits for it`, modelName: name, pc: pcName, busy: true };
    const as = r.role === 'guest' ? ', guest' : '';
    return sh.loaded ? { state: 'on', text: `On, on "${pcName}"${as}`, modelName: name, pc: `${pcName}${as}` } : { state: 'asleep', text: `Asleep: ${name} loads on "${pcName}"${as} when asked`, modelName: name, pc: `${pcName}${as}` };
  }
  return loaded ? { state: 'on', text: `On, on "${pcName}"`, modelName: nm(loaded), pc: pcName } : { state: 'asleep', text: `Asleep: "${pcName}" has no model loaded`, modelName: '', pc: pcName };
}

/** A summary with the model's speed record on the PC the hire works on (src/speedrecords.ts) beside it. */
type SpeedWithRecord = (SpeedSummary & { record?: RecordView | HelloRecord | null }) | { expect: null; where: string; record: RecordView | HelloRecord } | null;
const withRecord = (s: SpeedSummary | null, record: RecordView | HelloRecord | null, where = 'this PC'): SpeedWithRecord => (s ? { ...s, record } : record ? { expect: null, where, record } : null);

/** The speed figures for a chat brain ref: a model here, a linked PC's loaded model, or (none) the model connected here. */
function speedOfRef(ref: string | null | undefined): SpeedWithRecord {
  const b = brains.parseRef(ref ?? '');
  if (b.kind === 'here') return withRecord(speeds.get(hereKey(b.id)), recordNow(b.id));
  if (b.kind === 'remote') {
    const model = b.model ? jobRoutes.sharedName(b.pc, b.model) : jobRoutes.lastHello(b.pc)?.model;
    // That PC's own record of the model, as its hello last carried it.
    const record = helloRecordFor(jobRoutes.lastHello(b.pc)?.speed?.records, b.model ?? '', model ?? '');
    return model ? withRecord(speeds.get(pcKey(b.pc, model)), record, jobRoutes.lastHello(b.pc)?.name ?? 'that PC') : null;
  }
  const id = chat.view.state === 'connected' ? chat.view.model : store.peek()?.chat.model;
  return id ? withRecord(speeds.get(hereKey(id)), recordNow(id)) : null;
}

// ---- Test speed: one fixed example prompt on a person's model (here or on a linked PC), timed ----

let speedTesting = false;

/** The test running now, for the "Testing in progress" screen (GET /api/speed/live). Tokens are counted from the streamed text, so the live figure is an estimate; the kept figure is the runner's own. */
interface Live { who: string; model: string; node: string; startedAt: number; loaded: boolean; firstAt: number; tokens: number; tps: number }
let speedLive: Live | null = null;
/** About how many tokens a streamed text holds (a word is about 1.3 tokens). */
const guessTokens = (t: string) => Math.round(t.trim().split(/\s+/).filter(Boolean).length * 1.3);

/** The PC and the model as a test ran: this PC's own hardware, or what a linked PC's meters and hello say (a field it does not tell is left out). */
async function snapshotOf(rb: ReturnType<typeof brains.parseRef>, node: string, modelName: string, view: { device?: unknown; modelName?: string | null } | null): Promise<{ snap: Snap; model: ModelInfo }> {
  const model: ModelInfo = { name: modelName, ...(quantOf(modelName) ? { quant: quantOf(modelName) } : {}) };
  const snap: Snap = { node };
  if (rb.kind === 'remote') {
    const st = await jobRoutes.nodeStats(rb.pc).catch(() => null);
    if (st && st.state === 'on') {
      if (st.stats.gpu?.name) snap.gpu = st.stats.gpu.name;
      if (st.stats.gpu?.total) snap.vram = gb(st.stats.gpu.total);
      if (st.stats.ram.total) snap.ram = gb(st.stats.ram.total);
    }
    const h = jobRoutes.lastHello(rb.pc);
    if (h?.ctx) model.ctx = Number(h.ctx);
    if (h?.runner) model.backend = String(typeof h.runner === 'string' ? h.runner : JSON.stringify(h.runner)).slice(0, 80);
    return { snap, model };
  }
  const card = hardware.gpus.find(g => !g.integrated) ?? hardware.gpus[0];
  if (card) {
    snap.gpu = card.name;
    if (card.total) snap.vram = gb(card.total);
  }
  if (hardware.nvidiaDriver) snap.driver = hardware.nvidiaDriver;
  snap.cpu = hardware.cpuName;
  snap.ram = gb(hardware.ram);
  const s = await store.settings();
  model.ctx = s.run?.[rb.kind === 'here' ? rb.id : '']?.ctx ?? 8192;
  if (view?.device) model.backend = String(typeof view.device === 'object' ? JSON.stringify(view.device) : view.device).slice(0, 80);
  return { snap, model };
}
/**
 * Runs the example prompt on what `who` answers with: the host ('manager'), a hire ('staff:<id>', their first choice),
 * a linked PC's loaded model ('remote:<pc>') or a model here ('model:<id>').
 * A model here that is not loaded is loaded for it (the press asks for that). Kept as that model's test: the baseline.
 */
async function speedTest(b: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  const who = String(b.who ?? '');
  if (speedTesting) return { status: 409, body: { error: 'A speed test is running already. Wait for it to finish, then press Test speed again.' } };
  if (answeringBusy()) return { status: 409, body: { error: 'A model is answering something now. Wait for it to finish (or press Stop), then press Test speed again.' } };
  speedTesting = true;
  const ac = new AbortController();
  // Held for the test window's Stop (POST /api/speed/stop): it ends the load and the example prompt (P8-97).
  const letGo = holdSpeedTest(ac);
  // Listed as work (no runner yet): Stop reaches it, and once its model is known it holds that runner (below).
  takeChat(ac, null, '', '', 'A speed test');
  let late = false;
  const timer = setTimeout(() => {
    late = true;
    ac.abort();
  }, 15 * 60_000);
  let first = 0;
  let t0 = Date.now();
  let release: (() => Promise<string>) | null = null;
  const onText = (t: string) => {
    if (!t.trim()) return;
    if (!first) first = (Date.now() - t0) / 1000;
    if (speedLive) {
      if (!speedLive.firstAt) speedLive.firstAt = Date.now();
      speedLive.tokens = guessTokens(t);
      const secs = (Date.now() - speedLive.firstAt) / 1000;
      if (secs > 0.5) speedLive.tps = Math.round((speedLive.tokens / secs) * 10) / 10;
    }
  };
  const turns: ChatTurn[] = [{ role: 'system', content: 'You are a helpful assistant. Answer in plain sentences.' }, { role: 'user', content: TEST_PROMPT }];
  try {
    const m = staffId(who) ? staff.get(who.slice(6)) : undefined;
    if (staffId(who) && (!m || roleOf(m.role).kind)) return { status: 404, body: { error: 'There is no such chat hire.' } };
    const s = await store.settings();
    const ref = m ? nowModel(m) ?? m.model ?? '' : who === 'manager' ? (chat.view.state === 'connected' ? chat.view.model ?? '' : s.chat.model) : who.startsWith('remote:') ? who : who.startsWith('model:') ? who.slice(6) : null;
    if (ref === null) return { status: 400, body: { error: 'Test speed for whom?' } };
    const as = m ?? ({ id: 'speed-test', name: 'The speed test', role: 'coder', level: 'junior', model: ref || null } as StaffMember);
    const rb = brains.parseRef(ref);
    // A model the test has to load is unloaded again when it is done; one that was already loaded (someone's choice) stays.
    // A linked PC that has not said what it holds is left alone.
    const hello = rb.kind === 'remote' ? jobRoutes.lastHello(rb.pc) : null;
    // A model loading already (someone's own load) counts as loaded before: the test never ends that load.
    const loadedBefore = rb.kind === 'here' ? !!runnerFor(rb.id) : rb.kind === 'remote' ? !hello || !!hello.model : true;
    speedLive = { who, model: '', node: rb.kind === 'remote' ? jobRoutes.lastHello(rb.pc)?.name ?? 'a linked PC' : 'this PC', startedAt: Date.now(), loaded: false, firstAt: 0, tokens: 0, tps: 0 };
    if (rb.kind === 'remote') speeds.testing.add(`pc:${rb.pc}|`);
    if (rb.kind === 'here') speeds.testing.add(hereKey(rb.id));
    // How the model is let go again, worked out before it loads: Stop (or the 15 minutes) while the test loads it ends
    // that load too, never leaving the model loaded (S10).
    let got: Awaited<ReturnType<typeof jobRoutes.hireBrain>> | null = null;
    let id = rb.kind === 'here' ? rb.id : '';
    release = async () => {
      if (loadedBefore) return '';
      if (got ? got.here : rb.kind === 'here') {
        const held = runnerFor(id);
        if (!held || held.view.state === 'unloading' || (held.view.state === 'connected' && held.busy())) return '';
        await held.disconnect();
        return 'The model was unloaded again after the test.';
      }
      if (rb.kind !== 'remote') return '';
      const r = await freeOn({ pc: rb.pc });
      const freed = (r.body as { freed?: unknown[]; said?: string }).freed;
      return r.status === 200 && freed?.length ? 'The model was unloaded from that PC after the test.' : '';
    };
    got = await jobRoutes.hireBrain(as, () => undefined, ac.signal, ref);
    id = got.here ? got.pane?.view.model ?? chat.view.model ?? '' : '';
    if (id) speeds.testing.add(hereKey(id));
    // A chat started meanwhile on the same runner waits for the test, so the figure is the model's alone. Reserved, not
    // taken: the model's own answer takes the runner (and stops what answers on it), and taken it was the test itself.
    if (got.here) reserve(ac, got.pane ?? main());
    // The first word is timed from here: loading the model first is not part of it.
    t0 = Date.now();
    if (speedLive) Object.assign(speedLive, { model: shortName(got.model), node: got.pc === 'this PC' ? 'this PC' : got.pc, loaded: true, startedAt: t0 });
    try { await got.brain.chat(turns, TEST_TOKENS, onText, ac.signal); } catch (e) { await release().catch(() => undefined); release = null; throw e; }
    const total = (Date.now() - t0) / 1000;
    // The runner and device it ran on, read before the model may be let go: the speed record's fingerprint.
    const ran = got.here && id ? { pin: got.pane?.view.pin ?? '', device: got.pane?.view.device ?? '' } : null;
    const unloaded = await release().catch(() => '');
    release = null;
    const pc = rb.kind === 'remote' ? rb.pc : '';
    const where = got.pc === 'this PC' ? 'this PC' : got.pc;
    const extra = await snapshotOf(rb, where, shortName(got.model), got.here ? got.pane?.view ?? null : null).catch(() => null);
    const kept = keepTest(got.here ? hereKey(id) : pcKey(pc, got.model), shortName(got.model), where, got.brain.last ?? null, first, total, extra, unloaded);
    // A model here: kept as its speed record too, until a part of its fingerprint changes (src/speedrecords.ts).
    if (ran && kept.status === 200 && got.brain.last) await keepRecord(id, { name: shortName(got.model), write: got.brain.last.write, read: got.brain.last.read, ...ran, by: 'test' }).catch(notSaved('test', 'the speed record'));
    return kept;
  } catch (e) {
    // Stopped (or failed) while it loaded the model: the load it started is let go (S10).
    if (release) await (release as () => Promise<string>)().catch(() => undefined);
    release = null;
    // A model that cannot answer now says why in plain words (not as a hire's backup question).
    const reasons = (e as { reasons?: string[] }).reasons;
    if (reasons?.length) return { status: 409, body: { error: `Nothing to test now: ${reasons.join('; ')}.` } };
    return { status: 500, body: { error: late ? 'The test took over 15 minutes and was stopped.' : ac.signal.aborted ? 'The test was stopped. Nothing was kept.' : `The test stopped: ${(e as Error).message}` } };
  } finally {
    letGo();
    clearTimeout(timer);
    endAnswer(ac);
    speeds.testing.clear();
    speedLive = null;
    speedTesting = false;
  }
}
function keepTest(key: string, name: string, where: string, s: { write: number; tokens: number; read?: number } | null, first: number, total: number, extra: { snap: Snap; model: ModelInfo } | null, unloaded = ''): { status: number; body: unknown } {
  if (!s) return { status: 500, body: { error: `${where === 'this PC' ? 'The model' : `"${where}"`} did not report its speed${where === 'this PC' ? '' : ' (its TOMLIN may be older than this one: update it)'}. Nothing was kept.` } };
  const sample: Partial<Sample> = { ...s, first, total, ok: true, ...(extra ?? {}) };
  if (!speeds.add(key, name, where, sample, 'test')) return { status: 500, body: { error: 'The answer was too short to measure. Try again.' } };
  const summary = speeds.get(key);
  // The results screen: this run's figures, and its change against the run before it (same model, same PC).
  return { status: 200, body: { key, summary, result: summary?.history[0] ?? null, before: summary?.history[1] ?? null, unloaded } };
}

/** The last time each hire was seen working here (a project step, a loading model): with lastWorked, how long idle. */
const seenWorking = new Map<string, number>();
const WORKING: ReadonlySet<string> = new Set(['arriving', 'waiting', 'researching', 'thinking', 'typing', 'drawing', 'working']);

/**
 * Whether any chat has had a real answer from a model (not failed, refused or still waiting), for Home's Getting
 * started: it goes once there is a hire, a model and one such answer. Looked for newest chat first, at most 20 files
 * a call; a chat is looked at again when its count of lines changes, and while it has a failed or waiting answer (a
 * retried answer replaces that line, so the count stays: S1-27); once found it stays true.
 */
let answered = false;
const lookedAt = new Set<string>();
async function answeredOnce(): Promise<boolean> {
  if (answered) return true;
  const list = (await chats.list()).filter(c => c.messages >= 2 && !lookedAt.has(`${c.id}:${c.messages}`)).sort((a, b) => b.updated.localeCompare(a.updated)).slice(0, 20);
  for (const c of list) {
    const lines = await chats.lines(c.id).catch(() => []);
    if (lines.some(l => l.role === 'assistant' && !l.failed && !l.refused && !l.waiting && !!l.content.trim())) return (answered = true);
    if (!lines.some(l => l.role === 'assistant' && (l.failed || l.waiting))) lookedAt.add(`${c.id}:${c.messages}`);
  }
  return false;
}

/** Home: the staff list with each person's state, and what the jobs need from the person. Every line is written by code. */
async function homeView() {
  const s = await store.settings();
  const chats = chatList();
  const pictures = images.list();
  const chatSeconds = (id: string) => s.loadSeconds[`chat:${id}`] ?? Math.round((chats.find(m => m.id === id)?.bytes ?? 0) / (150 * 2 ** 20)) + 4;
  const imageSeconds = (id: string) => s.loadSeconds[`image:${id}`] ?? Math.round((pictures.find(m => m.id === id)?.bytes ?? 0) / (200 * 2 ** 20)) + 4;
  // Each person's state from the runner holding their model (two or more chat models can be loaded), else the main one.
  const chatPane = (id: string | null | undefined) => { const v = (runnerFor(id) ?? main()).view; return { state: v.state, model: v.model ?? null }; };
  const imagePane = { state: images.pane.view.state, model: images.pane.view.model ?? null };
  const people = staff.list().map(m => ({ id: m.id, name: m.name, role: m.role }));
  const jobs = await jobRoutes.homeJobs(people);
  const answering = await answeringNow();
  const talking = new Set(answering.map(a => a.who));
  const drawing = new Set(answering.filter(a => a.what === 'picture').map(a => a.who));
  const phases = answerPhases();
  const drawingNow = drawingStaff();
  // The PC each hire sits on, by the name you gave it (src/pcprofile.ts).
  const profiles = await pcProfiles.all();
  const rows = staff.list().map(m => {
    const role = roleOf(m.role);
    const video = role.kind === 'video';
    const image = role.kind === 'image';
    const now = nowModel(m) ?? m.model;
    // A Videographer's model is in the video list (src/videomodels.ts): it loads when a clip is made, not on Connect.
    const clip = video && now && !String(now).startsWith('remote:') ? videoList().find(x => x.id === now) : undefined;
    const entry = video ? (clip?.installed ? { name: clip.short } : undefined) : image ? pictures.find(x => x.id === now) : chats.find(x => x.id === now);
    const away = video ? (String(now ?? '').startsWith('remote:') ? remoteState(m.model, true, true) : null) : remoteState(m.model, image);
    const st = away ?? (video ? videoState(now, clip) : homeState(now, image ? imagePane : chatPane(now), image ? !!(entry && 'installed' in entry && entry.installed) : !!entry, now ? (image ? imageSeconds(now) : chatSeconds(now)) : 0));
    const busy = jobs.working?.staffId === m.id;
    const where = brains.parseRef(m.model);
    const doing = doingOf({ state: st.state, away: !!away?.owner, remoteBusy: !!away?.busy && !image && talking.has(`staff:${m.id}`), phase: phases.get(`staff:${m.id}`) ?? null, picture: drawing.has(`staff:${m.id}`) || drawingFor(m.id) || drawingNow.has(m.id), job: busy });
    if (WORKING.has(doing)) seenWorking.set(m.id, Date.now());
    const last = Math.max(lastWorked.get(`staff:${m.id}`) ?? 0, seenWorking.get(m.id) ?? 0);
    return {
      id: m.id,
      name: m.name,
      role: role.name,
      roleId: role.id,
      level: levelOfHire(m).name,
      kind: video ? 'video' : image ? 'image' : 'chat',
      model: m.model ?? null,
      // Not away: the answer every screen gives (src/hiremodel.ts), so a model no longer here is not "no model given".
      modelName: away ? away.modelName : entry ? (image ? shortName(entry.name) : withQuant(entry.name)) : hireModelShort(hireModelOf(m)),
      // Their model's file is gone from this PC: modelName then reads as a fault, so the move window needs the plain name.
      modelGone: !away && !entry && hireModelOf(m).state === 'missing',
      modelWas: !away && !entry && hireModelOf(m).state === 'missing' ? hireModelOf(m).name : '',
      // A model of a linked PC: its plain name (said even when that PC is gone or no longer has it), this PC's copy of
      // the same file ('' when there is none), and whether that PC is no longer linked. The move window offers to copy
      // it to the PC they are put on (src/hiremodel.ts sameFileHere).
      modelFile: where.kind === 'remote' && where.model && !video ? (image ? pictures.find(x => x.id === where.model)?.name.replace(/\s*\(.*\)$/, '') ?? where.model : withQuant(fileStem(where.model))) : '',
      sendId: video ? '' : sameFileHere(m.model, image ? pictures.filter(x => x.installed) : chats),
      pcGone: where.kind === 'remote' && !s.remotes.some(x => x.id === where.pc),
      // On a PC set to Backups only: it takes no work, so nobody offers this hire a task (Home's pickers).
      backupsOnly: where.kind === 'remote' && s.remotes.some(x => x.id === where.pc && x.backupsOnly === true),
      ...st,
      // Two linked PCs with one name ("Worker PC") are told apart (src/brains.ts pcLabels). After ...st, whose own pc
      // (a linked PC's state) would otherwise take its place.
      pc: away?.pc ? (where.kind === 'remote' ? shownName(profiles[where.pc], brains.pcLabels(s.remotes)[where.pc] ?? away.pc) : away.pc) : null,
      busy: busy ? jobs.working!.text : null,
      // The dot on their icon, and the PC they sit on in the left panel ('' = this PC).
      activity: activityOf({ state: st.state, busy: busy || talking.has(`staff:${m.id}`) || drawingFor(m.id) || drawingNow.has(m.id) || !!away?.busy, away: !!away?.owner }),
      // What they are doing now, for the office in Staff overview (public/office.js).
      doing,
      doingText: doing === 'working' ? `Working: ${jobs.working!.text}` : DOING_WORDS[doing],
      // The chat they answer in now, and what they just did (a job's event, an answer saved), for the office chat.
      chat: answering.find(a => a.who === `staff:${m.id}`)?.title || null,
      events: officeFeed.forWho(m.id),
      // Seconds since they last worked (null: not since TOMLIN started): the office keeps them at the desk a while.
      idleFor: WORKING.has(doing) ? 0 : last ? Math.round((Date.now() - last) / 1000) : null,
      pcId: where.kind === 'remote' ? where.pc : '',
      speed: image ? null : speedOfRef(now),
      active: image ? s.imageAs === m.id : s.who === `staff:${m.id}`,
    };
  });
  // The manager is whoever answers in the chat when no hire is chosen.
  const managerModel = s.hostModel || s.chat.model || null;
  const manager = {
    ...homeState(managerModel, chatPane(managerModel), !!chats.find(x => x.id === managerModel), managerModel ? chatSeconds(managerModel) : 0),
    modelName: shortName(chats.find(x => x.id === managerModel)?.name),
    speed: managerModel ? speeds.expect(hereKey(managerModel)) : null,
    active: !staffId(s.who) && !nodestaff.parseNodeWho(s.who),
  };
  // The queue (src/server/queue.ts): what came back while he was away comes first in Waiting for you; a project in the
  // queue is the queue's to run, so its own "paused" or "ready" line waits until the queue is done with it.
  const queue = await queueHome();
  const inQueue = new Set(queue.projects);
  // Said once: a project the queue finished is "Review documents for …", not also the job's own line.
  for (const l of queue.lines) if (l.kind === 'documents' && l.job) inQueue.add(l.job);
  // A helper that answered after its chat's answer had ended, while the person was not in that chat: Reply and answer.
  // A chat deleted since has none (src/helpers.ts replyWaiting, replyLine).
  const helperLines: Array<ReturnType<typeof replyLine>> = [];
  for (const g of replyWaiting()) {
    const c = await chatStore.get(g.chat).catch(() => null);
    if (c) helperLines.push(replyLine(g, c.title ?? ''));
  }
  const helperItems = helperLines.map(l => ({ ...l, helper: true, goal: '', staffId: null, job: null }));
  const queueItems = [...helperItems, ...agentHome().map(l => ({ ...l, goal: '', staffId: null, job: null })), ...queue.lines.map(l => ({ ...l, queue: true, goal: '', staffId: null }))];
  // After the update that made project backups start off: they are off now, and Home asks once whether to turn them back on.
  const ask = await backupAsk(store).catch(() => null);
  const backupItems = ask && !ask.answered ? [{ kind: 'backupask', was: ask.was, text: 'Project backups to linked PCs are now off.', detail: `They were ${everyWords(ask.was)}. New installs start with them off too. You can change it any time in Settings, Data and lock.`, job: null, goal: '', staffId: null }] : [];
  return {
    // The host is off for now: no row for it.
    manager: HOST_ON ? manager : null,
    staff: rows,
    answering,
    ...jobs,
    // A linked PC's lock screen asked "I need to use this PC, halt all use for N hours": first, it is someone waiting.
    waiting: [...backupItems, ...jobRoutes.pcAsks().map(x => ({ kind: 'pcask', pc: x.pc, name: x.name, hours: x.hours, at: x.at, text: `"${x.name}": ${askText(x.hours)}.`, job: null, goal: '', staffId: null })), ...queueItems, ...jobs.waiting.filter(x => !inQueue.has(x.job))],
    paused: jobs.paused.filter(x => !inQueue.has(x.job)),
    queue: { count: queue.count, paused: queue.paused, waiting: queue.waiting, running: queue.running },
    setup: { answered: await answeredOnce(), chatModels: chats.length, imageModels: pictures.filter(x => x.installed).length, staff: rows.length, ...(await jobRoutes.linkCount().then(c => ({ pcs: c.working, pcsBroken: c.broken }))), node: jobRoutes.shareView().on },
  };
}

// ---- Waking someone who is asleep: their model loads, and the page follows it ("Loading Gemma 3 1B · 6 s of about 12 s") ----

const waking = new Map<string, { at: number; expect: number; model: string; name: string; pc: string; failed?: string }>();

/** `o.keep` (Start the day): no loaded model is let go for this one; it is refused instead (src/server/panes.ts connectChat). */
async function wake(who: string, model: string, o: { keep?: boolean } = {}): Promise<{ status: number; body: unknown }> {
  const m = staffId(who) ? staff.get(who.slice(6)) : undefined;
  if (!m) return { status: 404, body: { error: 'There is no such person on the team.' } };
  if (makesVideo(m.role)) return { status: 409, body: { error: `${m.name}'s video model loads when a clip is made: there is nothing to wake.` } };
  const image = !!roleOf(m.role).kind;
  const list = modelsOf(m);
  const pick = model || nowModel(m) || '';
  if (!pick || !list.includes(pick)) return { status: 400, body: { error: `Pick one of ${m.name}'s models (give them more in their profile).` } };
  const s = await store.settings();
  if (image) {
    if (images.busy()) return { status: 409, body: { error: 'The Images pane is drawing. Wait for it to finish, then wake them.' } };
    const r = await images.connect(pick, s.image.asked, s.image.threads);
    if ('error' in r) return { status: 400, body: { error: r.error } };
  } else {
    // Their model loads beside a kept one when the pair fits, else swaps out one that is not kept (src/runners.ts).
    const at = chatPlace(pick);
    if ('error' in at) return { status: 409, body: { error: at.error } };
    if (!at.already && at.replaces && answeringBusy(runnerFor(at.replaces))) return { status: 409, body: { error: 'The chat model is answering something. Wait for it to finish (or press Stop), then wake them.' } };
    const r = await connectChat(pick, s.chat.asked, s.chat.threads, false, undefined, undefined, o.keep ? { keep: true } : {});
    if (r && typeof r === 'object' && 'error' in r) return { status: 400, body: { error: String((r as { error: unknown }).error) } };
  }
  if (pick !== m.model) await staff.change(m.id, { active: pick });
  else if (m.active) await staff.change(m.id, { active: null });
  const bytes = image ? images.list().find(x => x.id === pick)?.bytes ?? 0 : chatList().find(x => x.id === pick)?.bytes ?? 0;
  const expect = Math.round(s.loadSeconds[`${image ? 'image' : 'chat'}:${pick}`] ?? bytes / (150 * 2 ** 20) + 4);
  waking.set(who, { at: Date.now(), expect, model: pick, name: shortName((image ? images.list().find(x => x.id === pick)?.name : chatList().find(x => x.id === pick)?.name) ?? pick), pc: 'this PC' });
  return { status: 200, body: await wakeView(who) };
}

/** How waking is going: loading (seconds so far, the guess), on, or failed with why. */
async function wakeView(who: string) {
  const w = waking.get(who);
  if (!w) return { state: 'none' };
  const elapsed = Math.round((Date.now() - w.at) / 1000);
  const base = { model: w.name, pc: w.pc, elapsed, expect: w.expect };
  const m = staffId(who) ? staff.get(who.slice(6)) : undefined;
  const pane = m && roleOf(m.role).kind ? images.pane.view : (runnerFor(w.model) ?? runners.find(p => p.view.model === w.model) ?? main()).view;
  if (pane.model === w.model && pane.state === 'connected') return { ...base, state: 'on' };
  if (pane.state === 'failed' && pane.model === w.model) return { ...base, state: 'failed', text: pane.error ?? 'The model did not load.' };
  // Just after Wake up the pane may still show the model before; only later does another model mean it was replaced.
  if (pane.model !== w.model && pane.state !== 'loading') return elapsed < 6 ? { ...base, state: 'loading' } : { ...base, state: 'failed', text: 'Another model was loaded instead.' };
  return { ...base, state: 'loading' };
}

// ---- Start the day (the alt Home, public/althome.js; plain parts in src/startday.ts) ----
// A dry run plans the ticked chat staff (fits, loaded, refused and why) and loads nothing; a real run loads one model
// per PC at a time, PCs side by side: this PC through wake (with keep: nothing loaded is let go), a linked PC through
// loadOn (POST /api/network/load), followed as the page follows a move. Runs are kept in memory only, the last few.

const dayRuns = new Map<string, { at: number; rows: day.RunRow[]; stopped: boolean }>();
const DAY_KEEP = 5;
/** The longest a load is followed: a big model read from a slow disk (the load goes on after; only the following ends). */
const DAY_FOLLOW_MS = 30 * 60_000;
const pause = (ms: number) => new Promise(r => setTimeout(r, ms));

/** The hires and PCs as they are now. `fresh`: each linked PC asked now (a real run); else as each said last (a dry run, asked often). */
async function dayFacts(fresh: boolean): Promise<{ hires: day.DayHire[]; pcs: day.DayPc[] }> {
  const s = await store.settings();
  const status = s.remotes.length ? await jobRoutes.remoteStatus({ known: !fresh }) : [];
  const labels = brains.pcLabels(s.remotes);
  // A helper (src/helpers.ts) working now, by its PC: the lead is whoever answers in that chat (cheap: both in memory).
  const helping = new Map<string, string[]>();
  for (const a of await answeringNow()) for (const run of runsOf(a.chat)) if (run.state === 'working') helping.set(run.pc.id, [...(helping.get(run.pc.id) ?? []), a.name]);
  const mem = memoryNow();
  const live = runners.filter(p => p.view.model && (p.view.state === 'connected' || p.view.state === 'loading'));
  const here: day.DayPc = {
    id: day.HERE, name: 'This PC', state: live.some(p => p.view.state === 'loading') ? 'loading' : answeringBusy() ? 'busy' : 'on',
    ram: { total: mem.ram.total, used: mem.ram.used }, card: mem.gpu ? { total: mem.gpu.total, used: mem.gpu.used } : mem.cards.total ? { total: mem.cards.total, used: 0 } : null,
    runners: live.length, max: MAX_RUNNERS, freeUnused: null, stick: false, takesNone: '',
    loaded: live.filter(p => p.view.state === 'connected').map(p => shortName(p.view.modelName ?? p.view.model ?? '')), helping: [...new Set(helping.get('here') ?? [])],
  };
  const pcs: day.DayPc[] = [here, ...status.map(r => {
    const m = (r.ok ? r.memory : null) as { ram?: { total?: number; used?: number }; gpu?: { total?: number; used?: number; shared?: boolean } | null; cards?: { total?: number }; held?: { pane?: string }[] } | null;
    const card = m?.gpu && !m.gpu.shared && m.gpu.total ? { total: m.gpu.total, used: m.gpu.used ?? 0 } : m?.cards?.total ? { total: m.cards.total, used: 0 } : null;
    const shared = (r.ok ? r.models ?? [] : []).filter(x => x.kind !== 'image');
    // Its free-unused minutes, when its hello says them (none does yet: the default, 10, is said then).
    const unused = (jobRoutes.lastHello(r.id) as { freeUnused?: unknown } | null)?.freeUnused;
    const state: day.PcState = !r.ok ? 'off' : r.away ? 'away' : r.role === 'guest' ? 'guest' : r.loadWord ? 'loading' : shared.some(x => x.busy) ? 'busy' : 'on';
    return {
      id: r.id, name: labels[r.id] ?? r.name, state, ram: { total: m?.ram?.total ?? 0, used: m?.ram?.used ?? 0 }, card,
      runners: m?.held ? m.held.filter(x => x.pane === 'chat').length : shared.filter(x => x.loaded).length, max: MAX_RUNNERS,
      freeUnused: typeof unused === 'number' ? unused : null, stick: r.ok && r.usb === true,
      takesNone: r.backupsOnly ? 'is set to Backups only: it takes no staff' : r.heldByCluster ? 'is held by the cluster now' : '',
      loaded: shared.filter(x => x.loaded).map(x => shortName(x.name)), helping: [...new Set(helping.get(r.id) ?? [])],
    };
  })];
  const hires = staff.list().map((m): day.DayHire => {
    const kind = makesVideo(m.role) ? 'video' : roleOf(m.role).kind ? 'image' : 'chat';
    const base = { id: m.id, name: m.name, role: m.role, kind, pc: null, model: '', modelName: '', need: 0, loaded: false, loading: false, gone: '' } satisfies day.DayHire;
    if (kind !== 'chat') return base;
    const ref = nowModel(m) ?? (m.model?.startsWith('remote:') ? m.model : null);
    const b = brains.parseRef(ref);
    if (b.kind === 'here') {
      const entry = chatList().find(x => x.id === b.id);
      const st = runnerFor(b.id)?.view.state;
      return { ...base, pc: day.HERE, model: b.id, modelName: shortName(entry?.name ?? b.id), need: entry ? chatPlaceWith(b.id, []).need : 0, loaded: st === 'connected', loading: st === 'loading', gone: entry ? '' : `Their model ${b.id} is not on this PC any more.` };
    }
    if (b.kind !== 'remote') return base;
    if (!b.model) return { ...base, gone: 'They use whatever their PC has loaded: there is nothing to load.' };
    const r = status.find(x => x.id === b.pc);
    const sm = r?.ok ? r.models?.find(x => x.kind !== 'image' && x.id === b.model) : undefined;
    const name = labels[b.pc] ?? r?.name ?? 'that PC';
    return { ...base, pc: b.pc, model: b.model, modelName: shortName(sm?.name ?? b.model.replace(/\.gguf$/i, '')), need: sm?.bytes ? Math.round(chatNeed(sm.bytes)) : 0, loaded: !!sm?.loaded, gone: r?.ok && !sm ? `"${name}" does not share this model now.` : '' };
  });
  return { hires, pcs };
}

/** This PC's fit for the plan: beside what is loaded and what is planned before it; never in a loaded model's place. */
function dayFitHere(asked: Asked): day.HereFit {
  return (model, planned) => {
    const { at } = chatPlaceWith(model, planned);
    if ('error' in at) return { ok: false, why: at.error };
    if (at.already) return { ok: true };
    if (at.replaces) return { ok: false, why: `It would take the place of ${shortName(chatList().find(x => x.id === at.replaces)?.name ?? at.replaces)}, which is loaded, and Start the day never lets a loaded model go. Drop it first, or untick someone.` };
    // The graphics card's room: idle models a load would let go for it (src/runners.ts cardRoomFor), counted for the first only.
    const go = planned.length ? '' : chatLetGo(model, asked);
    if (go) return { ok: false, why: `It would let go of ${go}, which is loaded, to make room on the graphics card, and Start the day never lets a loaded model go.` };
    return at.level === 'tight' ? { ok: true, note: 'A tight fit.' } : { ok: true };
  };
}

async function dayPlan(ids: string[], fresh: boolean) {
  const f = await dayFacts(fresh);
  const want = new Set(ids);
  return { people: day.peopleOf(f.hires, f.pcs), ...day.planDay(f.hires.filter(h => want.has(h.id)), f.pcs, dayFitHere((await store.settings()).chat.asked)) };
}

/** One PC's loads, one after another. A hire sharing another's model takes its state (mirrorSame). */
async function dayQueue(run: { rows: day.RunRow[]; stopped: boolean }, pc: string, list: day.PlanRow[]): Promise<void> {
  const set = (row: day.RunRow, v: Partial<day.RunRow>) => {
    Object.assign(row, v);
    if (v.state && v.state !== 'loading' && v.state !== 'waiting') row.ended = Date.now();
    day.mirrorSame(run.rows);
  };
  for (const p of list) {
    const row = run.rows.find(r => r.id === p.id);
    if (!row || row.state !== 'waiting') continue;
    if (run.stopped) { set(row, { state: 'skipped', said: 'Stopped before it started.' }); continue; }
    set(row, { state: 'loading', said: 'Loading…', started: Date.now() });
    try {
      if (pc === day.HERE) {
        const w = await wake(`staff:${row.id}`, row.model, { keep: true });
        if (w.status !== 200) { set(row, { state: 'failed', said: String((w.body as { error?: unknown }).error ?? 'It did not load.') }); continue; }
        for (let v = day.fromWake(await wakeView(`staff:${row.id}`)); ; v = day.fromWake(await wakeView(`staff:${row.id}`))) {
          set(row, v);
          if (v.state !== 'loading') break;
          if (Date.now() - row.started! > DAY_FOLLOW_MS) { set(row, { state: 'failed', said: 'Still loading after 30 minutes: it goes on, but it is not followed here any more.' }); break; }
          await pause(1000);
        }
      } else {
        for (let a = await loadOn({ pc, model: row.model }); ; a = await loadOn({ pc, model: row.model, only: 'state' })) {
          const v = day.fromLinked(a as { status: number; body: { state?: string; error?: string } }, row.pcName);
          set(row, v);
          if (v.state !== 'loading') break;
          if (Date.now() - row.started! > DAY_FOLLOW_MS) { set(row, { state: 'failed', said: 'Still loading after 30 minutes: it goes on there, but it is not followed here any more.' }); break; }
          await pause(2000);
        }
      }
    } catch (e) {
      set(row, { state: 'failed', said: faultWords(e) });
    }
  }
  // A linked PC makes room as it does for an answer: one loaded earlier in this run that it let go for a later one is said.
  if (pc === day.HERE) return;
  for (const row of run.rows.filter(r => r.pc === pc && r.state === 'ready' && r.started && !r.same)) {
    const a = await loadOn({ pc, model: row.model, only: 'state' }).catch(() => null);
    if (a?.status === 200 && (a.body as { state?: string }).state === 'none') Object.assign(row, { state: 'failed', said: `"${row.pcName}" let it go again, to make room for a later one.` });
  }
  day.mirrorSame(run.rows);
}

/** A Start the day being planned (its plan asks linked PCs): held from the check, so a second press is refused, not a second run. */
let dayStarting = false;

async function startDay(b: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  const ids = Array.isArray(b.ids) ? [...new Set(b.ids.map(String))].slice(0, 200) : [];
  if (b.dry === true) return { status: 200, body: await dayPlan(ids, false) };
  if (!ids.length) return { status: 400, body: { error: 'Tick someone first.' } };
  if (dayStarting || [...dayRuns.values()].some(r => !day.runView(r.rows, Date.now()).done)) return { status: 409, body: { error: 'Start the day is loading already: wait for it to finish, or press Stop following.' } };
  dayStarting = true;
  let plan: Awaited<ReturnType<typeof dayPlan>>;
  try {
    plan = await dayPlan(ids, true);
  } finally {
    dayStarting = false;
  }
  const id = randomUUID().slice(0, 8);
  const run = { at: Date.now(), rows: day.startRows(plan.rows), stopped: false };
  dayRuns.set(id, run);
  while (dayRuns.size > DAY_KEEP) dayRuns.delete(dayRuns.keys().next().value!);
  for (const [pc, list] of day.loadOrder(plan.rows)) void dayQueue(run, pc, list).catch(e => log.warn('staff', `Start the day: ${faultWords(e)}`));
  // `plan`: the plan's rows; `rows`: the run's (as GET ?id= gives them), so the page draws both from one answer.
  return { status: 200, body: { id, people: plan.people, pcs: plan.pcs, plan: plan.rows, ...day.runView(run.rows, Date.now()) } };
}

let auditing = false;
const AUDITION_BUSY = 'The model is answering in a chat or a job step now. Wait for it to finish (or press Stop there), then audition again.';
/** Three fixed jobs for the role, asked of the connected model; shows the answers and plain checks, and keeps the score. */
async function audition(id: string, ref?: unknown) {
  const member = staff.get(id);
  if (!member) return { status: 404, body: { error: 'There is no such person on the team.' } };
  if (makesVideo(member.role)) return { status: 400, body: { error: 'A Videographer has no audition yet: make a clip with them to see what their model does.' } };
  if (roleOf(member.role).kind) return imageAudition(member);
  if (typeof ref === 'string' && ref) return brainAudition(member, ref);
  if (chat.view.state !== 'connected' || !chat.worker.base) return { status: 409, body: { error: 'Connect a chat model first: the audition runs on the model that is connected.' } };
  if (auditing) return { status: 409, body: { error: 'An audition is already running. Wait for it to finish.' } };
  // A chat or a step answering on this runner is never stopped for it (S1-25), as Test speed refuses; Stop in a chat
  // reaches the audition, and a chat started meanwhile waits for it.
  if (answeringBusy(main())) return { status: 409, body: { error: AUDITION_BUSY } };
  auditing = true;
  const ac = new AbortController();
  takeChat(ac, main(), '', '', 'An audition');
  const role = roleOf(member.role);
  const model = chat.view.model ?? '';
  const started = Date.now();
  const results: Array<{ ask: string; answer: string; seconds: number; checks: Array<{ label: string; pass: boolean }> }> = [];
  try {
    for (let i = 0; i < role.audition.length; i++) {
      const t0 = Date.now();
      lastUsed.chat = t0;
      let answer = '';
      try {
        if (ac.signal.aborted) return { status: 409, body: { error: 'The audition was stopped.' } };
        const r = await streamChat(chat.worker.base, model, [{ role: 'system', content: staffSystem(member) }, { role: 'user', content: role.audition[i].ask }], () => undefined, AbortSignal.any([ac.signal, AbortSignal.timeout(180_000)]), 400, { plain: isPlain(member) });
        answer = isPlain(member) ? r.text : cleanAnswer(r.text);
      } catch (error) {
        answer = '';
        if (chat.view.state !== 'connected') return { status: 409, body: { error: 'The model was disconnected during the audition.' } };
        void error;
      }
      results.push({ ask: role.audition[i].ask, answer, seconds: Math.round((Date.now() - t0) / 100) / 10, checks: runChecks(role, i, answer) });
    }
  } finally {
    auditing = false;
    endAnswer(ac);
    lastUsed.chat = Date.now();
  }
  const all = results.flatMap(r => r.checks);
  const a: Audition = { model, at: new Date().toISOString(), score: all.filter(c => c.pass).length, of: all.length, seconds: Math.round((Date.now() - started) / 100) / 10, results };
  await staff.recordAudition(role.id, a);
  return { status: 200, body: a };
}

/**
 * The same three jobs on one of a hire's brains (here or on a paired PC), for "Switch brain": the preferred and the
 * fallback are auditioned one after the other and shown side by side. A model here may be loaded for it.
 */
async function brainAudition(member: StaffMember, ref: string) {
  if (auditing) return { status: 409, body: { error: 'An audition is already running. Wait for it to finish.' } };
  auditing = true;
  const role = roleOf(member.role);
  const ac = new AbortController();
  const started = Date.now();
  const results: Audition['results'] = [];
  try {
    const t = await jobRoutes.hireBrain(member, () => undefined, ac.signal, ref);
    // Counted as answering on its runner (here) so Stop reaches it and a chat there waits; another PC's model: listed only.
    // One answering on that runner already is never stopped for it (S1-25).
    const pane = t.here ? t.pane ?? main() : null;
    if (pane && answeringBusy(pane)) return { status: 409, body: { error: AUDITION_BUSY } };
    takeChat(ac, pane, '', '', 'An audition');
    for (let i = 0; i < role.audition.length; i++) {
      if (ac.signal.aborted) return { status: 409, body: { error: 'The audition was stopped.' } };
      const t0 = Date.now();
      let answer = '';
      try {
        const said = await t.brain.chat([{ role: 'system', content: staffSystem(member) }, { role: 'user', content: role.audition[i].ask }], 400, () => undefined, AbortSignal.any([ac.signal, AbortSignal.timeout(180_000)]), { plain: isPlain(member) });
        answer = isPlain(member) ? said : cleanAnswer(said);
      } catch {
        answer = '';
      }
      results.push({ ask: role.audition[i].ask, answer, seconds: Math.round((Date.now() - t0) / 100) / 10, checks: runChecks(role, i, answer) });
    }
    const all = results.flatMap(r => r.checks);
    const a: Audition = { model: `${shortName(t.model)} ${brains.ranOn(t.pc, t.model).replace(/ \S+$/, '')}`, at: new Date().toISOString(), score: all.filter(c => c.pass).length, of: all.length, seconds: Math.round((Date.now() - started) / 100) / 10, results };
    // Kept under the brain chosen (a model id here, or the paired PC), so the team card shows it beside that choice.
    await staff.recordAudition(role.id, { ...a, model: ref });
    return { status: 200, body: { ...a, ref } };
  } catch (error) {
    return { status: 409, body: { error: (error as Error).message } };
  } finally {
    auditing = false;
    endAnswer(ac);
    lastUsed.chat = Date.now();
  }
}

/**
 * A picture specialist's audition: three fixed jobs drawn on the connected picture model with their way of working.
 * The program can only mark some things (finished, cut out, has detail); the pictures are shown for the person to judge.
 */
async function imageAudition(member: NonNullable<ReturnType<typeof staff.get>>) {
  if (images.pane.view.state !== 'connected') return { status: 409, body: { error: 'Connect a picture model in the Images window first: the audition draws on the model that is connected.' } };
  if (auditing) return { status: 409, body: { error: 'An audition is already running. Wait for it to finish.' } };
  auditing = true;
  const role = roleOf(member.role);
  const model = images.pane.view.model ?? '';
  const started = Date.now();
  const results: Audition['results'] = [];
  try {
    for (const job of role.pictures ?? []) {
      const t0 = Date.now();
      const checks: Array<{ label: string; pass: boolean }> = [];
      let output: string | undefined;
      const j = await images.generate({ prompt: job.ask, drafts: 1, source: 'chat', as: member.id });
      if ('id' in j) {
        await j.done;
        const pic = j.results[0];
        output = pic?.output;
        checks.push({ label: 'finished', pass: !!pic });
        const full = pic ? await images.gallery.file(pic.output) : null;
        if (full) {
          const img = sharp(full);
          const { width, height } = await img.metadata();
          const px = await img.clone().ensureAlpha().raw().toBuffer();
          let clear = 0;
          for (let i = 3; i < px.length; i += 4) if (px[i] < 16) clear++;
          const stats = await img.clone().removeAlpha().stats();
          const spread = stats.channels.reduce((n, c) => n + c.stdev, 0) / stats.channels.length;
          if (role.recipe?.mode === 'icon') checks.push({ label: 'background cut out', pass: clear / Math.max(1, (width ?? 1) * (height ?? 1)) > 0.12 });
          checks.push({ label: 'has detail (not blank)', pass: spread > 18 });
        }
      } else checks.push({ label: 'finished', pass: false });
      results.push({ ask: job.ask, answer: '', seconds: Math.round((Date.now() - t0) / 100) / 10, checks, picture: output });
    }
  } finally {
    auditing = false;
  }
  const all = results.flatMap(r => r.checks);
  const a: Audition = { model, at: new Date().toISOString(), score: all.filter(c => c.pass).length, of: all.length, seconds: Math.round((Date.now() - started) / 100) / 10, results };
  await staff.recordAudition(role.id, a);
  return { status: 200, body: a };
}

// ---- Routes ----

/** GET requests answered here, by path. */
// ---- The office's rewards (public/office.js): this month's and this week's tokens written per hire, and the awards ----

const officeFile = () => join(store.dir, 'office.json');
/** A copy of the last good save, to fall back to when office.json is damaged. */
const officeCopy = () => `${officeFile()}.bak`;
/** Said when office.json is damaged and there is no good copy: nothing can be changed, and the file is left as it is. */
const OFFICE_HURT = 'The office file (office.json) is damaged and there is no good copy of it, so nothing can be bought or awarded for now. It has been left as it is. Put back a backup from before it happened (Settings, Your data and updates), then open the office again.';
type OfficeRaw = Record<string, unknown>;
const asOffice = (raw: unknown): OfficeRaw => (raw && typeof raw === 'object' ? raw as OfficeRaw : {});
const keepOfficeCopy = (kept: unknown) => writeAtomic(officeCopy(), JSON.stringify(kept, null, 1)).catch(e => console.error(`The copy of the office file could not be saved: ${(e as Error).message}`));
/** Puts the good copy back in place of a damaged file, which is set aside and reported (src/atomic.ts); null with no good copy. */
async function mendOffice(): Promise<OfficeRaw | null> {
  const copy = await readData<unknown>(officeCopy(), null, { leave: true }).catch(() => null);
  if (!copy || typeof copy !== 'object') return null;
  await readData(officeFile(), {});
  await writeAtomic(officeFile(), JSON.stringify(copy, null, 1));
  markMended(officeFile());
  return asOffice(copy);
}
let officeMending: Promise<OfficeRaw | null> | null = null;
/**
 * What office.json holds, or null when it is damaged and no good copy can take its place (it then stays where it is).
 * Requests that find it damaged together share one mend; any that come during the mend wait for it.
 */
async function readOffice(): Promise<OfficeRaw | null> {
  if (officeMending) await officeMending;
  try {
    const kept = asOffice(await readData<unknown>(officeFile(), {}, { leave: true }));
    // A file saved before the copies were kept gets its first one as soon as the office is opened.
    if (Object.keys(kept).length && !(await exists(officeCopy()))) await keepOfficeCopy(kept);
    return kept;
  } catch (e) {
    if (!(e instanceof DamagedFile)) throw e;
    officeMending ??= mendOffice().finally(() => { officeMending = null; });
    return officeMending;
  }
}
/** Changes office.json in its turn and copies what was saved; false, with nothing changed, when it is damaged beyond a mend. */
async function changeOffice(change: (was: OfficeRaw) => OfficeRaw | undefined): Promise<boolean> {
  // Twice: a file damaged between the check and the save is mended like any other, never set aside for an empty one.
  for (let i = 0; i < 2; i++) {
    if (!await readOffice()) return false;
    let saved: OfficeRaw | undefined;
    try {
      await updateData<unknown>(officeFile(), {}, raw => (saved = change(asOffice(raw))), 1, { leave: true });
    } catch (e) {
      if (e instanceof DamagedFile) continue;
      throw e;
    }
    if (saved) await keepOfficeCopy(saved);
    return true;
  }
  return false;
}
/**
 * When each round of energy drinks sold wears off (ms): they are free and not saved, so the rounds are kept here. The
 * page reads them by the wall clock, so a page opened later (or hidden meanwhile) knows how many cans are still running.
 */
let energyEnds: number[] = [];
/** Each hire on the team with the tokens they wrote from `from` to today, most first. */
function board(from: string, today: string) {
  const names = new Map(staff.list().map(m => [m.id, m.name]));
  const rows = byStaff.writtenBetween(from, today).filter(r => names.has(r.id)).map(r => ({ ...r, name: names.get(r.id)! }));
  // Everyone on the team is on the board, a hire who wrote nothing yet with 0.
  for (const [id, name] of names) if (!rows.some(r => r.id === id)) rows.push({ id, name, out: 0 });
  return rows;
}
async function officeView() {
  const p = awardPeriods();
  const kept = await readOffice();
  const book = cleanBook(kept ?? {});
  const bought = book.bought;
  const awards = cleanAwards(kept ?? {});
  const monthBoard = board(p.monthFrom, p.today);
  return {
    // `behind`: who leads now when this month's award went to someone else earlier in the month (null otherwise).
    month: { key: p.month, name: p.monthName, board: monthBoard, behind: awardBehind(awards, p.month, monthBoard) },
    week: { from: p.weekFrom, board: board(p.weekFrom, p.today) },
    // Tokens each wrote today: the office chat's payday (Thursdays) compares them.
    today: { board: board(p.today, p.today) },
    awards,
    // Damaged with no good copy: said in words, with no purse to show and the rooms left as the page has them.
    ...(kept ? { purse: purseOf(byStaff.totalWritten(), bought, book.spentEarlier), rooms: roomsOf(bought, book.trophy) } : { purse: null, damaged: OFFICE_HURT }),
    shop: shopView(bought),
    // The energy drink rounds running now, and this server's clock (the page allows for a PC whose clock differs).
    energy: { ends: energyLive(energyEnds, Date.now()), now: Date.now() },
  };
}

export const teamGet: Routes = {
  // Settings, Global roles: each role's default text now, the built-in one, and what a model is given (src/roles.ts).
  '/api/roles': async ({ res }) => json(res, 200, rolesView()),
  '/api/staff': async ({ res, url }) => json(res, 200, await staffView({ known: url.searchParams.get('known') === '1' })),
  '/api/office': async ({ res }) => json(res, 200, await officeView()),
  // The live speed window asks once a second with a GET (public/speed.js). It sat with the POSTs, so it always
  // answered Not found and the window never moved (outside audit I6, 17 Dec 2026).
  '/api/speed/live': async ({ res }) => json(res, 200, { live: speedLive ? { ...speedLive, seconds: Math.round((Date.now() - speedLive.startedAt) / 1000) } : null }),
  '/api/staff/wake': async ({ res, url }) => json(res, 200, await wakeView(url.searchParams.get('who') ?? '')),
  '/api/staff/start-day': async ({ res, url }) => {
    // ?id=<run>: how a Start the day run stands, row by row (kept in memory, the last few).
    const run = dayRuns.get(url.searchParams.get('id') ?? '');
    return run ? json(res, 200, { ...day.runView(run.rows, Date.now()), stopped: run.stopped }) : json(res, 404, { error: 'That run is not known (TOMLIN was restarted, or it is an old one).' });
  },
  '/api/home': async ({ res, url }) => {
    notifier.seen(url.searchParams.get('front') === '1');
    return json(res, 200, { ...(await homeView()), mute: mute.view(await mutes.get()), notify: { ...notifier.recent(), settings: await notifier.settings() } });
  },
};

/** POST requests answered here, by path (the body is read already). */
export const teamPost: Routes = {
  // {id, text: {prompt, examples, filesPrompt?, filesExamples?}} changes a role's default; {id, reset: true} puts back TOMLIN's own.
  '/api/roles': async ({ res, b }) => {
    try {
      if (b.reset === true) await resetRoleDefault(HOME.data, b.id);
      else await saveRoleDefault(HOME.data, b.id, b.text);
    } catch (error) {
      return json(res, 400, { error: faultWords(error) });
    }
    return json(res, 200, rolesView());
  },
  // Preview (Hire staff, Edit staff): the exact text a model is given for this role with these choices; nothing is saved.
  '/api/roles/preview': async ({ res, b }) => json(res, 200, rolePreview(b.role, { roleDefault: b.roleDefault, roleText: b.roleText })),
  '/api/office/award': async ({ res }) => {
    // Employee of the month: whoever wrote the most tokens this month so far (awarded again, it is decided again).
    const p = awardPeriods();
    const w = winnerOf(board(p.monthFrom, p.today));
    if (!w) return json(res, 400, { error: `Nobody has written anything in ${p.monthName} yet, so there is no employee of the month. Talk to a hire first, then award it.` });
    if ('tied' in w) return json(res, 400, { error: `${w.tied.map(r => r.name).join(' and ')} have written the same (${w.tied[0].out.toLocaleString('en-GB')} tokens each) in ${p.monthName}, so there is no one winner yet. Award it again once one of them is ahead.` });
    const won = w.won;
    const award: Award = { month: p.month, id: won.id, name: won.name, out: won.out, at: new Date().toISOString() };
    if (!await changeOffice(was => ({ ...was, awards: cleanAwards({ awards: [...cleanAwards(was), award] }) }))) return json(res, 400, { error: OFFICE_HURT });
    return json(res, 200, { award, ...(await officeView()) });
  },
  '/api/office/award/undo': async ({ res }) => {
    // Undo award: this month's award is taken off (the frame goes back to the month before's, or empty).
    const p = awardPeriods();
    let undone = null as Award | null;
    const ok = await changeOffice(was => {
      const u = undoAward(cleanAwards(was), p.month);
      if (!u) return undefined;
      undone = u.undone;
      return { ...was, awards: u.awards };
    });
    if (!ok) return json(res, 400, { error: OFFICE_HURT });
    if (!undone) return json(res, 400, { error: `There is no award for ${p.monthName} to undo. It may have been undone already in another window.` });
    return json(res, 200, { undone, ...(await officeView()) });
  },
  '/api/office/buy': async ({ res, b }) => {
    // The office shop: paid from the team's tokens written (src/home.ts buy says no when short or owned already).
    let said = { error: 'The shop did not answer. Try again.' } as ReturnType<typeof buy>;
    const ok = await changeOffice(was => {
      const book = cleanBook(was);
      // A paid treat needs someone here to have it (the free drinks do not ask: a node's machine works too).
      if (SHOP.some(i => i.id === b.item && i.room === 'treats' && i.price > 0) && !staff.list().length) {
        said = { error: 'Nobody is in the office to buy for: hire someone first.' };
        return undefined;
      }
      said = buy(b.item, byStaff.totalWritten(), book.bought, new Date(), { spentEarlier: book.spentEarlier, energyEnds });
      if (!('bought' in said)) return undefined;
      if (said.bought.item === 'energy') energyEnds = [...energyLive(energyEnds, Date.now()), Date.now() + ENERGY_SECONDS * 1000];
      // Something free leaves nothing to keep: it could only fill the treat list.
      return said.bought.price ? { ...was, ...bookAfter(book, said.bought) } : undefined;
    });
    if (!ok) return json(res, 400, { error: OFFICE_HURT });
    if ('error' in said) return json(res, 400, { error: said.error });
    return json(res, 200, { bought: said.bought, ...(await officeView()) });
  },
  '/api/staff': async ({ res, b }) => {
    // The id of the person this call hired (a program picking its new hire by name could get an older one of that name).
    let hired: string | undefined;
    try {
      if (b.action === 'hire') {
        // Someone who left before leavers were listed may still have chats or a notebook under their id: a new
        // hire of the same name gets a fresh id, not theirs.
        const had = new Set((await chats.list()).map(c => c.who));
        // Their notebook files, by the names in the memory folder (read here, so the hire does not wait on the disk);
        // Windows and macOS see one file whatever the case of its letters.
        const sameCase = (n: string) => (process.platform === 'win32' || process.platform === 'darwin' ? n.toLowerCase() : n);
        const inMemory = new Set((await readdir(join(store.dir, 'memory')).catch(() => [] as string[])).map(sameCase));
        const notebookThere = (f: string) => f.startsWith('memory/') && inMemory.has(sameCase(f.slice('memory/'.length)));
        // The model picked in Hire staff (they start on it): one of this PC's, or a linked PC's loaded one.
        if (typeof b.model === 'string' && b.model) {
          const ref = brains.parseRef(b.model);
          const kind = workKind(b.role);
          const image = kind === 'image';
          const ok = ref.kind === 'remote' ? (await store.settings()).remotes.some(r => r.id === ref.pc) && (kind !== 'video' || !!videoModel(ref.model)) : ref.kind === 'here' && (kind === 'video' ? !!videoModel(ref.id) : image ? images.has(ref.id) : chatList().some(x => x.id === ref.id));
          if (!ok) return json(res, 400, { error: `That is not a ${kind === 'video' ? 'video' : image ? 'picture' : 'chat'} model on this PC or a linked PC. Pick again from the list.` });
        }
        const made = await staff.hire(b.name, b.role, b.level, b.model,id => had.has(`staff:${id}`) || [memory.scopeFile(`staff:${id}`), memory.oldScopeFile(`staff:${id}`)].some(notebookThere), b.look, { roleDefault: b.roleDefault, roleText: b.roleText });
        hired = made.id;
        // {drawAs: true}: the new artist becomes "Draw as" (as the Hire window sets it); only someone who draws can be.
        const drawAs = drawAsChange(b.drawAs, made, (await store.settings()).imageAs);
        if (drawAs !== null) await store.saveSettings({ imageAs: drawAs });
        // The chat keeps whoever it had, and "Draw as" whoever it had: the window that hired opens the new hire's chat,
        // or picks a new artist to draw, itself (another window's choice is not changed under it). Only with the host
        // off and the host still chosen does the first hire who chats become the one chosen.
        await offHost();
      } else if (b.action === 'change') {
        const was = staff.get(String(b.id));
        // A different kind of role (chat or picture) cannot keep the other kind's model.
        // (Chat, picture and video are three kinds.)
        const change = was && b.role !== undefined && workKind(b.role) !== workKind(was.role) ? { ...b, model: null, fallback: null, style: null, group: [], active: null } : b;
        const kind = workKind(change.role ?? was?.role);
        const image = kind === 'image';
        const video = kind === 'video';
        const remotes = (await store.settings()).remotes;
        for (const k of ['model', 'fallback'] as const) {
          const v = change[k];
          if (v === undefined || v === null || v === '') continue;
          const ref = brains.parseRef(v);
          const ok = ref.kind === 'remote' ? remotes.some(r => r.id === ref.pc) && (!video || !!videoModel(ref.model)) : ref.kind === 'here' && (video ? !!videoModel(ref.id) : image ? images.has(ref.id) : chatList().some(m => m.id === ref.id));
          if (!ok) return json(res, 400, { error: `That is not a ${video ? 'video' : image ? 'picture' : 'chat'} model on this PC or a linked PC. Pick again from the list.` });
        }
        // Moving someone to another PC (the Move window: the office or the left panel): a model that will not fit that
        // PC's memory is refused, by the same rule Hire staff marks the models with (src/calc.ts ramFit).
        if (b.move === true && typeof change.model === 'string' && change.model) {
          const view = await staffView();
          const c = view.hireChoices[kind].find(x => x.id === change.model);
          if (video && c && 'videoFit' in c && c.videoFit === 'Not enough memory') {
            const pc = c.pc ? view.pcs.find(x => x.id === c.pc) : null;
            return json(res, 400, { error: `${c.label} needs about ${Math.round(c.need / 2 ** 30)} GB of graphics memory, more than the card of ${pc ? `"${pc.name}"` : 'this PC'} has. Pick a smaller video model, or another PC.` });
          }
          // A model set to load even if it does not seem to fit (its run's `force`, here or on that PC) is let through.
          if (!video && c?.ramFit === 'no' && !('force' in c && c.force)) {
            const pc = c.pc ? view.pcs.find(x => x.id === c.pc) : null;
            return json(res, 400, { error: moveWontFit(c.label, c.need, pc ? `"${pc.name}"` : 'This PC', pc ?? view.here) });
          }
        }
        // The related models a hire may also use are models on this PC (a node lends only its own).
        if (change.group !== undefined) {
          const list = Array.isArray(change.group) ? change.group : [];
          if (list.some(id => typeof id !== 'string' || video || !(image ? images.has(id) : chatList().some(m => m.id === id)))) return json(res, 400, { error: `Only ${image ? 'picture' : 'chat'} models on this PC can be in the list. Download it first, then tick it.` });
        }
        const ran = was ? { model: was.model, group: [...(was.group ?? [])], active: was.active } : null;
        const wasChat = !!was && !roleOf(was.role).kind;
        const wasDraws = !!was && roleOf(was.role).kind === 'image';
        if (b.drawAs === true && !roleOf(change.role ?? was?.role).kind) return json(res, 400, { error: 'Only a hire who draws (an artist or a designer) can be "Draw as".' });
        if (!(await staff.change(String(b.id), change))) return json(res, 404, { error: 'There is no such person on the team.' });
        // {drawAs: true | false}: they become "Draw as", or stop being it; a hire who no longer draws stops being it.
        const nowDraws = staff.get(String(b.id));
        const drawAs = nowDraws ? drawAsChange(b.drawAs, nowDraws, (await store.settings()).imageAs) : null;
        if (drawAs !== null) await store.saveSettings({ imageAs: drawAs });
        // Given another chat model: the old one is unloaded when it is idle and nobody else runs on it, so the new one
        // takes its place instead of loading beside it.
        const now = staff.get(String(b.id));
        const left = ran && wasChat && now ? modelLeft(ran, roleOf(now.role).kind ? { model: null } : now, staff.list().filter(o => o.id !== now.id && !roleOf(o.role).kind)) : null;
        // The manager (host) answers on its own model: one they shared stays loaded for the person, as on Let go.
        const hostModel = (await store.settings()).hostModel;
        const holder = left === hostModel ? null : runnerFor(left);
        if (holder?.view.state === 'connected' && !answeringBusy(holder)) {
          console.log(`Unloading ${left}: ${now!.name} was given another model and nobody else runs on it.`);
          await holder.disconnect();
        }
        // On a linked PC (moved off it): that PC is asked to let it go, as nobody may sit at it to do so.
        if (left?.startsWith('remote:') && left !== hostModel) void letGoOn(left, 'chat', usedByHire).catch(() => undefined);
        // An artist's picture model is let go the same way.
        if (ran && wasDraws && now) await pictureLeft(modelLeft(ran, roleOf(now.role).kind === 'image' ? now : { model: null }, staff.list().filter(o => o.id !== now.id && roleOf(o.role).kind === 'image')), now.name);
        // A model they left that was streamed into a USB node's memory: let go there when no hire uses it now. (`ran`:
        // what they had before; `was` is the same record as `now`, changed in place.)
        if (ran?.model && ran.model !== now?.model) void jobRoutes.freeStreamLeft(ran.model, usedByHire).catch(() => undefined);
      } else if (b.action === 'fire') {
        const was = staff.get(String(b.id));
        if (!(await staff.fire(String(b.id)))) return json(res, 404, { error: 'There is no such person on the team.' });
        // Said in the log: on 11 Dec 2026 a hire left mid-use and nothing said when (their chats became read only).
        log.info('staff', `${was?.name ?? String(b.id)} left the team (Let go); their chats are kept to read.`);
        if (was?.model) void jobRoutes.freeStreamLeft(was.model, usedByHire).catch(() => undefined);
        // Their photo stays with their chats (an id is never given out again, so nobody hired later inherits it); it
        // goes with their last chat (Clear chats from people who left, src/server/people.ts).
        if ((await store.settings()).who === 'staff:' + b.id) await setWho('standard');
        if ((await store.settings()).imageAs === b.id) await store.saveSettings({ imageAs: '' });
        // Their answer ends with them, and their chat model is unloaded when nobody else runs on it. A stopped answer
        // takes a moment to let go of its runner; one still busy then (someone else's) keeps the model loaded.
        stopChats(a => a.who === `staff:${String(b.id)}`);
        const left = was && !roleOf(was.role).kind ? modelLeft(was, { model: null }, staff.list().filter(o => !roleOf(o.role).kind)) : null;
        const hostModel = (await store.settings()).hostModel;
        const holder = left === hostModel ? null : runnerFor(left);
        for (let i = 0; i < 20 && holder && answeringBusy(holder); i++) await new Promise(r => setTimeout(r, 100));
        if (holder?.view.state === 'connected' && !answeringBusy(holder)) {
          console.log(`Unloading ${left}: ${was!.name} left the team and nobody else runs on it.`);
          await holder.disconnect();
        }
        // On a linked PC: that PC is asked to let it go; an artist's picture model is let go too.
        if (left?.startsWith('remote:') && left !== hostModel) void letGoOn(left, 'chat', usedByHire).catch(() => undefined);
        if (was && roleOf(was.role).kind === 'image') await pictureLeft(modelLeft(was, { model: null }, staff.list().filter(o => roleOf(o.role).kind === 'image')), was.name);
      } else if (b.action === 'order') {
        // The left panel's Staff list, dragged into a new order: kept in staff.json, so every list follows it.
        await staff.order(b.ids);
      } else return json(res, 400, { error: 'Unknown staff action.' });
    } catch (error) {
      return json(res, 400, { error: faultWords(error) });
    }
    return json(res, 200, { ...(await staffView()), who: whoList(), settings: publicSettings(await store.settings()), ...(hired ? { hired } : {}) });
  },
  '/api/staff/wake': async ({ res, b }) => {
    const r = await wake(String(b.who ?? ''), String(b.model ?? ''));
    return json(res, r.status, r.body);
  },
  '/api/staff/start-day': async ({ res, b }) => {
    const r = await startDay(b);
    return json(res, r.status, r.body);
  },
  '/api/staff/start-day/stop': async ({ res, b }) => {
    // Stop following: the loads not started yet are not started; one under way goes on.
    const run = dayRuns.get(String(b.id ?? ''));
    if (!run) return json(res, 404, { error: 'That run is not known (TOMLIN was restarted, or it is an old one).' });
    run.stopped = true;
    day.stopRows(run.rows);
    return json(res, 200, { ...day.runView(run.rows, Date.now()), stopped: true });
  },
  '/api/staff/backup': async ({ res, b }) => {
    // "Backup when a PC is off": once, until the first choice answers again, or always (it becomes their first choice:
    // no standing fallback is kept).
    const m = staff.get(String(b.id ?? ''));
    if (!m) return json(res, 404, { error: 'That person is no longer on the team.' });
    const ref = String(b.ref ?? '');
    if (!(await jobRoutes.backupChoices(m)).choices.some(c => c.ref === ref)) return json(res, 400, { error: 'That backup cannot answer now (the PC went off, or the model no longer fits). Pick another.' });
    const how = b.for === 'always' ? 'always' : b.for === 'back' ? 'back' : 'once';
    await staff.change(m.id, how === 'always' ? { model: ref, cover: null } : { cover: { ref, once: how === 'once' } });
    return json(res, 200, { ok: true, staff: staff.get(m.id) });
  },
  '/api/speed/test': async ({ res, b }) => {
    const r = await speedTest(b);
    return json(res, r.status, r.body);
  },
  // The test window's Stop: ends the speed test running now (its load, its prompt; a model it loaded is let go again).
  // The test's own call answers "The test was stopped." once it has ended (P8-97).
  '/api/speed/stop': async ({ res }) => json(res, 200, { stopped: stopSpeedTest() }),
  '/api/staff/audition': async ({ res, b }) => {
    const r = await audition(String(b.id), b.ref);
    return json(res, r.status, r.body);
  },
};
