// @ts-check
// Files (open, edit and save plain text files in one workspace folder) and the blog writer. Uses app.js's helpers ($, el, api, app).
'use strict';

const filesDlg = $('#files');
const fileState = { folder: '', files: /** @type {{ path: string, bytes: number, at: number }[]} */ ([]), path: '', saved: '' };
const fileEditor = $('#file-text');
const fileNote = $('#file-note');

function fileFault(message) {
  const f = $('#files-fault');
  f.textContent = message ?? '';
  f.hidden = !message;
}

const sizeText = n => (n < 1024 ? `${n} B` : `${Math.round(n / 1024)} KB`);

function drawFileList() {
  const box = $('#file-list');
  box.replaceChildren();
  if (!fileState.files.length) box.append(el('p', { class: 'hint', text: 'No files yet. Type a name below and press New file, or write a blog post.' }));
  for (const f of fileState.files) {
    const b = el('button', { class: `file-item${f.path === fileState.path ? ' current' : ''}`, type: 'button', title: `${f.path} · ${sizeText(f.bytes)} · ${new Date(f.at).toLocaleString()}` }, el('span', { text: f.path }), el('span', { class: 'hint', text: sizeText(f.bytes) }));
    b.addEventListener('click', () => openFile(f.path));
    box.append(b);
  }
}

async function loadFiles() {
  const r = await api('/api/files');
  fileState.folder = r.folder;
  fileState.files = r.files;
  $('#files-folder').value = r.folder;
  drawFileList();
}

function dirty() {
  return fileState.path && fileEditor.value !== fileState.saved;
}
// Text typed and not saved stays through the app lock (lock.js): the file's, and a blog draft's.
app.workHere.push(() => !!dirty() || blogUnsaved());

/**
 * Each open of a file (and each change of folder, which closes it) counts one: an open answered after another was asked
 * for is dropped, so a slow read never puts its file over the one opened since, or over words typed there (third audit
 * UI01). A save keeps the path it was for, and says it was saved only while that file is still the open one (UI02).
 */
let fileTurn = 0;
const fileTicket = () => {
  const turn = ++fileTurn;
  return () => turn !== fileTurn;
};

async function openFile(path) {
  if (dirty() && !(await askHere($('#file-ask-box'), `${fileState.path} has changes you have not saved. Open another file and lose them?`, 'Open it, lose the changes', 'Stay here'))) return;
  fileFault(null);
  const late = fileTicket();
  try {
    const r = await api(`/api/files/read?path=${encodeURIComponent(path)}`);
    if (late()) return;
    // Typed in the file open now while this one was read: asked again, never written over unasked (cold audit round 2).
    if (dirty() && !(await askHere($('#file-ask-box'), `${fileState.path} has changes you have not saved. Open ${r.path} and lose them?`, 'Open it, lose the changes', 'Stay here'))) return;
    if (late()) return;
    fileState.path = r.path;
    fileState.saved = r.text;
    fileEditor.value = r.text;
    fileEditor.disabled = false;
    $('#file-name').textContent = r.path;
    $('#file-save').disabled = false;
    fileNote.textContent = '';
    drawFileList();
  } catch (e) {
    if (!late()) fileFault(e.message);
  }
}

async function saveFile(path, text, create, newOnly = false) {
  fileFault(null);
  try {
    const r = await api('/api/files/save', { path, text, create, ...(newOnly ? { newOnly: true } : {}) });
    await loadFiles();
    return r;
  } catch (e) {
    fileFault(e.message);
    return null;
  }
}

$('#file-save').addEventListener('click', async () => {
  // What was sent is what is saved: words typed while the save was on its way stay unsaved (outside audit DATA-05).
  const sent = fileEditor.value;
  const path = fileState.path;
  const turn = fileTurn;
  const r = await saveFile(path, sent, false);
  // Another file opened (or the folder changed) while it saved: that file's words and note are not this save's.
  if (r && (turn !== fileTurn || fileState.path !== path)) return;
  if (r) {
    fileState.saved = sent;
    if (dirty()) fileNote.textContent = `Saved ${r.path}, but not what you typed since: save again. The earlier version is kept as ${r.path}.bak.`;
    else fileNote.textContent = `Saved ${r.path}. The earlier version is kept as ${r.path}.bak.`;
  }
});
fileEditor.addEventListener('input', () => {
  fileNote.textContent = dirty() ? 'Unsaved changes.' : '';
});
$('#file-new-form').addEventListener('submit', async e => {
  e.preventDefault();
  const name = $('#file-new').value.trim();
  if (!name) {
    fileFault('Type a name for the new file first, for example notes.md.');
    return $('#file-new').focus();
  }
  const r = await saveFile(name.includes('.') ? name : `${name}.md`, '', true, true);
  if (r) {
    $('#file-new').value = '';
    await openFile(r.path);
  }
});
$('#file-add-answer').addEventListener('click', () => {
  if (!fileState.path) return fileFault('Open a file first.');
  const last = [...document.querySelectorAll('#chat-log .msg.assistant')].filter(m => !m.querySelector('.chat-pic')).at(-1);
  if (!last) return fileFault('There is no chat answer yet.');
  // P8-39: the answer's own words, kept on its bubble (app.js drawChat, chatview.js done), with their line breaks and
  // without the Thought fold or a card's words. A bubble without them (an older kind of line) is read as before.
  const own = last instanceof HTMLElement ? last.dataset.answer : undefined;
  const text = (own ?? [...last.childNodes].filter(n => !(n instanceof Element && n.classList.contains('speed'))).map(n => n.textContent).join('')).trim();
  fileEditor.value += `${fileEditor.value && !fileEditor.value.endsWith('\n') ? '\n\n' : ''}${text}\n`;
  fileEditor.dispatchEvent(new Event('input'));
  fileNote.textContent = 'Added the last chat answer at the end. Save to keep it.';
});
$('#file-ask').addEventListener('click', () => {
  if (!fileState.path) return fileFault('Open a file first.');
  const input = $('#chat-input');
  // P8-40: words already in the message box stay; the file goes after them.
  const was = input.value.trimEnd();
  input.value = `${was ? `${was}\n\n` : ''}Here is my file ${fileState.path}:\n\n${fileEditor.value}\n\n`;
  filesDlg.close();
  app.showPanes?.();
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  app.chatNote(was ? 'The file is in the message box, after what was already there. Type what you want done with it, then send.' : 'The file is in the message box. Type what you want done with it, then send.');
});
$('#files-folder-form').addEventListener('submit', async e => {
  e.preventDefault();
  fileFault(null);
  // Changing the folder closes the open file: unsaved changes are asked about first.
  if (dirty() && !(await askHere($('#file-ask-box'), `${fileState.path} has changes you have not saved. Use the other folder and lose them?`, 'Change folder, lose the changes', 'Stay here'))) return;
  $('#files-folder-note').textContent = '';
  // The open file closes: an open still on its way is dropped.
  fileTicket();
  try {
    const r = await api('/api/files/folder', { path: $('#files-folder').value.trim() });
    $('#files-folder-note').textContent = r.made ? `That folder did not exist, so TOMLIN made it. If the name has a typo, type the right one and press Use this folder again.` : 'Now using this folder. Jobs are kept in the folder too: the jobs in the old folder stay there, and come back if you switch back to it.';
    fileState.folder = r.folder;
    fileState.files = r.files;
    fileState.path = '';
    fileEditor.value = '';
    fileEditor.disabled = true;
    $('#file-save').disabled = true;
    $('#file-name').textContent = 'No file open';
    $('#files-folder').value = r.folder;
    drawFileList();
  } catch (err) {
    fileFault(err.message);
  }
});

// ---- Blog writer ----

const blog = { title: '', path: '', saved: /** @type {{ title: string, body: string } | null} */ (null) };
/**
 * A post in the editor with words not saved as they are now: never saved, or changed since its last save (third audit
 * UI03). The app lock keeps the page for it, and Write the post asks before putting a new post over it (UI04).
 */
function blogUnsaved() {
  if ($('#blog-edit').hidden || !$('#blog-body').value.trim()) return false;
  return !blog.saved || blog.saved.title !== $('#blog-title').value || blog.saved.body !== $('#blog-body').value;
}

function blogFault(message) {
  const f = $('#blog-fault');
  f.textContent = message ?? '';
  f.hidden = !message;
}

$('#blog-form').addEventListener('submit', async e => {
  e.preventDefault();
  blogFault(null);
  const go = $('#blog-go');
  const out = $('#blog-draft');
  if (go.disabled) return;
  // The post in the editor stays where it is while the new one is written, and is replaced only when that one is done:
  // a refusal (the chat model busy, none loaded) or a cut-off leaves it as it was, still counted as unsaved (UI04).
  if (blogUnsaved() && !(await askHere($('#blog-ask-box'), 'The post in the editor has changes you have not saved. Write a new post, and put it in their place when it is done?', 'Write a new one', 'Keep this one'))) return;
  go.disabled = true;
  $('#blog-stop').hidden = false;
  let stopped = false;
  $('#blog-stop').onclick = () => {
    stopped = true;
    // The blog writer's own work only ('' is work that is not a chat): a chat's answer carries on.
    api('/api/chat/stop', { chatId: '' }).catch(() => undefined);
  };
  out.hidden = false;
  out.textContent = 'Writing…';
  const t0 = performance.now();
  let ended = false;
  // The post in the editor cannot be changed while the new one is written: what is typed there would be written over
  // when it is done (cold audit round 2). It is open again when the writing ends, however it ends.
  const fields = [$('#blog-title'), $('#blog-body')];
  for (const f of fields) f.readOnly = true;
  /**
   * The writing ended with no post (refused part way, cut off): what was written is kept, in the editor when no post of
   * his own is there, else above it to read and copy, and `said` says why (UI05, cold audit round 2).
   */
  const keepPart = (said, none) => {
    const part = out.textContent === 'Writing…' ? '' : out.textContent.trim();
    const keep = blogUnsaved();
    out.hidden = !part || !keep;
    if (part && !keep) {
      $('#blog-title').value = '';
      $('#blog-body').value = part;
      blog.path = '';
      blog.saved = null;
      $('#blog-saved').hidden = true;
      $('#blog-edit').hidden = false;
      $('#blog-count').textContent = '';
    }
    blogFault(!part ? none : `${said} ${keep ? 'What it wrote is shown above; your post is still in the editor.' : 'What it wrote is in the editor: edit it, or write the post again.'}`);
  };
  try {
    const res = await fetch('/api/blog', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ topic: $('#blog-topic').value, audience: $('#blog-audience').value, words: Number($('#blog-words').value), tone: $('#blog-tone').value }) });
    if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).error ?? `TOMLIN answered ${res.status}.`);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const ev = /^event: (\w+)/m.exec(block)?.[1];
        const data = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? '{}');
        if (ev === 'text') out.textContent = data.text;
        else if (ev === 'error' || ev === 'refused') throw new Error(data.text);
        else if (ev === 'done') {
          ended = true;
          out.hidden = true;
          $('#blog-title').value = data.title;
          $('#blog-body').value = data.body;
          // A new post: its first Save picks a new file name.
          blog.path = '';
          blog.saved = null;
          $('#blog-saved').hidden = true;
          $('#blog-edit').hidden = false;
          $('#blog-count').textContent = `${stopped ? 'Stopped: here is what was written so far. ' : ''}${data.words} words, written in ${Math.round((performance.now() - t0) / 1000)} s. Edit anything, then save it.`;
        }
      }
    }
    // The answer ended with no done (TOMLIN stopped, or the link was cut): said, and what was written is not lost (UI05).
    if (!ended) {
      const why = 'The post was cut off before it was finished: TOMLIN stopped answering.';
      keepPart(why, `${why} Write the post again.`);
    }
  } catch (err) {
    keepPart(err.message, err.message);
  } finally {
    for (const f of fields) f.readOnly = false;
    go.disabled = false;
    $('#blog-stop').hidden = true;
  }
});

// One save a press: a second press while a new post is saved (a double click) writes no second file beside it.
$('#blog-save').addEventListener('click', async () => {
  const btn = $('#blog-save');
  if (btn.disabled) return;
  blogFault(null);
  btn.disabled = true;
  try {
    const again = blog.path;
    // What was sent is what is saved: changes typed while it saved, or after, count as unsaved (UI03).
    const sent = { title: $('#blog-title').value, body: $('#blog-body').value };
    const r = await api('/api/blog/save', { ...sent, path: again });
    blog.path = r.path;
    blog.saved = sent;
    $('#blog-saved').hidden = false;
    $('#blog-saved-line').textContent = again === r.path ? `Saved again over ${r.path} (the version before is kept as ${r.path}.bak).` : `Saved as ${r.path} in your workspace.`;
    $('#blog-pic-result').replaceChildren();
    await loadFiles();
  } catch (err) {
    blogFault(err.message);
  } finally {
    btn.disabled = false;
  }
});

// The picture: the chat model writes its prompt from the post, and the Send to card shows it before anything is drawn
// (change it, copy it, or send it to an artist). Drawn here by an artist on this PC (or none), it is added to the post.
$('#blog-pic').addEventListener('click', async () => {
  blogFault(null);
  const btn = $('#blog-pic');
  btn.disabled = true;
  const result = $('#blog-pic-result');
  result.replaceChildren(el('span', { class: 'hint', text: 'Writing a picture prompt from the post…' }));
  try {
    const r = await api('/api/blog/prompt', { path: blog.path });
    result.replaceChildren();
    await app.openSend({ text: r.prompt, who: r.as, blog: { path: blog.path }, from: { label: 'the blog writer' } });
  } catch (err) {
    result.replaceChildren();
    blogFault(err.message);
  } finally {
    btn.disabled = false;
  }
});

/** Draws the post's picture from the prompt sent from the card, as that artist ('' = nobody), and adds it to the post. */
app.blogDraw = async (prompt, as) => {
  blogFault(null);
  const btn = $('#blog-pic');
  btn.disabled = true;
  const result = $('#blog-pic-result');
  const say = text => result.replaceChildren(el('span', { class: 'hint', text }));
  try {
    // Their picture model loads first when it is not the one loaded (the card said so before Send was pressed).
    const p = chatUi.people.find(x => x.who === as);
    const v = app.status?.panes.image;
    const theirs = as ? (await api('/api/staff')).staff.find(s => `staff:${s.id}` === as)?.model : null;
    if (p && theirs && !(v?.state === 'connected' && v.model === theirs)) await app.wakeAndWait(as, say);
    say('Drawing it. On a CPU this takes a few minutes; the top bar shows how far it is (Picture …%).');
    // The chat on screen gets the picture, named ('' = none): not whichever chat another window opened last.
    const r = await api('/api/blog/picture', { path: blog.path, prompt, as: as ?? '', chat: app.chatId ?? '' });
    result.replaceChildren(el('img', { class: 'team-pic', src: `/api/files/picture?path=${encodeURIComponent(r.picture)}&t=${Date.now()}`, alt: r.prompt }), el('p', { class: 'hint', text: `Added to the post as ${r.picture.split('/').pop()}. Picture prompt: ${r.prompt}` }));
    await loadFiles();
  } catch (err) {
    result.replaceChildren();
    blogFault(err.message);
  } finally {
    btn.disabled = false;
  }
};

/** Files, opened at `path` (a project page's View code and its writing): the list is read as usual beside it. */
app.openFileAt = async path => {
  $('#files-open').click();
  await openFile(path);
};
$('#files-open').addEventListener('click', async () => {
  fileFault(null);
  // The blog writer's own tone, starting from the chat's.
  const tones = app.models?.tones ?? [];
  if (!$('#blog-tone').options.length) {
    $('#blog-tone').replaceChildren(...tones.map(t => el('option', { value: t.id, text: t.name })));
    $('#blog-tone').value = app.models?.settings?.tone ?? tones[0]?.id ?? '';
  }
  const late = app.pageTicket();
  try {
    await loadFiles();
  } catch (e) {
    fileFault(e.message);
  }
  // Moved on to another page while the list was read: it stays there.
  if (late()) return;
  app.showAsPage(filesDlg, 'files');
});
