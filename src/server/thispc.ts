// This PC and the linked ones: memory now, the Nodes page, reading speeds and the calculator.
import * as picmemory from '../picmemory.ts';
import { open, readdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { hostname } from 'node:os';
import { diskOf, modelRoom, partsPresent, removeWhy, sameCopy, unproved } from '../carry.ts';
import * as cleanup from '../cleanup.ts';
import { lockedNow } from '../backuphooks.ts';
import { assignedTo, staffLines } from '../assigned.ts';
import { nowModel } from '../staff.ts';
import { writeAtomic } from '../atomic.ts';
import { readings, streamChat } from '../engine.ts';
import { workerName } from '../home.ts';
import * as calc from '../calc.ts';
import { memoryBar } from '../nodes.ts';
import * as nodestaff from '../nodestaff.ts';
import { hereKey, pcKey } from '../speed.ts';
import { keepBig, type ReadFigure } from '../layers.ts';
import { DATA_DIR, type Routes, byModel, chatModels, modelsHome, hardware, hidden, json, lastUsed, sampler, shortName, speeds, staff, store } from './core.ts';
import { modelsDone } from '../modelsdone.ts';
import { drawings } from '../images.ts';
import { chatList, images, main, runnerFor, runners, watchedPids } from './panes.ts';
import { answeringBusy, endAnswer, takeChat } from './answering.ts';
import { pcWarnings } from '../pcwarnings.ts';
import { lastLines, log, notSaved } from '../log.ts';
import { jobRoutes } from './jobs.ts';
import { hostPinsHere } from './locks.ts';
import { memoryLow } from '../jobrun/maxnode.ts';
import { copiesWords, onShow, partPaths, sameFiles } from '../models.ts';
import { gbText } from '../bytes.ts';
import { diskFacts } from './slowdisk.ts';
import { testingWords } from './finder.ts';
import { makeNow, readMake } from '../pcmake.ts';
import { nvStateNow, nvWords } from '../nvstate.ts';
import { heldRefresh, seedingWhy } from '../torrentdirs.ts';
import { GPU_BUSY } from '../pcbusy.ts';
import { recordNow } from './speedrecs.ts';
/** A stick's NVIDIA driver state ('' on any other PC, and on a stick with no NVIDIA card). */
const stickNv = () => (process.platform === 'linux' && process.env.TOMLIN_USB_NODE ? nvStateNow() : '');

// Read once in the background, so the first hello after start may not have it yet.
void readMake().catch(() => undefined);

// ---- Nodes: this PC and the linked ones, their memory, and which models stay loaded ----

/** This PC's memory now, from the sampler: RAM and the graphics card, and what each loaded model holds. */
/** The chat model files kept in this PC's folder in RAM (src/memmodels.ts) and not loaded now (`loaded`: the ids that are), for the RAM bar. */
function inRamModels(loaded: string[]): { name: string; bytes: number }[] {
  if (!chatModels.memory) return [];
  return chatModels.list().filter(m => m.memory === true && !loaded.includes(m.id)).map(m => ({ name: m.id.replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/i, ''), bytes: m.bytes }));
}

export function memoryNow() {
  // The sampler measures only the processes it is told to watch (a worker PC may have no page open to tell it).
  sampler.watch(watchedPids());
  // As last read: a linked PC's hello asks for this once a minute, which is no reason to read the card every second (a
  // page open here reads `latest` once a second, which does).
  const snap = sampler.last;
  // Every chat runner (two or more chat models can be loaded) and the image pane.
  const held = [...runners.map(p => ['chat', p] as const), ['image', images.pane] as const].flatMap(([name, pane]) => {
    const v = pane.view;
    if (!v.model || (v.state !== 'connected' && v.state !== 'loading')) return [];
    const use = v.pid ? snap.processes[v.pid] : undefined;
    // Not measured yet (the sampler starts on a new process, or Windows was slow to answer): the file size, said as "about".
    const file = name === 'chat' ? chatModels.list().find(m => m.id === v.model)?.bytes : images.list().find(m => m.id === v.model)?.bytes;
    const measured = !!use?.ram;
    return [{ pane: name, id: v.model, name: String(v.modelName ?? v.model).replace(/\s*[(+].*$/, ''), ram: measured ? use!.ram : file ?? 0, measured, gpu: use?.gpuDedicated ?? 0, state: v.state }];
  });
  const gpu = snap.gpu && snap.gpu.total && !snap.gpu.shared ? { name: snap.gpu.name, total: snap.gpu.total, used: snap.gpu.used } : null;
  // Every graphics card with memory of its own (the bar above shows one): a model can be spread over two or more.
  const own = hardware.gpus.filter(g => !g.integrated && (g.total ?? 0) > 0);
  return {
    // Lending with free RAM under the aim: told in the hello, for the host's next load (src/maxlend.ts MemoryWatch).
    ...(memoryLow() ? { low: true } : {}),
    // `list`: each card by name, the one TOMLIN uses first (src/hardware.ts strongestFirst), for the PC window.
    cards: { count: own.length, total: own.reduce((n, g) => n + (g.total ?? 0), 0), list: own.map(g => ({ name: g.name, total: g.total ?? 0 })) },
    // An NVIDIA card is in it, but not its driver (src/hardware.ts nvidiaNoDriver): the PC window says how to put it in.
    ...(hardware.nvidiaNoDriver ? { noDriver: true } : {}),
    // On a Bootable USB stick: its NVIDIA driver as its start script left it (src/nvstate.ts), for its window on the admin PC.
    ...(stickNv() ? { nvidia: stickNv(), nvidiaSays: nvWords(stickNv()) } : {}),
    // The computer's own name (Windows'), sent in the hello: two linked PCs both called "Worker PC" are told apart by it.
    computer: hostname().slice(0, 40),
    // Its maker and model ("HP EliteDesk 800 G1 SFF"), read once at start (src/pcmake.ts): a linked PC's suggested name.
    ...(makeNow() ? { make: makeNow() } : {}),
    ram: { total: snap.ram.total, used: snap.ram.used, bar: memoryBar(snap.ram.total, snap.ram.used, held.map(h => ({ name: h.name, bytes: h.ram })), process.platform, inRamModels(held.map(h => h.id))) },
    gpu: gpu ? { ...gpu, bar: memoryBar(gpu.total, gpu.used, held.map(h => ({ name: h.name, bytes: h.gpu }))) } : null,
    held,
    // Live load as last read (2.2.84), for an app's GET /app/v1/pcs: the CPU's use, the card's use, and whether another
    // program (not TOMLIN's models) keeps the card busy (src/pcbusy.ts GPU_BUSY).
    // models: the card's busy share TOMLIN's own models use (a node's lock screen: "TOMLIN is using").
    load: { cpu: Math.round(snap.cpu.percent), gpu: snap.gpu?.busy ?? null, models: snap.gpu?.models ?? null, otherGpu: snap.gpu?.busy != null && snap.gpu.busy - (snap.gpu.models ?? 0) >= GPU_BUSY },
  };
}

// ---- What can this PC run? (src/calc.ts) ----

/** This PC as the calculator reads it: RAM, the graphics card and its own memory, physical cores. */
function thisPcHardware(): calc.Hardware {
  // The strongest card: the list is kept strongest first (src/hardware.ts strongestFirst).
  const card = hardware.gpus.find(g => !g.integrated && (g.vendor === 'nvidia' || g.vendor === 'amd'));
  const builtin = hardware.gpus.some(g => g.integrated);
  return { ram: hardware.ram, vram: card?.total ?? 0, card: card ? (card.vendor as 'nvidia' | 'amd') : builtin ? 'builtin' : 'none', cores: hardware.cores };
}

// ---- Reading speed (PLAN F10 G1b): how fast each chat model reads its prompt on this PC ----
// llama.cpp reports it with every answer; the latest real figure (128 word-pieces read or more, so the start-up cost
// does not swamp it) is kept per model in data/reading.json. The context picker turns it into "about N min to read a
// full context here". A smaller sample does not replace a figure from one over 4x its size.
// `big`: the latest read of 1,000 tokens or more (src/layers.ts keepBig), the figure a long chat's layers size from.
const READ_FILE = () => join(DATA_DIR, 'reading.json');
type Reading = { perSecond: number; tokens: number; at: string; big?: ReadFigure };
let readSpeeds: Record<string, Reading> | null = null;
export function readSpeedsNow(): Record<string, Reading> {
  if (!readSpeeds) {
    try {
      const got = JSON.parse(readFileSync(READ_FILE(), 'utf8')) as unknown;
      readSpeeds = got && typeof got === 'object' && !Array.isArray(got) ? (got as Record<string, Reading>) : {};
    } catch {
      readSpeeds = {};
    }
  }
  return readSpeeds;
}
readings.answered = (model, s) => {
  const entry = chatModels.list().find(m => m.id === model);
  // The model's name from its file (a model entry has no name of its own), as everywhere else on the page.
  if (entry) speeds.add(hereKey(model), shortName(entry.file.split('/').pop()!.replace(/\.gguf$/i, '')), 'this PC', s, 'answer');
};
drawings.drawn = model => lastUsed.touch(model);
readings.seen = (model, tokens, perSecond) => {
  if (tokens < 128 || !(perSecond > 0) || !chatModels.list().some(m => m.id === model)) return;
  const all = readSpeedsNow();
  const was = all[model];
  const at = new Date().toISOString();
  const big = keepBig(was?.big, tokens, perSecond, at);
  if (was && tokens * 4 < was.tokens && Date.now() - Date.parse(was.at) < 7 * 86_400_000) {
    if (big === was.big) return;
    all[model] = { ...was, ...(big ? { big } : {}) };
  } else all[model] = { perSecond: Math.round(perSecond * 10) / 10, tokens, at, ...(big ? { big } : {}) };
  writeAtomic(READ_FILE(), JSON.stringify(all)).catch(notSaved('reading', READ_FILE()));
};

const CALC_FILE = () => join(DATA_DIR, 'calc-test.json');
type CalcTest = { speed: number; perSecond: number; model: string; at: string };
async function calcTested(): Promise<CalcTest | null> {
  try {
    const t = JSON.parse(await readFile(CALC_FILE(), 'utf8')) as CalcTest;
    return typeof t.speed === 'number' && t.speed > 0 ? t : null;
  } catch {
    return null;
  }
}

/** The fastest picture this PC has drawn (512 px, 4 steps), from the Images pane's own timings. */
async function pictureMeasured(): Promise<number | null> {
  const t = Object.values((await store.settings()).timings).filter(x => x.perStep > 0);
  return t.length ? Math.round(Math.min(...t.map(x => x.perStep * 4 + (x.decode || 0)))) : null;
}

/** The hardware typed in, kept to sane numbers. */
function calcHardware(b: Record<string, unknown>): calc.Hardware {
  const num = (v: unknown, lo: number, hi: number, d: number) => (Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
  const card = ['none', 'builtin', 'nvidia', 'amd'].includes(String(b.card)) ? (String(b.card) as calc.Hardware['card']) : 'none';
  return { ram: num(b.ramGB, 1, 1024, 8) * calc.GB, vram: card === 'nvidia' || card === 'amd' ? num(b.vramGB, 0, 192, 0) * calc.GB : 0, card, cores: Math.round(num(b.cores, 1, 128, 4)), cardSpeed: b.cardSpeed ? num(b.cardSpeed, 10, 4000, 0) || undefined : undefined };
}

async function calcView() {
  const tested = await calcTested();
  const here = chatList().map(m => ({ name: workerName(m.name), bytes: m.bytes }));
  return { thisPc: thisPcHardware(), cpuName: hardware.cpuName, cards: calc.CARDS, tested, here, postWords: calc.POST_WORDS };
}

/** Estimates for the hardware in `b`; `b.thisPc` true uses this PC's test and measured pictures. */
async function calcRows(b: Record<string, unknown>) {
  const hw = calcHardware(b);
  const mine = b.thisPc === true;
  const tested = mine ? (await calcTested())?.speed : undefined;
  const here = chatList();
  // This PC's own models first (marked "on this PC"), then the usual ones it does not have.
  const key = (n: string) => n.toLowerCase().replace(/[^a-z0-9.]/g, '');
  const own = here.map(m => ({ name: workerName(m.name), bytes: m.bytes, here: true, measured: calc.CHAT_MODELS.find(c => key(c.name) === key(workerName(m.name)))?.measured }));
  const ownKeys = new Set(own.map(m => key(m.name)));
  const list: calc.ChatModel[] = [...own, ...calc.CHAT_MODELS.filter(m => !ownKeys.has(key(m.name)))];
  const pic = mine ? await pictureMeasured() : null;
  return {
    chat: calc.chatRows(list, hw, tested).map(r => ({ ...r, postText: r.post ? `${calc.timeText(r.post.mid)} (${calc.timeText(r.post.low)}-${calc.timeText(r.post.high)})` : null })),
    picture: (() => {
      const r = calc.pictureRow(hw, pic ? { seconds: pic, on: 'this PC' } : undefined);
      return { ...r, text: r.seconds ? (r.basis === 'measured' ? calc.timeText(r.seconds.mid) : `${calc.timeText(r.seconds.mid)} (${calc.timeText(r.seconds.low)}-${calc.timeText(r.seconds.high)})`) : null };
    })(),
  };
}

/** "Test this PC": 120 tokens on the connected chat model (10 s for a 0.8B here, about 2 min for a 9B on a CPU); its speed becomes this PC's CPU figure. */
async function calcTest() {
  const runner = main();
  if (runner.view.state !== 'connected' || !runner.worker.base) return { status: 409, body: { error: 'Connect a chat model first (the smallest is quickest), then press Test again.' } };
  if (answeringBusy(runner)) return { status: 409, body: { error: 'The chat model is answering something. Wait for it to finish, then press Test again.' } };
  if (runner.view.device && runner.view.device !== 'cpu') return { status: 409, body: { error: 'This model runs on the graphics card, so it would not measure the CPU. Connect one on the CPU (Run on: CPU), then press Test.' } };
  const entry = chatModels.list().find(m => m.id === runner.view.model);
  if (!entry) return { status: 409, body: { error: 'The connected model could not be read. Connect it again, then press Test.' } };
  const ac = new AbortController();
  takeChat(ac, runner, '', '', 'A speed test of this PC');
  const timer = setTimeout(() => ac.abort(), 150_000);
  try {
    const r = await streamChat(runner.worker.base, runner.view.model ?? '', [{ role: 'user', content: 'Write about 150 words on why people bake their own bread. Plain sentences.' }], () => undefined, ac.signal, 120);
    if (!r.perSecond) return { status: 500, body: { error: 'The model did not report its speed. Try again.' } };
    const t: CalcTest = { speed: calc.testedSpeed(r.perSecond, entry.bytes), perSecond: Math.round(r.perSecond * 10) / 10, model: workerName(runner.view.modelName ?? entry.file), at: new Date().toISOString() };
    await writeAtomic(CALC_FILE(), JSON.stringify(t));
    return { status: 200, body: t };
  } catch (error) {
    return { status: 500, body: { error: `The test stopped part-way: ${(error as Error).message}. Try again.` } };
  } finally {
    clearTimeout(timer);
    endAnswer(ac);
  }
}

/**
 * Every model on this PC (This PC: models and updates, and the PC window): its size, the memory it needs loaded (`need`, a chat
 * model's at an 8K context; a picture model's is about its file), whether it fits this PC (`fit`), loaded or not, its
 * speed, Hide, and who works on it.
 */
export function modelsHere() {
  const loadedNow = (id: string) => runnerFor(id)?.view.state === 'connected';
  // The same file found twice (TOMLIN's folder and the other folder): one row, the one loaded or worked on if either is.
  const twins = sameFiles(chatModels.list(), ids => ids.find(loadedNow) ?? ids.find(id => usersOf(id).length > 0));
  const chats = chatList().filter(m => onShow(m.id, twins));
  const pictures = images.list().filter(x => x.installed);
  // Every id of a model shown once: its hires are counted over all of them.
  const idsOf = (id: string) => twins.get(id)?.ids ?? [id];
  return [
    ...chats.map(m => ({ id: m.id, name: m.name.replace(/\s*[(+].*$/, ''), kind: 'chat' as const, bytes: m.bytes, need: Math.round(calc.chatNeed(m.bytes)), fit: m.fit.level, loaded: idsOf(m.id).some(loadedNow), speed: speeds.get(hereKey(m.id)), record: recordNow(m.id), hidden: hidden.has(m.id), ollama: m.where === 'ollama', usedBy: [...new Set(idsOf(m.id).flatMap(usersOf))], staffNote: staffLines({ mine: idsOf(m.id).flatMap(id => assignedTo(staff.list(), id)) }).note, copiesNote: copiesWords(twins.get(m.id)?.ids ?? [], m.id, chatModels.other()), incomplete: m.incomplete, disk: diskFacts('chat', m.id, m.bytes) })),
    ...pictures.map(m => ({ id: m.id, name: m.name, kind: 'image' as const, bytes: m.bytes, need: m.bytes, fit: m.fit.level, loaded: images.pane.view.model === m.id && images.pane.view.state === 'connected', speed: null, hidden: hidden.has(m.id), ollama: false, usedBy: usersOf(m.id), staffNote: staffLines({ mine: assignedTo(staff.list(), m.id) }).note, disk: diskFacts('image', m.id, m.bytes) })),
  ];
}

/** This PC's processor, as the PC window's Specifications show it. */
export const cpuHere = () => ({ name: hardware.cpuName, cores: hardware.cores, threads: hardware.threads, ...(hardware.sockets ? { sockets: hardware.sockets } : {}) });

async function nodesView() {
  const s = await store.settings();
  const share = jobRoutes.shareView();
  return {
    name: share.name,
    memory: memoryNow(),
    models: modelsHere(),
    idle: { chat: s.chat.idleMinutes, image: s.image.idleMinutes },
    // This PC as a node: whether it is shared, its setup and the models it lets linked PCs use.
    share,
    // The linked hosts that gave this PC a host PIN (src/hostpin.ts), by the ids of the links shown: its owner can take one away.
    hostPins: hostPinsHere(share.paired.map(x => x.id)),
  };
}

// ---- Hide and Delete (Models on this PC) ----

/** The hires who work on a model of this PC (as their first choice, their backup, or the model they are on now). */
function usersOf(id: string): string[] {
  return staff.list().filter(m => m.model === id || m.fallback === id || nowModel(m) === id).map(m => m.name);
}

/** The files a model of this PC is kept in, or why it cannot be deleted from here. */
/** filesOf, with a model kept for seeding (in a torrents folder, src/torrentdirs.ts) refused: never deleted or moved by TOMLIN. */
async function filesOf(kind: unknown, id: string): Promise<{ name: string; files: string[] } | { error: string; status: number }> {
  const got = await filesOfAny(kind, id);
  if ('error' in got) return got;
  await heldRefresh();
  const seeding = seedingWhy(got.name, got.files);
  return seeding ? { status: 409, error: seeding } : got;
}

async function filesOfAny(kind: unknown, id: string): Promise<{ name: string; files: string[] } | { error: string; status: number }> {
  if (kind === 'image') {
    const m = images.registry.get(id);
    if (!m || m.kind !== 'image' || !images.registry.installed(m)) return { status: 404, error: 'That picture model is not on this PC any more.' };
    if (images.pane.view.model === id && (images.pane.view.state === 'connected' || images.pane.view.state === 'loading')) return { status: 409, error: `${m.name} is loaded now: press Drop in the top bar first, then Delete.` };
    // A file another installed picture model also uses stays.
    const others = new Set(images.registry.models.filter(o => o.id !== id && images.registry.installed(o)).flatMap(o => o.files.map(f => images.registry.filePath(o, f).toLowerCase())));
    return { name: m.name, files: m.files.map(f => images.registry.filePath(m, f)).filter(p => !others.has(p.toLowerCase())) };
  }
  const m = chatModels.list().find(x => x.id === id);
  if (!m) return { status: 404, error: 'That model is not on this PC any more.' };
  const name = basename(m.file).replace(/\.gguf$/i, '');
  if (m.where === 'ollama') return { status: 409, error: `${m.file} is kept by Ollama, so it is removed in Ollama: in a command window, type: ollama rm ${m.file}` };
  const p = runnerFor(id)?.view.state;
  if (p === 'connected' || p === 'loading') return { status: 409, error: `${name} is loaded now: press Drop in the top bar first, then Delete.` };
  // A speed test unloads and loads it again between its tries: not loaded for a moment is not free to delete.
  if (testingWords(id)) return { status: 409, error: `A speed test is running on ${name}: stop it (or let it end) first, then Delete.` };
  const path = chatModels.path(id);
  if (!path) return { status: 404, error: 'That model is not on this PC any more.' };
  let names: string[] = [];
  try {
    names = await readdir(dirname(path));
  } catch {
    return { status: 404, error: 'That model\'s folder cannot be read now.' };
  }
  return { name, files: partsPresent(basename(path), names).map(n => join(dirname(path), n)) };
}

/** True when another program holds the file open (Windows then refuses to open it for writing). */
async function heldOpen(path: string): Promise<boolean> {
  try {
    await (await open(path, 'r+')).close();
    return false;
  } catch (e) {
    return ['EBUSY', 'EPERM', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '');
  }
}

/** Why a model of this PC cannot be deleted now (hidden, loaded, kept by Ollama, not here); '' when it can. Changes nothing. */
export async function removeBlock(kind: unknown, id: string): Promise<string> {
  if (hidden.has(id)) return 'That model is hidden, which keeps it from being removed. Press Unhide first.';
  const got = await filesOf(kind, id);
  return 'error' in got ? got.error : lockedNow(got.files);
}

/**
 * Deletes a model's files from this PC: for its own Models page and for a linked PC that asks over the link (src/jobrun/node.ts,
 * after the owner's "Accept models from linked PCs" tick). A hidden model, a loaded one and one Ollama keeps are refused,
 * with the reason; nothing but ids crosses, and the files come from this PC's own model list.
 * `proved`: the end of a move (here or on the PC it went to), the file names that move copied and checked. Only those may
 * go: when any other file of the model is here (a part that never left), nothing is deleted and that is said.
 */
export async function deleteModelHere(kind: unknown, id: string, proved?: string[]): Promise<{ status: number; body: Record<string, unknown> }> {
  if (hidden.has(id)) return { status: 409, body: { error: 'That model is hidden, which keeps it from being deleted. Press Unhide first, then Delete.' } };
  const got = await filesOf(kind, id);
  if ('error' in got) return { status: got.status, body: { error: got.error } };
  // A backup on a backup drive (its list names a file): copied, never deleted, also at the end of a move.
  const lock = await lockedNow(got.files);
  if (lock) return { status: 409, body: { error: lock } };
  if (proved) {
    const left = unproved(got.files, proved);
    if (left.length) return { status: 409, body: { error: `${got.name} was not deleted here: the move copied and checked ${proved.length} file${proved.length === 1 ? '' : 's'}, and ${left.length === 1 ? `${left[0]} is` : `${left.length} other files (${left.join(', ')}) are`} here too. Nothing was deleted.` } };
  }
  const parts = got.files.length > 1;
  // A file another program holds open is found before anything goes, so a split model is never left with some parts deleted.
  const held: string[] = [];
  for (const f of got.files) if (await heldOpen(f)) held.push(basename(f));
  // The other whole copies, as last listed, before any file goes (said after: the model stays when one does).
  const mine = new Set(got.files.map(f => f.toLowerCase()));
  const others = kind === 'chat' && !proved ? chatModels.copiesOf(id).filter(p => !mine.has(p.toLowerCase())) : [];
  if (held.length) return { status: 409, body: { error: `${got.name} was not deleted: ${parts ? `the part${held.length === 1 ? '' : 's'} ${held.join(', ')} ${held.length === 1 ? 'is' : 'are'}` : `${held[0]} is`} open in another program. Close that program, then try again. Nothing was deleted.` } };
  const gone: string[] = [];
  for (const f of got.files) {
    try {
      await rm(f, { force: true });
      gone.push(basename(f));
    } catch (e) {
      chatModels.forget();
      const left = got.files.map(x => basename(x)).filter(n => !gone.includes(n));
      const said = (e as Error).message.split('\n')[0].slice(0, 160);
      return { status: 500, body: { error: parts && gone.length
        ? `${got.name} was only partly deleted: the part${gone.length === 1 ? '' : 's'} ${gone.join(', ')} ${gone.length === 1 ? 'was' : 'were'} deleted, and ${left.join(', ')} could not be (${said}). The model cannot be loaded now: close any program using it, then press Delete again to remove the rest.`
        : `${got.name} could not be deleted: ${said}. Nothing was deleted. Close any program using it, then try again.` } };
    }
  }
  chatModels.forget();
  // Its use is kept while another copy keeps the model here.
  if (!others.length) lastUsed.forget(id);
  // A picture model held in memory: its record goes with its files (src/picmemory.ts).
  if (kind === 'image') picmemory.forget(chatModels.memory, id);
  // Said in this PC's own log, whoever asked (this PC's page, or a linked PC at the end of a move): outside audit G6.
  log.info('storage', `${got.name} was deleted from this PC${proved?.length ? ` (the end of a move: ${proved.length} checked file${proved.length === 1 ? '' : 's'})` : ''}.`);
  // Another whole copy (Model storage shows it on its drive): the model stays under the same name, and its staff load
  // that one; a copy in another program's folder is listed as a model of its own, so its staff are told theirs is gone.
  const from = cleanup.driveOf(got.files[0] ?? '') || 'that drive';
  if (kind === 'chat' && !proved && others.length) {
    const left = chatModels.path(id);
    if (left) return { status: 200, body: { ok: true, said: `${got.name} was deleted from ${from}. Its copy on ${cleanup.driveOf(left) || dirname(left)} stays, and staff given it use that one now.` } };
    return { status: 200, body: { ok: true, said: `${got.name} was deleted from ${from}. A copy stays in ${dirname(others[0])}, another program's folder, which TOMLIN lists as a model of its own: staff given it now say their model is gone. Pick that copy for them in Edit staff.` } };
  }
  return { status: 200, body: { ok: true, said: `${got.name} was deleted from this PC.` } };
}

/** A copy this size or less is read through for a delete while it waits; a bigger one in the background (R2). */
const PROVE_NOW = 4 * 2 ** 30;

/**
 * Deletes the other whole copy of a chat model on drive `drive` of this PC (Model storage's Delete on a drive marked
 * "another copy"), never the copy TOMLIN lists: when `drive` is the listed copy's drive, the ordinary delete runs. Only
 * while the listed copy stays whole, with every part of the same name and size, so the model and its staff keep working
 * from it (a load picks the fastest whole copy, src/models.ts loadPath). Refused as the ordinary delete is: loaded, in a
 * speed test, hidden, seeding, or a file open in another program.
 */
export async function deleteCopyHere(kind: unknown, id: string, drive: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const want = cleanup.driveOf(drive);
  if (!want || drive.trim().length > 3) return { status: 400, body: { error: 'Say which drive, as a letter (for example C:).' } };
  if (kind !== 'chat') return deleteModelHere(kind, id);
  if (hidden.has(id)) return { status: 409, body: { error: 'That model is hidden, which keeps it from being deleted. Press Unhide first, then Delete.' } };
  const got = await filesOfAny(kind, id);
  if ('error' in got) return { status: got.status, body: { error: got.error } };
  const base = chatModels.path(id);
  if (!base) return { status: 404, body: { error: 'That model is not on this PC any more.' } };
  if (cleanup.driveOf(base) === want) return deleteModelHere(kind, id);
  const there = chatModels.copiesOf(id).filter(p => p.toLowerCase() !== base.toLowerCase() && cleanup.driveOf(p) === want);
  if (!there.length) return { status: 404, body: { error: `${got.name} has no other copy on ${want} now. Press Look again if the page is old.` } };
  if (there.length > 1) return { status: 409, body: { error: `${got.name} has ${there.length} copies on ${want}, in ${there.map(p => dirname(p)).join(' and ')}. Delete the one you do not want in File Explorer. Nothing was deleted.` } };
  const match = await sameCopy(base, there[0]);
  if (match.why === 'keep') return { status: 409, body: { error: `${got.name} was not deleted from ${want}: the copy on ${cleanup.driveOf(base)} is not whole now (a part is missing), so this one may be the only good copy. Nothing was deleted.` } };
  if (match.why === 'gone') return { status: 409, body: { error: `${got.name} on ${want} could not be read whole now. Nothing was deleted.` } };
  if (match.why === 'differ') return { status: 409, body: { error: `${got.name} on ${want} is not the same as the copy on ${cleanup.driveOf(base)} (its parts or sizes differ). Nothing was deleted.` } };
  if (!('files' in match)) return { status: 409, body: { error: `${got.name} on ${want} could not be checked. Nothing was deleted.` } };
  const files = match.files;
  const lock = await lockedNow(files);
  if (lock) return { status: 409, body: { error: lock } };
  // Names and sizes are not enough: the copy that stays could be damaged at the same size, or another version (R2).
  // Both are held byte for byte (each part's SHA-256, remembered, src/copyproof.ts) before this one goes.
  const keepParts = partPaths(basename(base), files.length > 1 ? files.length : undefined).map(n => join(dirname(base), n));
  const keepOf = (f: string) => keepParts.find(k => basename(k).toLowerCase() === basename(f).toLowerCase()) ?? '';
  const pairs = files.map(keepOf);
  let same = pairs.every(Boolean) ? chatModels.proof.said(pairs, files) : false;
  if (same === undefined) {
    const bytes = (await Promise.all(files.map(f => stat(f).then(s => s.size, () => 0)))).reduce((n, x) => n + x, 0);
    // A small model is read through now; a big one in the background, and Delete is pressed again once it is proved.
    if (bytes <= PROVE_NOW) same = await chatModels.proof.prove(pairs, files);
    else {
      chatModels.proof.later(pairs, files);
      return { status: 409, body: { error: `${got.name} was not deleted from ${want} yet: TOMLIN is first reading both copies through to prove they are the same byte for byte (${gbText(bytes * 2)} to read; it pauses while a model loads or answers, or a speed test runs). Press Delete again in a few minutes. Nothing was deleted.` } };
    }
  }
  if (same !== true) return { status: 409, body: { error: `${got.name} on ${want} is not the same as the copy on ${cleanup.driveOf(base)}: their names and sizes match, but their bytes differ, so one of them may be damaged or another version. Check both before you delete either. Nothing was deleted.` } };
  await heldRefresh();
  const seeding = seedingWhy(got.name, files);
  if (seeding) return { status: 409, body: { error: seeding } };
  const parts = files.length > 1;
  const held: string[] = [];
  for (const f of files) if (await heldOpen(f)) held.push(basename(f));
  if (held.length) return { status: 409, body: { error: `${got.name} was not deleted from ${want}: ${parts ? `the part${held.length === 1 ? '' : 's'} ${held.join(', ')} ${held.length === 1 ? 'is' : 'are'}` : `${held[0]} is`} open in another program. Close that program, then try again. Nothing was deleted.` } };
  const done: string[] = [];
  for (const f of files) {
    try {
      await rm(f, { force: true });
      done.push(basename(f));
    } catch (e) {
      chatModels.forget();
      const left = files.map(x => basename(x)).filter(n => !done.includes(n));
      const said = (e as Error).message.split('\n')[0].slice(0, 160);
      return { status: 500, body: { error: done.length
        ? `${got.name} on ${want} was only partly deleted: ${done.join(', ')} ${done.length === 1 ? 'was' : 'were'} deleted, and ${left.join(', ')} could not be (${said}). The copy on ${cleanup.driveOf(base)} is whole and still used. Close any program using the rest, then press Delete again.`
        : `${got.name} could not be deleted from ${want}: ${said}. Nothing was deleted.` } };
    }
  }
  chatModels.forget();
  log.info('storage', `${got.name}: the copy on ${want} (${dirname(there[0])}) was deleted; the copy on ${cleanup.driveOf(base)} stays.`);
  return { status: 200, body: { ok: true, said: `${got.name} was deleted from ${want}. Its copy on ${cleanup.driveOf(base)} stays, and staff given it use that one now.` } };
}

// ---- Free up space (src/cleanup.ts, public/cleanup.js) ----

/**
 * The models of this PC (or a linked PC) as Free up space lists them: ranked least used first, by category, with what
 * would be offered for a model `wanted` that does not fit. Deleting goes through /api/models/delete, one model at a time.
 */
async function cleanupView(pcId: unknown, wanted: { name: string; bytes: number } | null) {
  const here = !pcId || pcId === 'here';
  let inputs: cleanup.CleanInput[];
  let disk: { total: number; free: number } | null;
  let name = 'This PC';
  let canDelete = true;
  let why = '';
  let drive = '';
  const drives: { drive: string; total: number; free: number }[] = [];
  let mem: { total: number; free: number } | null = null;
  if (here) {
    const entries = chatModels.list();
    inputs = await Promise.all(modelsHere().map(async m => {
      const got = await filesOf(m.kind, m.id);
      const files = 'files' in got ? got.files : [];
      let size = 0;
      let at: number | null = null;
      for (const f of files) {
        try {
          const s = await stat(f);
          size += s.size;
          at = Math.max(at ?? 0, s.mtimeMs);
        } catch {
          // A part gone from the disk: the size counts what is there.
        }
      }
      // The drive the files are really on: a model kept on D: and linked into a models folder on C: frees D:, not C:.
      const real = files[0] ? await realpath(files[0]).catch(() => files[0]) : '';
      const drive = cleanup.driveOf(real);
      const shown = cleanup.driveOf(files[0] ?? '');
      return { id: m.id, name: m.name, kind: m.kind, file: m.kind === 'chat' ? entries.find(e => e.id === m.id)?.file : undefined, bytes: size || m.bytes, usedAt: lastUsed.get(m.id), installedAt: at, loaded: m.loaded, hidden: m.hidden, ollama: m.ollama, usedBy: m.usedBy, files: files.map(f => basename(f)), ...(drive ? { drive } : {}), ...(drive && shown && shown !== drive ? { linkedFrom: shown } : {}) };
    }));
    // The drive new models go to (Where models are kept), and each drive that holds models: a model on D: frees
    // nothing on C:, so each is told with its own free space (it showed C: only, beside models all on D:).
    const target = modelsHome.dir();
    disk = await diskOf(target);
    drive = cleanup.driveOf(target);
    for (const d of [...new Set([drive, ...inputs.map(x => x.drive ?? '')])].filter(Boolean).sort()) {
      const got = d === drive ? disk : await diskOf(`${d}\\`);
      if (got) drives.push({ drive: d, ...got });
    }
  } else {
    const r = (await store.settings()).remotes.find(x => x.id === pcId);
    if (!r) return { status: 404, body: { error: 'That PC is no longer linked to this one. Close this window: the list on the left has the PCs linked now.' } };
    name = r.name;
    const h = await jobRoutes.hello(r, 3000).catch(() => null);
    const list = (h?.models ?? r.models ?? []) as { id: string; name: string; kind: 'chat' | 'image'; bytes: number; loaded?: boolean; busy?: boolean; hidden?: boolean; usedAt?: number }[];
    inputs = list.map(m => ({ id: m.id, name: shortName(m.name) || m.name, kind: m.kind === 'image' ? 'image' : 'chat', file: m.name, bytes: m.bytes || 0, usedAt: m.usedAt ?? null, installedAt: null, loaded: !!h && !!m.loaded, busy: !!h && !!m.busy, hidden: m.hidden === true, usedBy: [...assignedTo(staff.list(), `remote:${r.id}:${m.id}`), ...((m as { assigned?: { name: string }[] }).assigned ?? [])].map(a => a.name) }));
    // The free space of the drive that PC keeps its models on (its hello names it), not its backups drive: `disk` is
    // that one, and is used only from a PC too old to say its drives.
    const room = h ? modelRoom(h) : null;
    disk = room ? { total: room.total, free: room.free } : null;
    // A stick or Linux node keeps streamed models in memory (src/memmodels.ts): removing one frees memory, not its
    // drive. Its memory for models is said too, so "11.4 GB freed" is not followed by a drive that did not change.
    mem = h?.memModels && h.memModels.total > 0 ? { total: h.memModels.total, free: h.memModels.free } : null;
    // Removed over the link (POST /api/network/model-remove), with that PC's own tick and its app lock PIN, asked when Remove
    // is pressed. Only a real block is said, in one line: off, busy with its owner, too old, or the tick not set there.
    why = !h ? `"${r.name}" is off or not answering: its list is as last seen.`
      : h.allow && h.can.includes('model-remove') && !h.allow.receive ? `Tick "Accept models from linked PCs" on "${r.name}" (This PC) to remove models there.`
        : removeWhy({ id: r.id, name: r.name, ok: true, away: h.away, can: h.can, allow: h.allow, models: [] });
    // One full stop at the end: removeWhy's lines have none, so only a full stop is taken off, never a last letter.
    if (why) why = `${why.charAt(0).toUpperCase()}${why.slice(1).replace(/\.$/, '')}.`;
    canDelete = !why;
  }
  const rows = cleanup.prepare(inputs);
  const short = wanted && disk ? cleanup.shortBy(wanted.bytes, disk.free) : 0;
  // A model to install needs room on its drive: only models there are offered for it.
  return { status: 200, body: { pc: here ? 'here' : pcId, name, rows, disk, drive, drives, mem, spare: cleanup.SPARE, now: Date.now(), canDelete, why, wanted, short, ...cleanup.suggest(rows, short, wanted ? drive : '') } };
}

// ---- Routes ----

/** GET requests answered here, by path. */
export const thispcGet: Routes = {
  // What the models have done in the last 7 days (W2-23): chat answers and time by model and PC, pictures and their
  // seconds by size, clips and their minutes for 5 s. Read from what is kept already; nothing is measured for it.
  '/api/models/done': async ({ res }) => {
    const { clipShelf } = await import('./clips.ts');
    const { VIDEO_MODELS, shortVideoName } = await import('../videomodels.ts');
    const remotes = (await store.settings()).remotes;
    const chat = [{ key: 'here', name: 'This PC' }, ...remotes.map(r => ({ key: r.id, name: r.name }))]
      .flatMap(p => byModel.top(p.key, 7).map(x => ({ pc: p.name, model: x.model, ms: x.ms, answers: x.answers })));
    const [pictures, clips] = await Promise.all([images.gallery.all().catch(() => []), clipShelf.all().catch(() => [])]);
    const videoNames = Object.fromEntries(VIDEO_MODELS.map(m => [m.id, shortVideoName(m)]));
    return json(res, 200, modelsDone({ pictures, clips, chat, videoNames }));
  },
  '/api/nodes': async ({ res }) => json(res, 200, await nodesView()),
  '/api/calc': async ({ res }) => json(res, 200, await calcView()),
  '/api/nodes/others': async ({ res }) => json(res, 200, { cluster: jobRoutes.clusterView(), pcs: (await jobRoutes.remoteStatus()).map(r => ({ ...r, speed: r.ok && r.model ? speeds.get(pcKey(r.id, r.model)) : null, updating: jobRoutes.updatingTo(r.id), updateLater: jobRoutes.updateWaiting(r.id) })) }),
  // The meters of the linked PC an open chat's hire works on (the chat head asks every 3 s while it is on screen). The
  // hire's model there is named, so that PC keeps only it loaded, not every model it loaded for this PC. `loaded` is
  // what that PC says is loaded (null: not known); `chosen` is the hire's model there and `hire` the hire's name.
  '/api/node/stats': async ({ res, url }) => {
    const pc = String(url.searchParams.get('pc') ?? '');
    const who = String(url.searchParams.get('who') ?? '');
    const m = who.startsWith('staff:') ? staff.get(who.slice(6)) : undefined;
    return json(res, 200, { ...(await jobRoutes.nodeStats(pc, nodestaff.statsModel(m ? nowModel(m) ?? m.model : null, pc))), hire: m?.name ?? null });
  },
  // A linked PC's log, its last lines (?pc= its id or name, &lines= up to 1000, &day= one of the 7 days it keeps written
  // 2026-11-17, &find= a word): for tests across PCs and the Log part of its window. A day not in that form is refused.
  '/api/node/log': async ({ res, url }) => {
    const day = String(url.searchParams.get('day') ?? '');
    if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) return json(res, 400, { error: 'Write the day as 2026-11-17.' });
    const got = await jobRoutes.nodeLog(String(url.searchParams.get('pc') ?? ''), Number(url.searchParams.get('lines')) || 300, { day, find: String(url.searchParams.get('find') ?? '') });
    return json(res, got.state === 'gone' ? 404 : 200, got.state === 'gone' ? { ...got, error: 'There is no linked PC by that id or name.' } : got);
  },
  // The warning sign at the top right of a PC's window (src/pcwarnings.ts): today's WARN and ERROR lines of its log,
  // newest 10, each kind explained. ?pc= a linked PC's id, or 'here' for this PC. A PC that does not answer: none.
  '/api/pc/warnings': async ({ res, url }) => {
    const pc = String(url.searchParams.get('pc') ?? '');
    if (pc === 'here') return json(res, 200, pcWarnings(lastLines(1000).lines));
    const got = await jobRoutes.nodeLog(pc, 1000);
    return json(res, 200, got.state === 'on' ? pcWarnings(got.lines) : { lines: [], kinds: [], total: 0, off: true });
  },
};

/** POST requests answered here, by path (the body is read already). */
export const thispcPost: Routes = {
  '/api/calc': async ({ res, b }) => json(res, 200, await calcRows(b)),
  '/api/calc/test': async ({ res }) => {
    const r = await calcTest();
    return json(res, r.status, r.body);
  },
  // Hide or show one model: a hidden model stays on the disk (and shared, when ticked), out of the lists a model is
  // picked from until "Show hidden" is ticked, and cannot be deleted while it is hidden.
  '/api/cleanup': async ({ res, b }) => {
    const w = b.wanted && typeof b.wanted === 'object' ? (b.wanted as Record<string, unknown>) : null;
    const bytes = Number(w?.bytes);
    const r = await cleanupView(b.pc, w && Number.isFinite(bytes) && bytes > 0 ? { name: String(w.name ?? 'the new model').slice(0, 120), bytes: Math.round(bytes) } : null);
    return json(res, r.status, r.body);
  },
  '/api/models/hide': async ({ res, b }) => {
    const id = typeof b.id === 'string' ? b.id : '';
    const known = b.kind === 'image' ? images.list().some(m => m.id === id) : chatModels.list().some(m => m.id === id);
    if (!known) return json(res, 404, { error: 'That model is not on this PC any more.' });
    try {
      await hidden.set(id, b.hidden === true);
    } catch (e) {
      return json(res, 500, { error: `That could not be saved, so the model is ${hidden.has(id) ? 'still hidden' : 'still shown'}: ${(e as Error).message.split('\n')[0].slice(0, 160)}. Try again in a moment.` });
    }
    return json(res, 200, { ok: true });
  },
  // Deletes a model's files from this PC (the page asks first, naming the hires who use it).
  '/api/models/delete': async ({ res, b }) => {
    // `drive`: one drive's copy (Model storage); none deletes the copy TOMLIN lists, as before.
    const id = typeof b.id === 'string' ? b.id : '';
    const r = typeof b.drive === 'string' && b.drive ? await deleteCopyHere(b.kind, id, b.drive) : await deleteModelHere(b.kind, id);
    return json(res, r.status, r.body);
  },
  // A linked PC's own hires are retired (2.0.31): a page from before asking to switch one is told why.
  '/api/nodes/switch': async ({ res }) => {
    return json(res, 410, { error: nodestaff.RETIRED_NODE_HIRE });
  },
};
