// @ts-check
// The chat's right panel, under Subjects: a scratch pad (kept as you type) and the prompt library: Snippets (global), the
// same in every chat, and Snippets (<project>) in a project's chats: prompts or notes to copy or put into the message box
// again, listed in the Browse window. No model reads them (src/notes.ts keeps data/notes.json).
// Everything here sits in one block: page scripts share one global scope, so no name of this file can clash.
'use strict';
{
  const pad = $('#scratch-text');
  const padState = $('#scratch-state');
  const newBox = $('#snippet-new');
  const note = $('#snippet-note');
  /** `data` is the /api/notes answer: { scratch, snippets }. */
  const notes = { data: /** @type {any} */ (null), loading: false };
  let padDirty = false;
  let padTimer = 0;
  // The words this window's pad started from (as last loaded or saved): sent with each save, so a save never goes
  // over words another window saved meanwhile. Null when not loaded.
  /** @type {string | null} */
  let padBase = null;
  const clash = $('#scratch-clash');

  // ---- Loading: at the start, and again on the next status tick if it failed (the app lock was up, or the server) ----
  // One sequence for the pad's loads and saves (padSeq), and a count of its edits: a load that a save or an edit
  // came after (or that a save was still on its way at) does not put its older words in the pad (third audit UI17).
  let padSeq = 0;
  let padEdits = 0;
  let padSaving = 0;
  // One save at a time: a save asked for while one is on its way waits for its answer and then goes with the words
  // that save stored as its base ('mine' for Keep mine). Two at once sent the same old base, so the second was refused.
  /** @type {false | 'auto' | 'mine'} */
  let padAgain = false;
  async function load() {
    if (notes.loading) return;
    notes.loading = true;
    const seq = padSeq;
    const edits = padEdits;
    const saving = padSaving;
    try {
      notes.data = await api('/api/notes');
      const stored = notes.data.scratch;
      if (padBase === null && padDirty) {
        // Typed before the pad's first read came: nothing was saved (UI16). The same words, or none stored, are saved
        // now; other words stored are a clash, and he picks which to keep.
        padBase = stored;
        if (stored && stored !== pad.value) {
          $('#scratch-clash-said').textContent = "The scratch pad already held other words, saved before this page had read them, so the words typed here were not saved over them. Keep mine saves the words here; Use the other window's puts the saved words here instead.";
          clash.hidden = false;
          say('Not saved', true);
        } else void savePad();
      } else if (!padDirty && clash.hidden && seq === padSeq && edits === padEdits && !saving && !padSaving) {
        pad.value = stored;
        padBase = stored;
      }
      drawSnippets();
    } catch {
      notes.data = null;
    }
    notes.loading = false;
  }
  app.onStatus.push(() => {
    if (!notes.data) load();
  });
  load();
  // Back to this window: another may have changed the pad (or the snippets) meanwhile.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !padDirty) load();
  });

  // ---- Scratch pad: saved a moment after typing stops, when the box is left, and when the page closes ----
  const say = (text, fault = false) => {
    padState.textContent = text;
    padState.classList.toggle('fault-line', fault);
  };
  // While Keep mine / Use the other window's is showing, nothing is saved by itself (leaving the box would send the
  // same refused save again, and its answer could come back after his choice): only Keep mine saves.
  async function savePad(mine = false) {
    clearTimeout(padTimer);
    if (!padDirty || (!clash.hidden && mine !== true)) return;
    // Not read yet: the words stay here, unsaved, until the first read says what the pad holds (third audit UI16).
    if (padBase === null) return void say('Not saved yet: the scratch pad is still being read.');
    if (padSaving) {
      padAgain = mine === true ? 'mine' : padAgain || 'auto';
      return;
    }
    padAgain = false;
    padDirty = false;
    const seq = ++padSeq;
    const words = pad.value;
    padSaving++;
    try {
      notes.data = { ...(await api('/api/notes', { scratch: words, ...(mine !== true ? { was: padBase } : {}) })), id: undefined };
      padSaving--;
      if (seq !== padSeq) return;
      padBase = words;
      clash.hidden = true;
      say(padDirty ? 'Saving…' : 'Saved');
      // Typed (or left the box) while this one was on its way: those words go now, checked against these.
      const again = padAgain;
      padAgain = false;
      if (again && padDirty) void savePad(again === 'mine');
    } catch (e) {
      padSaving--;
      padAgain = false;
      if (seq !== padSeq) return;
      padDirty = true;
      // Another window saved the pad meanwhile: these words stay here, and he picks which to keep.
      if (e.status === 409) {
        $('#scratch-clash-said').textContent = e.message;
        clash.hidden = false;
        say('Not saved', true);
        return;
      }
      say(`Not saved: ${e.message}`, true);
    }
  }
  $('#scratch-mine').addEventListener('click', () => {
    padDirty = true;
    savePad(true);
  });
  $('#scratch-theirs').addEventListener('click', async () => {
    clearTimeout(padTimer);
    padSeq++;
    try {
      notes.data = await api('/api/notes');
      pad.value = notes.data.scratch;
      padBase = notes.data.scratch;
      padDirty = false;
      clash.hidden = true;
      drawSnippets();
      say('The other window\'s words are here now.');
    } catch (e) {
      say(`Not loaded: ${e.message}`, true);
    }
    pad.focus();
  });
  pad.addEventListener('input', () => {
    padDirty = true;
    padEdits++;
    say(clash.hidden ? 'Saving…' : 'Not saved', !clash.hidden);
    clearTimeout(padTimer);
    padTimer = setTimeout(() => savePad(), 700);
  });
  pad.addEventListener('blur', () => savePad());
  addEventListener('pagehide', () => {
    // Not read yet: nothing is sent, so stored words are never replaced unchecked (third audit UI16).
    if (!padDirty || padBase === null) return;
    fetch('/api/notes', { method: 'POST', keepalive: true, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scratch: pad.value, ...(padBase !== null ? { was: padBase } : {}) }) }).catch(() => undefined);
  });

  // ---- Save note: the scratch pad as a file, in the notes folder or a project's admin notes (src/folders.ts) ----
  const where = $('#note-where');
  const noteSaid = $('#note-said');
  /** The projects to pick from, read again each time the list is opened (one may have been made meanwhile). */
  function drawWhere() {
    const was = where.value;
    const projects = typeof chatUi === 'undefined' ? [] : chatUi.projects;
    where.replaceChildren(el('option', { value: '', text: 'Notes' }), ...projects.map(p => el('option', { value: p.id, text: `${p.name.length > 40 ? `${p.name.slice(0, 40)}…` : p.name}: admin notes` })));
    where.value = projects.some(p => p.id === was) ? was : '';
  }
  where.addEventListener('focus', drawWhere);
  where.addEventListener('pointerdown', drawWhere);
  $('#note-save').addEventListener('click', async () => {
    noteSaid.hidden = false;
    noteSaid.classList.remove('fault-line');
    try {
      const r = await api('/api/notes/save', { text: pad.value, project: where.value });
      noteSaid.textContent = `Saved in ${r.where} as ${r.path.split('/').pop()}.`;
    } catch (e) {
      noteSaid.textContent = e.message;
      noteSaid.classList.add('fault-line');
    }
  });

  // ---- The prompt library: Snippets (global), and Snippets (<project>) when the open chat is in a project ----
  // Each block saves into its own place; Browse opens the library on that place. The save icon on the message box saves too.
  const browseDlg = $('#snippets-dlg');
  const browseNote = $('#snippets-dlg-note');
  const groups = $('#snippet-groups');
  const find = $('#snippets-find');
  const scopeSel = $('#snippets-scope');
  let undoTimer = 0;
  /** The library's place on show: '' global, a project's id, or '*' everything. */
  let showing = '';
  /** A line under a block's Save, or (`where`) in the library window. */
  function tell(text, fault = false, where = note, ...more) {
    clearTimeout(undoTimer);
    where.replaceChildren(text, ...more);
    where.classList.toggle('fault', fault);
    where.hidden = !text;
  }

  /** The open chat's project, as { id, name }, or null (a chat in Default, none open, or the tools are on Home). */
  function openProject() {
    if (typeof chatUi === 'undefined' || onHome()) return null;
    const id = String(chatUi.open?.project ?? '');
    if (!id) return null;
    const p = chatUi.projects.find(x => x.id === id);
    return { id, name: p?.name || 'this project' };
  }
  /** A place's name, for titles and the library's Show list. */
  function placeName(project) {
    if (!project) return 'Snippets (global)';
    const p = typeof chatUi === 'undefined' ? null : chatUi.projects.find(x => x.id === project);
    const name = p?.name || 'a project no longer here';
    return `Snippets (${name.length > 40 ? `${name.slice(0, 40)}…` : name})`;
  }
  const inPlaceAll = () => notes.data?.snippets ?? [];
  const inPlace = project => inPlaceAll().filter(s => (s.project || '') === project);

  async function act(body) {
    const before = new Set((notes.data?.snippets ?? []).map(s => s.id));
    const r = await api('/api/notes', body);
    notes.data = r;
    drawSnippets();
    return { id: r.id, existed: !!r.id && before.has(r.id) };
  }

  /**
   * The project the words in the project block's box were typed for, kept when the chat on screen moves to another
   * project (null: none kept, they go to the open chat's project): they are saved where they were typed (third audit UI18).
   * @type {string | null}
   */
  let psnippetFor = null;
  /** One block in the panel: its box saves into `place()` ('' global, or the open chat's project). */
  function block(form, box, said, place) {
    box.addEventListener('input', () => {
      if (!box.value.trim()) psnippetFor = null;
    });
    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (!box.value.trim()) return tell('Nothing to save: type the prompt or note first, then press Save.', true, said);
      const project = place();
      try {
        const r = await act({ add: box.value, project });
        tell(r.existed ? `Already saved${project ? ` in ${placeName(project)}` : ''}: moved to the top.` : project ? `Saved in ${placeName(project)}.` : 'Saved.', false, said);
        if (project && psnippetFor === project) psnippetFor = null;
        box.value = '';
      } catch (err) {
        tell(err.message, true, said);
      }
    });
    // Ctrl+Enter in the box saves it (Enter alone is a new line).
    box.addEventListener('keydown', e => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        form.requestSubmit();
      }
    });
  }
  block($('#snippet-form'), newBox, note, () => '');
  block($('#psnippet-form'), $('#psnippet-new'), $('#psnippet-note'), () => psnippetFor ?? openProject()?.id ?? '');
  /** The chat on screen is in another project now: words typed in the project box keep the project they were typed for. */
  function keepPsnippet() {
    const now = openProject()?.id ?? '';
    if (!$('#psnippet-new').value.trim() || !drawnProject || now === drawnProject) return;
    if (psnippetFor === null) psnippetFor = drawnProject;
    if (psnippetFor === now) psnippetFor = null;
    else tell(`The words in this box were typed for ${placeName(psnippetFor)}: Save keeps them there.`, false, $('#psnippet-note'));
  }

  /** Into the message box: on its own if the box is empty, else on a new line after what is there. */
  function use(text) {
    const box = $('#chat-input');
    box.value = box.value.trim() ? `${box.value.replace(/\s+$/, '')}\n${text}` : text;
    box.dispatchEvent(new Event('input', { bubbles: true }));
    browseDlg.close();
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);
  }

  async function remove(s) {
    const at = notes.data.snippets.findIndex(x => x.id === s.id);
    try {
      await act({ remove: s.id });
    } catch (e) {
      return tell(e.message, true, browseNote);
    }
    const first = s.title || (s.text.length > 40 ? `${s.text.slice(0, 40)}…` : s.text);
    const undo = el('button', { class: 'link', type: 'button', text: 'Undo' });
    undo.addEventListener('click', async () => {
      try {
        await act({ restore: s, at });
        tell('Put back.', false, browseNote);
      } catch (e) {
        tell(e.message, true, browseNote);
      }
    });
    tell(`Deleted "${first}". `, false, browseNote, undo);
    undoTimer = setTimeout(() => {
      if (browseNote.contains(undo)) tell('', false, browseNote);
    }, 10000);
  }

  /** One press copies it; the button says Copied for two seconds. */
  function copyNow(text) {
    const b = el('button', { class: 'btn primary snippet-copy-big', type: 'button', text: 'Copy', title: 'Copy this snippet' });
    let timer = 0;
    b.addEventListener('click', async () => {
      const ok = await app.copyText(text);
      b.textContent = ok ? 'Copied' : 'Select and press Ctrl+C';
      clearTimeout(timer);
      timer = setTimeout(() => {
        b.textContent = 'Copy';
      }, 2000);
    });
    return b;
  }

  /** The panel shows how many each place holds, and the project block only for a chat in a project. */
  let drawnProject = '';
  function drawSnippets() {
    $('#snippets-count').textContent = `(${inPlace('').length})`;
    const p = openProject();
    drawnProject = p?.id ?? '';
    $('#psnippets-fold').hidden = !p;
    if (p) {
      $('#psnippets-title').textContent = placeName(p.id);
      $('#psnippets-count').textContent = `(${inPlace(p.id).length})`;
    }
    if (browseDlg.open) drawBrowse();
  }
  // Another chat opened, or the open chat moved to another project: the project block follows it.
  const chatBefore = app.onChat;
  app.onChat = chat => {
    try {
      chatBefore?.(chat);
    } finally {
      if ((chat?.project ?? '') !== drawnProject) {
        keepPsnippet();
        drawSnippets();
      }
    }
  };
  app.onStatus.push(() => {
    if (notes.data && (openProject()?.id ?? '') !== drawnProject) {
      keepPsnippet();
      drawSnippets();
    }
  });

  // ---- One set of tools, two places: the chat's Tools tab, and Home's when Home shows its Tools tab ----
  const toolsHome = $('#home-panel-tools');
  const toolsChat = $('#panel-tools');
  const onHome = () => toolsHome.contains(pad);
  /** Moves the scratch pad and snippets to where they show now (nothing is copied: typing in one is typing in both). */
  function placeTools() {
    const home = homeUi.view === 'home' && !toolsHome.hidden;
    const to = home ? toolsHome : toolsChat;
    if (to.contains(pad)) return;
    const typing = document.activeElement;
    to.append(...(home ? toolsChat : toolsHome).children);
    if (typing instanceof HTMLElement && to.contains(typing)) typing.focus({ preventScroll: true });
    drawSnippets();
  }
  app.placeTools = placeTools;
  const viewBefore = app.onView;
  app.onView = view => {
    try {
      viewBefore?.(view);
    } finally {
      placeTools();
    }
  };

  /** The library's Show list: global, every project that has snippets (and the open chat's), and everything. */
  function drawScopes() {
    const ids = new Set(inPlaceAll().map(s => s.project || '').filter(Boolean));
    const open = openProject();
    if (open) ids.add(open.id);
    if (showing && showing !== '*') ids.add(showing);
    const opts = [['', placeName('')], ...[...ids].map(id => [id, placeName(id)]).sort((a, b) => a[1].localeCompare(b[1])), ['*', 'Everything']];
    scopeSel.replaceChildren(...opts.map(([value, text]) => el('option', { value, text: value === '*' ? text : `${text} (${inPlace(value).length})` })));
    scopeSel.value = showing;
  }
  function drawBrowse() {
    const all = showing === '*' ? inPlaceAll() : inPlace(showing);
    const q = find.value.trim().toLowerCase();
    const shown = q ? all.filter(s => `${s.title} ${s.subject} ${s.text}`.toLowerCase().includes(q)) : all;
    if (!shown.length) {
      groups.replaceChildren(el('p', { class: 'hint snippet-empty', text: all.length ? 'None match those words.' : `Nothing in ${showing === '*' ? 'the library' : placeName(showing)} yet. Type one in its box in the right panel and press Save, or press the save icon in the corner of the message box.` }));
      return;
    }
    // Subjects in the order of their newest snippet; snippets with no subject last. Everything: grouped by place first.
    const key = s => (showing === '*' ? `${placeName(s.project || '')}${s.subject ? `: ${s.subject}` : ''}` : s.subject || '');
    const bySubject = new Map();
    for (const s of shown) {
      const k = key(s);
      if (!bySubject.has(k)) bySubject.set(k, []);
      bySubject.get(k).push(s);
    }
    const keys = [...bySubject.keys()].sort((a, b) => Number(a === '') - Number(b === ''));
    const named = keys.some(k => k);
    groups.replaceChildren(...keys.map(k => el('section', {},
      named ? el('h3', { text: k || 'No subject' }) : null,
      el('ul', { class: 'snippet-list' }, ...bySubject.get(k).map(s => {
        const words = el('p', { class: 'snippet-text', text: s.text, title: s.text.length > 200 ? 'Press to see all of it' : '' });
        words.addEventListener('click', () => words.classList.toggle('open'));
        return el('li', { class: 'snippet' },
          el('div', {}, s.title ? el('p', { class: 'snippet-name', text: s.title }) : null, words),
          el('div', { class: 'snippet-acts' },
            copyNow(s.text),
            el('button', { class: 'link', type: 'button', text: 'Use', title: 'Puts it into the message box (after anything typed there)', onclick: () => use(s.text) }),
            el('button', { class: 'link', type: 'button', text: 'Delete', onclick: () => remove(s) })));
      })))));
  }

  function openLibrary(place) {
    tell('', false, browseNote);
    find.value = '';
    showing = place;
    drawScopes();
    drawBrowse();
    browseDlg.showModal();
  }
  // Browse sits in the fold's heading: pressing it opens the library and leaves the fold as it is.
  /** @param {HTMLElement} b @param {() => string} place */
  const browseFrom = (b, place) => b.addEventListener('click', e => {
    e.preventDefault();
    e.stopPropagation();
    openLibrary(place());
  });
  browseFrom($('#snippet-browse'), () => '');
  browseFrom($('#psnippet-browse'), () => openProject()?.id ?? '');
  scopeSel.addEventListener('change', () => {
    showing = scopeSel.value;
    drawBrowse();
  });
  find.addEventListener('input', drawBrowse);

  // ---- Save to the prompt library: the save icon in the corner of the message box (global, or the chat's project) ----
  const saveDlg = $('#prompt-save-dlg');
  const saveFault = $('#prompt-save-fault');
  const saveWhere = $('#prompt-save-where');
  /** Each opening of the save window counts one: a save answered after it was closed or opened again leaves it as it is (third audit UI19). */
  let saveTurn = 0;
  $('#prompt-save').addEventListener('click', () => {
    saveTurn++;
    saveFault.hidden = true;
    $('#prompt-save-text').value = $('#chat-input').value;
    $('#prompt-save-subject').value = '';
    const p = openProject();
    saveWhere.replaceChildren(el('option', { value: '', text: placeName('') }), ...(p ? [el('option', { value: p.id, text: placeName(p.id) })] : []));
    saveWhere.value = p?.id ?? '';
    const subjects = [...new Set(inPlaceAll().map(s => s.subject).filter(Boolean))];
    $('#prompt-subjects').replaceChildren(...subjects.map(s => el('option', { value: s })));
    saveDlg.showModal();
    ($('#prompt-save-text').value.trim() ? $('#prompt-save-subject') : $('#prompt-save-text')).focus();
  });
  $('#prompt-save-cancel').addEventListener('click', () => saveDlg.close());
  $('#prompt-save-form').addEventListener('submit', async e => {
    e.preventDefault();
    const place = saveWhere.value;
    const turn = saveTurn;
    const here = () => turn === saveTurn && saveDlg.open;
    try {
      const r = await act({ add: $('#prompt-save-text').value, subject: $('#prompt-save-subject').value, project: place });
      if (here()) saveDlg.close();
      tell(r.existed ? 'Already saved: moved to the top.' : `Saved to ${placeName(place)}.`, false, place ? $('#psnippet-note') : note);
    } catch (err) {
      if (!here()) return void tell(`Not saved: ${err.message}`, true, place ? $('#psnippet-note') : note);
      saveFault.textContent = err.message;
      saveFault.hidden = false;
    }
  });

  // ---- The folds: open on a wide screen (unless he closed one), closed on a narrow one, where the panel is above the chat ----
  const wide = matchMedia('(min-width: 901px)');
  const folds = [$('#scratch-fold'), $('#snippets-fold'), $('#psnippets-fold')];
  const kept = f => {
    try {
      return localStorage.getItem(`sm-fold-${f.dataset.fold}`);
    } catch {
      return null;
    }
  };
  function fit() {
    for (const f of folds) f.open = wide.matches && kept(f) !== 'closed';
  }
  for (const f of folds) {
    f.addEventListener('toggle', () => {
      if (!wide.matches) return;
      try {
        localStorage.setItem(`sm-fold-${f.dataset.fold}`, f.open ? 'open' : 'closed');
      } catch {
        // Private window or blocked storage: the fold still works, it is just not remembered.
      }
    });
  }
  wide.addEventListener('change', fit);
  fit();
}
