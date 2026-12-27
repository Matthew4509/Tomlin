// The queue (src/queue.ts): pictures, projects and chat messages lined up to run by themselves, so the PCs work alone
// for hours. Kept in data/queue.json; each PC does one item at a time, items for different PCs run side by side. What
// comes back waits on Home ("Review photos for …", "Review documents for …", "Reply and answer"), written by code.
import { randomBytes } from 'node:crypto';
import { stepCount, workerRole } from '../jobs.ts';
import { join } from 'node:path';
import { readData, updateData } from '../atomic.ts';
import * as brains from '../brains.ts';
import * as Q from '../queue.ts';
import type { QItem, Queue } from '../queue.ts';
import { MESSAGE_MAX } from '../memory.ts';
import { drawsPictures, roleOf } from '../staff.ts';
import { log } from '../log.ts';
import { HOME, type Routes, chats, json, notifier, staff, staffId, store } from './core.ts';
import { expandForProject, pictureToCard, withAvoid } from './cards.ts';
import { chat, connectChat, images, loadHooks } from './panes.ts';
import type { Held } from '../loadrules.ts';
import type { QueuedLine } from '../helpers.ts';
import { answeringBusy, answeringChats, imageSpecialist } from './answering.ts';
import { jobRoutes } from './jobs.ts';
import { editHooks } from '../jobrun/actions.ts';
import { awayBusy, queuedPicture } from './pictures.ts';
import { isArtistWho } from './people.ts';
import { ridOf } from '../outbox.ts';
import { promptWhy, typedWhy } from '../images.ts';
import { videoBusy } from '../video.ts';
import { seedWhy } from '../drawrefs.ts';
import { handInOnce, replaceCopy } from './places.ts';
import { picturePrompt, stepArtist } from '../picturestep.ts';
import { queuedPictureWords } from '../chatpic.ts';
import { redoPicture } from '../redo.ts';
import { queuedMessage } from './chat.ts';
import { pickedStyle, SAMPLE_PROMPT, sampleItems, sampleStyles } from '../styles.ts';
import { keepSample, sampleSide } from './stylesamples.ts';
import { inUse } from '../pcbusy.ts';
import { choicesFor, lanesNow, type Share } from '../queuesplit.ts';

const FILE = join(HOME.data, 'queue.json');
/** Runs an agent's item (set by src/server/agents.ts at start, which imports this file). */
export const queueHooks: {
  agent: null | ((runId: string, signal: AbortSignal, st: { stage: string }) => Promise<{ state: 'done' | 'failed'; result?: string; error?: string }>);
  /** Lines cancelled or cleared on the Queue page: the agents part ends their waiting runs (AJ4). */
  linesEnded: () => void;
} = { agent: null, linesEnded: () => undefined };
/** Whether the queue was read at start: before it, no agent line is called gone. */
let queueRead = false;
/** Whether the agent line `id` is still waiting in the queue, not started (AJ8: only such a line is skipped for waiting too long). */
export function agentLineWaiting(id: string): boolean {
  return !live.has(id) && now.items.some(x => x.id === id && x.state === 'waiting');
}
/** Whether the agent line `id` is still waiting or running in the queue; null before the queue is read at start. */
export function agentLineLive(id: string): boolean | null {
  if (!queueRead) return null;
  return now.items.some(x => x.id === id && (x.state === 'waiting' || x.state === 'running'));
}
/** Why the queue holds an agent's run on this PC now (a person is using it: src/pcbusy.ts), or '' when it does not. */
export const agentHold = { why: '' };
/** The list as saved last (every change goes through `change`, which saves it). */
let now: Queue = Q.EMPTY;
/** The items running now: Stop or Cancel reaches each through its controller (the reason says which). */
const live = new Map<string, { ac: AbortController; why: 'cancel' | 'stop' | null; stage: string; step?: number; steps?: number; eta?: number | null; since: number }>();

/** Counted as each save begins and ends: a pump's read that a save went past, or overlapped, is not kept (S1-40). */
let saves = 0;
async function change(fn: (q: Queue) => void): Promise<Queue> {
  saves++;
  try {
    now = await updateData<Queue>(FILE, Q.EMPTY, raw => {
      const q = Q.cleanQueue(raw);
      fn(q);
      return q;
    }, 1, Q.FILE_SHAPE);
    return now;
  } finally {
    saves++;
  }
}
const find = (q: Queue, id: string) => q.items.find(x => x.id === id);
const newId = () => randomBytes(6).toString('hex');

// ---- Where each item runs ----

/** The artist who draws a picture item: the one named, else the first artist on the team. */
async function artistOf(it: QItem) {
  return it.as ? staff.get(it.as) ?? null : await imageSpecialist() ?? null;
}

/**
 * The lanes (PCs) an item needs now, and that PC's name: worked out from the hire's first brain, nothing asked or loaded.
 * A chat message also names its hire (`staff`), whose queue may be shared with other PCs (src/queuesplit.ts).
 */
async function lanesOf(it: QItem): Promise<{ lanes: string[]; name: string; staff?: string }> {
  const pcName = async (lane: string) => {
    if (lane === 'here') return 'this PC';
    // Two linked PCs with one name ("Worker PC") are told apart (src/brains.ts pcLabels), as the staff cards do.
    const all = (await store.settings()).remotes;
    const r = all.find(x => `pc:${x.id}` === lane);
    return r ? brains.pcLabels(all)[r.id] ?? r.name : 'a linked PC';
  };
  const ofRefs = async (refs: string[]) => {
    const lane = refs[0] ? jobRoutes.laneOfRef(refs[0]) : 'here';
    return { lanes: [lane], name: await pcName(lane) };
  };
  if (it.kind === 'picture') {
    const a = await artistOf(it);
    return ofRefs(a ? brains.refsOf(a) : []);
  }
  if (it.kind === 'agent') {
    const m = it.as ? staff.get(it.as) : undefined;
    return ofRefs(m ? brains.refsOf(m) : []);
  }
  // A Load line loads on this PC (Load when it's done is pressed on this PC's card).
  if (it.kind === 'load') return { lanes: ['here'], name: 'this PC' };
  // A helper's line runs on the helper's PC, as it was when the lead asked.
  if (it.kind === 'helper') return { lanes: it.lanes?.length ? it.lanes : ['here'], name: it.laneName || 'a linked PC' };
  if (it.kind === 'chat') {
    const info = it.chat ? await chats.get(it.chat) : null;
    const m = info && staffId(info.who) ? staff.get(info.who.slice(6)) : undefined;
    return { ...(await ofRefs(m ? brains.refsOf(m) : [])), ...(m ? { staff: m.id } : {}) };
  }
  // A project: one at a time (one job action runs at a time), on the PC of its next step's worker.
  // Back from its picture: the step after it decides (the picture's step is marked done as it goes on).
  const pic = it.waitFor ? find(now, it.waitFor) : undefined;
  const lane = await jobRoutes.nextLane(it.project, pic?.state === 'done' ? pic.step ?? -1 : -1).catch(() => null);
  return { lanes: lane ? ['jobs', lane] : ['jobs'], name: lane ? await pcName(lane) : 'this PC' };
}

/** Lanes in use by work outside the queue: a job action from the Jobs window, a picture or a chat answer he started, the chats answering now. */
function busyOutside(): Set<string> {
  const busy = new Set<string>();
  const ours = [...now.items].some(x => x.state === 'running' && x.kind === 'project');
  if (jobRoutes.actionBusy() && !ours) busy.add('jobs');
  const ourHere = now.items.some(x => x.state === 'running' && x.lanes?.includes('here'));
  if (!ourHere && (images.busy() || answeringBusy())) busy.add('here');
  for (const pc of awayBusy()) busy.add(`pc:${pc}`);
  // A chat answering now (a message typed there): its queued lines wait for that answer to end, in their order, and are
  // never tried beside it (each answer reads the one before). Lines of other chats go on.
  for (const c of answeringChats()) busy.add(`chat:${c}`);
  return busy;
}

// ---- Running ----

let pumping = false;
/** Starts what may start now. Called every few seconds and after every change. */
async function pump(): Promise<void> {
  if (pumping) return;
  pumping = true;
  try {
    // The file as it is (a hand edit is seen), unless a save was made while it was read: that save's list is newer.
    const before = saves;
    const read = Q.cleanQueue(await readData(FILE, Q.EMPTY, Q.FILE_SHAPE));
    if (saves === before) now = read;
    const q = now;
    if (q.paused) return;
    const lanes = new Map<string, { lanes: string[]; name: string; staff?: string }>();
    for (const it of q.items) if (it.state === 'waiting') lanes.set(it.id, await lanesOf(it));
    const busy = busyOutside();
    // N1: an agent's run for this PC waits while a person uses it (a game, another program on the card, keys pressed
    // lately), unless Settings say agents may run then. Looked at only while one is waiting and this PC is free.
    const agentHere = q.items.some(it => it.state === 'waiting' && it.kind === 'agent' && (lanes.get(it.id)?.lanes ?? []).includes('here'));
    const look = agentHere && !busy.has('here') && !q.items.some(x => x.state === 'running' && x.lanes?.includes('here'));
    const use = look ? await inUse({ node: jobRoutes.shareOn() }) : { busy: false, why: '' };
    if (look || !agentHere) agentHold.why = use.busy ? use.why : '';
    // A shared queue (Split the queue): a message may start on another PC that holds its hire's model when its own is taken.
    const shares = q.shares ?? [];
    // Only the linked PCs that answer (as last heard, never a wait here): a share's PC that is off or unlinked is passed
    // over, so a message never starts there to fail and come back (planner audit PQ4).
    const sharing = shares.length > 0 && q.items.some(it => it.state === 'waiting' && it.kind === 'chat');
    const answering = sharing ? new Set((await jobRoutes.remoteStatus({ known: true })).filter(r => r.ok).map(r => `pc:${r.id}`)) : new Set<string>();
    const choices = (it: QItem) => { const at = lanes.get(it.id); return at ? lanesNow(choicesFor(it, at.staff, at.lanes, shares), answering).filter(c => !busy.has(c.lane)) : []; };
    // An agent's line also waits until the agents part has started (AJX-P2-3): started before it, it failed and its run ended.
    const start = Q.startsOf(q, it => lanes.get(it.id)?.lanes ?? ['here'], busy, Date.now(), it => (it.kind === 'agent' && !queueHooks.agent) || (use.busy && it.kind === 'agent' && (lanes.get(it.id)?.lanes ?? []).includes('here')), choices);
    for (const { item: it, share } of start) {
      const own = lanes.get(it.id)!;
      const at = share ? { lanes: [share.lane], name: share.name } : own;
      // Started only if it is still waiting and the queue is not paused, as saved now: a Cancel or Stop pressed while
      // this pass was looking is never run over.
      let started = false;
      await change(x => {
        const y = find(x, it.id);
        if (y && y.state === 'waiting' && !x.paused) {
          Object.assign(y, { state: 'running', started: new Date().toISOString(), lanes: at.lanes, laneName: at.name, on: share?.ref, note: undefined, error: undefined });
          started = true;
        }
      });
      if (started) void run(it.id);
    }
  } catch (e) {
    log.error('queue', e);
  } finally {
    pumping = false;
  }
}

/** Whether hire `staffId` is drawing a queued picture now (their dot says Busy, not Available). */
export const drawingFor = (staffId: string): boolean => now.items.some(it => it.state === 'running' && it.kind === 'picture' && it.as === staffId && live.has(it.id));

/** Runs one item to its end, and writes what came of it. */
async function run(id: string): Promise<void> {
  const it = find(now, id);
  if (!it) return;
  const ac = new AbortController();
  const state = { ac, why: null as 'cancel' | 'stop' | null, stage: 'Starting', since: Date.now() };
  live.set(id, state);
  let out: Partial<QItem> & { state: QItem['state'] };
  try {
    out = it.kind === 'picture' ? await runPicture(it, ac.signal, state) : it.kind === 'project' ? await runProject(it, ac.signal, state) : it.kind === 'agent' ? await runAgentItem(it, ac.signal, state) : it.kind === 'load' ? await runLoad(it, state) : it.kind === 'helper' ? await runHelperItem(it, ac.signal, state) : await runChat(it, ac.signal, state);
  } catch (e) {
    out = { state: 'failed', error: (e as Error).message };
  } finally {
    live.delete(id);
  }
  // Stop (pause) puts it back to run again on Resume; Cancel ends it; busy or off for now: tried again in a while.
  if (state.why === 'stop') out = { state: 'waiting', note: 'Stopped: it runs again when you press Resume.' };
  else if (state.why === 'cancel') out = { state: 'cancelled' };
  // An agent's run is never put back by the queue: its run says how it ended (src/server/agents.ts). Nor is a helper's
  // task: the answer that asked for it hears how it ended.
  else if (it.kind !== 'agent' && it.kind !== 'helper') out = Q.againLater(out, it.tries, Date.now(), it.on ? it.shareTries ?? 0 : false, videoBusy());
  const ended = Q.isFinished(out as QItem) ? new Date().toISOString() : undefined;
  await change(q => {
    const y = find(q, id);
    if (y) Object.assign(y, out, ended ? { ended } : {});
  });
  if (out.state === 'done' || out.state === 'needs' || out.state === 'failed') void tellIfAllDone();
  void pump();
}

/** One picture: drawn by its artist (here or on their PC), kept in the gallery and handed in to its project. */
async function runPicture(it: QItem, signal: AbortSignal, st: { stage: string; step?: number; steps?: number; eta?: number | null }): Promise<Partial<QItem> & { state: QItem['state'] }> {
  // Drawn on this PC: a chat model loaded here and not answering is let go first, so the picture model gets the card and
  // the memory (8 Dec 2026: the writer's 35B model stayed loaded beside the picture model). It loads again when next asked.
  if ((it.lanes ?? []).includes('here') && chat.view.state === 'connected' && !chat.busy() && !answeringBusy()) {
    st.stage = 'Letting the idle chat model go first';
    await chat.disconnect().catch(() => undefined);
  }
  // The request id is the item and what it asks: the same item tried again (after a lost link or a restart) collects the
  // picture its PC kept; an item changed since asks for a new one.
  const chosen = { ...(it.quality ? { quality: it.quality } : {}), ...(it.seed !== undefined ? { seed: it.seed } : {}) };
  const refs = it.refs?.length ? { refs: it.refs } : {};
  // A style and a sample are in the request id only when set: an item from before them keeps its id.
  const look = { ...(it.look ? { look: it.look } : {}), ...(it.sample ? { plain: true } : {}) };
  const rid = ridOf({ queue: it.id, prompt: it.prompt ?? it.title, as: it.as ?? '', mode: it.mode ?? '', width: it.width ?? 0, height: it.height ?? 0, ...(it.negative ? { negative: it.negative } : {}), ...chosen, ...refs, ...look });
  const got = await queuedPicture({ prompt: it.prompt ?? it.title, as: it.as, mode: it.mode, width: it.width, height: it.height, rid, negative: it.negative, ...chosen, ...refs, ...look }, signal, p => {
    if (typeof p.text === 'string') st.stage = p.text;
    if (typeof p.step === 'number') st.step = p.step;
    if (typeof p.steps === 'number') st.steps = p.steps;
    if (typeof p.state === 'string') st.stage = p.state === 'drawing' ? 'Drawing' : p.state === 'decoding' ? 'Finishing the picture' : p.state === 'starting' ? 'Starting' : st.stage;
    if (p.etaSeconds !== undefined) st.eta = typeof p.etaSeconds === 'number' ? p.etaSeconds : null;
  });
  if ('error' in got) return { state: 'failed', error: got.error };
  // Where it was drawn, named as the rest of the queue names that PC (two linked PCs called "Worker PC" told apart).
  const where = got.where !== 'this PC' && it.laneName && it.laneName !== 'this PC' ? `"${it.laneName}"` : got.where;
  // A style sample is kept only in data\stylesamples (below), never in the gallery or on Home as a picture to review.
  if (it.sample) return sampleDone(it, got, where);
  // Kept, and shown in the chat it was asked from (Make a sheet in an artist's chat).
  await images.gallery.update(got.pic.id, { kept: true, ...(it.chat ? { chat: it.chat } : {}) });
  // Handed in once: a picture collected after a restart keeps the copy it was given then.
  let handed = it.project ? await handInOnce(it.project, got.pic) : null;
  // A Redo: the new picture goes over the old copy, so the pages that show it get the new one (the old is in the gallery).
  if (it.replace && handed && 'path' in handed) handed = await replaceCopy(got.pic.id, handed, it.replace);
  // A sheet's view goes into its character's or location's folder, so its best views can be ticked as references. A
  // card renamed, removed or full meanwhile only leaves a note: the picture is still in the gallery and the project.
  const carded = it.card && it.project ? await pictureToCard(it.project, it.card.kind, it.card.name, got.pic.id) : null;
  const cardNote = carded && 'error' in carded ? ` Not added to ${it.card!.name}: ${carded.error}` : carded ? ` Added to ${it.card!.name}.` : '';
  // A picture for a project's step: the project marks the step done itself when it goes on (runProject).
  return {
    state: 'done',
    output: got.pic.output,
    result: `Drawn by ${got.by} on ${where} in ${Math.round(got.pic.seconds)} s.${got.note ? ` ${got.note}` : ''}${cardNote}`,
    ...(handed ? { handed: 'path' in handed ? handed.path : `Not handed in: ${handed.error}` } : {}),
  };
}

/**
 * A style sample drawn: kept for the model that drew it, with the record the picture itself gives (src/styles.ts), and
 * its gallery picture deleted, so each model's samples never add a row of foxes to the gallery and Home. One that could
 * not be kept as a sample stays in Drafts, so what came back is not lost; its line says why. The line is marked seen:
 * the style tiles show the samples, so Home has nothing to review.
 */
async function sampleDone(it: QItem, got: Exclude<Awaited<ReturnType<typeof queuedPicture>>, { error: string }>, where: string): Promise<Partial<QItem> & { state: QItem['state'] }> {
  const sampled = it.look ? await keepSample(it.look, got.pic, got.drawn) : { error: 'it has no style.' };
  const drawn = `Drawn by ${got.by} on ${where} in ${Math.round(got.pic.seconds)} s.${got.note ? ` ${got.note}` : ''}`;
  if ('error' in sampled) return { state: 'done', output: got.pic.output, seen: true, result: `${drawn} Not kept as a style sample: ${sampled.error} It is in Drafts.` };
  await images.gallery.remove(got.pic.id).catch(() => undefined);
  return { state: 'done', seen: true, result: `${drawn} Kept as the ${sampled.styleName} sample for ${sampled.record.modelName}.` };
}

/**
 * A picture step the final check sent back (src/redo.ts): its new picture goes over the file it rejected (a copy of
 * which is in the reject folder), so the pages that show it get the new one. {} for any other step.
 */
function redoOver(step: Parameters<typeof redoPicture>[0] | undefined, folder: string | undefined): { replace?: string } {
  const p = step ? redoPicture(step) : undefined;
  const replace = p ? Q.replaceOf(folder ? `${folder}/${p}` : p) : undefined;
  return replace ? { replace } : {};
}

/**
 * A project: its waiting steps run one after another (LETS GO!!! with nobody watching). Steps whose checks pass are
 * saved; a step that needs him parks the project; a picture step is added to the queue and the project waits for it.
 */
async function runProject(it: QItem, signal: AbortSignal, st: { stage: string }): Promise<Partial<QItem> & { state: QItem['state'] }> {
  let saved = 0;
  // Back from waiting for one of its pictures: done, the step is marked done here (nothing else changes the plan now);
  // not done (it failed, or was cancelled), the project waits for him with the reason.
  if (it.waitFor) {
    const pic = find(now, it.waitFor);
    // Its item was taken out of the plan while it waited (Q.followEdit), or its line was cleared: no step to mark, and
    // the pictures below are read again (one with no line is drawn again), never "Step 1's picture" (planner audit PQ10).
    const n = pic?.step ?? -1;
    if (n >= 0 && pic?.state !== 'done') return { state: 'needs', waitFor: undefined, error: `Step ${n + 1}'s picture ${pic?.state === 'cancelled' ? 'was cancelled' : `did not come out${pic?.error ? ` (${pic.error.replace(/\.$/, '')})` : ''}`}. Draw it in an artist's chat and press Mark done in the job, then add the project to the queue again.` };
    // Already done: the project is running again after a Stop, a restart or a busy PC, and this was seen to the first time.
    // A plan edited while it waited may have another kind of step at that number now (the picture step taken out): that
    // step is never marked done from the picture, it runs below as any other step.
    const job = n >= 0 && pic ? await jobRoutes.loadJob(it.project) : undefined;
    const s = job?.steps[n];
    if (n >= 0 && pic && (!job || (s?.status === 'todo' && !workerRole(s)))) {
      const marked = await jobRoutes.changeJob({ id: it.project, action: 'mark', n, status: 'done', summary: `${pic.result ?? 'Drawn by the queue.'}${pic.handed && !pic.handed.startsWith('Not ') ? ` ${pic.handed}` : ''}` });
      // Busy for now: it keeps waiting for this picture, so the step is marked done when it is tried again.
      if (marked.status !== 200) {
        const out = Q.markRefused(n, marked.status, marked.body);
        return (marked.body as { busy?: unknown }).busy === true ? out : { ...out, waitFor: undefined };
      }
    }
    // Off the saved line too: this project no longer waits for that picture, whatever happens to it next.
    const id = it.id;
    await change(q => { const x = find(q, id); if (x) x.waitFor = undefined; });
    it = { ...it, waitFor: undefined };
  }
  // Saved on Home with no plan yet: planned first (with nobody to read the plan, it runs as made; his review comes after).
  if (!(await jobRoutes.loadJob(it.project))) {
    st.stage = 'Making the plan';
    const p = await jobRoutes.planQueued(it.project, signal, (event, data) => {
      const x = data as { text?: string };
      if (event === 'stage' && typeof x.text === 'string') st.stage = x.text;
    });
    if ('busy' in p) return { state: 'failed', error: 'Another project is working now (busy)' };
    if ('error' in p) return { state: 'needs', error: `The plan was not made: ${p.error}` };
    if (signal.aborted) return { state: 'failed', error: 'Stopped.' };
  }
  // Its pictures: the ones that came back mark their steps done; one that did not come out stops the project for him;
  // the ones with no line yet are all added now, so the artist's PC draws them while the writer's PC writes.
  const planned = await jobRoutes.loadJob(it.project);
  const drawing: number[] = [];
  if (planned) {
    const ps = Q.pictureSteps(now, it.project, planned.steps, n => !workerRole(planned.steps[n]), it.added);
    for (const { n, item } of ps.done) {
      const marked = await jobRoutes.changeJob({ id: it.project, action: 'mark', n, status: 'done', summary: `${item.result ?? 'Drawn by the queue.'}${item.handed && !item.handed.startsWith('Not ') ? ` ${item.handed}` : ''}` });
      if (marked.status !== 200) return Q.markRefused(n, marked.status, marked.body);
    }
    const bad = ps.failed[0];
    if (bad) return { state: 'needs', error: `Step ${bad.n + 1}'s picture ${bad.item.state === 'cancelled' ? 'was cancelled' : `did not come out${bad.item.error ? ` (${bad.item.error.replace(/\.$/, '')})` : ''}`}. Draw it in an artist's chat and press Mark done in the job, or add the project to the queue again to draw it again.` };
    drawing.push(...ps.drawing.map(x => x.n));
    if (ps.missing.length) {
      const hires = staff.list().map(m => ({ id: m.id, role: m.role, draws: drawsPictures(m.role) }));
      const drawAs = (await imageSpecialist())?.id;
      const pics: QItem[] = ps.missing.map((n, k) => {
        const s = planned.steps[n];
        const as = stepArtist(s.role, hires, drawAs, planned.team?.artist);
        const prompt = picturePrompt(s.title, s.brief);
        // A millisecond apart, so the newest line of each step is told apart however fast they are made.
        return { id: newId(), kind: 'picture', state: 'waiting', title: prompt, prompt, ...(as ? { as } : {}), added: new Date(Date.now() + k).toISOString(), project: it.project, projectName: it.projectName, step: n, ...redoOver(s, planned.folder) };
      });
      // Straight after the project, in step order, so they are next in line for the artist's PC.
      await change(q => {
        const i = q.items.findIndex(x => x.id === it.id);
        q.items.splice(i + 1, 0, ...pics);
      });
      drawing.push(...ps.missing);
      void pump();
    }
  }
  let onStep = '';
  const r = await jobRoutes.runQueued(it.project, it.review === true, signal, (event, data) => {
    const x = data as { text?: string; n?: number; title?: string };
    if (event === 'step' && typeof x.n === 'number') st.stage = onStep = `Step ${x.n + 1}: ${String(x.title ?? '').replace(/^\d+\s*[-.:]\s*/, '')}`;
    if (event === 'stage' && typeof x.text === 'string') st.stage = onStep ? `${onStep} · ${x.text}` : x.text;
    if (event === 'saved') saved++;
  }, drawing);
  if ('busy' in r) return { state: 'failed', error: 'Another project is working now (busy)' };
  const job = await jobRoutes.loadJob(it.project);
  const total = job?.steps.length ?? 0;
  const count = stepCount(job?.steps ?? []);
  const far = count.words;
  // Done: its earlier lines that stopped for him (the same project, queued again since) are seen, so Home no longer asks.
  if (r.kind === 'finished') await change(q => { for (const x of q.items) if (x.id !== it.id && x.kind === 'project' && x.project === it.project && (x.state === 'needs' || x.state === 'failed')) x.seen = true; });
  if (r.kind === 'finished') return { state: 'done', result: `${count.skipped ? count.words : `All ${total} step${total === 1 ? '' : 's'} done`}${saved ? `, ${saved} saved by the queue` : ''}.` };
  if (r.kind === 'pictures') {
    // Only steps that need its pictures are left: it waits for the first one still being drawn, then goes on.
    const wait = Q.pictureSteps(now, it.project, job?.steps ?? [], n => !!job && !workerRole(job.steps[n]), '').drawing.find(x => x.n === r.n) ?? Q.pictureSteps(now, it.project, job?.steps ?? [], n => !!job && !workerRole(job.steps[n]), '').drawing[0];
    if (!wait) return { state: 'waiting', note: `Its pictures are back: it goes on (${far}).` };
    return { state: 'waiting', waitFor: wait.item.id, note: `Waiting for step ${wait.n + 1}'s picture (${far}).` };
  }
  if (r.kind === 'picture') {
    // Drawn by the hire with the step's role (the artist, or the designer for an icon), not whoever the Images window
    // draws as; the picture model is given what the picture shows, not the planner's brief about files and pages.
    const as = stepArtist(r.role, staff.list().map(m => ({ id: m.id, role: m.role, draws: drawsPictures(m.role) })), (await imageSpecialist())?.id, job?.team?.artist);
    const prompt = picturePrompt(r.title, r.brief);
    const pic: QItem = { id: newId(), kind: 'picture', state: 'waiting', title: prompt, prompt, ...(as ? { as } : {}), added: new Date().toISOString(), project: it.project, projectName: it.projectName, step: r.n, ...redoOver(job?.steps[r.n], job?.folder) };
    // Straight after the project, so its picture is next in line for the artist's PC.
    await change(q => {
      const i = q.items.findIndex(x => x.id === it.id);
      q.items.splice(i + 1, 0, pic);
    });
    return { state: 'waiting', waitFor: pic.id, note: `Waiting for step ${r.n + 1}'s picture (${far}).` };
  }
  // A step that came back and needs his review: the job's own line on Home asks him (with its Review button), so the
  // queue's line is marked seen. A step that stopped on a fault: the queue's line says so.
  if (r.kind === 'stopped' && r.needs) return { state: 'needs', error: r.reason, result: far, seen: true };
  if (r.kind === 'stopped') return Q.forNow(r.reason) ? { state: 'failed', error: r.reason } : { state: 'needs', error: r.reason, result: far };
  return { state: 'failed', error: r.text };
}

/** A chat message: answered in its chat with no page open; the answer waits there for him. */
async function runChat(it: QItem, signal: AbortSignal, st: { stage: string }): Promise<Partial<QItem> & { state: QItem['state'] }> {
  // Its line says how far the answer is (loading, asked, working it out, writing), not "Starting" until it ends.
  const r = await queuedMessage(it.chat ?? '', it.message ?? it.title, it.think === true, signal, it.added, (event, data) => {
    st.stage = Q.chatStage(event, data, st.stage);
  }, it.id, it.on ?? '');
  if ('error' in r) return { state: 'failed', error: r.error };
  // Shared out (Split the queue): its line says which PC answered.
  return { state: 'done', result: `${r.who} answered${it.on ? ` on ${it.laneName || 'a linked PC'}` : ''} (${r.ran}).` };
}

/**
 * A Load line (Load when it's done): its turn has come, so what answered before it on this PC has ended; the model loads
 * by the load rules as that choice says (src/loadrules.ts makeWay 'when-done': an answer still going is waited for,
 * never cut, and the idle models make way). A load once begun is not cut by Cancel: the line ends when the load does.
 */
async function runLoad(it: QItem, st: { stage: string }): Promise<Partial<QItem> & { state: QItem['state'] }> {
  if (!it.model) return { state: 'failed', error: 'This Load line names no model.' };
  const name = it.title.replace(/^Load /, '');
  st.stage = `Loading ${name}`;
  const r = await connectChat(it.model, it.device ?? 'auto', it.threads ?? 0, it.main !== false, undefined, undefined, { manual: true, decide: 'when-done' });
  if ('error' in r) return { state: 'failed', error: r.error };
  return { state: 'done', result: `${name} is loaded on this PC.`, seen: true };
}

// ---- A helper's task for a busy PC (src/helpers.ts HelperDeps.queue) ----

/** Each helper line still to run, by its id: how its task hears its turn, how the line hears the task end, and its stop. */
const helperLines = new Map<string, { go: (yes: boolean) => void; finished: Promise<{ state: string; error?: string }>; stop: () => void }>();

/** Lines taken out of the queue (Cancel, Clear): a helper's task still waiting for one hears it is not coming. */
function sweepHelpers(): void {
  for (const [id, h] of helperLines) {
    if (now.items.some(x => x.id === id && (x.state === 'waiting' || x.state === 'running'))) continue;
    helperLines.delete(id);
    h.go(false);
  }
}

/**
 * ask_helper picked a PC that is busy now: the task is a line on that PC's queue, and starts when its turn comes. The
 * line is the task's (a hire's id in `as`): when it runs, the helper's own run does the work (src/helpers.ts work), and
 * the line ends with it. Seen at once: the lead's chat has the answer, or why none came.
 */
export async function queueHelper(o: { chat: string; staff: { id: string; name: string }; pc: { id: string; name: string }; title: string }): Promise<QueuedLine | { error: string }> {
  const it = Q.helperLine({ id: newId(), ...o });
  if (!it) return { error: 'That helper\'s task could not be put in the queue.' };
  let full = false;
  await change(q => {
    if (!Q.makeRoom(q, 1)) full = true;
    else q.items.push(it);
  });
  if (full) return { error: `The queue holds ${Q.MAX_ITEMS} lines and they are all still to do.` };
  let go!: (yes: boolean) => void;
  const turn = new Promise<boolean>(r => { go = r; });
  let finish!: (v: { state: string; error?: string }) => void;
  const finished = new Promise<{ state: string; error?: string }>(r => { finish = r; });
  let stopTask: () => void = () => undefined;
  helperLines.set(it.id, { go, finished, stop: () => stopTask() });
  void pump();
  return {
    id: it.id,
    turn,
    onStop: fn => { stopTask = fn; },
    end: (state, error) => {
      finish({ state, ...(error ? { error } : {}) });
      // Ended before its turn (its own Stop, the chat's, or the wait given up): the line is taken out, marked seen.
      if (!live.has(it.id)) {
        helperLines.delete(it.id);
        go(false);
        void change(q => {
          const y = find(q, it.id);
          if (y && y.state === 'waiting') Object.assign(y, { state: 'cancelled', ended: new Date().toISOString(), error: `The helper's task ended before its turn (${state}).`, seen: true });
        });
      }
    },
  };
}

/** A helper's line: its turn has come, so the helper's run starts its task, and the line ends when the task does. */
async function runHelperItem(it: QItem, signal: AbortSignal, st: { stage: string }): Promise<Partial<QItem> & { state: QItem['state'] }> {
  const h = helperLines.get(it.id);
  if (!h) return { state: 'cancelled', error: 'Its helper task is not waiting any more (TOMLIN was restarted, or the task was stopped).', seen: true };
  st.stage = 'The helper is working on it';
  const stop = () => h.stop();
  signal.addEventListener('abort', stop, { once: true });
  h.go(true);
  try {
    const out = await h.finished;
    if (out.state === 'done') return { state: 'done', result: 'The helper answered: its answer is in the chat that asked for it.', seen: true };
    if (out.state === 'stopped') return { state: 'cancelled', error: 'The helper\'s task was stopped.', seen: true };
    return { state: 'failed', error: out.error ? `The helper could not do it: ${out.error}` : 'The helper could not do it.', seen: true };
  } finally {
    signal.removeEventListener('abort', stop);
    helperLines.delete(it.id);
  }
}

/**
 * "Load when it's done" on this PC's card (src/server/panes.ts loadModel): a Load line on this PC's queue, behind what is
 * answering. One for the same model already in line is not added twice.
 */
export async function addLoadLine(o: { model: string; name: string; device: QItem['device']; threads: number; main: boolean; busy: Held | null }): Promise<{ id: string; paused: boolean; again?: true } | { error: string }> {
  const it = Q.loadLine({ id: newId(), ...o });
  let had: QItem | undefined;
  let full = false;
  await change(q => {
    had = Q.loadWaiting(q, o.model);
    if (had) return;
    if (!Q.makeRoom(q, 1)) full = true;
    else q.items.push(it);
  });
  if (full) return { error: `Not loaded: the queue holds ${Q.MAX_ITEMS} lines and they are all still to do, so the Load line could not be added.` };
  void pump();
  return had ? { id: had.id, paused: now.paused, again: true } : { id: it.id, paused: now.paused };
}

/**
 * An agent's run (src/server/agents.ts): its line on Home is the agent's own, so the queue's line is marked seen. Not put
 * back when its PC is busy: the run waits in line, and is skipped after its job's "Wait at most".
 */
async function runAgentItem(it: QItem, signal: AbortSignal, st: { stage: string }): Promise<Partial<QItem> & { state: QItem['state'] }> {
  if (!queueHooks.agent || !it.agentRun) return { state: 'failed', error: 'Agents are not started on this PC.', seen: true };
  const r = await queueHooks.agent(it.agentRun, signal, st);
  return r.state === 'done' ? { state: 'done', result: r.result ?? 'Done.', seen: true } : { state: 'failed', error: r.error ?? 'It did not finish.', seen: true };
}

/** One Windows notification when the whole list is through (he may be away from the PC). */
async function tellIfAllDone(): Promise<void> {
  if (now.items.some(x => x.state === 'waiting' || x.state === 'running')) return;
  const lines = Q.homeLines(now);
  if (!lines.length) return;
  await notifier.tell('finished', `The queue is done: ${lines.map(l => l.text.replace(/\.$/, '')).join('; ')}.`, 'home:').catch(() => undefined);
}

// ---- Adding ----

/** An item from the page, checked: its kind's own fields, the project it belongs to. Null with the reason when it cannot go in. */
async function itemFrom(raw: Record<string, unknown>): Promise<QItem | { error: string }> {
  const base = { id: newId(), state: 'waiting' as const, added: new Date().toISOString() };
  const projectId = typeof raw.project === 'string' && /^[\w-]{1,40}$/.test(raw.project) ? raw.project : '';
  const job = projectId ? await jobRoutes.loadJob(projectId) : null;
  // A project saved on Home with no plan yet: the queue plans it first.
  const unplanned = projectId && !job ? await jobRoutes.projectInfo(projectId) : null;
  if (projectId && !job && !unplanned) return { error: 'That project is not in this workspace any more.' };
  const projectName = job ? job.name || job.goal.slice(0, 80) : unplanned ? unplanned.name || unplanned.goal.slice(0, 80) : undefined;
  if (raw.kind === 'picture') {
    // Too long as typed, or a seed the runner cannot read: refused as the Images window refuses them, never cut or swapped.
    const typedLong = typedWhy(String(raw.prompt ?? '').replace(/\s+/g, ' ').trim());
    if (typedLong) return { error: typedLong };
    const badSeed = seedWhy(raw.seed);
    if (badSeed) return { error: badSeed };
    // @names: the project's characters and locations add their words (src/cards.ts).
    const e = await expandForProject(String(raw.prompt ?? ''), projectId);
    if (e.used.length) raw = { ...raw, prompt: e.prompt, negative: withAvoid(raw.negative, e.avoid) };
    const prompt = String(raw.prompt ?? '').replace(/\s+/g, ' ').trim();
    if (!prompt) return { error: 'Type what to draw first.' };
    const tooLong = promptWhy(prompt);
    if (tooLong) return { error: tooLong };
    const as = typeof raw.as === 'string' && raw.as ? raw.as : undefined;
    if (as && !(staff.get(as) && roleOf(staff.get(as)!.role).kind)) return { error: 'That artist is not on the team any more. Pick another.' };
    const size = (v: unknown) => (typeof v === 'number' && v >= 64 && v <= 4096 ? Math.round(v) : undefined);
    const negative = typeof raw.negative === 'string' ? raw.negative.replace(/\s+/g, ' ').trim().slice(0, 1000) || undefined : undefined;
    // A sheet's view names its card, and the chat it was asked from: both must still be there.
    const card = raw.card === undefined ? undefined : Q.cleanItem({ id: 'x', kind: 'picture', card: raw.card })?.card;
    if (raw.card !== undefined && (!card || !projectId)) return { error: 'That character or location is not in this project any more.' };
    const chat = typeof raw.chat === 'string' && raw.chat && (await chats.get(raw.chat)) ? raw.chat : undefined;
    // Draft, Mid or High and the seed, as the Images window had them (cleanItem keeps only good ones).
    // A style picked (src/styles.ts) names its mode; a sample is one only with a style, and its prompt is the samples' own.
    const look = pickedStyle(raw.style);
    // A Redo: the copy to write over must be in this project's own specialists/images folder.
    const replace = Q.replaceOf(raw.replace);
    if (raw.replace !== undefined && (!replace || !job || !replace.startsWith(`${job.folder ? `${job.folder}/` : ''}specialists/images/`))) return { error: "That picture is not in this project's images folder." };
    if (raw.sample === true && (!look || prompt !== SAMPLE_PROMPT)) return { error: 'A style sample is drawn from the sample prompt, with a style.' };
    return Q.cleanItem({ ...base, kind: 'picture', title: raw.sample === true && look ? `${look.name} sample: ${prompt}` : prompt, prompt, as, mode: look && look.mode !== 'auto' ? look.mode : typeof raw.mode === 'string' && raw.mode !== 'auto' ? raw.mode : undefined, ...(look ? { look: look.id } : {}), ...(raw.sample === true ? { sample: true } : {}), width: size(raw.width), height: size(raw.height), negative, quality: raw.quality, seed: raw.seed, project: projectId, projectName, ...(e.refsAt.length ? { refs: e.refsAt } : {}), ...(card ? { card } : {}), ...(chat ? { chat } : {}), ...(replace ? { replace } : {}) })!;
  }
  if (raw.kind === 'project') {
    if (!projectId) return { error: 'Pick the project to run.' };
    if (job && !job.steps.some(s => s.status === 'todo')) return { error: `Every step of ${projectName} is done already.` };
    if (now.items.some(x => x.kind === 'project' && x.project === projectId && (x.state === 'waiting' || x.state === 'running'))) return { error: `${projectName} is in the queue already.` };
    return Q.cleanItem({ ...base, kind: 'project', title: projectName, project: projectId, projectName, review: raw.review === true })!;
  }
  if (raw.kind === 'chat') {
    const chatId = typeof raw.chat === 'string' ? raw.chat : '';
    const info = await chats.get(chatId);
    if (!info) return { error: 'That chat is not here any more.' };
    const message = String(raw.message ?? '').replace(/\r/g, '').trim();
    if (!message) return { error: 'Type the message first.' };
    if (message.length > MESSAGE_MAX) return { error: `That message is too long (over ${MESSAGE_MAX.toLocaleString('en-GB')} characters). Add it as a document instead, or split it.` };
    const planned = info.project ? await jobRoutes.loadJob(info.project) : null;
    const saved = info.project && !planned ? await jobRoutes.projectInfo(info.project) : null;
    const inProject = planned ? { id: planned.id, name: planned.name, goal: planned.goal } : saved ? { id: info.project!, name: saved.name, goal: saved.goal } : null;
    return Q.cleanItem({ ...base, kind: 'chat', title: message.replace(/\s+/g, ' ').slice(0, 200), chat: chatId, message, think: raw.think === true, project: inProject ? inProject.id : '', projectName: inProject ? inProject.name || inProject.goal.slice(0, 80) : undefined })!;
  }
  return { error: 'TOMLIN does not know that kind of work for the queue.' };
}

/** Adds one item or many (a pasted list is one action: all go in, or none, with the reason). */
export async function addToQueue(list: Record<string, unknown>[]): Promise<{ status: number; body: unknown }> {
  if (!list.length) return { status: 400, body: { error: 'Nothing to add.' } };
  if (list.length > Q.MAX_ADD) return { status: 400, body: { error: `At most ${Q.MAX_ADD} at a time: split the list.` } };
  const items: QItem[] = [];
  for (const [i, raw] of list.entries()) {
    const got = await itemFrom(raw);
    if ('error' in got) return { status: 400, body: { error: list.length > 1 ? `Line ${i + 1}: ${got.error} Nothing was added.` : got.error } };
    items.push(got);
  }
  let full = false;
  let twice: QItem | undefined;
  await change(q => {
    // Looked at again in the queue's own turn: "Queue it" pressed twice read the list before either was added (planner audit PQ9).
    twice = Q.projectTwice(q, items);
    if (twice) return;
    if (!Q.makeRoom(q, items.length)) full = true;
    else q.items.push(...items);
  });
  if (twice) return { status: 409, body: { error: `${twice.projectName || 'That project'} is in the queue already.${list.length > 1 ? ' Nothing was added.' : ''}` } };
  if (full) return { status: 409, body: { error: `The queue holds ${Q.MAX_ITEMS} lines and they are all still to do. Wait for some to finish, or cancel some.` } };
  // An artist's chat still unnamed takes its name from the first picture queued in it, as Draw names it (chats.touch).
  const named = new Set<string>();
  for (const it of items) {
    if (it.kind !== 'picture' || !it.chat || named.has(it.chat)) continue;
    named.add(it.chat);
    const c = await chats.get(it.chat).catch(() => null);
    if (c && isArtistWho(c.who)) await chats.touch(c.id, it.prompt ?? it.title).catch(() => null);
  }
  void pump();
  return { status: 200, body: { added: items.length, ...(await view()) } };
}

/** An agent's run, added to the queue (src/server/agents.ts checks the job first). */
export async function addAgentItem(o: { title: string; agentRun: string; as: string }): Promise<{ id: string } | { error: string }> {
  const it = Q.cleanItem({ id: newId(), kind: 'agent', state: 'waiting', added: new Date().toISOString(), title: o.title.slice(0, 200), project: '', agentRun: o.agentRun, as: o.as });
  if (!it) return { error: 'The run could not be put in the queue.' };
  let full = false;
  await change(q => {
    if (!Q.makeRoom(q, 1)) full = true;
    else q.items.push(it);
  });
  if (full) return { error: `The queue holds ${Q.MAX_ITEMS} lines and they are all still to do.` };
  void pump();
  return { id: it.id };
}

/** Cancels an agent's queue item: Stop on the Agents page, or a run that waited too long. */
export async function cancelAgentItem(id: string): Promise<void> {
  const l = live.get(id);
  if (l) {
    l.why = 'cancel';
    l.ac.abort();
    return;
  }
  await change(q => {
    const y = find(q, id);
    if (y && y.state === 'waiting') Object.assign(y, { state: 'cancelled', ended: new Date().toISOString(), seen: true });
  });
}

/**
 * The lane a hire's work goes to when the queue is using it now: what the queue runs there, for "busy: add to the
 * queue". Null when the queue is not using that PC.
 */
export function queueOn(refs: string[]): { lane: string; title: string; pc: string } | null {
  const lane = refs[0] ? jobRoutes.laneOfRef(refs[0]) : 'here';
  const it = now.items.find(x => x.state === 'running' && x.lanes?.includes(lane));
  return it ? { lane, title: it.title, pc: Q.laneWords(it) } : null;
}

// ---- For the Production board (src/server/board.ts) ----

/** The list as saved last, and what each running item has left (seconds) and its step, as the queue knows them now. */
export function boardQueue() {
  return {
    items: now.items,
    left: (id: string) => live.get(id)?.eta ?? null,
    step: (id: string) => {
      const l = live.get(id);
      return l ? { stage: l.stage, step: l.step ?? null, steps: l.steps ?? null } : null;
    },
    /** PCs busy with work from outside the queue (a picture or an answer he started there). */
    busyOutside: () => [...busyOutside()],
  };
}

/** The PC (lane) a hire's pictures go to: their first brain's, as the queue works it out when one starts. */
export const laneOfHire = (m: { model?: string | null; fallback?: string | null }) => {
  const refs = brains.refsOf(m);
  return refs[0] ? jobRoutes.laneOfRef(refs[0]) : 'here';
};

/** Gives waiting pictures to another artist and lets the queue start what it can; how many changed. */
export async function reassignWaiting(ids: string[], as: string): Promise<number> {
  let n = 0;
  await change(q => { n = Q.reassign(q, ids, as); });
  if (n) void pump();
  return n;
}

// ---- Split the queue (src/server/queuesplit.ts) ----

/** The list as saved last, and the hire each waiting or running chat message is for. */
export async function splitNow(): Promise<{ q: Queue; staffOf: Map<string, string> }> {
  const staffOf = new Map<string, string>();
  for (const it of now.items) {
    if (it.kind !== 'chat' || (it.state !== 'waiting' && it.state !== 'running')) continue;
    const s = (await lanesOf(it).catch(() => null))?.staff;
    if (s) staffOf.set(it.id, s);
  }
  return { q: now, staffOf };
}

/** The lanes a hire's work goes to on its own PC, as the queue works it out. */
export const ownLane = (refs: string[]) => (refs[0] ? jobRoutes.laneOfRef(refs[0]) : 'here');

/** Shares a hire's queue with these PCs, or stops sharing it (null). What already runs finishes where it is. */
export async function setShare(staffId: string, share: Share | null): Promise<void> {
  await change(q => {
    const rest = (q.shares ?? []).filter(x => x.staff !== staffId);
    q.shares = share ? [...rest, share] : rest;
    if (!q.shares.length) delete q.shares;
  });
  void pump();
}

// ---- What the page reads ----

async function view() {
  // Each line's PC as a lane id ('here' or 'pc:<id>'), for the Queue page's one column per PC: a running line's own,
  // a waiting line's as it would start now (a project's: its next step's worker).
  const where = new Map<string, string[]>();
  for (const it of now.items) {
    if (it.state === 'running') where.set(it.id, it.lanes ?? []);
    else if (it.state === 'waiting') where.set(it.id, (await lanesOf(it).catch(() => ({ lanes: [] as string[] }))).lanes);
  }
  const items = now.items.map(it => {
    const l = live.get(it.id);
    return {
      at: (where.get(it.id) ?? []).filter(x => x !== 'jobs'), as: it.as ?? '', ...(typeof it.step === 'number' ? { pstep: it.step } : {}),
      id: it.id, kind: it.kind, state: it.state, title: it.title, project: it.project, projectName: it.projectName ?? '', pc: it.laneName || it.lanes?.length ? Q.laneWords(it) : '',
      added: it.added, started: it.started ?? null, ended: it.ended ?? null, result: it.result ?? '', error: it.error ?? '', note: it.note ?? '', handed: it.handed ?? '', output: it.output ?? '', chat: it.chat ?? '',
      waitFor: it.waitFor ?? '', review: it.review === true, card: it.card ?? null, ...(it.sample ? { sample: true } : {}), here: (it.lanes ?? []).includes('here'), tries: it.tries ?? 0,
      ...(l ? { stage: l.stage, step: l.step ?? null, steps: l.steps ?? null, eta: l.eta ?? null, seconds: Math.round((Date.now() - l.since) / 1000) } : {}),
    };
  });
  return { paused: now.paused, count: Q.countLine(now), items };
}

/** Home's lines from the queue: what came back (Waiting for you) and what runs now (Working now). */
export async function queueHome() {
  const titles = new Map<string, string>();
  for (const it of now.items) if (it.chat && !titles.has(it.chat)) titles.set(it.chat, (await chats.get(it.chat))?.title ?? '');
  const v = await view();
  return { lines: Q.homeLines(now, c => titles.get(c) ?? ''), running: v.items.filter(x => x.state === 'running'), count: v.count, paused: v.paused, waiting: v.items.filter(x => x.state === 'waiting').length, projects: [...new Set(now.items.filter(x => x.state === 'waiting' || x.state === 'running').map(x => x.project).filter(Boolean))] };
}

// ---- Routes ----

/**
 * ask_artist from a chat (src/artisttool.ts): a picture for the chat's project, drawn through the queue by the project's
 * artist, shown in that chat and handed in to the project; with `replace` (a path from the project's folder), written
 * over that picture of the project. The words go back to the model: what was queued, or why not.
 */
export async function askArtist(o: { chat: string; prompt: string; replace: string; forPerson?: boolean }): Promise<string> {
  return (await artistAsked(o)).said;
}

/** askArtist with how it ended: `nobody` when there is no artist, or nothing here can draw it (S1-06: a code to test, not the words). */
export async function artistAsked(o: { chat: string; prompt: string; replace: string; forPerson?: boolean }): Promise<{ said: string; nobody: boolean }> {
  const said = (text: string, nobody = false) => ({ said: text, nobody });
  const info = await chats.get(o.chat).catch(() => null);
  const project = info?.project ?? '';
  const job = project ? await jobRoutes.loadJob(project).catch(() => null) : null;
  if (o.replace && !job) return said('Not queued: a picture can be replaced only in a planned project, and this chat is not in one. Ask without `replace` for a new picture.');
  const replace = o.replace && job ? `${job.folder ? `${job.folder}/` : ''}${o.replace}` : '';
  if (replace && !Q.replaceOf(replace)) return said(`Not queued: ${o.replace} is not a picture in this project's specialists/images folder. Give the path the page uses, such as specialists/images/<name>.png.`);
  if (replace && now.items.some(x => x.replace === replace && (x.state === 'waiting' || x.state === 'running'))) return said(`Not queued again: ${o.replace} is being redrawn already.`);
  const hires = staff.list().map(m => ({ id: m.id, role: m.role, draws: drawsPictures(m.role) }));
  const as = stepArtist('artist', hires, (await imageSpecialist())?.id, job?.team?.artist);
  if (!as) return said('Not queued: there is no artist on the team. Tell the person to hire one under Staff.', true);
  // An artist with no picture model of their own draws on the one this PC has: none at all, and nothing could draw it.
  const artist = staff.get(as);
  if (!artist || (!brains.refsOf(artist).length && !images.list().length)) return said(`Not queued: ${artist?.name.split(/\s+/)[0] ?? 'the artist'} has no picture model. Tell the person to give them one under Staff.`, true);
  const r = await addToQueue([{ kind: 'picture', prompt: o.prompt, as, chat: o.chat, ...(project ? { project } : {}), ...(replace ? { replace } : {}) }]);
  if (r.status !== 200) return said(`Not queued: ${String((r.body as { error?: unknown }).error ?? r.status)}`);
  const who = staff.get(as)?.name.split(/\s+/)[0] ?? 'The artist';
  // Asked by the person in a chat (src/server/chat.ts): the words are for them, not for a model.
  if (o.forPerson) return said(queuedPictureWords(who, o.prompt, project ? 'project' : 'gallery'));
  const where = replace ? `The new picture goes over ${o.replace}, so the pages that show it get the new one; the old one stays in the gallery.` : project ? 'It goes into the project\'s specialists/images folder.' : 'It is kept in the gallery.';
  return said(`Queued: ${who} draws it on their PC when it is free (a few minutes). ${where} It shows in this chat once drawn. Do not wait for it and do not save a picture file yourself: tell the person it is queued.`);
}

export const queueGet: Routes = {
  '/api/queue': async ({ res }) => json(res, 200, await view()),
  // The projects work can be queued for: planned ones, and ones saved on Home with no plan yet; newest first.
  '/api/queue/projects': async ({ res }) => {
    const planned = (await jobRoutes.listJobs()).filter(j => !j.hidden && !j.damaged).map(j => ({ id: j.id, name: j.name || j.goal.slice(0, 80), at: j.updated }));
    const saved = (await jobRoutes.unplanned()).map(p => ({ id: p.id, name: p.name || p.goal.slice(0, 80) || 'A project', at: p.at }));
    return json(res, 200, { projects: [...planned, ...saved].sort((a, b) => b.at.localeCompare(a.at)) });
  },
};

export const queuePost: Routes = {
  '/api/stylesamples/make': async ({ res, b }) => {
    // {as}: one picture per style for this artist, on their model and PC, through the queue; each is kept as that
    // style's sample for the model that draws it. Only one set at a time for an artist.
    const as = typeof b.as === 'string' ? b.as : '';
    const m = as ? staff.get(as) : undefined;
    if (!m || !drawsPictures(m.role)) return json(res, 400, { error: 'Pick an artist on the team: their model draws the samples. Hire one first if there is none.' });
    if (!brains.refsOf(m).length) return json(res, 400, { error: `${m.name} has no picture model yet: give them one under Staff, then make the samples.` });
    if (now.items.some(x => x.sample && x.as === as && (x.state === 'waiting' || x.state === 'running'))) return json(res, 409, { error: `${m.name.split(/\s+/)[0]}'s style samples are in the queue already.` });
    const r = await addToQueue(sampleItems(as, sampleSide(m)));
    return json(res, r.status, r.status === 200 ? { ...(r.body as object), said: `${sampleStyles().length} style samples for ${m.name.split(/\s+/)[0]} are in the queue. Each is kept as it is drawn.` } : r.body);
  },
  '/api/queue/redo': async ({ res, b }) => {
    // {project, n, brief?}: a finished item done again. A picture: drawn again by its artist from its brief, written over the
    // copy the pages use. Any other item: set back to To do, and the project queued to run it.
    const id = typeof b.project === 'string' ? b.project : '';
    const job = /^[\w-]{1,40}$/.test(id) ? await jobRoutes.loadJob(id) : null;
    const n = typeof b.n === 'number' ? b.n : -1;
    const s = job?.steps[n];
    if (!job || !s) return json(res, 404, { error: 'That item is not in the plan any more.' });
    if (s.status !== 'done') return json(res, 409, { error: 'Only a finished item can be done again.' });
    const name = job.name || job.goal.slice(0, 80);
    if (!workerRole(s)) {
      const replace = Q.redoCopyOf(s.summary, job.folder ?? '');
      if (!replace) return json(res, 409, { error: "Which picture file this item made is not known: draw it in an artist's chat and save it over the file instead." });
      if (now.items.some(x => x.replace === replace && (x.state === 'waiting' || x.state === 'running'))) return json(res, 409, { error: 'That picture is being drawn again already.' });
      const hires = staff.list().map(m => ({ id: m.id, role: m.role, draws: drawsPictures(m.role) }));
      const as = stepArtist(s.role, hires, (await imageSpecialist())?.id, job.team?.artist);
      // What to draw: the item's brief, or the words he changed it to for this time (the plan keeps its brief).
      const brief = typeof b.brief === 'string' && b.brief.trim() ? b.brief.replace(/\s+/g, ' ').trim().slice(0, 2000) : s.brief;
      const r = await addToQueue([{ kind: 'picture', prompt: picturePrompt(s.title, brief), ...(as ? { as } : {}), project: id, replace }]);
      return json(res, r.status, r.status === 200 ? { ...(r.body as object), said: `Item ${n + 1} is in the queue: the new picture goes over ${replace.split('/').at(-1)}, and the old one stays in the gallery.` } : r.body);
    }
    const marked = await jobRoutes.changeJob({ id, action: 'mark', n, status: 'todo' });
    if (marked.status !== 200) return json(res, marked.status, marked.body);
    if (now.items.some(x => x.kind === 'project' && x.project === id && (x.state === 'waiting' || x.state === 'running'))) return json(res, 200, { said: `Item ${n + 1} is To do again: ${name} is in the queue already and runs it.` });
    const r = await addToQueue([{ kind: 'project', project: id }]);
    return json(res, r.status, r.status === 200 ? { ...(r.body as object), said: `Item ${n + 1} is To do again, and ${name} is in the queue to run it.` } : r.body);
  },
  '/api/queue/add': async ({ res, b }) => {
    // {items: [...]} (a pasted list) or one item's fields.
    const r = await addToQueue(Array.isArray(b.items) ? (b.items as Record<string, unknown>[]).filter(x => x && typeof x === 'object') : [b]);
    return json(res, r.status, r.body);
  },
  '/api/queue/move': async ({ res, b }) => {
    let moved = false;
    await change(q => { moved = Q.move(q, String(b.id ?? ''), b.dir === 'up' ? -1 : 1); });
    return json(res, moved ? 200 : 409, moved ? await view() : { error: 'Only a line still waiting moves, and only past another waiting line.' });
  },
  '/api/queue/cancel': async ({ res, b }) => {
    const id = String(b.id ?? '');
    const l = live.get(id);
    if (l) {
      l.why = 'cancel';
      l.ac.abort();
    } else {
      await change(q => {
        const y = find(q, id);
        // A project waiting for this picture then runs, sees it cancelled, and waits for him with the reason.
        if (y && y.state === 'waiting') Object.assign(y, { state: 'cancelled', ended: new Date().toISOString() });
      });
      queueHooks.linesEnded();
      sweepHelpers();
    }
    return json(res, 200, await view());
  },
  '/api/queue/again': async ({ res, b }) => {
    // An agent's run is started again from the Agents page, which checks its job first.
    if (find(now, String(b.id ?? ''))?.kind === 'agent') return json(res, 409, { error: "Start an agent's job again with Run now on the Agents page." });
    // A helper's task belongs to the answer that asked for it: asked again there, not put back here.
    if (find(now, String(b.id ?? ''))?.kind === 'helper') return json(res, 409, { error: 'A helper\'s task goes back only by asking the helper again in its chat.' });
    // A line that did not finish (or was cancelled) goes back in line, at the end.
    let why = null as string | null;
    await change(q => { why = Q.putBack(q, String(b.id ?? '')); });
    if (why === null) void pump();
    return json(res, why === null ? 200 : 409, why === null ? await view() : { error: why });
  },
  '/api/queue/pause': async ({ res, b }) => {
    // Stop: what runs now stops and goes back in line, and nothing new starts until Resume.
    const paused = b.paused !== false;
    await change(q => { q.paused = paused; });
    // A line cancelled a moment before stays cancelled (S1-41), never put back in line as a stopped one.
    // A helper's task running now goes on (the answer that asked for it waits for it); only Cancel stops it.
    if (paused) for (const [id, l] of live) { if (find(now, id)?.kind === 'helper') continue; if (l.why !== 'cancel') l.why = 'stop'; l.ac.abort(); }
    else void pump();
    return json(res, 200, await view());
  },
  '/api/queue/clear': async ({ res, b }) => {
    // Finished lines, or with all every line still waiting (src/queue.ts cleared); what runs now is left running.
    await change(q => { q.items = Q.cleared(q, b.all === true); });
    queueHooks.linesEnded();
    sweepHelpers();
    return json(res, 200, await view());
  },
  '/api/queue/seen': async ({ res, b }) => {
    const ids = new Set((Array.isArray(b.ids) ? b.ids : []).filter((x): x is string => typeof x === 'string').slice(0, Q.MAX_ITEMS));
    await change(q => { for (const x of q.items) if (ids.has(x.id)) x.seen = true; });
    return json(res, 200, await view());
  },
};

/** At start: what was running when TOMLIN stopped goes back in line; then the queue is looked at every 3 s. */
export async function startQueue(): Promise<void> {
  // A plan edited: its picture lines follow their steps' new numbers (planner audit PQ2).
  editHooks.moved = async (project, moved) => void (await change(q => Q.followEdit(q, project, moved)));
  // Load when it's done on a model's card adds a Load line here (src/server/panes.ts, which cannot import this file).
  loadHooks.queue = addLoadLine;
  await change(q => Object.assign(q, Q.afterRestart(q)));
  queueRead = true;
  setInterval(() => void pump(), 3000).unref();
  void pump();
}
