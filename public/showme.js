// @ts-check
// Chat help's show_me (docs/PLAN-2026-12-17-CHAT-HELP.md): opens the page a place is on, scrolls to it and makes it glow
// for a few seconds. Never clicks, never changes a value, never moves the mouse: a page opens by the same functions the
// Settings menu uses, a closed fold (<details>) or the chat's Options menu is shown the way the app shows it, and that is
// all. The places are in help/places.json, the one list the server (src/helpplaces.ts) reads too.
'use strict';

/**
 * @typedef {{ place: string, open: string, spot: string, panel?: string, also?: string[], builtBy?: string }} Place
 */

/** @type {Place[] | null} */
let showMePlaces = null;
/** The map, read once (the page's own folder: help/places.json). */
const showMeReady = fetch('help/places.json')
  .then(r => (r.ok ? r.json() : { places: [] }))
  .then(m => { showMePlaces = Array.isArray(m?.places) ? m.places : []; return showMePlaces; })
  .catch(() => { showMePlaces = []; return showMePlaces; });

/** A place name as compared: small letters, one space, the parts split on >, comma, slash or ›. */
const showMeKey = (/** @type {string} */ s) => String(s ?? '').toLowerCase().replace(/&/g, ' and ').split(/\s*(?:>|›|,|\/)\s*/).map(p => p.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' > ');

/** @returns {Place | null} the place by its name or another name it has (the server has the looser match, placeOf). */
function showMeFind(/** @type {string} */ asked) {
  const key = showMeKey(asked);
  if (!key || !showMePlaces) return null;
  return showMePlaces.find(p => showMeKey(p.place) === key)
    ?? showMePlaces.find(p => (p.also ?? []).some(a => showMeKey(a) === key))
    ?? (() => {
      // A missing first part ("Network" for "Settings > Network"), only when one place ends that way.
      const ends = showMePlaces.filter(p => showMeKey(p.place).endsWith(` > ${key}`));
      return ends.length === 1 ? ends[0] : null;
    })();
}

/** How each page opens: the same calls the Settings menu, the left panel and the top bar make (homeview.js, home.js). */
/** @type {Record<string, () => unknown>} */
const SHOW_ME_OPEN = {
  '': () => undefined,
  rail: () => undefined,
  // @ts-ignore: home.js's setView, a page-wide function
  home: () => globalThis.setView?.('home'),
  chat: () => app.showPanes?.(),
  help: () => app.openHelp?.(),
  settings: () => app.openSettings?.(),
  hire: () => app.openHire?.({ page: true, fromMenu: true }),
  allstaff: () => app.seeAllStaff?.(),
  agents: () => app.openAgents?.(),
  roles: () => app.openRoles?.(),
  mcp: () => app.openMcp?.(),
  memory: () => app.openMemory?.('team', { choose: true }),
  models: () => app.openModels?.(),
  thispc: () => app.openThisPc?.(),
  addpc: () => app.openAddPc?.(),
  usb: () => app.openUsb?.(),
  nodes: () => app.openNodes?.(),
  manage: () => app.openManage?.(),
  cluster: () => app.openCluster?.(),
  storage: () => app.openStorage?.(),
  modelstore: () => app.openModelStore?.(),
  'modelstore-backups': () => { app.openModelStore?.(); app.modelStoreTab?.('backups'); },
  guests: () => app.openGuests?.(),
  updates: () => app.openUpdateInstall?.(),
  data: () => app.openDataLock?.(),
  perms: () => app.openPermissions?.(),
  api: () => app.openApps?.(),
  colours: () => app.openColours?.(),
  planner: () => app.openPlanner?.(),
  queue: () => app.openQueuePage?.(),
  allchats: () => app.openAllChats?.(),
};

/** On screen: drawn with a size (not in a closed page, a hidden part or a closed window). */
const showMeShown = (/** @type {Element} */ e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';

/** Shows the closed part the spot sits in: the chat's Options menu, and any closed fold round it. Nothing is pressed. */
function showMeUnfold(/** @type {Place} */ p, /** @type {Element} */ spot) {
  if (p.panel === 'options') {
    const menu = document.getElementById('chat-options-menu');
    // As app.js showOptions(true) does.
    if (menu?.hidden) {
      menu.hidden = false;
      document.getElementById('chat-options-open')?.setAttribute('aria-expanded', 'true');
    }
  }
  // A fold round the spot (the gear beside Connect, a "Type its address instead"), opened as the app opens the gear.
  for (let d = spot.parentElement?.closest('details'); d; d = d.parentElement?.closest('details')) {
    if (!(/** @type {HTMLDetailsElement} */ (d)).open) /** @type {HTMLDetailsElement} */ (d).open = true;
  }
}

let showMeLit = /** @type {Element | null} */ (null);
let showMeTimer = 0;
let showMeWatch = 0;

/** Scrolls the spot into view and makes it glow for about 4 seconds (style.css .show-me). */
function showMeGlow(/** @type {Element} */ spot) {
  if (showMeLit) showMeLit.classList.remove('show-me');
  clearTimeout(showMeTimer);
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  spot.scrollIntoView({ block: 'center', inline: 'nearest', behavior: still ? 'auto' : 'smooth' });
  spot.classList.add('show-me');
  showMeLit = spot;
  showMeTimer = setTimeout(() => { spot.classList.remove('show-me'); if (showMeLit === spot) showMeLit = null; }, 4000);
}

/**
 * Opens the place's page and, once the spot is on screen (a page that reads the server first takes a moment), scrolls to
 * it and makes it glow. `done` is told whether it glowed (within 3 seconds).
 * @returns {boolean} false when the place is not known or its spot is not on the page
 */
function showMeRun(/** @type {string} */ place, /** @type {(lit: boolean) => void} */ done) {
  const p = showMeFind(place);
  if (!p) return (done(false), false);
  // A window open over the page would cover it. A window shown as a page (Hire staff, All staff, API) is left to the
  // page change itself, which closes it the way the app does.
  for (const d of /** @type {NodeListOf<HTMLDialogElement>} */ (document.querySelectorAll('dialog[open]'))) if (!d.classList.contains('as-page')) d.close();
  try {
    const r = SHOW_ME_OPEN[p.open]?.();
    if (r instanceof Promise) r.catch(() => undefined);
  } catch {
    // A page that could not open: the spot is looked for all the same, and false said when it is not there.
  }
  const spot = document.querySelector(p.spot);
  if (!spot) return (done(false), false);
  // In a part hidden now (This PC's node setup while the node is off): looked for all the same, since a page that reads
  // the server first may show it in a moment, but said as not there. showMeWhenReady says what came of it.
  const hiddenNow = !!spot.closest('[hidden]:not(#chat-options-menu)');
  // The left panel on a narrow window is a page of its own.
  // @ts-ignore: home.js's setView
  if (p.open === 'rail' && !showMeShown(spot)) globalThis.setView?.('rail');
  showMeUnfold(p, spot);
  clearInterval(showMeWatch);
  const started = Date.now();
  const look = () => {
    // Opened again each look: a press elsewhere (the one that asked) closes the Options menu as a menu does.
    showMeUnfold(p, spot);
    if (showMeShown(spot)) {
      clearInterval(showMeWatch);
      showMeGlow(spot);
      done(true);
    } else if (Date.now() - started > 3000) {
      clearInterval(showMeWatch);
      done(false);
    }
  };
  showMeWatch = setInterval(look, 100);
  setTimeout(look, 0);
  return !hiddenNow;
}

/**
 * show_me in the page: opens the page, scrolls to the spot and makes it glow for a few seconds.
 * @param {string} place a place name the map knows (help/places.json; src/helpplaces.ts placeOf gives its own spelling)
 * @returns {boolean} whether the place was found on the page (false: unknown, the map not read yet, or the spot not there)
 */
function showMe(place) {
  return showMeRun(place, () => undefined);
}

/**
 * The same, waiting for the map and for the spot to be on screen.
 * @param {string} place
 * @returns {Promise<boolean>} whether the spot glowed
 */
async function showMeWhenReady(place) {
  await showMeReady;
  return new Promise(done => { showMeRun(place, done); });
}

// @ts-ignore: the app's shared object (app.js)
if (typeof app !== 'undefined') {
  app.showMe = showMe;
  app.showMeWhenReady = showMeWhenReady;
  app.showMePlaces = () => showMePlaces ?? [];
}
