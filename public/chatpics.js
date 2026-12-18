// @ts-check
// Pictures in the Tools tab (index.html #pics-fold): the pictures made in the open chat, newest first, each opening full
// size, read with /api/images/gallery?chat=<id> (the gallery keeps the chat a picture was drawn in or asked from). A
// picture asked for in a chat is queued for the artist (src/server/chat.ts) and shows here once drawn. Read again when
// another chat opens, when the part comes into view, on Refresh, and every half minute while it is on screen.
// Uses app.js's helpers ($, el, api, app) and chats.js's chatUi.
// Everything here sits in one block: page scripts share one global scope, so no name of this file can clash.
'use strict';
{
  /** How many pictures the side bar shows: the pictures pane has the rest. */
  const SIDE_PICS = 12;
  const fold = $('#pics-fold');
  const body = $('#pics-body');
  const toolsHome = $('#home-panel-tools');
  const ui = { chat: '', list: /** @type {any} */ (null), fault: '', reading: 0 };
  const fileUrl = rel => `/api/images/file/${String(rel).split('/').map(encodeURIComponent).join('/')}`;
  const ago = at => {
    const s = Math.max(0, (Date.now() - at) / 1000);
    return s < 90 ? 'just now' : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 129600 ? `${Math.round(s / 3600)} h ago` : new Date(at).toLocaleDateString();
  };

  /** The open chat's id, or '' (none open, or the tools are on Home). */
  const openChat = () => (toolsHome.contains(fold) ? '' : String(chatUi.open?.id ?? ''));
  /** On screen: unfolded, and in the Tools tab that is shown now. */
  const inView = () => fold.open && !(/** @type {HTMLElement} */ (fold.parentElement)).hidden;

  async function read() {
    const id = ui.chat;
    if (!id) return;
    const turn = ++ui.reading;
    let next = null;
    let fault = '';
    try {
      next = await api(`/api/images/gallery?chat=${encodeURIComponent(id)}&limit=${SIDE_PICS}`);
    } catch (e) {
      fault = e.message;
    }
    // Another chat was opened, or a newer read began, while this one was away.
    if (ui.chat !== id || ui.reading !== turn) return;
    ui.list = next ?? ui.list;
    ui.fault = fault;
    paint();
  }

  const pic = p => el('li', { class: 'side-pic' },
    el('a', { href: fileUrl(p.output), target: '_blank', rel: 'noopener', title: 'Open full size' },
      el('img', { src: fileUrl(p.output), alt: p.alt || p.prompt, loading: 'lazy', width: '56', height: '56' })),
    el('div', { class: 'side-pic-words' },
      el('span', { class: 'side-pic-prompt', text: String(p.prompt ?? '').slice(0, 140) }),
      el('span', { class: 'hint', text: ago(new Date(p.at).getTime()) })));

  function paint() {
    const r = ui.list;
    const again = el('button', { class: 'btn quiet', type: 'button', text: 'Refresh', title: 'Read this chat\'s pictures again', onclick: () => void read() });
    const btns = el('div', { class: 'snippet-btns' }, again);
    $('#pics-state').textContent = r ? String(r.total) : '';
    if (!r) return void body.replaceChildren(el('p', { class: ui.fault ? 'hint fault-line' : 'hint', text: ui.fault || 'Reading this chat\'s pictures…' }), btns);
    const more = r.total - r.pictures.length;
    body.replaceChildren(.../** @type {Node[]} */ ([
      ui.fault ? el('p', { class: 'hint fault-line', text: ui.fault }) : null,
      r.pictures.length ? el('ul', { class: 'side-pics' }, ...r.pictures.map(pic))
        : el('p', { class: 'hint', text: 'No pictures in this chat yet. Ask for one ("draw me a lighthouse at dusk"): the artist draws it through the queue and it shows here.' }),
      more > 0 ? el('p', { class: 'hint', text: `and ${more} earlier ${more === 1 ? 'one' : 'ones'} in the gallery` }) : null,
      btns,
    ].filter(x => x)));
  }

  function draw() {
    const id = openChat();
    if (id !== ui.chat) Object.assign(ui, { chat: id, list: null, fault: '' });
    if (!id) {
      $('#pics-state').textContent = '';
      return void body.replaceChildren(el('p', { class: 'hint', text: 'Open a chat to see the pictures made in it.' }));
    }
    paint();
    if (inView()) void read();
  }

  const chatBefore = app.onChat;
  app.onChat = chat => {
    try {
      chatBefore?.(chat);
    } finally {
      if (String(chat?.id ?? '') !== ui.chat) draw();
    }
  };
  const viewBefore = app.onView;
  app.onView = view => {
    try {
      viewBefore?.(view);
    } finally {
      draw();
    }
  };
  // The Tools tab picked (either place): read now.
  const seen = new MutationObserver(() => draw());
  for (const panel of [$('#panel-tools'), toolsHome]) seen.observe(panel, { attributes: true, attributeFilter: ['hidden'] });
  // A queued picture comes back minutes later: read again while it is on screen.
  setInterval(() => {
    if (ui.chat && inView() && !document.hidden) void read();
  }, 30_000);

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
