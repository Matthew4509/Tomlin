// @ts-check
// Sub agents in the Tools tab (index.html, the fold with data-fold="subagents"): who works for the open chat now
// (Active: its helper runs that wait or work, and the artist drawing its pictures), who could help it now (Available:
// a hire whose PC answers, is free, and has their model loaded), and every hire who could be a helper (All, folded at
// first). Each is their face or initials; hovering or focusing one shows their model, PC and what they are doing.
// Read from GET /api/chat/subagents (src/server/subagents.ts): when another chat opens, when the fold opens, soon after
// a helper event of the chat's stream (app.onHelper, set by chathelpers.js, is chained here), and every 15 s while the
// fold is open and the page is shown (a load's time left and a PC going offline come with no event).
// Uses app.js's helpers ($, el, api, app) and chats.js's chatUi.
// Everything here sits in one block: page scripts share one global scope, so no name of this file can clash.
'use strict';
{
  const fold = /** @type {HTMLDetailsElement} */ (document.querySelector('details[data-fold="subagents"]'));
  const body = /** @type {HTMLElement} */ (fold.querySelector('.subagents-body'));
  const state = /** @type {HTMLElement} */ (fold.querySelector('.subagents-state'));
  const toolsHome = $('#home-panel-tools');
  /** How often the lists are read again while on screen (ms). */
  const AGAIN_MS = 15_000;
  /** `chat` is the one read; `view` the route's answer; `allOpen` keeps All open across a new draw. */
  const ui = { chat: '', view: /** @type {any} */ (null), fault: '', reading: 0, allOpen: false, soon: 0 };

  /** Up to two letters of a name, for a hire with no face. */
  const initialsOf = (/** @type {string} */ name) => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('') || '?';
  const face = who => (app.avatar ? app.avatar(`staff:${who?.id ?? ''}`, initialsOf(who?.name)) : el('span', { class: 'rail-avatar', 'aria-hidden': 'true', text: initialsOf(who?.name) }));

  /** The open chat's id, or '' (none open, or the tools are on Home). */
  const openChat = () => (toolsHome.contains(fold) ? '' : String(chatUi.open?.id ?? ''));
  /** On screen: unfolded, in the Tools tab that is shown now, and the page not hidden. */
  const inView = () => fold.open && !(/** @type {HTMLElement} */ (fold.parentElement)).hidden && document.visibilityState === 'visible';

  async function read() {
    const id = ui.chat;
    if (!id) return;
    const turn = ++ui.reading;
    let next = null;
    let fault = '';
    try {
      next = await api(`/api/chat/subagents?chat=${encodeURIComponent(id)}`);
    } catch (e) {
      fault = e.message;
    }
    // Another chat was opened, or a newer read began, while this one was away.
    if (ui.chat !== id || ui.reading !== turn) return;
    // The same as on screen: left as it is, so a face being hovered or pressed keeps its words.
    if (next && ui.view && !fault && !ui.fault && JSON.stringify(next) === JSON.stringify(ui.view)) return;
    ui.view = next ?? ui.view;
    ui.fault = fault;
    paint();
  }

  /** The words shown for one hire: who and their state, their model and PC, what they are doing, and the task. */
  function linesOf(/** @type {any} */ it) {
    const name = String(it.staff?.name || 'Helper');
    const where = [it.model, it.pc?.name ? `on ${it.pc.name}` : ''].filter(Boolean).join(' ');
    return { head: `${name}: ${it.words}`, rest: [where, it.doing, it.title && !String(it.doing).includes(it.title) ? `Task: ${it.title}` : ''].filter(Boolean) };
  }

  /**
   * One hire: their face and first name. Hovering or focusing one shows its words in the line under the faces (in the
   * panel's own flow, so the panel's edge never cuts it off); a press keeps them shown, for a touch screen with no hover.
   */
  function entry(/** @type {any} */ it, /** @type {HTMLElement} */ said) {
    const name = String(it.staff?.name || 'Helper');
    const { head, rest } = linesOf(it);
    const show = () => said.replaceChildren(el('strong', { text: head }), ...rest.map(l => el('span', { text: l })));
    const hide = () => {
      const pinned = /** @type {HTMLElement | null} */ (said.parentElement?.querySelector('.sa-who.pinned') ?? null);
      if (pinned) pinned.dispatchEvent(new Event('sa-show'));
      else said.replaceChildren();
    };
    const btn = el('button', {
      class: `sa-who sa-${it.state}`, type: 'button', 'aria-label': `${head}. ${rest.join('. ')}`, 'aria-pressed': 'false',
      onmouseenter: show, onfocus: show, onmouseleave: hide, onblur: hide, 'onsa-show': show,
      onclick: e => {
        const b = /** @type {HTMLElement} */ (e.currentTarget);
        const on = !b.classList.contains('pinned');
        for (const x of said.parentElement?.querySelectorAll('.sa-who.pinned') ?? []) {
          x.classList.remove('pinned');
          x.setAttribute('aria-pressed', 'false');
        }
        b.classList.toggle('pinned', on);
        b.setAttribute('aria-pressed', String(on));
        if (on) show();
      },
      onkeydown: e => {
        if (e.key !== 'Escape') return;
        const b = /** @type {HTMLElement} */ (e.currentTarget);
        b.classList.remove('pinned');
        b.setAttribute('aria-pressed', 'false');
      },
    }, face(it.staff), el('span', { class: 'sa-dot', 'aria-hidden': 'true' }), el('span', { class: 'sa-name', text: name.split(/\s+/)[0] }));
    return el('li', {}, btn);
  }

  /** One list: the faces, and under them the line their words show in; or a plain line when there is nobody. */
  function group(/** @type {any[]} */ list, /** @type {string} */ none) {
    if (!list.length) return el('p', { class: 'hint', text: none });
    // Read aloud by the button's own label; this line is for the eye.
    const said = el('p', { class: 'hint sa-said', 'aria-hidden': 'true' });
    return el('div', { class: 'sa-group' }, el('ul', { class: 'sa-list' }, ...list.map(it => entry(it, said))), said);
  }

  function paint() {
    const v = ui.view;
    if (!v) return void body.replaceChildren(el('p', { class: ui.fault ? 'hint fault-line' : 'hint', text: ui.fault || 'Reading who can help…' }));
    const active = Array.isArray(v.active) ? v.active : [];
    const available = Array.isArray(v.available) ? v.available : [];
    const all = Array.isArray(v.all) ? v.all : [];
    state.textContent = active.length ? `${active.length} working` : '';
    const allFold = el('details', { class: 'sa-all', ...(ui.allOpen ? { open: '' } : {}), ontoggle: e => { ui.allOpen = (/** @type {HTMLDetailsElement} */ (e.currentTarget)).open; } },
      el('summary', {}, el('h3', { text: `All (${all.length})` })),
      group(all, 'No hire has a chat role with a model: hire one under Staff to have a helper.'));
    body.replaceChildren(...[
      ...(ui.fault ? [el('p', { class: 'hint fault-line', text: ui.fault })] : []),
      el('h3', { text: `Active (${active.length})` }),
      group(active, 'Nobody is working for this chat now.'),
      el('h3', { text: `Available (${available.length})` }),
      group(available, 'No hire is free with their model loaded now.'),
      allFold,
    ]);
  }

  function draw() {
    const id = openChat();
    if (id !== ui.chat) Object.assign(ui, { chat: id, view: null, fault: '' });
    if (!id) {
      state.textContent = '';
      return void body.replaceChildren(el('p', { class: 'hint', text: 'Open a chat to see who works for it.' }));
    }
    paint();
    if (inView()) void read();
  }
  /** Read again shortly: several helper events in a row make one read. */
  function readSoon() {
    clearTimeout(ui.soon);
    ui.soon = window.setTimeout(() => {
      if (inView()) void read();
    }, 600);
  }

  // Another chat opened.
  const chatBefore = app.onChat;
  app.onChat = chat => {
    try {
      chatBefore?.(chat);
    } finally {
      if (String(chat?.id ?? '') !== ui.chat) draw();
    }
  };
  // Home and the chat share one set of tools (notes.js moves them): on Home there is no open chat.
  const viewBefore = app.onView;
  app.onView = view => {
    try {
      viewBefore?.(view);
    } finally {
      draw();
    }
  };
  // A helper of the open chat started, moved on or ended (chathelpers.js draws its rows; this reads the lists again).
  const helperBefore = app.onHelper;
  app.onHelper = (chat, data) => {
    try {
      helperBefore?.(chat, data);
    } finally {
      if (String(chat ?? '') === ui.chat) readSoon();
    }
  };
  // The Tools tab picked (either place): read what is shown.
  const seen = new MutationObserver(() => draw());
  for (const panel of [$('#panel-tools'), toolsHome]) seen.observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  document.addEventListener('visibilitychange', () => {
    if (inView() && ui.chat) void read();
  });
  setInterval(() => {
    if (ui.chat && inView()) void read();
  }, AGAIN_MS);

  // The fold: open on a wide screen unless it was closed, closed on a narrow one, as the other Tools parts (notes.js).
  const wide = matchMedia('(min-width: 901px)');
  const kept = () => {
    try {
      return localStorage.getItem(`sm-fold-${fold.dataset.fold}`);
    } catch {
      return null;
    }
  };
  const fit = () => {
    fold.open = wide.matches && kept() !== 'closed';
  };
  fold.addEventListener('toggle', () => {
    if (fold.open) draw();
    if (!wide.matches) return;
    try {
      localStorage.setItem(`sm-fold-${fold.dataset.fold}`, fold.open ? 'open' : 'closed');
    } catch {
      // Private window or blocked storage: the fold still works, it is just not remembered.
    }
  });
  wide.addEventListener('change', fit);
  fit();
  draw();
}
