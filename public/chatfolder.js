// @ts-check
// Folder for the chat on screen (I5, folder permissions from a chat): Folder in the chat box's Options gives this chat a
// folder of yours for its file tools (Windows' picker on this PC, or a typed path), or a whole drive (offered, marked not
// recommended), or takes it back to its own folder. The server keeps it (src/chatfolders.ts) and checks it each time.
// A chat not made yet (L14): the folder picked is checked and held here, and goes with its first message (send in
// chatview.js), which gives it to the chat as it is made.
'use strict';
{
  const pick = /** @type {HTMLButtonElement} */ ($('#folder-pick'));
  const panel = /** @type {HTMLElement} */ ($('#folder-panel'));
  /** What the server said for the chat on screen. */
  let now = { folder: '', drive: false, why: '' };
  let said = '';
  /** Why the chat's folder could not be read ('' = it was): the label then says it is not known (third audit UI10). */
  let failed = '';
  /**
   * Each chat shown counts one: a folder read or set answered after another chat was opened is not put on the chat on
   * screen (third audit UI06, UI07), as app.pageTicket does for pages.
   */
  let chatTurn = 0;
  /** The chat on screen, by its id and who it is with: two chats not made yet, with two people, are two chats. */
  let shownKey = '|';
  const keyNow = (/** @type {any} */ chat) => `${chat?.id ?? ''}|${chat?.who ?? app.chatWho?.() ?? ''}`;
  const chatTicket = () => {
    const turn = chatTurn;
    return () => turn !== chatTurn;
  };
  /**
   * Reads and sets of the folder are one sequence too: an answer that a later read or set came after is not shown over
   * that one's, so two reads of the same chat finishing out of order show the latest (cold audit round 2).
   */
  let folderSeq = 0;
  const folderTicket = () => {
    const turn = chatTurn;
    const seq = ++folderSeq;
    return () => turn !== chatTurn || seq !== folderSeq;
  };

  const nameOf = (/** @type {string} */ p) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
  function label() {
    pick.textContent = failed ? 'Folder: not known' : !now.folder ? 'Folder: its own' : now.drive ? `Folder: whole ${now.folder.slice(0, 2)}` : `Folder: ${nameOf(now.folder)}`;
    pick.setAttribute('aria-pressed', String(!!now.folder));
    pick.title = failed ? "TOMLIN did not say which folder this chat's file tools work in. Click to see why, and Try again there." : now.folder ? `This chat's file tools work in ${now.folder}. Click to change it.` : "This chat's file tools work in its own folder. Click to give it a folder of yours.";
  }

  /** The folder held for a chat not made yet, for its first message: { folder, drive }, or null for its own. */
  app.newChatFolder = () => (!app.chatId && now.folder ? { folder: now.folder, drive: now.drive } : null);

  async function load() {
    now = { folder: '', drive: false, why: '' };
    said = '';
    failed = '';
    const late = folderTicket();
    if (app.chatId) {
      try {
        const r = await api('/api/chat/folder/get', { chatId: app.chatId });
        if (late()) return;
        now = { folder: String(r.folder ?? ''), drive: r.drive === true, why: String(r.why ?? '') };
      } catch (e) {
        if (late()) return;
        // The label says it is not known, and the panel says what went wrong, with Try again.
        failed = e.message || 'TOMLIN did not answer.';
      }
    }
    label();
    if (!panel.hidden) draw();
  }

  async function setFolder(/** @type {string} */ folder, drive = false) {
    const late = folderTicket();
    const left = chatTicket();
    const chatId = app.chatId;
    try {
      const r = await api('/api/chat/folder', { chatId, folder, drive });
      // Set for the chat it was asked for: another opened meanwhile shows its own, read for it.
      if (late()) return;
      now = { folder: String(r.folder ?? ''), drive: r.drive === true, why: '' };
      failed = '';
      said = !chatId
        ? (now.folder ? `Done: this chat's file tools work in ${now.folder} from its first answer. The first file use there asks for your OK.` : 'Done: this chat works in its own folder.')
        : now.folder ? `Done: this chat's file tools work in ${now.folder} from its next answer. The first file use there asks for your OK.` : "Done: this chat works in its own folder again.";
    } catch (e) {
      if (left()) return void app.chatNote?.(`The folder was not changed for the chat you left: ${e.message}`);
      if (late()) return;
      said = e.message;
    }
    label();
    draw();
  }

  function draw() {
    const status = el('p', { class: 'hint', role: 'status', text: said });
    const typed = el('input', { type: 'text', maxlength: '260', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Full folder path', placeholder: 'or type a full path, such as C:\\Users\\you\\Documents\\Writing' });
    const letter = el('input', { type: 'text', maxlength: '3', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Drive letter', placeholder: 'D:', class: 'folder-drive' });
    // Its X folds it away again, as the Folder button does (lib/closex.js).
    const x = closeX(() => {
      panel.hidden = true;
      pick.setAttribute('aria-expanded', 'false');
      pick.focus();
    }, 'Close the folder panel');
    x.classList.add('panel-x');
    panel.replaceChildren(x,
      failed
        ? el('div', { class: 'row folder-row' }, el('p', { class: 'warn-line', text: `TOMLIN did not say which folder this chat's file tools work in: ${failed}` }),
          el('button', { class: 'btn', type: 'button', text: 'Try again', onclick: () => void load() }))
        : el('p', { text: now.folder ? `This chat's file tools work in ${now.folder}${now.drive ? ' (a whole drive)' : ''}.` : "This chat's file tools work in its own folder (its project's folder, or its own in the workspace)." }),
      now.why ? el('p', { class: 'warn-line', text: now.why }) : '',
      el('div', { class: 'row folder-row' },
        el('button', { class: 'btn', type: 'button', text: 'Select folder…', title: "Opens Windows' folder picker on the PC TOMLIN runs on", onclick: async () => {
          said = 'The folder picker is open on this PC (it may be behind this window).';
          draw();
          // The picker waits on the person: the chat it was opened for is kept, and a pick for a chat left since changes nothing.
          const late = chatTicket();
          try {
            const r = await api('/api/chat/folder/pick', {});
            if (late()) return void (r.dir && app.chatNote?.(`The folder you picked, ${r.dir}, was for the chat you left, so nothing was changed. Open that chat and pick it again there.`));
            if (r.dir) await setFolder(r.dir, /^[a-z]:[\\/]?$/i.test(r.dir));
            else {
              said = 'Nothing picked: nothing was changed.';
              draw();
            }
          } catch (e) {
            if (late()) return;
            said = e.message;
            draw();
          }
        } }),
        typed,
        el('button', { class: 'btn', type: 'button', text: 'Use this folder', onclick: () => (typed.value.trim() ? setFolder(typed.value.trim()) : typed.focus()) })),
      el('details', { class: 'folder-drive-box' },
        el('summary', { text: 'Give it a whole drive (not recommended)' }),
        el('p', { class: 'warn-line', text: 'Not recommended: a model in this chat could then read or change any of your files on that drive, not only one folder. Windows, Program Files and AppData stay closed to it.' }),
        el('div', { class: 'row folder-row' }, letter,
          el('button', { class: 'btn', type: 'button', text: 'Give the whole drive', onclick: () => {
            const d = letter.value.trim().replace(/[\\/]+$/, '');
            if (!/^[a-z]:?$/i.test(d)) {
              said = 'Type a drive letter, such as D:.';
              return draw();
            }
            return setFolder(`${d.slice(0, 1).toUpperCase()}:\\`, true);
          } }))),
      now.folder ? el('div', { class: 'row folder-row' }, el('button', { class: 'btn quiet', type: 'button', text: 'Back to its own folder', onclick: () => setFolder('') })) : '',
      el('p', { class: 'hint', text: 'Only this chat. After a change, the first file use asks for your OK again. Nothing is copied, moved or deleted.' }),
      status);
  }

  pick.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    pick.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden) draw();
  });

  // Another chat on screen: its own folder (or the one given to it).
  const shown = app.onChat;
  app.onChat = chat => {
    try {
      shown?.(chat);
    } finally {
      // Another chat: answers still on their way are for the one before (the same chat drawn again keeps them).
      if (keyNow(chat) !== shownKey) chatTurn++;
      shownKey = keyNow(chat);
      panel.hidden = true;
      pick.setAttribute('aria-expanded', 'false');
      void load();
    }
  };
  label();
}
