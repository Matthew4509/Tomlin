// @ts-check
// Subagents: the helpers the open chat's lead gave tasks to (ask_helper, src/helpers.ts). The chat's top bar shows
// Subagents (n) once the chat has helper runs; it opens a panel at the side of the chat with one row per run (staff
// member, PC, model, task, state, tok/s, time taken), and a row opens to show its words as they come and its whole task.
// Fed by the `helper` events of the chat's stream (chatview.js talk calls app.onHelper) and, for a chat opened again,
// by GET /api/chat/helpers?chat=<id>. Rows and words come from lib/helperruns.js.
// A helper that goes on alone after the answer (it belongs to the chat) is read again every 2 s while it works: TOMLIN's
// line about it sits under the answer ("… is loading X, about 1 min left. While it runs, what else can I help you
// with?"), its row has Stop, and once its line is in the chat the page reads the chat again; the lead answers again
// with it by itself only when the person was in the chat as it came (each read says so, here=1), otherwise it waits
// in Urgent for Reply and answer (chatview.js app.helperPosted, app.helperReply).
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
  /** @type {Map<string, { row: HTMLDetailsElement, name: HTMLElement, pc: HTMLElement, model: HTMLElement, state: HTMLElement, tps: HTMLElement, took: HTMLElement, title: HTMLElement, task: HTMLElement, stage: HTMLElement, stop: HTMLButtonElement, whole: HTMLElement, words: HTMLElement, said: HTMLElement, fault: HTMLElement, stopFault: string }>} */
  const rows = new Map();
  /** `fresh`: the chat just opened, whose first read finds lines already drawn in it (not read again for them). */
  const ui = { chat: '', reading: 0, fresh: '' };
  /** Runs whose line in the chat the page has handled (read the chat again, asked for the follow-up), by chat id. */
  /** @type {Map<string, Set<string>>} */
  const posted = new Map();
  /** TOMLIN's lines under the answer for the open chat's helpers going on alone. */
  const live = el('div', { class: 'helper-live', role: 'status', hidden: true });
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
      // here=1: this chat is on screen in a page in front, so a helper's answer that comes now is answered by itself.
      const here = ui.chat === id && !document.hidden && (typeof homeUi !== 'object' || homeUi.view === 'chat');
      r = await api(`/api/chat/helpers?${here ? 'here=1&' : ''}chat=${encodeURIComponent(id)}`);
    } catch {
      // A chat with no runs, or a TOMLIN without helpers: no button, nothing to say.
      return;
    }
    if (!Array.isArray(r?.runs)) return;
    const runs = helperMerge(runsOf(id), r.runs);
    // Another chat was opened, or a newer read began, while this one was away: kept, not drawn.
    if (ui.chat === id && ui.reading === turn) paint();
    if (ui.chat === id) caughtUp(id, runs);
  }

  /**
   * Lines that came into the chat since the page looked: the chat is read again to show them, and the lead is asked to
   * answer again with those that answered (the server gives that follow-up once, to one page).
   */
  function caughtUp(id, runs) {
    let seen = posted.get(id);
    if (!seen) posted.set(id, (seen = new Set()));
    const fresh = helperNewlyPosted(runs, seen);
    if (ui.fresh === id) {
      ui.fresh = '';
      fresh.length = 0;
    }
    if (fresh.length || [...runs.values()].some(r => r.background && r.posted && r.state === 'done' && !r.followed)) app.helperPosted?.(id, fresh.length > 0);
  }

  /** A row for one run: its line (the summary) and, opened, its whole task and its words as they come. */
  function makeRow(run) {
    const cell = (/** @type {string} */ c) => el('span', { class: `helper-${c}` });
    const r = {
      row: /** @type {HTMLDetailsElement} */ (el('details', { class: 'helper-run' })),
      name: cell('name'), pc: cell('pc'), model: cell('model'), state: cell('state'), tps: cell('tps'), took: cell('took'),
      title: cell('title'), task: cell('task'), stage: cell('stage'),
      // Its own stop: a run belongs to the chat, so the answer's Stop and a new message leave it working.
      stop: /** @type {HTMLButtonElement} */ (el('button', { class: 'btn quiet helper-stop', type: 'button', text: 'Stop', title: 'Stop this helper' })),
      whole: el('pre', { class: 'helper-whole' }),
      words: el('pre', { class: 'helper-words' }),
      said: el('p', { class: 'hint helper-said' }),
      fault: el('p', { class: 'fault-line helper-fault', hidden: true }),
      /** Why the last Stop pressed here was refused (kept on this page only: the run itself has no error). */
      stopFault: '',
    };
    r.row.append(
      // The task's short title is the row's heading when the lead gave one (above the line); its task's first line is under it, and what
      // it is doing before its words come (its model loading, waiting for its PC) under that.
      el('summary', { class: 'helper-line' }, r.title, r.name, r.pc, r.model, r.state, r.tps, r.took, r.stop, r.task, r.stage),
      el('div', { class: 'helper-body' },
        el('p', { class: 'helper-part' }, el('strong', { text: 'Task' })), r.whole,
        el('p', { class: 'helper-part' }, el('strong', { text: 'Answer' }), ' ', r.said), r.words, r.fault));
    r.stop.addEventListener('click', async e => {
      // Pressed in the row's line: it stops the run, it does not open or close the row.
      e.preventDefault();
      e.stopPropagation();
      r.stop.disabled = true;
      r.stopFault = '';
      const chat = ui.chat;
      try {
        await api('/api/chat/helpers/stop', { chatId: chat, id: run.id });
      } catch (err) {
        // Refused: Stop can be pressed again, and the reason stays on the row (fill keeps it while the run has no error).
        r.stop.disabled = false;
        r.stopFault = `Stop did not work: ${err.message}`;
        r.row.title = r.stopFault;
        r.fault.textContent = r.stopFault;
        r.fault.hidden = false;
      }
      void read(chat);
    });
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
    put(r.title, run.title);
    r.title.hidden = !run.title;
    put(r.task, helperFirstLine(run.task));
    put(r.stage, helperStageText(run));
    r.stage.hidden = !r.stage.textContent;
    if (helperOver(run.state)) r.stopFault = '';
    r.row.title = run.error ? `${helperStateWords(run)}: ${run.error}` : r.stopFault;
    put(r.whole, run.task);
    put(r.said, run.text ? (run.tokens > 0 ? `${run.tokens} tokens` : '') : helperOver(run.state) ? 'It wrote nothing.' : helperStageText(run) || 'No words yet.');
    if (r.words.textContent !== run.text) {
      // Kept at the newest while it is at the end; scrolled up to read, it stays put.
      const atEnd = r.words.scrollHeight - r.words.scrollTop - r.words.clientHeight < 24;
      r.words.textContent = run.text;
      if (atEnd) r.words.scrollTop = r.words.scrollHeight;
    }
    r.words.hidden = !run.text;
    put(r.fault, run.error || r.stopFault);
    r.fault.hidden = !(run.error || r.stopFault);
    r.stop.hidden = helperOver(run.state);
    if (helperOver(run.state)) r.stop.disabled = false;
    return r.row;
  }

  /**
   * TOMLIN's lines for the open chat's helpers going on alone, under the answer: put at the foot of the chat once, then
   * left where they are as more messages come (so they stay under the answer that asked); gone when none is left.
   */
  function paintLive() {
    const lines = helperLiveLines(byChat.get(ui.chat));
    const log = $('#chat-log');
    if (!lines.length) {
      live.hidden = true;
      live.replaceChildren();
      live.remove();
      return;
    }
    const text = lines.map(l => l.text).join('\n');
    if (live.dataset.text !== text) {
      live.dataset.text = text;
      live.replaceChildren(...lines.map(l => el('p', { class: `helper-live-line${l.over ? ' is-over' : ''}`, text: l.text })));
    }
    live.hidden = false;
    if (log && live.parentElement !== log) {
      log.querySelector('.empty')?.remove();
      log.append(live);
    }
  }

  /** The button and, when it is open, the panel, for the open chat. */
  function paint() {
    const runs = byChat.get(ui.chat);
    const n = runs?.size ?? 0;
    openBtn.hidden = n === 0;
    count.textContent = helperButton(n);
    if (panel.hidden || !runs) paintLive();
    if (!n && !panel.hidden) close();
    if (panel.hidden || !runs) return;
    const now = Date.now();
    paintLive();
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
        live.remove();
        live.dataset.text = '';
        // Lines already in the chat when it is opened are shown by it: only a later one makes it read again.
        const seen = posted.get(id) ?? new Set();
        posted.set(id, seen);
        for (const r of byChat.get(id)?.values() ?? []) if (r.posted) seen.add(r.id);
        ui.fresh = id;
        paint();
        void read(id);
      }
      // Drawn again (a new chat, or the same one read again): TOMLIN's lines go back at its foot.
      paintLive();
    }
  };

  // A helper going on alone is read again every 2 s while it works, and until its line is in the chat (or given up on:
  // followed with no line, src/server/chat.ts postHelperLine).
  setInterval(() => {
    if (document.hidden || !ui.chat) return;
    const runs = byChat.get(ui.chat);
    if (runs && [...runs.values()].some(r => r.background && (!helperOver(r.state) || (!r.posted && !r.followed)))) void read(ui.chat);
  }, 2000);

  // The time taken counts up while a helper is waiting or working and the panel is open.
  setInterval(() => {
    if (panel.hidden || document.hidden) return;
    const runs = byChat.get(ui.chat);
    if (runs && [...runs.values()].some(r => !helperOver(r.state))) paint();
  }, 1000);
  paint();
}
