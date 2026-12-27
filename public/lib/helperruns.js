// @ts-check
// The helpers a chat's lead gave tasks to (ask_helper, src/helpers.ts), for the Subagents panel (chathelpers.js): the
// `helper` events of the chat's stream and the runs read back with GET /api/chat/helpers, folded into one row per run,
// and the words each row shows.
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/**
 * What a helper is doing before its words come (the server's `stage`): its model loaded, loading with about how long
 * left, waiting for its PC, working, and the words for it.
 * @typedef {{ state: string, eta: number, text: string }} HelperStage
 */
/**
 * One helper run as the page keeps it.
 * @typedef {{ id: string, state: string, staff: { id: string, name: string }, pc: { id: string, name: string },
 *   model: string, title: string, task: string, text: string, tokens: number, tps: number, started: number, ended: number,
 *   error: string, stage: HelperStage | null, web: boolean, background: boolean, line: string, posted: boolean,
 *   followed: boolean, lost: boolean }} HelperRun
 */

/** Done, failed or stopped: the run has its whole answer and nothing more comes for it. */
const helperOver = (/** @type {unknown} */ state) => state === 'done' || state === 'failed' || state === 'stopped';

const helperNum = (/** @type {unknown} */ v, /** @type {number} */ was) => (typeof v === 'number' && Number.isFinite(v) ? v : was);
const helperWho = (/** @type {any} */ v, /** @type {{ id: string, name: string }} */ was) =>
  v && typeof v === 'object' ? { id: String(v.id ?? was.id ?? ''), name: String(v.name ?? was.name ?? '') } : was;

/**
 * One `helper` event (or one run from GET /api/chat/helpers) folded into `runs`, a Map by run id changed in place. New
 * words (`add`) go on the end of the words so far; a whole `text` (on done, failed and stopped, and always from GET)
 * takes their place. An event for a run that has ended is dropped unless it ends it too, so a late word cannot open a
 * finished run again. Gives the run, or null for an event with no id.
 * @param {Map<string, HelperRun>} runs
 * @param {any} ev
 * @returns {HelperRun | null}
 */
function helperFold(runs, ev) {
  if (!ev || typeof ev !== 'object' || (typeof ev.id !== 'string' && typeof ev.id !== 'number') || ev.id === '') return null;
  const id = String(ev.id);
  const was = runs.get(id);
  if (was && helperOver(was.state) && !helperOver(ev.state)) return was;
  /** @type {HelperRun} */
  const run = was ?? { id, state: 'waiting', staff: { id: '', name: '' }, pc: { id: '', name: '' }, model: '', title: '', task: '', text: '', tokens: 0, tps: 0, started: 0, ended: 0, error: '', stage: null, web: false, background: false, line: '', posted: false, followed: false, lost: false };
  if (typeof ev.state === 'string' && ev.state) run.state = ev.state;
  run.staff = helperWho(ev.staff, run.staff);
  run.pc = helperWho(ev.pc, run.pc);
  if (typeof ev.model === 'string') run.model = ev.model;
  if (typeof ev.title === 'string') run.title = ev.title;
  if (typeof ev.task === 'string') run.task = ev.task;
  if (ev.stage && typeof ev.stage === 'object' && typeof ev.stage.text === 'string') {
    run.stage = { state: String(ev.stage.state ?? ''), eta: helperNum(ev.stage.eta, 0), text: ev.stage.text };
  }
  // Gone on alone (it belongs to the chat), TOMLIN's line about it, its line in the chat: once true they stay true.
  for (const k of /** @type {const} */ (['web', 'background', 'posted', 'followed', 'lost'])) if (ev[k] === true) run[k] = true;
  if (typeof ev.line === 'string') run.line = ev.line;
  if (typeof ev.text === 'string') run.text = ev.text;
  else if (ev.add) {
    // `at` says where the new words start: words the page has already (an event heard twice) are not added again.
    const add = String(ev.add);
    const at = typeof ev.at === 'number' && ev.at >= 0 ? ev.at : run.text.length;
    if (at + add.length > run.text.length) run.text += add.slice(Math.max(0, run.text.length - at));
  }
  run.tokens = helperNum(ev.tokens, run.tokens);
  run.tps = helperNum(ev.tps, run.tps);
  run.started = helperNum(ev.started, run.started);
  run.ended = helperNum(ev.ended, run.ended);
  if (typeof ev.error === 'string') run.error = ev.error;
  runs.set(id, run);
  return run;
}

/**
 * The runs of a chat read again (GET /api/chat/helpers, a chat opened again) put with the ones the page has. The list
 * was read at one moment, and the stream may have said more since: a run is taken from it when the page does not have
 * it, when it has ended there, or when it has at least as many words as the page's; otherwise the page's is kept.
 * @param {Map<string, HelperRun>} runs
 * @param {unknown} list
 */
function helperMerge(runs, list) {
  if (!Array.isArray(list)) return runs;
  for (const r of list) {
    if (!r || typeof r !== 'object') continue;
    const was = runs.get(String(r.id));
    if (was && !helperOver(r.state) && (helperOver(was.state) || String(r.text ?? '').length < was.text.length)) continue;
    helperFold(runs, { ...r, text: String(r.text ?? '') });
  }
  return runs;
}

/** The runs in the order they were started (the first asked at the top). */
const helperOrder = (/** @type {Map<string, HelperRun>} */ runs) =>
  [...runs.values()].sort((a, b) => (a.started || Infinity) - (b.started || Infinity) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

/** The PC a helper runs on, in words ('here' is this PC). */
const helperPc = (/** @type {HelperRun} */ run) => run.pc.name || (run.pc.id === 'here' ? 'This PC' : run.pc.id) || 'a linked PC';

/** Its state in words: a helper waiting for its PC says which PC. */
function helperStateWords(/** @type {HelperRun} */ run) {
  if (run.lost) return 'Lost when TOMLIN restarted';
  switch (run.state) {
    case 'waiting': return `Waiting for ${helperPc(run)}`;
    case 'working': return 'Working';
    case 'done': return 'Done';
    case 'failed': return 'Failed';
    case 'stopped': return 'Stopped';
    default: return run.state;
  }
}

/** The first line of its task, cut to `max` letters. */
function helperFirstLine(/** @type {string} */ task, max = 120) {
  const line = String(task ?? '').split('\n').map(l => l.trim()).find(l => l) ?? '';
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Its words a second ('' until the helper has written some). */
const helperTps = (/** @type {HelperRun} */ run) => (run.tps > 0 ? `${run.tps < 10 ? run.tps.toFixed(1) : Math.round(run.tps)} tok/s` : '');

/** The time it took, or has taken so far ('' until it starts): seconds, then minutes and seconds. */
function helperTook(/** @type {HelperRun} */ run, now = Date.now()) {
  if (!run.started) return '';
  const s = Math.max(0, Math.round(((run.ended || (helperOver(run.state) ? run.started : now)) - run.started) / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
}

/** The top bar's button: "Subagents (n)". */
const helperButton = (/** @type {number} */ n) => `Subagents (${n})`;

/**
 * What its row says under its task before its words come: the stage's words while it loads, waits or has just begun
 * ("Move Test on office-pc: loading Qwen3.5-4B, about 1 min left"), '' once it has words or has ended.
 */
const helperStageText = (/** @type {HelperRun} */ run) => (run.stage?.text && !run.text && !helperOver(run.state) ? run.stage.text : '');

/** About how long, in whole minutes (at least 1): "about 3 min". */
const helperAbout = (/** @type {number} */ secs) => `about ${Math.max(1, Math.round(secs / 60))} min`;

/**
 * A helper's model on the card, in words: "loaded", "loading, about 2 min left", "loads first, about 1 min", "busy".
 * `eta` is seconds left, 0 when not known (then no time is said).
 */
function helperModelState(/** @type {unknown} */ state, /** @type {unknown} */ eta) {
  const secs = typeof eta === 'number' && eta > 0 ? eta : 0;
  switch (state) {
    case 'loaded': return 'loaded';
    case 'loading': return secs ? `loading, ${helperAbout(secs)} left` : 'loading';
    case 'loads': return secs ? `loads first, ${helperAbout(secs)}` : 'loads first';
    case 'busy': return 'busy';
    default: return typeof state === 'string' ? state : '';
  }
}

/** How long a card waits for an answer (Settings, Chat permissions, "Wait for your OK"): "Waits 2 min for your OK". */
function helperWaits(/** @type {unknown} */ ms) {
  const n = typeof ms === 'number' && ms > 0 ? ms : 0;
  if (!n) return 'Waits for your OK';
  return n < 60_000 ? `Waits ${Math.max(1, Math.round(n / 1000))} s for your OK` : `Waits ${Math.round(n / 60_000)} min for your OK`;
}

/** A person's initials, for when they have no photo: "Move Test" is "MT". */
const helperInitials = (/** @type {unknown} */ name) => String(name ?? '').split(/\s+/).map(w => w[0] ?? '').join('').slice(0, 2).toUpperCase() || '?';

/**
 * A helper on the card, after its name: PC, model, its model's state, and "reads web pages" when it does. A choice in
 * Change helper adds its last speed and what keeps it busy.
 * @param {{ pc?: { id?: string, name?: string }, model?: string, state?: string, eta?: number, web?: boolean, tps?: number | null, busy?: string }} h
 */
function helperAskParts(h) {
  const pc = h.pc?.name || (h.pc?.id === 'here' ? 'This PC' : h.pc?.id) || '';
  const tps = typeof h.tps === 'number' && h.tps > 0 ? `${h.tps < 10 ? h.tps.toFixed(1) : Math.round(h.tps)} tok/s` : '';
  return [pc, h.model ?? '', h.busy && h.state === 'busy' ? '' : helperModelState(h.state, h.eta), h.web ? 'reads web pages' : '', tps, h.busy ? `busy: ${h.busy}` : ''].filter(Boolean);
}

/**
 * TOMLIN's lines under the answer for the helpers going on alone (the server's words, never the model's): those still
 * waiting or working, and those ended whose line is not in the chat yet. Oldest first.
 * @param {Map<string, HelperRun> | undefined} runs
 */
const helperLiveLines = runs => (runs ? helperOrder(runs).filter(r => r.background && r.line && (!helperOver(r.state) || !r.posted)).map(r => ({ id: r.id, text: r.line, over: helperOver(r.state) })) : []);

/**
 * Runs that went on alone whose line came into the chat since the page last looked (`seen`: run ids already handled,
 * changed in place). The page then reads the chat again and asks the lead to answer again with them.
 * @param {Map<string, HelperRun> | undefined} runs
 * @param {Set<string>} seen
 */
function helperNewlyPosted(runs, seen) {
  const out = [];
  for (const r of runs?.values() ?? []) {
    if (!r.background || !r.posted || seen.has(r.id)) continue;
    seen.add(r.id);
    out.push(r);
  }
  return out;
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { helperOver, helperFold, helperMerge, helperOrder, helperPc, helperStateWords, helperFirstLine, helperTps, helperTook, helperButton, helperStageText, helperModelState, helperWaits, helperInitials, helperAskParts, helperLiveLines, helperNewlyPosted });
