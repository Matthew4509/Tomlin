// @ts-check
// Home: the left rail (Home, the chats, the staff with their state, other PCs, set-up links) and the Home view (what is
// waiting for you, what is working now, paused jobs, "Lets create a project" and the recent projects). Every line comes from /api/home, written by code
// from the job files and the model states, never by a model. On a phone the rail is the first screen, like Teams.
// Uses app.js's helpers ($, el, api, store, app, panes, loadModels, drawChat) and team.js's useModelOf.
// The rest of what was one file is beside it, loaded straight after and in this order: nodes.js (Network and This PC),
// linking.js (linking other PCs, their cards), update.js (Update this install) and adminpc.js (the admin PC, start-up).
'use strict';

/**
 * The Home screen as drawn. `data` is the last /api/home answer and `pcs` the linked PCs (server shapes, open here).
 * @type {{ data: any, pcs: any[], view: string, drawn: Record<string, any>, pcMem: Record<string, any>, dragging: any, [more: string]: any }}
 */
const homeUi = { data: null, pcs: [], view: 'home', drawn: {}, pcMem: {}, dragging: null, overviewAll: false };
// "32 GB / 4 GB VRAM", "16 GB / 0 VRAM": the memory, then the graphics card's own (none when the graphics use the RAM).
/** A backup disk in words: "931 GB, 412 GB free" (TB from 1 TB up). */
const diskSize = n => (n >= 2 ** 40 ? `${(n / 2 ** 40).toFixed(1)} TB` : gb(n));
const diskWords = k => `${diskSize(k.total)} disk, ${diskSize(k.free)} free`;
/** "357 / 476 GB" (used / total; "614 GB / 1.8 TB" when the units differ): a linked PC's disk on its card. */
const diskUsed = k => {
  const used = diskSize(Math.max(0, k.total - k.free));
  const total = diskSize(k.total);
  return used.split(' ')[1] === total.split(' ')[1] ? `${used.split(' ')[0]} / ${total}` : `${used} / ${total}`;
};
const memWords = (ram, vram) => `${Math.round(ram / 2 ** 30)} GB / ${vram ? `${Math.round(vram / 2 ** 30)} GB VRAM` : '0 VRAM'}`;
/** A PC's name as you gave it (the PC window), else its make and model, else `fallback`; and its make and model. */
const pcName = (key, fallback) => app.pcProfileOf?.(key)?.name || app.pcProfileOf?.(key)?.model || fallback;
const pcMake = key => (app.pcProfileOf?.(key)?.name ? app.pcProfileOf(key).model : '');
/** The words that tell two linked PCs of one name apart, by id (public/lib/pcwords.js twinWords). */
const pcTwinWords = (pcs = homeUi.pcs ?? []) => twinWords(foldTwins(pcs), pcName);
/**
 * A PC's name as every list shows it: 'here' or '' for this PC; a linked PC with a twin name gets its telling words. The
 * one source of a PC's shown name on every page (UI walk P1-1): the name you gave it, else its own. The off system of a
 * box whose other system answers now is said by that one's name, "Z820 (other system)", unless you named it yourself.
 */
app.pcLabel = id => {
  if (!id || id === 'here') return pcName('here', 'My PC');
  const p = (homeUi.pcs ?? []).find(x => x.id === id);
  if (!p) return pcName(id, 'A linked PC');
  const on = twinIdOf(p, homeUi.pcs ?? []);
  if (on && !app.pcProfileOf?.(id)?.name) return `${app.pcLabel(on)} (other system)`;
  const at = pcTwinWords()[id];
  // A PC that has not said its name yet is "A linked PC", never the word "undefined".
  const own = pcName(id, p.name || 'A linked PC');
  return at ? `${own} (${at})` : own;
};
/** The linked PCs (Home's), one row per box (public/lib/pcwords.js foldTwins): what every list of PCs shows. */
app.pcsFolded = () => foldTwins(homeUi.pcs ?? []);
/** Whether a linked PC, by id, is the off system of a box whose other system answers now (left out of lists by id). */
app.pcIsTwin = id => !!app.pcTwinOf(id);
/** The id of the PC that stands for this one's box ('' for a PC of its own): where a page says what the other system holds. */
app.pcTwinOf = id => {
  const p = (homeUi.pcs ?? []).find(x => x.id === id);
  return p ? twinIdOf(p, homeUi.pcs ?? []) : '';
};
/**
 * A linked PC's name in a list that came from the server (Direct links, the admin key, updates and copies): as the left
 * panel shows it, so two PCs both called "Worker PC" read "Worker PC (DESKTOP-7Q4M2KD)"; `name` when the left panel does
 * not have that PC (this PC, a guest, one not read yet).
 */
app.pcShown = (id, name) => pcShownOf(id, name, homeUi.pcs ?? [], app.pcLabel);
const shell = $('#shell');
const phone = window.matchMedia('(max-width: 760px)');
const PICTURE_RUNNING = ['queued', 'starting', 'drawing', 'decoding', 'finishing'];

// ---- Which view: Home, the chat and image panes, or (phone only) the list ----

/**
 * Each page shown, and each press that opens one, counts one turn. An opener that waits for the server first takes a
 * ticket (app.pageTicket) and, once the answer is in, shows its page only if `late()` is false: a slow answer never
 * replaces a page the person has moved on to since (Hire staff, then Models, then Network stays on Network).
 */
let pageTurn = 0;
function pageTicket() {
  const turn = ++pageTurn;
  return () => turn !== pageTurn;
}
app.pageTicket = pageTicket;

/** The page each page was opened from, for its X (closePage): { models: 'settings', settings: 'home' }. */
/** @type {Record<string, string>} */
const cameFrom = {};
/** True when `view` is `from` or a page `from` was opened from, so opening `view` again goes back, not forward. */
function cameThrough(from, view) {
  for (let v = from, n = 0; v && n < 40; v = cameFrom[v], n++) if (v === view) return true;
  return false;
}

/**
 * @param {string} view
 * @param {boolean} [back] True when the X goes back: the page it goes to keeps the page it was opened from.
 */
function setView(view, back = false) {
  if (!back && homeUi.view && homeUi.view !== view && !cameThrough(homeUi.view, view)) cameFrom[view] = homeUi.view;
  pageTurn++;
  // Leaving a Settings page shown from a window (Staff, Jobs, Files): its window closes with it.
  if (asPage.dlg?.open && asPage.view !== view) asPage.dlg.close();
  // A press on the Settings menu counts for the page it opens, not for the next one.
  asPage.fromMenu = false;
  const was = homeUi.view;
  homeUi.view = view;
  shell.dataset.view = view;
  // The person page, Memory and the Planner are not kept: a reload opens where it was before them (the chat, or Home).
  if (view !== 'rail' && view !== 'person' && view !== 'memory' && view !== 'agents' && view !== 'planner' && view !== 'queue' && !PAGE_VIEWS.includes(view)) store('view', view);
  if (view === 'home') $('#home').scrollTop = 0;
  // The Settings menu stays in the left panel on every page it opens, with this page marked (style.css).
  for (const b of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-setup]'))) {
    // Guest passes opens the guests page: its button is marked there too.
    if ((b.dataset.setup === 'guestpass' ? 'guests' : b.dataset.setup) === view) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  drawRail();
  // The top bar shows a linked PC only while a chat with someone on it is on screen (chats.js).
  app.onView?.(view);
  if (pageFocus && was !== view) {
    bringUp(view);
    focusPage(view);
  }
}
app.showPanes = () => setView('chat');

/** The page each view shows (the chat: its message box); Staff, Jobs and Files are windows shown as pages (asPage). */
const PAGE_OF = { home: '#home', nodes: '#nodes', thispc: '#thispc', models: '#models-page', settings: '#settings', updates: '#updates-page', cluster: '#cluster-page', guests: '#guests-page', allchats: '#allchats-page', person: '#person-page', memory: '#memory-page', planner: '#planner-page', queue: '#queue-page', agents: '#agents-page', data: '#settings-data', perms: '#settings-perms', colours: '#settings-colours', usb: '#settings-usb', remote: '#settings-remote', addpc: '#settings-addpc', manage: '#settings-manage', roles: '#settings-roles', storage: '#storage-page', modelstore: '#modelstore-page', mcp: '#settings-mcp', help: '#help' };
/** Off for the first view at start: the page opens where it was, focus left alone. */
let pageFocus = false;
/**
 * A page change moves focus to the new page's heading (or the chat's message box), so a keyboard or screen reader is
 * not left on a button that is no longer on screen. Not while a window is open over it.
 */
function focusPage(view) {
  // A timeout, not a frame: a window in the background draws no frames, and the page has to be shown first.
  setTimeout(() => {
    if ([...document.querySelectorAll('dialog[open]')].some(d => !d.classList.contains('as-page'))) return;
    // The list on a phone ("‹ Chats and staff") has no page of its own: its New chat button takes the focus.
    const page = PAGE_VIEWS.includes(view) ? asPage.dlg : view === 'chat' || !PAGE_OF[view] ? null : $(PAGE_OF[view]);
    const target = view === 'chat' ? $('#chat-input') : view === 'rail' ? $('#rail-new') : page && (page.getAttribute('aria-labelledby') ? document.getElementById(page.getAttribute('aria-labelledby')) : page.querySelector('h1, h2'));
    if (!target || target.offsetParent === null) return;
    if (!target.matches('input, textarea, select, button, a[href]') && !target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
  }, 0);
}

/**
 * A narrow window stacks the Settings menu above the page, so a page opened from a tile or the menu opened below it, out
 * of sight, or half way down where the last page was scrolled to (Data and lock looked as if nothing happened). Its top
 * is brought into sight; on a wide window it is already there and nothing moves. Staff, Jobs and Files do it in showAsPage.
 */
function bringUp(view) {
  if (PAGE_VIEWS.includes(view) || !PAGE_OF[view]) return;
  const page = $(PAGE_OF[view]);
  if (!page || page.offsetParent === null) return;
  const top = page.getBoundingClientRect().top;
  if (top < 0 || top > innerHeight / 3) page.scrollIntoView({ block: 'start' });
}

/** A page's name as the left panel says it ("Settings", "Models"), for a Close that says where it goes back to. */
const viewName = view => (view === 'home' ? 'Home' : view === 'chat' ? 'the chat' : document.querySelector(`[data-setup="${view}"]`)?.textContent.split(':')[0].trim() || 'Settings');
/** A page's name in a breadcrumb: "Chat", not "the chat"; the Staff pages (the menu, All staff, Edit staff) as "Staff". */
const crumbName = view => (view === 'chat' ? 'Chat' : view === 'staff' ? 'Staff' : viewName(view));

// ---- Settings' pages: Staff, Jobs and Files open as pages beside the Settings menu, not as windows over it ----

/** The pages the Settings menu stays beside, and the ones a window is shown in. */
const SETUP_VIEWS = ['settings', 'models', 'storage', 'modelstore', 'nodes', 'thispc', 'staff', 'jobs', 'files', 'updates', 'data', 'perms', 'colours', 'usb', 'remote', 'addpc', 'manage', 'cluster', 'guests', 'agents', 'memory', 'roles', 'mcp'];
const PAGE_VIEWS = ['staff', 'jobs', 'files'];
/** The window shown as a page now, its view, and the page Close goes back to. */
/** @type {{ dlg: HTMLDialogElement | null, view: string, back: string, fromMenu: boolean }} */
const asPage = { dlg: null, view: '', back: 'settings', fromMenu: false };

/**
 * Shows a window (Staff, Jobs, Files) as the page `view`, in the main part of the screen with the Settings menu on the
 * left. Its Close goes back to the page it was opened from; windows opened from inside it still open over it.
 */
function showAsPage(dlg, view) {
  if (asPage.dlg && asPage.dlg !== dlg && asPage.dlg.open) {
    const was = asPage.dlg;
    asPage.dlg = null;
    was.close();
  }
  // Opened from the Settings menu (its list on the left, or its tiles): Close goes back to Settings. Else back to the
  // page it was opened from (a window page opened from another keeps that one's way back).
  if (asPage.fromMenu) asPage.back = 'settings';
  else if (!PAGE_VIEWS.includes(homeUi.view)) asPage.back = homeUi.view && homeUi.view !== 'rail' ? homeUi.view : 'settings';
  const host = $('#setup-page');
  if (dlg.parentNode !== host) host.append(dlg);
  dlg.classList.add('as-page');
  if (!dlg.dataset.asPage) {
    dlg.dataset.asPage = '1';
    // Closed (its Close button, or the code moving on to something else): back to where it was opened from, unless
    // something else is already on screen.
    dlg.addEventListener('close', () => {
      // Its Close says plain "Close" again (it may open as a window next time).
      for (const b of dlg.querySelectorAll('[data-close-to]')) b.textContent = b.dataset.closeTo;
      if (asPage.dlg !== dlg) return;
      asPage.dlg = null;
      if (homeUi.view === asPage.view) setView(asPage.back);
    });
  }
  // Shown as a page, its Close names the page it goes back to: "Close (back to Settings)".
  for (const b of dlg.querySelectorAll('form[method="dialog"] button, [data-close-to]')) {
    const plain = b.dataset.closeTo ?? b.textContent.trim();
    if (plain !== 'Close') continue;
    b.dataset.closeTo = plain;
    b.textContent = `Close (back to ${viewName(asPage.back)})`;
  }
  // Shown as a page, it has the head every Settings page has: a breadcrumb ("Settings › Jobs") over its title. The first
  // name is the way back, so the window's own Close and title band are not shown (style.css, "Page heads").
  const body = dlg.querySelector('.help-body');
  let crumbs = body.querySelector(':scope > .page-crumbs');
  if (!crumbs) body.prepend((crumbs = el('nav', { class: 'crumbs page-crumbs', 'aria-label': 'Breadcrumb' })));
  crumbs.replaceChildren(el('ol', {},
    el('li', {}, el('button', { class: 'link', type: 'button', text: crumbName(asPage.back), onclick: () => dlg.close() })),
    el('li', { 'aria-current': 'page', text: crumbName(view) })));
  // A modal window still open over the page it leaves (the bell's) would cover it.
  for (const d of /** @type {NodeListOf<HTMLDialogElement>} */ (document.querySelectorAll('dialog[open]'))) if (d !== dlg && !host.contains(d)) d.close();
  asPage.dlg = dlg;
  asPage.view = view;
  if (!dlg.open) dlg.show();
  setView(view);
  host.scrollTop = 0;
  // A narrow window stacks the menu above the page: the page opened below it, out of sight (Staff, Create looked as if
  // nothing happened). Brought up to the top of the window when its top is not in sight.
  const top = dlg.getBoundingClientRect().top;
  if (top < 0 || top > innerHeight / 3) dlg.scrollIntoView({ block: 'start' });
}
app.showAsPage = showAsPage;

// ---- The X at the top right of every page shown in place of the chat (lib/closex.js) ----

/**
 * The page on screen closes: back to the page it was opened from (a page with a Back of its own presses that). A page
 * the app opened at start, with nowhere known to go back to: a Settings page goes to Settings, any other to Home.
 */
function closePage() {
  const now = homeUi.view;
  const own = PAGE_OF[now] && $(PAGE_OF[now])?.querySelector(':scope > .home-head > .back:not([data-back])');
  if (own instanceof HTMLButtonElement) return own.click();
  let to = cameFrom[now];
  // Staff, Jobs and Files are windows: closed, their page is empty, so the X goes back past them.
  for (let n = 0; to && (to === now || PAGE_VIEWS.includes(to)) && n < 40; n++) to = cameFrom[to];
  if (!to) to = now !== 'settings' && SETUP_VIEWS.includes(now) ? 'settings' : 'home';
  for (const d of /** @type {NodeListOf<HTMLDialogElement>} */ (document.querySelectorAll('dialog[open]'))) if (!d.classList.contains('as-page')) d.close();
  setView(to, true);
}
app.closePage = closePage;
// Every page but Home gets the X at the right end of its title row.
for (const [view, sel] of Object.entries(PAGE_OF)) {
  if (view === 'home') continue;
  const page = $(sel);
  const head = page?.querySelector(':scope > .home-head, :scope > .person-page-head');
  if (!head || head.querySelector('.page-x')) continue;
  const x = closeX(() => closePage());
  x.classList.add('page-x');
  head.append(x);
}
for (const b of document.querySelectorAll('[data-back]')) b.addEventListener('click', () => setView('rail'));
$('#rail-home').addEventListener('click', () => setView('home'));
$('#rail-home-row').addEventListener('click', () => setView('home'));
// Under Projects: the Staff menu (Hire staff, Manage staff) as the Staff page, the Settings menu beside it.
phone.addEventListener('change', e => {
  if (!e.matches && homeUi.view === 'rail') setView(store('view') === 'chat' ? 'chat' : 'home');
});
// The page starts where it was left. A brand-new install has no chat to come back to: Home, with its setup steps, opens first.
setView(phone.matches ? 'rail' : store('view') === 'chat' ? 'chat' : 'home');
pageFocus = true;
// The staff list under "Staff" starts open; folding it is kept in this browser.
$('#rail-staff-fold').open = store('staff-open') !== '0';
$('#rail-staff-fold').addEventListener('toggle', e => store('staff-open', /** @type {HTMLDetailsElement} */ (e.target).open ? '1' : '0'));
// Home's right panel (Urgent, Office, Tools) starts hidden, a strip with one arrow (and the number, when something
// is urgent), as the chat's does; opened, it stays open in this browser until hidden again.
$('#home-side-fold').open = store('home-waiting-open') === '1';
$('#home-side').classList.toggle('folded', !$('#home-side-fold').open);
$('#home-side-fold').addEventListener('toggle', e => {
  $('#home-side').classList.toggle('folded', !/** @type {HTMLDetailsElement} */ (e.target).open);
  store('home-waiting-open', /** @type {HTMLDetailsElement} */ (e.target).open ? '1' : '0');
});
// Its tabs, Urgent | Office | Tools (the one picked is kept in this browser); To Do is hidden for now and skipped. A
// tab never folds the panel: pressed while it is folded to its strip, it opens it on that tab.
const homeTabs = [$('#tab-waiting'), $('#tab-home-staff'), $('#tab-home-todo'), $('#tab-home-tools')].filter(t => !t.hidden);
function homeTab(tab, focus = false) {
  for (const t of homeTabs) {
    const on = t === tab;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    $(`#${t.getAttribute('aria-controls')}`).hidden = !on;
  }
  if (focus) tab.focus();
  store('home-side-tab', tab.id);
  // Tools: the scratch pad and snippets come over from the chat's panel (notes.js).
  app.placeTools?.();
}
/** Opens Home's right panel on a tab by its id (a drag over the To Do tab opens it: todo.js). */
app.homeTab = id => {
  const t = homeTabs.find(x => x.id === id);
  if (!t) return;
  $('#home-side-fold').open = true;
  homeTab(t);
};
for (const t of homeTabs) {
  t.addEventListener('click', e => {
    e.preventDefault();
    $('#home-side-fold').open = true;
    homeTab(t);
  });
  t.addEventListener('keydown', e => {
    const i = homeTabs.indexOf(t);
    const n = homeTabs.length;
    const to = e.key === 'ArrowRight' ? homeTabs[(i + 1) % n] : e.key === 'ArrowLeft' ? homeTabs[(i + n - 1) % n] : e.key === 'Home' ? homeTabs[0] : e.key === 'End' ? homeTabs[n - 1] : null;
    if (!to) return;
    e.preventDefault();
    homeTab(to, true);
  });
}
{
  const kept = homeTabs.find(t => t.id === store('home-side-tab'));
  if (kept) homeTab(kept);
}

// ---- Talking to someone ----

/** The manager is the plain "who" last chosen (Standard, Professional, Friend), never a hire. @returns {string} */
function plainWho() {
  const list = app.models?.who ?? [];
  const kept = store('plain-who');
  return list.some(w => w.id === kept) ? /** @type {string} */ (kept) : list.find(w => !w.staff)?.id ?? 'standard';
}
/** @param {unknown} v */
const keepPlain = v => {
  if (v && !String(v).startsWith('staff:')) store('plain-who', /** @type {string} */ (v));
};
$('#who').addEventListener('change', e => keepPlain(/** @type {HTMLSelectElement} */ (e.target).value));

async function talkTo(row) {
  // A press elsewhere while the chat is fetched (another page, another person) wins: this one shows nothing then.
  const late = pageTicket();
  // Someone asleep opens straight to their chat: Connect there loads their model (nothing loads by itself).
  try {
    if (row !== 'manager' && row.kind === 'image') {
      // An artist, here or on a linked PC: their own chat opens, in the pictures pane. What is typed there is drawn
      // just as typed: no chat model rewrites it first.
      await app.openArtist(row.who ?? `staff:${row.id}`);
      refresh();
      return;
    }
    if (row === 'manager') {
      const r = await app.talkTo(plainWho());
      await loadModels();
      if (late()) return void refresh();
      // The host's own model (its pencil), as a hire's chat picks theirs.
      await useModelOf({ model: app.models?.settings?.hostModel, kind: 'chat' });
      if (late()) return void refresh();
      showChat(r);
    } else if (row.who) {
      // Someone who lives on a paired PC: their latest chat opens (they answer there).
      const r = await app.talkTo(row.who);
      await loadModels();
      if (late()) return void refresh();
      showChat(r);
    } else {
      const r = await app.talkTo(`staff:${row.id}`);
      await loadModels();
      if (late()) return void refresh();
      showChat(r);
      await useModelOf(row);
    }
  } catch (e) {
    if (late()) return void refresh();
    app.chatNote?.(e.message);
  }
  if (late()) return void refresh();
  setView('chat');
  if (!phone.matches) $('#chat-input').focus();
  refresh();
}

// ---- The rail ----

/** A row's expected speed (" · 12 tok/s"), from a figure or a speed summary; nothing until it is measured. */
const tokSub = v => {
  const n = typeof v === 'number' ? v : v?.expect;
  return n ? ` · ${app.speedWords(n, true)}` : '';
};

const initials = name => name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();

/** A dot with a shape per state (filled, ring, broken ring) and the word written next to it: colour is never the only sign. */
const dot = state => el('span', { class: 'sdot', 'data-state': state, 'aria-hidden': 'true' });
/** The one word shown beside the dot; the whole sentence is in the row's tooltip. */
const STATE_WORD = { on: 'On', waking: 'Waking up', asleep: 'Asleep', off: 'Off', none: 'Not set up' };
/** A hire's or a PC's activity: green available, yellow busy, red its owner is using the PC, grey offline (a shape each too). */
const ACTIVITY_WORD = { available: 'Available', asleep: 'Asleep', busy: 'Busy', owner: 'In use by its owner', offline: 'Offline' };
const activityDot = a => el('span', { class: 'sdot', 'data-activity': a, 'aria-hidden': 'true' });
/** A hire free for work but with their model not loaded (dropped, or not woken yet): asleep, a yellow ring with a dot, not green. */
const staffActivity = s => (s.activity === 'available' && s.state === 'asleep' ? 'asleep' : s.activity);
/** A hire with no model (or theirs not downloaded) is grey as one who is off, but says why: their PC may be Available. */
const staffWord = s => (s.state === 'none' && s.activity === 'offline' ? (/not downloaded/i.test(s.text ?? '') ? 'Model not downloaded' : 'No model') : undefined);

/**
 * A person in the left panel. With `level`: "Name | Level", the software under it. With `inline` (a hire): "Name | Status"
 * (Available, Working, Asleep...), the software under it. A third line only when they are working (with `level`) or
 * muted; otherwise how they are is the dot's shape on their icon, and the tooltip.
 */
/**
 * What was just done to a linked PC from here, until it shows (pcId -> { kind: 'off' | 'update', at }): a PC takes a while
 * to go quiet after Shut down, and is quiet while an update restarts it, so its card said Asleep meanwhile. Now it says
 * Shutting down or Updating with a turning wheel, and the PCs are read again 12 and 25 s later.
 */
const pcJustDid = {};
/** How long each says so at most, if the PC never shows it (ms). */
const JUST_DID_MS = { off: 3 * 60_000, update: 10 * 60_000 };
function markPcDid(id, kind) {
  pcJustDid[id] = { kind, at: Date.now() };
  for (const ms of [12_000, 25_000]) setTimeout(() => (typeof refreshPcs === 'function' ? refreshPcs() : app.refreshPcs?.()), ms);
  if (typeof refreshPcs === 'function') refreshPcs();
}
/** The card's word for what was just done to `p` ('' once it shows: off and offline, or back on the new version). */
function pcDidWord(p) {
  const did = pcJustDid[p.id];
  if (!did) return '';
  const done = Date.now() - did.at > JUST_DID_MS[did.kind] || (did.kind === 'off' ? p.activity === 'offline' : !p.updating && !p.outdated && p.activity !== 'offline' && Date.now() - did.at > 20_000);
  if (done) {
    delete pcJustDid[p.id];
    return '';
  }
  return did.kind === 'off' ? 'Shutting down' : 'Updating';
}

/** A small padlock (an SVG, no colour of its own) for a PC its owner has locked out, with its words on hover. */
function lockMark(words) {
  const ns = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(ns, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: '13', height: '13', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'aria-hidden': 'true' })) s.setAttribute(k, v);
  for (const d of ['M6 11h12v10H6z', 'M8 11V8a4 4 0 0 1 8 0v3']) {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    s.append(p);
  }
  // Pressed, it opens the lockout card (adminpc.js openLockCard: Remove lock and Change time), not the PC's own page.
  // The top bar's "PC locked" chip opens the same card from the keyboard.
  const said = `${words}\nPress the padlock to remove the lock or change its time.`;
  return el('span', { class: 'rail-lock can-press', role: 'img', 'aria-label': said, title: said, onclick: e => {
    e.stopPropagation();
    e.preventDefault();
    app.openLockCard?.();
  } }, s);
}

/** The padlock's words: locked out by its owner, and until when (an older TOMLIN there does not say). */
function lockWords(p) {
  const until = p.awayUntil ? new Date(p.awayUntil) : null;
  if (!until || Number.isNaN(until.getTime())) return 'Locked out by its owner. No work goes there; that PC does not say until when (its TOMLIN is older).';
  const day = until.toDateString() === new Date().toDateString() ? '' : ` on ${until.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}`;
  return `Locked out by its owner until ${until.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${day}. No work goes there until then; it starts again by itself.`;
}

/** @param {{ key: string, name: any, avatar: any, sub?: any, level?: any, inline?: boolean, artist?: boolean, state?: any, stateText?: any, activity?: any, activityWord?: any, busy?: any, count?: any, active?: any, title?: string, onClick?: any, onEdit?: any, editTitle?: any, mutable?: boolean, flag?: any, updating?: any, lock?: string }} row */
function staffRow({ key, name, avatar, sub, level, inline = false, artist = false, state, stateText, activity, activityWord, busy, count, active, title, onClick, onEdit, editTitle, mutable = true, flag, updating, lock }) {
  // Muted (right-click the row, or Mute all): a bell with a line and "Muted until …", a grey dot in place of the number.
  const muted = mutable ? app.mutedBy?.([key]) : null;
  const bits = app.muteBits?.(muted, count) ?? { icon: null, count: count ? el('span', { class: 'rail-count', text: String(count) }) : null };
  const word = activity ? activityWord ?? ACTIVITY_WORD[activity] : busy ? 'Working' : STATE_WORD[state] ?? stateText;
  const mark = activity ? activityDot(activity) : dot(state);
  const b = el('button', { class: 'rail-row', type: 'button', 'data-key': key, title: `${title}\n${name}: ${sub}\n${busy ?? stateText}${muted ? `\nMuted ${muted.text}` : mutable ? '\nTo mute: right-click, or the … in the chat' : ''}`, 'aria-current': active ? 'true' : null },
    // An artist (a picture hire) on a tinted disc with a ring of that colour, so one is told from a chat hire at a glance.
    ((pic) => (artist && pic.classList.add('is-artist'), pic))(app.avatar ? app.avatar(key, avatar, mark) : el('span', { class: 'rail-avatar', 'aria-hidden': 'true' }, avatar, mark)),
    el('span', { class: 'rail-text' },
      // flag: a yellow (!) at the right of the name line, with its words (a linked PC behind this one).
      // updating: in its place a turning wheel while an update goes there (or comes here from it), with its words.
      updating ? el('span', { class: 'rail-name has-flag' }, el('span', { class: 'rail-name-text', text: name }), el('span', { class: 'net-spin rail-spin', role: 'img', 'aria-label': updating, title: updating }))
      : flag ? el('span', { class: 'rail-name has-flag' }, el('span', { class: 'rail-name-text', text: name }), lock ? lockMark(lock) : null, el('span', { class: 'rail-flag', role: 'img', 'aria-label': flag, title: flag, text: '!' }))
        : el('span', { class: 'rail-name' }, name, lock ? lockMark(lock) : null, inline ? el('span', { class: `rail-level rail-now ${activity ? `a-${activity}` : `s-${busy ? 'on' : state}`}`, text: ` | ${busy ? 'Working' : word}` }) : level ? el('span', { class: 'rail-level', text: ` | ${level}` }) : null),
      el('span', { class: 'rail-sub', text: sub }),
      (level || inline) && (inline || !busy) && !muted ? null : inline ? el('span', { class: 'rail-state', text: app.mutedWords?.(muted) ?? '' }) : el('span', { class: `rail-state ${activity ? `a-${activity}` : `s-${busy ? 'on' : state}`}`, text: [busy && level ? 'Working' : word, app.mutedWords?.(muted)].filter(Boolean).join(' · ') })),
    bits.icon, bits.count);
  b.addEventListener('click', onClick);
  if (!onEdit) return el('li', {}, b);
  const edit = el('button', { class: 'rail-edit', type: 'button', title: editTitle ?? `Edit ${name}: role, level, model`, 'aria-label': `Edit ${name}` }, app.pencilIcon?.());
  edit.addEventListener('click', onEdit);
  return el('li', { class: 'rail-staff-item' }, b, edit);
}

// ---- Guest: other people's networks this PC uses with a guest pass, and the staff who chat on them ----

// A guest network lends models, nothing else: its PCs are not shown, only one staff member for each model it shares
// (made when it is connected, named after the model) and their chats. The links themselves are kept like any other
// linked PC's (src/jobrun/linking.ts, role 'guest').
const guestUi = { choices: /** @type {any[] | null} */ (null), staff: /** @type {any[]} */ ([]), asking: false, at: 0, formOpen: false, adding: new Set(), said: '', form: /** @type {HTMLFormElement | null} */ (null), back: /** @type {HTMLElement | null} */ (null), asks: /** @type {Map<string, HTMLElement>} */ (new Map()), sig: '' };
$('#rail-guest-fold').open = store('guest-open') === '1';
$('#rail-guest-fold').addEventListener('toggle', e => {
  store('guest-open', /** @type {HTMLDetailsElement} */ (e.target).open ? '1' : '0');
  if (/** @type {HTMLDetailsElement} */ (e.target).open) void guestModels(true);
});
/** The models each guest network lets this PC use, and who works on which (Hire staff's own lists), asked again after 30 seconds or when forced. */
async function guestModels(force = false) {
  if (guestUi.asking || (!force && Date.now() - guestUi.at < 30000)) return;
  guestUi.asking = true;
  try {
    const j = await api('/api/staff');
    guestUi.choices = j.hireChoices?.chat ?? [];
    guestUi.staff = j.staff ?? [];
    guestUi.at = Date.now();
  } catch {
    // Kept as last read.
  } finally {
    guestUi.asking = false;
  }
  drawRail();
}
/** The models a guest network shares that nobody here works on yet. */
const guestMissing = pc => (guestUi.choices ?? []).filter(c => String(c.id).startsWith(`remote:${pc}:`) && c.ok !== false && !guestUi.staff.some(s => s.model === c.id || s.fallback === c.id));
/** A guest staff member's name: the model's own (Hire staff's label says where it runs too; a guest never sees the PCs). */
const guestName = c => String(c.name ?? 'Guest').split(' on "')[0].replace(/\.gguf$/i, '').trim().slice(0, 40) || 'Guest';
/** One staff member for each of its models nobody works on yet, named after the model. */
async function guestHire(pc) {
  if (guestUi.adding.has(pc)) return;
  guestUi.adding.add(pc);
  drawRail();
  try {
    await guestModels(true);
    // A link just made may take a few seconds to say what it shares.
    for (let i = 0; i < 4 && !(guestUi.choices ?? []).some(c => String(c.id).startsWith(`remote:${pc}:`)); i++) {
      await new Promise(r => setTimeout(r, 3000));
      await guestModels(true);
    }
    for (const c of guestMissing(pc)) await api('/api/staff', { action: 'hire', name: guestName(c), role: 'default', level: 'default', model: c.id });
    guestUi.said = '';
  } catch (err) {
    guestUi.said = err.message;
  } finally {
    guestUi.adding.delete(pc);
  }
  await app.refreshHome?.();
  await guestModels(true);
}
/** The Guest fold: each guest network (state, Disconnect), its staff, then the boxes to connect to another. */
function drawGuest(d, counts, inChat, marked) {
  const nets = (homeUi.pcs ?? []).filter(p => p.guest);
  const box = $('#rail-guest');
  // Drawn again only when something in it changed: the left panel is drawn every few seconds, and a row rebuilt under
  // the pointer loses the press.
  const sig = JSON.stringify([nets.map(g => [g.id, g.name, g.activity, g.expires, g.passEnded]), d.staff.filter(s => nets.some(g => g.id === (s.pcId ?? ''))).map(s => [s.id, s.name, s.modelName, s.state, s.text, s.busy, s.speed, counts[s.id], inChat && marked(`staff:${s.id}`, s.active), app.mutedBy?.([`staff:${s.id}`]) ?? null]),
    guestUi.choices && nets.map(g => guestMissing(g.id).length), [...guestUi.adding], guestUi.said, guestUi.formOpen]);
  if (sig === guestUi.sig && box.childElementCount) return;
  $('#rail-guest-title').textContent = nets.length ? `Guest (${nets.length})` : 'Guest';
  if ($('#rail-guest-fold').open && (guestUi.choices === null || Date.now() - guestUi.at > 30000)) void guestModels();
  const parts = [];
  for (const g of nets) {
    const until = g.expires ? `, until ${new Date(g.expires).toLocaleDateString([], { day: 'numeric', month: 'short' })}` : '';
    const state = g.passEnded ? 'The pass ended' : g.activity === 'offline' ? 'Not connected now' : `Connected${until}`;
    // Its question box is kept between draws, so a Disconnect being asked is never wiped by the next one.
    const ask = guestUi.asks.get(g.id) ?? el('div', { class: 'ask-box', hidden: true });
    guestUi.asks.set(g.id, ask);
    const off = el('button', { class: 'link', type: 'button', text: 'Disconnect', title: `Stops using "${g.name}". Its staff are kept and work again when you connect with a guest pass.`, onclick: async () => {
      if (!(await askHere(ask, `Disconnect from "${g.name}"? Its staff are kept, without a model, and work again when you connect with a new guest pass from its owner.`, 'Disconnect', 'Stay connected'))) return;
      try {
        const said = await api('/api/remotes', { action: 'remove', id: g.id });
        if (said?.note) guestUi.said = said.note;
      } catch (err) {
        guestUi.said = err.message;
      }
      await app.refreshPcs?.();
    } });
    parts.push(el('div', { class: 'rail-guest-net' }, el('strong', { text: pcName(g.id, g.name) }), el('span', { class: 'hint', text: state }), off), ask);
    const rows = d.staff.filter(s => (s.pcId ?? '') === g.id).map(s => staffRow({
      key: `staff:${s.id}`, name: s.name, avatar: initials(s.name), inline: true, sub: s.modelName || 'no model given', state: s.state, stateText: s.text, activity: staffActivity(s), activityWord: staffWord(s),
      busy: s.busy ? `Working: ${s.busy}` : null, count: counts[s.id], active: inChat && marked(`staff:${s.id}`, s.active),
      title: `Chats on "${g.name}" (guest)${tokSub(s.speed)}. Press: a new chat, or one of their recent chats`,
      onClick: () => (app.openPerson ? app.openPerson(s.who ?? `staff:${s.id}`, s.name) : talkTo(s)), onEdit: () => app.editStaff?.(s.id),
    }));
    const missing = guestUi.choices ? guestMissing(g.id) : [];
    if (missing.length) rows.push(el('li', { class: 'rail-empty' }, el('button', { class: 'link', type: 'button', disabled: guestUi.adding.has(g.id), text: guestUi.adding.has(g.id) ? 'Adding staff…' : `Add staff for its ${missing.length} model${missing.length > 1 ? 's' : ''}`, title: missing.map(c => c.name).join(', '), onclick: () => void guestHire(g.id) })));
    if (!rows.length) rows.push(el('li', { class: 'rail-empty' }, el('span', { class: 'hint', text: g.passEnded ? 'Ask its owner for a new guest pass.' : guestUi.choices === null ? 'Reading what it shares…' : 'It shares no chat models with this PC now.' })));
    parts.push(el('ul', { class: 'rail-list', 'aria-label': `Staff on ${g.name}` }, ...rows));
  }
  // What the last connect or staff step said (a link made, or why not), until the next one.
  if (guestUi.said) parts.push(el('p', { class: 'rail-guest-say hint', role: 'status', text: guestUi.said }));
  // Connect: find their guest network, then the code. With no guest network yet the boxes are open.
  const open = !nets.length || guestUi.formOpen;
  if (!open) parts.push(el('button', { class: 'link rail-see-all', type: 'button', text: 'Connect to another', onclick: () => { guestUi.formOpen = true; drawRail(); } }));
  else parts.push(guestForm(nets.length > 0));
  // Typing in the boxes is never cut off by a redraw: moving the form would take the focus away, so the fold is left
  // as it is while something in the form has the focus (it is drawn again on the next change).
  if (guestUi.form?.contains(document.activeElement) || [...guestUi.asks.values()].some(a => !a.hidden && box.contains(a))) return;
  guestUi.sig = sig;
  box.replaceChildren(...parts);
}

/**
 * The guest networks a scan found (src/jobrun/linking.ts scan: each PC says the hosts it takes guests for, `guests`):
 * one per host, with its PCs not linked here yet, named after the host when the host answered too. Biggest first.
 */
function guestGroups(found) {
  const by = new Map();
  for (const f of found ?? []) {
    for (const net of f.guests ?? []) {
      const g = by.get(net) ?? { net, host: '', pcs: [] };
      if (f.self === net) g.host = f.name;
      if (!f.linked) g.pcs.push(f);
      by.set(net, g);
    }
  }
  return [...by.values()].filter(g => g.pcs.length).sort((a, b) => b.pcs.length - a.pcs.length);
}
/** "Guest network of "Office": 3 PCs (Office, Desk, Server)". */
const guestGroupWords = g => `${g.host ? `Guest network of "${g.host}"` : 'A guest network'}: ${g.pcs.length} PC${g.pcs.length === 1 ? '' : 's'} (${g.pcs.map(p => p.name).join(', ')})`;

/**
 * The connect boxes: made once and kept between draws, so what is typed and what it says are never lost to the left
 * panel being drawn again. Cancel shows only when there is a guest network already. Find guest networks scans this
 * network for PCs that take guests; the code is then typed once and every PC of that network it is for is linked (a
 * PC the pass is not for stays out). An address can still be typed, folded, for a PC the scan cannot reach.
 */
function guestForm(cancel) {
  if (!guestUi.form) {
    const code = el('input', { id: 'rail-guest-code', type: 'text', maxlength: '9', placeholder: 'ABCD-EFGH', autocomplete: 'off', 'aria-label': 'Guest pass code' });
    const addr = el('input', { id: 'rail-guest-addr', type: 'text', placeholder: '192.168.1.20:8741', autocomplete: 'off', 'aria-label': 'Its address' });
    const say = el('p', { class: 'rail-guest-say hint', role: 'status' });
    const nets = el('div', { class: 'rail-guest-nets' });
    const go = el('button', { class: 'btn primary', type: 'submit', text: 'Connect' });
    const back = el('button', { class: 'btn quiet', type: 'button', text: 'Cancel', onclick: () => { guestUi.formOpen = false; say.textContent = ''; drawRail(); } });
    const typed = el('details', { class: 'rail-guest-typed' }, el('summary', { text: 'Not found? Type its address' }), addr);
    /** @type {any} */
    let picked = null;
    const pick = g => {
      picked = g;
      for (const r of /** @type {NodeListOf<HTMLInputElement>} */ (nets.querySelectorAll('input[type=radio]'))) r.checked = r.value === g.net;
    };
    const find = el('button', { class: 'btn', type: 'button', text: 'Find guest networks', onclick: async () => {
      find.disabled = true;
      picked = null;
      nets.replaceChildren();
      say.textContent = 'Looking for guest networks on this network…';
      try {
        const groups = guestGroups((await api('/api/remotes', { action: 'scan' })).found);
        if (!groups.length) say.textContent = 'No guest network answered here. Check that this PC is on their network (their Wi-Fi), that their PCs are on, then press Find guest networks again; or type an address below.';
        else {
          say.textContent = groups.length === 1 ? 'Guest network found: type the code you were given.' : `${groups.length} guest networks found: pick yours, then type the code you were given.`;
          nets.replaceChildren(...groups.map(g => groups.length === 1
            ? el('p', { class: 'rail-guest-net', text: guestGroupWords(g) })
            : el('label', { class: 'rail-guest-net' }, el('input', { type: 'radio', name: 'rail-guest-net', value: g.net, onchange: () => pick(g) }), ` ${guestGroupWords(g)}`)));
          pick(groups[0]);
          code.focus();
        }
      } catch (err) {
        say.textContent = err.message;
      }
      find.disabled = false;
    } });
    guestUi.form = el('form', { class: 'rail-guest-form', onsubmit: async e => {
      e.preventDefault();
      const url = addr.value.trim();
      const pass = code.value.trim();
      if (!pass) return void (say.textContent = 'Type the guest pass code you were given.');
      if (!url && !picked) return void (say.textContent = 'Press Find guest networks first (or type an address).');
      go.disabled = true;
      /** @type {string[]} */
      let ids = [];
      if (url) {
        // An address typed: that one PC, as before.
        const full = /^https?:\/\//.test(url) ? url : `http://${url}`;
        const ok = await app.linkPc?.(full, pass, '', say, null, false, true);
        if (ok) ids = typeof ok === 'string' ? [ok] : [];
        else return void (go.disabled = false);
        // The link's own next steps (name the PC, Get started - add staff) are not for a guest network: its staff are made here.
        while (say.nextSibling) say.nextSibling.remove();
      } else {
        say.textContent = `Connecting to ${picked.pcs.length} PC${picked.pcs.length === 1 ? '' : 's'}…`;
        try {
          const r = await api('/api/remotes', { action: 'guest-join', code: pass, urls: picked.pcs.map(p => p.url) });
          ids = r.joined.map(x => x.id);
          const out = r.refused?.length ? ` ${r.refused.length} did not take this code: the pass is not for ${r.refused.length === 1 ? 'it' : 'them'}, or ${r.refused.length === 1 ? 'it is' : 'they are'} off.` : '';
          say.textContent = `Linked as a guest to ${r.joined.map(x => `"${x.name}"`).join(', ')}. You can use the models its host picked for you; its owner can see what runs there.${out}`;
        } catch (err) {
          say.textContent = err.message;
          return void (go.disabled = false);
        }
      }
      go.disabled = false;
      guestUi.said = say.textContent;
      say.textContent = '';
      guestUi.formOpen = false;
      addr.value = code.value = '';
      picked = null;
      nets.replaceChildren();
      typed.open = false;
      /** @type {HTMLElement | null} */ (document.activeElement)?.blur();
      await app.refreshPcs?.();
      // One staff member for each model each PC shares, so its chats are ready.
      for (const id of ids) await guestHire(id);
    } },
      el('span', { class: 'hint', text: 'Someone gave you a guest pass: find their guest network, then type the code.' }),
      find, nets, code, typed, el('div', { class: 'row' }, go, back), say);
    guestUi.back = back;
  }
  if (guestUi.back) guestUi.back.hidden = !cancel;
  return guestUi.form;
}

/** The left panel and the network map drawn again (a PC's name changed: public/faces.js). */
app.redrawPcs = () => drawRail();

function drawRail() {
  // A hire being dragged: the left panel is not drawn again under the pointer (that drops them); drawn when the drag ends.
  if (homeUi.dragging) return void (homeUi.railLater = true);
  app.drawNetMap?.();
  const d = homeUi.data;
  const onHome = homeUi.view === 'home';
  for (const b of [$('#rail-home'), $('#rail-home-row')]) {
    if (onHome) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  if (!d) return;
  const n = d.waiting.length;
  // A muted job or person's item still waits on Home, without a number; failed tests still count while "stuck still tells me" is on.
  const loud = d.waiting.filter(x => (x.kind === 'tests' && app.stuckTells?.()) || !app.mutedBy?.([`room:${x.job}`, x.staffId ? `staff:${x.staffId}` : null])).length;
  // Only a number on the logo: when all of it is muted there is no grey dot (it read as a stray mark on the logo); the
  // logo's tooltip still says how many are waiting and muted.
  $('#rail-count').hidden = !loud;
  $('#rail-count').classList.remove('is-muted');
  $('#rail-count').textContent = loud ? String(loud) : '';
  $('#rail-home').title = `Home: ${n ? `${n} to review${n > loud ? ` (${n - loud} muted)` : ''}` : d.working ? 'work in progress' : 'nothing waiting'}`;
  $('#rail-count').setAttribute('aria-label', n > loud ? `${n} to review, ${n - loud} muted` : `${n} to review`);
  // The Home row says the same as the logo's number, in words.
  $('#rail-home-count').hidden = !loud;
  $('#rail-home-count').classList.remove('is-muted');
  $('#rail-home-count').textContent = loud ? String(loud) : '';
  $('#rail-home-count').setAttribute('aria-label', /** @type {string} */ ($('#rail-count').getAttribute('aria-label')));
  // The Waiting for you panel's own number: a folded panel still says something is waiting.
  // No grey dot here when all of it is muted: on the strip it read as a button, and pressing it folded the panel.
  $('#home-waiting-count').hidden = !loud;
  $('#home-waiting-count').textContent = loud ? String(loud) : '';
  $('#home-waiting-count').setAttribute('aria-label', /** @type {string} */ ($('#rail-count').getAttribute('aria-label')));
  // What the number says when held under the pointer (muted ones counted in words, never as a dot).
  const dotSays = n > loud ? `${n} in Urgent${loud ? `, ${n - loud} of them muted` : ', all muted: their people or jobs are muted, so no number shows'}` : `${n} in Urgent`;
  for (const id of ['#rail-count', '#rail-home-count', '#home-waiting-count']) $(id).title = dotSays;
  $('#home-waiting-count').title = `${loud} in Urgent${n > loud ? ` (${n - loud} more muted)` : ''}`;
  $('#rail-home-sub').textContent = n ? `${n} waiting for you${n > loud ? ` (${n - loud} muted)` : ''}` : d.working ? 'Work in progress' : 'Nothing waiting';
  // The Home row is gone from the left panel (the logo is Home): what it said is in the logo's tooltip.
  $('#rail-home').title = `Home: ${$('#rail-home-sub').textContent.toLowerCase()}, and the jobs`;
  const inChat = homeUi.view === 'chat';
  // Marked: the person in the chat on screen in this window (the server's "who" is whichever window chose last).
  const onScreen = String(chatUi.open?.who ?? '');
  const marked = (key, server) => (onScreen ? onScreen === key : server);
  const counts = {};
  for (const x of d.waiting) if (x.staffId) counts[x.staffId] = (counts[x.staffId] ?? 0) + 1;
  const m = d.manager;
  const mp = chatUi.people.find(p => p.who === 'manager');
  // The host is not one of the staff: its own row, above the Staff list (which may be folded). Off for now: no row.
  $('#rail-host').hidden = !m;
  if (m) keepFocus($('#rail-host'), [staffRow({
    key: 'manager', name: mp?.name ?? 'The host', avatar: mp?.avatar ?? 'H', sub: `Host · ${m.modelName || 'no model picked'}${tokSub(m.speed)}`, state: m.state, stateText: m.text,
    active: inChat && marked('manager', m.active), title: `Talk to ${app.inSentence?.(mp?.name ?? 'The host') ?? 'the host'}: this PC's own assistant, not one of the staff`, onClick: () => talkTo('manager'),
    onEdit: () => app.editHost?.(), editTitle: `Edit ${mp?.name ?? 'the host'}: its model and name`,
  })]);
  const rows = [];
  const showing = $('#panes').dataset.show;
  // Staff on a guest network are listed under Guest (drawGuest), not here, and its PC is not drawn as a desk.
  const guestPcs = new Set((homeUi.pcs ?? []).filter(p => p.guest).map(p => p.id));
  for (const s of d.staff) {
    if (guestPcs.has(s.pcId ?? '')) continue;
    const li = staffRow({
      key: `staff:${s.id}`, name: s.name, avatar: initials(s.name), inline: true, artist: s.kind === 'image', sub: s.modelName || 'no model given', state: s.state, stateText: s.text, activity: staffActivity(s), activityWord: staffWord(s),
      busy: s.busy ? `Working: ${s.busy}` : null, count: counts[s.id], active: inChat && (s.kind === 'image' ? s.active && showing === 'image' : marked(`staff:${s.id}`, s.active)),
      title: `${s.role}${s.pc ? ` on ${s.pc}` : ''}${tokSub(s.speed)}. Press: a new chat, or one of their recent chats`,
      onClick: () => (app.openPerson ? app.openPerson(s.who ?? `staff:${s.id}`, s.name) : talkTo(s)), onEdit: () => app.editStaff?.(s.id),
    });
    deskDrag(li, s);
    staffReorder(li, s);
    rows.push(li);
  }
  // The top five, then "Show all": the list opens to everyone, and "Show top 5" folds it back (kept for next time).
  const all = store('rail-staff-all') === '1';
  if (rows.length > STAFF_TOP) {
    const more = rows.length - STAFF_TOP;
    if (!all) rows.length = STAFF_TOP;
    rows.push(el('li', { class: 'rail-staff-more' }, el('button', { class: 'link rail-see-all', type: 'button', 'data-key': 'rail-staff-all', 'aria-expanded': String(all),
      text: all ? `Show top ${STAFF_TOP}` : `Show all (${more} more)`, onclick: () => {
        store('rail-staff-all', all ? '0' : '1');
        drawRail();
        $('#rail-staff [data-key="rail-staff-all"]')?.focus();
      } })));
  }
  if (!rows.length) rows.push(el('li', { class: 'rail-empty' }, themeWords.put(el('span', { class: 'hint' }), 'nobody-hired', 'Nobody hired yet.'), el('button', { class: 'btn primary rail-hire', type: 'button', text: 'Hire staff', onclick: () => app.openHire() })));
  const ownStaff = d.staff.filter(s => !guestPcs.has(s.pcId ?? '')).length;
  $('#rail-staff-title').textContent = ownStaff ? `Staff (${ownStaff})` : 'Staff';
  keepFocus($('#rail-staff'), rows);
  drawGuest(d, counts, inChat, marked);
  app.drawChats?.();
  // The hardware: this PC, then each linked PC, each a desk with the staff who work on it sitting on top (their icon,
  // with the same dot). A hire is dragged onto another PC to move them there. Under each PC's name: what it can hold
  // (RAM, and the graphics card's own memory), then what it has loaded; a PC that is off shows the numbers it gave last.
  const hw = app.status?.hardware;
  // A yellow (!) when a PC's RAM is nearly full now (95% in use or more, src/calc.ts RAM_FULL): a model may not load there.
  const fullWords = (used, total, where) => (used && total && used / total >= 0.95
    ? `Memory nearly full: ${(used / 2 ** 30).toFixed(1)} of ${(total / 2 ** 30).toFixed(1)} GB of RAM in use (${Math.round((used / total) * 100)}%). A model may not load ${where} now: unload one, or close other programs there.`
    : '');
  const mineFull = hw ? fullWords(hw.ram.used, hw.ram.total, 'on this PC') : '';
  // A linked PC runs a newer TOMLIN than this one: the yellow (!) is on My PC's card (this PC is the one behind), says so
  // plainly, and pressing it offers to update this PC from that PC over the home network (nodes.js pullWithAsk, the same
  // ask and run as that PC's window's Update this PC from it). A pull under way: pressing shows how it goes.
  const pulling = homeUi.pcs.find(p => p.updating?.kind === 'pull');
  const ahead = pulling ? null : homeUi.pcs.find(p => p.newer && !p.newer.other && !p.guest && p.activity !== 'offline') ?? homeUi.pcs.find(p => p.newer && !p.guest && p.activity !== 'offline') ?? null;
  const aheadName = ahead ? pcName(ahead.id, ahead.name || 'A linked PC') : '';
  const mineBehind = ahead ? (ahead.newer.other
    ? `TOMLIN ${ahead.newer.version} on "${aheadName}" has different files from this PC's. Press to update this PC from it over the network.`
    : `This PC runs TOMLIN ${ahead.newer.mine}, and ${ahead.newer.version} is on your network ("${aheadName}"). Press to update this PC from it over the network.`) : '';
  const mineFlag = [mineBehind, mineFull].filter(Boolean).join('\n');
  const pullAhead = async () => {
    // That PC's window first: the question (and a fault) are said inside the open window (nodes.js pullAskBox), and
    // its Update this PC from it button is there for a second try.
    app.openPc?.(ahead.id);
    if (typeof pullWithAsk !== 'function') return;
    try {
      const r = await pullWithAsk({ id: ahead.id, name: aheadName, version: ahead.newer.version, build: ahead.newer.build ?? '' });
      if (r?.transfer) app.openUpdate?.(r.transfer);
    } catch {
      // Why it cannot, and the button again, are in that PC's window.
      app.openPc?.(ahead.id);
    }
  };
  const desks = [{ id: '', row: staffRow({
    key: 'pc:mine', name: pcName('here', 'My PC'), avatar: 'PC', sub: [hw ? memWords(hw.ram.total, hw.gpu && !hw.gpu.shared ? hw.gpu.total : 0) : 'This PC', pcMake('here')].filter(Boolean).join(' · '), state: 'on', stateText: 'This PC', activity: 'available',
    title: `${mineFlag ? `${mineFlag}
` : ''}My PC: its uptime, total tokens and what its work cost`, onClick: () => (pulling ? app.showUpdate?.(pulling.updating.id) : ahead ? void pullAhead() : app.openPc?.('here')), mutable: false, flag: mineFlag || undefined,
  }) }];
  // Two linked PCs with one name (two machines both called "Worker PC") read as one PC that is both off and on:
  // those cards start their second line with the computer's own name, else their address (pcTwinWords).
  const twinWords = pcTwinWords();
  for (const p of homeUi.pcs) {
    if (p.guest) continue;
    if (p.ram) homeUi.pcMem[p.id] = { ram: p.ram, vram: p.vram };
    // The off system of a box whose other system answers now: "Z820 (other system)", as every page says it (app.pcLabel).
    // As every page says it (app.pcLabel, without the telling words: the card's second line has them), in its tip and
    // marks too: not the name it gave itself. The off system of a box: "Z820 (other system)".
    const name = twinIdOf(p, homeUi.pcs) ? app.pcLabel(p.id) : pcName(p.id, p.name || 'A linked PC');
    const at = twinWords[p.id] ?? '';
    // Answering with nothing loaded: still free for work (the green dot), but the word says it is asleep.
    const asleep = p.activity === 'available' && p.state === 'asleep' && !p.backupsOnly;
    // Behind this PC: the yellow (!) on its card; its window (press the card) has Update it. Ahead of it: no mark here,
    // the (!) is on My PC's card (this PC is the one behind) with the offer to update from it; its window still has
    // Update this PC from it.
    const old = p.outdated ? (p.outdated.other ? `Runs ${p.outdated.version} but different files from this PC: press to update "${name}"` : `This PC runs ${p.outdated.mine}; "${name}" runs ${p.outdated.version}: press to update "${name}"`)
      : '';
    const full = p.activity !== 'offline' ? fullWords(p.ramUsed, p.ram, `on "${name}"`) : '';
    // An update going there now (or this PC taking one from it): a turning wheel, not the yellow (!), and pressing the
    // card opens the update's steps again (they run on the server, so its window may have been closed).
    const upd = p.updating ? (p.updating.kind === 'pull' ? `Updating this PC to ${p.updating.what} from "${name}": press to see how it goes` : `Updating "${name}" to ${p.updating.what}: press to see how it goes`) : '';
    const flag = [upd ? '' : old, full].filter(Boolean).join('\n');
    const mem = homeUi.pcMem[p.id];
    // A "Backups only" PC: no staff work there, so its card says what it keeps instead of what it has loaded.
    const sub = p.backupsOnly ? [at, mem ? memWords(mem.ram, mem.vram) : '', pcMake(p.id), 'Backups only', p.disk ? diskWords(p.disk) : '']
      : [at, mem ? memWords(mem.ram, mem.vram) : '', pcMake(p.id), p.model, p.speed?.expect ? app.speedWords(p.speed.expect, true) : '', p.picture ? `draws with ${p.picture}` : ''];
    // In the cluster while it is on: held for big models, greyed out, no staff go there (the Cluster card has the switch).
    const held = p.heldByCluster === true;
    // Just shut down or updated from here: says so with a turning wheel until it shows (pcDidWord).
    // An update going there now: the card's word is Updating, ahead of Asleep and the rest.
    const did = (p.updating ? 'Updating' : '') || pcDidWord(p);
    // The word its card shows under its name (Available, Asleep, Offline...), for the person page of someone on it.
    const word = did || (held && p.activity !== 'offline' ? 'In the cluster' : p.word ?? (asleep ? 'Asleep' : ACTIVITY_WORD[p.activity] ?? ''));
    desks.push({ id: p.id, name: at ? `${name} (${at})` : name, pc: name, word, activity: asleep ? 'asleep' : p.activity, backupsOnly: p.backupsOnly, held, row: staffRow({
      key: `pc:${p.id}`, name, avatar: 'PC', sub: sub.filter(Boolean).join(' · ') || p.url, state: p.state, stateText: held && p.activity !== 'offline' ? 'In the cluster: held for big models, no staff' : p.backupsOnly && p.activity !== 'offline' ? 'Backups only: keeps backups, no staff' : p.text, activity: p.activity, activityWord: did || (held && p.activity !== 'offline' ? 'In the cluster' : p.word ?? (asleep ? 'Asleep' : undefined)),
      title: upd ? `${[upd, full].filter(Boolean).join('\n')}
${name} at ${p.url}` : `${flag ? `${flag}
` : ''}${name} at ${p.url}: its uptime, total tokens and what its work cost`, onClick: () => (p.updating ? app.showUpdate?.(p.updating.id) : app.openPc?.(p.id)), mutable: false, flag: flag || undefined, updating: upd || (did ? `${did}: "${name}"` : undefined),
      // Locked out by its owner ("I need to use this PC"): a padlock beside its name, the end time on hover.
      lock: p.activity === 'owner' ? lockWords(p) : undefined,
    }) });
  }
  const card = x => {
    const on = d.staff.filter(s => (s.pcId ?? '') === x.id);
    const li = el('li', { class: `pc-card${x.held ? ' pc-held' : ''}`, 'data-pc': x.id, 'data-activity': x.activity ?? 'available', ...(x.backupsOnly ? { 'data-backups': '1' } : {}), ...(x.held ? { 'data-held': '1' } : {}) },
      on.length ? el('div', { class: 'pc-desk', role: 'group', 'aria-label': `Working on ${x.name ?? 'this PC'}` }, ...on.map(s => {
        const a = staffActivity(s);
        const b = el('button', { class: 'desk-face', type: 'button', title: `${s.name} (${s.role}): ${staffWord(s) ?? ACTIVITY_WORD[a] ?? ''}. Drag onto another PC to move them`, 'aria-label': `${s.name}, ${staffWord(s) ?? ACTIVITY_WORD[a] ?? ''}` },
          app.avatar ? app.avatar(`staff:${s.id}`, initials(s.name), activityDot(a)) : el('span', { class: 'rail-avatar' }, initials(s.name), activityDot(a)));
        // Their page in the middle panel (chats.js): nothing loads or starts until a chat is picked or New chat is
        // pressed. A drag onto another PC moves them; the click a browser may send after the drag is not a press.
        b.addEventListener('click', () => {
          if (Date.now() - (homeUi.dragEnd ?? 0) < 400) return;
          if (!app.openPersonPage) return talkTo(s);
          app.openPersonPage(s.who ?? `staff:${s.id}`, s.name, {
            role: s.role, pc: x.pc ?? pcName('here', 'My PC'), pcId: x.id, word: x.word ?? ACTIVITY_WORD.available, activity: x.activity ?? 'available', model: s.modelName || '',
          });
        });
        deskDrag(b, s);
        return b;
      })) : null,
      ...x.row.childNodes);
    deskDrop(li, x);
    return li;
  };
  $('#rail-pcs-box').hidden = false;
  const clusterCard = drawClusterCard();
  $('#rail-cluster').hidden = !clusterCard;
  keepFocus($('#rail-cluster'), clusterCard ? [clusterCard] : []);
  keepFocus($('#rail-mypc'), [card(desks[0])]);
  $('#rail-pcs-head').hidden = desks.length < 2;
  // Manage network at the right of the PCs heading, shown with no linked PC too: Add my new sticks and the look for new
  // PCs are there, as well as Update all, Scan for hardware changes and Shut down all (manage.js). A yellow ! when some
  // linked PCs are behind this one (how many: on hover).
  const behind = homeUi.pcs.filter(p => p.outdated && !p.updating && p.activity !== 'offline').length;
  const railFast = $('#rail-fast-update');
  railFast.onclick = () => app.openManage?.();
  const toUpdate = `${behind} linked PC${behind === 1 ? '' : 's'} to update`;
  railFast.replaceChildren('Manage network', ...(behind ? [el('span', { class: 'rail-flag', role: 'img', 'aria-label': toUpdate, title: toUpdate, text: '!' })] : []));
  // Offline PCs go to the bottom of the list; the others keep their order (a stable sort).
  keepFocus($('#rail-pcs'), desks.slice(1).sort((a, b) => Number(a.activity === 'offline') - Number(b.activity === 'offline')).map(card));
  // The office in Staff overview (office.js): the same desks and staff; in a chat it follows the person talked to.
  app.office?.update({
    staff: d.staff,
    desks: desks.map(x => ({ key: x.id, name: x.name ?? pcName('here', 'My PC'), activity: x.activity ?? 'available' })),
    // The person the chat is with: the open chat's, or (a new chat, no message yet) the one picked. A picture hire is
    // always "active" as the one who draws, so that alone is not followed.
    follow: inChat ? app.chatPersonId() : null,
  });
  drawStaffOverview(counts);
  app.drawMuteBar?.();
}

/**
 * The cluster entry above My PC (2.0.96): a saved set of linked PCs with one on/off switch, so a combination such as two HP 800s
 * and a Z820 is switched on quickly and off again without being built each time. On, its PCs are greyed out in the list below
 * and held for models too big for this PC. Null (no card) with no linked PC and no saved set.
 */
function drawClusterCard() {
  const cl = homeUi.cluster ?? { on: false, members: [] };
  const linked = homeUi.pcs ?? [];
  if (!linked.length && !cl.members.length) return null;
  const members = cl.members.map(id => linked.find(p => p.id === id)).filter(Boolean);
  const ram = members.reduce((n, p) => n + (homeUi.pcMem?.[p.id]?.ram ?? p.ram ?? 0), 0);
  const names = members.map(p => app.pcLabel(p.id));
  const sub = members.length ? `${cl.out ? 'This PC connects to it · ' : ''}${names.join(' + ')}${ram ? ` · ${Math.round(ram / 2 ** 30)} GB RAM` : ''}` : 'No PCs picked yet: press to pick them';
  // A member that cannot lend now is said by name, with why (not answering, no permission there, no Max mode): a load leaves it out.
  const flag = cl.on && cl.gaps?.length ? cl.gaps.join('\n') : '';
  const li = staffRow({
    key: 'cluster', name: cl.on ? 'Cluster is on' : members.length ? 'Cluster is off' : 'Cluster', avatar: 'CL', sub, state: cl.on ? 'on' : 'off', stateText: cl.on ? (cl.out ? `On: "${cl.loaderName ?? 'a node'}" loads the model, this PC sends the chat` : `On: ${members.length} PC${members.length === 1 ? '' : 's'} held for big models`) : members.length ? 'Off: the PCs work as usual' : 'Not set up',
    activity: cl.on ? 'available' : 'offline', activityWord: cl.on ? 'On' : 'Off',
    title: `${flag ? `${flag}\n` : ''}Cluster: PCs saved together to borrow for models too big for this PC. Press to pick the PCs; the switch turns it on or off`, onClick: () => app.openCluster?.(), mutable: false, flag: flag || undefined,
  });
  li.classList.add('rail-staff-item', 'rail-cluster-item');
  const box = el('input', { type: 'checkbox', role: 'switch', checked: cl.on === true, disabled: !members.length, 'data-key': 'cluster-switch', 'aria-label': `Cluster ${cl.on ? 'on' : 'off'}`, title: members.length ? 'Switch the cluster on or off' : 'Pick the PCs for it first', onchange: async e => {
    const on = e.target.checked;
    e.target.disabled = true;
    // Refused or left alone: the switch goes back to what the server holds (the page is not redrawn when nothing changed).
    if (!(await changeCluster({ on }, barBox()))) e.target.checked = !on;
    e.target.disabled = false;
  } });
  li.append(el('label', { class: 'set-sw rail-sw' }, box, el('i', { 'aria-hidden': 'true' })));
  return li;
}

/** Rebuild the cluster's members and/or switch it; asks first when staff work on a PC it would hold. `box`: where the question shows. */
async function changeCluster(change, box) {
  const go = confirm => api('/api/remotes', { action: 'cluster', ...change, ...(confirm ? { confirm: true } : {}) });
  let ok = false;
  let note = '';
  try {
    note = (await go(false)).note ?? '';
    ok = true;
  } catch (err) {
    if (err.data?.needConfirm) {
      if (await askHere(box, err.message, 'Switch it on', 'Leave it as it is', false)) {
        try {
          note = (await go(true)).note ?? '';
          ok = true;
        } catch (x) {
          sayHere(box, x.message);
        }
      }
    } else {
      sayHere(box, `The cluster was not changed: ${err.message}`);
    }
  }
  await Promise.all([refreshPcs(), refreshOthers()]);
  if (note) sayHere(box, note);
  return ok;
}

/**
 * The Cluster page's "Model host" (src/cluster/modelhost.ts, /api/cluster/model-host): for one chat model, where its file
 * is on your PCs (each PC and drive, fastest first) and the PC and drive the cluster should load it from, with the one
 * press that gets it there: Copy to it (Model storage's queue), Make it the loader, or Let this PC take part.
 * Drawn from the last answer at once and asked again when it is older than 20 s or another model is chosen.
 */
function clusterHostCard(cl, ask) {
  const body = el('div', { class: 'cluster-host-body', 'data-key': 'cluster-host-body' });
  const card = el('div', { class: 'set-card cluster-model-host', 'data-key': 'cluster-model-host' }, el('div', { class: 'set-row' },
    el('span', { class: 'set-tile' }, clusterIcon(ICON_DISK, 18)),
    el('span', { class: 'set-txt' }, el('b', { text: 'Model host' }), el('span', { class: 'set-about', text: cl.out
      ? 'The node that loads the model reads it from its own drive. Where each model is, and the PC and drive to keep it on, fastest first.'
      : 'This PC loads the model from its own drive and sends each node its part. Where each model is, and the drive to keep it on, fastest first.' }), body)));
  const SPEED = { nvme: 'NVMe SSD', ssd: 'SSD', hdd: 'hard disk', 'very slow': 'very slow hard disk' };
  const speedOf = s => SPEED[s] ?? 'speed not known yet';
  // GB as every other panel counts it (2^30), not 1e9 (T62).
  const gb = n => gbText(n);
  const opOf = (from, to) => (from.pc === to.pc ? 'driveCopy' : from.here ? 'send' : to.here ? 'copy' : 'peer');
  const fill = a => {
    if (!a) return body.replaceChildren(el('p', { class: 'hint', text: 'Reading where your models are…' }));
    if (!a.models.length) return body.replaceChildren(el('p', { class: 'hint', text: a.why }));
    const pick = el('select', { 'data-key': 'cluster-host-model', 'aria-label': 'Model' }, ...a.models.map(m => el('option', { value: m.key, text: `${m.name} (${gb(m.bytes)})` })));
    pick.value = a.model?.key ?? '';
    pick.addEventListener('change', () => { homeUi.hostModel = pick.value; void load(true); });
    const where = el('ul', { class: 'cluster-host-where' }, ...a.where.map(w => el('li', {}, el('b', { text: `${w.here ? `${w.pcName} (this PC)` : w.pcName} ${w.drive}` }), ` · ${speedOf(w.speed)}${w.read ? ` · loads at ${Math.round(w.read / 1e6)} MB/s` : ''}`)));
    const p = a.pick;
    const go = (label, f) => el('button', { class: 'btn', type: 'button', onclick: async e => {
      e.currentTarget.disabled = true;
      try { await f(); } catch (err) { sayHere(ask, err.message); }
      void load(true);
    } }, label);
    const copy = p?.from ? go(`Copy to ${p.pcName} ${p.drive}`, async () => {
      const r = await api('/api/storage/queue', { items: [{ op: opOf(p.from, p), pc: p.pc, drive: p.drive, fromPc: p.from.pc, fromDrive: p.from.drive, kind: 'chat', model: p.from.model, name: a.model.name, bytes: a.model.bytes }] });
      sayHere(ask, r.said || `Queued: ${a.model.name} to ${p.pcName} ${p.drive}. Its progress shows under Models, Model storage.`);
    }) : null;
    const loader = p && cl.out && !p.loaderNow && p.state === 'ready' ? go(`Make ${p.pcName} the loader`, () => changeCluster({ loader: p.pc }, ask)) : null;
    const takePart = p?.state === 'takePart' ? go('Let this PC take part', () => changeCluster({ takesPart: true }, ask)) : null;
    body.replaceChildren(
      el('label', { class: 'cluster-host-pick' }, el('span', { class: 'hint', text: 'Model ' }), pick),
      ...(a.where.length ? [el('p', { class: 'hint', text: 'Where it is:' }), where] : []),
      p ? el('p', { class: 'cluster-host-rec', role: 'status' }, el('b', { text: `Recommended: ${p.here ? `${p.pcName} (this PC)` : p.pcName} ${p.drive}, ${speedOf(p.speed)}. ` }), p.why) : el('p', { class: 'hint', role: 'status', text: a.why }),
      ...(a.notes ?? []).map(n => el('p', { class: 'hint', text: n })),
      ...(copy || loader || takePart ? [el('p', { class: 'cluster-host-go' }, ...[copy, loader, takePart].filter(Boolean))] : []));
  };
  const load = async force => {
    const want = homeUi.hostModel ?? '';
    const was = homeUi.hostAns;
    if (!force && was && was.want === want && Date.now() - was.at < 20_000) return;
    try {
      const a = await api(`/api/cluster/model-host?model=${encodeURIComponent(want)}`);
      homeUi.hostAns = { ...a, want, at: Date.now() };
    } catch (err) {
      homeUi.hostAns = { models: [], why: `Where your models are could not be read: ${err.message}`, want, at: Date.now() };
    }
    if (card.isConnected) fill(homeUi.hostAns);
  };
  fill(homeUi.hostAns && homeUi.hostAns.want === (homeUi.hostModel ?? '') ? homeUi.hostAns : null);
  void load(false);
  return card;
}

/** Short names for someone hired from the Cluster page's Start chat: the first one nobody has yet. */
const CLUSTER_NAMES = ['Ada', 'Ben', 'Cleo', 'Dan', 'Eve', 'Finn', 'Gus', 'Hana', 'Ivy', 'Jon', 'Kit', 'Lena', 'Max', 'Nia', 'Otto', 'Pia'];

/**
 * A small drawn mark (stroked paths), for the Cluster page's tiles and its Shutdown button.
 * @param {string} d
 * @param {number} [size]
 */
function clusterIcon(d, size = 16) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: String(size), height: String(size), 'aria-hidden': 'true', focusable: 'false', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) svg.setAttribute(k, v);
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', d);
  svg.append(p);
  return svg;
}
const ICON_POWER = 'M12 3v9M6.3 6.8a8 8 0 1 0 11.4 0';
const ICON_PC = 'M4 5h16v10H4zM9 19h6M12 15v4';
const ICON_BOLT = 'M13 2 4 14h7l-1 8 9-12h-7z';
const ICON_DISK = 'M3 7h18v10H3zM7 12h.01M11 12h6';

/** GB in plain words for a PC's tile ("64 GB"), '' when not known. */
/** @param {number} n */
const clusterGb = n => (n ? `${Math.round(n / 2 ** 30)} GB` : '');

/**
 * The Cluster page, drawn as the PCs it is made of: this PC (the host) on top, the cluster's nodes under it in order of
 * power, and the pool they make together (RAM, card memory, cores). The cluster is on the left; the linked PCs not in it (Available) are on the right. A PC is
 * dragged from one side to the other, or moved with the button on its tile (the same change, for a keyboard or a touch
 * screen). Drawn from the linked PCs just asked.
 */
function drawCluster(pcs, cl) {
  const line = $('#node-cluster-line');
  if (line) line.textContent = cl.members.length ? `${cl.on ? 'On' : 'Off'}: ${cl.members.length} PC${cl.members.length === 1 ? '' : 's'} in the cluster${cl.out ? ', and this PC connects to it' : ''}. Open the page to change it.` : 'Put linked PCs together for models too big for this PC, and switch them on or off as one.';
  const box = $('#cluster-body');
  if (!box) return;
  const ask = $('#cluster-ask');
  // pcs undefined: the linked PCs not read yet since this page started (W1).
  const asking = !Array.isArray(pcs);
  const usable = (pcs ?? []).filter(p => !p.backupsOnly);
  // What each PC has: the linked PC's own figures (its hello), else what the left list last knew of it.
  const memOf = p => {
    const seen = (homeUi.pcs ?? []).find(x => x.id === p.id) ?? p;
    // Its cores as its hello said (null: an older TOMLIN that does not say).
    return { ram: seen.memory?.ram?.total ?? homeUi.pcMem?.[p.id]?.ram ?? p.ram ?? 0, vram: seen.memory?.cards?.total ?? seen.memory?.gpu?.total ?? homeUi.pcMem?.[p.id]?.vram ?? p.vram ?? 0, card: seen.memory?.gpu?.name ?? '', cores: (seen.cpu ?? p.cpu)?.cores ?? null };
  };
  // Strongest first: the most card memory, then the most RAM (the order shown; the saved set keeps its own order).
  const byPower = (a, b) => memOf(b).vram - memOf(a).vram || memOf(b).ram - memOf(a).ram;
  const members = cl.members.map(id => usable.find(p => p.id === id)).filter(Boolean).sort(byPower);
  const others = usable.filter(p => !cl.members.includes(p.id)).sort(byPower);
  // Why a PC cannot be added now ('' when it can): off, asleep or not answering says when it was last seen.
  const offReason = p => (!p.ok ? `Off: ${p.seenAt ? `last seen ${new Date(p.seenAt).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` : 'not seen since this PC started'}` : p.away ? 'Logged off for now: its owner pressed "I need to use the pc"' : '');
  /** The set as the server holds it now, with `id` put in (last) or taken out: two quick moves do not lose one. */
  const move = async (id, into) => {
    const have = (homeUi.cluster ?? cl).members;
    if (into === have.includes(id)) return;
    // A PC that is off, asleep or not answering cannot be added (the server refuses it too).
    const asked = into ? usable.find(x => x.id === id) : null;
    if (asked && offReason(asked)) {
      sayHere(ask, `"${asked.name}" was not added: ${offReason(asked)}.`);
      return;
    }
    // The cluster's link choice is one for all its PCs (its Encrypted links switch): a PC added takes it with nothing to set.
    await changeCluster({ members: into ? [...have, id] : have.filter(x => x !== id) }, ask);
  };
  const on = el('label', { class: 'set-sw' }, el('input', { type: 'checkbox', role: 'switch', checked: cl.on === true, disabled: !cl.members.length, 'data-key': 'cluster-on', 'aria-label': 'Cluster on', onchange: async e => {
    const want = e.target.checked;
    e.target.disabled = true;
    if (!(await changeCluster({ on: want }, ask))) e.target.checked = !want;
    e.target.disabled = false;
  } }), el('i', { 'aria-hidden': 'true' }));
  const has = m => [m.ram ? `${clusterGb(m.ram)} RAM` : '', m.vram ? `${clusterGb(m.vram)} card memory${m.card ? ` (${m.card})` : ''}` : 'no card', m.cores === undefined ? '' : m.cores ? `${m.cores} cores` : 'cores not known'].filter(Boolean).join(' · ');
  const tile = (p, inSet, rank) => {
    const m = memOf(p);
    const off = inSet ? '' : offReason(p);
    const why = off || (!p.ok ? 'Not answering now' : p.allow?.lend === true ? '' : 'Its owner has not ticked "Allow to be used as part of a cluster" there');
    const li = el('li', { class: `cluster-pc${inSet ? ' cluster-node' : ''}`, draggable: 'true', 'data-pc': p.id, ...(why && !inSet ? { 'data-cannot': '1' } : {}),
      ondragstart: e => {
        e.dataTransfer.setData('text/plain', p.id);
        e.dataTransfer.effectAllowed = 'move';
        homeUi.clusterDrag = { id: p.id, inSet };
        li.classList.add('cluster-dragged');
      },
      ondragend: () => {
        homeUi.clusterDrag = null;
        li.classList.remove('cluster-dragged');
        for (const z of box.querySelectorAll('.cluster-over')) z.classList.remove('cluster-over');
      } },
      el('span', { class: 'cluster-mark' }, clusterIcon(ICON_PC, 20)),
      el('b', {}, app.pcLabel(p.id), inSet && rank === 0 && members.length > 1 ? el('span', { class: 'cluster-tag', text: 'Strongest' }) : null,
        inSet && cl.out && cl.loader === p.id ? el('span', { class: 'cluster-tag cluster-loads', text: 'Loads the model' }) : null),
      el('button', { class: 'btn', type: 'button', 'data-key': `cluster-move:${p.id}`, text: inSet ? 'Remove' : 'Add', disabled: !!off, title: off || null, 'aria-label': inSet ? `Remove ${app.pcLabel(p.id)} from the cluster` : `Add ${app.pcLabel(p.id)} to the cluster`, onclick: async e => {
        e.currentTarget.disabled = true;
        await move(p.id, !inSet);
      } }),
      why ? el('span', { class: 'hint', role: inSet ? 'status' : null, text: inSet ? `${why}: a load leaves it out.` : `${why}.` }) : null);
    return li;
  };
  // This PC (the host) is drawn outside the cluster's box and above it, joined to it by a line: it connects TO the cluster.
  // It either takes part (it loads the model and keeps a share of it: the way it has always been) or stays out and only
  // sends the chat, with the member marked "Loads the model" loading it (src/cluster/loader.ts). The switch says which.
  const hw = app.status?.hardware;
  const here = { ram: hw?.ram?.total ?? 0, vram: hw?.gpu && !hw.gpu.shared ? hw.gpu.total ?? 0 : 0, card: hw?.gpu && !hw.gpu.shared ? hw.gpu.name ?? '' : '' };
  // What this PC adds to the pool below: nothing when it stays out.
  const hostMem = cl.out ? { ram: 0, vram: 0, card: '' } : here;
  const loaderName = cl.out ? cl.loaderName ?? 'a node' : '';
  const host = el('div', { class: `cluster-pc cluster-host${cl.out ? ' cluster-host-out' : ''}`, 'data-pc': 'here' },
    el('span', { class: 'cluster-mark' }, clusterIcon(ICON_PC, 20)),
    el('b', {}, app.pcLabel('here'), el('span', { class: 'cluster-tag', text: 'This PC' }), cl.out || !cl.members.length ? null : el('span', { class: 'cluster-tag cluster-loads', text: 'Loads the model' })),
    here.ram ? el('span', { class: 'hint', text: memWords(here.ram, here.vram) }) : null);
  const joins = el('div', { class: `cluster-link${cl.out ? ' cluster-link-out' : ''}` }, el('span', { class: 'cluster-link-words', text: cl.out
    ? 'This PC connects to the cluster and sends the chat'
    : cl.part === true ? 'This PC takes part: the model loads here' : cl.members.length ? 'Not chosen yet: the model loads on this PC as it always has' : 'No cluster yet' }));
  // "This PC takes part": on is the old way; off is refused by the server, with why, when no member can load the model now.
  // Never on by itself: nothing chosen shows Off (the server keeps the old way running until they choose). It can be chosen
  // before any PC is in the cluster: read top to bottom, this switch comes first, and the choice waits for the PCs.
  const chosenPart = cl.part === true && !cl.out;
  const part = el('label', { class: 'set-sw' }, el('input', { type: 'checkbox', role: 'switch', checked: chosenPart, 'data-key': 'cluster-part', 'aria-label': 'This PC takes part', onchange: async e => {
    const want = e.target.checked;
    e.target.disabled = true;
    if (!(await changeCluster({ takesPart: want }, ask))) e.target.checked = !want;
    e.target.disabled = false;
  } }), el('i', { 'aria-hidden': 'true' }));
  const partRow = el('div', { class: 'set-card cluster-part' }, el('div', { class: 'set-row' },
    el('span', { class: 'set-tile' }, clusterIcon(ICON_PC, 18)),
    el('span', { class: 'set-txt' }, el('b', { text: 'This PC takes part' }), el('span', { class: 'set-about', text: cl.out
      ? `Off: this PC only connects to the cluster and sends the chat, as text. "${loaderName}" loads the model from its own disk and borrows the other PCs' cards and RAM itself, so this PC's card, processor and network link carry none of the model. Switch it on to load the model here again.`
      : !cl.members.length ? (chosenPart ? 'On: when you put PCs in the cluster, the model loads on this PC, which keeps a share of it on its own card and RAM and sends each other PC its part.' : 'Off: you have not chosen yet, and there is no cluster yet. Switch it on now to choose that this PC loads the model once you put PCs in the cluster below.')
      : cl.part !== true ? 'Off: you have not chosen yet. Until you do, the model loads on this PC as it always has, and nothing here changes by itself. Switch it on to choose that this PC takes part; switch it on and then off to choose that another PC loads the model.'
      : 'On: the model loads on this PC, which keeps a share of it on its own card and RAM and sends each other PC its part over this PC\'s network link. Switch it off to only connect, for example from a laptop on Wi-Fi: the strongest wired PC in the cluster then loads the model, if it can (it needs links of its own to the other PCs, made on it).' })),
    el('span', { class: 'set-side' }, part)),
    // Before the switch is pressed off: what staying out needs (the members linked to each other, on the PCs themselves).
    // The switch's own refusal is unchanged; this only says it first.
    !cl.out && cl.members.length && cl.linksNeeded ? el('p', { class: 'hint', role: 'note', 'data-key': 'cluster-links-needed', text: cl.linksNeeded }) : null);
  /** One side of the page: takes a PC dropped on it when the PC comes from the other side. */
  const zone = (inSet, title, about, kids) => {
    const z = el('section', { class: 'cluster-zone', 'data-zone': inSet ? 'in' : 'out', 'aria-label': title,
      ondragover: e => {
        if (!homeUi.clusterDrag || homeUi.clusterDrag.inSet === inSet) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        z.classList.add('cluster-over');
      },
      ondragleave: e => { if (!z.contains(e.relatedTarget)) z.classList.remove('cluster-over'); },
      ondrop: async e => {
        const d = homeUi.clusterDrag;
        z.classList.remove('cluster-over');
        if (!d || d.inSet === inSet) return;
        e.preventDefault();
        await move(d.id, inSet);
      } },
      el('h3', { text: title }), el('p', { class: 'hint', text: about }), ...kids.filter(Boolean));
    return z;
  };
  // The pool: what the host and the cluster's nodes have together. The cores are this PC's and those of the nodes that
  // say theirs (an older TOMLIN does not): how many do not is said under the figure.
  const ram = hostMem.ram + members.reduce((n, p) => n + memOf(p).ram, 0);
  const cores = (cl.out ? 0 : hw?.cpu?.cores ?? 0) + members.reduce((n, p) => n + (memOf(p).cores ?? 0), 0);
  // Whose cores they are: this PC's only while it takes part.
  const whose = cl.out ? 'on' : 'on this PC and';
  const silent = members.filter(p => !memOf(p).cores).length;
  const vram = hostMem.vram + members.reduce((n, p) => n + memOf(p).vram, 0);
  const cards = (hostMem.vram ? 1 : 0) + members.filter(p => memOf(p).vram).length;
  const fig = (big, small, key) => el('div', { class: 'cluster-fig', 'data-fig': key }, el('b', { text: big }), el('span', { class: 'hint', text: small }));
  const pool = el('div', { class: 'cluster-pool', role: 'status', 'aria-label': 'The pool' },
    cl.out ? fig(`${members.length} PC${members.length === 1 ? '' : 's'}`, 'the nodes in the cluster; this PC only connects', 'pcs') : fig(`${members.length + 1} PC${members.length ? 's' : ''}`, members.length ? 'this PC and the nodes under it' : 'only this PC so far', 'pcs'),
    fig(ram ? clusterGb(ram) : 'not known', 'RAM in the pool', 'ram'),
    fig(vram ? clusterGb(vram) : 'none', `card memory on ${cards} card${cards === 1 ? '' : 's'}`, 'gpu'),
    fig(cores ? `${cores} cores` : 'not known', !members.length ? (cl.out ? 'no node yet' : 'on this PC') : silent ? `${whose} ${members.length - silent} of ${members.length} node${members.length === 1 ? '' : 's'}; ${silent} ${silent === 1 ? 'does' : 'do'} not say ${silent === 1 ? 'its' : 'theirs'} (an older TOMLIN)` : `${whose} the nodes`, 'cpu'));
  // Specs: the pool's figures and each PC's hardware line, in one fold closed by default. Every figure is read from the PCs now
  // (this PC's own hardware, each linked PC's last hello), never stored.
  const specLine = (label, text) => el('li', {}, el('b', { text: `${label}: ` }), text);
  const poolPcs = cl.out ? members.length : members.length + 1;
  const specs = app.clusterExtra ? app.clusterExtra.fold('specs',
    `${poolPcs} PC${poolPcs === 1 ? '' : 's'} · ${ram ? `${clusterGb(ram)} RAM` : 'RAM not known'} · ${vram ? `${clusterGb(vram)} card memory` : 'no card memory'}`,
    pool,
    el('ul', { class: 'cluster-specs' },
      specLine(`${app.pcLabel('here')} (this PC)`, here.ram ? `${has(here)}${hw?.cpu?.cores ? ` · ${hw.cpu.cores} cores` : ''}` : 'its memory is not known yet'),
      ...[...members, ...others].map(p => specLine(`${app.pcLabel(p.id)}${members.includes(p) ? '' : ' (not in the cluster)'}`, memOf(p).ram || memOf(p).vram ? has(memOf(p)) : 'its memory is not known yet')))) : pool;
  // Choose an LLM, confirm the name, start chatting: a chat belongs to a hire, so one is made on the spot with a short
  // name from the list above (any name can be typed over it, and changed later under Staff).
  // With this PC out of the cluster, only the chat models on the loader's own disk can be loaded there (it never takes a
  // model from this PC's link): the chat goes to that PC, as a chat with someone hired on a linked PC does.
  const llms = cl.out ? cl.loaderModels ?? [] : (app.models?.chat ?? []).filter(m => m.installed !== false);
  const taken = new Set((homeUi.data?.staff ?? []).map(x => String(x.name).toLowerCase()));
  const spare = CLUSTER_NAMES.find(n => !taken.has(n.toLowerCase())) ?? `Helper ${taken.size + 1}`;
  const ex = app.clusterExtra;
  // Any chat model from anywhere (this PC, the linked PCs, Hugging Face) while this PC loads the model; with this PC out, only
  // the models on the loader's own disk (it never takes a model over this PC's link).
  const many = !cl.out && !!ex;
  if (many && !ex.hasNet()) ex.ask(() => { if (homeUi.view === 'cluster') drawCluster(homeUi.others, homeUi.cluster ?? cl); });
  const pickedLine = el('p', { class: 'cluster-picked', 'data-key': 'cluster-picked' });
  const showPicked = r => pickedLine.replaceChildren(el('span', { class: 'hint', text: 'Model: ' }), el('b', { text: r?.name ?? 'none picked yet' }));
  const picker = many ? ex.picker((app.models?.chat ?? []).filter(m => m.installed !== false), homeUi.clusterLlm, r => { homeUi.clusterLlm = r.key; showPicked(r); }) : null;
  showPicked(picker?.current());
  const pick = many ? null : el('select', { id: 'cluster-llm', 'data-key': 'cluster-llm', 'aria-label': 'Choose an LLM' }, ...llms.map(m => el('option', { value: m.id, text: String(m.name).split(' · ')[0] })));
  if (pick && llms.some(m => m.id === homeUi.clusterLlm)) pick.value = homeUi.clusterLlm;
  pick?.addEventListener('change', () => { homeUi.clusterLlm = pick.value; });
  const who = el('input', { id: 'cluster-name', 'data-key': 'cluster-name', type: 'text', maxlength: '30', value: homeUi.clusterName ?? spare, 'aria-label': 'Name of the new staff member' });
  who.addEventListener('input', () => { homeUi.clusterName = who.value; });
  // Staff: one already hired on this PC for chat (not a picture role, not working on a linked PC), or Add staff.
  const chatStaff = (team.data?.staff ?? homeUi.data?.staff ?? []).filter(x => !['designer', 'artist'].includes(x.role) && !String(x.model ?? '').startsWith('remote:'));
  const whoPick = el('select', { id: 'cluster-who', 'data-key': 'cluster-who', 'aria-label': 'Who chats with this model', title: 'Someone you have hired takes the model picked above as theirs; Add staff hires someone new with it.' },
    el('option', { value: '', text: 'Add staff' }), ...chatStaff.map(x => el('option', { value: x.id, text: x.name })));
  if (chatStaff.some(x => x.id === homeUi.clusterWho)) whoPick.value = homeUi.clusterWho;
  const whoNew = () => { who.hidden = !!whoPick.value; };
  whoPick.addEventListener('change', () => { homeUi.clusterWho = whoPick.value; whoNew(); });
  whoNew();
  const hireAndTalk = async model => {
    if (whoPick.value) {
      team.data = await api('/api/staff', { action: 'change', id: whoPick.value, model });
      await app.talkTo(`staff:${whoPick.value}`);
      return;
    }
    team.data = await api('/api/staff', { action: 'hire', name: who.value.trim() || spare, role: 'default', model });
    const hired = team.data.staff.at(-1);
    homeUi.clusterName = undefined;
    await app.afterHire?.(hired);
    await app.talkTo(`staff:${hired.id}`);
  };
  const startBtn = el('button', { class: 'btn primary', type: 'button', 'data-key': 'cluster-start', text: 'Start chat', disabled: many && ex.busy(), onclick: async e => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      if (many) {
        const r = picker.current();
        if (!r) throw new Error('pick a model first');
        // Picked from another PC or Hugging Face: it is brought here first, with its progress under the list.
        ex.setBusy(true);
        const id = await ex.bringHere(r);
        ex.say('');
        await hireAndTalk(id);
      } else {
        await hireAndTalk(/** @type {HTMLSelectElement} */ (pick).value);
      }
    } catch (err) {
      ex?.say('');
      sayHere(ask, `The chat was not started: ${err.message}`);
      btn.disabled = false;
    } finally {
      ex?.setBusy(false);
    }
  } });
  const start = el('div', { class: 'set-card cluster-start' }, el('div', { class: 'set-row' },
    el('span', { class: 'set-tile' }, document.querySelector('[data-setup="models"] svg')?.cloneNode(true) ?? ''),
    el('span', { class: 'set-txt' }, el('b', { text: 'Choose an LLM' }), el('span', { class: 'set-about', text: cl.out
      ? (llms.length ? `The models on "${loaderName}", which loads the model for the cluster. Start chat hires someone with that model under the name shown and opens their chat: "${loaderName}" answers, borrowing from the other PCs in the cluster when the model is too big for it alone, and only the chat's words cross this PC's link.` : cl.loaderNoModel || `No chat model is on "${loaderName}" yet.`)
      : many
        ? 'Choose a model from your network.'
        : llms.length
          ? 'Start chat hires someone with that chat model under the name shown (change it if you like) and opens their chat. A model too big for this PC borrows from the cluster when the cluster is on.'
          : 'No chat model is on this PC yet: add one under Models first.' }),
      many ? picker.node : null,
      many ? el('div', { class: 'cluster-go' }, pickedLine, el('div', { class: 'cluster-go-row' }, el('label', { class: 'cluster-go-who' }, el('span', { class: 'hint', text: 'Staff' }), whoPick), who, startBtn)) : null),
    el('span', { class: 'set-side' }, ...(many ? [] : llms.length ? [pick, whoPick, who, startBtn].filter(Boolean) : [el('button', { class: 'btn primary', type: 'button', 'data-key': 'cluster-models', text: 'Models', onclick: () => app.openModels?.() })]))));
  // Shutdown turns the cluster's nodes off, asking each in turn (each asks its own PIN). Never this PC.
  const offAll = members.length ? el('p', { class: 'hint cluster-off' }, el('button', { class: 'btn', type: 'button', 'data-key': 'cluster-off', title: 'Turns each node of the cluster off, one at a time, asking each one for its app lock PIN. This PC stays on.', onclick: async e => {
    const btn = e.currentTarget;
    if (!(await askHere(ask, `Turn off ${members.map(p => `"${app.pcLabel(p.id)}"`).join(', ')}? Each shuts down about 15 seconds after it answers, one after the other, and stays off until someone switches it on again. Each asks for its own app lock PIN. This PC stays on.`, 'Turn them off', 'Keep them on'))) return;
    btn.disabled = true;
    const said = [];
    for (const p of members) {
      if (!canTurnOff(p)) {
        said.push(`"${app.pcLabel(p.id)}": ${!p.ok ? 'not answering' : p.allow?.off === true ? 'cannot be turned off from here' : 'its owner has not allowed it'}.`);
        continue;
      }
      try {
        const r = await powerOffWithPin(p);
        said.push(r ? `${r.said}` : `"${app.pcLabel(p.id)}": not turned off (no PIN given).`);
      } catch (err) {
        said.push(`"${app.pcLabel(p.id)}": ${err.message}`);
      }
      sayHere(ask, said.join(' '));
    }
    sayHere(ask, said.join(' '));
    btn.disabled = false;
    refreshPcs();
  } }, clusterIcon(ICON_POWER), 'Shutdown'), el('span', { text: ` Turns off the ${members.length} node${members.length > 1 ? 's' : ''} in the cluster, not this PC.` })) : null;
  const gaps = cl.on && cl.gaps?.length ? el('p', { class: 'hint', role: 'status', text: cl.gaps.join(' ') }) : null;
  const three = cl.members.length >= 3 ? el('p', { class: 'hint', text: 'Three PCs or more together are not reliable yet: a long load can fail when one of them stops answering. Two work.' }) : null;
  keepFocus(box, [
    // Every settings row starts with its icon tile (on a narrow page the row is a grid whose first column is the icon's).
    el('div', { class: 'set-card' }, el('div', { class: 'set-row' },
      el('span', { class: 'set-tile' }, document.querySelector('[data-setup="cluster"] svg')?.cloneNode(true) ?? ''),
      el('span', { class: 'set-txt' }, el('b', { text: cl.on ? 'The cluster is on' : 'The cluster is off' }), el('span', { class: 'set-about', text: cl.on && cl.out
        ? `Chats for the cluster go to "${loaderName}", which loads the model and borrows the card, RAM and cores of the other PCs in the cluster. Those PCs are held for it (greyed out in the left list; no staff, chats or pictures go there).`
        : cl.on
        ? 'Models too big for this PC borrow the card, RAM and cores of the PCs in the cluster, and those PCs are held for it (greyed out in the left list; no staff, chats or pictures go there).'
        : cl.members.length ? 'The PCs in the cluster are kept here and work as usual; nothing is borrowed from them. Switch it on to use them for models too big for this PC.'
          : 'Put at least one PC in the cluster, then switch it on. With no cluster, any linked PC that allows it is borrowed from.' })),
      el('span', { class: 'set-side' }, on))),
    partRow,
    clusterPlainRow(cl, members, ask),
    specs,
    el('div', { class: 'cluster-cols' },
      // This PC above the cluster's box, joined to it: it connects to the cluster, it is not one of its nodes.
      el('div', { class: 'cluster-side' }, host, joins,
        zone(true, 'The cluster', cl.out ? 'Its nodes, strongest first. The one marked "Loads the model" starts it from its own disk and borrows from the others.' : 'Its nodes, strongest first. They lend their card and RAM to this PC, which loads the model.', [members.length ? el('ul', { class: 'cluster-list' }, ...members.map((p, k) => tile(p, true, k))) : el('p', { class: 'hint cluster-empty', text: 'Drag a PC here, or press Add on its tile.' })])),
      zone(false, 'Available', 'Linked PCs not in the cluster: they work as usual. Strongest first.', [others.length ? el('ul', { class: 'cluster-list' }, ...others.map(p => tile(p, false, -1))) : el('p', { class: 'hint cluster-empty', text: asking ? 'Asking the linked PCs…' : usable.length ? 'Every linked PC is in the cluster.' : 'No linked PC yet: link one under Network first.' })])),
    cl.members.length ? clusterHostCard(cl, ask) : null,
    start,
    gaps || three || offAll ? el('div', { class: 'cluster-under' }, ...[gaps, three, offAll].filter(Boolean)) : null,
  ]);
}

/**
 * The Cluster page's "Encrypted links": this PC's one switch for the whole cluster (src/cluster/members.ts `plain`), not a
 * permission on the other PCs: nothing is set or asked there. On (the default): every stream of the cluster is sealed.
 * Off: Not encrypted from the next load, for every PC or for none: a member that cannot run unencrypted (an older TOMLIN
 * that still needs its own permission) keeps the whole cluster encrypted, and is named here. Only the borrowing of cards
 * and RAM goes unencrypted; every other link (chats, updates, PINs, copies) stays sealed.
 */
function clusterPlainRow(cl, members, ask) {
  if (!members.length) return null;
  const plain = cl.plain === true;
  // Members whose last hello says their TOMLIN cannot take an unencrypted stream: the whole cluster stays encrypted.
  const older = members.filter(p => p.ok && p.plainOk !== true);
  const lock = app.status?.max?.lock;
  const sw = el('label', { class: 'set-sw' }, el('input', { type: 'checkbox', role: 'switch', checked: !plain, 'data-key': 'cluster-encrypt', 'aria-label': 'Encrypted links', onchange: async e => {
    const encrypt = e.target.checked;
    if (!encrypt && !(await askHere(ask, 'Turn off encryption for the cluster? Faster (about 18% in our test), but anything on your home network could read the model\'s traffic between these PCs, or change it. Only on a wired network you trust. Chats, updates and PINs stay encrypted.', 'Turn off encryption', 'Keep it encrypted'))) {
      e.target.checked = true;
      return;
    }
    e.target.disabled = true;
    // One change of the cluster, said by the server (which PC, if any, keeps it encrypted); refused: the switch goes back.
    if (!(await changeCluster({ plain: !encrypt }, ask))) e.target.checked = !encrypt;
    e.target.disabled = false;
  } }), el('i', { 'aria-hidden': 'true' }));
  const names = older.map(p => `"${app.pcLabel(p.id)}"`).join(' and ');
  const words = !plain ? 'On: the model\'s traffic between the PCs is encrypted. Switch it off for speed on a wired network you trust. This PC decides for the whole cluster; nothing is set on the other PCs.'
    : older.length ? `Off, but every load stays encrypted: ${names} ${older.length === 1 ? 'runs' : 'run'} an older TOMLIN that cannot take an unencrypted link. Update ${older.length === 1 ? 'it' : 'them'}, or switch this on again.`
    : 'Off: the model\'s traffic between the PCs is not encrypted from the next load (faster; only on a network you trust). Switch it on to seal it again.';
  // How the streams run now, from the status: unencrypted now, or which PC kept the last load encrypted.
  const now = !plain ? '' : lock?.now === 'plain' ? 'Not encrypted now.' : lock?.kept ? `The last load: ${lock.kept}.` : '';
  return el('div', { class: 'set-card cluster-plain' }, el('div', { class: 'set-row' },
    el('span', { class: 'set-tile' }, clusterIcon(ICON_PC, 18)),
    el('span', { class: 'set-txt' }, el('b', { text: 'Encrypted links' }),
      el('span', { class: 'set-about', text: words }),
      now ? el('span', { class: 'set-about', role: 'status', text: now }) : null),
    el('span', { class: 'set-side' }, sw)));
}

/**
 * The chat button on each Staff overview card: a round speech bubble drawn in outline, with three dots. (A filled
 * square bubble with its tail down read as a flag, in the deep pink of the Vibe code theme most of all.)
 */
function chatBubble(size = 18) {
  const s = svgIcon('', size);
  s.replaceChildren();
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.8');
  s.setAttribute('stroke-linecap', 'round');
  s.setAttribute('stroke-linejoin', 'round');
  for (const d of ['M7.9 20A9 9 0 1 0 4 16.1L2 22Z', 'M8 12h.01', 'M12 12h.01', 'M16 12h.01']) {
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', d);
    s.append(p);
  }
  return s;
}

/** How many hires Staff overview shows before "Show all". */
const OVERVIEW_TOP = 5;
/** Working first, then free, then asleep, then the rest (a PC in use by its owner, off); the list's order within each. */
const overviewRank = s => (s.busy ? 0 : ({ available: 1, asleep: 2, owner: 3, offline: 4 })[staffActivity(s)] ?? 3);

/**
 * Staff overview: a tab in Home's right panel and in the chat's. Each hire in two lines: their name, then their PC and
 * its RAM; held under the pointer, the software they run and what they are doing. The chat button opens their chat;
 * pressing the name (or the card) follows them in the office above.
 */
function drawStaffOverview(counts) {
  const d = homeUi.data;
  const hw = app.status?.hardware;
  // On a break is the office's own (a deck chair after 10 minutes with nothing to do): asked of it each time.
  const breaks = app.office?.breaks?.() ?? [];
  const sig = JSON.stringify([d.staff, counts, hw?.ram?.total ?? 0, homeUi.pcMem, breaks, homeUi.overviewAll]);
  if (sig === homeUi.drawn.overview) return;
  homeUi.drawn.overview = sig;
  const follow = s => app.office?.select(s.id);
  const ramOf = s => (s.pcId ? homeUi.pcMem[s.pcId]?.ram : hw?.ram?.total) ?? 0;
  const card = s => {
    // The same dot and word as the left panel (staffActivity): a hire whose model went to sleep is Asleep, not Available.
    const a = staffActivity(s);
    const doing = breaks.includes(s.id) ? 'On a break: in a deck chair on the beach' : a !== s.activity ? staffWord(s) ?? ACTIVITY_WORD[a] : s.doingText ?? (s.busy ? `Working: ${s.busy}` : staffWord(s) ?? ACTIVITY_WORD[a] ?? s.text ?? '');
    const ram = ramOf(s);
    const where = `${s.pc || pcName('here', 'My PC')}${ram ? ` · ${Math.round(ram / 2 ** 30)} GB RAM` : ''}`;
    const hover = [s.modelName || 'No model given', counts[s.id] ? `${doing} · ${counts[s.id]} waiting for you` : doing].filter(Boolean).join('\n');
    return el('li', { class: 'so-card', title: hover, onclick: e => { if (!e.target.closest('button')) follow(s); } },
      app.avatar ? app.avatar(`staff:${s.id}`, initials(s.name), activityDot(a)) : el('span', { class: 'rail-avatar', 'aria-hidden': 'true' }, initials(s.name), activityDot(a)),
      el('button', { class: 'so-name', type: 'button', title: hover, 'aria-label': `${s.name}, ${where}. ${hover.replace('\n', '. ')}. Show ${s.name} in the office.`, onclick: () => follow(s) },
        el('strong', { text: s.name }), el('span', { class: 'so-where', text: where })),
      el('button', { class: 'icon-btn so-chat', type: 'button', title: `Chat with ${s.name}`, 'aria-label': `Chat with ${s.name}`, onclick: () => talkTo(s) }, chatBubble(18)));
  };
  const empty = () => el('li', { class: 'home-empty so-empty' }, themeWords.put(el('span'), 'nobody-hired', 'Nobody hired yet.'), el('button', { class: 'btn primary', type: 'button', text: 'Hire staff', onclick: () => app.openHire() }));
  // The five most active (working, then free), and Show all for the rest; Show fewer folds them away again.
  const ordered = d.staff.map((s, i) => ({ s, i })).sort((a, b) => overviewRank(a.s) - overviewRank(b.s) || a.i - b.i).map(x => x.s);
  const more = ordered.length - OVERVIEW_TOP;
  const shown = more > 0 && !homeUi.overviewAll ? ordered.slice(0, OVERVIEW_TOP) : ordered;
  const toggle = () => el('li', { class: 'so-more' }, el('button', { class: 'link', type: 'button', 'data-key': 'so-more', text: homeUi.overviewAll ? 'Show fewer' : `Show all (${ordered.length})`, title: homeUi.overviewAll ? `Back to the ${OVERVIEW_TOP} most active` : `${more} more, the least active last`, onclick: () => { homeUi.overviewAll = !homeUi.overviewAll; homeUi.drawn.overview = ''; drawStaffOverview(counts); } }));
  for (const list of [$('#home-staff-overview'), $('#side-staff')]) keepFocus(list, d.staff.length ? [...shown.map(card), more > 0 ? toggle() : null] : [empty()]);
}

// ---- The hot desk: drag a hire onto another PC to move them there (where it has software for them) ----

/** The kind of model a hire works with: 'chat', 'image' (an artist or designer) or 'video' (a Videographer). */
const workOf = s => (s.kind === 'image' || s.kind === 'video' ? s.kind : 'chat');
const KIND_WORD = { chat: 'chat', image: 'picture', video: 'video' };
/** Where a hire could run on one PC ('' = this PC): that PC's models of their kind (chat, picture or video). */
function deskModels(s, pc) {
  // A hidden model is left out (unless "Show hidden" is ticked): a hire is moved onto models offered for picking.
  // A Videographer's video models: only one downloaded on this PC is a place to move them to.
  const list = visibleModels(team.data?.hireChoices?.[workOf(s)] ?? []).filter(c => c.here !== false);
  // On a linked PC: the models it lets this PC use. "What it has loaded" counts only when something is loaded there:
  // a PC that shares nothing (its ticks on This PC) offers nothing to move to.
  return pc ? list.filter(c => c.id.startsWith(`remote:${pc}:`) || (c.id === `remote:${pc}` && c.ok !== false)) : list.filter(c => !c.id.startsWith('remote:'));
}

/**
 * Would a hire fit on one PC, for the hot desk while they are dragged? From what the page already has (the staff list's
 * models, each with its fit there, and that PC's memory), so nothing is asked of the server on the drag. null when not
 * known (no staff list yet, a PC not in it, its memory not told, or a model's size unknown): the card lights as it
 * always has. fit: 'ok' (strong), 'tight' (lighter), 'maybe' (no model fits, but the move window still offers copying
 * their model there or downloading it: droppable, dimmed), 'big' (it has a model for them, but every one is too big for
 * its memory: droppable, red; the drop asks what to do, deskTooBig, with `model` the one Load it anyway would use),
 * 'no' (nothing for them there: refused). A model set to load even if it does not seem to fit (its `force`) counts as
 * a tight fit. The window and the server check again at the move.
 */
function deskFit(s, pc) {
  const d = team.data;
  const mem = !d ? null : pc ? d.pcs?.find(p => p.id === pc) : d.here;
  if (!mem?.ram) return null;
  const kind = workOf(s);
  const fitOf = c => {
    const f = c.ramFit ?? moveFit(c.need, mem);
    return f === 'no' && c.force ? 'tight' : f;
  };
  const models = deskModels(s, pc);
  const short = n => String(n ?? '').replace(/ on ".*$/, '').toLowerCase();
  const same = models.find(c => short(c.name) === short(s.modelName));
  const fits = models.map(fitOf);
  const sameFit = same ? fitOf(same) : null;
  if (sameFit === 'ok') return { fit: 'ok', drop: true, hint: 'Fits: their model is here' };
  if (fits.includes('ok')) return { fit: 'ok', drop: true, hint: 'Fits: another model here' };
  if (fits.includes('tight')) return { fit: 'tight', drop: true, hint: 'Tight fit: may load slowly' };
  if (fits.includes(null)) return null;
  // Too big, every one: their own model there first, else the smallest (a model named, not "whatever it has loaded").
  const named = models.filter(c => !(pc && c.id === `remote:${pc}`)).sort((a, b) => a.need - b.need);
  const near = same && named.includes(same) ? same : named[0];
  if (near && kind === 'chat') return { fit: 'big', drop: true, hint: 'Too big for its memory: drop for choices', model: near };
  // The move window's other ways: copying their own model there (when it would fit), or downloading one deleted here.
  // Their own model on this PC, or (a hire on a linked PC's model) this PC's copy of the same file.
  const ownId = s.model && !String(s.model).startsWith('remote:') ? (s.modelGone ? '' : s.model) : s.sendId || '';
  const own = pc && ownId ? (d.hireChoices?.[kind] ?? []).find(c => c.id === ownId) : null;
  const other = (own && moveFit(own.need, mem) !== 'no') || (pc && (s.modelGone || (s.modelFile && !s.sendId)) && kind === 'chat');
  const why = models.length ? 'Not enough memory' : 'No model for them here';
  return other ? { fit: 'maybe', drop: true, hint: `${why}: drop to see other ways` } : { fit: 'no', drop: false, hint: why };
}
app.deskFit = (s, pc) => deskFit(s, pc);

const DESK_MARKS = ['drop-ok', 'drop-no', 'drop-over', 'drop-fit', 'drop-tight', 'drop-maybe', 'drop-big', 'drop-nofit'];
/** Takes every mark and hint the drag put on the PC cards off again. */
function deskClear() {
  for (const c of document.querySelectorAll('.pc-card')) {
    c.classList.remove(...DESK_MARKS);
    c.querySelector(':scope > .drop-hint')?.remove();
    c.removeAttribute('aria-description');
  }
}

/** A redraw held back while a hire was dragged, done now. */
function railAfterDrag() {
  if (!homeUi.railLater) return;
  homeUi.railLater = false;
  drawRail();
}

function deskDrag(node, s) {
  node.draggable = true;
  node.addEventListener('dragstart', e => {
    homeUi.dragging = s;
    e.dataTransfer.setData('text/plain', s.name);
    e.dataTransfer.effectAllowed = 'move';
    deskClear();
    // The PCs they could work on light up; the one they are on, or one that is off or in use by its owner, does not.
    // Of those, a PC where a model of theirs fits lights strongly, a tight fit lightly, and one with nothing for them
    // is dimmed; each says why in words on the card.
    for (const c of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.pc-card'))) {
      const pc = c.dataset.pc;
      const here = (s.pcId ?? '') === pc;
      // The PC's own state, kept on the card: its first dot was read before, and on a PC with hires' faces that is a
      // hire's dot (11 Dec 2026: hires of the offline HP800 shown on the Z820 made the Z820 refuse every drop).
      const shut = c.dataset.activity === 'offline' || c.dataset.activity === 'owner' || c.dataset.backups === '1' || c.dataset.held === '1';
      const f = here || shut ? null : deskFit(s, pc);
      const ok = !here && !shut && f?.drop !== false;
      c.classList.toggle('drop-ok', ok);
      c.classList.toggle('drop-no', !ok);
      // A PC that will not take them says why on its card (before, it was only greyed, with no word).
      if (!f) {
        const why = here ? `${s.name} works here now` : c.dataset.activity === 'offline' ? 'Off now: it cannot take anyone' : c.dataset.activity === 'owner' ? 'In use by its owner: it takes nobody for now' : c.dataset.backups === '1' ? 'Backups only: it takes no staff' : c.dataset.held === '1' ? 'Held by the cluster: it takes no staff' : '';
        if (why) {
          c.append(el('span', { class: 'drop-hint', text: why }));
          c.setAttribute('aria-description', why);
        }
        continue;
      }
      c.classList.add({ ok: 'drop-fit', tight: 'drop-tight', maybe: 'drop-maybe', big: 'drop-big', no: 'drop-nofit' }[f.fit]);
      c.append(el('span', { class: 'drop-hint', text: f.hint }));
      c.setAttribute('aria-description', f.hint);
    }
  });
  node.addEventListener('dragend', () => {
    homeUi.dragging = null;
    deskClear();
    homeUi.dragEnd = Date.now();
    railAfterDrag();
  });
}

/** How many of the staff the left panel shows before "Show all". */
const STAFF_TOP = 5;

/**
 * A hire's row in the left panel's Staff list takes another hire dragged onto it: dropped on its top half they go
 * before it, on its bottom half after it. The new order is kept on the server (staff.json), so it is the same in every
 * list and on every screen. Dropped on a PC card instead, they are moved there as before (deskDrop).
 */
function staffReorder(li, s) {
  const clear = () => li.classList.remove('rail-drop-before', 'rail-drop-after');
  const after = e => {
    const r = li.getBoundingClientRect();
    return e.clientY > r.top + r.height / 2;
  };
  li.addEventListener('dragover', e => {
    const from = homeUi.dragging;
    if (!from || from.id === s.id || !homeUi.data?.staff?.some(x => x.id === from.id)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    li.classList.toggle('rail-drop-after', after(e));
    li.classList.toggle('rail-drop-before', !after(e));
  });
  li.addEventListener('dragleave', clear);
  li.addEventListener('drop', async e => {
    const from = homeUi.dragging;
    clear();
    if (!from || from.id === s.id || !homeUi.data?.staff?.some(x => x.id === from.id)) return;
    e.preventDefault();
    const ids = staffOrder(homeUi.data.staff.map(x => x.id), from.id, s.id, after(e));
    homeUi.dragging = null;
    deskClear();
    // Shown at once in the new order, then kept; a save that fails puts the list back as the server has it.
    homeUi.data.staff = ids.map(id => homeUi.data.staff.find(x => x.id === id));
    homeUi.railLater = false;
    drawRail();
    try {
      await api('/api/staff', { action: 'order', ids });
    } catch (err) {
      sayHere($('#home-ask-say'), `The new order was not kept: ${err.message}`);
    }
    refresh();
  });
}
function deskDrop(li, x) {
  li.addEventListener('dragover', e => {
    if (!homeUi.dragging || !li.classList.contains('drop-ok')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    li.classList.add('drop-over');
  });
  li.addEventListener('dragleave', () => li.classList.remove('drop-over'));
  li.addEventListener('drop', e => {
    const s = homeUi.dragging;
    if (!s || !li.classList.contains('drop-ok')) return;
    e.preventDefault();
    homeUi.dragging = null;
    deskClear();
    railAfterDrag();
    deskGo(s, x.id, x.name ?? 'My PC');
  });
}

/** A hire dropped on a PC (or its tile pressed): the move window, or first the too-big question when nothing there fits (deskFit 'big'). */
function deskGo(s, pc, pcName) {
  const f = deskFit(s, pc);
  return f?.fit === 'big' ? deskTooBig(s, pc, pcName, f.model) : deskMove(s, pc, pcName);
}

/** RAM free on a PC now (this PC: '', or a linked PC's id), from what the page has; null when not known. */
function deskFree(pc) {
  const r = pc ? (homeUi.pcs ?? []).find(x => x.id === pc)?.memory?.ram : app.status?.hardware?.ram;
  return r?.total && typeof r.used === 'number' ? Math.max(0, r.total - r.used) : null;
}

/**
 * Every model for this hire on that PC is too big for its memory: asked what to do. Move them elsewhere (nothing
 * changes), Change model (the usual move window), or Load it anyway: model `m` is set to load even if it does not seem
 * to fit, on that PC (its run's `force`), and they are moved onto it. It loads when they are first asked something.
 */
function deskTooBig(s, pc, pcName, m) {
  const label = String(m.label || m.name).replace(/ on ".*$/, '');
  const free = deskFree(pc);
  const where = pc ? `"${pcName}"` : 'this PC';
  const box = /** @type {HTMLDialogElement} */ (el('dialog', { class: 'help desk-big-dlg', 'aria-labelledby': 'desk-big-title' }));
  const close = () => { box.close(); box.remove(); };
  const said = el('p', { class: 'hint', role: 'status' });
  const anyway = /** @type {HTMLButtonElement} */ (el('button', { class: 'btn danger', type: 'button', text: 'Load it anyway', title: `Sets ${label} to load on ${where} even if it does not seem to fit, then moves ${s.name} there. Parts of it are then read from the disk as it answers, so it can be very slow.`, onclick: async () => {
    anyway.disabled = true;
    said.textContent = `Setting ${label} to load even if it does not seem to fit…`;
    let forced = false;
    try {
      if (pc) await api('/api/network/run-set', { pc, model: String(m.id).slice(`remote:${pc}:`.length), force: true });
      else await api('/api/settings', { runModel: m.id, run: { force: true } });
      forced = true;
      said.textContent = `Moving ${s.name}…`;
      team.data = await api('/api/staff', { action: 'change', id: s.id, model: m.id, move: true });
      close();
      refresh();
    } catch (err) {
      // The setting was saved before the move failed: it stays, and is said, so nobody thinks nothing changed.
      said.textContent = forced ? `${err.message} ${label} stays set to load on ${where} even if it does not seem to fit (its settings in Models change it back).` : err.message;
      anyway.disabled = false;
    }
  } }));
  box.append(el('div', { class: 'help-body' },
    el('div', { class: 'dlg-top' }, el('h2', { id: 'desk-big-title', text: `Move ${s.name} to ${pcName}?` }),
      el('button', { class: 'btn quiet dlg-x', type: 'button', text: '✕', title: 'Close', 'aria-label': 'Close', onclick: close })),
    el('p', { text: `${label} is too big for ${where}: it needs about ${gb(m.need)}${free === null ? '' : ` and ${gb(free)} of RAM is free`}.` }),
    el('div', { class: 'team-actions' },
      el('button', { class: 'btn primary', type: 'button', text: 'Move them elsewhere', title: `${s.name} stays where they are: drag them to another PC.`, onclick: close }),
      el('button', { class: 'btn', type: 'button', text: 'Change model', title: `The move window: the other models on ${where}, or their own copied there.`, onclick: () => { close(); deskMove(s, pc, pcName); } }),
      anyway),
    said));
  box.addEventListener('cancel', close);
  document.body.append(box);
  box.showModal();
}

/** The hire the chat pane is with (their id), or null: the open chat's person, else the one picked for a new chat. */
app.chatPersonId = () => {
  const who = String(chatUi.open?.who ?? app.models?.settings?.who ?? '');
  return who.startsWith('staff:') ? who.slice(6) : null;
};

/**
 * What a hire's page says in its head (chats.js openPersonPage), for another window that shows the same card: their
 * role, the PC they are on with its state word, and their model. Null for someone not in the staff list.
 */
app.personInfo = id => {
  const s = homeUi.data?.staff?.find(x => x.id === id);
  if (!s) return null;
  const p = s.pcId ? homeUi.pcs.find(x => x.id === s.pcId) : null;
  const asleep = !!p && p.activity === 'available' && p.state === 'asleep' && !p.backupsOnly;
  return { s, info: {
    role: s.role, model: s.modelName || '', pcId: s.pcId ?? '',
    pc: p ? pcName(p.id, p.name) : s.pc || pcName('here', 'My PC'),
    word: p ? p.word ?? (asleep ? 'Asleep' : ACTIVITY_WORD[p.activity] ?? '') : s.pcId ? '' : ACTIVITY_WORD.available,
    activity: p ? (asleep ? 'asleep' : p.activity) : 'available',
  } };
};

// The office (office.js) moves people with the same window, and takes a person dragged from the left panel.
app.deskMove = (s, pc, name) => deskGo(s, pc, name);
app.deskDragging = () => homeUi.dragging;

/** The move window: the software on that PC for them (their own model first when it is there), or why there is none. */
const moveDlg = /** @type {HTMLDialogElement & { where: string, main?: any, redraw?: () => void }} */ ($('#desk-move'));
// Counts the windows closed: a copy being followed stops when its window is closed (they are then not moved).
const moveRun = { n: 0 };
// Counts the windows asked for: a window being filled stops when it is closed, or opened again for another hire or PC.
const moveTurn = { n: 0 };
moveDlg.addEventListener('close', () => { moveRun.n++; moveTurn.n++; });
/** src/calc.ts ramFit and chatNeed, so the window need not offer what the server would refuse (it checks again at the move). */
const moveFit = (need, mem) => (!mem?.ram || !need ? null : need <= (mem.vram ?? 0) + Math.max(0, mem.ram - 3 * GB) ? 'ok' : need <= ((mem.vram ?? 0) + mem.ram) * 1.05 ? 'tight' : 'no');
const moveNeed = bytes => (bytes + Math.min(bytes * 0.2, 1.5 * GB)) * 1.1 + 0.8 * GB;
/** A model's name for matching: no case, no .gguf, no punctuation. */
const moveNorm = x => String(x ?? '').toLowerCase().replace(/\.gguf$/, '').replace(/[^a-z0-9]/g, '');
// moveCap and moveWays (the move window's reasons): public/lib/movewords.js.

/** The suggested-list model (models.js POPULAR) whose file is named like this, with what Download on a linked PC needs; null if it is not there. */
async function moveCatalog(stem) {
  if (typeof POPULAR === 'undefined' || !stem) return null;
  const { sizes } = await api('/api/chatmodels/sizes', { repos: POPULAR.map(p => p.repo) });
  for (const z of sizes) {
    const m = z.error ? null : z.models?.find(x => moveNorm(x.name) === moveNorm(stem));
    if (m) return { repo: z.repo, rev: z.rev, name: m.name, bytes: m.bytes, what: m.name.replace(/\.gguf$/i, '') };
  }
  return null;
}

async function deskMove(s, pc, pcName) {
  /** @type {any} */
  let net = null;
  // This PC's models as the network list gives them: each chat model's context cost (kv), for the room it leaves.
  let mineNet = [];
  /** @type {any} */
  let cat = null;
  // Kept free besides a model sent there (src/carry.ts SPARE; the server says it with the network list).
  let spare = 2 * GB;
  // "Copy file" or "Stream on demand": chosen anew for each machine (the default is worked out when it is drawn).
  moveDlg.where = '';
  // Cancel's own word at every opening: a copy that ran in this window before left it saying Close.
  $('#desk-move-cancel').textContent = 'Cancel';
  const turn = ++moveTurn.n;
  // Closed (or asked for another hire or PC) during a wait: this one draws nothing more.
  const late = () => turn !== moveTurn.n || (!!pc && !moveDlg.open);
  try {
    // The window opens at once (the answer from the PC can take a moment), and is filled when it comes.
    const waiting = () => {
      $('#desk-move-title').textContent = `Move ${s.name} to ${pcName}`;
      $('#desk-move-line').textContent = `Asking ${pcName} what models it has…`;
      $('#desk-move-head').hidden = true;
      $('#desk-move-go').hidden = true;
      $('#desk-move-go').disabled = false;
      $('#desk-move-only').disabled = false;
      $('#desk-move-only').hidden = true;
      $('#desk-move-cancel').textContent = 'Cancel';
      $('#desk-move-sum').hidden = true;
      $('#desk-move-other').hidden = true;
      $('#desk-move-where').hidden = true;
      $('#desk-move-more').hidden = true;
      $('#desk-move-progress').hidden = true;
      $('#desk-move-fault').hidden = true;
      $('#desk-move-send').replaceChildren();
      moveDlg.dataset.id = s.id;
      if (!moveDlg.open) moveDlg.showModal();
    };
    if (pc) waiting();
    team.data = await api('/api/staff');
    // A PC just linked, or slow to answer, has no list here yet: it is asked again before anything is said about it.
    // One that answers and still lists nothing (a PC started from a Bootable USB stick has no models yet) is asked once
    // more, not four times: the window says so after a moment, not after six seconds of "Asking".
    if (pc && !deskModels(s, pc).length) {
      const answers = () => !!team.data?.pcs?.find(p => p.id === pc)?.ok;
      for (let i = 0; i < (answers() ? 1 : 4) && !deskModels(s, pc).length; i++) {
        await new Promise(r => setTimeout(r, 1500));
        if (late()) return;
        team.data = await api('/api/staff');
      }
      if (late()) return;
    }
    // What that PC lets this one do (Network's own words), and, for a model deleted here, its place in the suggested list.
    if (pc) {
      const all = await api('/api/network?known=1').catch(() => null);
      net = all?.pcs?.find(p => p.id === pc) ?? null;
      mineNet = all?.mine ?? [];
      if (all?.spare) spare = all.spare;
      // The same for a model of a linked PC with no copy of its file on this PC (that PC gone, or no longer holding it).
      const lost = s.modelGone ? s.modelWas : !s.sendId ? s.modelFile : '';
      if (lost && workOf(s) === 'chat' && !net?.fetch) cat = await moveCatalog(lost).catch(() => null);
      if (late()) return;
    }
    if (late()) return;
  } catch (err) {
    if (late()) return;
    if (moveDlg.open) moveDlg.close();
    return sayHere($('#home-ask-say'), err.message);
  }
  // Drawn again, with nothing asked again, when the other of "Copy file" and "Stream on demand" is pressed.
  const draw = () => {
  const models = deskModels(s, pc);
  const short = n => String(n ?? '').replace(/ on ".*$/, '').toLowerCase();
  // Each model against that PC's memory as a whole (the server sends ramFit; src/calc.ts): one that will not fit is
  // shown but cannot be picked, and says what it needs and what the PC has.
  const mem = pc ? team.data?.pcs?.find(p => p.id === pc) : team.data?.here;
  // One set to load even if it does not seem to fit (its `force`) can be picked: the server lets it through.
  const wontFit = c => c.ramFit === 'no' && !c.force;
  const fits = models.filter(c => !wontFit(c));
  // A hire on a linked PC's model (that PC may be gone: no name is said for it then) is matched by the model's own name.
  const same = models.find(c => short(c.name) === short(s.modelName || s.modelFile));
  $('#desk-move-fault').hidden = true;
  $('#desk-move-progress').hidden = true;
  $('#desk-move-go').disabled = false;
  delete moveDlg.dataset.busy;
  const line = $('#desk-move-line');
  const box = $('#desk-move-send');
  box.replaceChildren();
  // The model this PC can send: their own, or (a hire on a linked PC's model) this PC's copy of the same file, so a
  // hire whose PC is gone is put back on any PC with the model they had.
  const own = s.model && !String(s.model).startsWith('remote:') ? s.model : s.sendId || '';
  // Their model's file may be gone from this PC (the name then reads as a fault): the plain name is used.
  const uses = s.modelGone ? (s.modelWas || '') : (s.modelName || s.modelFile || '');
  const specs = m => (m?.ram ? `${gb(m.ram)} of RAM${m.vram ? ` · ${gb(m.vram)} of graphics-card memory` : ''}` : 'memory not known');
  const ram = mem?.ram ? `${pcName} has ${gb(mem.ram)} of RAM${mem.vram ? ` and ${gb(mem.vram)} of graphics-card memory` : ''}, 3 GB of it kept for Windows` : '';
  const kind = workOf(s);
  // A video model is not copied between PCs from here: each PC downloads its own (its Models page, Video).
  const ownC = pc && own && !s.modelGone && !same && kind !== 'video' ? (team.data?.hireChoices?.[kind] ?? []).find(c => c.id === own) ?? null : null;
  // Their model on another linked PC, not on this one (a picture hire moved to a USB node): copied
  // straight from that PC to this one (/api/network/peer-copy), as Model storage copies between two linked PCs.
  const srcPc = /^remote:([0-9a-f]{8}):/.exec(String(s.model ?? ''))?.[1] ?? '';
  const src = srcPc ? team.data?.pcs?.find(p => p.id === srcPc) : null;
  const srcName = src ? src.label ?? src.name : '';
  const peerC = pc && !ownC && !same && srcPc && srcPc !== pc && !s.modelGone && !s.pcGone && kind !== 'video' ? deskModels(s, srcPc).find(c => c.id === s.model) ?? null : null;
  // Their model as it would be on that PC: there already, copied from this PC or from the PC that has it, or downloaded there.
  const mine = same ?? ownC ?? peerC ?? (pc && cat && !same ? { bytes: cat.bytes, need: moveNeed(cat.bytes) } : null);
  const mineFit = !mine ? null : same ? (same.ramFit ?? moveFit(same.need, mem)) : moveFit(mine.need, mem);
  // How a model of this PC gets there. "Copy file": onto its drive, kept across power-off, no transfer next time.
  // "Stream on demand": into its memory (a Bootable USB or Linux node), nothing written to its drive, gone at power-off
  // and copied again when next needed. `way(bytes)` gives why each cannot be done for a file of that size ('' when it can).
  // What that PC keeps free is its own (a Bootable USB stick keeps 100 MB, not the 2 GB this PC keeps).
  const way = bytes => moveWays(net, bytes, net?.spare ?? spare, pcName, undefined, kind);
  const ways = way(ownC?.bytes ?? peerC?.bytes ?? 0);
  // The context that PC leaves room for with this model, from the model file's own layout (this PC's copy).
  const ctxOf = c => { const m = c ? mineNet.find(x => x.kind === 'chat' && x.id === c.id) : null; return m ? ctxRoomWords(m.bytes, m.kv, m.trained, mem?.ram) : ''; };
  const canChoose = !!pc && (kind === 'chat' || kind === 'image') && !net?.send;
  // Stream on demand where that PC can hold it, else Copy file (the one that cannot says why on its button).
  if (!canChoose) moveDlg.where = 'drive';
  else if (!moveDlg.where || ways[moveDlg.where]) moveDlg.where = !ways.memory ? 'memory' : 'drive';
  const where = moveDlg.where;
  // The one thing Continue does: keep their model (it is there and fits), copy it there from this PC, or download it there.
  const notes = [];
  /** @type {any} */
  let main = null;
  if (same && !wontFit(same)) main = { how: 'pick', model: same.id, uses };
  else if (ownC && net?.send) notes.push(`Copying ${uses} to ${pcName} is not offered: ${moveCap(net.send)}`);
  else if (ownC && mineFit !== 'no' && ways[where]) notes.push(`${where === 'memory' ? 'Streaming' : 'Copying'} ${uses} to ${pcName} is not offered: ${ways[where]}`);
  else if (ownC && mineFit !== 'no') main = { how: 'send', send: own, uses };
  else if (pc && cat && !same && net?.fetch) notes.push(`Downloading ${uses} on ${pcName} is not offered: ${moveCap(net.fetch)}`);
  else if (pc && cat && !same && mineFit !== 'no') main = { how: 'fetch', uses };
  // From the PC that has it: onto that PC's drive only (streaming goes from this PC's own copy, and it has none).
  const peerWhy = !peerC ? '' : mineFit === 'no' ? `${uses} needs about ${gb(peerC.need)}: more than ${pcName}'s memory.` : net?.send ? moveCap(net.send) : ways.drive ? ways.drive : src?.ok === false ? `${srcName} is not answering now.` : '';
  if (peerC && !main && !peerWhy) main = { how: 'peer', from: srcPc, model: s.model, uses };
  // A PC that does not answer has no known free space: nothing is offered until it does.
  const offline = !!pc && !!ownC && mem?.ok === false;
  if (offline) main = null;
  $('#desk-move-title').textContent = main && uses ? `Loading ${uses} on ${pcName}` : `Move ${s.name} to ${pcName}`;
  // The model on the left, the machine on the right, and under them the sum: what the model needs against what it has.
  $('#desk-move-head').hidden = !uses;
  $('#desk-move-m-name').textContent = uses;
  $('#desk-move-m-size').textContent = mine?.bytes ? `${gb(mine.bytes)} file${same ? `, ${same.memory ? 'in the memory of' : 'on'} ${pcName}` : ownC ? ', on this PC' : peerC ? `, on ${srcName}` : ', to download'}` : `${s.name}'s model`;
  $('#desk-move-pc-name').textContent = pcName;
  $('#desk-move-pc-specs').textContent = specs(mem);
  const sum = $('#desk-move-sum');
  const parts = mine?.need ? (mine.need > mine.bytes ? `model ${gb(mine.bytes)} + context ${gb(mine.need - mine.bytes)} = ${gb(mine.need)}` : `it needs ${gb(mine.need)}`) : '';
  // Memory is only half of it: a model copied there lands on its drive (not when it is streamed into memory).
  const driveNo = !!ownC && !same && !!ways.drive && mineFit !== 'no' && where === 'drive';
  sum.hidden = !parts || !mem?.ram;
  sum.classList.toggle('fault', mineFit === 'no');
  sum.textContent = mineFit === 'no'
    ? `This machine has ${specs(mem)}: ${parts}. Unable to load this model: select a different model, or move to another machine.`
    : `${moveCap(parts).replace(/\.$/, '')}, and ${pcName} has ${specs(mem)}${mineFit === 'tight' ? ': a tight fit' : mineFit === 'ok' ? (driveNo ? ': it fits in its memory, but not on its drive' : ': it fits') : ''}.`;
  const big = fits.length ? models.filter(wontFit) : [];
  if (big.length) notes.push(`Not offered, too big for ${pcName}${mem?.ram ? ` (${gb(mem.ram)} of RAM, 3 GB of it kept for Windows${mem.vram ? `, and ${gb(mem.vram)} of graphics-card memory` : ''})` : ''}: ${big.map(c => `${c.name.replace(/ on ".*?"/, '').replace(/ \(.*\)$/, '')} needs about ${gb(c.need)}`).join('; ')}.`);
  // What is wrong, when something is, in words.
  const what = s.modelGone && uses ? `${uses}, ${s.name}'s model, was deleted from this PC, and ${pcName} does not have it.` : s.pcGone && uses ? `${uses}, ${s.name}'s model, was on a PC that is no longer linked, and ${pcName} does not have it.` : uses ? `${s.name} uses ${uses}, which ${pcName} does not have.` : !s.model ? `${s.name} has no model picked.` : `${pcName} does not have ${s.name}'s software.`;
  // Their own model cannot get there by any way offered: no room on its drive (and none in its memory for a chat model).
  const blocked = !main && !!ownC && mineFit !== 'no' && !net?.send && !!ways[where] && net?.free != null && (where === 'drive' || !!ways.drive);
  if (main?.how === 'pick') line.textContent = `${pcName} has ${uses}: ${s.name} keeps the same software there.`;
  else if (main?.how === 'send' && where === 'memory') line.replaceChildren(what, el('br'), `Moving streams ${kind === 'image' ? `${uses} (every file of it)` : 'it'} from this PC into the memory of ${pcName} (${gb(ownC.bytes)}${net?.memFree != null ? `, ${gb(net.memFree)} free there` : ''}${ctxOf(ownC) ? `: that leaves room for ${ctxOf(ownC)}` : ''}). Nothing is written to its drive: it is gone when ${pcName} is turned off, and is copied again when next needed. ${s.name} moves when it has arrived.`);
  else if (main?.how === 'send') line.replaceChildren(what, el('br'), `Moving copies it from this PC over your network (${gb(ownC.bytes)}). It stays on this PC too, and ${s.name} moves when it has arrived.`);
  else if (main?.how === 'peer') line.replaceChildren(what, el('br'), `Moving copies it straight from ${srcName} to ${pcName} over your network (${gb(peerC.bytes)}), onto its drive; nothing passes through this PC. It stays on ${srcName} too, and ${s.name} moves when it has arrived.`);
  else if (peerC) line.replaceChildren(what, el('br'), `It is on ${srcName}. Copying it from there is not possible now: ${peerWhy}`);
  else if (main?.how === 'fetch') line.replaceChildren(what, el('br'), `Moving has ${pcName} download it (${gb(cat.bytes)}) from Hugging Face itself; nothing passes through this PC. ${s.name} moves when it has arrived.`);
  else if (kind === 'video' && pc && net?.videoWhy) line.textContent = `${what} ${net.videoWhy}`;
  else if (blocked) {
    const sp = net?.spare ?? spare;
    const drive = `${pcName}'s drive has ${gb(net.free)} free; ${uses} needs ${gb(ownC.bytes)}${sp ? ` with ${gb(sp)} kept free besides` : ''}.`;
    const stream = kind === 'video' ? net?.videoWhy || "Video can't be streamed to a USB node: making a video needs room on its drive to write the file. Copy the model to its drive if there is room, or pick another PC." : ways.memory ? `Streaming it into memory is not possible either: ${ways.memory}` : '';
    line.textContent = [what, drive, stream, `Free space on ${pcName} (Network, ${pcName}, Free up space) or pick another PC.`].filter(Boolean).join(' ');
    box.append(el('button', { class: 'btn primary', type: 'button', text: `Free up space on ${pcName}`, onclick: () => { moveDlg.close(); app.openCleanup?.({ pc, wanted: { name: uses, bytes: ownC.bytes } }); } }));
  } else if (offline) {
    line.textContent = `${what} ${pcName} is not answering, so its free space is not known. Check it is on, then try again.`;
    box.append(el('button', { class: 'btn primary', type: 'button', text: 'Try again', onclick: () => deskMove(s, pc, pcName) }));
  } else if (same) line.textContent = `${pcName} has ${uses}, but it needs about ${gb(same.need)} and ${ram || 'that PC has less'}.`;
  else if (models.length && !fits.length) line.textContent = `None of the models on ${pcName} fits its memory${ram ? ` (${ram})` : ''}. Send a smaller model there first, or move ${s.name} to a PC with more memory.`;
  else if (fits.length || mine) line.textContent = what;
  else if (!pc) line.textContent = `This PC has no ${KIND_WORD[workOf(s)]} models yet.`;
  else line.textContent = team.data?.pcs?.find(p => p.id === pc)?.ok ? `${pcName} has no ${KIND_WORD[workOf(s)]} models yet. Send one there from Models.` : `${pcName} is not answering just now. Check it is on, then try again.`;

  // Under "Load a different model?": the machines that fit this model on the left, the models that fit this machine on
  // the right, as tiles. One click changes the machine or the model; each tile says what it costs (there already, or a
  // copy of so many GB over the network).
  const tile = (name, sub, cost, o = {}) => el('button', { class: `move-tile${o.off ? ' off' : ''}`, type: 'button', disabled: !!o.off, title: o.title ?? '', onclick: o.onclick },
    el('strong', { text: name }), el('span', { class: 'hint', text: sub }), el('span', { class: 'move-cost', text: cost }));
  const plain = c => (c.label ?? c.name).replace(/ on ".*?"/, '').replace(/ \((loads there when asked|loaded there)\)/, '');
  const family = x => moveNorm(x).match(/^[a-z]+/)?.[0] ?? '';
  const pcTiles = [];
  const modelTiles = [];
  let sendTiles = 0;
  if (kind !== 'video') {
    const need = mine?.need ?? 0;
    const places = [{ id: '', name: 'This PC', mem: team.data?.here, ok: true }, ...(team.data?.pcs ?? []).map(p => ({ id: p.id, name: p.label ?? p.name, mem: p, ok: p.ok, away: p.away }))];
    for (const x of places) {
      // Not the machine this window is for, nor the one they work on now.
      if (x.id === (pc || '') || (!s.pcGone && !s.modelGone && x.id === (s.pcId || ''))) continue;
      const has = uses ? deskModels(s, x.id).find(c => short(c.name) === short(uses)) : null;
      const fit = has ? (has.ramFit ?? moveFit(has.need, x.mem)) : need ? moveFit(need, x.mem) : null;
      if (!fit || fit === 'no' || (!has && !(x.id && own))) continue;
      const off = !x.ok || !!x.away;
      pcTiles.push(tile(x.name, specs(x.mem), off ? (x.away ? 'In use by its owner' : 'Off now') : `${has ? 'Has it' : `Copy ${gb(mine?.bytes ?? 0)}`}${fit === 'tight' ? ', tight fit' : ''}`,
        { off, title: `Move ${s.name} to ${x.name}`, onclick: () => { if (!moveDlg.dataset.busy) deskMove(s, x.id, x.name); } }));
    }
    const there = fits.filter(c => c !== same).map(c => ({ c, cost: `${c.loaded ? 'On it, loaded' : 'On it'}${c.memory ? ', in memory' : ''}`, act: { how: 'pick', model: c.id, uses: plain(c) } }));
    const names = new Set(models.map(c => short(c.name)));
    const local = pc && !net?.send ? deskModels(s, '').filter(c => c.id !== own && !names.has(short(c.name)) && c.bytes && moveFit(c.need, mem) !== 'no' && !String(c.id).startsWith('ollama:')) : [];
    // One that cannot get there the chosen way (no room on its drive, or in its memory) is shown, and cannot be pressed.
    const all = [...there, ...local.map(c => ({ c, off: way(c.bytes)[where] ? (where === 'memory' ? 'No room in its memory' : 'No room on its drive') : '', cost: `${where === 'memory' ? 'Stream' : 'Copy'} ${gb(c.bytes)}`, act: { how: 'send', send: c.id, uses: plain(c) } }))];
    sendTiles = local.length;
    // The likeliest first: the same family as their model, then the biggest that fits.
    const fam = family(uses);
    all.sort((a, b) => Number(family(plain(b.c)) === fam) - Number(family(plain(a.c)) === fam) || (b.c.bytes ?? 0) - (a.c.bytes ?? 0));
    for (const t of all.slice(0, 8)) {
      const fit = t.c.ramFit ?? moveFit(t.c.need, mem);
      modelTiles.push(tile(plain(t.c), t.c.bytes ? `${gb(t.c.bytes)} file, needs ${gb(t.c.need)}` : '', t.off || `${t.cost}${fit === 'tight' ? ', tight fit' : ''}`,
        { off: !!t.off, title: t.off ? way(t.c.bytes)[where] : `${t.act.how === 'send' ? (where === 'memory' ? 'Stream it there, then put' : 'Copy it there, then put') : 'Put'} ${s.name} on ${plain(t.c)} on ${pcName}`, onclick: () => moveGo(t.act) }));
    }
  }
  const other = $('#desk-move-other');
  // Nothing to choose (every tile greyed, or none): the list is not shown, the line above says why.
  other.hidden = !pcTiles.some(t => !t.disabled) && !modelTiles.some(t => !t.disabled);
  other.open = !main;
  $('#desk-move-pcs-title').textContent = uses ? `Machines that fit ${uses}` : 'Other machines';
  $('#desk-move-pcs').replaceChildren(...(pcTiles.length ? pcTiles : [el('p', { class: 'hint', text: uses ? 'No other linked machine fits it.' : 'None.' })]));
  $('#desk-move-models-title').textContent = `Models that fit ${pcName}`;
  $('#desk-move-models').replaceChildren(...(modelTiles.length ? modelTiles : [el('p', { class: 'hint', text: 'No other model fits it.' })]));

  // The two ways, shown when a model of this PC would be sent there: the chosen one marked, one that cannot be done
  // greyed with its reason.
  $('#desk-move-where').hidden = !(canChoose && (!!ownC || sendTiles > 0));
  for (const [k, say] of [['drive', 'Kept on its drive across power-off: no transfer next time.'], ['memory', 'Held in its memory, nothing written to its drive. Gone at power-off, and copied again when next needed.']]) {
    const b = /** @type {HTMLButtonElement} */ ($(`#desk-move-${k}`));
    b.setAttribute('aria-checked', String(where === k));
    b.disabled = !!ways[k];
    b.classList.toggle('off', !!ways[k]);
    $(`#desk-move-${k}-say`).textContent = ways[k] || say;
  }
  radioRove($('#desk-move-where'));
  // Their model on another linked PC: Copy (greyed with why when it cannot be done), Stream (greyed: only this PC's own
  // copy streams), and Choose another model (the list below when it has any, else their profile, where a model is picked).
  if (peerC) {
    moveDlg.where = 'drive';
    $('#desk-move-where').hidden = true;
    const choices = el('div', { class: 'team-actions', 'data-move': 'peer' },
      el('button', { class: 'btn', type: 'button', text: `Copy model to ${pcName}`, disabled: !main, title: peerWhy || `Copies ${uses} (${gb(peerC.bytes)}) from ${srcName} to ${pcName}'s drive, then moves ${s.name}`, onclick: () => moveGo(main) }),
      el('button', { class: 'btn', type: 'button', text: 'Stream model', disabled: true, title: `Streaming sends this PC's own copy into ${pcName}'s memory, and this PC has no copy of ${uses}. Copy it instead, or copy it to this PC first (Model storage).` }),
      el('button', { class: 'btn', type: 'button', text: 'Choose another model', onclick: () => {
        const o = /** @type {HTMLDetailsElement} */ ($('#desk-move-other'));
        if (!o.hidden) { o.open = true; o.scrollIntoView({ block: 'nearest' }); return; }
        moveDlg.close();
        app.editStaff?.(s.id);
      } }));
    box.append(choices);
    $('#desk-move-sum').hidden = !parts || !mem?.ram;
  }
  const dead = !main && !modelTiles.length;
  if (pc && dead && !models.length) box.append(el('button', { class: 'btn', type: 'button', text: 'Try again', onclick: () => deskMove(s, pc, pcName) }));
  // It answers and has none: Models is where one is sent there.
  if (pc && dead && !models.length && mem?.ok && !peerC) box.append(el('button', { class: 'btn primary', type: 'button', text: 'Open Models', onclick: () => { moveDlg.close(); app.openModels(); } }));
  if (!pc && !models.length) box.append(el('button', { class: 'btn', type: 'button', text: 'Get models', onclick: () => { moveDlg.close(); app.openModels(); } }));
  $('#desk-move-more-body').replaceChildren(...notes.map(t => el('p', { class: 'hint', text: t })));
  $('#desk-move-more').hidden = !notes.length;
  $('#desk-move-more').open = false;
  moveDlg.main = main;
  moveDlg.dataset.kind = kind;
  moveDlg.dataset.pc = pc || '';
  moveDlg.dataset.pcName = pcName;
  moveDlg.dataset.cat = cat ? JSON.stringify(cat) : '';
  $('#desk-move-go').hidden = !main;
  // A chat hire: "Move and load model" loads it there at once; "Move only" moves them, and it loads at the first message.
  const loadable = !!main && kind === 'chat';
  $('#desk-move-go').textContent = loadable ? 'Move and load model' : 'Continue';
  $('#desk-move-only').hidden = !loadable;
  if (main?.how === 'peer') $('#desk-move-go').hidden = true;
  if (main?.how === 'send' && !loadable && ownC) $('#desk-move-go').textContent = `${where === 'memory' ? 'Stream' : 'Copy'} ${uses} to ${pcName} (${gb(ownC.bytes)}) and move ${s.name}`;
  moveDlg.dataset.id = s.id;
  if (!moveDlg.open) moveDlg.showModal();
  };
  moveDlg.redraw = draw;
  draw();
}
$('#desk-move-cancel').addEventListener('click', () => moveDlg.close());
// "Copy file" or "Stream on demand": the window is drawn again for the one pressed (not while a copy runs).
for (const k of ['drive', 'memory']) {
  $(`#desk-move-${k}`).addEventListener('click', () => {
    if (moveDlg.dataset.busy || moveDlg.where === k) return;
    moveDlg.where = k;
    moveDlg.redraw?.();
  });
}

/** Starts the copy or download, shows how far it is, and moves them when the model is listed on that PC (its id there is given back). Closing the window ends it with them where they were. */
async function moveAfter(run, start, who, pcName, uses, matches) {
  // In progress: the window shows only the copy (how far, and the time left) and that it may be closed meanwhile.
  const first = who.split(/\s+/)[0];
  const busy = start.body.hire
    ? `Safe to close this window: it carries on in the background, and ${first} moves to ${pcName} when it has arrived.`
    : 'Safe to close this window: it carries on in the background (Network shows how far it is).';
  for (const id of ['#desk-move-head', '#desk-move-sum', '#desk-move-where', '#desk-move-other', '#desk-move-go', '#desk-move-only']) $(id).hidden = true;
  $('#desk-move-line').textContent = busy;
  $('#desk-move-cancel').textContent = 'Close';
  $('#desk-move-title').textContent = `In progress: ${uses} to ${pcName}`;
  const say = text => { const p = $('#desk-move-progress'); p.textContent = text; p.hidden = false; };
  // The time left, from the speed since the first reading (said once a few seconds of it are known).
  /** @type {{ at: number, done: number } | null} */
  let since = null;
  const left = t => {
    if (!t.bytes || !t.done) return '';
    const now = Date.now();
    if (!since) since = { at: now, done: t.done };
    const secs = (now - since.at) / 1000;
    if (secs < 4 || t.done <= since.done) return '';
    const rest = ((t.bytes - t.done) / ((t.done - since.done) / secs));
    return rest < 60 ? ' · under a minute left' : ` · about ${Math.round(rest / 60)} min left`;
  };
  const stage = t => {
    const pct = t.bytes ? ` ${Math.min(99, Math.floor((t.done / t.bytes) * 100))}%` : '';
    if (t.queued) return `${uses}: waiting for its turn…`;
    return `${t.kind === 'fetch' ? `${pcName} is downloading` : start.body.where === 'memory' ? `Streaming into the memory of ${pcName}:` : `Copying to ${pcName}:`} ${uses}${pct}${left(t)}…`;
  };
  say('Starting…');
  const answer = await api(start.path, start.body);
  // A copy between two linked PCs runs on the one it goes to: its transfer comes back under peerCopy, and `state` asks it.
  const started = answer.transfer ?? answer.peerCopy?.transfer;
  if (!started) throw new Error(`${uses} did not start. ${who} stays where they are.`);
  if (run !== moveRun.n) return null;
  say(stage(started));
  let t = started;
  while (t.state === 'working') {
    await new Promise(r => setTimeout(r, 2000));
    if (run !== moveRun.n) return null;
    try {
      t = (start.state ? await start.state() : (await api('/api/network/transfers')).transfers.find(x => x.id === started.id)) ?? { ...started, state: 'failed', said: 'TOMLIN was restarted while it worked.' };
    } catch {
      // TOMLIN did not answer just now: asked again.
    }
    if (t.state === 'working') say(stage(t));
  }
  if (t.state !== 'done') throw new Error(`${t.said || 'The copy did not finish.'} ${who} stays where they are.`);
  // The model is on that PC; it is listed here when that PC next says what it has (asked again until it does).
  say(`${uses} has arrived. Waiting for ${pcName} to list it…`);
  for (let i = 0; i < 30; i++) {
    team.data = await api('/api/staff');
    if (run !== moveRun.n) return null;
    const hit = deskModels({ kind: moveDlg.dataset.kind }, moveDlg.dataset.pc).find(matches);
    if (hit) {
      say(`Moving ${who}…`);
      team.data = await api('/api/staff', { action: 'change', id: moveDlg.dataset.id, model: hit.id, move: true });
      return hit.id;
    }
    await new Promise(r => setTimeout(r, 2000));
    if (run !== moveRun.n) return null;
  }
  throw new Error(`${uses} has arrived on ${pcName}, but it is not listed there yet. ${who} stays where they are: try Move again in a moment.`);
}

/**
 * They are on a linked PC now: that PC is asked to load their chat model at once, and the load is followed here, so the
 * first message does not wait for it. Gives back what to say when it did not load ('' when it did, or when that PC runs
 * a TOMLIN from before this: there it loads at the first message). Closing the window stops the watching, not the load.
 */
async function moveLoad(run, pc, ref, uses, pcName) {
  const model = /^remote:[0-9a-f]{8}:(.+)$/.exec(String(ref ?? ''))?.[1];
  if (!model) return '';
  const p = $('#desk-move-progress');
  p.textContent = `Loading ${uses} on ${pcName}…`;
  p.hidden = false;
  let a;
  try {
    a = await api('/api/network/load', { pc, model });
    // Up to 20 minutes: a big model read from a slow disk.
    for (let i = 0; a.state === 'loading' && i < 600; i++) {
      await new Promise(r => setTimeout(r, 2000));
      if (run !== moveRun.n) return '';
      a = await api('/api/network/load', { pc, model, only: 'state' }).catch(() => a);
    }
  } catch (err) {
    a = { state: 'failed', error: err.message };
  }
  if (a.state === 'failed') return `${uses} did not load on ${pcName}: ${a.error || 'it gave no reason.'}`;
  return a.state === 'loading' ? `${uses} is still loading on ${pcName}.` : '';
}

/** One press: Continue (their own model: kept, copied there or downloaded there) or a model tile (that model, copied there first when it is not on that PC). */
async function moveGo(act, load = true) {
  if (!act || moveDlg.dataset.busy) return;
  const go = $('#desk-move-go');
  go.disabled = true;
  $('#desk-move-only').disabled = true;
  moveDlg.dataset.busy = '1';
  $('#desk-move-fault').hidden = true;
  const run = moveRun.n;
  const { pcName, pc, kind } = moveDlg.dataset;
  const moved = moveDlg.dataset.id;
  let there = null;
  try {
    const who = team.data?.staff?.find(x => x.id === moved)?.name ?? 'They';
    if (act.how === 'pick') {
      team.data = await api('/api/staff', { action: 'change', id: moved, model: act.model, move: true });
      there = act.model;
    } else if (act.how === 'send') {
      const file = moveNorm(act.send);
      there = await moveAfter(run, { path: '/api/network/send', body: { pc, kind, model: act.send, ...(kind === 'chat' ? { hire: moved } : {}), ...(moveDlg.where === 'memory' && (kind === 'chat' || kind === 'image') ? { where: 'memory' } : {}) } }, who, pcName, act.uses, c => c.id === `remote:${pc}:${act.send}` || moveNorm(c.id).endsWith(file));
    } else if (act.how === 'peer') {
      // Straight from the PC that has it: the copy runs on the PC it goes to, and is asked how far it is there.
      const model = String(act.model).replace(/^remote:[0-9a-f]{8}:/, '');
      const ask = { from: act.from, to: pc, kind, model };
      const file = moveNorm(model);
      there = await moveAfter(run, { path: '/api/network/peer-copy', body: ask, state: async () => (await api('/api/network/peer-copy', { ...ask, action: 'state' })).peerCopy?.transfer }, who, pcName, act.uses, c => c.id === `remote:${pc}:${model}` || moveNorm(c.id).endsWith(file));
    } else {
      const c = JSON.parse(/** @type {string} */ (moveDlg.dataset.cat));
      there = await moveAfter(run, { path: '/api/network/fetch', body: { pc, kind: 'chat', repo: c.repo, rev: c.rev, name: c.name, what: c.what } }, who, pcName, act.uses, m => moveNorm(m.id).endsWith(moveNorm(c.name)) || moveNorm(m.name).includes(moveNorm(c.name)));
    }
    if (run !== moveRun.n) return;
    // On a linked PC: their chat model is loaded there now, not at the first message (Move only: at the first message).
    // On this PC: the load is started, and the bar at the top shows how far it is.
    if (load && !pc && kind === 'chat' && there) await loadModel(there, {}).catch(() => undefined);
    const notLoaded = load && pc && kind === 'chat' && there ? await moveLoad(run, pc, there, act.uses, pcName) : '';
    if (run !== moveRun.n) return void refresh();
    if (notLoaded) {
      // They are moved all the same: said, with the window left open to read it.
      await refresh();
      $('#desk-move-progress').hidden = true;
      $('#desk-move-fault').textContent = `${who} is on ${pcName} now. ${notLoaded} It loads when ${who} is first asked something.`;
      $('#desk-move-fault').hidden = false;
      go.hidden = true;
      $('#desk-move-only').hidden = true;
      $('#desk-move-other').hidden = true;
      return;
    }
    moveDlg.close();
    // The lists are read again (Edit staff too, when it is open behind), and a model never speed tested on the PC they
    // are on now gets the test offered (team.js afterMove, offerTest). Not waited for: the offer waits on an answer, and
    // the next move window's buttons stayed greyed until it had one (11 Dec 2026, Molly could not be moved again).
    void (app.afterMove ? app.afterMove(moved) : refresh()).catch(() => undefined);
  } catch (err) {
    if (run !== moveRun.n) return;
    $('#desk-move-progress').hidden = true;
    $('#desk-move-fault').textContent = err.message;
    $('#desk-move-fault').hidden = false;
  } finally {
    // Only this run's window is set free: one closed and opened again since (another hire, another PC) has its own,
    // and its Continue must not be pressable while its own move runs.
    if (run === moveRun.n) {
      go.disabled = false;
      $('#desk-move-only').disabled = false;
      delete moveDlg.dataset.busy;
    }
  }
}
$('#desk-move-go').addEventListener('click', () => moveGo(moveDlg.main));
$('#desk-move-only').addEventListener('click', () => moveGo(moveDlg.main, false));

// Two formatters made once: toLocaleString makes a new one on every call, which cost 0.8 s over 2,000 chats.
const TIME_ONLY = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' });
const DAY_TIME = new Intl.DateTimeFormat([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const timeText = iso => {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  return (today ? TIME_ONLY : DAY_TIME).format(d);
};

// keepFocus (a list drawn again with the keyboard kept on its row): public/lib/keepfocus.js.
