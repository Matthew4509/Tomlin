// @ts-check
// Which project a chat's work belongs to (chats.js): the chat pane's Project list and the pictures pane's, the New project
// window, and putting a chat in a project.
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/** The last choice in a chat's project list: a window asks the name, the project is made and the chat put in it. */
const NEW_PROJECT = '+new';

/** The list's last choice when more projects exist than the list holds: pressing it opens the list with every project. */
const ALL_PROJECTS = '+all';
/** How many recent projects the Project list holds before "All projects…". */
const PROJECT_MENU_CAP = 8;

/**
 * The projects of the Project list under its line, most recently used first: by the newest chat in each (`updated`),
 * the projects with no chat after them by name. `chats` are this person's chats; a project not in `projects` (hidden or
 * deleted) is left out. At most `cap` unless `all`; the chat's own project (`current`) is always among them, once.
 * `more` says whether projects were left out (the list then ends with "All projects…").
 * @param {Array<{ id: string, name: string }>} projects
 * @param {Array<{ project?: string, updated?: string }>} chats
 * @param {string} [current] the open chat's project id
 * @param {boolean} [all] every project, not only the first `cap`
 * @param {number} [cap]
 */
function projectChoices(projects, chats, current = '', all = false, cap = PROJECT_MENU_CAP) {
  const used = new Map();
  for (const c of chats) if (c.project && (used.get(c.project) ?? '') < (c.updated ?? '')) used.set(c.project, c.updated ?? '');
  const ordered = [...projects].sort((a, b) => (used.get(b.id) ?? '').localeCompare(used.get(a.id) ?? '') || a.name.localeCompare(b.name));
  if (all || ordered.length <= cap) return { list: ordered, more: false };
  const list = ordered.slice(0, cap);
  const mine = ordered.find(x => x.id === current);
  if (mine && !list.includes(mine)) list[cap - 1] = mine;
  return { list, more: true };
}

/**
 * The project of the person's most recent chat ('' when it is in Default or its project is gone): what a new chat starts in.
 * @param {Array<{ id: string }>} projects
 * @param {Array<{ project?: string, updated?: string }>} chats
 */
function latestChatProject(projects, chats) {
  /** @type {{ project?: string, updated?: string } | null} */
  let best = null;
  for (const c of chats) if (!best || (c.updated ?? '') > (best.updated ?? '')) best = c;
  return best?.project && projects.some(x => x.id === best.project) ? best.project : '';
}

/**
 * Wires the two Project lists and the New project window, and gives `drawChatProject(chat)` (draws both lists for the
 * open chat) and `putInProject(chat, project)`. `page` is the page's own names unless a test gives its own.
 * @param {any} [page]
 */
function chatProjectLists(page) {
  // The page's names (script-level in app.js and chats.js), read only when no `page` is given.
  const p = page ?? { $, el, chatUi, api, app, drawChats, loadChats };
  function drawChatProject(chat) {
    // The chat pane's list and the pictures pane's (an artist's chat is shown there, and had no way to pick its project).
    for (const [rowId, selId] of [['#chat-project-row', '#chat-project'], ['#image-project-row', '#image-project']]) {
      const row = p.$(rowId);
      row.hidden = !chat || chat.here === false;
      if (row.hidden) continue;
      const sel = /** @type {HTMLSelectElement} */ (p.$(selId));
      const known = p.chatUi.projects.some(x => x.id === chat.project);
      const { list, more } = projectChoices(p.chatUi.projects, p.chatUi.list, known ? chat.project : '', p.showAll === chat.id);
      const opt = x => p.el('option', { value: x.id, text: x.name.length > 50 ? `${x.name.slice(0, 50)}…` : x.name });
      // Default, Create new, a line, then the recent projects (a native line in the list; browsers that draw none show nothing).
      sel.replaceChildren(p.el('option', { value: '', text: 'Default' }), p.el('option', { value: NEW_PROJECT, text: 'Create new' }), p.el('hr'), ...list.map(opt), ...(more ? [p.el('option', { value: ALL_PROJECTS, text: 'All projects…' })] : []));
      sel.value = known ? chat.project : '';
    }
  }
  /** The id of the chat whose list "All projects…" opened to every project (until it is moved or another chat is drawn). */
  p.showAll = '';
  const newProjectDlg = p.$('#project-new');
  /** "Use an existing folder…": the tick shows the path box; the path is checked by the server as it is typed and the full path it will use is shown. */
  const existing = { path: '' };
  p.$('#project-new-existing')?.addEventListener('change', e => {
    p.$('#project-new-existing-field').hidden = !e.target.checked;
    if (e.target.checked) p.$('#project-new-existing-path').focus();
  });
  p.$('#project-new-existing-path')?.addEventListener('change', async () => {
    const say = p.$('#project-new-existing-say');
    const typed = p.$('#project-new-existing-path').value.trim();
    existing.path = '';
    say.textContent = '';
    if (!typed) return;
    try {
      existing.path = (await p.api('/api/projects/folder/check', { folder: typed })).folder;
      say.textContent = `The project will work in ${existing.path}`;
    } catch (err) {
      say.textContent = err.message;
    }
  });
  p.$('#project-new-form').addEventListener('submit', async e => {
    e.preventDefault();
    const chat = p.chatUi.open;
    const say = p.$('#project-new-fault');
    say.hidden = true;
    if (!chat) return newProjectDlg.close();
    try {
      const made = await p.api('/api/projects/create', { name: p.$('#project-new-name').value, about: p.$('#project-new-about').value, fromChat: true, ...(p.$('#project-new-existing')?.checked ? { existingFolder: p.$('#project-new-existing-path').value } : {}) });
      await p.loadChats();
      newProjectDlg.close();
      await putInProject(chat, made.id);
    } catch (err) {
      say.textContent = err.message;
      say.hidden = false;
    }
  });
  p.$('#project-new-cancel').addEventListener('click', () => newProjectDlg.close());
  // Closed without a project made (Cancel, Escape): the list shows the chat's own project again.
  newProjectDlg.addEventListener('close', () => {
    if (p.chatUi.open) drawChatProject(p.chatUi.open);
  });
  for (const projectList of [p.$('#chat-project'), p.$('#image-project')]) projectList.addEventListener('change', async () => {
    const chat = p.chatUi.open;
    if (!chat) return;
    if (projectList.value === ALL_PROJECTS) {
      // The same list with every project, opened again so the one wanted can be pressed.
      p.showAll = chat.id;
      drawChatProject(chat);
      try { projectList.showPicker?.(); } catch { /* a browser that will not open it from here: the list is longer, press it again */ }
      return;
    }
    if (projectList.value === NEW_PROJECT) {
      p.$('#project-new-name').value = '';
      p.$('#project-new-about').value = '';
      if (p.$('#project-new-existing')) {
        p.$('#project-new-existing').checked = false;
        p.$('#project-new-existing-field').hidden = true;
        p.$('#project-new-existing-path').value = '';
        p.$('#project-new-existing-say').textContent = '';
      }
      p.$('#project-new-fault').hidden = true;
      newProjectDlg.showModal();
      p.$('#project-new-name').focus();
      return;
    }
    await putInProject(chat, projectList.value);
  });
  /** The chat into a project ('' = Default): its files move with it (the server says so), and the lists are drawn again. */
  async function putInProject(chat, project) {
    p.showAll = '';
    try {
      const r = await p.api('/api/chats/project', { id: chat.id, project });
      // Another chat was opened while this one moved (its files move with it): that one stays the open chat. The lists
      // still show where the moved chat went.
      const still = p.chatUi.open?.id === chat.id;
      if (still) p.chatUi.open = { ...p.chatUi.open, project: r.chat.project, saveTo: r.chat.saveTo };
      p.chatUi.list = r.chats;
      p.chatUi.recent = r.recent ?? [];
      // Its project opens in Recent chats, so the chat is seen where it went.
      if (project) p.chatUi.openProjects.add(project);
      p.drawChats();
      if (!still) return;
      drawChatProject(p.chatUi.open);
      // An artist's Character sets and @Name chips follow the chat into its new project at once.
      void p.app.charSets?.load();
      if (r.said) p.app.chatNote?.(r.said);
    } catch (e) {
      // Said, and the list put back, only in the chat it is about.
      if (p.chatUi.open?.id !== chat.id) return;
      p.app.chatNote?.(e.message);
      drawChatProject(chat);
    }
  }
  return { drawChatProject, putInProject };
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { NEW_PROJECT, ALL_PROJECTS, PROJECT_MENU_CAP, projectChoices, latestChatProject, chatProjectLists });
