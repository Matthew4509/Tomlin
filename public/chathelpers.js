// @ts-check
// Subagents: the helpers the open chat's lead gave tasks to (ask_helper, src/helpers.ts). The chat's top bar shows
// Subagents (n) once the chat has helper runs; it opens a panel at the side of the chat with one row per run (staff
// member, PC, model, task, state, tok/s, time taken), and a row opens to show its words as they come and its whole task.
// Fed by the `helper` events of the chat's stream (chatview.js talk calls app.onHelper) and, for a chat opened again,
// by GET /api/chat/helpers?chat=<id>. Rows and words come from lib/helperruns.js.
// Uses app.js's helpers ($, el, api, app).
// Everything here sits in one block: page scripts share one global scope, so no name of this file can clash.
'use strict';
{
  const openBtn = $('#chat-helpers-open');
  const count = $('#chat-helpers-count');
  const panel = $('#chat-helpers');
  const list = $('#chat-helpers-list');
  const head = /** @type {HTMLElement} */ ($('#pane-chat').querySelector('.pane-head'));
  /** The runs of each chat the page has heard of, by chat id ('' = a new chat whose id is not known yet). */
  /** @type {Map<string, Map<string, HelperRun>>} */
  const byChat = new Map();
  /** The rows on screen, by run id (the open chat's only). */
  /** @type {Map<string, { row: HTMLDetailsElement, name: HTMLElement, pc: HTMLElement, model: HTMLElement, state: HTMLElement, tps: HTMLElement, took: HTMLElement, task: HTMLElement, whole: HTMLElement, words: HTMLElement, said: HTMLElement, fault: HTMLElement }>} */
  const rows = new Map();
  const ui = { chat: '', reading: 0 };
  const runsOf = (/** @type {string} */ id) => {
    let m = byChat.get(id);
    if (!m) byChat.set(id, (m = new Map()));
    return m;
  };

  async function read(id) {
    if (!id) return;
    const turn = ++ui.reading;
    /** @type {any} */
    let r = null;
    try {
      r = await api(`/api/chat/helpers?chat=${encodeURIComponent(id)}`);
    } catch {
      // A chat with no runs, or a TOMLIN without helpers: no button, nothing to say.
      return;
    }
    if (!Array.isArray(r?.runs)) return;
    helperMerge(runsOf(id), r.runs);
    // Another chat was opened, or a newer read began, while this one was away: kept, not drawn.
    if (ui.chat === id && ui.reading === turn) paint();
  }

  /** A row for one run: its line (the summary) and, opened, its whole task and its words as they come. */
  function makeRow(run) {
    const cell = (/** @type {string} */ c) => el('span', { class: `helper-${c}` });
    const r = {
      row: /** @type {HTMLDetailsElement} */ (el('details', { class: 'helper-run' })),
      name: cell('name'), pc: cell('pc'), model: cell('model'), state: cell('state'), tps: cell('tps'), took: cell('took'),
      task: cell('task'),
      whole: el('pre', { class: 'helper-whole' }),
      words: el('pre', { class: 'helper-words' }),
      said: el('p', { class: 'hint helper-said' }),
      fault: el('p', { class: 'fault-line helper-fault', hidden: true }),
    };
    r.row.append(
      el('summary', { class: 'helper-line' }, r.name, r.pc, r.model, r.state, r.tps, r.took, r.task),
      el('div', { class: 'helper-body' },
        el('p', { class: 'helper-part' }, el('strong', { text: 'Task' })), r.whole,
        el('p', { class: 'helper-part' }, el('strong', { text: 'Answer' }), ' ', r.said), r.words, r.fault));
    // Opened: its words are shown from the end, as they come.
    r.row.addEventListener('toggle', () => {
      if (r.row.open) r.words.scrollTop = r.words.scrollHeight;
    });
    rows.set(run.id, r);
    return r;
  }

  /** One row brought up to date with its run (only what changed is written, so an open row keeps its place). */
  function fill(run, now = Date.now()) {
    const r = rows.get(run.id) ?? makeRow(run);
    const put = (/** @type {HTMLElement} */ node, /** @type {string} */ text) => {
      if (node.textContent !== text) node.textContent = text;
    };
    put(r.name, run.staff.name || run.staff.id || 'Helper');
    put(r.pc, helperPc(run));
    put(r.model, run.model);
    put(r.state, helperStateWords(run));
    r.state.dataset.state = run.state;
    put(r.tps, helperTps(run));
    put(r.took, helperTook(run, now));
    put(r.task, helperFirstLine(run.task));
    r.row.title = run.error ? `${helperStateWords(run)}: ${run.error}` : '';
    put(r.whole, run.task);
    put(r.said, run.text ? (run.tokens > 0 ? `${run.tokens} tokens` : '') :helperOver(run.state) ? 'It wrote nothing.' : 'No words yet.');
    if (r.words.textContent !== run.text) {
      // Kept at the newest while it is at the end; scrolled up to read, it stays put.
      const atEnd = r.words.scrollHeight - r.words.scrollTop - r.words.clientHeight < 24;
      r.words.textContent = run.text;
      if (atEnd) r.words.scrollTop = r.words.scrollHeight;
    }
    r.words.hidden = !run.text;
    put(r.fault, run.error);
    r.fault.hidden = !run.error;
    return r.row;
  }

  /** The button and, when it is open, the panel, for the open chat. */
  function paint() {
    const runs = byChat.get(ui.chat);
    const n = runs?.size ?? 0;
    openBtn.hidden = n === 0;
    count.textContent = helperButton(n);
    if (!n && !panel.hidden) close();
    if (panel.hidden || !runs) return;
    const now = Date.now();
    const order = helperOrder(runs).map(run => fill(run, now));
    // Rows are moved only when one is new or the order changed, so an open row keeps its scroll.
    if (order.length !== list.children.length || order.some((row, i) => list.children[i] !== row)) list.replaceChildren(...order);
  }

  function open() {
    panel.style.top = `${head.offsetHeight}px`;
    panel.hidden = false;
    openBtn.setAttribute('aria-expanded', 'true');
    paint();
  }
  function close() {
    panel.hidden = true;
    openBtn.setAttribute('aria-expanded', 'false');
  }
  openBtn.addEventListener('click', () => (panel.hidden ? open() : close()));
  $('#chat-helpers-close').addEventListener('click', () => {
    close();
    openBtn.focus();
  });
  panel.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    close();
    openBtn.focus();
  });

  /** A `helper` event from the stream of chat `chat` (chatview.js talk): kept with that chat, drawn when it is open. */
  app.onHelper = (/** @type {string} */ chat, /** @type {any} */ data) => {
    if (!helperFold(runsOf(String(chat ?? '')), data)) return;
    if (String(chat ?? '') === ui.chat) paint();
  };

  const chatBefore = app.onChat;
  app.onChat = chat => {
    try {
      chatBefore?.(chat);
    } finally {
      const id = String(chat?.id ?? '');
      if (id !== ui.chat) {
        // A new chat given its id: the runs heard before the id came go with it.
        const early = byChat.get('');
        if (!ui.chat && id && early?.size) {
          const into = runsOf(id);
          for (const [k, v] of early) if (!into.has(k)) into.set(k, v);
          byChat.delete('');
        }
        ui.chat = id;
        rows.clear();
        list.replaceChildren();
        paint();
        void read(id);
      }
    }
  };

  // The time taken counts up while a helper is waiting or working and the panel is open.
  setInterval(() => {
    if (panel.hidden || document.hidden) return;
    const runs = byChat.get(ui.chat);
    if (runs && [...runs.values()].some(r => !helperOver(r.state))) paint();
  }, 1000);
  paint();
}
