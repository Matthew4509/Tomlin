// @ts-check
// Mute: quiet, not stopped. Mute a chat or a staff member (right-click its row in the left panel, or the
// chat's … menu), or everything (the bell in the top bar), for 1 hour, until
// tomorrow morning or until unmuted. A muted row shows a bell with a line and "Muted until …"; its number becomes a
// grey dot. Work carries on and still lands in Urgent on Home. The server keeps the mutes (/api/mute, src/mute.ts)
// and words the times. Uses app.js's helpers (el, api, $) and home.js's (homeUi, drawRail, refresh).
'use strict';

const BELL = 'M12 22a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22Zm7-6V11a7 7 0 0 0-5.5-6.84V3.5a1.5 1.5 0 0 0-3 0v.66A7 7 0 0 0 5 11v5l-2 2v1h18v-1l-2-2Z';
/** A bell; struck through when muted (a shape, not colour alone). */
/**
 * The top bar's Mute all: a speaker, with sound waves when sound is on and a cross when everything is muted (a bell
 * read as notifications only, and Mute all is TOMLIN's sounds too).
 */
function speakerIcon(off, size = 18) {
  const ns = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(ns, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': 'true', focusable: 'false', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) s.setAttribute(k, String(v));
  const add = d => {
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('d', d);
    s.append(p);
  };
  add('M4 9h4l5-4v14l-5-4H4z');
  if (off) {
    add('M16 9l5 6');
    add('M21 9l-5 6');
  } else {
    add('M16 9.5a3.5 3.5 0 0 1 0 5');
    add('M18.5 7a7 7 0 0 1 0 10');
  }
  return s;
}

function bellIcon(off, size = 16) {
  const ns = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(ns, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': 'true', focusable: 'false' })) s.setAttribute(k, String(v));
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('fill', 'currentColor');
  p.setAttribute('d', BELL);
  s.append(p);
  if (off) {
    const l = document.createElementNS(ns, 'path');
    l.setAttribute('d', 'M3 3l18 18');
    l.setAttribute('stroke', 'currentColor');
    l.setAttribute('stroke-width', '2.4');
    l.setAttribute('stroke-linecap', 'round');
    s.append(l);
  }
  return s;
}
app.bellIcon = bellIcon;

const muteNow = () => homeUi.data?.mute ?? { all: null, items: {}, stuckTells: true };

/**
 * The mute covering any of these keys ({ until, text }), or null: Mute all first, then "until you unmute", then the one
 * that ends last (the same order as mutedBy in src/mute.ts, which decides for notifications). all: true = it is Mute all.
 */
function mutedBy(keys) {
  const m = muteNow();
  if (m.all) return { ...m.all, all: true };
  const found = keys.filter(Boolean).map(k => m.items[k]).filter(Boolean);
  if (!found.length) return null;
  return found.find(x => x.until === null) ?? found.sort((a, b) => Date.parse(b.until) - Date.parse(a.until))[0];
}
app.mutedBy = mutedBy;
/** A row's words: under Mute all the top bar says it once, so rows keep only the bell and the grey dot. */
app.mutedWords = muted => (muted && !muted.all ? `Muted ${muted.text}` : '');
app.stuckTells = () => muteNow().stuckTells !== false;

/** The person key of a chat's "who" (the manager, a hire, a node hire). */
app.personKey = who => (String(who).startsWith('staff:') || String(who).startsWith('node:') ? String(who) : 'manager');

/** The bits a muted row adds: the bell with a line and its words, and a grey dot in place of the number. */
app.muteBits = (muted, count, loud = false) => ({
  icon: muted ? el('span', { class: 'rail-muted', title: `Muted ${muted.text}: no number, work carries on` }, bellIcon(true, 14)) : null,
  count: !count ? null
    : muted && !loud ? el('span', { class: 'rail-count is-muted', role: 'img', 'aria-label': `${count} new (muted)`, title: `${count} new (muted)` })
      : el('span', { class: 'rail-count', text: String(count), 'aria-label': `${count} new` }),
});

// ---- The Mute window: three lengths, Unmute when muted; Mute all also carries the "stuck" tick ----

const muteDlg = el('dialog', { class: 'small-dlg mute-dlg', 'aria-labelledby': 'mute-title' });
document.body.append(muteDlg);

/** Opens the Mute window for one key ("staff:rowan", "room:<id>", "chat:<id>", "manager") or 'all', named for him. */
async function openMute(key, label) {
  const fault = el('p', { class: 'fault', role: 'alert', hidden: true });
  const now = key === 'all' ? muteNow().all : muteNow().items[key];
  const go = async length => {
    try {
      homeUi.data && (homeUi.data.mute = await api('/api/mute', { key, for: length }));
      muteDlg.close();
      drawMuted();
    } catch (err) {
      fault.textContent = err.message;
      fault.hidden = false;
    }
  };
  const btn = (text, length, primary) => el('button', { class: `btn${primary ? ' primary' : ''}`, type: 'button', text, onclick: () => go(length) });
  const stuck = el('input', { type: 'checkbox', id: 'mute-stuck' });
  stuck.checked = muteNow().stuckTells !== false;
  stuck.addEventListener('change', async () => {
    try {
      homeUi.data && (homeUi.data.mute = await api('/api/mute', { stuckTells: stuck.checked }));
      drawMuted();
    } catch (err) {
      stuck.checked = !stuck.checked;
      fault.textContent = err.message;
      fault.hidden = false;
    }
  });
  muteDlg.replaceChildren(el('div', { class: 'help-body' },
    el('h2', { id: 'mute-title', text: key === 'all' ? 'Mute all' : `Mute ${label}` }),
    el('p', { class: 'hint', text: key === 'all'
      ? 'Quiet, not stopped: everyone keeps working, and what comes back still waits in "Urgent" on Home. The numbers, sounds and Windows notifications stop (a grey dot shows instead).'
      : `Quiet, not stopped: ${key.startsWith('room:') ? 'the job keeps going' : key.startsWith('chat:') ? 'the chat keeps its answers' : `${label} keeps working`}, and what comes back still waits in "Urgent" on Home. Its number, sound and Windows notification stop (a grey dot shows instead).` }),
    now ? el('p', { class: 'mute-now' }, bellIcon(true), ` Muted ${now.text}.`) : null,
    fault,
    el('div', { class: 'team-actions' }, btn('For 1 hour', 'hour', !now), btn('Until tomorrow morning', 'morning'), btn('Until I unmute', 'forever'), now ? btn('Unmute', 'off', true) : null),
    key === 'all' || key.startsWith('room:')
      ? el('label', { class: 'check' }, stuck, ` Still tell me when a job is stuck waiting for me (a step stopped on a fault, or the tests failed)${key === 'all' ? '' : ': one setting for every job room, not only this one'}`)
      : null,
    key === 'all' ? el('p', { class: 'hint' }, 'Sounds and Windows notifications: ', el('button', { class: 'link', type: 'button', text: 'Settings, Data and lock', onclick: () => {
      muteDlg.close();
      openDataLock();
    } }), '.') : null,
    el('div', { class: 'team-actions' }, el('button', { class: 'btn quiet', type: 'button', text: 'Close', onclick: () => muteDlg.close() }))));
  muteDlg.showModal();
}
app.openMute = openMute;

// Right-click (or the keyboard's menu key) on a row in the left panel: Mute it.
$('#rail').addEventListener('contextmenu', e => {
  const row = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('.rail-row[data-key]'));
  const key = row?.dataset.key ?? '';
  if (!/^(manager|staff:|node:|chat:)/.test(key)) return;
  e.preventDefault();
  const name = row?.querySelector('.rail-name')?.textContent ?? 'this';
  openMute(key, key.startsWith('chat:') ? `"${name}"` : name);
});

// ---- The top bar: the bell turns Mute all on and off. Muted: one press unmutes. Not muted: it asks for how long ----

$('#mute-all').addEventListener('click', async () => {
  if (!muteNow().all) return openMute('all');
  try {
    homeUi.data && (homeUi.data.mute = await api('/api/mute', { key: 'all', for: 'off' }));
    drawMuted();
  } catch (err) {
    $('#mute-all').title = err.message;
  }
});

/** The top bar's bell (drawRail calls this on every refresh: a mute ends by itself). */
function drawMuteBar() {
  const all = muteNow().all;
  $('#mute-all').replaceChildren(speakerIcon(!!all, 18));
  $('#mute-all').title = all ? `Everything is muted ${all.text}. Press to unmute` : 'Mute all: for 1 hour, until tomorrow morning or until you unmute';
  $('#mute-all').setAttribute('aria-label', all ? `All muted ${all.text}: press to unmute` : 'Mute all');
  $('#mute-all').setAttribute('aria-pressed', String(!!all));
}
app.drawMuteBar = drawMuteBar;

// ---- Settings (the top bar and the left panel): tiles, each opening its page ----

/** Opens a Settings page (like Models, a page, not a window), from wherever: a window open over it would cover it. */
function showSettingsPage(view, page) {
  for (const d of /** @type {NodeListOf<HTMLDialogElement>} */ (document.querySelectorAll('dialog[open]'))) d.close();
  setView(view);
  $(page).scrollTop = 0;
}

/** The tile screen (homeview.js makes the tiles from the left panel's submenu). */
function openSettings() {
  app.clearSettingsFind?.();
  showSettingsPage('settings', '#settings');
}

/** Data and lock: your data and backups, the app lock and notifications, each drawn fresh from what the server says now. */
function openDataLock() {
  $('#settings-keep').replaceChildren(app.keepBox?.() ?? '');
  $('#settings-lock').replaceChildren(app.appLockBox?.() ?? '');
  $('#settings-notify').replaceChildren(app.notifyBox?.() ?? '');
  showSettingsPage('data', '#settings-data');
}

/** Permissions: what a chat's model may do on its own (Files and web with web search, Screen, Coding, Research), and the rules. */
function openPermissions() {
  $('#settings-perms-body').replaceChildren(...(app.permissionsPage?.() ?? []));
  showSettingsPage('perms', '#settings-perms');
}

app.openSettings = openSettings;
app.openDataLock = openDataLock;
app.openPermissions = openPermissions;
app.openColours = () => showSettingsPage('colours', '#settings-colours');
$('#settings-open').addEventListener('click', () => openSettings());

/**
 * Breadcrumb on a Settings page ("Settings > Theme"): every section marked data-crumb gets one at its top. Settings is
 * a button that goes up one level, to the tiles; the page's own name is plain text and marked as the current page.
 */
for (const page of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-crumb]'))) {
  const up = el('button', { class: 'link', type: 'button', text: 'Settings', onclick: () => openSettings() });
  page.prepend(el('nav', { class: 'crumbs', 'aria-label': 'Breadcrumb' },
    el('ol', {}, el('li', {}, up), el('li', { 'aria-current': 'page', text: page.dataset.crumb }))));
}


/** Redraws everything that shows a mute: the rows (which redraw the bar). */
function drawMuted() {
  drawRail();
  drawMuteBar();
}
drawMuteBar();
