// The speed finder on this PC (src/speedfinder.ts its rules, src/finderrun.ts its run): what a test would try and how
// long it takes, the test itself (one at a time), its last result per model in data/speed-finder.json, and Go with this
// config / Undo. A linked PC asks for the same through the node doors /worker/tune-* (src/jobrun/node.ts), only when
// this PC's owner ticked "Allow host to test and change model run settings".
import { stat } from 'node:fs/promises';
import { freemem } from 'node:os';
import { join } from 'node:path';
import { readData, updateData } from '../atomic.ts';
import { cacheBytes, expertWeights, modelShape, tensorParts } from '../gguf.ts';
import { cardRestOf } from '../moeplace.ts';
import { ANSWER_LIMIT_MS, LOAD_WAIT_MS, answerLimit, finderHolds, foundRunner, runFinder, request, settleFree, stillLoading, timingsOf, type FinderDeps, type FinderRun } from '../finderrun.ts';
import { cardsNow, estimateMinutes, finderCards, hddWords, rescueRows, setupsFor, type ModelFacts, type NowFacts, type PcFacts, type Setup } from '../speedfinder.ts';
import { guessersFor, type Listed } from '../runset.ts';
import { runnerHeaders } from '../runnerkeys.ts';
import { contextOf, runnerFetch, streamChat } from '../engine.ts';
import { FILE_TOOLS } from '../filetools.ts';
import { testLineOf } from '../speedline.ts';
import { log, notSaved } from '../log.ts';
import { hereKey } from '../speed.ts';
import { shortBuild } from '../update.ts';
import type { RunOptions } from '../store.ts';
import { lastStart } from '../worker.ts';
import { buildNeededFor, buildNo } from '../runnerneed.ts';
import { buildOf, pinOfRunner } from '../runtimes.ts';
import { BUILD, HOME, type Routes, chatModels, hardware, json, runtimes, sampler, speeds, store } from './core.ts';
import { CONTEXTS, cardRunners, chatCards, cleanRun, connectChat, readCards, runOf, runOn, runnerFor, runners, runnersForCard, safePins } from './panes.ts';
import { answeringBusy, endAnswer, takeChat } from './answering.ts';
import { SMALLER_NAME, getSmaller, offerView, smallerOffer, type SmallerOffer } from './smaller.ts';
import { dropOffer, forgetGot, getGuesser, guesserOffer, guesserView, type GuesserOffer } from './guesserget.ts';
import { deleteModelHere } from './thispc.ts';
import { keepRecord, recordNow, setupHere } from './speedrecs.ts';
import { diskFacts } from './slowdisk.ts';
import { COLD } from '../loadwarm.ts';
import { tune, tuneChoices, type TuneSetup } from '../speedrecords.ts';
import { lentTo } from '../jobrun/maxnode.ts';
import { visionPathFor } from '../capabilities.ts';

const GB = 2 ** 30;
const FILE = join(HOME.data, 'speed-finder.json');
const nameOf = (file: string) => file.split('/').pop()!.replace(/\.gguf$/i, '');

/** This PC's chat models as the finder sees them (Ollama's are run by Ollama, not tested here). */
const listed = (): Listed[] => chatModels.list().filter(m => m.where !== 'ollama').map(m => ({ id: m.id, name: nameOf(m.file), bytes: m.bytes, ...(m.missing?.length ? { incomplete: true } : {}) }));

/** The card chat uses here (the biggest), with its free memory now; null on the CPU. */
/** One question's line in the log (src/speedline.ts); never throws and is not waited for. */
/** A streamed answer read to its end: llama-server's timings come on its last pieces. */
async function streamedTimings(res: Response): Promise<{ timings?: unknown; choices: { message: { content: string } }[] }> {
  let timings: unknown;
  let text = '';
  for (const line of (await res.text()).split(/\r?\n/)) {
    if (!line.startsWith('data: {')) continue;
    try {
      const j = JSON.parse(line.slice(6)) as { timings?: unknown; choices?: { delta?: { content?: unknown } }[] };
      if (j.timings) timings = j.timings;
      const c = j.choices?.[0]?.delta?.content;
      if (typeof c === 'string') text += c;
    } catch {
      // A piece that is not JSON is skipped.
    }
  }
  return { timings, choices: [{ message: { content: text } }] };
}

async function logTest(base: string, model: string, question: string, json: unknown, promptChars: number): Promise<void> {
  try {
    const line = testLineOf({ model, question, json, promptChars, ctx: await contextOf(base) });
    if (line) log.info('speed', line);
  } catch {
    // A line that cannot be written never costs a test.
  }
}

function cardNow(): { name: string; total: number; free: number } | null {
  const c = [...chatCards()].sort((a, b) => (b.total ?? 0) - (a.total ?? 0))[0];
  if (!c?.total) return null;
  const used = sampler.latest.gpu && !sampler.latest.gpu.shared ? sampler.latest.gpu.used : 0;
  return { name: c.name, total: c.total, free: Math.max(0, c.total - used) };
}

async function factsFor(id: string, run: RunOptions): Promise<{ pc: PcFacts; model: ModelFacts } | null> {
  const list = listed();
  const m = list.find(x => x.id === id);
  const path = chatModels.path(id);
  if (!m || !path) return null;
  const [shape, w] = await Promise.all([modelShape(path), expertWeights(path)]);
  const moe = (shape?.experts ?? 0) > 0;
  // What of it goes to the card besides the experts: not the token table or a lookup table, which stay in RAM (a chat
  // start's own sum, src/moeplace.ts; Qwen 4's 10.7 GB table counted as on the card left no room for a sweep at all).
  const parts = moe ? await tensorParts(path) : null;
  // The vision add-on every start puts on the card beside it (MAX-P2-1), as the chat start finds it (beside the copy it loads).
  const vision = moe ? visionPathFor(chatModels.loadPath(id) ?? path) : null;
  const cardExtra = vision ? await stat(vision).then(x => x.size, () => 0) : 0;
  const layers = w?.layers || shape?.layers || 0;
  // Sizes from the file's tensor list; without it, most of a mixture-of-experts file is its experts.
  const perLayer = moe && layers ? w?.perLayer || Math.round((m.bytes * 0.9) / layers) : 0;
  const rest = moe ? (w?.perLayer ? w.rest : Math.round(m.bytes * 0.1)) : m.bytes;
  const g = guessersFor(m, list).map(x => list.find(y => y.id === x)!).sort((a, b) => a.bytes - b.bytes)[0];
  const card = cardNow();
  const [gShape, known, s] = await Promise.all([g ? modelShape(chatModels.path(g.id) ?? '') : null, card ? readCards() : [], store.settings()]);
  // Every card the runners can use, biggest first, each with the runners that have code for it (a CUDA build is tried
  // only on cards it can run): the finder's card rows choose among them.
  // A model only the newest builds read: the installed card runners that new, less the one it starts on (its own when
  // it is held to one that new, else the first in Auto's order: src/server/panes.ts).
  const need = card ? await buildNeededFor(path) : '';
  const newEnough = need ? safePins('cuda').filter(pin => buildNo(buildOf(runtimes.pins[pin].name)) >= buildNo(need) && runtimes.installedPin(pin)) : [];
  const startsOn = newEnough.includes(pinOfRunner(run.runner)) ? pinOfRunner(run.runner) : newEnough[0];
  const otherBuilds = newEnough.filter(pin => pin !== startsOn).map(pin => ({ id: pin, name: runtimes.pins[pin].name }));
  return {
    pc: { cards: finderCards(known, card, runnersForCard), cores: hardware.cores, logical: hardware.threads, threads: s.chat.threads, models: list, runners: cardRunners(), ramFree: freemem() },
    model: { ...m, moe, ...(otherBuilds.length ? { otherBuilds } : {}), ...(parts ? { cardRest: cardRestOf(parts) } : {}), ...(cardExtra > 0 ? { cardExtra } : {}), ...((shape?.mtp ?? 0) > 0 ? { mtp: true } : {}), layers, expertsPerLayer: perLayer, rest, ctxBytes: shape ? cacheBytes(shape, run.ctx, run.cache) : 0, guesser: g ? { ...g, ctxBytes: gShape ? cacheBytes(gShape, run.ctx, 'f16') : 0 } : null },
  };
}

/** Row a as the PC has it now: what the loaded model holds on the card, or worked out from its sizes when not loaded. */
function nowFacts(f: { pc: PcFacts; model: ModelFacts }, run: RunOptions, cardBytes: number | null): NowFacts {
  const card = f.pc.cards[0];
  if (!card) return { run, spilled: false, cardBytes: 0 };
  if (cardBytes !== null) return { run, spilled: cardBytes < f.model.bytes * 0.95, cardBytes };
  return { run, spilled: f.model.bytes + f.model.ctxBytes > card.total - GB, cardBytes: 0 };
}

/** What the runner holding `id` has in RAM, on the card, and borrowed from RAM by the card. */
function held(id: string): { cardBytes: number; ramBytes: number; borrowed: number } | null {
  const p = runnerFor(id);
  const use = p?.view.state === 'connected' && p.view.pid ? sampler.latest.processes[p.view.pid] : undefined;
  return use ? { cardBytes: use.gpuDedicated, ramBytes: use.ram, borrowed: use.gpuShared } : null;
}

// ---- What a test would try ----

/** The smaller file of the same model that would sit wholly on the card (src/server/smaller.ts), or why there is none. */
async function smallerFor(id: string, f: { pc: PcFacts; model: ModelFacts }, run: RunOptions, now: NowFacts, size: 'quick' | 'full'): Promise<{ offer: SmallerOffer | null; why: string }> {
  const loaded = runnerFor(id)?.view.state === 'connected';
  const g = run.draft && run.draftOn !== 'ram' ? f.model.guesser : null;
  try {
    return await smallerOffer({
      name: f.model.name.replace(/-\d{5}-of-\d{5}$/i, ''),
      bytes: f.model.bytes,
      card: f.pc.cards[0] ?? null,
      held: loaded ? held(id)?.cardBytes ?? null : null,
      spilled: now.spilled,
      moe: f.model.moe,
      cacheBytes: f.model.ctxBytes,
      extra: g ? g.bytes + g.ctxBytes + 0.3 * GB : 0,
      measured: speeds.expect(hereKey(id)),
      size,
    });
  } catch (e) {
    return { offer: null, why: `it could not be worked out (${(e as Error).message})` };
  }
}

/** A guessing model to download for `id` (src/server/guesserget.ts): only when it has none on this PC and none is set. */
async function guesserFor(f: { model: ModelFacts }, run: RunOptions): Promise<{ offer: GuesserOffer | null; why: string }> {
  if (run.draft || f.model.guesser) return { offer: null, why: '' };
  try {
    return await guesserOffer({ name: f.model.name.replace(/-\d{5}-of-\d{5}$/i, ''), bytes: f.model.bytes });
  } catch (e) {
    return { offer: null, why: `it could not be worked out (${(e as Error).message})` };
  }
}

/** The last test as the guesser's delete offer reads it. */
const lastRun = (k: Kept | undefined) => (k ? { at: k.at, best: k.run.best, rows: k.run.rows.map(r => ({ id: r.id, run: { ...(r.run.draft ? { draft: r.run.draft } : {}) } })) } : null);

/**
 * What the test would try for `id` (Quick or Full), how long each takes, what is left out and why. `offers` false leaves
 * out the two downloads on offer (a smaller file, a guessing model): they look the model up online, which is the slow
 * part, so the window asks without them first, shows the choice at once, and asks again with them.
 */
export async function preview(id: string, size: 'quick' | 'full', contexts: number[] = [], offers = true) {
  const s = await store.settings();
  const run = runOf(s, id);
  const f = await factsFor(id, run);
  if (!f) return { status: 404, body: { error: 'That model is not on this PC any more (deleted or moved?).' } };
  const loaded = runnerFor(id);
  const on = loaded?.view.state === 'connected' && JSON.stringify(runOn(loaded)) === JSON.stringify(run) ? held(id) : null;
  const now = nowFacts(f, run, on?.cardBytes ?? null);
  const plan = setupsFor(f.pc, f.model, now, size, contexts.filter(n => CONTEXTS.includes(n)));
  // Y5/Y6: a model on a hard disk is said so, and the time counts a load from the disk for every row (diskFacts: its own
  // timed load, else the drive's measured speed). Its cold load, when one was timed, is the floor.
  const disk = diskFacts('chat', id, f.model.bytes);
  const coldLoad = s.loadSeconds[`chat:${id}${COLD}`] ?? 0;
  const figures = { loadSeconds: s.loadSeconds[`chat:${id}`] ?? 0, write: speeds.expect(hereKey(id)) ?? 0, read: speeds.get(hereKey(id))?.average?.read ?? 0, bytes: f.model.bytes, cold: Math.max(coldLoad, disk?.hdd ? disk.loadSeconds ?? 0 : 0), hdd: disk?.hdd === true };
  const quick = setupsFor(f.pc, f.model, now, 'quick').rows.length;
  const full = setupsFor(f.pc, f.model, now, 'full').rows.length + 1;
  const last = (await saved())[id];
  const none = { offer: null, why: '' };
  const [smaller, guess, drop] = await Promise.all([offers ? smallerFor(id, f, run, now, size) : none, offers ? guesserFor(f, run) : none, dropOffer(id, lastRun(last))]);
  // The "Guessing model" line under Not tried says what can be done: one to download below, or why none is offered.
  const left = plan.left.map(l => (l.name !== 'Guessing model' ? l : guess.offer ? { ...l, why: `${l.why}; one can be downloaded below` } : guess.why ? { ...l, why: `${l.why} (${guess.why})` } : l));
  return {
    status: 200,
    body: {
      model: id,
      name: f.model.name,
      rows: plan.rows.map(({ id: rid, name, why, tight }) => ({ id: rid, name, why, tight: tight === true })),
      left: smaller.why ? [...left, { name: SMALLER_NAME, why: smaller.why }] : left,
      // A download, not a try: offered on its own, and nothing is downloaded until its own Download button is pressed.
      smaller: smaller.offer ? offerView(smaller.offer) : null,
      // The same for a guessing model: downloaded only from its own button; after a test it did not win, offered for deletion.
      guesser: guess.offer ? guesserView(guess.offer) : null,
      drop,
      offers,
      minutes: { quick: estimateMinutes(quick, figures), full: estimateMinutes(full, figures) },
      // Y5: the model's file is on a hard disk ('' when not, or Windows does not say).
      hdd: disk?.hdd ? hddWords(disk.drive, f.model.bytes, freemem()) : '',
      ctx: run.ctx,
      found: run.found ?? null,
      contexts: CONTEXTS.filter(n => n !== run.ctx),
      card: f.pc.cards[0]?.name ?? null,
      last: last ? lastView(last) : null,
      undo: last?.before ? { at: last.appliedAt ?? last.at } : null,
      running: job ? { model: job.model, name: job.name, by: job.by } : null,
    },
  };
}

// ---- The test ----

interface Kept {
  at: string;
  size: 'quick' | 'full';
  run: FinderRun;
  /** The setup before Go with this config, for Undo. */
  before?: RunOptions;
  appliedAt?: string;
  applied?: string;
}

let job: { model: string; name: string; size: 'quick' | 'full'; by: string; started: string; run: FinderRun | null; stop: boolean } | null = null;
/** The measuring answer running now: Stop ends it at once. */
let answer: AbortController | null = null;

async function saved(): Promise<Record<string, Kept>> {
  const j = await readData<Record<string, Kept>>(FILE, {});
  return j && typeof j === 'object' ? j : {};
}
async function keep(id: string, k: Kept): Promise<void> {
  await updateData<Record<string, Kept>>(FILE, {}, now => ({ ...now, [id]: k }), 2);
}

const lastView = (k: Kept) => ({ at: k.at, size: k.size, run: k.run, applied: k.applied ?? null });

/** Each model's last speed test kept here (by model id), for the downloaded report (src/server/reportzip.ts): figures only. */
export const savedTests = async (): Promise<Record<string, { at: string; size: 'quick' | 'full'; run: FinderRun }>> => Object.fromEntries(Object.entries(await saved()).filter(([, k]) => k && typeof k === 'object' && k.run && Array.isArray(k.run.rows)).map(([id, k]) => [id, { at: k.at, size: k.size, run: k.run }]));

/** True while a test runs here: chats and linked PCs wait, with this said. */
export const finderBusy = () => (job && !job.run?.now?.startsWith('Putting') && (!job.run || job.run.state === 'running') ? `a speed test of ${job.name} is running here${job.by !== 'this PC' ? ` (asked by "${job.by}")` : ''}` : '');

/** Models unloaded for a moment and being loaded again (putBack, reload). */
const reloading = new Set<string>();
async function whileReloading<T>(id: string, fn: () => Promise<T>): Promise<T> {
  reloading.add(id);
  try {
    return await fn();
  } finally {
    reloading.delete(id);
  }
}

/** The model under test now (it is unloaded and loaded again between tries), or one being put back or reloaded; or null. */
export const finderTesting = () => finderHolds(job, reloading);

/**
 * Why a chat cannot be sent to model `id` of this PC now: a speed test is running on it (its tries load it several
 * ways and the answers would be cut off or spoil the figures). Null when none is.
 */
export function testingWords(id: string | null | undefined): string | null {
  if (!id || !job || job.model !== id || (job.run && job.run.state !== 'running')) return null;
  const rows = (job.run?.rows ?? []).filter(r => r.state !== 'not tried');
  const done = rows.filter(r => r.state === 'done' || r.state === 'failed').length;
  const left = done > 0 ? Math.max(1, Math.round(((Date.now() - Date.parse(job.started)) / 60_000 / done) * (rows.length - done))) : 0;
  return `A speed test is running on this model${left ? ` (about ${left} minute${left === 1 ? '' : 's'} left)` : ''}. You can send again when it ends.`;
}

export function jobView() {
  return job ? { model: job.model, name: job.name, size: job.size, by: job.by, started: job.started, run: job.run } : null;
}

/**
 * How a try loads the model and times it (the speed finder's and the tuner's): loaded with the setup tried (not saved),
 * asked the fixed prompts, and put back as it was at the end. `me.stop` ends a load being waited for.
 */
function finderDeps(id: string, me: { stop: boolean }, asked: Awaited<ReturnType<typeof store.settings>>['chat']['asked'], threads: number, wasLoaded: boolean, ctxBefore: number | undefined): FinderDeps {
  const stopped = () => me.stop;
  const loaded = () => {
    const p = runnerFor(id);
    return p?.view.state === 'connected' && p.worker.base ? p : null;
  };
  return {
    async load(run) {
      const p = runnerFor(id);
      if (p && answeringBusy(p)) throw new Error('someone started answering on this model, so the test stopped rather than cut them off');
      // Every runner with this model let go (a try that failed to start too), and its memory back with Windows before
      // the next try checks for room (L12: the last try's 150 GB still counted as used, and the rest were refused).
      const held = runners.filter(r => r.view.model === id);
      for (const r of held) await r.disconnect();
      if (held.length) {
        await settleFree({ read: freemem, sleep: ms => new Promise(r => setTimeout(r, ms)), stopped });
      }
      const c = await connectChat(id, asked, threads, false, run);
      if ('error' in c) return { error: c.error };
      const t0 = Date.now();
      for (let t = 0; t < LOAD_WAIT_MS / 500 && c.runner.view.state === 'loading' && !me.stop; t++) await new Promise(r => setTimeout(r, 500));
      // Still loading when the wait ran out: said so, so the finder tries it once more (mayPass) instead of calling
      // the setup one that does not load.
      if (c.runner.view.state === 'loading' && !me.stop) return { error: stillLoading(LOAD_WAIT_MS) };
      if (c.runner.view.state !== 'connected') return { error: c.runner.view.error ?? 'It did not load this way.' };
      return { seconds: c.runner.view.loadSeconds ?? Math.round((Date.now() - t0) / 100) / 10 };
    },
    async ask(kind) {
      const p = loaded();
      if (!p) throw new Error('the model was let go during the test');
      const ac = new AbortController();
      answer = ac;
      takeChat(ac, p, '', '', 'The speed finder');
      const limit = answerLimit(ac, ANSWER_LIMIT_MS);
      try {
        if (kind === 'chat') {
          // The write prompt the way a chat asks it: streamed, the file tools offered (none run), the chat's sampling,
          // through the chat's own code, which writes its own [speed] line ("answer", with the tools counted).
          const plain = request('write');
          const got = await streamChat(p.worker.base!, String(p.view.model ?? p.view.modelName ?? ''), [{ role: 'user', content: plain.messages[0].content }], () => undefined, ac.signal, plain.max_tokens, { tools: { defs: FILE_TOOLS, run: async () => 'Not available in a speed test: answer in words.', rounds: 1 } });
          return { text: got.text, write: Math.round(got.perSecond * 10) / 10, read: Math.round(got.read * 10) / 10, firstWord: 0, accepted: null };
        }
        const body: Record<string, unknown> & { messages: { content: string }[] } = request(kind);
        const res = await runnerFetch(`${p.worker.base}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', ...runnerHeaders(p.worker.base!) }, body: JSON.stringify(body), signal: ac.signal });
        if (!res.ok) throw new Error(`the model answered ${res.status}`);
        const json = body.stream ? await streamedTimings(res) : await res.json();
        // The same line a chat answer gets (src/speedline.ts), so the test's reading and writing can be set beside a chat's.
        void logTest(p.worker.base!, String(p.view.modelName ?? p.view.model ?? ''), kind, json, body.messages.reduce((n, m) => n + m.content.length, 0));
        const got = timingsOf(json);
        return got;
      } catch (e) {
        throw limit.fault(e);
      } finally {
        limit.clear();
        endAnswer(ac);
        answer = null;
      }
    },
    async memory() {
      // A fresh reading of what it holds (the sampler reads every second).
      await new Promise(r => setTimeout(r, 2500));
      const h = held(id) ?? { cardBytes: 0, ramBytes: 0, borrowed: 0 };
      return { ...h, cardFree: cardNow()?.free ?? null };
    },
    ramFit: () => (freemem() >= 2 * GB ? 'ok' : freemem() >= 0.5 * GB ? 'tight' : 'no'),
    async putBack() {
      await whileReloading(id, async () => {
        // Every runner with this model, a try that failed to start too (its "failed" would stay in the top bar).
        for (const p of runners.filter(r => r.view.model === id)) await p.disconnect();
        if (wasLoaded) {
          const c = await connectChat(id, asked, threads, false, undefined, undefined, ctxBefore ? { ctx: ctxBefore } : {});
          if ('error' in c) throw new Error(c.error);
        }
      });
    },
  };
}

/** Starts a test of `id` (one at a time on a PC). `by`: this PC, or the linked PC that asked. */
export async function start(id: string, size: 'quick' | 'full', contexts: number[], by: string): Promise<{ status: number; body: Record<string, unknown> }> {
  if (job && (!job.run || job.run.state === 'running')) return { status: 409, body: { error: `Busy: a speed test of ${job.name} is running here already${job.by !== 'this PC' ? ` (asked by "${job.by}")` : ''}. Wait for it, or stop it.` } };
  // Claimed before the first wait (the settings, the model's facts): a second press, or a linked PC's ask, in between is
  // refused above instead of starting a second test. Given back (to the last test's result) when this one does not start.
  const before = job;
  const me = { model: id, name: listed().find(m => m.id === id)?.name ?? id, size, by, started: new Date().toISOString(), run: null as FinderRun | null, stop: false };
  job = me;
  const giveBack = <T,>(r: T): T => {
    if (job === me) job = before;
    return r;
  };
  let s: Awaited<ReturnType<typeof store.settings>>;
  let saved0: RunOptions;
  let f: Awaited<ReturnType<typeof factsFor>>;
  try {
    s = await store.settings();
    saved0 = runOf(s, id);
    f = await factsFor(id, saved0);
  } catch (e) {
    throw giveBack(e);
  }
  if (!f) return giveBack({ status: 404, body: { error: 'That model is not on this PC any more (deleted or moved?).' } });
  me.name = f.model.name;
  const holder = runnerFor(id);
  if (holder && answeringBusy(holder)) return giveBack({ status: 409, body: { error: `${f.model.name} is answering something now. Wait for it to finish, then start the test.` } });
  const wasLoaded = holder?.view.state === 'connected';
  // The context it was loaded with, so it is put back with that one (not one picked again from what is free then).
  const ctxBefore = wasLoaded && holder ? runOn(holder).ctx : undefined;
  const asked = s.chat.asked;
  const threads = s.chat.threads;
  const ctxs = contexts.filter(n => CONTEXTS.includes(n));
  const stopped = () => me.stop;
  void runFinder({
    rows: setupsFor(f.pc, f.model, nowFacts(f, saved0, null), size, ctxs).rows,
    // Once it is loaded as it is now, the rows are picked from what it really holds on the card.
    plan: mem => setupsFor({ ...f.pc, cards: cardsNow(f.pc.cards, cardNow()) }, f.model, nowFacts(f, saved0, mem.cardBytes), size, ctxs).rows as Setup[],
    // The saved setup ran out of memory loading: the biggest card alone, and more of the model in RAM, tried first.
    rescue: fault => rescueRows(f.pc, f.model, nowFacts(f, saved0, null), fault),
    again: size === 'full',
    stopped,
    onChange: r => {
      me.run = r;
    },
    deps: finderDeps(id, me, asked, threads, wasLoaded, ctxBefore),
  }).then(async r => {
    me.run = r;
    await keep(id, { ...((await saved())[id] ?? {}), at: new Date().toISOString(), size, run: r }).catch(e => console.error(`The speed test could not be kept: ${(e as Error).message}`));
  }).catch(e => {
    console.error(`The speed test stopped: ${(e as Error).message}`);
  });
  return { status: 202, body: { job: jobView() } };
}

export function stop(): { job: ReturnType<typeof jobView> } {
  if (job) job.stop = true;
  answer?.abort();
  return { job: jobView() };
}

/**
 * The figure saved for a chosen row: the one the finder showed and ranked it by (Y3/Y4: the median of its prompts,
 * RowRun.pace); for a run kept before there was one, the slower of the prose and chat-style figures, as it was ranked then.
 */
function honestWrite(r: { write: number | null; chat: number | null; pace?: number | null }): number {
  if (typeof r.pace === 'number' && r.pace > 0) return r.pace;
  return r.write !== null && r.chat !== null && r.chat > 0 && r.chat < r.write ? r.chat : (r.write ?? 0);
}

/** Go with this config: the row from this PC's last test of `id`, saved as its setup (the one before kept for Undo). */
export async function apply(id: string, rowId: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const k = (await saved())[id];
  const row = k?.run.rows.find(r => r.id === rowId);
  if (!k || !row) return { status: 400, body: { error: 'That setup is not from this PC\'s last test of this model. Run the test again.' } };
  if (row.state !== 'done') return { status: 400, body: { error: `"${row.name}" did not finish its test, so it cannot be chosen.` } };
  const s = await store.settings();
  const before = runOf(s, id);
  const card = cardNow();
  // "Load even if it does not seem to fit" is the person's own tick, not part of a tested setup: it stays as it was.
  // How many cards the setup ran on (its own card choice, else every card chat uses), so src/cardpin.ts holds only a setup
  // found on one card to that card when more are fitted later.
  const cards = card ? (row.run.cards?.length ? Math.max(1, (await readCards()).filter(c => c.ids.some(i => row.run.cards!.includes(i))).length) : Math.max(1, chatCards().length)) : 0;
  const chosen = cleanRun({ ...row.run, ...(before.force ? { force: true } : {}), found: { at: k.at, build: shortBuild(BUILD), runner: foundRunner(row.run, lastStart), card: card ? `${card.name} ${Math.round(card.total / GB)} GB` : 'CPU', cards, write: honestWrite(row), read: row.read ?? 0 } }, id);
  await store.saveSettings({ run: { [id]: chosen } });
  if (row.write) speeds.add(hereKey(id), nameOf(chatModels.list().find(m => m.id === id)?.file ?? id), 'this PC', { write: honestWrite(row), tokens: 220, ...(row.read ? { read: row.read } : {}), ...(row.firstWord ? { first: row.firstWord } : {}) }, 'test');
  await keep(id, { ...k, before, appliedAt: new Date().toISOString(), applied: rowId });
  const loaded = await reload(id);
  // Its speed record under the setup now saved (src/speedrecords.ts): kept until a part of its fingerprint changes.
  if (row.write) await keepRecord(id, { name: nameOf(chatModels.list().find(m => m.id === id)?.file ?? id), write: honestWrite(row), read: row.read ?? 0, pin: pinOfRunner(chosen.runner) || runnerFor(id)?.view.pin || (lastStart ? runtimes.id('llama', lastStart.device) : ''), device: card ? 'card' : 'cpu', by: 'finder' }).catch(notSaved('finder', 'the speed record'));
  return { status: 200, body: { said: `Saved: ${row.name}.${loaded}`, run: chosen } };
}

/** Download the smaller file on offer (the finder window's Download button, its size shown). */
export async function downloadSmaller(id: string, b: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const s = await store.settings();
  const run = runOf(s, id);
  const f = await factsFor(id, run);
  if (!f) return { status: 404, body: { error: 'That model is not on this PC any more (deleted or moved?).' } };
  const on = runnerFor(id)?.view.state === 'connected' && JSON.stringify(runOn(runnerFor(id)!)) === JSON.stringify(run) ? held(id) : null;
  const sm = await smallerFor(id, f, run, nowFacts(f, run, on?.cardBytes ?? null), b.size === 'full' ? 'full' : 'quick');
  return getSmaller(b, sm.offer);
}

/** Download the guessing model on offer (the finder window's Download button, its size shown). */
export async function downloadGuesser(id: string, b: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const run = runOf(await store.settings(), id);
  const f = await factsFor(id, run);
  if (!f) return { status: 404, body: { error: 'That model is not on this PC any more (deleted or moved?).' } };
  return getGuesser(b, (await guesserFor(f, run)).offer, id);
}

/**
 * The guessing model the finder downloaded for `id` and the last test did not pick: {drop: true} deletes it (as Models'
 * Delete does), {drop: false} keeps it and stops offering. Only that offer, worked out again here, is acted on.
 */
export async function dropGuesser(id: string, b: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const d = await dropOffer(id, lastRun((await saved())[id]));
  if (!d || d.id !== b.id) return { status: 409, body: { error: 'That guessing model is not on offer to delete any more. Open Find the fastest setup again.' } };
  if (b.drop !== true) {
    await forgetGot(d.name);
    return { status: 200, body: { said: `Kept ${d.name}. It is not offered for deletion again.` } };
  }
  const r = await deleteModelHere('chat', d.id);
  if (r.status === 200) await forgetGot(d.name);
  return r.status === 200 ? { status: 200, body: { said: `Deleted ${d.name} (${(d.bytes / GB).toFixed(1)} GB freed).` } } : r;
}

/** Undo: the setup from before Go with this config. */
export async function undo(id: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const k = (await saved())[id];
  if (!k?.before) return { status: 400, body: { error: 'There is nothing to undo for this model.' } };
  await store.saveSettings({ run: { [id]: cleanRun(k.before, id) } });
  const { before: _b, appliedAt: _a, applied: _x, ...rest } = k;
  await keep(id, rest);
  const loaded = await reload(id);
  return { status: 200, body: { said: `Back to the setup it had before.${loaded}` } };
}

/** A model loaded and not answering is loaded again with its new setup; one answering uses it from its next load. */
async function reload(id: string): Promise<string> {
  const p = runnerFor(id);
  if (!p || p.view.state !== 'connected') return '';
  if (answeringBusy(p)) return ' It is answering now: it uses this from its next load.';
  const s = await store.settings();
  return whileReloading(id, async () => {
    await p.disconnect();
    const c = await connectChat(id, s.chat.asked, s.chat.threads);
    return 'error' in c ? ` It could not be loaded again: ${c.error}` : ' Loading it again with this setup.';
  });
}

// ---- The tuner: one setting at a time, the faster kept, 2 minutes at most (src/speedrecords.ts tune) ----

/** Each model's last tune here: its best setup and figure, for Use this setup. */
const tuned = new Map<string, { best: TuneSetup; write: number; read: number; pin: string; device: string; start: number }>();

const tuneWords = (t: TuneSetup) => [t.threads ? `${t.threads} threads` : 'threads Auto', t.batch ? `batch ${t.batch}` : 'batch Auto', `cache ${t.cache}`].join(', ');

/** A setup as a run to try: the saved one with the tuner's threads, batch and cache (flash attention as a smaller cache needs). */
function tunedRun(saved0: RunOptions, t: TuneSetup): RunOptions {
  const { fa, threads: _t, batch: _b, ...rest } = saved0;
  return { ...rest, cache: t.cache, ...(t.cache === 'f16' && fa ? { fa } : {}), ...(t.threads ? { threads: t.threads } : {}), ...(t.batch ? { batch: t.batch } : {}) };
}

/**
 * Tunes model `id` here for at most 2 minutes of tries, then puts it back as it was. Refused while a speed test runs,
 * while the model answers someone, or while this PC lends to another (the speed finder's and the speed test's guards);
 * stops as soon as one of those starts. The setup it started from and the fastest found are kept as speed records.
 */
export async function tuneModel(id: string, by = 'this PC'): Promise<{ status: number; body: Record<string, unknown> }> {
  if (job && (!job.run || job.run.state === 'running')) return { status: 409, body: { error: `Busy: a speed test of ${job.name} is running here already. Wait for it, or stop it.` } };
  const loan = lentTo();
  if (loan) return { status: 409, body: { error: `This PC is lending to "${loan}" now. Tune it when the loan ends.` } };
  const entry = listed().find(m => m.id === id);
  if (!entry) return { status: 404, body: { error: 'That model is not on this PC any more (deleted or moved?).' } };
  const holder = runnerFor(id);
  if (answeringBusy()) return { status: 409, body: { error: `${holder && answeringBusy(holder) ? entry.name : 'A model'} is answering something now. Wait for it to finish, then tune it.` } };
  // Claimed before the first wait (the settings): a second press in between is refused above, not a second tune.
  const before = job;
  const me = { model: id, name: entry.name, size: 'quick' as const, by, started: new Date().toISOString(), run: null as FinderRun | null, stop: false };
  job = me;
  let why = '';
  let timeUp = false;
  let cut: NodeJS.Timeout | null = null;
  const ran = new Map<string, { pin: string; device: string; read: number }>();
  try {
    const s = await store.settings();
    const saved0 = runOf(s, id);
    const wasLoaded = holder?.view.state === 'connected';
    const ctxBefore = wasLoaded && holder ? runOn(holder).ctx : undefined;
    const deps = finderDeps(id, me, s.chat.asked, s.chat.threads, wasLoaded, ctxBefore);
    const start: TuneSetup = { threads: saved0.threads || s.chat.threads || 0, batch: saved0.batch || 0, cache: saved0.cache };
    const result = await tune({
      start,
      choices: tuneChoices(hardware.cores, hardware.threads),
      // Between tries: stopped, a person's answer waiting on any model, or a loan started.
      busy: () => (me.stop && !timeUp ? 'it was stopped' : '') || why || (answeringBusy() ? 'someone is being answered' : '') || (lentTo() ? `this PC started lending to "${lentTo()}"` : ''),
      async measure(t, deadline) {
        // At the deadline a load being waited for, or an answer being timed, is ended (its figure does not count).
        if (cut) clearTimeout(cut);
        cut = setTimeout(() => {
          timeUp = true;
          me.stop = true;
          answer?.abort();
        }, Math.max(0, deadline - Date.now()));
        try {
          const l = await deps.load(tunedRun(saved0, t));
          if ('error' in l) return null;
          const p = runnerFor(id);
          await deps.ask('warm');
          const got = await deps.ask('write');
          ran.set(JSON.stringify(t), { pin: p?.view.pin ?? '', device: p?.view.device ?? '', read: got.read });
          return got.write > 0 ? got.write : null;
        } catch (e) {
          if (!me.stop) why = (e as Error).message;
          return null;
        }
      },
    });
    if (cut) clearTimeout(cut);
    me.stop = false;
    await deps.putBack().catch(e => log.warn('speed', `The tuner could not put ${entry.name} back as it was: ${(e as Error).message}`));
    if (result.ended === 'failed' || !result.write) return { status: 500, body: { error: `Nothing to tune: ${result.why || why || 'no setup gave a figure'}.` } };
    const ctx = setupHere(id).ctx;
    const startRan = ran.get(JSON.stringify(start));
    const bestRan = ran.get(JSON.stringify(result.best));
    // The setup it has now is measured under its fingerprint; the fastest found under its own.
    if (startRan) await keepRecord(id, { name: entry.name, write: result.start, read: startRan.read, pin: startRan.pin, device: startRan.device, by: 'tuner', setup: { ctx, ...start } });
    const better = JSON.stringify(result.best) !== JSON.stringify(start);
    if (better && bestRan) {
      await keepRecord(id, { name: entry.name, write: result.write, read: bestRan.read, pin: bestRan.pin, device: bestRan.device, by: 'tuner', setup: { ctx, ...result.best } });
      tuned.set(id, { best: result.best, write: result.write, read: bestRan.read, pin: bestRan.pin, device: bestRan.device, start: result.start });
    } else tuned.delete(id);
    const tried = result.steps.length;
    const end = result.ended === 'time' ? ' It stopped at 2 minutes.' : result.ended === 'busy' ? ` It stopped early: ${result.why}.` : '';
    const said = better
      ? `Faster: ${tuneWords(result.best)} wrote ${result.write} tokens a second, against ${result.start} as it is now (${tried} setups tried).${end}`
      : `Keep what you have: ${tuneWords(start)} wrote ${result.start} tokens a second, and nothing tried was clearly faster (${tried} setups tried).${end}`;
    log.info('speed', `Tuned ${entry.name}: ${said}`);
    return { status: 200, body: { said, better, best: result.best, write: result.write, start: result.start, steps: result.steps, ended: result.ended, record: recordNow(id) } };
  } finally {
    if (cut) clearTimeout(cut);
    if (job === me) job = before;
  }
}

/** Use this setup: the tuner's fastest setup for `id` saved as its run settings, its record kept under them. */
export async function useTuned(id: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const t = tuned.get(id);
  if (!t) return { status: 400, body: { error: 'There is no faster setup from a tune of this model. Tune it again.' } };
  const s = await store.settings();
  const chosen = cleanRun(tunedRun(runOf(s, id), t.best), id);
  await store.saveSettings({ run: { [id]: chosen } });
  tuned.delete(id);
  const name = listed().find(m => m.id === id)?.name ?? id;
  // The same measurement, under the settings as saved now.
  await keepRecord(id, { name, write: t.write, read: t.read, pin: t.pin, device: t.device, by: 'tuner' }).catch(notSaved('finder', 'the speed record'));
  const loaded = await reload(id);
  return { status: 200, body: { said: `Saved: ${tuneWords(t.best)}.${loaded}`, record: recordNow(id) } };
}

// ---- Routes ----

const sizeOf = (v: unknown) => (v === 'full' ? 'full' : 'quick');
const ctxList = (v: unknown) => (Array.isArray(v) ? v.map(Number).filter(n => CONTEXTS.includes(n)).slice(0, 6) : String(v ?? '').split(',').map(Number).filter(n => CONTEXTS.includes(n)).slice(0, 6));

/** The finder as a linked PC asks for it (the node doors): only ids and sizes cross, never a setup or a path. */
export async function tuneDoor(action: string, b: Record<string, unknown>, by: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const id = typeof b.model === 'string' ? b.model : '';
  if (action === 'preview') {
    const r = await preview(id, sizeOf(b.size), ctxList(b.contexts), b.offers !== false);
    return { status: r.status, json: r.body };
  }
  if (action === 'start') {
    const r = await start(id, sizeOf(b.size), ctxList(b.contexts), by);
    return { status: r.status, json: r.body };
  }
  if (action === 'state') return { status: 200, json: { job: jobView() } };
  if (action === 'stop') return { status: 200, json: stop() };
  if (action === 'apply') {
    const r = await apply(id, String(b.row ?? ''));
    return { status: r.status, json: r.body };
  }
  if (action === 'undo') {
    const r = await undo(id);
    return { status: r.status, json: r.body };
  }
  if (action === 'smaller') {
    const r = await downloadSmaller(id, b);
    return { status: r.status, json: r.body };
  }
  if (action === 'guesser') {
    const r = await downloadGuesser(id, b);
    return { status: r.status, json: r.body };
  }
  if (action === 'guesser-drop') {
    // Deleting a model of this PC from another one asks this PC's app lock PIN (Network, Free up space): the speed test's
    // tick is not enough for it. Keeping it (stop offering) is.
    if (b.drop === true) return { status: 403, json: { error: 'Delete it from Network: that PC\'s Free up space (its app lock PIN is asked there). Keeping it can be said here.' } };
    const r = await dropGuesser(id, b);
    return { status: r.status, json: r.body };
  }
  return { status: 404, json: { error: 'No such speed test door.' } };
}

export const finderGet: Routes = {
  '/api/speed/find': async ({ res, url }) => {
    const r = await preview(url.searchParams.get('model') ?? '', sizeOf(url.searchParams.get('size')), ctxList(url.searchParams.get('contexts')), url.searchParams.get('offers') !== '0');
    return json(res, r.status, r.body);
  },
  '/api/speed/find/state': async ({ res }) => json(res, 200, { job: jobView() }),
};

export const finderPost: Routes = {
  '/api/speed/find/start': async ({ res, b }) => {
    const r = await start(String(b.model ?? ''), sizeOf(b.size), ctxList(b.contexts), 'this PC');
    return json(res, r.status, r.body);
  },
  '/api/speed/find/stop': async ({ res }) => json(res, 200, stop()),
  '/api/speed/tune': async ({ res, b }) => {
    const r = await tuneModel(String(b.model ?? ''));
    return json(res, r.status, r.body);
  },
  '/api/speed/tune/use': async ({ res, b }) => {
    const r = await useTuned(String(b.model ?? ''));
    return json(res, r.status, r.body);
  },
  '/api/speed/find/apply': async ({ res, b }) => {
    const r = await apply(String(b.model ?? ''), String(b.row ?? ''));
    return json(res, r.status, r.body);
  },
  '/api/speed/find/undo': async ({ res, b }) => {
    const r = await undo(String(b.model ?? ''));
    return json(res, r.status, r.body);
  },
  '/api/speed/find/smaller': async ({ res, b }) => {
    const r = await downloadSmaller(String(b.model ?? ''), b);
    return json(res, r.status, r.body);
  },
  '/api/speed/find/guesser': async ({ res, b }) => {
    const r = await downloadGuesser(String(b.model ?? ''), b);
    return json(res, r.status, r.body);
  },
  '/api/speed/find/guesser-drop': async ({ res, b }) => {
    const r = await dropGuesser(String(b.model ?? ''), b);
    return json(res, r.status, r.body);
  },
};
