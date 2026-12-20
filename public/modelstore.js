// Model storage (Settings): every PC on a row, each of its drives a box with the room left and the models on it
// (/api/storage/map, src/jobrun/modelmap.ts). Click a model: every PC and drive holding a copy lights up, with Delete
// for each copy. Drag a model onto another drive: the box above says where it lands and the room left there, then
// Copy or Move. The doors are the ones that exist: Send / Move to a linked PC, Copy from one (Move: copied, checked,
// then deleted there with its PIN), a direct copy between two linked PCs (/api/share peerCopy), and this PC's Move to
// another drive (/api/models/to-drive). A drive that is not where that PC keeps new models becomes so first.
'use strict';
(() => {
  const st = { map: /** @type {any} */ (null), picked: /** @type {any[]} */ ([]), sel: '', drag: /** @type {any} */ (null), dragging: false, wasGoing: false, after: 0, timer: 0, layout: store('tomlin.modelstore.layout') === 'rows' ? 'rows' : 'side', focus: { pc: '', drive: '' } };
  const size = n => (n >= 2 ** 40 ? `${(n / 2 ** 40).toFixed(1)} TB` : n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 2 ** 20))} MB`);
  const say = t => { $('#ms-said').textContent = t || ''; };
  /** The same model on two PCs: its kind and file name (a chat model's id is its path inside its folder). */
  const keyOf = m => `${m.kind}:${String(m.id).replace(/\\/g, '/').split('/').pop().toLowerCase()}`;
  const pcs = () => st.map?.pcs ?? [];
  const holders = key => pcs().flatMap(p => p.drives.flatMap(x => x.models.filter(m => keyOf(m) === key).map(m => ({ pc: p, drive: x, m }))));
  /** The backups of a model (on backup drives, never loaded from): [{ pc, drive, m, backup: true }]. */
  const backupsOf = key => pcs().flatMap(p => p.drives.flatMap(x => (x.backups ?? []).filter(m => keyOf(m) === key).map(m => ({ pc: p, drive: x, m, backup: true }))));
  /** Said once no ordinary copy is left and only backups are. */
  const onlyBackups = bks => (bks.length === 1 ? bks[0].m.onlyCopy : `No ordinary copy is left: only its ${bks.length} backups (${bks.map(h => `${h.pc.name} ${h.drive.drive}`).join(', ')}).`);
  /** Kept free on every drive for the system: a drop that would leave less is refused. */
  const RESERVE = 5 * 2 ** 30;
  /** The room on a drive for one more model: free now, less what is on its way there, less the reserve. */
  const roomOf = x => x.free - (x.reserved ?? 0) - RESERVE;
  /** How fast a drive is (src/modelhome.ts driveSpeed), with the speed models loaded from it at; '' when not known. */
  const SPEED_WORDS = { nvme: 'NVMe SSD', ssd: 'SSD', hdd: 'hard disk', 'very slow': 'very slow hard disk' };
  const speedWords = x => {
    const said = SPEED_WORDS[x.speed] ?? '';
    return said && x.read ? `${said}, loads at ${Math.round(x.read / 1e6)} MB/s` : said;
  };  const freeWords = x => `${size(x.free)} free of ${size(x.total)}${x.reserved ? `, ${size(x.reserved)} on its way` : ''}`;
  /** A failed one: its name, Retry and Cancel on the first line, why on a line of its own (beside the name it squeezed the name to a letter a line). */
  const failedRow = g => {
    const ask = async (b) => { try { say((await api('/api/storage/queue', b)).said); } catch (e) { say(e.message); } load(); };
    return el('div', { class: 'ms-going failed', title: g.failed },
      el('span', { class: 'ms-model-name', text: g.name }),
      el('span', { class: 'ms-model-size', text: size(g.bytes) }),
      el('span', { class: 'ms-fail-acts' },
        g.retry ? el('button', { class: 'btn quiet ms-unq', type: 'button', title: 'Put it back on the queue', 'aria-label': `Retry ${g.name}`, onclick: () => ask({ retry: g.id }) }, 'Retry') : null,
        el('button', { class: 'btn quiet ms-unq', type: 'button', title: 'Take it off the list', 'aria-label': `Cancel ${g.name}`, onclick: () => ask({ dismiss: g.id }) }, 'Cancel')),
      el('span', { class: 'ms-why', text: `Failed: ${g.failed}` }));
  };
  /** A model on its way to a drive: greyed, a turning circle, how far (or why it failed). */
  const goingRow = g => g.failed ? failedRow(g) : el('div', { class: `ms-going${g.failed ? ' failed' : ''}`, title: g.failed || `${g.name} is on its way here` },
    g.failed ? null : g.queued ? el('span', { class: 'ms-wait', 'aria-hidden': 'true', text: '⋯' }) : el('span', { class: 'ms-spin', 'aria-hidden': 'true' }), el('span', { class: 'ms-model-name', text: g.name }),
    el('span', { class: 'ms-qty', text: g.failed ? `Failed: ${g.failed}` : g.queued ? (g.queued === 1 ? 'next' : `queued (${g.queued})`) : g.done === null ? (g.via === 'move' ? 'moving…' : 'starting…') : `${Math.floor((g.done / Math.max(1, g.bytes)) * 100)}%` }),
    el('span', { class: 'ms-model-size', text: size(g.bytes) }),
    g.queued ? el('button', { class: 'btn quiet ms-unq', type: 'button', title: 'Take it off the queue', 'aria-label': `Take ${g.name} off the queue`, onclick: async () => { try { say((await api('/api/storage/queue', { drop: g.id })).said); } catch (e) { say(e.message); } load(); } }, '×')
      // A running copy (or one stuck when its PC went quiet): Stop, then Retry or Cancel.
      : g.via !== 'move' ? el('button', { class: 'btn quiet ms-unq', type: 'button', title: 'Stop this copy', 'aria-label': `Stop ${g.name}`, onclick: async () => { try { say((await api('/api/storage/queue', { stop: g.id })).said); } catch (e) { say(e.message); } load(); } }, 'Stop') : null);
  /** On the copy a model leaves from: greyed with "moving to" for a move, a copy sign with "copying to" for a copy. */
  const outMark = m => (m.out ? el('span', { class: `ms-out${m.out.move ? ' moving' : ''}`, title: m.out.move ? `Moving to ${m.out.to}: it is removed here once the copy there is checked` : `Being copied to ${m.out.to}: it stays here` },
    m.out.move ? null : copySign(), `${m.out.queued ? (m.out.queued === 1 ? 'next: ' : 'queued: ') : ''}${m.out.move ? 'moving to' : 'copying to'} ${m.out.to}${m.out.done === null ? '' : ` ${m.out.done}%`}`) : null);
  function copySign() {
    const ns = 'http://www.w3.org/2000/svg';
    const s = document.createElementNS(ns, 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: '14', height: '14', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'aria-hidden': 'true' })) s.setAttribute(k, v);
    for (const d of ['M9 9h11v11H9z', 'M5 15H4V4h11v1']) {
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', d);
      s.append(p);
    }
    return s;
  }
  const busyLine = p => (p.busy ? el('span', { class: 'ms-busy' }, el('span', { class: 'ms-spin', 'aria-hidden': 'true' }), p.batch && p.batch.of > 1 ? `File transfer ${p.batch.n} of ${p.batch.of}` : 'File transfer in progress') : null);
  // ---- Dots: red = its files are in use (loaded now, or held by a torrent): it cannot be moved; yellow = given to a hire ----
  const names = list => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : list[0] ?? '');
  /** 'red', 'yellow' or '' for one copy. */
  const dotOf = m => (m.use?.loaded || m.seeding ? 'red' : m.use?.hires?.length ? 'yellow' : '');
  /** The dot with a word beside it (never the colour alone). */
  function dot(m) {
    const c = dotOf(m);
    if (!c) return null;
    const word = m.use?.loaded ? 'in use' : m.seeding ? 'seeding' : 'staff';
    const hires = names((m.use?.hires ?? []).map(h => h.name));
    const title = m.use?.loaded ? `Loaded now${hires ? `, for ${hires}` : ''}: it cannot be moved until it is dropped` : m.seeding ? 'Held by a torrent in qBittorrent (seeding or downloading): TOMLIN does not delete or move it' : `Given to ${hires}: a move takes it from them`;
    return el('span', { class: `ms-state ${c}`, title }, el('span', { class: `ms-dot ${c}`, 'aria-hidden': 'true' }), word);
  }
  /** A backup copy: the word "backup" beside its dot (never the colour alone). */
  const backupMark = m => el('span', { class: 'ms-state backup', title: `A backup on ${m.driveName}: kept as a second copy, never loaded from. Dragging it off its drive asks first.` }, el('span', { class: 'ms-dot backup', 'aria-hidden': 'true' }), 'backup');
  function backupChip(p, x, m) {
    const key = keyOf(m);
    const b = el('button', { type: 'button', class: `ms-model ms-backup${st.sel === key ? ' on' : ''}`, draggable: p.ok ? 'true' : null, title: `${m.name}, ${size(m.bytes)}: a backup on ${m.driveName}` },
      el('span', { class: 'ms-model-name', text: m.name }), backupMark(m), el('span', { class: 'ms-model-size', text: size(m.bytes) }));
    b.addEventListener('click', () => { st.sel = st.sel === key ? '' : key; st.drag = null; draw(); });
    dragFrom(b, () => ({ pc: p, drive: x, m, backup: true }));
    return b;
  }

  /** Their latest chat, else their window (New chat, Resume chat). */
  const jumpTo = h => { const id = app.lastChatOf?.(`staff:${h.id}`); if (id && app.openChat) app.openChat(id); else app.openPerson?.(`staff:${h.id}`, h.name); };
  /** What the selected copy's dot means, with its ways on: Jump to chat (red), Force move is at the drop; Change staff model (yellow). */
  function useLines(h) {
    const m = h.m;
    const where = `${h.pc.name} ${h.drive.drive}`;
    const out = [];
    if (m.seeding) out.push(el('p', { class: 'ms-use red' }, el('span', { class: 'ms-dot red', 'aria-hidden': 'true' }), `${where}: seeding in qBittorrent. Remove the torrent there (or move it in qBittorrent) to move this copy.`));
    const hires = m.use?.hires ?? [];
    if (m.use?.loaded) {
      const said = hires.length ? hires.map(x => el('span', { class: 'ms-use-who' }, `${x.name}${x.id ? '' : ` (staff of ${h.pc.name})`} is using this file`, x.id ? el('button', { class: 'btn quiet', type: 'button', onclick: () => jumpTo(x) }, 'Jump to chat') : null)) : [el('span', { text: 'Loaded now.' })];
      out.push(el('p', { class: 'ms-use red' }, el('span', { class: 'ms-dot red', 'aria-hidden': 'true' }), `${where}: `, ...said, el('span', { class: 'set-about', text: ' It cannot be moved until it is dropped (Drop in the top bar on that PC).' })));
    } else if (hires.length) {
      out.push(el('p', { class: 'ms-use yellow' }, el('span', { class: 'ms-dot yellow', 'aria-hidden': 'true' }), `${where}: given to ${names(hires.map(x => `${x.name}${x.id ? '' : ` (staff of ${h.pc.name})`} (${x.as.join(', ')})`))}.`,
        ...hires.filter(x => x.id && app.editStaff).map(x => el('button', { class: 'btn quiet', type: 'button', onclick: () => app.editStaff(x.id) }, `Change ${x.name}'s model`))));
    }
    return out;
  }
  const shown = () => !!$('#modelstore-page') && $('#modelstore-page').offsetParent !== null;

  async function load() {
    clearTimeout(st.timer);
    try {
      st.map = await api('/api/storage/map');
    } catch (e) {
      say(e.message);
    }
    // Not while a model is being dragged: a redraw would drop it.
    if (!st.dragging) draw();
    // Copies and moves run behind: the map is read again while the page is open.
    const going = pcs().some(p => p.busy);
    // L9: a copy or send that just ended is read again soon (the PC it went to says what it holds a moment later),
    // not left to the slow 10 s round.
    const ended = st.wasGoing && !going;
    st.wasGoing = going;
    if (ended) st.after = 3;
    const soon = going || (st.after ?? 0) > 0;
    if (!going && st.after) st.after--;
    st.timer = setTimeout(() => { if (shown()) load(); }, soon ? 3000 : 10_000);
  }
  // Back on the page (another window or tab was in front): read the map again at once.
  document.addEventListener('visibilitychange', () => { if (!document.hidden && shown()) load(); });

  function chip(p, x, m) {
    const key = keyOf(m);
    // Another copy of the same file on this drive: shown, never dragged (a move or copy acts on the copy on m.of).
    const b = el('button', { type: 'button', class: `ms-model${st.sel === key ? ' on' : ''}${m.out?.move ? ' leaving' : ''}`, draggable: p.ok && !m.copy ? 'true' : null, title: `${m.name}, ${size(m.bytes)}${m.guess ? ' (that PC runs an older TOMLIN that does not say which drive: shown on its models drive)' : ''}${m.copy ? `: another copy of the same file. TOMLIN moves, copies and deletes the one on ${m.of}` : ''}` },
      el('span', { class: 'ms-model-name', text: m.name }), dot(m), el('span', { class: 'ms-model-size', text: size(m.bytes) }), outMark(m));
    b.addEventListener('click', e => { if (e.ctrlKey || e.shiftKey || e.metaKey) return pick({ pc: p, drive: x, m }); st.sel = st.sel === key ? '' : key; st.drag = null; draw(); });
    if (isPicked({ pc: p, drive: x, m })) b.classList.add('picked');
    dragFrom(b, () => ({ pc: p, drive: x, m }));
    return b;
  }

  const isSame = (a, b) => a.pc.id === b.pc.id && a.drive.drive === b.drive.drive && keyOf(a.m) === keyOf(b.m);
  const isPicked = f => !!f && st.picked.some(x => isSame(x, f));
  /** Ctrl (or Shift) and click picks a model, to drag several at once; again unpicks it. */
  function pick(f) {
    if (!f) return;
    st.picked = isPicked(f) ? st.picked.filter(x => !isSame(x, f)) : [...st.picked, f];
    say(st.picked.length ? `${st.picked.length} picked (${size(st.picked.reduce((n, x) => n + x.m.bytes, 0))}): drag one of them onto a drive to copy or move them all. Ctrl and click again to unpick.` : '');
    draw();
  }

  /** Makes `b` draggable as the copy `from()` gives. */
  function dragFrom(b, from) {
    // A drag let go anywhere but a drive ends here too: left set, the selected model's box never closed again.
    b.addEventListener('dragend', () => { st.dragging = false; if ($('#ms-ask').hidden) st.drag = null; });
    b.addEventListener('dragstart', e => {
      const f = from();
      if (!f) return e.preventDefault();
      // A picked one takes every picked one with it.
      st.drag = st.picked.length > 1 && st.picked.some(x => isSame(x, f)) ? [...st.picked] : f;
      st.dragging = true;
      const m = f.m;
      e.dataTransfer?.setData('text/plain', m.name);
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copyMove';
    });
    return b;
  }

  /** The drive's torrents folder, when it has one (with its steps). */
  const torDir = drive => [drive, 'TOMLIN', 'torrents'].join(String.fromCharCode(92));
  function torrentLine(p, x) {
    return x.torrents ? el('div', { class: 'ms-tor' }, el('span', { text: 'Torrents folder' }), el('button', { class: 'btn quiet', type: 'button', onclick: () => steps(p, torDir(x.drive)) }, 'Steps')) : null;
  }
  /** Under Free up space: makes the torrents folder on the drive shown (else where new models go), when it has none. */
  function setupTorrent(p) {
    const x = p.drives.find(y => y.drive === st.focus.drive) ?? p.drives.find(y => y.home);
    if (!x || x.torrents || !p.ok) return null;
    const why = p.here ? '' : p.torrentWhy;
    return el('button', { class: 'btn quiet', type: 'button', disabled: !!why, title: why || `Makes ${torDir(x.drive)} on ${p.name}, for qBittorrent to save torrents in`, onclick: () => makeFolder(p, x) }, 'Setup Torrent folder');
  }

  async function makeFolder(p, x) {
    try {
      const r = await api('/api/storage/torrent-folder', { pc: p.id, drive: x.drive });
      say(r.said || 'Made.');
      steps(p, r.dir || torDir(x.drive));
    } catch (e) {
      say(e.message);
    }
    load();
  }

  /** How to download into a torrents folder with qBittorrent, on that PC. */
  function steps(p, dir) {
    const card = $('#ms-ask');
    st.sel = '';
    card.hidden = false;
    card.replaceChildren(el('p', {}, el('b', { text: `Downloading a model by torrent to ${p.name}` })),
      el('ol', { class: 'ms-steps' },
        el('li', { text: `On ${p.name}, open qBittorrent. In Tools, Options, Downloads, tick "Append .!qB extension to incomplete files", then OK. A model still downloading is then never listed or loaded.` }),
        el('li', {}, 'Add the torrent (or its magnet link). In "Save at", paste ', el('code', { text: dir }), '.'),
        el('li', { text: 'Untick the files you do not want (other quants of the same model), then OK.' }),
        el('li', { text: 'When it finishes, TOMLIN lists the model by itself (chat models: .gguf files), within a minute. Keep it seeding from this folder.' }),
        el('li', { text: 'Models in this folder are marked "seeding": TOMLIN will not delete or move them. To get rid of one, remove the torrent in qBittorrent and tick "Also remove the files".' })),
      el('div', { class: 'ms-acts' }, el('button', { class: 'btn quiet', type: 'button', onclick: () => navigator.clipboard?.writeText(dir).then(() => say(`Copied ${dir}.`), () => say(dir)) }, 'Copy folder path'), el('button', { class: 'btn', type: 'button', onclick: () => { card.hidden = true; } }, 'Close')));
  }

  function box(p, x) {
    const used = x.total > 0 ? Math.min(1, Math.max(0, (x.total - x.free) / x.total)) : 0;
    const fill = el('span');
    fill.style.width = `${Math.round(used * 100)}%`;
    const has = st.sel && x.models.some(m => keyOf(m) === st.sel);
    const b = el('div', { class: `ms-drive${has ? ' ms-has' : ''}` },
      el('div', { class: 'ms-drive-head' }, el('b', { text: `${x.drive}${x.label ? ` (${x.label})` : ''}` }), speedWords(x) ? el('span', { class: `ms-speed ms-speed-${x.speed.replace(' ', '-')}`, text: speedWords(x) }) : null, x.home ? el('span', { class: 'ms-home', text: 'new models go here' }) : null, x.backupDrive ? el('span', { class: 'ms-home', text: `backup drive ${x.backupDrive.name}` }) : null),
      el('div', { class: 'ms-drive-room', text: freeWords(x) }),
      torrentLine(p, x),
      el('div', { class: `storage-bar${used > 0.9 ? ' full' : ''}` }, fill),
      el('div', { class: 'ms-models' }, ...(x.pending ?? []).map(goingRow), ...(x.models.length ? x.models.map(m => chip(p, x, m)) : x.pending?.length || x.backups?.length ? [] : [el('span', { class: 'set-about', text: 'No models' })]), ...(x.backups ?? []).map(m => backupChip(p, x, m))));
    dropOn(b, p, x);
    return b;
  }

  /** Makes `b` a place to drop a model: onto drive `x` of PC `p`. */
  function dropOn(b, p, x) {
    if (!p.ok) return;
    b.addEventListener('dragover', e => { if (st.drag) { e.preventDefault(); b.classList.add('ms-over'); } });
    b.addEventListener('dragleave', () => b.classList.remove('ms-over'));
    b.addEventListener('drop', e => { e.preventDefault(); b.classList.remove('ms-over'); st.dragging = false; if (st.drag) ask(Array.isArray(st.drag) ? st.drag : [st.drag], { pc: p, drive: x }); });
  }

  /** Keeps the page where it was scrolled while it is drawn again. */
  function draw() {
    const page = $('#modelstore-page');
    const top = page?.scrollTop ?? 0;
    drawLayoutPick();
    if (st.layout === 'side') drawSide();
    else drawRows();
    if (!st.drag) drawSel();
    if (page) page.scrollTop = top;
  }

  function drawLayoutPick() {
    const pick = (layout, label) => el('button', { class: 'btn', type: 'button', 'aria-pressed': String(st.layout === layout), onclick: () => { st.layout = layout; store('tomlin.modelstore.layout', layout); draw(); } }, label);
    $('#ms-layout').replaceChildren(el('span', { class: 'set-about', text: 'Layout: ' }), el('span', { class: 'storage-seg' }, pick('side', 'Side by side'), pick('rows', 'PC rows')));
  }

  /** What each colour and mark on Side by side means (each also has its word on the model itself). */
  function colourKey() {
    const item = (mark, text) => el('span', { class: 'ms-key-item' }, mark, el('span', { text }));
    const dotOn = c => el('span', { class: `ms-dot ${c}`, 'aria-hidden': 'true' });
    const box = c => el('span', { class: `ms-key-box ${c}`, 'aria-hidden': 'true' });
    const light = s => el('span', { class: `ms-speed ms-speed-${s.replace(' ', '-')}`, 'aria-hidden': 'true' });
    const qty = (c, t) => el('span', { class: `ms-qty${c ? ` ${c}` : ''}`, text: t });
    return el('div', { class: 'ms-key', role: 'note', 'aria-label': 'Colour key' }, el('b', { text: 'Key: ' }),
      item(dotOn('red'), 'in use or seeding: cannot be moved'),
      item(dotOn('yellow'), 'given to staff: a move takes it from them'),
      item(dotOn('backup'), 'a backup copy'),
      item(qty('', '2 copies'), 'held elsewhere too'),
      item(qty('none', 'only copy'), 'no other copy'),
      item(qty('dupe', 'on 2 drives here'), 'an extra copy on this PC'),
      item(box('lit'), 'holds the clicked model'),
      item(box('leaving'), 'moving away'),
      item(box('picked'), 'picked with Ctrl and click'),
      // The drive lights (src/modelhome.ts driveSpeed): very slow is under 60 MB/s, as TOMLIN timed loads from it.
      item(light('nvme'), 'NVMe SSD'), item(light('ssd'), 'SSD'), item(light('hdd'), 'hard disk'), item(light('very slow'), 'very slow hard disk (under 60 MB/s)'));
  }

  function drawRows() {
    $('#ms-pcs').replaceChildren(...pcs().filter(p => p.ok).map(p => {
      const has = st.sel && holders(st.sel).some(h => h.pc.id === p.id);
      return el('section', { class: `set-card ms-pc${has ? ' ms-has' : ''}${p.ok ? '' : ' off'}` },
        el('h3', { class: 'storage-h' }, p.name, p.ok ? null : el('span', { class: 'set-about', text: `  ${p.why}` }), busyLine(p)),
        el('div', { class: 'ms-drives' }, ...p.drives.map(x => box(p, x))),
        p.lastMove ? el('p', { class: 'ms-dupes', text: p.lastMove }) : null,
        p.elsewhere.length ? el('p', { class: 'set-about', text: `Also on ${p.name}, on a drive not listed: ${p.elsewhere.map(m => m.name).join(', ')}.` }) : null);
    }), offPart());
  }

  /**
   * The linked PCs that are not answering: one folded line under the rest, not a box each (they have no drives or
   * models to show), with each one's name and why when opened. Nothing when every PC answers.
   */
  function offPart() {
    const off = pcs().filter(p => !p.ok);
    if (!off.length) return '';
    return el('details', { class: 'ms-off' }, el('summary', { text: `Not answering now (${off.length}): ${off.map(p => p.name).join(', ')}` }),
      ...off.map(p => el('p', { class: 'set-about' }, el('b', { text: p.name }), `: ${p.why || 'off'}`)));
  }

  // ---- Side by side: the PCs and their drives on the left, the models on the right ----

  /** Every model once (by keyOf), with each copy: for the "All models" list. */
  function allModels() {
    const seen = new Map();
    for (const p of pcs()) for (const x of p.drives) for (const m of x.models) {
      const k = keyOf(m);
      if (!seen.has(k)) seen.set(k, { m, copies: [] });
      seen.get(k).copies.push({ pc: p, drive: x, m });
    }
    return [...seen.values()].sort((a, b) => a.m.name.localeCompare(b.m.name));
  }

  /** The copy a drag from the list takes: the one on the drive shown, else this PC's, else the first. */
  function sourceOf(key) {
    const all = holders(key);
    // Never another copy of the same file (m.copy): the page's moves and copies act on the listed one.
    const own = all.filter(h => !h.m.copy);
    return own.find(h => h.pc.id === st.focus.pc && (!st.focus.drive || h.drive.drive === st.focus.drive)) ?? own.find(h => h.pc.here) ?? own[0] ?? null;
  }

  function drawSide() {
    const sel = st.sel ? holders(st.sel) : [];
    const side = el('aside', { class: 'ms-side' }, ...pcs().filter(p => p.ok).map(p => {
      const has = sel.some(h => h.pc.id === p.id);
      const count = p.drives.reduce((n, x) => n + x.models.length, 0);
      const head = el('button', { type: 'button', class: `ms-srv${has ? ' ms-has' : ''}${st.focus.pc === p.id && !st.focus.drive ? ' on' : ''}`, title: p.ok ? `Show the models on ${p.name}` : p.why, onclick: () => { st.focus = st.focus.pc === p.id && !st.focus.drive ? { pc: '', drive: '' } : { pc: p.id, drive: '' }; st.sel = ''; draw(); } },
        el('b', { text: p.name }), el('span', { class: 'ms-srv-n', text: p.ok ? `${count} model${count === 1 ? '' : 's'}` : 'off' }), busyLine(p));
      const folders = p.drives.map(x => {
        const on = sel.some(h => h.pc.id === p.id && h.drive.drive === x.drive);
        const f = el('button', { type: 'button', class: `ms-folder${on ? ' ms-has' : ''}${st.focus.pc === p.id && st.focus.drive === x.drive ? ' on' : ''}`, title: `${x.drive} on ${p.name}${speedWords(x) ? ` (${speedWords(x)})` : ''}: ${size(x.free)} free of ${size(x.total)}. Drop a model here to copy or move it.`, onclick: () => { st.focus = { pc: p.id, drive: x.drive }; st.sel = ''; draw(); } },
          el('span', { class: 'ms-folder-name', text: `${x.drive}${x.label ? ` ${x.label}` : ''}` }, x.speed ? el('span', { class: `ms-speed ms-speed-${x.speed.replace(' ', '-')}`, 'aria-hidden': 'true' }) : null),
          el('span', { class: 'ms-folder-n', text: `${x.pending?.length ? `${x.pending.length} coming · ` : ''}${x.models.length} · ${size(Math.max(0, x.free - (x.reserved ?? 0)))} free` }));
        dropOn(f, p, x);
        return f;
      });
      return el('div', { class: `ms-srv-box${p.ok ? '' : ' off'}` }, head, ...folders);
    }), offPart());
    $('#ms-pcs').replaceChildren(colourKey(), el('div', { class: 'ms-side-wrap' }, side, el('section', { class: 'set-card ms-list' }, ...listPart())));
  }

  /** The right side: every model, or one PC's (by drive), or one drive's. */
  function listPart() {
    const p = pcs().find(x => x.id === st.focus.pc);
    if (!p) {
      const all = allModels();
      return [el('h3', { class: 'storage-h', text: `All models (${all.length})` }), el('p', { class: 'set-about', text: 'Click a model to light up every PC and drive that has it. Drag it onto a drive on the left. Click a PC or drive to see what is on it.' }),
        el('div', { class: 'ms-rows' }, ...all.map(a => row(a.m, a.copies.length, `${a.copies.length} cop${a.copies.length === 1 ? 'y' : 'ies'}`)))];
    }
    const drives = p.drives.filter(x => !st.focus.drive || x.drive === st.focus.drive);
    // Copies on two or more drives of this same PC: one of them can go.
    const onPc = new Map();
    for (const x of p.drives) for (const m of x.models) onPc.set(keyOf(m), (onPc.get(keyOf(m)) ?? 0) + 1);
    const twice = [...onPc.entries()].filter(([, n]) => n > 1);
    const spare = twice.reduce((n, [k, c]) => n + (c - 1) * (p.drives.flatMap(x => x.models).find(m => keyOf(m) === k)?.bytes ?? 0), 0);
    const out = [el('div', { class: 'ms-list-head' }, el('h3', { class: 'storage-h', text: st.focus.drive ? `${p.name} ${st.focus.drive}` : p.name }),
      el('div', { class: 'ms-head-acts' }, el('button', { class: 'btn', type: 'button', title: `The models used least on ${p.name}, to tick and remove (the earlier Free up space)`, onclick: () => app.openCleanup?.({ pc: p.id, onChanged: load }) }, 'Free up space'), setupTorrent(p))),
      p.lastMove ? el('p', { class: 'ms-dupes', text: p.lastMove }) : null,
      twice.length ? el('p', { class: 'ms-dupes', text: `${twice.length} model${twice.length === 1 ? ' is' : 's are'} on two or more drives of ${p.name}: deleting the extra cop${twice.length === 1 ? 'y' : 'ies'} frees about ${size(spare)}. They are marked "on 2 drives here" below.` })
        : el('p', { class: 'set-about', text: `No model is on two drives of ${p.name}. Drag a model onto another of its drives on the left to move it there.` })];
    for (const x of drives) {
      out.push(el('div', { class: 'ms-group' }, el('b', { text: `${x.drive}${x.label ? ` (${x.label})` : ''}` }), el('span', { class: 'set-about', text: `  ${speedWords(x) ? `${speedWords(x)}, ` : ''}${freeWords(x)}${x.home ? ', new models go here' : ''}` }), torrentLine(p, x)));
      if (x.pending?.length) out.push(el('div', { class: 'ms-rows' }, ...x.pending.map(goingRow)));
      out.push(el('div', { class: 'ms-rows' }, ...(x.models.length ? x.models.map(m => {
        const n = holders(keyOf(m)).length - 1;
        const here = onPc.get(keyOf(m)) ?? 1;
        return row(m, n, here > 1 ? `on ${here} drives here` : n ? `${n} elsewhere` : backupsOf(keyOf(m)).length ? 'one copy and a backup' : 'only copy', here > 1);
      }) : x.backups?.length ? [] : [el('span', { class: 'set-about', text: 'No models' })]), ...(x.backups ?? []).map(m => backupChip(p, x, m))));
    }
    return out;
  }

  /** The copy whose dot says most (red, then yellow), for a row that stands for every copy. */
  const worstCopy = key => { const all = holders(key).map(h => h.m); return all.find(x => dotOf(x) === 'red') ?? all.find(x => dotOf(x) === 'yellow') ?? null; };

  /** One model on the right: its name, size, how many copies, seeding. Click to light it up; drag it to a drive. */
  function row(m, n, words, dupe = false) {
    const key = keyOf(m);
    const places = holders(key).map(h => `${h.pc.name} ${h.drive.drive}`).join(', ');
    const b = el('button', { type: 'button', class: `ms-row${st.sel === key ? ' on' : ''}${m.out?.move ? ' leaving' : ''}`, draggable: 'true', title: `${m.name}, ${size(m.bytes)}. On: ${places}` },
      el('span', { class: 'ms-model-name', text: m.name }), dot(worstCopy(key) ?? m),
      el('span', { class: `ms-qty${dupe ? ' dupe' : n ? '' : ' none'}`, text: words }), el('span', { class: 'ms-model-size', text: size(m.bytes) }), outMark(m));
    b.addEventListener('click', e => { if (e.ctrlKey || e.shiftKey || e.metaKey) return pick(sourceOf(key)); st.sel = st.sel === key ? '' : key; st.drag = null; draw(); });
    if (isPicked(sourceOf(key))) b.classList.add('picked');
    dragFrom(b, () => sourceOf(key));
    return b;
  }

  /** The selected model: where each copy is, with Delete for each. */
  function drawSel() {
    const card = $('#ms-ask');
    const all = st.sel ? holders(st.sel) : [];
    const bks = st.sel ? backupsOf(st.sel) : [];
    card.hidden = !all.length && !bks.length;
    if (!all.length && !bks.length) return card.replaceChildren();
    const m = (all[0] ?? bks[0]).m;
    card.replaceChildren(el('p', {}, el('b', { text: m.name }), all.length ? ` (${size(m.bytes)}) is on ${all.length} drive${all.length === 1 ? '' : 's'}. Drag it onto another drive to copy or move it.` : ` (${size(m.bytes)}).`),
      ...(bks.length ? [el('p', { class: 'ms-use' }, backupMark(bks[0].m), ` On ${bks.map(h => `${h.pc.name} ${h.drive.drive} (${h.m.driveName})`).join(', ')}.`)] : []),
      ...(!all.length && bks.length ? [el('p', { class: 'ms-dupes', text: onlyBackups(bks) })] : []),
      ...all.flatMap(useLines),
      el('div', { class: 'ms-acts' }, ...all.map(h => el('button', { class: 'btn quiet', type: 'button', disabled: !!h.m.copy || !!h.m.seeding || !!h.m.use?.loaded, title: h.m.copy ? `Another copy of the same file, beside the one on ${h.m.of}: TOMLIN deletes only that one. Delete this copy in File Explorer on ${h.pc.name}.` : h.m.seeding ? 'Kept for seeding: remove the torrent in qBittorrent to delete it' : h.m.use?.loaded ? 'Loaded now: drop it first' : null, onclick: () => del(h, all.length, bks) }, `Delete from ${h.pc.name} ${h.drive.drive}`)),
        ...bks.map(h => el('button', { class: 'btn quiet', type: 'button', onclick: () => delBackup(h) }, `Delete backup from ${h.pc.name} ${h.drive.drive}`)),
        el('button', { class: 'btn', type: 'button', onclick: () => { st.sel = ''; st.drag = null; $('#ms-ask').hidden = true; draw(); } }, 'Close')));
  }

  async function del(h, copies, bks = []) {
    // A backup of it is kept: no warning (the backup is said to be the only copy once this one is gone).
    const last = copies === 1 && !bks.length ? ' It is the only copy on your PCs: it would have to be downloaded again.' : '';
    if (!(await askPopup('Delete model', `Delete ${h.m.name} from ${h.pc.name} ${h.drive.drive}? It frees ${size(h.m.bytes)} there and cannot be undone.${last}`, 'Delete', 'Keep it'))) return;
    const after = copies === 1 && bks.length ? ` ${onlyBackups(bks)}` : '';
    try {
      if (h.pc.here) {
        const r = await api('/api/models/delete', { kind: h.m.kind, id: h.m.id });
        say(`${r.said || `Deleted ${h.m.name} from this PC.`}${after}`);
      } else {
        const r = await withPin(h.pc.name, 'Delete', nodePin => api('/api/network/model-remove', { pc: h.pc.id, kind: h.m.kind, id: h.m.id, ...(nodePin === undefined ? {} : { nodePin }) }));
        if (r) say(`${r.said || 'Deleted.'}${after}`);
      }
    } catch (e) {
      say(e.message);
    }
    load();
  }

  /** A backup's line in the backup drive's list, and its files there, deleted (asked first: "the only backup" when it is). */
  async function delBackup(h) {
    if (!(await askPopup('Delete backup', h.m.delAsk, 'Delete', 'Keep it'))) return;
    try {
      const r = await api('/api/backups/drive', { do: 'forget', id: h.m.driveId, kind: h.m.kind, backup: h.m.name, ...(h.pc.here ? {} : { pc: h.pc.id }) });
      say(r.said || 'Deleted.');
    } catch (e) {
      say(e.message);
    }
    load();
  }

  /**
   * A backup copy dropped on another drive: within its own drive nothing happens; on another drive of its PC the warning,
   * then Move anyway (it becomes an ordinary copy there, and the backup goes) | Copy instead (the backup stays) | Cancel.
   * The copy runs on that PC's backup queue (followed on the Backups tab).
   */
  function askBackup(src, dst, tell, cancel) {
    const { m } = src;
    if (src.pc.id === dst.pc.id && src.drive.drive === dst.drive.drive) return cancel();
    if (src.pc.id !== dst.pc.id) return tell(`${m.moveAsk} A backup is moved or copied to another drive of ${src.pc.name} only: copy it to one of its drives first, then drag that copy to ${dst.pc.name}.`);
    if (dst.drive.models.some(y => keyOf(y) === keyOf(m))) return tell(`${m.name} is on ${dst.pc.name} ${dst.drive.drive} already.`);
    if (m.bytes > roomOf(dst.drive)) return tell(`${m.name} (${size(m.bytes)}) does not fit on ${dst.pc.name} ${dst.drive.drive}: ${size(Math.max(0, roomOf(dst.drive)))} is left there after the 5 GB kept for the system.`);
    const go = async move => {
      st.drag = null;
      $('#ms-ask').hidden = true;
      try {
        const r = await api('/api/backups/drive', { do: 'restore', id: m.driveId, kind: m.kind, backup: m.name, to: dst.drive.drive, move, ...(src.pc.here ? {} : { pc: src.pc.id }) });
        say(r.said || 'Started.');
      } catch (e) {
        say(e.message);
      }
      load();
    };
    return tell([el('p', { text: m.moveAsk })], el('button', { class: 'btn', type: 'button', onclick: () => go(true) }, 'Move anyway'), el('button', { class: 'btn', type: 'button', onclick: () => go(false) }, 'Copy instead'));
  }

  /** Asks `go`, and again with that PC's app lock PIN while it asks for one (askAppPin, nodes.js). Null when not given. */
  async function withPin(pcName, button, go) {
    let nodePin;
    for (;;) {
      try {
        return await go(nodePin);
      } catch (e) {
        const askPin = /** @type {any} */ (window).askAppPin;
        if (!e.data?.needNodePin || typeof askPin !== 'function') throw e;
        nodePin = await askPin(nodePin === undefined ? '' : e.message, pcName, { button, about: `This needs the PIN (or password) that opens TOMLIN on "${pcName}", typed here for this once. It is checked there and not kept here.` });
        if (nodePin === null) return null;
      }
    }
  }

  /**
   * Models dropped on a drive (one, or all the picked ones): where they land, the room left there, then Copy or Move.
   * Each goes on the server's queue: one at a time where it runs, shown "next" and "queued" until its turn.
   */
  function ask(srcs, dst) {
    const card = $('#ms-ask');
    const cancel = () => { st.drag = null; draw(); };
    const tell = (body, ...btns) => { card.hidden = false; card.replaceChildren(...(Array.isArray(body) ? body : [el('p', { text: body })]), el('div', { class: 'ms-acts' }, ...btns, el('button', { class: 'btn', type: 'button', onclick: cancel }, 'Cancel'))); };
    if (srcs.some(s => s.backup)) return srcs.length === 1 ? askBackup(srcs[0], dst, tell, cancel) : tell('A backup copy is dragged by itself: pick it alone.');
    const ok = [];
    const skipped = [];
    for (const src of srcs) {
      const { m } = src;
      const samePc = src.pc.id === dst.pc.id;
      if (samePc && src.drive.drive === dst.drive.drive) skipped.push(`${m.name}: on ${dst.drive.drive} already`);
      else if (!samePc && pcs().find(p => p.id === dst.pc.id)?.drives.some(x => x.models.some(y => keyOf(y) === keyOf(m)))) skipped.push(`${m.name}: on ${dst.pc.name} already`);
      else if (samePc && m.seeding) skipped.push(`${m.name}: kept for seeding (move it in qBittorrent)`);
      else if (samePc && m.use?.loaded) skipped.push(`${m.name}: in use now${m.use.hires.length ? ` by ${names(m.use.hires.map(h => h.name))}` : ''} (drop it first)`);
      else if (ok.some(o => keyOf(o.m) === keyOf(m))) skipped.push(`${m.name}: picked twice`);
      else ok.push(src);
    }
    if (!ok.length) return srcs.length === 1 && skipped[0]?.includes('already') && srcs[0].pc.id === dst.pc.id && srcs[0].drive.drive === dst.drive.drive ? cancel() : tell(`Nothing to do: ${skipped.join('; ')}.`);
    const total = ok.reduce((n, x) => n + x.m.bytes, 0);
    // [free now] - [on its way there] - [kept for the system] = [room]; refused when they do not all fit.
    const room = roomOf(dst.drive);
    const sum = `${size(dst.drive.free)} free${dst.drive.reserved ? ` − ${size(dst.drive.reserved)} on its way or queued` : ''} − 5 GB kept for the system = ${size(Math.max(0, room))} left`;
    const what = ok.length === 1 ? `${ok[0].m.name} (${size(total)})` : `${ok.length} models (${size(total)})`;
    if (total > room) return tell(`${what} ${ok.length === 1 ? 'does' : 'do'} not fit on ${dst.pc.name} ${dst.drive.drive}: ${sum}. Pick fewer, wait for what is on its way, or free up space there.`);
    const home = dst.drive.home ? '' : ` New models on ${dst.pc.name} go to ${dst.drive.drive} from now on (the models already there stay where they are).`;
    const allSame = ok.every(x => x.pc.id === dst.pc.id);
    const canCopy = ok.every(x => x.pc.id !== dst.pc.id);
    const canMove = ok.every(x => !x.m.seeding && !x.m.use?.loaded);
    // Yellow: given to a hire. Between two drives of one PC they keep it (the same model, another drive); to another PC
    // this PC's copy goes, so they are left without it: Force move, or change their model first.
    const given = ok.filter(x => !x.m.use?.loaded && x.m.use?.hires?.length);
    const takenFrom = given.filter(x => x.pc.id !== dst.pc.id);
    const givenLine = given.length ? el('p', { class: 'ms-use yellow' }, el('span', { class: 'ms-dot yellow', 'aria-hidden': 'true' }), given.map(x => `${x.m.name} is given to ${names(x.m.use.hires.map(h => h.name))}`).join('; '),
      takenFrom.length ? `. A move takes ${takenFrom.length === 1 ? 'it' : 'them'} off ${names([...new Set(takenFrom.map(x => x.pc.name))])}: they would need another model there. Change their model first, or Force move.` : '. They keep it after a move between drives of one PC.',
      ...[...new Map(takenFrom.flatMap(x => x.m.use.hires.filter(h => h.id)).map(h => [h.id, h])).values()].filter(() => app.editStaff).map(h => el('button', { class: 'btn quiet', type: 'button', onclick: () => app.editStaff(h.id) }, `Change ${h.name}'s model`))) : null;
    const opOf = (src, move) => (src.pc.id === dst.pc.id ? (move ? 'drive' : 'driveCopy') : src.pc.here ? (move ? 'move' : 'send') : dst.pc.here ? (move ? 'copyMove' : 'copy') : move ? 'peerMove' : 'peer');
    const queueAll = move => run(ok.map(src => ({ op: opOf(src, move), pc: dst.pc.id, drive: dst.drive.drive, fromPc: src.pc.id, fromDrive: src.drive.drive, kind: src.m.kind, model: src.m.id, name: src.m.name, bytes: src.m.bytes })));
    const list = ok.length > 1 ? el('ul', { class: 'ms-steps' }, ...ok.map(x => el('li', { text: `${x.m.name} (${size(x.m.bytes)}) from ${x.pc.name} ${x.drive.drive}` }))) : null;
    const body = [el('p', { text: `${what} to ${dst.pc.name} ${dst.drive.drive}. About ${size(room - total)} is left there after the 5 GB kept for the system (${sum} before ${ok.length === 1 ? 'it' : 'them'}).${home} ${ok.length > 1 ? 'They go one at a time: the first starts now, the rest show "next" and "queued".' : 'If something else runs there, it waits its turn.'} A move removes each from where it was only after its copy is checked.` }), list,
      skipped.length ? el('p', { class: 'set-about', text: `Left out: ${skipped.join('; ')}.` }) : null, givenLine].filter(Boolean);
    const btn = (label, move) => el('button', { class: 'btn', type: 'button', onclick: () => queueAll(move) }, label);
    const n = ok.length > 1 ? ` ${ok.length}` : '';
    const moveLabel = `${takenFrom.length ? 'Force move' : 'Move'}${n}`;
    // Between drives of one PC: Copy (checked, and kept where it was too) or Move.
    if (allSame) return tell(body, btn(`Copy${n}`, false), ...(canMove ? [btn(moveLabel, true)] : []));
    return tell(body, ...(canCopy ? [btn(`Copy${n}`, false)] : []), ...(canMove ? [btn(moveLabel, true)] : []),
      ...(!canMove && !allSame ? [el('span', { class: 'set-about', text: 'Move is not offered: a model in use now, or kept for seeding, is not moved (Copy leaves it where it is).' })] : []));
  }

  /** Puts them on the server's queue: it starts each in turn and follows it on the drive it goes to. */
  async function run(items) {
    st.drag = null;
    st.picked = [];
    $('#ms-ask').hidden = true;
    say('Queueing…');
    try {
      const r = await api('/api/storage/queue', { items });
      say(r.said || 'Queued.');
    } catch (e) {
      say(e.message);
    }
    load();
  }

  // This PC's drives read afresh first: a drive's own TOMLIN\models that holds models is then used where it is.
  $('#ms-again').addEventListener('click', async () => { say(''); try { const r = await api('/api/storage/drives', {}); if (r.said) say(r.said); } catch { /* the map below still loads */ } load(); });

  /** Opens Model storage; `pc` (from a PC window's Manage storage): side by side, on that PC. */
  app.openModelStore = ({ pc = '' } = {}) => {
    for (const d of /** @type {NodeListOf<HTMLDialogElement>} */ (document.querySelectorAll('dialog[open]'))) d.close();
    say('');
    st.sel = '';
    st.drag = null;
    st.focus = { pc, drive: '' };
    if (pc) st.layout = 'side';
    setView('modelstore');
    // Models stored outside TOMLIN, folded under the drives: the same list as Import models, Connect (outside.js).
    app.outsideFolders?.($('#ms-outside-box'));
    app.modelStoreTab?.('drives');
    draw();
    load();
  };
})();
