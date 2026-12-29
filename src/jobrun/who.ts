// Who answers: a model on this PC, a linked PC's, or a hire's own brains with their fallback and backup.
import { loadGivenUp, loadWaitMs } from '../wake.ts';
import { CONTINUE_ASK, NoPrefill, streamChat, repeatWatch, type AskOpts, type ChatTurn } from '../engine.ts';
import * as brains from '../brains.ts';
import { matchModel, nowModel, type StaffMember } from '../staff.ts';
import { chatNeed, memOfReport, ramFit } from '../calc.ts';
import type { Pane } from '../pane.ts';
import { scope } from '../meter.ts';
import { d, sleep } from './shared.ts';
import { clusterHeld, freshHello, hello, lastModel, remoteBrain, sharedGone, sharedName, sharedWhy } from './links.ts';
import * as replacement from '../replacement.ts';
import * as carry from '../carry.ts';
import type { Brain, ChatSeat, HireBrain, Hello } from '../jobrun.ts';
import { askerWords, loads, type LoadLine } from '../loadlog.ts';
import { log } from '../log.ts';
import { pcLogId } from '../pclog.ts';
import { totalmem } from 'node:os';
import { expectFor, kindWords, warmNow } from '../loadwarm.ts';
import { MARGIN } from '../loadeta.ts';
import { liveLoadOf, liveLoadText, type LiveLoad } from '../loadline.ts';
import { raiseOn } from './raise.ts';
import { pcWanted } from '../appuse.ts';

/** What a step says while it waits; a load also gives its live estimate (`load`), sent on to a PC that asked for it. */
export type Stage = (text: string, load?: LiveLoad) => void;
/** A load's live estimate is sent at most this often (and only when its words change). */
export const LIVE_EVERY_MS = 15_000;

// ---- Who answers ----

/** A model on this PC: `runner` (the one holding a hire's or a step's model), else the main runner. */
export function localBrain(label: string, runner?: Pane): Brain {
  const seat = (): ChatSeat => runner ?? d.chat;
  const chat = async (turns: ChatTurn[], maxTokens: number, onText: (t: string) => void, signal: AbortSignal, opts: AskOpts = {}) => {
    // Stop pressed before the call: the abort event has been and gone, so the listener below would never hear it, and
    // the whole answer would be written (and its claim would take the runner from whoever has it).
    if (signal.aborted) throw new Error('Stopped.');
    const r = seat();
    if (r.view.state !== 'connected' || !r.worker.base) throw new Error('The chat model is not connected any more (it was disconnected, or the PC ran out of memory).');
    const ac = new AbortController();
    const stop = () => ac.abort();
    signal.addEventListener('abort', stop);
    d.claim(ac, runner);
    d.touch(runner);
    let shown = '';
    let repeated = false;
    brain.last = null;
    brain.thought = null;
    brain.drafts = null;
    brain.cut = false;
    // A tool answer whose context still fills after compacting: the runner started again larger (src/jobrun/raise.ts),
    // when the caller allowed it (raiseGate). The answer's later rounds then go to the runner it came back in.
    const raise = opts.raise ?? (opts.tools ? raiseOn((runner ?? d.chat) as Pane, opts.raiseGate, p => {
      if (runner) runner = p;
    }) : undefined);
    try {
      const repeats = repeatWatch(opts.repeatSentences !== false);
      const ask = (t: ChatTurn[]) => streamChat(r.worker.base!, r.view.model ?? '', t, text => {
        const cut = repeats(text);
        shown = cut ?? text;
        onText(shown);
        if (cut !== null) {
          repeated = true;
          ac.abort();
        }
      }, ac.signal, maxTokens, {
        ...opts,
        ...(raise ? { raise } : {}),
        // The working's last part in place of an empty answer: not put through the repeat watch (it repeats by nature).
        onStandIn: text => {
          shown = text;
          onText(shown);
        },
      });
      let got;
      try {
        got = await ask(turns);
      } catch (error) {
        // Continue (from a linked PC) on a model that cannot go on from inside its answer: it is asked to carry on.
        if (!(error instanceof NoPrefill)) throw error;
        got = await ask([...turns, { role: 'user', content: CONTINUE_ASK }]);
      }
      brain.cut = got.cut && !repeated;
      if (got.perSecond > 0) brain.last = { write: got.perSecond, tokens: got.tokens, ...(got.read > 0 ? { read: got.read } : {}), ...(got.readTokens ? { readTokens: got.readTokens } : {}), ...(got.rounds ? { rounds: got.rounds } : {}), ...(got.sent ? { sent: got.sent } : {}) };
      if (got.thought) brain.thought = { text: got.thought, seconds: got.thoughtSeconds, ...(got.thoughtStopped ? { stopped: got.thoughtStopped } : {}) };
      if (got.drafts?.length) brain.drafts = got.drafts;
    } catch (error) {
      if (signal.aborted) throw new Error('Stopped.');
      if (!ac.signal.aborted) throw new Error(`The model stopped part-way: ${(error as Error).message}.`);
      // The repeat cut keeps what came before the repeating; anything else that ended it (the chat window took
      // the model) leaves half an answer, which must not pass as a whole one.
      if (!repeated) throw new Error('The chat window took over the model part-way through. Run the step again when the chat has finished.');
    } finally {
      signal.removeEventListener('abort', stop);
      d.release(ac);
      d.touch(runner);
    }
    if (signal.aborted) throw new Error('Stopped.');
    return shown;
  };
  const brain: Brain = {
    label,
    ctx: runner ? d.runOn(runner).ctx : d.runNow().ctx,
    model: () => seat().view.model ?? null,
    chat,
    ask: (system, user, maxTokens, onText, signal, opts) => chat([{ role: 'system', content: system }, { role: 'user', content: user }], maxTokens, onText, signal, opts),
    last: null,
  };
  return brain;
}

/**
 * The queue's own work here may change what is loaded (it does one thing at a time on each PC): a chat model that does not fit can have the
 * picture model unloaded first, when it is not drawing. Never for work a linked PC sent (the node decides that).
 */
function imageMayGo(): boolean {
  const sc = scope.getStore();
  return !!sc?.queue && !sc.forPc && d.imagePane.view.state === 'connected' && !d.imageBusy();
}

/** How long a busy linked PC gets to answer the second time a chat asks whether it is there. */
export const SLOW_HELLO_MS = 20_000;

/** How long a send waits for a PC's hello when that PC said it can answer under 5 s ago (candidate). */
export const HELLO_PEEK_MS = 300;

/** Whether a brain can answer now, or could be loaded here, without loading anything. */
/**
 * `slow` (a chat's send): a linked PC that ran out of time is asked once more with longer to answer, and `slow` is told
 * first, so a PC busy drawing or loading a model is not called off after one 3 s miss (as the picture path does,
 * src/jobrun/links.ts). One that refused or is not there is off at once.
 */
/**
 * `said`: what a linked PC answered just now, kept for the step after (brainForRef), so a PC that needed the longer wait
 * is not asked again with a short one. `stop` (a chat's Stop) ends either wait at once.
 */
export async function candidate(ref: string, slow?: (pc: string) => void, stop?: AbortSignal): Promise<brains.Candidate & { said?: Hello }> {
  const s = await d.store.settings();
  const b = brains.parseRef(ref);
  if (b.kind === 'remote') {
    const r = s.remotes.find(x => x.id === b.pc);
    if (!r) return { ref, ready: false, loadable: false, why: 'its PC is no longer linked', gone: true };
    // The PC as its card names it, never its own name (src/brains.ts pcShown).
    const pcName = brains.pcShown(r, s.remotes);
    try {
      // It is always asked. When it said it can answer under 5 s ago (src/jobrun/links.ts freshHello), the answer is
      // waited for only HELLO_PEEK_MS: a PC that has gone off since, or answers with a page, says so by then and takes
      // the usual path (the slow wait, Pick a backup); a busy PC slow to answer goes ahead on what it said a moment ago,
      // without the 3 s or more of a slow hello before the first word. One that said it cannot is waited for as before.
      const recent = freshHello(r.id);
      const ok = recent && (b.model ? !sharedWhy(r, recent, b.model) : !!recent.model) ? recent : null;
      let late = false;
      const asked = hello(r, 3000, stop).catch(e => {
        if (late || !slow || stop?.aborted || !(e as { timedOut?: boolean }).timedOut) throw e;
        slow(pcName);
        return hello(r, SLOW_HELLO_MS, stop);
      });
      let h: Hello;
      if (ok) {
        const peek = await Promise.race([asked.then(x => ({ x }), (e: unknown) => ({ e })), sleep(HELLO_PEEK_MS).then(() => null)]);
        if (peek && 'e' in peek) throw peek.e;
        if (!peek) {
          // Still asking: what it says later only updates what is kept (links.ts hello), and a slow wait is not told.
          late = true;
          void asked.catch(() => undefined);
        }
        h = peek ? peek.x : ok;
      } else h = await asked;
      // One of the models it lets linked PCs use: it answers, loading it there first when it is not loaded.
      if (b.model) {
        const why = sharedWhy(r, h, b.model);
        return why ? { ref, ready: false, loadable: false, why, ...(sharedGone(r, h, b.model) ? { gone: true } : {}) } : { ref, ready: true, loadable: false, why: '', said: h };
      }
      return h.model ? { ref, ready: true, loadable: false, why: '', said: h } : { ref, ready: false, loadable: false, why: `"${pcName}" has no chat model loaded` };
    } catch {
      // Named with its address when another linked PC has the same name (two "Worker PC"s).
      return { ref, ready: false, loadable: false, why: `"${pcName}" is off or not answering` };
    }
  }
  if (b.kind !== 'here') return { ref, ready: false, loadable: false, why: '' };
  const entry = d.chatList().find(m => m.id === b.id);
  if (!entry) return { ref, ready: false, loadable: false, why: 'its model is not on this PC any more', gone: true };
  if (d.runnerFor(b.id)?.view.state === 'connected') return { ref, ready: true, loadable: false, why: '' };
  // Beside the loaded models when it fits, else in place of the least recently used one not answering (src/runners.ts).
  const at = d.place(b.id);
  if ('error' in at && imageMayGo()) return { ref, ready: false, loadable: true, why: `${entry.name} is not loaded (the picture model makes way for it)` };
  if ('error' in at) return { ref, ready: false, loadable: false, why: at.error.replace(/\.$/, '') };
  return { ref, ready: false, loadable: true, why: `${entry.name} is not loaded` };
}

/**
 * The brain for a ref: a paired PC's loaded model, a model on this PC (loaded now if another one is in memory), or
 * with no ref the connected one. `forWhat` names who it is for in the messages ("the coder", "Rowan").
 */
export async function brainForRef(want: string, forWhat: string, change: string, stage: Stage, signal: AbortSignal, said?: Hello): Promise<{ brain: Brain; pc: string; model: string; here: boolean; pane?: Pane }> {
  const s = await d.store.settings();
  const b = brains.parseRef(want);
  if (b.kind === 'remote') {
    const r = s.remotes.find(x => x.id === b.pc);
    if (!r) throw new Error(`The PC chosen for ${forWhat} is no longer paired. Choose again ${change}.`);
    // The PC as its card names it, never its own name (src/brains.ts pcShown).
    const pcName = brains.pcShown(r, s.remotes);
    let h;
    try {
      // What it answered a moment ago (`said`, from candidate) is used as it is: a busy PC that needed the longer wait
      // would not answer a second, shorter one.
      h = said ?? (await hello(r, undefined, signal));
    } catch (e) {
      if (signal.aborted) throw new Error('Stopped.');
      throw new Error(`The linked PC "${pcName}" did not answer at ${r.url}: ${(e as Error).message}. Check that TOMLIN is running there with Node picked at the top of its This PC page, or choose another model for ${forWhat}.`);
    }
    if (b.model) {
      const why = sharedWhy(r, h, b.model);
      if (why) throw new Error(`${why[0].toUpperCase()}${why.slice(1)}. Choose another model for ${forWhat} ${change}.`);
      const sh = h.models.find(x => x.id === b.model)!;
      const pcSaid = pcName;
      stage(`${forWhat[0].toUpperCase()}${forWhat.slice(1)} is ${sh.name} on the PC "${pcSaid}"${sh.loaded ? '' : ' (it loads there first)'}.`);
      return { brain: remoteBrain(r, h, sh, stage), pc: pcName, model: sh.name, here: false };
    }
    if (!h.model) throw new Error(`The linked PC "${pcName}" has no chat model connected. On that PC, pick a model and press Connect, then try again.`);
    stage(`${forWhat[0].toUpperCase()}${forWhat.slice(1)} is ${h.model} on the PC "${pcName}".`);
    // `stage` goes with it, as for a model asked by name: what that PC says while this waits (its place in that PC's
    // line, a load, a lost connection) is shown in the chat. Without it a chat waiting behind another there said nothing.
    return { brain: remoteBrain(r, h, undefined, stage), pc: pcName, model: h.model, here: false };
  }
  const here = (label: string, model: string, runner?: Pane) => ({ brain: localBrain(label, runner), pc: 'this PC', model, here: true, pane: runner });
  if (b.kind === 'none') {
    if (d.chat.view.state !== 'connected') throw new Error(`No chat model is connected. Connect one, or choose a model for ${forWhat} ${change}.`);
    return here(d.chat.view.modelName ?? 'the connected model', d.chat.view.modelName ?? '');
  }
  const id = b.id;
  const entry = d.chatList().find(m => m.id === id);
  if (!entry) throw new Error(`The model chosen for ${forWhat} is not in the models folder any more. Choose again ${change}.`);
  const on = d.runnerFor(id);
  if (on?.view.state === 'connected') return here(entry.name, entry.name, on);
  // Two or more chat models can be loaded: beside the kept ones when the pair fits, else in place of one not kept.
  let at = d.place(id);
  if ('error' in at && imageMayGo()) {
    stage(`Unloading the picture model to make room for ${entry.name}…`);
    await d.imagePane.disconnect();
    await sleep(1500);
    at = d.place(id);
  }
  if ('error' in at) throw new Error(`${at.error.replace(/\.$/, '')} (for ${forWhat}).`);
  const swapped = !at.already && at.replaces ? d.runnerFor(at.replaces) : null;
  if (swapped && d.busy(swapped)) throw new Error('That model is still answering. Wait for it to finish (or press Stop), then try again.');
  // Cold or warm, each kind's own time (src/loadwarm.ts): one time kept for both said 22.8 s before a 470 s load (L1).
  const warm = warmNow(s.loadSeconds, `chat:${id}`, entry.bytes, totalmem());
  const expected = Math.round(expectFor(s.loadSeconds, `chat:${id}`, warm, Math.round(entry.bytes / (150 * 2 ** 20)) + 4));
  const from = swapped ? swapped.view.modelName : null;
  let noted: LoadLine | null = null;
  if (!at.already) {
    // Who made this PC load it, kept for the hello and written to the log (an unexplained load spoiled a run, 10 Nov).
    const asker = askerWords(scope.getStore());
    noted = loads.add({ model: entry.name, asker });
    // Into the day log too, not only the window: a load another PC asked for left no line there (L33).
    const line = `Loading ${entry.name} for ${asker} (${forWhat}).`;
    console.log(line);
    log.info('load', line);
  }
  if (!at.already) stage(`${from ? `Unloading ${from}, then loading` : 'Loading'} ${entry.name} for ${forWhat} (about ${Math.ceil(expected * MARGIN)} s, ${kindWords(warm)})…`);
  try {
    return here(entry.name, entry.name, await loadedFor(id, entry, forWhat, expected, () => d.connectChat(id, s.chat.asked, s.chat.threads), stage, signal));
  } catch (e) {
    // It never loaded (refused, failed, stopped, given up on): this PC's load list says so, not "Loaded".
    if (noted) loads.failed(noted, (e as Error).message.replace(`${entry.name} did not load for ${forWhat}: `, '').replace(` (for ${forWhat})`, ''));
    throw e;
  }
}

/**
 * Tells `stage` a load's live estimate from its loading screen's views, at most every `every` ms and only when its
 * words change (the first one at once): the words for an older asking PC, the figures beside them for a newer one.
 */
export function liveSender(name: string, stage: Stage, every = LIVE_EVERY_MS, clock: () => number = Date.now): (v: Parameters<typeof liveLoadOf>[1]) => void {
  let at = -Infinity;
  let said = '';
  return v => {
    const l = liveLoadOf(name, v);
    const text = liveLoadText(l);
    const now = clock();
    if (text === said || now - at < every) return;
    at = now;
    said = text;
    stage(text, l);
  };
}

/** How many loadedFor calls wait on each runner's load now: a Stop lets the load go only when it was the last one. */
export const loadWaiters = new Map<Pane, number>();

/** Loads chat model `id` here and waits until it is connected; throws with the reason when it does not load. */
async function loadedFor(id: string, entry: { name: string }, forWhat: string, expected: number, connect: () => ReturnType<typeof d.connectChat>, stage: Stage, signal: AbortSignal): Promise<Pane> {
  const got = await connect();
  if ('error' in got) throw new Error(`${got.error.replace(/\.$/, '')} (for ${forWhat}).`);
  const runner = got.runner;
  loadWaiters.set(runner, (loadWaiters.get(runner) ?? 0) + 1);
  try {
    const t0 = Date.now();
    // How far the load has got (the runner's own count, or the bytes read: src/loadeta.ts), and when it last went up.
    let done = -1;
    let movedAt: number | null = null;
    // The live estimate (src/loadeta.ts, as this PC's loading screen has it), told every LIVE_EVERY_MS when it changed.
    const live = liveSender(entry.name, stage);
    for (;;) {
      await sleep(400);
      const view = runner.view.state === 'loading' && runner.view.model === id ? runner.worker?.track?.view(Date.now()) : undefined;
      const now = view?.done;
      if (typeof now === 'number' && now > done) {
        done = now;
        movedAt = Date.now();
      }
      if (view) live(view);
      if (signal.aborted) {
        // Let go only when nobody else waits on this load and it is still this model's: another step or hire asked for
        // the same model goes on waiting, and a runner already loading another model is not this caller's to stop.
        if (runner.view.state === 'loading' && runner.view.model === id && (loadWaiters.get(runner) ?? 0) <= 1) await runner.disconnect();
        throw new Error('Stopped.');
      }
      const v = runner.view;
      if (v.state === 'connected' && v.model === id) break;
      if (v.state === 'failed') throw new Error(`${entry.name} did not load for ${forWhat}: ${v.error ?? 'the runner stopped.'}`);
      // While the old model is unloading the runner still names it: only another model connected (or nothing at all
      // for a while) means someone else took the runner.
      if (v.model !== id && (v.state === 'connected' || (v.state === 'disconnected' && Date.now() - t0 > 30_000))) throw new Error(`Another model was loaded in place of ${entry.name} while it was loading. Try again.`);
      // 15 minutes, or twice what this model took here before: a model known to take 16 minutes is not stopped at 15. Still
      // reading by then: waited for, until it has not moved for 5 minutes.
      if (loadGivenUp(Date.now() - t0, expected, movedAt === null ? null : Date.now() - movedAt)) {
        // Given up on: the load is stopped too. Left running, it finished later with nobody waiting and no mark that a
        // linked PC loaded it, so it was held as the owner's own and never let go (1 Dec: 144 GB on Worker PC).
        if (runner.view.model === id) await runner.disconnect().catch(() => undefined);
        throw new Error(`${entry.name} took over ${Math.round(loadWaitMs(expected) / 60_000)} minutes to load, so its load was stopped. Try a smaller model.`);
      }
    }
    stage(`${entry.name} loaded in ${runner.view.loadSeconds ?? Math.round((Date.now() - t0) / 1000)} s.`);
    return runner;
  } finally {
    const n = (loadWaiters.get(runner) ?? 1) - 1;
    if (n > 0) loadWaiters.set(runner, n);
    else loadWaiters.delete(runner);
  }
}

/**
 * A hire's own brain: the preferred one, loaded on this PC when it is not loaded yet; the fallback only when the
 * preferred one cannot answer at all (its PC is off, it does not fit here). A hire with no model given answers on the connected model, as before. Nothing is loaded on a
 * paired PC.
 */
export async function hireBrain(m: StaffMember, stage: (text: string) => void, signal: AbortSignal, only?: string, streamedBack = false): Promise<HireBrain> {
  // A switch made by a paired PC (one of the hire's own models) counts here too, until "Back to the default".
  const own = brains.refsOf({ model: nowModel(m) ?? m.model, fallback: m.fallback });
  // A backup picked while their PC was off comes after the first choice and before the fallback.
  const refs = only !== undefined ? [only].filter(Boolean) : brains.withCover(own, m.cover);
  const first = m.name.split(/\s+/)[0];
  // An app holding the PC for its own work gives it back first (2.4.2, src/server/apps.ts): it has the lock screen's minute.
  if (!refs.length) {
    await pcWanted('here', `${first}'s work`, stage, signal);
    return { ...(await brainForRef('', first, 'in Team', stage, signal)), ref: '', note: '', intern: false };
  }
  const cands = await Promise.all(refs.map(r => candidate(r, pc => stage(`"${pc}" is slow to answer (it may be busy): waiting a little longer…`), signal)));
  // Stop pressed while a linked PC was asked: nothing is picked and no backup is offered.
  if (signal.aborted) throw new Error('Stopped.');
  const pick = brains.pickBrain(cands);
  // The first choice's model is gone (deleted, or moved off that PC), and nothing else can answer: the hire says so, with
  // what TOMLIN knows that could take its place. Suggestions only; the owner presses every button they name.
  if ('error' in pick && cands[0]?.gone) {
    const input = await replacementInput(m, refs[0], first);
    const suggest = input ? replacement.replacementLines(input) : [];
    const goneWhy = replacement.goneWords(goneNameOf(m, refs[0]), await wasOnOf(refs[0]));
    const message = input ? replacement.goneMessage(input, cands.slice(1).map(c => c.why).filter(Boolean)) : `${first}'s model is gone: ${goneWhy}. Pick another model for ${first} in Team.`;
    // Gone from a linked PC (a stick switched off forgets what was streamed or copied to it) and the same model is here:
    // offered back with one press, which sends it and returns to the chat.
    const was = brains.parseRef(refs[0]);
    const copies = await import('./copies.ts');
    const reload = was.kind === 'remote' ? await copies.loadBackOffer(was.pc, goneNameOf(m, refs[0])).catch(() => null) : null;
    // A Bootable USB stick forgets what was streamed into its memory at every start: the hire stays on it, and the model
    // is streamed there again now, once, before this answer. Anything that stops it leaves the offer below as it was.
    // Why it could not be streamed back (no room in the stick's memory, it has not said it holds it yet): said in the
    // chat in place of "it may have been deleted", and in the log (1 Dec, 2.2.17: both went only to the window).
    let backWhy = '';
    if (reload && !streamedBack && only === undefined) {
      const back = await copies.streamBack(reload, stage, signal).then(() => true, e => {
        if (signal.aborted) throw new Error('Stopped.');
        if (!/^not a model a stick holds/.test((e as Error).message)) {
          backWhy = (e as Error).message;
          log.info('stick', `${first}: ${reload.name} was not streamed back to ${pcLogId(reload.pc, reload.pcName)}: ${backWhy}.`);
        }
        return false;
      });
      if (back) {
        log.info('stick', `${first}: ${reload.name} was streamed back into the memory of ${pcLogId(reload.pc, reload.pcName)} (it had been turned off or started again).`);
        return hireBrain(m, stage, signal, only, true);
      }
    }
    throw Object.assign(new Error(backWhy ? `${first} cannot answer yet: ${backWhy}.` : message), { backup: only === undefined ? m.id : undefined, reasons: pick.error, gone: true, goneWhy: backWhy || goneWhy, suggest, reload });
  }
  // None can answer: the chat offers "Pick a backup" (the error carries who it is for).
  if ('error' in pick) throw Object.assign(new Error(`${refs.length > 1 ? `Neither of ${first}'s models can` : `${first}'s model cannot`} answer now: ${pick.error.join('; ')}. Pick a backup for ${first} in their chat, connect it, or switch ${first}'s brain.`), { backup: only === undefined ? m.id : undefined, reasons: pick.error });
  const on = brains.parseRef(pick.use.ref);
  await pcWanted(on.kind === 'remote' ? on.pc : 'here', `${first}'s work`, stage, signal);
  const got = await brainForRef(pick.use.ref, first, 'in Team', stage, signal, cands.find(c => c.ref === pick.use.ref)?.said);
  const covered = only === undefined && !!m.cover && pick.use.ref === m.cover.ref && pick.use.ref !== own[0];
  // The first choice answers again: a backup "until it is back" is done. A backup "just this time" is used once.
  if (only === undefined && m.cover && (pick.use.ref === own[0] || (covered && m.cover.once))) await d.staff.change(m.id, { cover: null }).catch(() => undefined);
  const intern = pick.use.ref !== own[0] && brains.isIntern(ownModelName(m), got.model);
  const as = intern ? ' as an intern (a smaller model: check what it writes)' : '';
  const goneNote = cands[0]?.gone && pick.use.ref !== refs[0] ? replacement.backupAnsweredWords(first, replacement.goneWords(goneNameOf(m, refs[0]), await wasOnOf(refs[0])), got.model, got.pc) : '';
  const note = goneNote ? `${goneNote}${intern ? ' It is a smaller model: check what it writes.' : ''}` : covered ? `${first}'s own PC could not answer (${cands[0].why}), so the backup on ${got.pc} did${as}.` : pick.use.ref === refs[0] ? '' : `${first}'s first choice could not answer (${cands[0].why}), so the fallback did${as}.`;
  if (note) {
    stage(note);
    console.log(`${first}: ${note} (asked for ${refs[0]}, using ${pick.use.ref}).`);
  }
  return { ...got, ref: pick.use.ref, note, intern };
}

/** The name of the model a ref names, for "is gone" (a model here that is not in the list any more is named by its file). */
function goneNameOf(m: StaffMember, ref: string): string {
  const b = brains.parseRef(ref);
  if (b.kind === 'remote') return b.model ? sharedName(b.pc, b.model) : lastModel.get(b.pc) ?? 'their model';
  const id = b.kind === 'here' ? b.id : '';
  return (d.chatList().find(x => x.id === id)?.name ?? id.split(/[\\/]/).pop()!.replace(/\.gguf$/i, '')) || ownModelName(m) || 'their model';
}

/** The linked PC a ref's model was on (null: this PC). */
async function wasOnOf(ref: string): Promise<string | null> {
  const b = brains.parseRef(ref);
  if (b.kind !== 'remote') return null;
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  return r ? brains.pcLabels((await d.store.settings()).remotes)[r.id] ?? r.name : 'a PC that is no longer linked';
}

/** What replacement.replacementLines needs: the models a hire could use, the network list and this PC's room. Null when it cannot be read. */
async function replacementInput(m: StaffMember, ref: string, first: string): Promise<replacement.ReplaceInput | null> {
  try {
    const { choices } = await backupChoices(m);
    const net = await (await import('./copies.ts')).network();
    const free = await carry.freeBytes(d.carry.chatDir).catch(() => null);
    return {
      first,
      goneName: goneNameOf(m, ref),
      wasOn: await wasOnOf(ref),
      choices,
      rows: net.rows,
      mine: net.mine.filter(x => x.kind === 'chat').map(x => ({ name: x.name, bytes: x.bytes })),
      pcs: net.pcs.map(p => ({ name: p.name, send: p.send })),
      freeHere: free !== null && Number.isFinite(free) ? free : null,
    };
  } catch {
    return null;
  }
}

/** The model a hire's first choice runs, by name: the model here, or what that PC had loaded when it last answered. */
function ownModelName(m: StaffMember): string {
  const b = brains.parseRef(brains.refsOf({ model: nowModel(m) ?? m.model, fallback: m.fallback })[0] ?? '');
  return b.kind === 'here' ? d.chatList().find(x => x.id === b.id)?.name ?? b.id : b.kind === 'remote' ? (b.model ? sharedName(b.pc, b.model) : lastModel.get(b.pc) ?? '') : '';
}

/**
 * Where a hire could answer while their own brains cannot ("Backup when a PC is off"): this PC's chat models that fit,
 * and every linked PC that is on with a chat model loaded. Only hellos are asked; nothing is loaded anywhere.
 */
export async function backupChoices(m: StaffMember): Promise<{ own: string; choices: brains.BackupChoice[]; others: { pc: string; why: string }[] }> {
  const s = await d.store.settings();
  const mine = brains.refsOf({ model: nowModel(m) ?? m.model, fallback: m.fallback });
  const own = ownModelName(m);
  const choices: brains.BackupChoice[] = [];
  const others: { pc: string; why: string }[] = [];
  // Two linked PCs with one name ("Worker PC") are told apart by their address.
  const label = brains.pcLabels(s.remotes);
  // For the window's filters: whether each model fits the memory of the PC it would answer on, and its size against
  // the hire's level.
  const fitOn = (mem: { ram: number; vram: number }, bytes: number) => (bytes ? ramFit(Math.round(chatNeed(bytes)), mem) : null);
  const levelOf = (name: string, bytes: number) => matchModel(m, { name, bytes }).against;
  const here = memOfReport(d.memory());
  for (const x of d.chatList()) {
    if (mine.includes(x.id)) continue;
    const c = await candidate(x.id);
    if (c.ready || c.loadable) choices.push({ ref: x.id, pc: 'This PC', pcId: 'here', model: x.name, ready: c.ready, same: brains.sameModel(own, x.name), intern: brains.isIntern(own, x.name), fit: fitOn(here, x.bytes), level: levelOf(x.name, x.bytes) });
  }
  await Promise.all(s.remotes.map(async r => {
    const ref = `remote:${r.id}`;
    const name = label[r.id] ?? r.name;
    if (r.backupsOnly) return void others.push({ pc: name, why: 'it is set to Backups only' });
    if (clusterHeld(r.id)) return void others.push({ pc: name, why: 'it is in the cluster, which is switched on' });
    try {
      const h = await hello(r, 3000);
      if (h.away) return void others.push({ pc: name, why: 'its owner is using it for now' });
      // The chat models it lets linked PCs use (its picture models cannot answer a chat): one not loaded there loads
      // first (ready is false: it takes a while).
      const chatModels = h.models.filter(x => x.kind !== 'image');
      const there = memOfReport(h.memory);
      for (const x of chatModels) {
        const at = brains.remoteRef(r.id, x.id);
        if (!mine.includes(at)) choices.push({ ref: at, pc: name, pcId: r.id, model: x.name, ready: x.loaded, same: brains.sameModel(own, x.name), intern: brains.isIntern(own, x.name), fit: fitOn(there, x.bytes), level: levelOf(x.name, x.bytes) });
      }
      if (chatModels.length || mine.includes(ref)) return;
      if (!h.model) others.push({ pc: name, why: 'on, with no chat model loaded (its owner connects one there, or hire someone here on one of its models)' });
      else choices.push({ ref, pc: name, pcId: r.id, model: h.model, ready: true, same: brains.sameModel(own, h.model), intern: brains.isIntern(own, h.model), fit: null, level: levelOf(h.model, 0) });
    } catch {
      others.push({ pc: name, why: 'off or not answering' });
    }
  }));
  return { own, choices: brains.orderChoices(brains.tidyChoices(choices)), others };
}
