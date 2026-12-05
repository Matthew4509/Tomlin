// @ts-check
// Which project a chat's work belongs to (chats.js): the chat pane's Project list and the pictures pane's, the New project
// window, and putting a chat in a project.
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/** The last choice in a chat's project list: a window asks the name, the project is made and the chat put in it. */
const NEW_PROJECT = '+new';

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
      sel.replaceChildren(p.el('option', { value: '', text: 'Default' }), ...p.chatUi.projects.map(x => p.el('option', { value: x.id, text: x.name.length > 50 ? `${x.name.slice(0, 50)}…` : x.name })), p.el('option', { value: NEW_PROJECT, text: '+ New project…' }));
      sel.value = known ? chat.project : '';
    }
  }
  const newProjectDlg = p.$('#project-new');
  p.$('#project-new-form').addEventListener('submit', async e => {
    e.preventDefault();
    const chat = p.chatUi.open;
    const say = p.$('#project-new-fault');
    say.hidden = true;
    if (!chat) return newProjectDlg.close();
    try {
      const made = await p.api('/api/projects/create', { name: p.$('#project-new-name').value, about: p.$('#project-new-about').value, fromChat: true });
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
    if (projectList.value === NEW_PROJECT) {
      p.$('#project-new-name').value = '';
      p.$('#project-new-about').value = '';
      p.$('#project-new-fault').hidden = true;
      newProjectDlg.showModal();
      p.$('#project-new-name').focus();
      return;
    }
    await putInProject(chat, projectList.value);
  });
  /** The chat into a project ('' = Default): its files move with it (the server says so), and the lists are drawn again. */
  async function putInProject(chat, project) {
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

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { NEW_PROJECT, chatProjectLists });
