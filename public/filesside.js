// @ts-check
// Files in the Tools tab (index.html #tree-fold): the open chat's folder (the one its file tools work in: its project's
// folder, a folder given to the chat, or its own) as a tree. Press a folder to open it and see what is in it, press a
// file to look at it below the tree: the start of its text, or the picture. Read only: Open folder shows it in Windows
// Explorer for anything more. Each folder is read when it is first opened (src/filetree.ts, /api/chat/tree), and the
// open ones are read again on Refresh, when the chat saves a file, and when another chat opens.
// Nothing is read while the part is folded or the Tools tab is not the one shown: it is read when it comes into view.
// Uses app.js's helpers ($, el, api, app). Recent changes (recentside.js) opens a file here with app.peekFile.
// Everything here sits in one block: page scripts share one global scope, so no name of this file can clash.
'use strict';
{
  const fold = /** @type {HTMLDetailsElement} */ ($('#tree-fold'));
  const body = $('#tree-body');
  const toolsHome = $('#home-panel-tools');
  /**
   * `chat` is the chat shown; `lists` each folder read, by its path ('' is the top); `open` the folders shown open;
   * `pick` the file looked at and `look` what the server said of it (`looking` counts the looks asked); `stale` says the open folders must be read again.
   * @type {{ chat: string, top: string, lists: Map<string, any>, open: Set<string>, pick: string, look: any, stale: boolean, reading: number, looking: number }}
   */
  const ui = { chat: '', top: '', lists: new Map(), open: new Set(['']), pick: '', look: null, stale: true, reading: 0, looking: 0 };
  /** What Open folder said, in one live line that is there from the start, so a screen reader reads it out. */
  const saidLine = el('p', { class: 'hint tree-said', role: 'status' });
  body.after(saidLine);
  let saidClear = 0;
  /** The preview drawn for `ui.look`: kept while the look is the same, so the picture is not fetched again on each draw. */
  let shownLook = /** @type {any} */ (null);
  let shownNode = /** @type {HTMLElement | null} */ (null);

  const sizeText = (/** @type {number} */ n) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
  const when = (/** @type {string} */ at) => (at ? new Date(at).toLocaleString() : '');
  const nameOf = (/** @type {string} */ p) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;

  /** The chat whose folder is shown, or '' (none open yet, or the tools are on Home). */
  const openChat = () => (toolsHome.contains(fold) ? '' : String(app.chatId ?? ''));
  /** On screen: unfolded, and in the Tools tab that is shown now. */
  const inView = () => fold.open && !(/** @type {HTMLElement} */ (fold.parentElement)).hidden;

  /** Reads one folder; a newer chat or Refresh meanwhile drops the answer. */
  async function readFolder(/** @type {string} */ path) {
    const chat = ui.chat;
    const turn = ui.reading;
    let got;
    try {
      got = await api('/api/chat/tree', { chatId: chat, path });
    } catch (e) {
      got = { fault: e.message, entries: [] };
    }
    if (ui.chat !== chat || ui.reading !== turn) return;
    if (got.top) ui.top = got.top;
    ui.lists.set(path, got);
    // A folder that is gone is shut, so it is not asked for again on each read; its fault is not kept for next time.
    if (got.fault && path) ui.open.delete(path), ui.lists.set(path, got), queueMicrotask(() => ui.lists.get(path) === got && ui.lists.delete(path));
    draw();
  }

  /** Reads the top and every open folder again (Refresh, a save, another chat). */
  function readAll() {
    ui.stale = false;
    ui.reading++;
    // A shut folder's list is let go: it is read again when it is next opened.
    for (const path of [...ui.lists.keys()]) if (!ui.open.has(path)) ui.lists.delete(path);
    for (const path of [...ui.open]) void readFolder(path);
    if (ui.pick) void look(ui.pick);
  }

  async function look(/** @type {string} */ path) {
    const chat = ui.chat;
    const turn = ++ui.looking;
    ui.pick = path;
    if (ui.look?.path !== path) ui.look = { reading: true, path };
    draw();
    let got;
    try {
      got = await api('/api/chat/tree/peek', { chatId: chat, path });
    } catch (e) {
      got = { fault: e.message, path };
    }
    if (ui.chat !== chat || ui.pick !== path || ui.looking !== turn) return;
    ui.look = got;
    draw();
  }

  async function openFolder(/** @type {string} */ path) {
    try {
      const r = await api('/api/chat/tree/open', { chatId: ui.chat, path });
      say(`Opened ${r.dir} in File Explorer.`);
    } catch (e) {
      say(e.message);
    }
  }
  function say(/** @type {string} */ words) {
    saidLine.textContent = words;
    clearTimeout(saidClear);
    saidClear = setTimeout(() => (saidLine.textContent = ''), 10_000);
  }

  function toggle(/** @type {string} */ path) {
    if (ui.open.has(path)) ui.open.delete(path);
    else {
      // Read each time it is opened (what it held when shut may have changed); the old list shows meanwhile.
      ui.open.add(path);
      void readFolder(path);
    }
    draw();
  }

  /**
   * One row of the tree, `depth` steps in. The step is set on the element (the page's rules allow no style written
   * in its attributes).
   */
  const row = (/** @type {number} */ depth, /** @type {Record<string, any>} */ attrs, /** @type {any[]} */ ...kids) => {
    const li = el('li', attrs, ...kids);
    li.style.setProperty('--depth', String(depth));
    return li;
  };
  /** One folder's rows, with the open folders in it drawn under their own row, one step in. */
  function rows(/** @type {string} */ path, /** @type {number} */ depth) {
    const got = ui.lists.get(path);
    if (!got) return [row(depth, { class: 'tree-row hint', text: 'Reading…' })];
    if (got.fault) return [row(depth, { class: 'tree-row hint fault-line', text: got.fault })];
    /** @type {HTMLElement[]} */
    const out = [];
    if (!got.entries.length) out.push(row(depth, { class: 'tree-row hint', text: path ? 'Nothing in this folder.' : 'Nothing saved here yet: a file appears here when this chat saves one.' }));
    for (const e of got.entries) {
      if (e.shut) {
        out.push(row(depth, { class: 'tree-row' },
          el('span', { class: `tree-item tree-${e.kind} tree-shut`, title: `${e.path}: ${e.shut}` },
            el('span', { class: 'tree-mark', 'aria-hidden': 'true', text: e.kind === 'folder' ? '▸' : '' }), el('span', { class: 'tree-name', text: e.name }), el('span', { class: 'hint tree-size', text: 'cannot open here' }))));
      } else if (e.kind === 'folder') {
        const isOpen = ui.open.has(e.path);
        out.push(row(depth, { class: 'tree-row' },
          el('button', { class: 'tree-item tree-folder', type: 'button', 'data-path': e.path, 'aria-expanded': String(isOpen), title: `${isOpen ? 'Close' : 'Open'} ${e.path}`, onclick: () => toggle(e.path) },
            el('span', { class: 'tree-mark', 'aria-hidden': 'true', text: isOpen ? '▾' : '▸' }), el('span', { class: 'tree-name', text: e.name }))));
        if (isOpen) out.push(...rows(e.path, depth + 1));
      } else {
        const picked = ui.pick === e.path;
        out.push(row(depth, { class: 'tree-row' },
          el('button', { class: `tree-item tree-file${picked ? ' current' : ''}`, type: 'button', 'data-path': e.path, 'aria-pressed': String(picked), title: `${e.path} · ${sizeText(e.bytes ?? 0)} · ${when(e.at)}`, onclick: () => void look(e.path) },
            el('span', { class: 'tree-mark', 'aria-hidden': 'true', text: '' }), el('span', { class: 'tree-name', text: e.name }), el('span', { class: 'hint tree-size', text: sizeText(e.bytes ?? 0) }))));
      }
    }
    if (got.more > 0) out.push(row(depth, { class: 'tree-row hint', text: `and ${got.more} more: Open folder shows them all` }));
    if (got.links > 0) out.push(row(depth, { class: 'tree-row hint', text: `${got.links} ${got.links === 1 ? 'link' : 'links'} to other places not shown` }));
    return out;
  }

  /** What is shown below the tree for the file looked at: the same node while the look has not changed. */
  function preview() {
    if (ui.look !== shownLook) [shownLook, shownNode] = [ui.look, ui.look ? makePreview() : null];
    return shownNode;
  }
  function makePreview() {
    const l = ui.look;
    const head = el('div', { class: 'tree-look-head' },
      el('span', { class: 'tree-look-name', text: l.path }),
      l.bytes !== undefined ? el('span', { class: 'hint', text: `${sizeText(l.bytes)} · ${when(l.at)}` }) : null);
    const shut = el('button', { class: 'btn quiet', type: 'button', text: 'Close', title: 'Stop showing this file', onclick: () => { ui.pick = ''; ui.look = null; draw(); } });
    const folderOf = l.path.includes('/') ? l.path.slice(0, l.path.lastIndexOf('/')) : '';
    const there = el('button', { class: 'btn quiet', type: 'button', text: 'Open its folder', title: 'Show the folder this file is in, in File Explorer', onclick: () => void openFolder(folderOf) });
    const btns = el('div', { class: 'snippet-btns' }, there, shut);
    if (l.reading) return el('section', { class: 'tree-look', 'aria-label': 'File preview' }, head, el('p', { class: 'hint', text: 'Reading…' }));
    if (l.fault || l.error) return el('section', { class: 'tree-look', 'aria-label': 'File preview' }, head, el('p', { class: 'hint fault-line', text: l.fault || l.error }), btns);
    let shown;
    if (l.view === 'picture') {
      const q = new URLSearchParams({ chatId: ui.chat, path: l.path });
      shown = el('img', { class: 'tree-picture', src: `/api/chat/tree/picture?${q}`, alt: nameOf(l.path), loading: 'lazy' });
    } else if (l.view === 'text') {
      shown = el('div', {},
        el('pre', { class: 'tree-text', tabindex: '0', 'aria-label': `The text of ${nameOf(l.path)}`, text: l.text || '(This file is empty.)' }),
        l.cut ? el('p', { class: 'hint', text: 'Only the first 200 KB is shown. Open its folder to see the rest.' }) : null);
    } else shown = el('p', { class: 'hint', text: l.why || 'This file is not shown here.' });
    return el('section', { class: 'tree-look', 'aria-label': 'File preview' }, head, shown, btns);
  }

  function draw() {
    const chat = openChat();
    if (chat !== ui.chat) Object.assign(ui, { chat, top: '', lists: new Map(), open: new Set(['']), pick: '', look: null, stale: true });
    $('#tree-state').textContent = ui.top ? nameOf(ui.top) : '';
    if (!chat) return void body.replaceChildren(el('p', { class: 'hint', text: toolsHome.contains(fold) ? 'Open a chat to see the files in its folder.' : 'Send the first message: this chat\'s folder is made with it.' }));
    if (ui.stale && inView()) readAll();
    const open = el('button', { class: 'btn quiet', type: 'button', text: 'Open folder', title: ui.top ? `Show ${ui.top} in File Explorer` : "Show this chat's folder in File Explorer", onclick: () => void openFolder('') });
    const again = el('button', { class: 'btn quiet', type: 'button', text: 'Refresh', title: 'Read the folders again', onclick: () => readAll() });
    // The list keeps where it was scrolled to, and the button pressed keeps the keyboard, when it is drawn again.
    const list = /** @type {HTMLElement | null} */ (body.querySelector('.tree-list'));
    const scrolled = list?.scrollTop ?? 0;
    const had = document.activeElement instanceof HTMLElement && body.contains(document.activeElement) ? document.activeElement.dataset.path : undefined;
    const tree = el('ul', { class: 'tree-list', 'aria-label': ui.top ? `Files in ${ui.top}` : "Files in this chat's folder" }, ...rows('', 0));
    body.replaceChildren(tree, el('div', { class: 'snippet-btns' }, open, again), preview() ?? '');
    tree.scrollTop = scrolled;
    if (had !== undefined) /** @type {HTMLElement | undefined} */ ([...tree.querySelectorAll('button[data-path]')].find(b => /** @type {HTMLElement} */ (b).dataset.path === had))?.focus({ preventScroll: true });
  }

  /** The folders may have changed: read again now when on screen, or when it next comes into view. */
  function readAgain() {
    ui.stale = true;
    draw();
  }
  /** Recent changes' file names: shows the file here, the part unfolded and in view. */
  app.peekFile = (/** @type {string} */ path) => {
    draw();
    if (!ui.chat) return;
    fold.open = true;
    // Its folders are opened down to it, so it is seen in the tree too.
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) {
      const f = parts.slice(0, i).join('/');
      ui.open.add(f);
      if (!ui.lists.has(f)) void readFolder(f);
    }
    void look(path);
    fold.scrollIntoView({ block: 'nearest' });
  };

  const chatBefore = app.onChat;
  app.onChat = chat => {
    try {
      chatBefore?.(chat);
    } finally {
      draw();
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
  // An answer saved a file (with a save point in a project, or without one in its own folder).
  const pointBefore = app.onSavePoint;
  app.onSavePoint = () => {
    try {
      pointBefore?.();
    } finally {
      readAgain();
    }
  };
  const savedBefore = app.onFilesSaved;
  app.onFilesSaved = () => {
    try {
      savedBefore?.();
    } finally {
      readAgain();
    }
  };
  const seen = new MutationObserver(() => draw());
  for (const panel of [$('#panel-tools'), toolsHome]) seen.observe(panel, { attributes: true, attributeFilter: ['hidden'] });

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
