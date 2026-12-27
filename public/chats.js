// @ts-check
// Chats: "+ New chat" in the left panel (who with?); the previous chats in the Chats tab on the right of the chat,
// under the project each belongs to (open one and carry on, rename, delete); the chat pane's title. Each chat is its own file on the server (/api/chats); pictures drawn in a chat belong to it,
// and the Images pane shows "This chat" or "All chats" (images.js). Uses app.js's helpers (el, api, showChat,
// loadModels) and home.js's (setView, plainWho, refresh, keepFocus, timeText, homeUi, phone).
'use strict';

/**
 * `recent`: "Recent chats" in the left panel, from the server (src/chats.ts recentEntries); `openProjects`: the projects
 * unfolded there; `previews`: each project's picture time, icon and short description (src/previews.ts).
 */
/** @type {{ list: any[], people: any[], current: string, all: boolean, open: any, projects: any[], recent: any[], openProjects: Set<string>, previews: Record<string, any>, [more: string]: any }} */
const chatUi = { list: [], people: [], current: '', all: false, open: null, projects: [], recent: [], openProjects: new Set(), previews: {} };
/** @type {(who: any) => string} */
const kindOf = who => (String(who).startsWith('staff:') || String(who).startsWith('node:') ? who : 'manager');

async function loadChats() {
  try {
    const d = await api('/api/chats');
    chatUi.list = d.chats;
    chatUi.recent = d.recent ?? [];
    chatUi.previews = d.previews ?? {};
    chatUi.people = d.people;
    // The chat on this window's screen; before one is drawn, the one the server reopens (another window may open others).
    chatUi.current = app.chatId ?? d.current;
    // The projects a chat can belong to (the jobs in the workspace that are not hidden), by name.
    // and the ones saved on Home that are not planned yet (plan: false, for the Project tab's Make the plan).
    const j = await api('/api/jobs').catch(() => null);
    const planned = (j?.jobs ?? []).filter(x => !x.hidden && !x.damaged).map(x => ({ id: x.id, name: x.name || x.goal, goal: x.name ? x.goal ?? '' : '', folder: x.folder || '', at: x.created || x.updated || '' }));
    chatUi.projects = [...planned, ...(j?.unplanned ?? []).filter(x => !planned.some(p => p.id === x.id)).map(x => ({ id: x.id, name: x.name || x.goal, goal: x.name ? x.goal ?? '' : '', about: x.about ?? '', folder: '', plan: false, at: x.at || '' }))];
  } catch {
    // The top bar says when the server is not answering; the list keeps what it had.
  }
  drawChats();
  // Home's Recent projects tiles are made from the chats and their projects (homeview.js).
  app.drawProjectTiles?.();
  // The head may have been drawn before the people were known.
  drawHead();
}
app.loadChats = loadChats;

/** The project a chat is under in the Chats tab: its own, or Default (none, or one no longer in the workspace). */
const chatGroup = c => chatUi.projects.find(p => p.id === c.project) ?? null;

// ---- Chats with people who left the team: "Name (left the team)" with their picture; they can be hidden (kept in this
// browser) or cleared together, which asks first. ----
const HIDE_LEFT_KEY = 'tomlin.hideLeftChats';
chatUi.hideLeft = (() => { try { return localStorage.getItem(HIDE_LEFT_KEY) === '1'; } catch { return false; } })();
/** Whether a chat shows in the lists now (a leaver's is hidden while the switch is on; the open one always shows). */
const chatShown = c => !(chatUi.hideLeft && c.left && c.id !== chatUi.current);
/** Their round picture, a little faded when they left the team. */
function chatAvatar(c) {
  const a = app.avatar(c.who, c.avatar);
  if (c.left) a.classList.add('left-team');
  return a;
}

/** Above the Chats tab's list when any chat is with someone who left: the Hide switch and Clear them. */
function leftChatsBar() {
  const n = chatUi.list.filter(c => c.left).length;
  if (!n) return null;
  const tick = el('input', { type: 'checkbox', checked: chatUi.hideLeft });
  tick.addEventListener('change', () => {
    chatUi.hideLeft = tick.checked;
    try { localStorage.setItem(HIDE_LEFT_KEY, tick.checked ? '1' : '0'); } catch { /* a private window: not kept */ }
    drawChats();
  });
  const clear = el('button', { class: 'link', type: 'button', text: `Clear them (${n})`, title: 'Delete every chat with someone who left the team: it asks first' });
  clear.addEventListener('click', () => clearLeftChats(n));
  return el('li', { class: 'side-left-bar', 'data-key': 'left-bar' },
    el('label', { class: 'check' }, tick, ` Hide chats from people who left (${n})`), ' ', clear);
}

async function clearLeftChats(n) {
  const ask = typeof askPopup === 'function' ? askPopup : (t, x) => Promise.resolve(confirm(`${t}\n\n${x}`));
  const yes = await ask(`Clear ${n} chat${n === 1 ? '' : 's'} from people who left?`,
    `Every chat with someone no longer on the team is deleted for good, with their photos. Pictures drawn in those chats stay in the gallery.`,
    'Clear them', 'Keep them');
  if (!yes) return;
  try {
    const d = await api('/api/chats/delete-left', {});
    chatUi.list = d.chats;
    chatUi.recent = d.recent ?? [];
    chatUi.people = d.people;
    if (chatUi.open && !d.chats.some(c => c.id === chatUi.open.id)) showChat(await app.chatAgain());
    await app.loadFaces?.();
    drawChats();
    app.chatNote?.(`${d.removed} chat${d.removed === 1 ? '' : 's'} from people who left ${d.removed === 1 ? 'was' : 'were'} cleared.`);
  } catch (e) {
    app.chatNote?.(`Nothing was cleared: ${e.message}`);
  }
}

function drawChats() {
  // faces.js (which draws the photos) may still be loading when the first list arrives: draw once the page has loaded.
  if (!app.avatar) { window.addEventListener('load', drawChats, { once: true }); return; }
  // Every chat is in the left panel's Recent chats (See all lists them all); the right-hand Chats tab is gone.
  drawSubjects();
  drawRecent();
}
app.drawChats = drawChats;

// ---- The left panel's "Recent chats": a project is one entry (its newest chat shown; one press shows all its chats,
// pinned first, then newest), a chat in no project is its own; latest use first, pinned on top (src/chats.ts
// recentEntries). Five besides the pinned ones; See all lists every chat. ----

const RAIL_RECENT_SHOWN = 5;
/** The most rows the list shows in all, pinned ones counted: many pinned chats once pushed it to 13 and more. */
const RAIL_RECENT_MOST = 8;
const MORE_RAIL_ICON = '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>';
/** A small pin beside a pinned entry (not colour alone). */
const pinMark = () => el('span', { class: 'rail-pin', title: 'Pinned to the top', 'aria-label': 'Pinned' }, app.lineIcon(...app.PIN_ICON));
function drawRecent() {
  const inChat = homeUi.view === 'chat';
  const byId = new Map(chatUi.list.map(c => [c.id, c]));
  const row = (c, inProject = false) => {
    const b = el('button', { class: `rail-row rail-recent-row${inProject ? ' rail-in-project' : ''}`, type: 'button', 'data-key': `recent:${c.id}`, 'aria-current': inChat && c.id === chatUi.current ? 'true' : null, title: `${c.title}\nWith ${c.name}\n${timeText(c.updated)}` },
      chatAvatar(c),
      el('span', { class: 'rail-text' }, el('span', { class: 'rail-name', text: c.title }), el('span', { class: 'rail-sub', text: c.name })),
      c.pinned ? pinMark() : null);
    // The picture: their window (New chat, Edit staff, Resume chat, their recent chats); the rest of the row opens the chat.
    const person = () => app.openPerson(c.who, c.name, { resume: c.id });
    b.title += `\nPress the picture: new chat, edit staff, resume chat`;
    b.addEventListener('click', e => (/** @type {Element} */ (e.target).closest('.rail-avatar') ? person() : openChat(c.id)));
    // A chat with a hire can be dragged onto a PC card, as their row under Staff can: it moves the person, not the
    // chat, so Staff can stay folded when its list is long.
    const hire = String(c.who ?? '').startsWith('staff:') ? homeUi.data?.staff?.find(x => x.id === String(c.who).slice(6)) : null;
    if (hire && typeof deskDrag === 'function') {
      deskDrag(b, hire);
      b.title += `
Drag onto a PC to move ${hire.name} there`;
    }
    // The … beside a chat: Pin or Unpin, Delete (the same window as the chat's own menu), and the person's window.
    const more = el('button', { class: 'rail-edit rail-more', type: 'button', title: `"${c.title}": pin, unpin or delete`, 'aria-label': `More for the chat ${c.title}`, 'aria-haspopup': 'menu', 'aria-expanded': 'false' });
    more.innerHTML = MORE_RAIL_ICON;
    more.addEventListener('click', () => railMenu(more, [
      [`${c.name}: new chat, edit staff…`, person],
      [c.pinned ? 'Unpin' : inProject ? 'Pin to the top of its project' : 'Pin to the top', () => pinChat(c, !c.pinned)],
      ['Delete…', () => askDelete(c), true],
    ]));
    return el('li', { class: 'rail-staff-item' }, b, more);
  };
  // A project: its name and its newest chat; one press shows (or folds) all its chats under it.
  const projectRows = e => {
    const name = chatUi.projects.find(p => p.id === e.project)?.name || 'A project';
    const newest = byId.get(e.newest);
    const open = chatUi.openProjects.has(e.project);
    const here = inChat && e.chats.includes(chatUi.current);
    const n = e.chats.length;
    const b = el('button', { class: 'rail-row rail-project-row', type: 'button', 'data-key': `project:${e.project}`, 'aria-expanded': String(open), 'aria-current': here && !open ? 'true' : null, title: `${name}: ${n} chat${n === 1 ? '' : 's'}. Press to ${open ? 'fold them away' : 'show them all'}.` },
      el('span', { class: 'rail-fold-mark', 'aria-hidden': 'true', text: open ? '▾' : '▸' }),
      el('span', { class: 'rail-text' }, el('span', { class: 'rail-name', text: `${name} (${n})` }), el('span', { class: 'rail-sub', text: newest ? `${newest.title} · ${newest.name}` : '' })),
      e.pinned ? pinMark() : null);
    b.addEventListener('click', () => {
      if (open) chatUi.openProjects.delete(e.project);
      else chatUi.openProjects.add(e.project);
      drawRecent();
    });
    const more = el('button', { class: 'rail-edit rail-more', type: 'button', title: `"${name}": a new chat in it, open most recent, pin or unpin`, 'aria-label': `More for the project ${name}`, 'aria-haspopup': 'menu', 'aria-expanded': 'false' });
    more.innerHTML = MORE_RAIL_ICON;
    more.addEventListener('click', () => railMenu(more, [
      ...(newest ? [['New chat', () => newInProject(e.project, newest.who)], ['Open most recent', () => openChat(newest.id)]] : []),
      [e.pinned ? 'Unpin' : 'Pin to the top', () => pinProject(e.project, !e.pinned)],
    ]));
    return [el('li', { class: 'rail-staff-item' }, b, more), ...(open ? e.chats.map(id => byId.get(id)).filter(Boolean).map(c => row(c, true)) : [])];
  };
  // A leaver's chat is left out while Hide is on (a project keeps the chats still shown, and goes when none are).
  const entries = (chatUi.recent ?? []).flatMap(e => {
    if (e.kind !== 'project') return !byId.has(e.id) || chatShown(byId.get(e.id)) ? [e] : [];
    const kept = e.chats.filter(id => !byId.has(id) || chatShown(byId.get(id)));
    return kept.length ? [{ ...e, chats: kept, newest: kept.includes(e.newest) ? e.newest : kept[0] }] : [];
  });
  const most = Math.min(RAIL_RECENT_MOST, entries.filter(e => e.pinned).length + RAIL_RECENT_SHOWN);
  const shown = entries.slice(0, most);
  const rows = shown.flatMap(e => (e.kind === 'project' ? projectRows(e) : byId.has(e.id) ? [row(byId.get(e.id))] : []));
  keepFocus($('#rail-recent'), rows.length ? rows : [themeWords.put(el('li', { class: 'rail-empty hint' }), 'no-chats', 'No chats yet.')]);
  // See all: the All chats page (every chat, with search and filters); shown whenever there is a chat to list.
  $('#rail-recent-all').hidden = !chatUi.list.length;
  if (homeUi.view === 'allchats') drawAllChats();
}

/** New chat, from a project's menu in Recent chats: a new chat in that project, with whoever its most recent chat is with. */
async function newInProject(project, who) {
  try {
    const turn = ++openTurn;
    await showOpened(await api('/api/chats/new', { who, plain: plainWho(), project }), turn);
  } catch (e) {
    app.chatNote?.(e.message);
  }
}
async function pinProject(project, on) {
  try {
    const d = await api('/api/chats/pin-project', { project, on });
    chatUi.list = d.chats;
    chatUi.recent = d.recent ?? [];
    drawChats();
  } catch (e) {
    app.chatNote?.(e.message);
  }
}
/**
 * A small menu under a … button: [words, what it does, danger] rows (null: a dividing line); Escape or a press elsewhere
 * closes it. `host`: where it is put (a window open on top: the page's body sits under it), the body by default.
 */
/** @type {{ menu: HTMLElement, button: HTMLElement, close: () => void } | null} */
let railMenuOpen = null;
function railMenu(button, rows, host = document.body) {
  const was = railMenuOpen;
  railMenuOpen?.close();
  if (was?.button === button) return;
  const menu = el('div', { class: 'rail-menu', role: 'menu' }, ...rows.map(row => row === null ? el('hr', { class: 'rail-menu-sep', role: 'separator' }) : ((([text, go, danger]) => el('button', { class: `rail-menu-item${danger ? ' danger' : ''}`, type: 'button', role: 'menuitem', text, onclick: () => {
    close();
    go();
  } }))(row))));
  const r = button.getBoundingClientRect();
  menu.style.top = `${Math.round(r.bottom + 4)}px`;
  menu.style.left = `${Math.round(Math.max(8, r.right - 180))}px`;
  const away = e => {
    if (!menu.contains(e.target) && e.target !== button && !button.contains(e.target)) close();
  };
  const key = e => {
    const items = /** @type {HTMLElement[]} */ ([...menu.querySelectorAll('[role="menuitem"]')]);
    const at = items.indexOf(/** @type {HTMLElement} */ (document.activeElement));
    if (e.key === 'Escape') {
      // Only the menu closes: a dialog it sits in (a PC's window) must not take the same Escape and close too.
      e.preventDefault();
      e.stopPropagation();
      close();
      button.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      items[(at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
    } else if (e.key === 'Tab') {
      // The keyboard goes on from the button, not from where the menu was.
      close();
      button.focus();
    }
  };
  function close() {
    menu.remove();
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', away, true);
    document.removeEventListener('keydown', key, true);
    if (railMenuOpen?.menu === menu) railMenuOpen = null;
  }
  host.append(menu);
  // Kept inside the window at the foot of the screen.
  const h = menu.getBoundingClientRect().height;
  if (r.bottom + 4 + h > innerHeight - 8) menu.style.top = `${Math.round(Math.max(8, r.top - h - 4))}px`;
  button.setAttribute('aria-expanded', 'true');
  document.addEventListener('pointerdown', away, true);
  document.addEventListener('keydown', key, true);
  railMenuOpen = { menu, button, close };
  /** @type {HTMLElement | null} */ (menu.querySelector('[role="menuitem"]'))?.focus();
}

async function pinChat(c, on) {
  try {
    const d = await api('/api/chats/pin', { id: c.id, on });
    chatUi.list = d.chats;
    chatUi.recent = d.recent ?? [];
    drawChats();
  } catch (e) {
    app.chatNote?.(e.message);
  }
}
// "Recent chats" starts open; folding it is kept in this browser.
$('#rail-recent-fold').open = store('recent-open') !== '0';
$('#rail-recent-fold').addEventListener('toggle', e => store('recent-open', /** @type {HTMLDetailsElement} */ (e.target).open ? '1' : '0'));
// See all: the All chats page.
$('#rail-recent-all').addEventListener('click', () => app.openAllChats());

// ---- All chats (a page): search, Project and Staff filters, then a tile for each chat ----
// A tile: the subject, the staff member and their model, the project (or Default) and when; hovering shows the chat's
// first message, its first 100 characters (src/chats.ts previewOf). Pressing it opens the chat.
// `shown`: tiles drawn so far. Thousands at once took seconds to draw (and again on each left-panel redraw), so 60 are
// drawn, then 60 more each time the end of the list scrolls into view (or Show more is pressed).
const ALL_PAGE = 60;
const allUi = { q: '', project: '*', who: '*', role: '*', shown: ALL_PAGE };
// Role: a whole kind (Text / coding, Images, Video) or one role in it, as Hire staff groups them. Only kinds and roles
// that some chat has are listed. A chat whose role is not known (a linked PC's, an early leaver's) shows under All roles.
const ROLE_KINDS = [['chat', 'Text / coding'], ['image', 'Images'], ['video', 'Video']];
function fillRolePick(sel, visible, now) {
  const kinds = ROLE_KINDS.map(([kind, name]) => {
    const roles = [...new Map(visible.filter(c => c.roleKind === kind).map(c => [c.roleId, String(c.role ?? '').split(' · ')[0]])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
    return { kind, name, roles };
  }).filter(k => k.roles.length);
  const values = ['*', ...kinds.flatMap(k => [`kind:${k.kind}`, ...k.roles.map(([id]) => `role:${id}`)])];
  // Built again only when its choices change (the left panel draws often): an open list stays open.
  const sig = JSON.stringify(kinds);
  if (sel.dataset.sig !== sig) {
    sel.dataset.sig = sig;
    sel.replaceChildren(el('option', { value: '*', text: 'All roles' }), ...kinds.map(k => {
      const g = el('optgroup', { label: k.name });
      g.append(el('option', { value: `kind:${k.kind}`, text: `All ${k.name.toLowerCase()}` }), ...k.roles.map(([id, name]) => el('option', { value: `role:${id}`, text: name })));
      return g;
    }));
  }
  const want = values.includes(now) ? now : '*';
  if (sel.value !== want) sel.value = want;
  return sel.value;
}
function fillPick(sel, options, now) {
  const want = options.some(o => o[0] === now) ? now : '*';
  // Built again only when its choices change (each left-panel draw refilled it): an open list stays open.
  const sig = JSON.stringify(options);
  if (sel.dataset.sig !== sig) {
    sel.dataset.sig = sig;
    sel.replaceChildren(...options.map(([value, text]) => el('option', { value, text })));
  }
  if (sel.value !== want) sel.value = want;
  return want;
}

function drawAllChats() {
  const visible = chatUi.list.filter(chatShown);
  const projects = [...new Map(visible.map(c => { const g = chatGroup(c); return [g?.id ?? '', g?.name ?? 'Default']; })).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  allUi.project = fillPick($('#allchats-project'), [['*', 'All projects'], ...projects], allUi.project);
  const people = [...new Map(visible.map(c => [c.who, c.name])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  allUi.who = fillPick($('#allchats-staff'), [['*', 'All staff'], ...people], allUi.who);
  allUi.role = fillRolePick($('#allchats-role'), visible, allUi.role);
  const words = allUi.q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = visible.filter(c => {
    const g = chatGroup(c);
    if (allUi.project !== '*' && (g?.id ?? '') !== allUi.project) return false;
    if (allUi.who !== '*' && c.who !== allUi.who) return false;
    if (!roleMatches(c, allUi.role)) return false;
    const hay = `${c.title} ${c.name} ${g?.name ?? 'Default'} ${c.preview ?? ''}`.toLowerCase();
    return words.every(w => hay.includes(w));
  });
  const tile = c => {
    const person = chatUi.people.find(p => p.who === c.who);
    const model = person ? modelWords(person) : '';
    const g = chatGroup(c);
    const b = el('button', { class: 'allchats-tile', type: 'button', 'data-key': `all:${c.id}`, title: c.preview ? `${c.preview}${c.preview.length >= 100 ? '…' : ''}` : chatMini(c) },
      el('span', { class: 'allchats-who' }, chatAvatar(c), el('span', { class: 'allchats-name', text: model ? `${c.name} · ${model}` : c.name })),
      el('b', { class: 'allchats-subject', text: c.title }),
      el('span', { class: 'allchats-mini', text: chatMini(c) }),
      el('span', { class: 'allchats-where', text: `${g?.name ?? 'Default'} · ${timeText(c.updated)}` }));
    b.addEventListener('click', () => openChat(c.id));
    return el('li', {}, b);
  };
  $('#allchats-left').replaceChildren(...[leftChatsBar()].filter(Boolean));
  $('#allchats-count').textContent = hits.length === visible.length ? `${visible.length} chat${visible.length === 1 ? '' : 's'}` : `${hits.length} of ${visible.length} chats`;
  const left = hits.length - allUi.shown;
  const more = left > 0 ? el('li', { class: 'allchats-more' }, el('button', { class: 'btn', type: 'button', 'data-key': 'all:more', text: `Show more (${left} left)`, onclick: showMoreChats })) : null;
  keepFocus($('#allchats-tiles'), hits.length ? [...hits.slice(0, allUi.shown).map(tile), more] : [el('li', { class: 'home-empty', text: visible.length ? 'No chat matches. Try fewer words, or All projects, All staff and All roles.' : 'No chats yet. Press "New chat" to start one.' })]);
  // The row on the page (an unchanged list is not drawn again, so it may be the earlier one).
  moreSeen.disconnect();
  const live = $('#allchats-tiles .allchats-more');
  if (live) moreSeen.observe(live);
}
function showMoreChats() {
  allUi.shown += ALL_PAGE;
  drawAllChats();
}
// The Show more row scrolling into view draws the next 60 by itself.
const moreSeen = new IntersectionObserver(seen => {
  if (homeUi.view === 'allchats' && seen.some(x => x.isIntersecting)) showMoreChats();
}, { rootMargin: '200px' });
app.openAllChats = () => {
  allUi.shown = ALL_PAGE;
  setView('allchats');
  drawAllChats();
};
// A new search or filter starts again from the top 60.
$('#allchats-search').addEventListener('input', e => { allUi.q = /** @type {HTMLInputElement} */ (e.target).value; allUi.shown = ALL_PAGE; drawAllChats(); });
$('#allchats-project').addEventListener('change', e => { allUi.project = /** @type {HTMLSelectElement} */ (e.target).value; allUi.shown = ALL_PAGE; drawAllChats(); });
$('#allchats-staff').addEventListener('change', e => { allUi.who = /** @type {HTMLSelectElement} */ (e.target).value; allUi.shown = ALL_PAGE; drawAllChats(); });
$('#allchats-role').addEventListener('change', e => { allUi.role = /** @type {HTMLSelectElement} */ (e.target).value; allUi.shown = ALL_PAGE; drawAllChats(); });

// ---- Which project a chat's work belongs to: Default (the chats by date) or one of the projects ----

// The chat pane's Project list and the pictures pane's, the New project window and putting a chat in a project
// (charsets.js uses putInProject too): public/lib/chatproject.js, wired here to this page.
const { drawChatProject, putInProject } = chatProjectLists();
/**
 * Where Save on a code block in the open chat puts the file (src/folders.ts): a chat in Default its own chats folder, a
 * chat in a project that project's folder, a writer's or artist's chat its specialists folder, named with the date and time.
 */
app.chatSaveTo = () => chatUi.open?.saveTo ?? null;

/**
 * A chat kept to read (`chat` given: its person left the team, or was a linked PC's hire) or not (null). Send, Connect,
 * Quick/Think, Web, Add a document and Memory are hidden (style.css #pane-chat.read-only), the box cannot be typed in,
 * and one line above the buttons says why.
 */
function readOnly(chat) {
  const on = !!chat;
  $('#pane-chat').classList.toggle('read-only', on);
  $('#chat-input').readOnly = on;
  $('#chat-send').disabled = on;
  let line = $('#read-only-line');
  if (!line && on) {
    line = el('p', { class: 'hint read-only-line', id: 'read-only-line', role: 'status' });
    $('#chat-form .chat-actions').before(line);
  }
  if (!line) return;
  line.hidden = !on;
  if (!on) return;
  const who = String(chat.name ?? '').replace(/ \(left the team\)$/, '');
  line.textContent = String(chat.who ?? '').startsWith('node:')
    ? 'Kept to read: this hire worked on a linked PC, which no longer lends staff, so nothing can be sent here. Press New chat to talk to someone.'
    : chat.who === 'manager' ? 'Kept to read: the host is off for now, so nothing can be sent here. Press New chat to talk to someone.'
    : `Kept to read: ${who && who !== 'Someone who left the team' ? who : 'this person'} left the team, so nothing can be sent here. Press New chat to talk to someone.`;
}

/** The chat whose name is being changed in the head now (titleEdit, below), or ''. */
let titleEditing = '';
/** The head's words: the chat's name, who it is with and where their last answer ran ("Rowan · Coder · on laptop 9B"). */
function drawHead() {
  const chat = chatUi.open;
  const who = chat ? chat.who : kindOf(app.models?.settings?.who ?? 'standard');
  const person = chatUi.people.find(p => p.who === who);
  // Who the open chat is with (Save and Copy the whole chat name their answers with it).
  app.chatPerson = person ?? null;
  $('#chat-title').textContent = chat?.title ?? 'Untitled chat';
  $('#chat-title').title = chat?.title ?? 'A new chat: the first message names it';
  // A rename under way stays open while the same chat is redrawn; another chat on screen ends it.
  if (!titleEditing || titleEditing !== chat?.id) titleEdit(false);
  // Like an Office card: name · software, the PC under it; the speed, then the chat's name, in the next column.
  const gone = chat && !chat.here;
  const software = !person || gone ? '' : modelWords(person);
  const pc = !person || gone ? '' : person.pc === 'this PC' ? 'This PC' : person.pc;
  // Kept to read: their name as it was ("Cy Holt (left the team)"), and nothing that sends, loads or answers (readOnly).
  const listed = gone ? chatUi.list.find(c => c.id === chat.id) : null;
  $('#chat-name').textContent = gone ? listed?.name ?? 'Someone who left the team' : person ? person.name : '';
  readOnly(gone ? listed ?? chat : null);
  // Their model was deleted (or is no longer lent): said plainly, with Fix, which opens Edit staff at their model.
  const deleted = !gone && person?.use?.state === 'missing' && String(person.who).startsWith('staff:');
  // The name, and the model under it cut to its first 10 characters; hovering shows the name, the whole model and the PC.
  $('#chat-software').textContent = deleted ? ' · model was deleted ' : '';
  $('#chat-fix')?.remove();
  if (deleted) $('#chat-software').after(el('button', { class: 'btn pick-model', type: 'button', id: 'chat-fix', text: 'Fix', title: `Give ${person.name} a model: it loads when you send the first message`, onclick: () => app.editStaff?.(person.who.slice('staff:'.length), { pick: true }) }));
  $('#chat-pc').textContent = deleted ? '' : software.length > 10 ? `${software.slice(0, 10)}…` : software;
  app.drawStaffModel?.(!gone && person && String(person.who).startsWith('staff:') ? person : null, deleted ? '' : software, pc);
  // The hire this chat is with, for Connect's "no model here" line (app.js offerElsewhere).
  app.chatPerson = !gone && person && String(person.who).startsWith('staff:') ? person : null;
  // Whole, for the top of a saved chat (app.js chatText).
  $('#chat-who-box').dataset.full = software && !deleted ? `${person.name} · ${software} on ${pc}` : $('#chat-with').textContent;
  $('#chat-who-box').title = software ? `${person.name} · ${software}\n${pc}${app.lastRan ? `\nThe last answer ran ${app.lastRan}.` : ''}` : $('#chat-name').textContent;
  drawChatProject(chat);
  if (chat && !chat.here) $('#chat-input').placeholder = READ_ONLY_BOX;
  // A hire who lives on another PC answers there: this PC's own model controls have nothing to do with this chat. So
  // does a hire here given one of a linked PC's models (it loads there when needed).
  const away = String(who).startsWith('node:') && !!person;
  const pcId = away ? String(who).split(':')[1] : (chat?.here !== false && person?.pcId) || '';
  $('#pane-chat').classList.toggle('away-chat', !!pcId);
  // The loading screen follows at once (it is this PC's model: not shown in a chat that answers elsewhere).
  app.loadingAgain?.();
  // What this PC's Connect said stays with the chat it was pressed in, and never shows in one that answers elsewhere.
  app.chatShown?.(String(chat?.id ?? ''), !!pcId && pcId !== 'here');
  // A hire here whose model runs on a linked PC: the gear's settings are that PC's (app.js drawFar), not this one's.
  const farKeyNow = JSON.stringify(app.farChat ?? null);
  app.farChat = !gone && person?.kind === 'chat' && String(person.who).startsWith('staff:') && !away && pcId && pcId !== 'here' ? { pc: pcId, model: person.farModel ?? '', name: person.pc } : null;
  if (JSON.stringify(app.farChat ?? null) !== farKeyNow) app.onFarChat?.();
  else if (app.farChat) app.loadFar?.();
  nodeMeters(pcId, String(who ?? ''));
  $('#chat-menu-open').hidden = !chat;
  // One pane at a time: an artist's chat is the pictures pane (what you type there is drawn as typed); anyone else's is
  // the chat. The pictures pane's head says whose chat it is, like the chat's.
  // The heading is who the chat is with, the chat's own title in the line under it (public/lib/picturewords.js picturesHead).
  const head = picturesHead(chat, person);
  const artist = head.artist;
  $('#panes').dataset.show = artist ? 'image' : 'chat';
  $('#image-title').textContent = head.title;
  $('#image-with').textContent = head.under;
  $('#image-with').title = $('#image-with').textContent;
  $('#image-menu-open').hidden = !chat;
  $('#img-prompt-label').textContent = head.promptLabel;
  $('#draw-as-row').classList.toggle('in-chat', artist);
  drawSubjects();
  // A Videographer's chat: the clip choices under the box (clips.js).
  app.clipsFollow?.();
}

// ---- A chat with someone on a linked PC: the top bar shows that PC (its name, the model loaded there, its meters) ----

/**
 * A snapshot every 3 s while the chat is on screen (none while the tab is hidden, and never two at once). That PC
 * measures itself every second anyway for its own top bar; asking only reads the last figure, so it costs it nothing
 * to speak of. A PC whose TOMLIN is too old to share them is asked once (the bar says so while the chat is open).
 */
// `chat`: the PC of the chat drawn in the chat pane; `person`: the one of the person page (a face on a PC card).
const meters = { pc: '', who: '', timer: 0, slow: false, asking: false, chat: { pc: '', who: '' }, person: /** @type {{ pc: string, who: string } | null} */ (null) };
const chatOnScreen = () => !document.hidden && (!!$('#pane-chat').getClientRects().length || !!$('#person-page').getClientRects().length);
async function askMeters() {
  const pc = meters.pc;
  // Only while the chat is on screen: Home, Jobs or Nodes in front (or a hidden tab) asks nothing, so a node can drop
  // a model loaded for this PC once nobody here has the chat open (it waits 60 s). The bar shows this PC meanwhile.
  if (!pc || !chatOnScreen()) return app.showBarPc?.(null);
  if (meters.asking) return;
  meters.asking = true;
  try {
    // Who the chat is with: that PC keeps only their model loaded while the chat is open, not every model it loaded here.
    const r = await api(`/api/node/stats?pc=${encodeURIComponent(pc)}&who=${encodeURIComponent(meters.who)}`);
    if (pc !== meters.pc || !chatOnScreen()) return;
    // Which PC it is goes with it: the bar's Drop asks that PC to let go of what it loaded for this one.
    app.showBarPc?.(r.state === 'gone' ? null : { ...r, pc });
    // Too old to share them (or gone): asked once a minute, not every 3 s (the bar keeps saying so); back to every 3 s
    // once it shares them again (updated, or back).
    const slow = r.state === 'old' || r.state === 'gone';
    if (slow !== !!meters.slow) {
      clearInterval(meters.timer);
      meters.slow = slow;
      meters.timer = setInterval(askMeters, slow ? 60_000 : 3000);
    }
  } catch {
    // The page is locked or TOMLIN stopped: the next tick tries again.
  } finally {
    meters.asking = false;
  }
}
function nodeMeters(pc, who = '') {
  meters.chat = { pc, who };
  metersFor(homeUi.view);
}
/** Follows the PC of what is on screen: the person page's person, else the chat's. */
function metersFor(view) {
  const { pc, who } = view === 'person' && meters.person ? meters.person : meters.chat;
  meters.who = who;
  if (pc === meters.pc) return;
  clearInterval(meters.timer);
  meters.pc = pc;
  meters.timer = 0;
  meters.slow = false;
  // A chat on this PC: the bar is this PC's again at once.
  app.showBarPc?.(null);
  if (!pc) return;
  askMeters();
  meters.timer = setInterval(askMeters, 3000);
}
// Back on screen, or back to the chat from Home: a fresh snapshot at once, not up to 3 s later; away from the chat, this
// PC's bar at once.
document.addEventListener('visibilitychange', askMeters);
app.onView = view => {
  if (view !== 'chat' && view !== 'person') return app.showBarPc?.(null);
  metersFor(view);
  askMeters();
};

// ---- Who the chat pane is with ----

/** Who the chat pane is with now: the open chat's person, or the one picked when no chat is open yet. */
const subjectWho = () => chatUi.open?.who ?? kindOf(app.models?.settings?.who ?? 'standard');
app.chatWho = subjectWho;

/** In the host's chat, the model picked or connected there becomes the host's own (its pencil shows the same). */
app.chatModelPicked = async id => {
  if (!id || subjectWho() !== 'manager') return;
  try {
    await api('/api/settings', { hostModel: id });
  } catch (e) {
    app.chatNote?.(`The host's own model was not saved: ${e.message}`);
    return;
  }
  if (app.models?.settings) app.models.settings.hostModel = id;
};

// The panel's folded line names the chat open now. (Create new subject was here: a chat is named from its first message,
// Rename in its top bar changes it, and the New chat window picks its project.)
function drawSubjects() {
  $('#subjects-now').textContent = chatUi.open?.title ?? '';
  // The Project tab: the open chat's project, its chats by kind of work and person (projecttab.js).
  app.drawProjectTab?.();
}

// ---- Project | Tools | Office: tabs on the right of the chat (the one picked is kept in this browser). Office is the
// staff overview (its ids are still tab-staff and panel-staff). ----

const sideTabs = [$('#tab-project'), $('#tab-tools'), $('#tab-staff')];
function sideTab(tab, focus = false) {
  for (const t of sideTabs) {
    const on = t === tab;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    $(`#${t.getAttribute('aria-controls')}`).hidden = !on;
  }
  if (focus) tab.focus();
  if (tab.id === 'tab-project') app.drawProjectTab?.();
  try {
    localStorage.setItem('sm-side-tab', tab.id);
  } catch {
    // not kept: Project opens first next time
  }
}
for (const t of sideTabs) {
  t.addEventListener('click', () => sideTab(t));
  t.addEventListener('keydown', e => {
    const i = sideTabs.indexOf(t);
    const n = sideTabs.length;
    const to = e.key === 'ArrowRight' ? sideTabs[(i + 1) % n] : e.key === 'ArrowLeft' ? sideTabs[(i + n - 1) % n] : e.key === 'Home' ? sideTabs[0] : e.key === 'End' ? sideTabs[n - 1] : null;
    if (!to) return;
    e.preventDefault();
    sideTab(to, true);
  });
}
try {
  const kept = sideTabs.find(t => t.id === localStorage.getItem('sm-side-tab'));
  if (kept) sideTab(kept);
} catch {
  // Project first
}

// A wide screen starts with the panel hidden, a thin strip at the right with one arrow, and the chat takes its room;
// opened with the arrow, it stays open in this browser until hidden again. A narrow one folds it to one line above the chat.
const subjectsWide = window.matchMedia('(min-width: 901px)');
const SIDE_OPEN_KEY = 'tomlin-chat-side-open';
function sideKeptOpen() {
  try {
    return localStorage.getItem(SIDE_OPEN_KEY) === '1';
  } catch {
    return false;
  }
}
function subjectsFit() {
  $('#subjects-fold').open = subjectsWide.matches && sideKeptOpen();
  $('#subjects').classList.toggle('folded', subjectsWide.matches && !$('#subjects-fold').open);
}
subjectsWide.addEventListener('change', subjectsFit);
$('#subjects-fold').addEventListener('toggle', e => {
  if (!subjectsWide.matches) return;
  $('#subjects').classList.toggle('folded', !/** @type {HTMLDetailsElement} */ (e.target).open);
  try {
    localStorage.setItem(SIDE_OPEN_KEY, /** @type {HTMLDetailsElement} */ (e.target).open ? '1' : '0');
  } catch {
    // kept for this visit only
  }
});
$('#subjects-hide').addEventListener('click', () => { $('#subjects-fold').open = false; });
subjectsFit();

/** "The host" mid-sentence is "the host" (a name given to it stays as typed). */
app.inSentence = name => (name === 'The host' ? 'the host' : name);

/** Said when a picture is asked for outside an artist's chat: who draws, and where to find them. */
app.artistPointer = () => {
  const names = chatUi.people.filter(p => p.kind === 'image').map(p => p.name.split(/\s+/)[0]);
  if (!names.length) return 'Pictures are drawn by an artist. Hire one in Settings, Hire staff, New (pick the role Artist), then open their chat and type what to draw: the words go to the picture model just as you type them.';
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : `your artist, ${names[0]}`;
  return `Pictures are drawn by ${list}. Open ${names[0]} in the left panel (or New chat, then ${names[0]}) and type what to draw: the words go to the picture model just as you type them.`;
};

/**
 * An artist's or a Videographer's chat: their latest one opens (or a new one when there is none); an artist's in the
 * pictures pane, a Videographer's in the chat pane with the clip choices under the box.
 */
/** The latest chat with `who`, or a new one. `project` (a project's id): the latest of theirs in that project, else a new one in it. */
const openLatestWith = async (who, project = '') => {
  // Numbered at the press (before the lists are read): a chat pressed after it wins.
  const turn = ++openTurn;
  await loadChats();
  const last = chatUi.list.find(c => c.who === who && (!project || c.project === project));
  await showOpened(last ? await api('/api/chats/open', { id: last.id, plain: plainWho() }) : await api('/api/chats/new', { who, plain: plainWho(), ...(project ? { project } : {}) }), turn);
};
app.openArtist = openLatestWith;
app.openVideographer = openLatestWith;
/** The project of the chat on screen ('' for Default or none). */
app.chatProject = () => chatUi.open?.project ?? '';

/**
 * "Ask about this picture" (the gallery): the picture goes on the next message of the chat on screen when that chat
 * talks (not an artist's or a Videographer's); else the host's latest chat opens (or the first hire who talks).
 */
app.askAboutPicture = async (url, name = '') => {
  const talks = p => p && p.kind !== 'image' && !p.video && !String(p.who).startsWith('node:');
  const here = chatUi.people.find(p => p.who === app.chatWho?.());
  try {
    if (!talks(here)) {
      const who = (chatUi.people.find(p => p.who === 'manager' && talks(p)) ?? chatUi.people.find(talks))?.who;
      if (!who) return app.chatNote('Nobody here talks about pictures yet: hire someone (Hire staff), then try again.');
      await openLatestWith(who);
    }
    app.showPanes?.();
    const res = await fetch(url);
    if (!res.ok) throw new Error('That picture is not there any more.');
    await app.attachPicture?.(await res.blob(), name ? (name.length > 40 ? `${name.slice(0, 40)}…` : name) : 'picture');
  } catch (err) {
    app.chatNote(err.message);
  }
};
/** The Videographers on the team (clips.js asks which one makes a clip from a picture). */
app.videographers = () => chatUi.people.filter(p => p.video);
$('#image-menu-open').addEventListener('click', () => $('#chat-menu-open').click());

/** The chat pane's head: the chat's name and who it is with ("New chat" until the first message names it). */
app.onChat = chat => {
  chatUi.open = chat;
  const changed = (chat?.id ?? '') !== (app.chatId ?? '');
  app.chatId = chat?.id ?? '';
  drawHead();
  app.drawAvatar?.();
  if (changed) app.chatChanged?.();
  // The office (the Office tab) follows the person this chat is with, at once.
  const person = app.chatPersonId?.();
  if (changed && person) app.office?.follow(person);
  if (chatUi.current !== app.chatId) {
    chatUi.current = app.chatId;
    drawChats();
  }
};
// A new answer says where it ran: the head shows it at once.
app.onBrain = ran => {
  app.lastRan = ran ?? '';
  app.onChat(chatUi.open);
};
// After a message: the chat may have just been made (and named), and it moves to the top of the list.
// `id`: the chat sent to, read by its id; `from`: the chat on screen when it was sent ('' = not made yet), and `who`: the
// person it was with. Shown only while this window is still there: a chat opened meanwhile (or in another window) is not
// taken away, and that includes another person's chat not made yet.
app.afterSend = async (id = app.chatId ?? '', from = id, who = '') => {
  await loadChats();
  if (!id) return;
  const r = await api(`/api/chat?id=${encodeURIComponent(id)}`).catch(() => null);
  const now = app.chatId ?? '';
  if (r?.chat && (now === id || (now === from && (from || !who || who === app.chatWho?.())))) app.onChat(r.chat);
};

/**
 * Shows a chat the server just opened (or made): its lines, its person's model in the list, its pictures. Each opening
 * is numbered: one pressed after it wins, so a slow one finishing late never shows the chat before over it. True when
 * it was shown; false when another opening came after it (Send to then sends nothing).
 */
let openTurn = 0;
async function showOpened(r, turn = ++openTurn) {
  await loadModels();
  if (turn !== openTurn) return false;
  if (r.model) await useModelOf({ model: r.model, kind: 'chat' });
  // An artist's chat: their picture model is picked in the pictures pane (Connect is still pressed by hand), and they draw.
  if (r.imageModel && app.status?.panes.image.state === 'disconnected' && [...panes.image.model.options].some(o => o.value === r.imageModel && !o.disabled)) {
    panes.image.model.value = r.imageModel;
    await api('/api/settings', { pane: 'image', model: r.imageModel }).catch(() => undefined);
  }
  if (turn !== openTurn) return false;
  showChat(r);
  // Then the lists that are slow to come (Draw as asks every linked PC about its staff): they follow, not hold it up.
  app.drawAs?.();
  loadChats();
  // Its answer is still coming, started from another window (or before a reload): it is shown once it is finished
  // (home.js watches Home's working list). One streaming in this window carries on in the chat by itself (app.js).
  // A chat answer still being written is followed live (showChat, app.js); a picture still being drawn shows when done.
  app.awaitAnswer = r.answering && !r.chat.live && !app.liveChat?.(r.chat.id) ? r.chat.id : '';
  if (app.awaitAnswer) app.chatNote(`${app.inSentence(chatUi.people.find(p => p.who === r.chat.who)?.name ?? 'They')} is still answering here: the answer shows when it is finished.`);
  setView('chat');
  if (!phone.matches) ($('#panes').dataset.show === 'image' ? $('#img-prompt') : $('#chat-input')).focus();
  refresh();
  return true;
}

async function openChat(id) {
  // Numbered when pressed, not when the answer comes: a slow chat pressed first never shows over one pressed after it.
  const turn = ++openTurn;
  try {
    const r = await api('/api/chats/open', { id, plain: plainWho() });
    if (turn !== openTurn) return;
    await showOpened(r, turn);
    // The artist's Character sets and @Name chips follow the chat's project (charsets.js).
    void app.charSets?.load();
  } catch (e) {
    if (e.status === 404) await loadChats();
    app.chatNote?.(e.message);
    setView('chat');
  }
}
app.openChat = openChat;
/** A hire's latest chat id ('' when none), for Model storage's Jump to chat. */
app.lastChatOf = who => chatUi.list.filter(c => c.who === who).sort((a, b) => String(b.updated).localeCompare(String(a.updated)))[0]?.id ?? '';
app.showOpened = showOpened;
/** A chat opening's number, taken at the press, for showOpened(r, turn) from another file: a later press wins. */
app.openTurn = () => ++openTurn;

// ---- New chat: who with? ----

/** A hire's model in words, as the server decides it for every screen (src/hiremodel.ts); the host's as before. */
function modelWords(p) {
  // A model on a linked PC: its name alone (the card's own "Runs on" line names the PC).
  if (p.use?.state === 'pc' && p.use.name) return p.use.name;
  return p.use ? (p.use.state === 'none' ? 'No model is loaded here' : p.use.text) : p.model === 'no model given' ? 'the model loaded here' : p.model;
}

/** Which New chat filter a person falls under: Agents, Video, Images, or Writing (coding) for everyone else. */
function staffKind(p) {
  if (p.roleId === 'agent') return 'agents';
  if (p.video || p.roleId === 'videographer') return 'video';
  if (p.kind === 'image') return 'images';
  return 'writing';
}

/**
 * Where a person runs, as every page names that PC (app.pcLabel, public/home.js; UI walk P1-1): the server's words
 * (src/server/people.ts) only for this PC, or before Home has read the linked PCs.
 */
const runsOnWords = p => (p.pcId && app.pcLabel && (homeUi.pcs ?? []).some(x => x.id === p.pcId) ? `${app.pcLabel(p.pcId)}${/, guest$/.test(p.pc) ? ', guest' : ''}` : p.pc);

/** The host's Change name form, open and what is typed in it: kept while the people are drawn again. */
const hostRename = { open: false, text: '' };
function drawPeople() {
  // The search box only when there are more than 6 to pick from.
  $('.new-chat-find').hidden = chatUi.people.length <= 6;
  const words = ($('.new-chat-find').hidden ? '' : $('#new-chat-search').value).toLowerCase().split(/\s+/).filter(Boolean);
  const kind = $('.new-chat-find').hidden ? 'all' : $('.new-chat-kinds [aria-pressed="true"]')?.dataset.kind ?? 'all';
  const matches = p => (kind === 'all' || staffKind(p) === kind) && words.every(w => `${p.name} ${p.role} ${modelWords(p)} ${runsOnWords(p)}`.toLowerCase().includes(w));
  const list = chatUi.people.filter(matches).map(p => {
    // A profile card: photo, name, role, model, node.
    const b = el('button', { class: 'person-card', type: 'button', 'data-key': `who:${p.who}`, title: p.hint },
      app.avatar(p.who, p.avatar),
      el('span', { class: 'person-name', text: p.name }),
      el('span', { class: 'person-role', text: p.role }),
      el('span', { class: 'person-line' }, el('span', { class: 'person-label', text: 'Model' }), el('span', { class: p.use?.pick ? 'model-gone' : '', text: p.use?.state === 'missing' ? 'Model deleted or missing' : modelWords(p) })),
      el('span', { class: 'person-line' }, el('span', { class: 'person-label', text: 'Runs on' }), el('span', { text: runsOnWords(p) })),
      el('span', { class: 'person-go', text: p.kind === 'image' ? 'Draw' : 'Chat' }));
    const li = el('li', {}, b);
    // The manager answers to the name given to it.
    if (p.who === 'manager') {
      const input = el('input', { type: 'text', maxlength: '30', autocomplete: 'off', 'data-key': 'host-name', 'aria-label': 'Its name', placeholder: 'The host' });
      input.value = hostRename.open ? hostRename.text : p.named ? p.name : '';
      input.addEventListener('input', () => { hostRename.text = input.value; });
      const form = el('form', { class: 'pick-name' },
        el('label', { class: 'field grow' }, el('span', { text: 'The name it answers to' }), input),
        el('button', { class: 'btn', type: 'submit', text: 'Save the name' }));
      form.hidden = !hostRename.open;
      form.addEventListener('submit', async e => {
        e.preventDefault();
        const fault = $('#new-chat-fault');
        fault.hidden = true;
        try {
          const d = await api('/api/names', { who: p.who, name: input.value });
          hostRename.open = false;
          chatUi.people = d.people;
          chatUi.list = d.chats;
          chatUi.recent = d.recent ?? chatUi.recent;
          drawChats();
          drawHead();
          refresh();
          drawPeople();
        } catch (err) {
          fault.textContent = err.message;
          fault.hidden = false;
        }
      });
      li.append(el('button', { class: 'link pick-rename', type: 'button', text: 'Change name', hidden: hostRename.open, onclick: e => { Object.assign(hostRename, { open: true, text: input.value }); form.hidden = false; e.target.hidden = true; input.focus(); input.select(); } }));
      li.append(form);
    }
    b.addEventListener('click', () => startChat(p.who, b));
    // They cannot answer as they are (no model loaded and none of their own, or theirs is gone): say so, and offer the fix.
    return li;
  });
  if (!list.length && (words.length || kind !== 'all') && chatUi.people.length) list.push(el('li', { class: 'hint', text: words.length ? 'Nobody matches. Try fewer words, or All.' : 'Nobody on your staff does that yet. Hire someone below.' }));
  else if (!list.length && chatUi.nobody) {
    list.push(el('li', { class: 'person-none', id: 'new-chat-none' },
      el('p', { class: 'hint', text: chatUi.nobody }),
      el('button', { class: 'btn primary', type: 'button', text: 'Hire staff', onclick: () => $('#new-chat-team').click() })));
  }
  const box = $('#new-chat-people');
  keepPlace(box, () => box.replaceChildren(...list));
}

async function startChat(who, button) {
  const fault = $('#new-chat-fault');
  fault.hidden = true;
  button.disabled = true;
  try {
    const project = newChatProject();
    const turn = ++openTurn;
    const r = await api('/api/chats/new', { who, plain: plainWho(), project });
    $('#new-chat').close();
    if (project) chatUi.openProjects.add(project);
    await showOpened(r, turn);
  } catch (e) {
    fault.textContent = e.message;
    fault.hidden = false;
  } finally {
    button.disabled = false;
  }
}

// ---- A person pressed in the left panel: New chat on the left, their recent chats on the right ----

/** How many of their chats the window lists at first, newest first; Load more shows as many again. */
const RECENT_SHOWN = 12;
let personWho = '';
/** The chat Resume chat opens (the one whose picture was pressed in Recent chats), or ''. */
let personResume = '';
/** An artist's chats show no preview until Show preview is pressed; it stays on until the window closes (nothing saved). */
let personShowPreview = false;
const previewDay = at => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const initialsOf = name => String(name).split(/\s+/).map(w => w[0] ?? '').join('').slice(0, 2).toUpperCase() || '?';
/**
 * A chat's preview in its row: the day's picture of its project's site (press = bigger), else the site's icon, else the
 * project's initials. Nothing at all (no space kept) for a chat in no project, or an artist's before Show preview
 * (`shown`: the window's or the person page's own Show preview).
 */
function chatPreview(c, artist, shown) {
  if (!c.project || (artist && !shown)) return null;
  const p = chatGroup(c);
  if (!p) return null;
  const v = chatUi.previews[c.project] ?? {};
  const q = `project=${encodeURIComponent(c.project)}`;
  if (v.at) {
    const when = `picture from ${previewDay(v.at)}`;
    const b = el('button', { class: 'person-chat-pic', type: 'button', title: `${p.name}: ${when}. Press to see it bigger.`, 'aria-label': `See the picture of ${p.name} bigger (${when})` },
      el('img', { src: `/api/previews/picture?${q}&at=${v.at}`, alt: '', loading: 'lazy' }),
      el('span', { text: previewDay(v.at) }));
    b.addEventListener('click', () => {
      $('#preview-big-title').textContent = p.name;
      $('#preview-big-img').src = `/api/previews/picture?${q}&at=${v.at}`;
      $('#preview-big-img').alt = `${p.name}, its site as it was then`;
      $('#preview-big-when').textContent = `This is the ${when}. A new one is taken in the background with the first message of the day in one of its chats, when its site is running.`;
      $('#preview-big').showModal();
    });
    return b;
  }
  const no = 'No picture yet: one is taken with the first message of the day in one of its chats, when its site is running.';
  if (v.icon) return el('span', { class: 'person-chat-pic', title: `${p.name}. ${no}` }, el('img', { class: 'pic-icon', src: `/api/previews/icon?${q}`, alt: '' }));
  return el('span', { class: 'person-chat-pic', title: `${p.name}. ${no}` }, el('span', { class: 'person-chat-initials', 'aria-hidden': 'true', text: initialsOf(p.name) }));
}
/**
 * A person's recent chats in `list`, newest first, shared by their window and their page in the middle panel: each row
 * "Project - subject - time" with the project's short description under it; the whole row and its Resume chat open it
 * (`open(id)`), and Load more shows RECENT_SHOWN more. `preview()` says whether an artist's previews are shown; `empty()`
 * gives what an empty list says. Returns their chats, whether they draw, and draw(how many).
 * @param {HTMLElement} list
 * @param {string} who
 * @param {string} name
 * @param {{ preview: () => boolean, open: (id: string) => unknown, empty?: () => HTMLLIElement }} how
 */
function personChatRows(list, who, name, { preview, open, empty }) {
  const theirs = chatUi.list.filter(c => c.who === who).sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
  const artist = chatUi.people.find(p => p.who === who)?.kind === 'image';
  const row = c => {
    // Project name - subject - date; the whole row opens it, and so does its Resume chat button.
    const b = el('button', { class: 'person-chat', type: 'button', title: `${c.title}: ${c.messages} message${c.messages === 1 ? '' : 's'}` },
      el('span', { class: 'person-chat-project', text: chatGroup(c)?.name ?? 'Default' }),
      el('span', { class: 'person-chat-sep', text: ' - ', 'aria-hidden': 'true' }),
      el('span', { class: 'person-chat-title', text: c.title }),
      el('span', { class: 'person-chat-sep', text: ' - ', 'aria-hidden': 'true' }),
      el('span', { class: 'person-chat-date', text: timeText(c.updated) }),
      // The project's short description: "Project 2026-10-12-1422" alone says nothing.
      chatUi.previews[c.project]?.about ? el('span', { class: 'person-chat-about', text: chatUi.previews[c.project].about }) : null);
    b.addEventListener('click', () => open(c.id));
    return el('li', { class: 'person-chat-item' }, chatPreview(c, artist, preview()), b,
      el('button', { class: 'btn primary person-chat-resume', type: 'button', text: 'Resume chat', 'aria-label': `Resume chat: ${c.title}`, onclick: () => open(c.id) }));
  };
  const draw = shown => {
    const rows = theirs.slice(0, shown).map(row);
    if (!rows.length) rows.push(empty ? empty() : el('li', { class: 'hint', text: `No chats with ${name} yet.` }));
    else if (theirs.length > shown) {
      rows.push(el('li', { class: 'person-chat-more' }, el('button', { class: 'link', type: 'button', text: `Load more (${theirs.length - shown} older)`, onclick: () => {
        draw(shown + RECENT_SHOWN);
        /** @type {NodeListOf<HTMLElement>} */ (list.querySelectorAll('.person-chat'))[shown]?.focus();
      } })));
    }
    list.replaceChildren(...rows);
  };
  return { theirs, artist, draw };
}

/**
 * A person's window: New chat, Edit staff (a hire), Resume chat (opened from one of their chats in Recent chats), then
 * their recent chats, each with its own Resume chat, and Load more.
 */
app.openPerson = async (who, name, opts = {}) => {
  personWho = who;
  personResume = opts.resume ?? '';
  // Off every time the window opens.
  if (!$('#person-chats').open) personShowPreview = false;
  await loadChats();
  if (personWho !== who) return;
  // The top line: their name, then their model, cut to 20 characters (the whole name on hover). None given: name only.
  const model = chatUi.people.find(p => p.who === who)?.model ?? '';
  const hasModel = model && !/^no model/i.test(model);
  $('#person-chats-title').replaceChildren(name, ...(hasModel ? [' ', el('span', { class: 'person-chats-model', title: model, text: model.length > 20 ? `${model.slice(0, 19)}…` : model })] : []));
  $('#person-chats-fault').hidden = true;
  $('#person-chats-face').replaceChildren(app.avatar ? app.avatar(who, name.slice(0, 2).toUpperCase()) : '');
  $('#person-chats-start').textContent = chatUi.people.find(p => p.who === who)?.kind === 'image' ? 'New chat (draw)' : 'New chat';
  $('#person-chats-edit').hidden = !(who.startsWith('staff:') && app.editStaff);
  $('#person-chats-resume').hidden = !personResume;
  const { theirs, artist, draw } = personChatRows($('#person-chats-list'), who, name, {
    preview: () => personShowPreview,
    open: async id => {
      $('#person-chats').close();
      await openChat(id);
    },
  });
  $('#person-chats-show').hidden = !artist || personShowPreview || !theirs.some(c => chatGroup(c));
  draw(RECENT_SHOWN);
  personDraw = draw;
  if (!$('#person-chats').open) $('#person-chats').showModal();
  (personResume ? $('#person-chats-resume') : $('#person-chats-start')).focus();
};
/** Redraws the person window's list (Show preview). */
/** @type {((shown: number) => void) | null} */
let personDraw = null;
$('#person-chats-show').addEventListener('click', () => {
  personShowPreview = true;
  $('#person-chats-show').hidden = true;
  personDraw?.($('#person-chats-list').querySelectorAll('.person-chat').length || RECENT_SHOWN);
  /** @type {HTMLElement | null} */ ($('#person-chats-list').querySelector('.person-chat-pic, .person-chat'))?.focus();
});
// Closing the window hides an artist's previews again.
$('#person-chats').addEventListener('close', () => { personShowPreview = false; });
$('#person-chats-edit').addEventListener('click', () => {
  $('#person-chats').close();
  app.editStaff(personWho.slice('staff:'.length));
});
$('#person-chats-resume').addEventListener('click', async () => {
  $('#person-chats').close();
  await openChat(personResume);
});
$('#person-chats-start').addEventListener('click', async e => {
  const b = /** @type {HTMLButtonElement} */ (e.currentTarget);
  $('#person-chats-fault').hidden = true;
  b.disabled = true;
  try {
    const turn = ++openTurn;
    const r = await api('/api/chats/new', { who: personWho, plain: plainWho() });
    $('#person-chats').close();
    await showOpened(r, turn);
  } catch (err) {
    $('#person-chats-fault').textContent = `No new chat was started: ${err.message}`;
    $('#person-chats-fault').hidden = false;
  } finally {
    b.disabled = false;
  }
});

// ---- A face on a PC card in Home's left panel: that person's page in the middle panel ----

/** Who the person page is for, what its head says, its own Show preview (off each time it opens) and its list's draw. */
const pageUi = { who: '', name: '', info: {}, preview: false, draw: /** @type {((shown: number) => void) | null} */ (null) };
/**
 * `who`'s page beside Home and the chat: their face, name, role, the PC they are on with its state word and their model;
 * New chat and Edit staff; then their recent chats. Nothing loads or starts until a chat is picked or New chat is pressed.
 * The top bar shows their PC at once, as an open chat with them does. `info`: { role, pc, pcId, word, model }.
 */
app.openPersonPage = async (who, name, info = {}) => {
  if (pageUi.who !== who || homeUi.view !== 'person') {
    pageUi.preview = false;
    $('#person-page-list').replaceChildren();
  }
  Object.assign(pageUi, { who, name, info });
  meters.person = { pc: info.pcId ?? '', who };
  $('#person-page-fault').hidden = true;
  drawPersonPage();
  setView('person');
  // Drawn at once from the lists already here, then again once they are read fresh.
  await loadChats();
  if (pageUi.who === who && homeUi.view === 'person') drawPersonPage();
};
function drawPersonPage() {
  const { who, name, info } = pageUi;
  const person = chatUi.people.find(p => p.who === who);
  const artist = person?.kind === 'image';
  $('#person-page-title').textContent = name;
  $('#person-page-face').replaceChildren(app.avatar ? app.avatar(who, name.slice(0, 2).toUpperCase()) : '');
  $('#person-page-role').textContent = info.role ?? '';
  $('#person-page-role').hidden = !info.role;
  // Name / role on one line, then the model, then the PC and its state.
  // The server says "no model given" in words when there is none: not "Model: no model given".
  $('#person-page-model').textContent = info.model && !/^no model/i.test(info.model) ? `Model: ${info.model}` : 'No model given';
  $('#person-page-where').replaceChildren(...[
    el('span', { text: info.pc ?? 'This PC' }),
    info.word ? el('span', { class: 'person-page-word', 'data-activity': info.activity ?? '', text: info.word }) : null].filter(Boolean));
  $('#person-page-start').textContent = artist ? 'New chat (draw)' : 'New chat';
  $('#person-page-edit').hidden = !(who.startsWith('staff:') && app.editStaff);
  // Memory: theirs for a hire, the team's for the host (a person on a linked PC keeps none here).
  $('#person-page-memory').hidden = who.startsWith('node:');
  const list = $('#person-page-list');
  const { theirs, draw } = personChatRows(list, who, name, {
    preview: () => pageUi.preview,
    open: id => openChat(id),
    empty: () => el('li', { class: 'person-page-none' }, el('p', { class: 'hint', text: `No chats with ${name} yet.` }),
      el('button', { class: 'btn primary', type: 'button', text: artist ? 'New chat (draw)' : 'New chat', onclick: e => personPageStart(e.currentTarget) })),
  });
  $('#person-page-show').hidden = !artist || pageUi.preview || !theirs.some(c => chatGroup(c));
  // A redraw keeps as many rows as Load more had shown.
  draw(Math.max(RECENT_SHOWN, list.querySelectorAll('.person-chat').length));
  pageUi.draw = draw;
}
async function personPageStart(b) {
  $('#person-page-fault').hidden = true;
  b.disabled = true;
  try {
    const turn = ++openTurn;
    const r = await api('/api/chats/new', { who: pageUi.who, plain: plainWho() });
    await showOpened(r, turn);
  } catch (err) {
    $('#person-page-fault').textContent = `No new chat was started: ${err.message}`;
    $('#person-page-fault').hidden = false;
  } finally {
    b.disabled = false;
  }
}
$('#person-page-start').addEventListener('click', e => personPageStart(e.currentTarget));
$('#person-page-edit').addEventListener('click', () => app.editStaff(pageUi.who.slice('staff:'.length)));
$('#person-page-show').addEventListener('click', () => {
  pageUi.preview = true;
  $('#person-page-show').hidden = true;
  pageUi.draw?.($('#person-page-list').querySelectorAll('.person-chat').length || RECENT_SHOWN);
  /** @type {HTMLElement | null} */ ($('#person-page-list').querySelector('.person-chat-pic, .person-chat'))?.focus();
});

// The window opens at once with the people already known, then is drawn again once the lists are read fresh (that took
// a second with many chats). Only the first time, with nobody known yet, does it wait.
// ---- New chat's Project fold: closed, its line says where the chat goes; open, a tile per project ----
// Tiles 5 across (fewer when narrow), names cut to 20 characters, the full name and its description on hover. Default
// first, + New project last (a name and a mini description: every project made here gets its one line). Newest to
// oldest: a project counts from when it was made or its last chat, whichever is later. Two rows at first, then See
// more, and a search box when there are more than 10.
/** How many project tiles fill two rows beside Default and + New project: 5 across, 3 or 2 on a narrow window (style.css). */
const newChatTileCount = () => 2 * (matchMedia('(max-width: 480px)').matches ? 2 : matchMedia('(max-width: 760px)').matches ? 3 : 5) - 2;
const pickUi = { project: '', all: false, q: '' };
const projectShort = (name, max = 20) => (name.length > max ? `${name.slice(0, max).trimEnd()}…` : name);
/** The project the New chat window has picked ('' = Default). */
const newChatProject = () => pickUi.project;
function projectsByUse() {
  const used = new Map();
  for (const c of chatUi.list) if (c.project && (used.get(c.project) ?? '') < (c.updated ?? '')) used.set(c.project, c.updated ?? '');
  const last = p => [used.get(p.id) ?? '', p.at ?? ''].sort().at(-1) ?? '';
  return [...chatUi.projects].sort((a, b) => last(b).localeCompare(last(a)));
}
function drawNewChatProject(want = pickUi.project) {
  pickUi.project = chatUi.projects.some(p => p.id === want) ? want : '';
  const now = chatUi.projects.find(p => p.id === pickUi.project);
  $('#new-chat-where-sum').textContent = `Project: ${now ? projectShort(now.name, 40) : 'Default'}`;
  /** @type {HTMLElement} */ ($('#new-chat-where-sum').parentElement).title = now ? `${now.name}${now.goal ? `: ${now.goal}` : ''}. What staff save goes into its folder.` : 'Default: no project. Saved files go into this chat\'s own folder.';
  const all = projectsByUse();
  $('.new-chat-pfind').hidden = all.length <= 10;
  const words = ($('.new-chat-pfind').hidden ? '' : pickUi.q).toLowerCase().split(/\s+/).filter(Boolean);
  const hits = all.filter(p => words.every(w => `${p.name} ${p.goal ?? ''}`.toLowerCase().includes(w)));
  const shown = pickUi.all || words.length ? hits : hits.slice(0, newChatTileCount());
  const tile = (id, name, title, cls = '') => {
    const b = el('button', { class: `new-chat-ptile${cls}`, type: 'button', 'data-key': `p:${id}`, title, 'aria-pressed': String(id === pickUi.project), text: name });
    b.addEventListener('click', () => {
      if (id === NEW_PROJECT) return openNewChatProjectForm();
      pickUi.project = id;
      drawNewChatProject();
    });
    return el('li', {}, b);
  };
  keepFocus($('#new-chat-projects'), [
    tile('', 'Default', 'No project: saved files go into this chat\'s own folder.'),
    ...shown.map(p => tile(p.id, projectShort(p.name), `${p.name}${p.goal ? `\n${p.goal.slice(0, 160)}` : ''}`)),
    tile(NEW_PROJECT, '+ New project', 'Make a project: a name and a one-line description. Its folder is made in the workspace.', ' new-chat-padd'),
  ]);
  const more = hits.length - shown.length;
  $('#new-chat-pmore-row').hidden = more <= 0 && !pickUi.all;
  $('#new-chat-pmore').textContent = more > 0 ? `See more (${more})` : 'See less';
}
function openNewChatProjectForm() {
  $('#new-chat-pname').value = '';
  $('#new-chat-pabout').value = '';
  $('#new-chat-pfault').hidden = true;
  $('#new-chat-pnew').hidden = false;
  $('#new-chat-pname').focus();
}
$('#new-chat-pmore').addEventListener('click', () => { pickUi.all = !pickUi.all; drawNewChatProject(); });
$('#new-chat-psearch').addEventListener('input', e => { pickUi.q = /** @type {HTMLInputElement} */ (e.target).value; drawNewChatProject(); });
$('#new-chat-pcancel').addEventListener('click', () => { $('#new-chat-pnew').hidden = true; });
$('#new-chat-pnew').addEventListener('submit', async e => {
  e.preventDefault();
  const say = $('#new-chat-pfault');
  say.hidden = true;
  try {
    const made = await api('/api/projects/create', { name: $('#new-chat-pname').value, about: $('#new-chat-pabout').value, fromChat: true });
    await loadChats();
    $('#new-chat-pnew').hidden = true;
    drawNewChatProject(made.id);
  } catch (err) {
    say.textContent = err.message;
    say.hidden = false;
  }
});
// Open or closed is kept in this browser.
$('#new-chat-where').open = store('new-chat-where') === '1';
$('#new-chat-where').addEventListener('toggle', e => store('new-chat-where', /** @type {HTMLDetailsElement} */ (e.target).open ? '1' : '0'));
/** New chat with `project` picked (a project page's + New chat). */
app.newChatIn = project => {
  pickUi.next = project;
  $('#rail-new').click();
};
$('#rail-new').addEventListener('click', async () => {
  $('#new-chat-fault').hidden = true;
  $('#new-chat-search').value = '';
  pickKind('all');
  if (!chatUi.people.length) await loadChats();
  pickUi.q = '';
  pickUi.all = false;
  $('#new-chat-psearch').value = '';
  $('#new-chat-pnew').hidden = true;
  // A project page's + New chat picks its project (app.newChatIn); otherwise the project of the latest chat (Default when
  // that one has none or its project is gone).
  drawNewChatProject(pickUi.next ?? latestChatProject(chatUi.projects, chatUi.list));
  pickUi.next = undefined;
  drawPeople();
  if (!$('#new-chat').open) $('#new-chat').showModal();
  ($('.new-chat-find').hidden ? $('#new-chat-people button') : $('#new-chat-search'))?.focus();
  await loadChats();
  if ($('#new-chat').open) {
    drawNewChatProject();
    drawPeople();
  }
});
// Search: by name, role or model; the cards that do not match are hidden.
$('#new-chat-search').addEventListener('input', () => drawPeople());
// Filters beside the search: one at a time; pressing the one that is on goes back to All.
function pickKind(kind) {
  for (const b of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.new-chat-kinds button'))) b.setAttribute('aria-pressed', String(b.dataset.kind === kind));
}
for (const b of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.new-chat-kinds button'))) {
  b.addEventListener('click', () => {
    pickKind(b.getAttribute('aria-pressed') === 'true' && b.dataset.kind !== 'all' ? 'all' : b.dataset.kind);
    drawPeople();
  });
}
$('#new-chat-team').addEventListener('click', () => {
  $('#new-chat').close();
  $('#team-open').click();
});

// ---- The chat's name in its head: the pencil (or a press on the name) turns it into a box; Enter or leaving it
// saves, Esc puts it back ----

function titleEdit(on) {
  const chat = chatUi.open;
  const can = !!chat && chat.here !== false;
  on = on && can;
  titleEditing = on ? chat.id : '';
  $('#chat-title').hidden = on;
  $('#chat-title-edit').hidden = on || !can;
  $('#chat-title-form').hidden = !on;
  if (!on) return;
  $('#chat-title-input').value = chat.title;
  $('#chat-title-input').focus();
  $('#chat-title-input').select();
}
$('#chat-title-edit').addEventListener('click', () => titleEdit(true));
$('#chat-title').addEventListener('click', () => titleEdit(true));
$('#chat-title-input').addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  e.preventDefault();
  titleEdit(false);
  $('#chat-title-edit').focus();
});
$('#chat-title-input').addEventListener('blur', () => {
  if (titleEditing) $('#chat-title-form').requestSubmit();
});
$('#chat-title-form').addEventListener('submit', async e => {
  e.preventDefault();
  const chat = chatUi.open;
  const title = $('#chat-title-input').value.replace(/\s+/g, ' ').trim();
  titleEdit(false);
  // Left empty or unchanged: nothing to save.
  if (!chat || !title || title === chat.title) return;
  try {
    const r = await api('/api/chats/rename', { id: chat.id, title });
    await loadChats();
    // P8-145: only onto the chat renamed; another opened meanwhile (the blur that saved this was a click on it) stays as it is.
    if (chatUi.open?.id === chat.id) app.onChat({ ...chatUi.open, ...r.chat });
  } catch (err) {
    app.chatNote?.(`The chat's name was not changed: ${err.message}`);
  }
});

/**
 * A chat with one of the staff: their model at the top of the gear's box and of the ⋯ menu, with Change model (Edit
 * staff opened at Select model) and Edit staff, so it is found where people look for it.
 */
function drawStaffModel(person, software, pc) {
  const id = person ? String(person.who).slice('staff:'.length) : '';
  const words = person ? `${person.name}'s model: ${software || 'none picked yet'}${software && pc ? ` on ${pc}` : ''}` : '';
  for (const [row, said] of [['#chat-staff-model', '#chat-staff-model-words'], ['#chat-menu-staff', '#chat-menu-staff-words']]) {
    $(row).hidden = !id || !app.editStaff;
    $(row).dataset.id = id;
    $(said).textContent = words;
  }
}
app.drawStaffModel = drawStaffModel;
const openStaff = (pick, close) => {
  const id = $('#chat-staff-model').dataset.id;
  if (!id) return;
  close();
  app.editStaff?.(id, { pick });
};
const closeGear = () => { const g = /** @type {HTMLDetailsElement} */ ($('#pane-chat .pane-settings')); if (g) g.open = false; };
$('#chat-staff-change').addEventListener('click', () => openStaff(true, closeGear));
// The gear's "Run auto test to find best settings?": the speed finder for the model this chat answers on (a hire's
// model, on the PC they work on; else the model picked in this box). A hire with no model picked goes to Select model.
$('#ctx-find').addEventListener('click', async () => {
  const id = $('#chat-staff-model').hidden ? '' : $('#chat-staff-model').dataset.id;
  if (!id) {
    const ref = /** @type {HTMLSelectElement} */ ($('#pane-chat select.model'))?.value ?? '';
    closeGear();
    return void app.openFinder?.(ref);
  }
  const list = (typeof team !== 'undefined' && team.data?.staff) || (await api('/api/staff').catch(() => null))?.staff || [];
  const m = list.find(s => s.id === id);
  if (!m?.model || m.use?.pick) return openStaff(true, closeGear);
  closeGear();
  app.openFinder?.(m.model, { name: m.name, who: `staff:${id}` });
});
$('#chat-staff-edit').addEventListener('click', () => openStaff(false, closeGear));
// Auto test beside Change model: the same speed finder as the line under the model box, which was easy to miss.
$('#chat-staff-autotest').addEventListener('click', () => $('#ctx-find').click());
$('#chat-menu-change').addEventListener('click', () => openStaff(true, () => $('#chat-menu').close()));
$('#chat-menu-edit').addEventListener('click', () => openStaff(false, () => $('#chat-menu').close()));

// ---- This chat: rename or delete ----

function chatMenu() {
  const c = chatUi.list.find(x => x.id === app.chatId);
  if (!c) return;
  $('#chat-menu-title').textContent = c.title;
  $('#chat-menu-about').textContent = `With ${c.name}. Started ${timeText(c.created)}, ${c.messages} message${c.messages === 1 ? '' : 's'}${c.pictures ? `, ${c.pictures} picture${c.pictures > 1 ? 's' : ''}` : ''}.`;
  $('#chat-menu-fault').hidden = true;
  app.resetClear?.();
  $('#chat-rename-text').value = c.title;
  $('#chat-delete-about').textContent = c.pictures
    ? `Erase this entire chat. Its ${c.pictures} picture${c.pictures > 1 ? 's' : ''} can go with it, or stay under "All chats" in an artist's chat.`
    : 'Erase this entire chat';
  const go = (text, pictures, primary) => el('button', { class: `btn${primary ? ' danger' : ''}`, type: 'button', text, onclick: () => deleteChat(c, pictures) });
  $('#chat-delete-actions').replaceChildren(...(c.pictures
    ? [go(`Delete the chat and its ${c.pictures} picture${c.pictures > 1 ? 's' : ''}`, 'delete', true), go('Delete the chat, keep the pictures', 'keep')]
    : [go('Delete the chat', 'keep', true)]));
  // Memory only where the top bar would have it (memory.js hides it for a chat with no notebook).
  $('#chat-menu-memory').hidden = $('#notebook-open').hidden;
  $('#chat-menu-copy').textContent = 'Copy';
  // No mute here: the mute at the top of the page, and right-click on a chat in the list, do that.
  $('#chat-menu').showModal();
}
$('#chat-menu-open').addEventListener('click', async () => {
  await loadChats();
  chatMenu();
});
// The whole chat's Save, Copy and Memory: the menu's buttons press the (hidden) top-bar ones, so each works as before.
$('#chat-menu-save').addEventListener('click', () => {
  $('#chat-menu').close();
  $('#chat-save').click();
});
$('#chat-menu-copy').addEventListener('click', () => {
  $('#chat-copy').click();
  // The copy says how it went on the top-bar button; here it is said on this one.
  setTimeout(() => { $('#chat-menu-copy').textContent = $('#chat-copy').title === 'Copied the whole chat' ? 'Copied' : 'Copy'; }, 300);
});
$('#chat-menu-memory').addEventListener('click', () => {
  $('#chat-menu').close();
  $('#notebook-open').click();
});
// Sent: for the last few answers, the system text, the tools and the settings exactly as the model got them, newest
// first (src/sentlast.ts). Your own messages are counted, not shown: they are in the chat.
$('#chat-menu-sent').addEventListener('click', async () => {
  $('#chat-menu').close();
  const list = $('#chat-sent-list');
  const about = $('#chat-sent-about');
  list.replaceChildren();
  try {
    const { sent } = await api('/api/chat/sent');
    about.textContent = sent.length
      ? 'Newest first: the last answers written since TOMLIN started, from any chat (a fold or a speed test counts too). Kept in memory only, never saved. Your own messages are counted, not shown.'
      : 'Nothing yet: send a message, then open this again. A linked PC on a build before 2.2.49 does not say what it sent.';
    const block = (/** @type {string} */ title, /** @type {string} */ text) => [el('h4', { text: title }), el('pre', { class: 'chat-sent-text', text })];
    for (const [i, s] of sent.entries()) {
      const turns = s.turns.map((/** @type {any} */ t) => `${t.role} ${Number(t.chars).toLocaleString('en-GB')}`).join(', ');
      list.append(el('details', { class: 'chat-sent-one', ...(i ? {} : { open: '' }) },
        el('summary', { text: `${timeText(s.at)} · ${s.model}${s.where ? ` on ${s.where}` : ''} · system text ${s.system.length.toLocaleString('en-GB')} characters${s.tools ? ` · tools ${s.tools.length.toLocaleString('en-GB')} characters` : ''}` }),
        ...block('System text (role, memory, rules and the rest, as sent)', s.system || '(none)'),
        ...block('Tools offered', s.tools || '(none)'),
        ...block('Settings', s.settings),
        el('p', { class: 'hint', text: `Messages in the request, with their length in characters: ${turns}.` })));
    }
  } catch (e) {
    about.textContent = /** @type {Error} */ (e).message;
  }
  $('#chat-sent').showModal();
});

$('#chat-rename').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const id = app.chatId;
    const r = await api('/api/chats/rename', { id, title: $('#chat-rename-text').value });
    $('#chat-menu').close();
    await loadChats();
    if (chatUi.open?.id === id) app.onChat({ ...chatUi.open, ...r.chat });
  } catch (err) {
    $('#chat-menu-fault').textContent = err.message;
    $('#chat-menu-fault').hidden = false;
  }
});

const TRASH = 'M9 3h6l1 2h4v2H4V5h4l1-2Zm-3 6h12l-1 12H7L6 9Zm4 2v8h2v-8h-2Zm4 0v8h2v-8h-2Z';
function trashIcon() {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', '16');
  s.setAttribute('height', '16');
  s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('fill', 'currentColor');
  p.setAttribute('d', TRASH);
  s.append(p);
  return s;
}

/**
 * After a chat is deleted the button that opened its window (the … beside it in the list) is gone, so the keyboard
 * would be left nowhere: it goes to the message box when a chat is on screen, else to the first chat in the list, else
 * to New chat.
 */
function focusAfterDelete() {
  const box = $('#chat-input');
  const to = [box, /** @type {HTMLButtonElement | null} */ (document.querySelector('.rail-recent-row')), $('#rail-new')]
    .find(x => x && x.offsetParent !== null && !x.disabled);
  to?.focus();
}

/** "Delete this chat?" with the choice for its pictures: delete them too, or keep them (they stay under All chats). */
const delDlg = el('dialog', { class: 'small-dlg del-dlg', 'aria-labelledby': 'del-title' });
document.body.append(delDlg);
function askDelete(c) {
  const n = c.pictures ?? 0;
  const fault = el('p', { class: 'fault', hidden: true });
  const go = async pictures => {
    try {
      await api('/api/chats/delete', { id: c.id, pictures });
      delDlg.close();
      await loadChats();
      // This window's chat stays on screen, unless it was the one deleted.
      showChat(c.id === app.chatId ? app.noChat() : await app.chatAgain());
      app.redrawGallery?.();
      focusAfterDelete();
    } catch (err) {
      // Already gone (deleted in another window, or a slow list pressed twice): nothing left to delete, so the window
      // says so and offers only Close, and the lists are read again.
      if (err.status === 404) return deletedAlready();
      fault.textContent = err.message;
      fault.hidden = false;
    }
  };
  const deletedAlready = async () => {
    delDlg.replaceChildren(el('div', { class: 'help-body' },
      el('h2', { id: 'del-title', text: 'Already deleted' }),
      el('p', { text: `"${c.title}" with ${c.name} is not there any more: it was already deleted.` }),
      el('div', { class: 'team-actions' }, el('button', { class: 'btn primary', type: 'button', text: 'Close', onclick: () => delDlg.close() }))));
    delDlg.querySelector('button')?.focus();
    await loadChats();
    if (c.id === app.chatId) showChat(app.noChat());
  };
  delDlg.replaceChildren(el('div', { class: 'help-body' },
    el('h2', { id: 'del-title', text: 'Delete this chat?' }),
    el('p', { text: `"${c.title}" with ${c.name}: ${c.messages > 1 ? `all ${c.messages} messages are` : c.messages === 1 ? 'its one message is' : 'it has no messages yet, and it is'} deleted for good.` }),
    fault,
    el('div', { class: 'team-actions' },
      n ? el('button', { class: 'btn danger', type: 'button', text: `Delete it and its ${n} picture${n > 1 ? 's' : ''}`, onclick: () => go('delete') }) : el('button', { class: 'btn danger', type: 'button', text: 'Delete it', onclick: () => go('keep') }),
      n ? el('button', { class: 'btn', type: 'button', text: 'Delete it, keep the pictures', onclick: () => go('keep') }) : null,
      el('button', { class: 'btn quiet', type: 'button', text: 'Cancel', onclick: () => delDlg.close() }))));
  delDlg.showModal();
}

async function deleteChat(c, pictures) {
  try {
    await api('/api/chats/delete', { id: c.id, pictures });
    $('#chat-menu').close();
    await loadChats();
    showChat(c.id === app.chatId ? app.noChat() : await app.chatAgain());
    app.redrawGallery?.();
  } catch (err) {
    // Already gone: the menu closes, the lists are read again, and the chat's line says so (no Delete left to press).
    if (err.status === 404) {
      $('#chat-menu').close();
      await loadChats();
      if (c.id === app.chatId) showChat(app.noChat());
      return app.chatNote?.(`"${c.title}" was already deleted.`);
    }
    $('#chat-menu-fault').textContent = err.message;
    $('#chat-menu-fault').hidden = false;
  }
}

// app.js asks for the open chat before this file is read: when its answer came first, the head and the subject open now
// are drawn here.
loadChats().then(() => (chatUi.open ? null : api('/api/chat'))).then(r => {
  if (r?.chat && !chatUi.open) app.onChat(r.chat);
}).catch(() => undefined);
