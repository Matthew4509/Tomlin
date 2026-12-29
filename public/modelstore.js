// Model storage (Settings): every PC on a row, each of its drives a box with the room left and the models on it
// (/api/storage/map, src/jobrun/modelmap.ts). Click a model: every PC and drive holding a copy lights up, with Delete
// for the copy on the drive shown and the others ticked under Across your network, in one window: Move or copy to a
// drive, Move, Copy, Delete. Dragging a model onto a drive opens the same window with that drive picked. The doors are
// the ones that exist: Send / Move to a linked PC, Copy from one (Move: copied, checked, then deleted there with its
// PIN), a direct copy between two linked PCs (/api/share peerCopy), and this PC's Move to another drive
// (/api/models/to-drive). A drive that is not where that PC keeps new models becomes so first.
'use strict';
(() => {
  const st = { map: /** @type {any} */ (null), read: false, picked: /** @type {any[]} */ ([]), sel: '', drag: /** @type {any} */ (null), drop: /** @type {any[] | null} */ (null), to: '', held: false, dragging: false, wasGoing: false, after: 0, timer: 0, steps: /** @type {{ name: string, dir: string } | null} */ (null), layout: store('tomlin.modelstore.layout') === 'rows' ? 'rows' : 'side', focus: { pc: '', drive: '' }, ticks: /** @type {string[]} */ ([]) };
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
  /**
   * A file a send set aside on a linked PC after it failed the check (<name>.failed): never a model there, so it is shown
   * on its own with Delete, which asks that PC as a model's Delete does (its app lock PIN once).
   */
  const asideRow = (p, x, f) => el('div', { class: 'ms-going failed', title: `${f.name} on ${p.name} ${x.drive}: a copy sent there that failed its check, set aside so it is never used` },
    el('span', { class: 'ms-model-name', text: f.name }),
    el('span', { class: 'ms-model-size', text: size(f.bytes) }),
    el('span', { class: 'ms-fail-acts' },
      el('button', { class: 'btn quiet ms-unq', type: 'button', 'aria-label': `Delete ${f.name} from ${p.name}`, onclick: () => delAside(p, x, f) }, 'Delete')),
    el('span', { class: 'ms-why', text: 'Failed its check when it was sent, so it was set aside. It is never used.' }));
  /** A model on its way to a drive: greyed, a turning circle, how far (or why it failed). */
  const goingRow = g => g.failed ? failedRow(g) : el('div', { class: `ms-going${g.failed ? ' failed' : ''}`, title: g.failed || g.quiet || `${g.name} is on its way here` },
    g.failed ? null : g.queued ? el('span', { class: 'ms-wait', 'aria-hidden': 'true', text: '⋯' }) : el('span', { class: 'ms-spin', 'aria-hidden': 'true' }), el('span', { class: 'ms-model-name', text: g.name }),
    el('span', { class: 'ms-qty', text: g.failed ? `Failed: ${g.failed}` : g.queued ? (g.queued === 1 ? 'next' : `queued (${g.queued})`) : g.done === null ? (g.via === 'move' ? 'moving…' : 'starting…') : `${Math.floor((g.done / Math.max(1, g.bytes)) * 100)}%` }),
    el('span', { class: 'ms-model-size', text: size(g.bytes) }),
    g.queued ? el('button', { class: 'btn quiet ms-unq', type: 'button', title: 'Take it off the queue', 'aria-label': `Take ${g.name} off the queue`, onclick: async () => { try { say((await api('/api/storage/queue', { drop: g.id })).said); } catch (e) { say(e.message); } load(); } }, '×')
      // A running copy (or one stuck when its PC went quiet): Stop, then Retry or Cancel.
      : g.via !== 'move' ? el('button', { class: 'btn quiet ms-unq', type: 'button', title: 'Stop this copy', 'aria-label': `Stop ${g.name}`, onclick: async () => { try { say((await api('/api/storage/queue', { stop: g.id })).said); } catch (e) { say(e.message); } load(); } }, 'Stop') : null,
    // No word from the PC it goes to for a while: said on a line of its own, still counted as running there.
    g.quiet ? el('span', { class: 'ms-why', text: g.quiet }) : null);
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
    const b = el('button', { type: 'button', 'data-key': `ms-backup:${p.id}:${x.drive}:${key}`, class: `ms-model ms-backup${st.sel === key ? ' on' : ''}`, draggable: p.ok ? 'true' : null, title: `${m.name}, ${size(m.bytes)}: a backup on ${m.driveName}` },
      el('span', { class: 'ms-model-name', text: m.name }), backupMark(m), el('span', { class: 'ms-model-size', text: size(m.bytes) }));
    b.addEventListener('click', () => choose(key));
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
    st.read = true;
    // Not while a model is being dragged (a redraw would drop it), nor while the Move or copy to list is in use.
    const listInUse = document.activeElement?.tagName === 'SELECT' && !!$('#ms-ask')?.contains(document.activeElement);
    if (!st.dragging && !listInUse) draw();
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
    const b = el('button', { type: 'button', 'data-key': `ms-chip:${p.id}:${x.drive}:${key}`, class: `ms-model${st.sel === key ? ' on' : ''}${m.out?.move ? ' leaving' : ''}`, draggable: p.ok && !m.copy ? 'true' : null, title: `${m.name}, ${size(m.bytes)}${m.guess ? ' (that PC runs an older TOMLIN that does not say which drive: shown on its models drive)' : ''}${m.copy ? `: another copy of the same file. TOMLIN moves, copies and deletes the one on ${m.of}` : ''}${m.incomplete ? ': parts of it are missing, so it cannot be loaded, moved or copied. Find its other parts, or download it again' : ''}${m.locked ? `: a backup on ${m.locked.driveName}, locked. It can be copied, but not deleted or moved off` : ''}` },
      el('span', { class: 'ms-model-name', text: m.name }), dot(m), m.incomplete ? el('span', { class: 'ms-qty none', text: 'parts missing' }) : null, m.locked ? el('span', { class: 'ms-qty locked', text: 'backup, locked' }) : null, el('span', { class: 'ms-model-size', text: size(m.bytes) }), outMark(m));
    b.addEventListener('click', e => { if (e.ctrlKey || e.shiftKey || e.metaKey) return pick({ pc: p, drive: x, m }); choose(key); });
    if (isPicked({ pc: p, drive: x, m })) b.classList.add('picked');
    dragFrom(b, () => ({ pc: p, drive: x, m }));
    return b;
  }

  const isSame = (a, b) => a.pc.id === b.pc.id && a.drive.drive === b.drive.drive && keyOf(a.m) === keyOf(b.m);
  const isPicked = f => !!f && st.picked.some(x => isSame(x, f));
  /** A click on a model: its window opens (or shuts, clicked again); any picks and drop are let go. */
  function choose(key) {
    st.sel = st.sel === key ? '' : key;
    st.ticks = [];
    st.drop = null;
    st.picked = [];
    st.to = '';
    st.held = false;
    draw();
  }
  /**
   * Ctrl (or Shift) and click picks a model, to move or copy several at once; again unpicks it. The model clicked just
   * before is picked with it. The window then acts on every picked one.
   */
  function pick(f) {
    if (!f) return;
    if (!st.picked.length && st.sel) {
      const was = sourceOf(st.sel);
      if (was && !isSame(was, f)) st.picked = [was];
    }
    st.picked = isPicked(f) ? st.picked.filter(x => !isSame(x, f)) : [...st.picked, f];
    st.sel = '';
    st.drop = null;
    st.held = false;
    say('');
    draw();
  }

  /** Makes `b` draggable as the copy `from()` gives. */
  function dragFrom(b, from) {
    // A drag let go anywhere but a drive ends here too (a drop on a drive has read it by then).
    b.addEventListener('dragend', () => { st.dragging = false; st.drag = null; });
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

  /** How to download into a torrents folder with qBittorrent, on that PC: kept up (each redraw draws it again) until Close. */
  function steps(p, dir) {
    st.sel = '';
    st.steps = { name: p.name, dir };
    drawSteps();
  }
  function drawSteps() {
    const card = $('#ms-ask');
    const { name, dir } = /** @type {{ name: string, dir: string }} */ (st.steps);
    card.hidden = false;
    // The window's X first, as the move window has (closeXOf): the same as Close.
    const shut = () => { st.steps = null; card.hidden = true; };
    const x = closeX(shut);
    x.classList.add('ms-x');
    card.replaceChildren(x, el('div', { class: 'ms-win-head' }, el('b', { text: `Downloading a model by torrent to ${name}` })),
      el('ol', { class: 'ms-steps' },
        el('li', { text: `On ${name}, open qBittorrent. In Tools, Options, Downloads, tick "Append .!qB extension to incomplete files", then OK. A model still downloading is then never listed or loaded.` }),
        el('li', {}, 'Add the torrent (or its magnet link). In "Save at", paste ', el('code', { text: dir }), '.'),
        el('li', { text: 'Untick the files you do not want (other quants of the same model), then OK.' }),
        el('li', { text: 'When it finishes, TOMLIN lists the model by itself (chat models: .gguf files), within a minute. Keep it seeding from this folder.' }),
        el('li', { text: 'Models in this folder are marked "seeding": TOMLIN will not delete or move them. To get rid of one, remove the torrent in qBittorrent and tick "Also remove the files".' })),
      el('div', { class: 'ms-acts' }, el('button', { class: 'btn quiet', type: 'button', onclick: () => navigator.clipboard?.writeText(dir).then(() => say(`Copied ${dir}.`), () => say(dir)) }, 'Copy folder path'), el('button', { class: 'btn', type: 'button', onclick: shut }, 'Close')));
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
    // Drawn again every 3 or 10 s: the keyboard stays on the same model, drive or button (each has a data-key).
    const all = () => {
      drawLayoutPick();
      // W7: before the first read, "Reading…", never an empty list called "All models (0)".
      if (!st.map && !st.read) return $('#ms-pcs').replaceChildren(el('p', { class: 'hint', role: 'status', text: 'Reading every PC\'s drives and models…' }));
      if (st.layout === 'side') drawSide();
      else drawRows();
      drawSel();
    };
    if (page) keepPlace(page, all);
    else all();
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
    const col = (title, ...items) => el('div', { class: 'ms-key-col' }, el('b', { class: 'ms-key-head', text: title }), ...items);
    // Three columns: the drive lights, what staff and chats hold, and the other marks (copies and selection).
    return el('div', { class: 'ms-key', role: 'note', 'aria-label': 'Colour key' },
      // The drive lights (src/modelhome.ts driveSpeed): very slow is under 60 MB/s, as TOMLIN timed loads from it.
      col('Drives', item(light('nvme'), 'NVMe SSD'), item(light('ssd'), 'SSD'), item(light('hdd'), 'hard disk'), item(light('very slow'), 'very slow hard disk (under 60 MB/s)')),
      col('Staff',
        item(dotOn('red'), 'in use or seeding: cannot be moved'),
        item(dotOn('yellow'), 'given to staff: a move takes it from them')),
      col('Other',
        item(dotOn('backup'), 'a backup copy'),
        item(qty('', '2 copies'), 'held elsewhere too'),
        item(qty('none', 'only copy'), 'no other copy'),
        item(qty('dupe', 'on 2 drives here'), 'an extra copy on this PC'),
        item(box('lit'), 'holds the clicked model'),
        item(box('leaving'), 'moving away'),
        item(box('picked'), 'picked with Ctrl and click')));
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
      const head = el('button', { type: 'button', 'data-key': `ms-srv:${p.id}`, class: `ms-srv${has ? ' ms-has' : ''}${st.focus.pc === p.id && !st.focus.drive ? ' on' : ''}`, title: p.ok ? `Show the models on ${p.name}` : p.why, onclick: () => { st.focus = st.focus.pc === p.id && !st.focus.drive ? { pc: '', drive: '' } : { pc: p.id, drive: '' }; st.sel = ''; draw(); } },
        el('b', { text: p.name }), el('span', { class: 'ms-srv-n', text: p.ok ? `${count} model${count === 1 ? '' : 's'}` : 'off' }), busyLine(p));
      const folders = p.drives.map(x => {
        const on = sel.some(h => h.pc.id === p.id && h.drive.drive === x.drive);
        const f = el('button', { type: 'button', 'data-key': `ms-folder:${p.id}:${x.drive}`, class: `ms-folder${on ? ' ms-has' : ''}${st.focus.pc === p.id && st.focus.drive === x.drive ? ' on' : ''}`, title: `${x.drive} on ${p.name}${speedWords(x) ? ` (${speedWords(x)})` : ''}: ${size(x.free)} free of ${size(x.total)}. Drop a model here to copy or move it.`, onclick: () => { st.focus = { pc: p.id, drive: x.drive }; st.sel = ''; draw(); } },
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
      return [el('h3', { class: 'storage-h', text: `All models (${all.length})` }), el('p', { class: 'set-about', text: 'Click a model. It will highlight all installed locations across your network. To move or copy a file, just drag and drop it to its preferred location.' }),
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
      if (!p.here && x.failed?.length) out.push(el('div', { class: 'ms-rows' }, ...x.failed.map(f => asideRow(p, x, f))));
    }
    return out;
  }

  /** The copy whose dot says most (red, then yellow), for a row that stands for every copy. */
  const worstCopy = key => { const all = holders(key).map(h => h.m); return all.find(x => dotOf(x) === 'red') ?? all.find(x => dotOf(x) === 'yellow') ?? null; };

  /** One model on the right: its name, size, how many copies, seeding. Click to light it up; drag it to a drive. */
  function row(m, n, words, dupe = false) {
    const key = keyOf(m);
    const places = holders(key).map(h => `${h.pc.name} ${h.drive.drive}`).join(', ');
    const b = el('button', { type: 'button', 'data-key': `ms-row:${key}`, class: `ms-row${st.sel === key ? ' on' : ''}${m.out?.move ? ' leaving' : ''}`, draggable: 'true', title: `${m.name}, ${size(m.bytes)}. On: ${places}` },
      el('span', { class: 'ms-model-name', text: m.name }), dot(worstCopy(key) ?? m),
      el('span', { class: `ms-qty${dupe ? ' dupe' : n ? '' : ' none'}`, text: words }), el('span', { class: 'ms-model-size', text: size(m.bytes) }), outMark(m));
    b.addEventListener('click', e => { if (e.ctrlKey || e.shiftKey || e.metaKey) return pick(sourceOf(key)); choose(key); });
    if (isPicked(sourceOf(key))) b.classList.add('picked');
    dragFrom(b, () => sourceOf(key));
    return b;
  }

  /** Where a model can go: a PC and one of its drives, as the window's list names it. */
  const placeKey = (p, x) => `${p.id}|${x.drive}`;

  /**
   * What of `srcs` would go to `dst`: the ones that can (ok), the ones left out with why (and a word or two for the
   * list), their size, and the room there: free now, less what is on its way or queued there, less the 5 GB kept for
   * the system. `short` is why the drive cannot be picked ('' when it can).
   */
  function plan(srcs, dst) {
    const ok = [];
    const skipped = [];
    const skip = (m, short, why) => skipped.push({ short, why: `${m.name}: ${why}` });
    for (const src of srcs) {
      const { m } = src;
      const samePc = src.pc.id === dst.pc.id;
      if (samePc && src.drive.drive === dst.drive.drive) skip(m, 'already there', `on ${dst.drive.drive} already`);
      else if (!samePc && pcs().find(p => p.id === dst.pc.id)?.drives.some(x => x.models.some(y => keyOf(y) === keyOf(m)))) skip(m, 'already there', `on ${dst.pc.name} already`);
      else if (samePc && m.seeding) skip(m, 'seeding', 'kept for seeding (move it in qBittorrent)');
      else if (samePc && m.use?.loaded) skip(m, 'in use', `in use now${m.use.hires.length ? ` by ${names(m.use.hires.map(h => h.name))}` : ''} (drop it first)`);
      else if (ok.some(o => keyOf(o.m) === keyOf(m))) skip(m, 'picked twice', 'picked twice');
      // Queued or under way to be moved already: one model is never moved two ways at once (MS-06).
      else if (m.out?.move) skip(m, 'being moved', `${m.out.queued ? 'queued' : 'being moved'} to ${m.out.to} already`);
      else ok.push(src);
    }
    const total = ok.reduce((n, x) => n + x.m.bytes, 0);
    const room = roomOf(dst.drive);
    const short = !ok.length ? skipped[0]?.short ?? 'nothing to move' : total > room ? 'not enough room' : '';
    return { ok, skipped, total, room, short };
  }

  /** The models the window acts on: the ones just dropped on a drive, else the ones picked with Ctrl and click, else the one clicked. */
  function winSources() {
    if (st.drop) return st.drop;
    if (st.picked.length) return st.picked;
    const src = st.sel ? holders(st.sel).find(h => !h.m.copy && h.pc.ok) : null;
    return src ? [src] : [];
  }

  /** Shuts the window: nothing is clicked, picked or dropped any more. */
  function closeWin() {
    st.sel = '';
    st.drop = null;
    st.picked = [];
    st.to = '';
    st.held = false;
    st.drag = null;
    draw();
  }
  // Escape shuts the card, as it shuts a window (the card floats on the page, it is not a dialog): the move window as
  // Cancel does, the torrent steps as Close. Not while a window is open over it (that window takes Escape), nor once
  // the page is left.
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || $('#ms-ask').hidden || !shown() || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    if (st.steps) {
      st.steps = null;
      $('#ms-ask').hidden = true;
    } else closeWin();
  });

  /**
   * The move window, one page: the model, its size and how many drives hold it; Move or copy to [drive] [Move] [Copy];
   * Delete and Cancel; an X at the top right. A drive without room is listed but cannot be picked. Dropping a model on
   * a drive opens it with that drive picked.
   */
  function drawSel() {
    // A backup's question stays up until it is answered.
    if (st.held) return;
    // A model clicked, picked or dropped takes the card; else the torrent steps stay up until their Close.
    const srcs = winSources();
    if (st.sel || srcs.length) st.steps = null;
    else if (st.steps) return drawSteps();
    const card = $('#ms-ask');
    const key = srcs.length > 1 ? '' : srcs.length ? keyOf(srcs[0].m) : st.sel;
    // A copy locked on a backup drive is that model's backup, not an ordinary copy: a Delete of the last ordinary copy
    // still warns, and says the backup is then the only copy.
    const lockedAsBackup = h => ({ pc: h.pc, drive: h.drive, m: { ...h.m, driveId: h.m.locked.driveId, driveName: h.m.locked.driveName, delAsk: h.m.locked.delAsk ?? '', onlyCopy: h.m.locked.onlyCopy ?? '' }, backup: true });
    const all = key ? holders(key).filter(h => !h.m.locked) : [];
    const bks = key ? [...backupsOf(key), ...holders(key).filter(h => h.m.locked).map(lockedAsBackup)] : [];
    card.hidden = !srcs.length && !all.length && !bks.length;
    if (card.hidden) return card.replaceChildren();
    const m = (srcs[0] ?? all[0] ?? bks[0]).m;
    const many = srcs.length > 1;
    const bytes = many ? srcs.reduce((n, x) => n + x.m.bytes, 0) : m.bytes;
    const where = all.length ? `on ${all.length} drive${all.length === 1 ? '' : 's'}` : bks.length ? `${bks.length} backup${bks.length === 1 ? '' : 's'} only` : '';
    const head = el('div', { class: 'ms-win-head' }, el('b', { class: 'ms-win-name', text: many ? `${srcs.length} models,` : m.name }), el('span', { class: 'ms-model-size', text: size(bytes) }), !many && where ? el('span', { class: 'ms-qty', text: where }) : null);
    const it = many ? 'them' : 'it';
    // Every drive but the one they are all on, each with what would go there.
    const places = srcs.length ? pcs().filter(p => p.ok).flatMap(p => p.drives.filter(x => !srcs.every(h => h.pc.id === p.id && h.drive.drive === x.drive)).map(x => ({ p, x, plan: plan(srcs, { pc: p, drive: x }) }))) : [];
    const chosen = places.find(d => placeKey(d.p, d.x) === st.to) ?? places.find(d => !d.plan.short) ?? places[0] ?? null;
    const lines = [];
    let toRow = null;
    if (chosen) {
      const to = el('select', { 'aria-label': `Move or copy ${many ? `${srcs.length} models` : m.name} to`, 'data-key': 'ms-to', onchange: () => { st.to = to.value; draw(); } },
        ...places.map(d => el('option', { value: placeKey(d.p, d.x), disabled: !!d.plan.short, selected: d === chosen, text: `${d.p.name} ${d.x.drive}${d.x.label ? ` (${d.x.label})` : ''}, ${size(d.x.free)} free${d.plan.short ? ` (${d.plan.short === 'not enough room' ? "won't fit" : d.plan.short})` : ''}` })));
      const dst = { pc: chosen.p, drive: chosen.x };
      const { ok, skipped, short } = chosen.plan;
      const acts = [];
      if (!places.some(d => !d.plan.short) && places.every(d => d.plan.short === 'not enough room')) acts.push(el('span', { class: 'ms-win-no', text: `No drive has room for ${it}.` }));
      else if (short === 'not enough room') acts.push(el('span', { class: 'ms-win-no', text: `Not enough room on ${dst.pc.name} ${dst.drive.drive}.` }));
      else if (short) acts.push(el('span', { class: 'ms-win-no', text: `${skipped.map(s => s.why).join('; ')}.` }));
      else {
        // Yellow: given to a hire. Between two drives of one PC they keep it (the same model, another drive); to another
        // PC this PC's copy goes, so they are left without it: Force move, or change their model first.
        const given = ok.filter(x => !x.m.use?.loaded && x.m.use?.hires?.length);
        const takenFrom = given.filter(x => x.pc.id !== dst.pc.id);
        // A model in use now, or kept for seeding, is copied but never moved.
        // A backup on a backup drive (locked) is copied, never moved off.
        const canMove = ok.every(x => !x.m.seeding && !x.m.use?.loaded && !x.m.locked);
        const what = ok.length === 1 ? ok[0].m.name : `${ok.length} models`;
        const go = move => run(ok.map(src => ({ op: opOf(src, dst, move), pc: dst.pc.id, drive: dst.drive.drive, fromPc: src.pc.id, fromDrive: src.drive.drive, kind: src.m.kind, model: src.m.id, name: src.m.name, bytes: src.m.bytes })),
          `${move ? 'Moving' : 'Copying'} ${what} to ${dst.pc.name} ${dst.drive.drive}${ok.length > 1 ? ' one at a time' : ''}… see ${ok.length > 1 ? 'their' : 'its'} progress on the drive.`);
        acts.push(el('button', { class: 'btn', type: 'button', 'data-key': 'ms-move', disabled: !canMove, title: canMove ? `Copies ${ok.length > 1 ? 'them' : 'it'} there, checks the copy, then removes the original` : 'A model in use now, kept for seeding, or locked on a backup drive is not moved: Copy leaves it where it is', onclick: () => go(true) }, takenFrom.length ? 'Force move' : 'Move'),
          el('button', { class: 'btn', type: 'button', 'data-key': 'ms-copy', title: `Copies ${ok.length > 1 ? 'them' : 'it'} there and keeps ${ok.length > 1 ? 'them' : 'it'} here too`, onclick: () => go(false) }, 'Copy'));
        if (skipped.length) lines.push(el('p', { class: 'set-about', text: `Left out: ${skipped.map(s => s.why).join('; ')}.` }));
        if (given.length) lines.push(el('p', { class: 'ms-use yellow' }, el('span', { class: 'ms-dot yellow', 'aria-hidden': 'true' }), given.map(x => `${x.m.name} is given to ${names(x.m.use.hires.map(h => h.name))}`).join('; '),
          takenFrom.length ? `. A move takes ${takenFrom.length === 1 ? 'it' : 'them'} from them: change their model first, or Force move.` : '. They keep it after a move between drives of one PC.',
          ...[...new Map(takenFrom.flatMap(x => x.m.use.hires.filter(h => h.id)).map(h => [h.id, h])).values()].filter(() => app.editStaff).map(h => el('button', { class: 'btn quiet', type: 'button', onclick: () => app.editStaff(h.id) }, `Change ${h.name}'s model`))));
        if (!dst.drive.home) lines.push(el('p', { class: 'set-about', text: `New models on ${dst.pc.name} then go to ${dst.drive.drive}.` }));
      }
      toRow = el('div', { class: 'ms-acts ms-win-to' }, el('label', {}, el('span', { text: 'Move or copy to ' }), to), ...acts);
    }
    // Delete is for one model. The one button is for the copy on the drive you are on (else this PC's, else the only
    // copy); every other copy is under Across your network, ticked and then Delete selected copies, so a press never
    // deletes a copy on another PC by its place in a row of look-alike buttons (27 Dec: this PC's copy went that way).
    const on = many ? null : onCopy(all);
    const rest = many ? [] : all.filter(h => h !== on);
    const dels = on ? [el('button', { class: 'btn quiet', type: 'button', 'data-key': 'ms-del', disabled: !!delNo(on), title: delNo(on) ?? delTip(on), onclick: () => del([on], all.length, bks) }, `Delete from ${on.pc.name} ${on.drive.drive}`)] : [];
    const ticked = rest.filter(h => st.ticks.includes(placeKey(h.pc, h.drive)) && !delNo(h));
    // A copy on a marked backup drive: the note, with a way to the drive on the Backups tab.
    const locked = many ? null : all.find(h => h.m.locked);
    const lockNote = locked ? el('p', { class: 'ms-dupes' }, `Unable to remove files from a marked backup drive (${locked.m.locked.driveName}, ${locked.pc.name} ${locked.drive.drive}). Remove it as a backup drive `,
      el('a', { href: '#', 'data-key': 'ms-lock-here', onclick: e => { e.preventDefault(); app.modelStoreTab?.('backups'); } }, 'here'), '.') : null;
    const net = rest.length ? el('div', { class: 'ms-net' }, el('h4', { class: 'ms-net-head', text: 'Across your network' }),
      el('div', { class: 'ms-net-list' }, ...rest.map(h => {
        const k = placeKey(h.pc, h.drive);
        const box = el('input', { type: 'checkbox', 'data-key': `ms-tick:${k}`, disabled: !!delNo(h), checked: ticked.includes(h), onchange: () => { st.ticks = box.checked ? [...st.ticks, k] : st.ticks.filter(x => x !== k); draw(); } });
        return el('label', { class: 'check', title: delNo(h) ?? delTip(h) }, box, ` ${h.pc.name} ${h.drive.drive}`);
      })),
      el('div', { class: 'ms-acts' }, el('button', { class: 'btn quiet', type: 'button', 'data-key': 'ms-del-net', disabled: !ticked.length, title: ticked.length ? `Deletes ${ticked.map(h => `${h.pc.name} ${h.drive.drive}`).join(', ')} (asked first)` : 'Tick the copies to delete first', onclick: () => del(ticked, all.length, bks) }, 'Delete selected copies'))) : null;
    card.replaceChildren(closeXOf(), head,
      ...(toRow ? [toRow] : []),
      ...lines,
      ...(!many && bks.length ? [el('p', { class: 'ms-use' }, backupMark(bks[0].m), ` On ${bks.map(h => `${h.pc.name} ${h.drive.drive} (${h.m.driveName})`).join(', ')}.`)] : []),
      ...(!all.length && bks.length ? [el('p', { class: 'ms-dupes', text: onlyBackups(bks) })] : []),
      ...(many ? [] : all.flatMap(useLines)),
      ...(lockNote ? [lockNote] : []),
      ...(net ? [net] : []),
      el('div', { class: 'ms-acts ms-win-foot' }, ...dels,
        ...(many ? [] : bks.map(h => el('button', { class: 'btn quiet', type: 'button', onclick: () => delBackup(h) }, `Delete backup from ${h.pc.name} ${h.drive.drive}`))),
        el('button', { class: 'btn', type: 'button', onclick: closeWin }, 'Cancel')));
  }
  /** The window's X, the page's one close X (lib/closex.js): the same as Cancel. */
  const closeXOf = () => { const x = closeX(closeWin); x.classList.add('ms-x'); return x; };
  /** Which door a copy or move takes: between two drives of one PC, from this PC, to this PC, or between two linked PCs. */
  const opOf = (src, dst, move) => (src.pc.id === dst.pc.id ? (move ? 'drive' : 'driveCopy') : src.pc.here ? (move ? 'move' : 'send') : dst.pc.here ? (move ? 'copyMove' : 'copy') : move ? 'peerMove' : 'peer');

  /** The copy the window's one Delete button is for: on the drive shown, else on the PC shown, else this PC's, else the only one. */
  function onCopy(all) {
    if (st.focus.pc) {
      const shown = all.find(h => h.pc.id === st.focus.pc && (!st.focus.drive || h.drive.drive === st.focus.drive));
      if (shown) return shown;
    }
    return all.find(h => h.pc.here) ?? (all.length === 1 ? all[0] : null);
  }
  /** Why a copy cannot be deleted from this page, or null. */
  const lockNo = h => `Unable to remove files from a marked backup drive (${h.m.locked.driveName}). Remove it as a backup drive first`;
  const delNo = h => (h.m.locked ? lockNo(h) : h.m.copy && !h.pc.here ? `Another copy of the same file, beside the one on ${h.m.of}: from here TOMLIN deletes only that one. Delete this copy in File Explorer on ${h.pc.name}.` : h.m.seeding ? 'Kept for seeding: remove the torrent in qBittorrent to delete it' : h.m.use?.loaded ? 'Loaded now: drop it first' : null);
  const delTip = h => (h.m.copy ? `Deletes only this copy: the one on ${h.m.of} stays, and staff given it use that one` : `Deletes ${h.m.name} from ${h.pc.name} ${h.drive.drive} (asked first)`);

  /** Deletes the copies `hs` of one model, asked once for all of them, then one at a time; each one's answer is said. */
  async function del(hs, copies, bks = []) {
    if (!hs.length) return;
    const h0 = hs[0];
    const places = hs.map(h => `${h.pc.name} ${h.drive.drive}`);
    const named = places.length === 1 ? places[0] : `${places.slice(0, -1).join(', ')} and ${places.at(-1)}`;
    const left = copies - hs.length;
    // A backup of it is kept: no warning (the backup is said to be the only copy once these are gone).
    const last = !left && !bks.length ? ` ${copies === 1 ? 'It is the only copy' : 'No other copy is left'}: you would have to download it again.` : '';
    // Another whole copy stays (on another drive of that PC, or the one this is a copy of): its staff load that one after.
    const stays = hs.length === 1 ? (h0.m.copy ? h0.m.of : copies > 1 ? holders(keyOf(h0.m)).filter(x => x.pc.id === h0.pc.id && x.drive.drive !== h0.drive.drive).map(x => x.drive.drive)[0] : '') : '';
    const kept = stays ? ` The copy on ${h0.pc.name} ${stays} stays.` : left > 0 && hs.length > 1 ? ` ${left === 1 ? 'One copy stays' : `${left} copies stay`}.` : '';
    if (!(await askPopup(hs.length === 1 ? 'Delete model' : 'Delete copies', `Delete ${hs.length === 1 && h0.m.copy ? 'this copy of ' : ''}${h0.m.name} from ${named}? This cannot be undone.${kept}${last}`, 'Delete', 'Keep it'))) return;
    const after = !left && bks.length ? ` ${onlyBackups(bks)}` : '';
    const saids = [];
    for (const h of hs) {
      try {
        if (h.pc.here) {
          const r = await api('/api/models/delete', { kind: h.m.kind, id: h.m.id, drive: h.drive.drive });
          saids.push(r.said || `Deleted ${h.m.name} from this PC.`);
        } else {
          const r = await withPin(h.pc.name, 'Delete', nodePin => api('/api/network/model-remove', { pc: h.pc.id, kind: h.m.kind, id: h.m.id, ...(nodePin === undefined ? {} : { nodePin }) }));
          if (r) saids.push(r.said || `Deleted from ${h.pc.name}.`);
        }
      } catch (e) {
        saids.push(e.message);
      }
    }
    st.ticks = [];
    say(`${saids.join(' ')}${after}`);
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
      st.held = false;
      st.drop = null;
      st.sel = '';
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
  async function delAside(p, x, f) {
    if (!(await askPopup('Delete file', `Delete ${f.name} from ${p.name} ${x.drive}? It is a copy that failed its check when it was sent there, and it is never used. It frees ${size(f.bytes)} there and cannot be undone.`, 'Delete', 'Keep it'))) return;
    try {
      const r = await withPin(p.name, 'Delete', nodePin => api('/api/network/failed-remove', { pc: p.id, name: f.name, ...(nodePin === undefined ? {} : { nodePin }) }));
      if (r) say(r.said || 'Deleted.');
    } catch (e) {
      say(e.message);
    }
    load();
  }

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

  /** A backup's question in the window (askBackup): kept up over redraws until it is answered, Cancel or the X. */
  function tell(body, ...btns) {
    st.held = true;
    const card = $('#ms-ask');
    card.hidden = false;
    card.replaceChildren(closeXOf(), ...(Array.isArray(body) ? body : [el('p', { text: body })]), el('div', { class: 'ms-acts' }, ...btns, el('button', { class: 'btn', type: 'button', onclick: closeWin }, 'Cancel')));
  }

  /**
   * Models dropped on a drive (one, or all the picked ones): the same window as a click opens, with that drive picked,
   * to Move or Copy there. A model let go on its own drive does nothing. A backup has its own question (askBackup).
   */
  function ask(srcs, dst) {
    st.steps = null;
    st.drag = null;
    if (srcs.some(s => s.backup)) return srcs.length === 1 ? askBackup(srcs[0], dst, tell, closeWin) : tell('A backup copy is dragged by itself: pick it alone.');
    if (srcs.length === 1 && srcs[0].pc.id === dst.pc.id && srcs[0].drive.drive === dst.drive.drive) return undefined;
    st.held = false;
    st.drop = srcs;
    st.sel = srcs.length === 1 ? keyOf(srcs[0].m) : '';
    st.to = placeKey(dst.pc, dst.drive);
    draw();
    return undefined;
  }

  /**
   * Puts them on the server's queue: it starts each in turn (one at a time where it runs, shown "next" and "queued"
   * until its turn) and follows it on the drive it goes to. A move removes the original only once its copy is checked.
   * `done` is said when all were queued; else the server's words say what was not.
   */
  async function run(items, done) {
    closeWin();
    say('Queueing…');
    try {
      const r = await api('/api/storage/queue', { items });
      say(r.queued === items.length ? done : r.said || 'Queued.');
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
    st.steps = null;
    st.drag = null;
    st.drop = null;
    st.picked = [];
    st.to = '';
    st.held = false;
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
