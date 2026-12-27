// @ts-check
// Recent changes in the Tools tab (index.html #changes-fold): the newest save points of the open chat's project
// (src/savepoints.ts, read with /api/savepoints/recent), each with who and what, when, the files it changed and What
// changed (chatview.js whatChanged, as the project's page uses it). The project's page has the whole list and the
// Keep save points switch: a button opens it. Read again when another chat opens or the chat moves to another project,
// after an answer that made a save point (chatview.js calls app.onSavePoint), after a Put back here, and on Refresh.
// Nothing is read while the part is folded or the Tools tab is not the one shown: it is read when it comes into view.
// A chat in no project has no save points: its part lists the files changed in its own folder in the last 3 days
// instead (/api/chat/tree/newest), each opening in Files (filesside.js app.peekFile), read again when it saves one.
// Uses app.js's helpers ($, el, api, app), chats.js's chatUi and lib/putbackwords.js's POINTS_OFF_WORDS.
// Everything here sits in one block: page scripts share one global scope, so no name of this file can clash.
'use strict';
{
  /** How many save points the side bar shows: the project's page has the rest. */
  const SIDE_POINTS = 5;
  /** How many files of one save point are named, each on its own line. */
  const SIDE_FILES = 6;
  const fold = $('#changes-fold');
  const body = $('#changes-body');
  const toolsHome = $('#home-panel-tools');
  /** `project` is the one read (or being read), `recent` the route's answer, `stale` says it must be read again. */
  const ui = { project: '', name: '', recent: /** @type {any} */ (null), fault: '', said: '', stale: true, drawn: false, reading: 0 };
  /** A chat in no project: `chat` is the one read, `got` what its folder's newest files are. */
  const alone = { chat: '', got: /** @type {any} */ (null), fault: '', stale: true, reading: 0 };

  const ago = at => {
    const s = Math.max(0, (Date.now() - at) / 1000);
    return s < 90 ? 'just now' : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 129600 ? `${Math.round(s / 3600)} h ago` : new Date(at).toLocaleDateString();
  };

  /** The open chat's project, as { id, name }, or null (a chat in Default, none open, or the tools are on Home). */
  function openProject() {
    if (toolsHome.contains(fold)) return null;
    const id = String(chatUi.open?.project ?? '');
    if (!id) return null;
    return { id, name: chatUi.projects.find(x => x.id === id)?.name || 'this project' };
  }
  /** On screen: unfolded, and in the Tools tab that is shown now. */
  const inView = () => fold.open && !(/** @type {HTMLElement} */ (fold.parentElement)).hidden;

  async function read() {
    const id = ui.project;
    const turn = ++ui.reading;
    ui.stale = false;
    let next = null;
    let fault = '';
    try {
      next = await api('/api/savepoints/recent', { project: id });
    } catch (e) {
      fault = e.message;
    }
    // Another project was opened, or a newer read began, while this one was away.
    if (ui.project !== id || ui.reading !== turn) return;
    ui.recent = next ?? ui.recent;
    ui.fault = fault;
    ui.drawn = false;
    draw();
  }

  const KIND_WORD = { new: 'new', changed: 'changed', gone: 'removed', left: 'no longer kept' };
  // A Put back makes save points of its own, which go on top: the list is read again, with what it said above it.
  const putBackDone = async (/** @type {string} */ said) => {
    ui.said = said;
    await read();
  };
  const point = p => el('li', { class: 'pp-point' },
    el('div', { class: 'pp-point-line' }, el('span', { text: String(p.message).split('\n')[0] }), el('span', { class: 'pp-file-at', text: ago(new Date(p.at).getTime()) })),
    p.files.length ? el('ul', { class: 'side-files' },
      ...p.files.slice(0, SIDE_FILES).map(f => el('li', { text: `${f.path} (${KIND_WORD[f.kind] ?? f.kind})` })),
      p.files.length > SIDE_FILES ? el('li', { text: `and ${p.files.length - SIDE_FILES} more` }) : null)
      : el('p', { class: 'hint', text: 'No file changed.' }),
    p.files.length ? whatChanged({ project: ui.project }, p.id, putBackDone) : null);

  function parts() {
    const r = ui.recent;
    const page = el('button', { class: 'btn quiet', type: 'button', text: 'Open the project page', title: `${ui.name}'s page: every save point, and the Keep save points switch`, onclick: () => app.openProjectPage?.(ui.project) });
    const again = el('button', { class: 'btn quiet', type: 'button', text: 'Refresh', title: 'Read the save points again', onclick: () => void read() });
    const btns = el('div', { class: 'snippet-btns' }, page, again);
    if (!r) return [el('p', { class: ui.fault ? 'hint fault-line' : 'hint', text: ui.fault || 'Reading the save points…' }), ui.fault ? btns : null];
    if (r.state === 'own') return [el('p', { class: 'hint', text: `${r.why || 'This folder has its own git history, so TOMLIN keeps no save points in it.'} Use your own git tools to see and undo changes.` }), btns];
    if (r.state === 'packed') return [el('p', { class: 'hint', text: 'Git packed this history (git gc), and TOMLIN cannot read a packed history yet, so it keeps no save points here. The earlier save points are safe: git, GitHub Desktop or VS Code show them.' }), btns];
    const more = r.points.length - SIDE_POINTS;
    return [
      ui.fault ? el('p', { class: 'hint fault-line', text: ui.fault }) : null,
      // A history made before the folder was seen to be inside the person's git repository: shown, no longer added to.
      r.why ? el('p', { class: 'hint', text: r.why }) : null,
      r.state === 'off' ? el('p', { class: 'hint', text: `${r.points.length ? POINTS_OFF_WORDS : POINTS_OFF_WORDS.replace(/ The save points below stay\.$/, '')} The project page turns them on.` }) : null,
      ui.said ? el('p', { class: 'hint', role: 'status', text: ui.said }) : null,
      r.points.length ? el('ul', { class: 'pp-points' }, ...r.points.slice(0, SIDE_POINTS).map(point))
        : el('p', { class: 'hint', text: r.state === 'off' ? 'No save points.' : 'No save points from the last 3 days: one comes after an answer that saves a file here.' }),
      more > 0 ? el('p', { class: 'hint', text: `and ${more} earlier ${more === 1 ? 'one' : 'ones'} on the project page` }) : null,
      btns,
    ];
  }

  /** The open chat when it is in no project (and the tools are not on Home), or ''. */
  const lonelyChat = () => (toolsHome.contains(fold) || chatUi.open?.project ? '' : String(app.chatId ?? ''));

  async function readAlone() {
    const chat = alone.chat;
    const turn = ++alone.reading;
    alone.stale = false;
    let got = null;
    let fault = '';
    try {
      got = await api('/api/chat/tree/newest', { chatId: chat });
    } catch (e) {
      fault = e.message;
    }
    if (alone.chat !== chat || alone.reading !== turn) return;
    alone.got = got ?? alone.got;
    alone.fault = fault;
    drawAlone();
  }

  /** Recent changes for a chat in no project: the newest files in its folder, as it has no save points. */
  function drawAlone() {
    const chat = lonelyChat();
    if (chat !== alone.chat) Object.assign(alone, { chat, got: null, fault: '', stale: true });
    if (!chat) return void body.replaceChildren(el('p', { class: 'hint', text: 'Open a chat in a project to see its recent changes.' }));
    if (alone.stale && inView()) void readAlone();
    const g = alone.got;
    const open = el('button', { class: 'btn quiet', type: 'button', text: 'Open folder', title: g?.top ? `Show ${g.top} in File Explorer` : "Show this chat's folder in File Explorer", onclick: async () => {
      try {
        await api('/api/chat/tree/open', { chatId: chat, path: '' });
      } catch (e) {
        alone.fault = e.message;
        drawAlone();
      }
    } });
    const again = el('button', { class: 'btn quiet', type: 'button', text: 'Refresh', title: 'Look at the folder again', onclick: () => void readAlone() });
    const btns = el('div', { class: 'snippet-btns' }, open, again);
    const fault = alone.fault ? el('p', { class: 'hint fault-line', text: alone.fault }) : null;
    if (!g) return void body.replaceChildren(fault ?? el('p', { class: 'hint', text: 'Reading this chat\'s folder…' }), btns);
    const file = f => el('li', { class: 'pp-point' },
      el('div', { class: 'pp-point-line' },
        el('button', { class: 'side-file-link', type: 'button', text: f.path, title: `Show ${f.path} in Files above`, onclick: () => app.peekFile?.(f.path) }),
        el('span', { class: 'pp-file-at', text: ago(new Date(f.at).getTime()) })));
    body.replaceChildren(.../** @type {Node[]} */ ([
      fault,
      el('p', { class: 'hint', text: `This chat is in no project, so TOMLIN keeps no save points for it. Its files are kept in ${g.top}.` }),
      g.files.length ? el('ul', { class: 'pp-points' }, ...g.files.map(file))
        : el('p', { class: 'hint', text: `No file changed there in the last ${g.days} days.` }),
      g.more ? el('p', { class: 'hint', text: 'Files shows the rest.' }) : null,
      btns,
    ].filter(x => x)));
  }

  function draw() {
    const p = openProject();
    if ((p?.id ?? '') !== ui.project) Object.assign(ui, { project: p?.id ?? '', recent: null, fault: '', said: '', stale: true, drawn: false });
    ui.name = p?.name ?? '';
    $('#changes-state').textContent = ui.name;
    if (!p) return void drawAlone();
    if (ui.stale && inView()) void read();
    // Drawn only when what it shows is new: a list on screen stays (and an open What changed with it) meanwhile.
    if (ui.drawn) return;
    ui.drawn = true;
    body.replaceChildren(.../** @type {Node[]} */ (parts().filter(x => x)));
  }
  /** The list may have changed: read again now when on screen, or when it next comes into view. */
  function readAgain() {
    ui.stale = true;
    draw();
  }

  // Another chat opened, or the open chat moved to another project.
  const chatBefore = app.onChat;
  app.onChat = chat => {
    try {
      chatBefore?.(chat);
    } finally {
      if (String(chat?.project ?? '') !== ui.project) draw();
    }
  };
  // Home and the chat share one set of tools (notes.js moves them): on Home there is no open chat's project.
  const viewBefore = app.onView;
  app.onView = view => {
    try {
      viewBefore?.(view);
    } finally {
      draw();
    }
  };
  // An answer made a save point: it is the newest one now.
  app.onSavePoint = readAgain;
  // An answer saved a file with no save point (a chat in no project): its folder's newest files are read again.
  const savedBefore = app.onFilesSaved;
  app.onFilesSaved = () => {
    try {
      savedBefore?.();
    } finally {
      alone.stale = true;
      draw();
    }
  };
  // The Tools tab picked (either place): what was waiting to be read is read.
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
