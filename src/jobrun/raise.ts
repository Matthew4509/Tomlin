// Starts a runner on this PC again with a larger context from inside a running answer (src/ctxraise.ts decides and
// words it, src/engine.ts asks for it). Used by an answer this PC writes for a linked PC (its owner's tick for run
// settings decides) and by this PC's own chat. Tested in test/ctxraise.test.ts.
import type { Pane } from '../pane.ts';
import type { RaiseGate, RaiseState } from '../engine.ts';
import { noRaiseWords, OTHERS_ON, planRaise, raisedWords, raiseFailedWords, raisingWords } from '../ctxraise.ts';
import { d, sleep } from './shared.ts';

/** Waits until `pane` has `id` connected; an error text when it failed, was stopped or took over 15 minutes. */
async function loaded(pane: Pane, id: string, signal: AbortSignal): Promise<string> {
  const t0 = Date.now();
  for (;;) {
    await sleep(400);
    if (signal.aborted) return 'stopped';
    const v = pane.view;
    if (v.state === 'connected' && v.model === id) return '';
    if (v.state === 'failed') return v.error ?? 'the runner stopped';
    if (v.state === 'connected' && v.model !== id) return 'another model was loaded in its place';
    if (Date.now() - t0 > 15 * 60_000) return 'it took over 15 minutes to load';
  }
}

/**
 * The raise for one answer on `pane`, or undefined when `gate` is not given. `onPane` (set by the caller): the new
 * runner, when the model came back in another one.
 */
export function raiseOn(pane: Pane, gate: RaiseGate | undefined, onPane?: (p: Pane) => void): RaiseState | undefined {
  if (!gate) return undefined;
  const pc = gate.pc;
  let at = pane;
  const state: RaiseState = {
    times: 0,
    ask: async signal => {
      const id = at.view.model;
      const name = d.chatList().find(m => m.id === id)?.name ?? id ?? 'the model';
      if (!id || at.view.state !== 'connected') return null;
      const no = gate.why();
      if (no) {
        gate.say(noRaiseWords(name, pc, no));
        return null;
      }
      // This answer is one; any other on the runner (a chat, a step, a second slot) would be cut off by the reload.
      if ((d.onPane?.(at) ?? 0) > 1) {
        gate.say(noRaiseWords(name, pc, OTHERS_ON));
        return null;
      }
      const entry = d.chatList().find(m => m.id === id);
      const s = await d.store.settings();
      const run = d.runOn(at);
      const plan = planRaise({ current: run.ctx, trained: entry?.trained ?? null, fits: ctx => d.fit(id, { ...d.runOf(s, id), ctx }).level === 'ok' });
      if ('why' in plan) {
        gate.say(noRaiseWords(name, pc, plan.why));
        return null;
      }
      gate.say(raisingWords(name, pc, run.ctx, plan.ctx));
      await at.disconnect();
      const got = await d.connectChat(id, s.chat.asked, s.chat.threads, false, undefined, undefined, { ctx: plan.ctx });
      const bad = 'error' in got ? got.error : await loaded(got.runner, id, signal);
      if (!bad && 'runner' in got && got.runner.worker.base) {
        at = got.runner;
        onPane?.(at);
        gate.say(raisedWords(name, pc, plan.ctx));
        return got.runner.worker.base;
      }
      if (signal.aborted) return null;
      // Did not load larger: back as it was, so the person's model is not left unloaded.
      gate.say(raiseFailedWords(name, plan.ctx, bad || 'it did not load'));
      const back = await d.connectChat(id, s.chat.asked, s.chat.threads, false, undefined, undefined, { ctx: run.ctx });
      if (!('error' in back) && !(await loaded(back.runner, id, signal))) {
        at = back.runner;
        onPane?.(at);
      }
      return null;
    },
  };
  return state;
}
