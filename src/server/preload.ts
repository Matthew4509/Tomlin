// Load early: the loop (the rules and why are in src/preload.ts). Every 30 s while TOMLIN waits, the chat model of the
// person last chatted with is loaded when it fits the free RAM whole and swaps nothing out, then warmed with one short
// ask that any chat stops at once.
import { freemem, uptime } from 'node:os';
import { log } from '../log.ts';
import { runnerFetch } from '../engine.ts';
import { runnerHeaders } from '../runnerkeys.ts';
import { holdPreload, LastingFaults, preloadHeld, preloadOn, preloadWhy, WARM_ASK, WARM_TOKENS } from '../preload.ts';
import { nowModel, roleOf } from '../staff.ts';
import type { Pane } from '../pane.ts';
import { staff, staffId, store } from './core.ts';
import { answeringBusy, stepAnswers } from './answering.ts';
import { chatLetGo, chatList, chatPlace, connectChat, runnerFor, runnerUsed, runners, stampOf } from './panes.ts';
import { finderBusy } from './finder.ts';
import { transfers } from '../jobrun/copies.ts';
import { jobRoutes } from './jobs.ts';
import { speedTestRunning } from '../speedtest.ts';
import { linkedAskedAt } from '../jobrun/node.ts';
import { lentTo } from '../jobrun/maxnode.ts';
import { videoBusy } from '../video.ts';

export { holdPreload };

const startedAt = Date.now();
/** Loaded early, by model id: when (cleared for that model by the next chat). */
const tried = new Map<string, number>();
let lastWhy = '';
/** Models whose early load failed for a reason a load again would not mend (src/preload.ts LastingFaults). */
const lasting = new LastingFaults();

let running = false;

/** The model to load early: the chat model on this PC of the person last chatted with, else the one picked beside Connect. */
async function pickModel(): Promise<string> {
  const s = await store.settings();
  const m = staffId(s.who) ? staff.get(s.who.slice(6)) : undefined;
  const id = m ? (roleOf(m.role).kind ? '' : nowModel(m) ?? '') : s.chat.model ?? '';
  return id && chatList().some(x => x.id === id) ? id : '';
}

// A runner is "used" when it answers and when it finishes loading (src/server/panes.ts).
const lastUse = () => Math.max(0, ...[...runnerUsed.values()]);

export async function preloadTick(): Promise<void> {
  if (running) return;
  running = true;
  try {
    const s = await store.settings();
    const model = await pickModel();
    const entry = chatList().find(x => x.id === model);
    const at = model ? chatPlace(model) : null;
    // Nothing loaded is let go for an early load: not the model whose place it would take, nor those let go for the
    // graphics card's room (a model loaded by hand or for a linked PC stays loaded).
    const letGo = at && !('error' in at) && !at.already ? chatLetGo(model, s.chat.asked) : '';
    const place = !at ? '' : 'error' in at ? at.error : at.already ? '' : letGo ? `it would swap out ${letGo}, and an early load never lets a loaded model go` : at.level !== 'ok' || at.forced ? 'it would be a tight fit' : '';
    const stamp = model ? stampOf(model, entry?.bytes ?? 0) : '';
    const impact = model && jobRoutes.shareOn() ? jobRoutes.impactOf(model, false) : null;
    const copying = transfers.view().some(t => t.state === 'working' && t.kind !== 'fetch');
    const last = lastUse();
    const why = preloadWhy({
      on: preloadOn(s.chat.preload),
      model,
      held: preloadHeld(last),
      triedUnused: (tried.get(model) ?? 0) > last,
      loaded: !!runnerFor(model),
      anyLoading: runners.some(p => p.view.state === 'loading'),
      busy: answeringBusy() ? 'a model is answering' : speedTestRunning() ? 'the speed test for Max mode is running' : finderBusy() || (copying ? 'a model is being copied' : '') || (impact ? 'a linked PC is using this PC' : ''),
      idleMs: Date.now() - Math.max(startedAt, last),
      bytes: entry?.bytes ?? 0,
      ramFree: freemem(),
      place,
      lasting: model ? lasting.why(model, stamp) : '',
      ...(jobRoutes.shareOn() && linkedAskedAt() > 0 ? { linkedAgoMs: Date.now() - linkedAskedAt() } : {}),
      lentTo: lentTo() ?? '',
      clip: videoBusy(),
    });
    if (why) {
      lastWhy = why;
      return;
    }
    tried.set(model, Date.now());
    lastWhy = '';
    log.info('chat', `Loading ${entry?.name ?? model} early: TOMLIN is idle and it fits in the free RAM. A chat with it sent now joins this load; a load of any other model stops it first.`);
    const r = await connectChat(model, s.chat.asked, s.chat.threads, false, undefined, undefined, { keep: true, early: true });
    if ('error' in r) {
      if (lasting.keep(model, r.error, stamp)) log.info('chat', `${entry?.name ?? model} is not loaded early again until its file or this PC's model runners change.`);
      return void log.info('chat', `Loading ${entry?.name ?? model} early did not work: ${r.error}`);
    }
    for (let i = 0; i < 1800 && r.runner.view.state === 'loading'; i++) await new Promise(res => setTimeout(res, 500));
    // A failed load: kept when its reason lasts (the runners here cannot read the file, say), so it is not tried again
    // every time someone chats, only once the file or the runners change.
    const v = r.runner.view;
    if (v.state === 'failed' && v.model === model && v.error && lasting.keep(model, v.error, stamp)) log.info('chat', `${entry?.name ?? model} is not loaded early again until its file or this PC's model runners change.`);
    if (r.runner.view.state === 'connected' && r.runner.view.model === model && !answeringBusy(r.runner)) await warm(r.runner, entry?.name ?? model);
  } catch (e) {
    log.info('chat', `Load early skipped a turn: ${(e as Error).message}`);
  } finally {
    running = false;
  }
}

/** One short hidden ask, as a step: a chat on this runner stops it (src/server/answering.ts takeChat). */
async function warm(runner: Pane, name: string): Promise<void> {
  const base = runner.worker.base;
  if (!base) return;
  const ac = new AbortController();
  stepAnswers.set(ac, runner);
  const t0 = Date.now();
  try {
    const r = await runnerFetch(`${base}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', ...runnerHeaders(base) }, body: JSON.stringify({ messages: [{ role: 'user', content: WARM_ASK }], max_tokens: WARM_TOKENS, stream: false }), signal: ac.signal });
    await r.text();
    log.info('chat', `${name} is loaded early and warmed up (${((Date.now() - t0) / 1000).toFixed(1)} s).`);
  } catch {
    if (ac.signal.aborted) log.info('chat', `${name}'s warm-up stopped: a chat came in.`);
  } finally {
    stepAnswers.delete(ac);
  }
}

/** For the chat gear: why nothing is loaded early now ('' when it was, or is about to be). */
export const preloadNote = () => lastWhy;

// Not in the first minute after the PC started either: Windows is still busy then.
setInterval(() => void (uptime() > 120 ? preloadTick() : undefined), 30_000).unref();
