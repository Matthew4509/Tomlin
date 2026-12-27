// Doors of the network door for work a model does here for a linked PC: run (a chat or a job step) and draw, the
// retired switch door, a tool result sent back for a model's call, and the answer to "possible loop - end now?".
import * as jobs from '../../jobs.ts';
import * as brains from '../../brains.ts';
import * as nodeline from '../../nodeline.ts';
import * as nodestaff from '../../nodestaff.ts';
import { paced } from '../../engine.ts';
import { checkMessage, REFUSAL } from '../../filter.ts';
import { cleanRid } from '../../outbox.ts';
import { cleanWirePictures } from '../../toolpics.ts';
import { faultHook } from '../../faults.ts';
import { d } from '../shared.ts';
import { lentTo } from '../maxnode.ts';
import { localBrain } from '../who.ts';
import type { Door } from './door.ts';
import { text } from '../../bodyfields.ts';
import { MAX_SECONDS, computeIdle, computing } from '../../compute.ts';

// A linked PC from before 2.0.31 asking for one of this PC's hires: they are retired (a node lends only its models).
export const retired: Door = async (c, n) => {
  const { res } = c;
  const { workerJson } = n;
  return workerJson(res, 410, { error: nodestaff.RETIRED_NODE_HIRE });
};

// The run and draw doors: a chat or a step answered by a model here, and a picture drawn here. Work already asked
// with the same request id was handed back by workerRoute before this, and so was the refusal while the owner is here.
export const work: Door = async (c, n) => {
  const { res, p, body, who, keys, guest, may, askedRid } = c;
  const { workerJson, keepOf, lockOf, chatCharsHere, notOnPass, lineTurn, lineOld, lineNotStarted, collectHere, workerDraw, modelChat, runFor, projectOf, webFor, hostToolsFor, callsTools, boxFor, askOpts, usedHere } = n;
  // Awaited, so a fault in it is answered below (not left hanging until the linked PC gives up).
  // A speed test running here: work from linked PCs waits for it (they ask again).
  const lined = p === '/worker/run' || p === '/worker/draw';
  // A guest's prompt over the cap here is refused before it joins the line (src/nodeline.ts).
  if (p === '/worker/run' && guest) {
    const caps = nodeline.cleanCaps(n.shareState.guestCaps);
    const no = nodeline.promptRefusal(body, caps);
    if (no) return workerJson(res, 400, { error: no });
    // What the owner does not let guests use is taken out here: web through this PC, the tools of its own app.
    if (!caps.web) delete body.web;
    if (!caps.tools) delete body.tools;
  }
  // A guest asking for a model its pass does not name is refused before it joins the line, so it never makes room.
  if (lined && guest && typeof body.model === 'string' && body.model && !may(body.model)) return workerJson(res, 403, notOnPass());
  // A guest always goes through the line, whatever it says: only the line holds the rule that it waits while the
  // owner used the model it would take the place of (a guest that said "no line" skipped it).
  const viaLine = body.line === true || guest;
  if (lined) {
    const what = p === '/worker/draw' ? 'picture' : 'chat';
    const turn = viaLine ? await lineTurn(res, who, body, what) : lineOld(res, who, body, what);
    if (!turn) return;
  }
  try {
  // The same request (its id) asked again while this copy waited its turn (N3): it follows the one running, or gets the
  // one kept, and its own turn is let go below; it is never answered a second time.
  if (lined && askedRid && (await collectHere(who, askedRid, keys, res))) return;
  // An app's compute job running here (src/compute.ts): the model's work waits for it to end (D2), at most its time
  // limit, holding its place in the line; the line's turn is let go below as for any other end.
  if (lined && computing()) {
    const gone = new AbortController();
    res.once('close', () => { if (!res.writableEnded) gone.abort(); });
    if (!(await computeIdle((MAX_SECONDS + 10) * 1000, gone.signal))) {
      if (!res.writableEnded && !gone.signal.aborted) workerJson(res, 409, { error: 'Busy: running a compute job for an app.', busy: true });
      return;
    }
  }
  // A linked PC from before the line: told busy during a speed test, as before (one in the line waited for it).
  const tuning = viaLine ? '' : d.tuneBusy?.() ?? '';
  if (tuning && (p === '/worker/draw' || p === '/worker/run')) return workerJson(res, 409, { error: `Busy: ${tuning}.`, busy: true });
  if (p === '/worker/draw') return await workerDraw(body, res, who.name, keepOf(who), askedRid ? { owner: keepOf(who), rid: askedRid, lock: lockOf(keys) } : null, may);
  if (p === '/worker/run') {
    const b = body;
    // Asked with a request id (2.0.38 on): the answer finishes here even if that PC goes away, and asking again with
    // the same id follows it, or gets it at once when it is done (src/outbox.ts). Never run twice.
    // Already running or kept for this id: handed back above.
    const keep = askedRid ? { owner: keepOf(who), rid: askedRid, lock: lockOf(keys) } : null;
    const system = text(b.system, 30_000);
    const user = text(b.user, 200_000);
    // A whole chat (a manager PC's hire talking here), or one prompt (a job step).
    const turns = b.turns === undefined ? null : brains.cleanTurns(b.turns, await chatCharsHere());
    if (b.turns !== undefined && !turns) return workerJson(res, 400, { error: brains.cleanTurns(b.turns, Number.MAX_SAFE_INTEGER) ? `the chat sent is longer than this PC takes at once (${(await chatCharsHere()).toLocaleString('en-GB')} characters at the largest context it runs). Start a new chat, or set a bigger context for this model on this PC.` : 'the conversation sent was not in the expected form.' });
    const asked = Math.max(64, Math.min(jobs.STEP_CEILING, Math.floor(Number(b.maxTokens) || 1000)));
    // A guest's answer is capped here (the cap is in its hello).
    const maxTokens = guest ? nodeline.capAnswer(asked, nodeline.cleanCaps(n.shareState.guestCaps)) : asked;
    // What a guest's tools may give back: the room left under its prompt cap.
    const guestRoom = guest ? nodeline.guestRoomOf(nodeline.cleanCaps(n.shareState.guestCaps), nodeline.promptSize(b)) : null;
    if (b.staff !== undefined) return workerJson(res, 410, { error: nodestaff.RETIRED_NODE_HIRE });
    if (typeof b.model === 'string' && b.model && !may(b.model)) return workerJson(res, 403, notOnPass());
    if (typeof b.model === 'string' && b.model) return await modelChat(b, turns, { system, user }, maxTokens, res, who.name, keep, keepOf(who), guestRoom, guest);
    if (d.chat.view.state !== 'connected' || !d.chat.worker.base) return workerJson(res, 409, { error: 'no chat model is connected on the worker PC. Press Connect there.' });
    if (!may(d.chat.view.model)) return workerJson(res, 403, notOnPass());
    // The model connected here answers for linked PCs (every model on this PC is lent).
    const notLent = nodestaff.modelRefusal(d.chat.view.model ?? '', { onPc: x => d.chatList().find(m => m.id === x)?.name ?? null, busy: false, pcName: n.shareState.name, lentTo: lentTo() });
    if (notLent) return workerJson(res, notLent.lent ? 409 : 403, notLent);
    if (d.busy()) return workerJson(res, 409, { error: 'that PC is busy answering something else. Try again in a moment.' });
    const verdict = checkMessage(turns ? turns.at(-1)!.content : user, { recent: [] });
    if (!verdict.ok) return workerJson(res, 400, { error: REFUSAL[verdict.reason] });
    return await runFor(res, keep, `Working on a step for ${who.name}`, { pc: who.name, link: keepOf(who), project: projectOf(b), rules: b.rules }, async (send, signal) => {
      const words = paced(text => send('text', { text }));
      const asked = Date.now();
      try {
        const brain = localBrain('');
        const web = await webFor(b, send);
        const offered = hostToolsFor(b, send, keepOf(who), keep?.rid, guest);
        const hostTools = offered && (await callsTools(d.chat.worker.base)) ? offered : null;
        const box = boxFor(hostTools ?? web?.box, guestRoom);
        if (turns) await brain.chat(turns, maxTokens, words.push, signal, { ...askOpts(b, send, keepOf(who), keep?.rid, guest), ...(box ? { tools: box } : {}) });
        else await brain.ask(system, user, maxTokens, words.push, signal, { ...(box ? { tools: box } : {}), ...(b.repeatSentences === false ? { repeatSentences: false } : {}) });
        words.flush();
        send('done', { model: d.chat.view.modelName ?? '', speed: brain.last ?? null, thought: brain.thought ?? null, ...(brain.drafts?.length ? { drafts: brain.drafts } : {}), usage: usedHere(), ...(brain.cut ? { cut: true } : {}), ...(web?.turn.uses.length ? { tools: web.turn.uses } : {}), ...(offered && !hostTools ? { toolsOff: `${d.chat.view.modelName ?? 'This model'} cannot call tools` } : {}) });
      } catch (e) {
        words.flush();
        const fault = signal.aborted ? null : await faultHook.find?.(d.chat.view.model, asked).catch(() => null);
        send('error', { text: (e as Error).message, ...(fault ? { fault } : {}) });
      }
    });
  }
  } finally {
    if (lined) lineNotStarted(res);
  }
};

// A tool the asking PC ran for this PC's model (src/jobrun/tooltalk.ts): the model's loop goes on with the result.
export const toolResult: Door = async (c, n) => {
  const { res, body, who } = c;
  const { workerJson, keepOf, toolWaits } = n;
  const rid = cleanRid(body.rid);
  const id = typeof body.id === 'string' ? body.id.slice(0, 40) : '';
  if (!rid || !id) return workerJson(res, 400, { error: 'no request id or call id was sent.' });
  // Pictures it brought (an MCP tool's) are checked again here before this PC's model is shown any (src/toolpics.ts).
  return toolWaits.give(`${keepOf(who)}|${rid}|${id}`, typeof body.result === 'string' ? body.result : '', cleanWirePictures(body.pictures))
    ? workerJson(res, 200, { ok: true })
    : workerJson(res, 404, { error: 'No call is waiting for that result any more.' });
};

// The person's answer at the PC that asked, to "possible loop detected - end now?" on an answer running here for it
// (src/jobrun/loopask.ts, 2 Dec 2026): found by that link and the request id, so no other link can answer it. A guest
// never gets here (not one of GUEST_DOORS).
export const loopAnswer: Door = async (c, n) => {
  const { res, body, who } = c;
  const { workerJson, keepOf, loopWaits } = n;
  const rid = cleanRid(body.rid);
  if (!rid) return workerJson(res, 400, { error: 'no request id was sent.' });
  if (body.answer !== 'end' && body.answer !== 'more') return workerJson(res, 400, { error: 'answer end or more.' });
  return loopWaits.give(`${keepOf(who)}|${rid}`, body.answer === 'end')
    ? workerJson(res, 200, { ok: true })
    : workerJson(res, 404, { error: 'That question has been answered or has ended.' });
};
