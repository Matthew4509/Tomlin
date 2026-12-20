// @ts-check
// The helpers a chat's lead gave tasks to (ask_helper, src/helpers.ts), for the Subagents panel (chathelpers.js): the
// `helper` events of the chat's stream and the runs read back with GET /api/chat/helpers, folded into one row per run,
// and the words each row shows.
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/**
 * One helper run as the page keeps it.
 * @typedef {{ id: string, state: string, staff: { id: string, name: string }, pc: { id: string, name: string },
 *   model: string, task: string, text: string, tokens: number, tps: number, started: number, ended: number,
 *   error: string }} HelperRun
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
  const run = was ?? { id, state: 'waiting', staff: { id: '', name: '' }, pc: { id: '', name: '' }, model: '', task: '', text: '', tokens: 0, tps: 0, started: 0, ended: 0, error: '' };
  if (typeof ev.state === 'string' && ev.state) run.state = ev.state;
  run.staff = helperWho(ev.staff, run.staff);
  run.pc = helperWho(ev.pc, run.pc);
  if (typeof ev.model === 'string') run.model = ev.model;
  if (typeof ev.task === 'string') run.task = ev.task;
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

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { helperOver, helperFold, helperMerge, helperOrder, helperPc, helperStateWords, helperFirstLine, helperTps, helperTook, helperButton });
