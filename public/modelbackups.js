// @ts-check
// Model storage, the Backups tab: the backup drives, every PC with its drives to back up to, and one window per backup
// drive to tick models, see whether they fit and back them up (/api/backups, src/server/backups.ts). A linked PC's
// drives come from its hello: greyed when it runs an older TOMLIN or is off. Models on every PC are listed once; each is
// copied from the PC the server picks. "On" comes from the drives view's own map (/api/storage/map). Auto backups:
// one switch and cap per drive; the server fills each in order behind, and what fits nowhere is one warning line here
// that opens the list.
'use strict';
(() => {
  const st = {
    data: /** @type {any} */ (null), map: /** @type {any} */ (null), tab: 'drives', timer: 0, mapAt: 0, drawn: '',
    /** The backup drive whose window is open, and what is ticked in it ("chat:<id>"). */
    open: '', box: /** @type {HTMLDialogElement | null} */ (null), ticks: /** @type {Set<string>} */ (new Set()), boxDrawn: '',
    /** The list behind Auto backups' warning line is open. */
    leftOpen: false,
    /** The last Scan for models of a drive (`id`): running, its answer, and its words. */
    scan: /** @type {{ id: string, busy: boolean, data: any, said: string } | null} */ (null),
    /** The page of the history shown (0: the newest 10). */
    hpage: 0,
    /** The first reading running (quickFirst): asked once while it runs. */
    first: /** @type {Promise<void> | null} */ (null),
  };
  const GIB = 2 ** 30;
  const size = n => (n >= 2 ** 40 ? `${(n / 2 ** 40).toFixed(1).replace(/\.0$/, '')} TB` : n >= GIB ? `${(n / GIB).toFixed(1).replace(/\.0$/, '')} GB` : n > 0 ? `${Math.max(1, Math.round(n / 2 ** 20))} MB` : '0 GB');
  const say = t => { $('#bk-said').textContent = t || ''; };
  const shown = () => (st.tab === 'backups' && !!$('#modelstore-page') && $('#modelstore-page').offsetParent !== null) || !!st.box?.open;
  const idOf = m => `${m.kind}:${m.id}`;
  /** The same model on two PCs: its kind and file name (as the drives view matches them). */
  const keyOf = m => `${m.kind}:${String(m.id).replace(/\\/g, '/').split('/').pop()?.toLowerCase()}`;
  /** The same file wherever it is: name (any case) and size. */
  const onceKey = m => `${String(m.name).toLowerCase()}|${m.bytes}`;
  const sum = list => [...new Map(list.map(m => [onceKey(m), m])).values()].reduce((n, m) => n + m.bytes, 0);
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const pcShown = p => (p.here ? app.pcLabel?.('here') : app.pcShown?.(p.id, p.name)) ?? p.name;

  // ---- What is known about a model ----

  /** Every PC and drive with a copy: [{ pc, drive, m }]. */
  const copiesOf = m => (st.map?.pcs ?? []).flatMap(p => p.drives.flatMap(x => x.models.filter(y => keyOf(y) === keyOf(m)).map(y => ({ pc: p, drive: x, m: y }))));
  const onWords = m => {
    if (!st.map) return 'looking…';
    const by = new Map();
    for (const c of copiesOf(m).filter(c => !brokenCopy(c, m))) by.set(pcShown(c.pc), [...(by.get(pcShown(c.pc)) ?? []), c.drive.drive]);
    return [...by].map(([name, drives]) => `${name} ${drives.join(' ')}`).join(', ') || 'This PC';
  };
  /**
   * A copy the drives map shows on a backup drive whose backup of this model is not whole now (a file missing or
   * damaged): not counted as a copy there. The map is read every 30 seconds; the backups list says it at once.
   */
  const brokenCopy = (c, m) => allDrives().some(d => d.plugged && (d.pc ? d.pc === c.pc.id : !!c.pc.here) && String(d.letter ?? '').toUpperCase() === String(c.drive.drive ?? '').toUpperCase() && (d.missing ?? []).some(v => v.name === m.name));
  /** 'Hugging Face', 'torrent' or 'nowhere'. */
  const getAgain = m => (/^Hugging Face/.test(m.source ?? '') ? 'Hugging Face' : /^torrent/.test(m.source ?? '') || copiesOf(m).some(c => c.m.seeding) ? 'torrent' : 'nowhere');
  /** Every backup drive: this PC's, then each linked PC's (with `pc`, its id, and `pcName`). */
  const allDrives = () => [...(st.data?.drives ?? []), ...(st.data?.linked ?? []).flatMap(p => p.drives.map(x => ({ ...x, pc: p.id, pcName: p.name })))];
  /** The PC a drive is on, for what is sent to the server ('' for this PC). */
  const pcOf = x => x.pc ?? '';
  /** The backup drives that hold this model. */
  const heldBy = m => allDrives().filter(d => d.list.some(e => e.kind === m.kind && onceKey(e) === onceKey(m)));
  /** No backup, cannot be got again, and no second copy on any PC. */
  const atRisk = m => !heldBy(m).length && getAgain(m) === 'nowhere' && copiesOf(m).length < 2;

  // ---- Reading ----

  async function load() {
    clearTimeout(st.timer);
    // The drives view's map asks every linked PC: read less often, and never waited for.
    if (Date.now() - st.mapAt > 30_000) {
      st.mapAt = Date.now();
      api('/api/storage/map').then(m => { st.map = m; draw(); }, () => { st.mapAt = 0; });
    }
    // Nothing to show yet: drawn at once from what is quick, each drive filled in as it is read.
    if (!st.data) await (st.first ??= quickFirst().finally(() => { st.first = null; }));
    try {
      const was = st.data?.copy?.state;
      st.data = await api('/api/backups');
      // The copying has ended: what was said when it was asked for ("waiting to be backed up") is old now.
      if (was === 'moving' && st.data.copy.state !== 'moving') {
        say('');
        boxSay('');
      }
    } catch (e) {
      say(e.message);
    }
    draw();
    again();
  }

  /**
   * The first look at the tab: the PCs, their drives and the backup drives as last read come at once (?quick=1), with
   * "Loading list…" against each backup drive; then each of this PC's backup drives is asked for on its own, side by
   * side, so a fast drive shows while a slow hard disk is still being read. The whole view follows (load).
   */
  async function quickFirst() {
    if (!st.data) $('#bk-drives').replaceChildren(el('h3', { class: 'storage-h', text: 'Backup drives' }), el('p', { class: 'set-about', role: 'status', text: 'Reading the drives…' }));
    let q;
    try {
      q = await api('/api/backups?quick=1');
    } catch {
      return; // the whole view says why
    }
    if (st.data) return;
    st.data = q;
    draw();
    await Promise.all(q.drives.filter(x => x.reading && x.plugged).map(x => api(`/api/backups?drive=${encodeURIComponent(x.id)}`).then(r => {
      // The whole view came first: it is newer.
      if (!st.data?.quick || !r?.drive) return;
      st.data = { ...st.data, drives: st.data.drives.map(v => (v.id === r.drive.id ? r.drive : v)) };
      draw();
    }, () => undefined)));
  }

  /** "Loading list…" with a turning mark, against a drive whose list is not in yet. */
  const loadingList = () => el('span', { class: 'bk-loading' }, el('span', { class: 'ms-spin', 'aria-hidden': 'true' }), ' Loading list…');

  function again() {
    clearTimeout(st.timer);
    st.timer = window.setTimeout(() => { if (shown()) load(); }, st.data?.copy?.state === 'moving' ? 2000 : 15_000);
  }

  /** A change asked of the server: its answer is the new view. */
  async function change(path, body, tell = say) {
    try {
      const r = await api(path, body);
      st.data = r;
      if (r.said) tell(r.said);
      draw();
      again();
      return r;
    } catch (e) {
      tell(e.message);
      return null;
    }
  }

  // ---- The page ----

  function draw() {
    if (!st.data) return;
    drawPage();
    drawBox();
  }

  function drawPage() {
    const d = st.data;
    const sig = JSON.stringify([d.drives, d.canAdd, d.copy, d.linked, d.auto, st.leftOpen, d.history, st.hpage, (st.map?.pcs ?? []).map(p => [p.id, p.ok, p.why, pcShown(p), p.drives.map(x => [x.drive, x.total, x.free])])]);
    if (sig === st.drawn) return;
    st.drawn = sig;
    const focus = /** @type {HTMLElement | null} */ (document.activeElement)?.dataset?.bk;
    $('#bk-drives').replaceChildren(
      el('h3', { class: 'storage-h', text: 'Backup drives' }),
      allDrives().length ? el('div', { class: 'bk-list' }, ...allDrives().map(driveRow)) : el('p', { class: 'set-about', text: 'No backup drive yet. Pick a drive under Back up to.' }),
      ...autoWarning(d.auto),
      ...(allDrives().length ? [el('p', {}, el('button', { class: 'btn quiet', type: 'button', 'data-bk': 'text-all', onclick: () => textFile('all', say) }, 'Generate text file (all backup drives)'))] : []));
    $('#bk-copy').replaceChildren(...copyLines(say), ...allDrives().filter(x => x.pc && copyOf(x)?.state === 'moving' && !(d.copy.state === 'moving' && d.copy.drive === x.id)).flatMap(x => copyLines(say, x)));
    $('#bk-to').replaceChildren(el('h3', { class: 'storage-h', text: 'Back up to' }), kindKey(), el('ul', { class: 'bk-pcs' }, ...pcCards()));
    $('#bk-history')?.replaceChildren(...historyPart(d.history ?? []));
    if (focus) /** @type {HTMLElement | null} */ ($('#ms-view-backups').querySelector(`[data-bk="${CSS.escape(focus)}"]`))?.focus();
  }

  /** How a backup was started, in words (src/backups.ts howWords). */
  const HOW = { auto: 'Auto backups', download: 'New download', scan: 'Scan for models', hand: 'By hand', sent: 'Sent by a linked PC' };
  const when = iso => { const t = new Date(iso); const p = n => String(n).padStart(2, '0'); return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())} ${p(t.getHours())}:${p(t.getMinutes())}`; };

  /**
   * The history at the bottom of the page: the last 100 backups made on this PC's drives, newest first, 10 a page, so
   * what Auto backups and new downloads did can be seen.
   */
  function historyPart(list) {
    const head = el('h3', { class: 'storage-h', text: 'Backup history' });
    if (!list.length) return [head, el('p', { class: 'set-about', text: 'No backups made on this PC\'s drives yet. The last 100 are listed here.' })];
    const pages = Math.ceil(list.length / 10);
    st.hpage = Math.max(0, Math.min(st.hpage, pages - 1));
    const rows = list.slice(st.hpage * 10, st.hpage * 10 + 10).map(h => el('tr', {},
      el('td', { text: when(h.at) }),
      el('td', { text: h.name }),
      el('td', { text: size(h.bytes) }),
      el('td', { text: `${h.drive} (${h.letter})` }),
      el('td', { text: h.inPlace ? 'locked where it was' : 'copied' }),
      el('td', { text: `${HOW[h.how] ?? 'By hand'}${h.how !== 'sent' && h.from && h.from !== st.data.pc ? `, from ${h.from}` : h.how === 'sent' && h.from ? ` (${h.from})` : ''}` })));
    const turn = by => { st.hpage += by; st.drawn = ''; draw(); };
    return [head,
      el('table', { class: 'bk-hist' },
        el('thead', {}, el('tr', {}, ...['When', 'Model', 'Size', 'Drive', 'Backup', 'How'].map(t => el('th', { scope: 'col', text: t })))),
        el('tbody', {}, ...rows)),
      el('p', { class: 'bk-hist-pages' },
        el('button', { class: 'btn quiet', type: 'button', 'data-bk': 'hist-newer', disabled: st.hpage === 0, onclick: () => turn(-1) }, 'Newer'),
        el('span', { text: ` Page ${st.hpage + 1} of ${pages} (${list.length} backup${list.length === 1 ? '' : 's'}) ` }),
        el('button', { class: 'btn quiet', type: 'button', 'data-bk': 'hist-older', disabled: st.hpage >= pages - 1, onclick: () => turn(1) }, 'Older'))];
  }

  /** Auto backups' one warning line ("14 models (1.9 TB) have no backup"): pressed, the list under it. */
  function autoWarning(a) {
    if (!a?.on || (!a.line && !a.said)) return [];
    const out = [];
    if (a.line) {
      out.push(el('p', { class: 'ms-use yellow' }, el('span', { class: 'ms-dot yellow', 'aria-hidden': 'true' }),
        el('button', { class: 'btn quiet', type: 'button', 'aria-expanded': String(st.leftOpen), 'data-bk': 'auto-left', title: 'They do not fit on the backup drives with Auto on (their room, less the 5 GB kept, and their caps)', onclick: () => { st.leftOpen = !st.leftOpen; st.drawn = ''; draw(); } }, a.line)));
      if (st.leftOpen) out.push(el('ul', { class: 'bk-left' }, ...a.left.map(m => el('li', { text: `${m.name} (${size(m.bytes)}), ${/^(Hugging Face|torrent)/.test(m.source) ? 'can be downloaded again' : 'cannot be downloaded again'}` }))));
    }
    if (a.said) out.push(el('p', { class: 'set-about', text: `Auto backups last time: ${a.said}` }));
    return out;
  }

  /** " · 1 damaged · 2 with a file missing" for a drive's card ('' when every backup is whole). */
  function brokenText(x) {
    const bad = x.missing.filter(v => damagedOf(v).length).length;
    const gone = x.missing.length - bad;
    return `${bad ? ` · ${bad} damaged` : ''}${gone ? ` · ${gone} with a file missing` : ''}`;
  }

  /** The whole size of the models a drive lists, and what of it was copied when some were locked where they already were. */
  function heldSize(x) {
    if (typeof x.held !== 'number') return size(x.used);
    const copied = x.list.filter(e => !e.inPlace).reduce((n, e) => n + e.bytes, 0);
    return copied < x.held ? `${size(x.held)} (${size(copied)} copied, the rest locked where it was)` : size(x.held);
  }

  function driveRow(x) {
    const room = x.total ? `${x.letter} ${size(x.total)}, ${size(x.total - x.free)} used` : x.letter;
    return el('div', { class: `bk-drive${x.plugged ? '' : ' off'}` },
      el('b', { text: x.pc ? `${x.name} (${pcShown({ id: x.pc, name: x.pcName })})` : x.name }),
      el('span', { text: x.plugged ? room : `${room} · ${x.said}` }),
      x.reading ? el('span', { class: 'bk-drive-held' }, loadingList()) : el('span', { class: 'bk-drive-held', text: `${plural(x.count, 'model')}${x.count ? `, ${heldSize(x)}` : ''}${brokenText(x)}` }),
      // The disk it was made on, so the right drive is known by more than a letter (src/diskid.ts).
      x.disk && (x.disk.model || x.disk.serial) ? el('span', { class: 'set-about', text: [x.disk.model, x.disk.serial ? `serial ${x.disk.serial}` : ''].filter(Boolean).join(', ') }) : null,
      el('span', { class: 'set-about', text: x.auto ? 'Auto backups on' : 'Auto backups off' }),
      el('button', { class: 'btn', type: 'button', 'data-bk': `open-${x.id}`, 'aria-label': `Open ${x.name}`, onclick: () => openDrive(x.id) }, 'Open'));
  }

  /** This PC first, then each linked PC: the same card as the left side of Home, with its drives under it. */
  function pcCards() {
    const d = st.data;
    const hw = app.status?.hardware;
    const mine = [...d.drives.filter(x => x.plugged).map(x => ({ drive: x.letter, total: x.total, free: x.free, kind: x.kind, backup: x })), ...d.canAdd.map(x => ({ ...x, backup: null }))].sort((a, b) => a.drive.localeCompare(b.drive));
    const here = card('pc:mine', app.pcLabel?.('here') ?? d.pc, hw ? memWords(hw.ram.total, hw.gpu && !hw.gpu.shared ? hw.gpu.total : 0) : 'This PC', 'available', 'This PC',
      mine.map(x => el('button', {
        class: `bk-pick${x.backup ? ' on' : ''}`, type: 'button', 'data-bk': `pick-${x.drive}`,
        title: x.backup ? `Open the backup drive ${x.backup.name}` : `Make ${x.drive} a backup drive`,
        onclick: () => (x.backup ? openDrive(x.backup.id) : addDrive(x)),
      }, driveWords(x), x.backup ? el('span', { class: 'bk-is', text: `Backup drive: ${x.backup.name}` }) : null, x.backup?.reading ? loadingList() : null)));
    const others = (d.linked ?? []).map(p => {
      const mem = homeUi.pcMem?.[p.id];
      const pc = { id: p.id, name: p.name };
      const backups = p.drives.filter(x => x.plugged);
      const list = [...backups.map(x => ({ drive: x.letter, total: x.total, free: x.free, backup: { ...x, pc: p.id, pcName: p.name } })), ...p.canAdd.map(x => ({ ...x, backup: null }))].sort((a, b) => a.drive.localeCompare(b.drive));
      // A USB node says so: it runs from its stick and has none of that PC's drives (the note under it, folded).
      const memSaid = mem ? memWords(mem.ram, mem.vram) : 'Linked PC';
      return card(`pc:${p.id}`, pcShown(pc), p.ok ? (p.usb ? `USB node · ${memSaid}` : memSaid) : 'Not answering now', p.ok ? 'available' : 'offline', p.why.replace(/\.$/, '') || 'Linked PC',
        list.map(x => el('button', {
          class: `bk-pick${x.backup ? ' on' : ''}`, type: 'button', 'data-bk': `pick-${p.id}-${x.drive}`, disabled: !!p.why,
          title: p.why || (x.backup ? `Open the backup drive ${x.backup.name}` : `Make ${x.drive} on ${pcShown(pc)} a backup drive`),
          onclick: () => (x.backup ? openDrive(x.backup.id) : addDrive({ ...x, pc: p.id, pcName: pcShown(pc) })),
        }, driveWords(x), x.backup ? el('span', { class: 'bk-is', text: `Backup drive: ${x.backup.name}` }) : null)), p.why.replace(/\.$/, ''), p.usb === true);
    });
    return [here, ...others];
  }

  /** Each kind of drive, in words as well as its colour mark (the same marks as Model storage's drive lights). */
  const KIND_WORDS = { nvme: 'NVMe SSD', ssd: 'SSD', hdd: 'hard disk' };
  const kindMark = k => (KIND_WORDS[k] ? el('span', { class: `ms-speed ms-speed-${k}`, text: KIND_WORDS[k] }) : null);
  const kindKey = () => el('p', { class: 'set-about bk-key', role: 'note', 'aria-label': 'Colour key for drives' }, 'Drives: ', kindMark('nvme'), kindMark('ssd'), kindMark('hdd'), '. A drive with no mark has not said its kind.');
  const driveWords = x => el('span', { class: 'bk-pick-room' }, `${x.drive} ${size(x.total)}, ${size(x.free)} free`, kindMark(x.kind));

  /** The physical disk under a drive, in words: "WDC WD40EFZZ-68CPAN0, hard disk on SATA, serial WD-…, volume serial 1A2B-3C4D". */
  function diskSaid(disk) {
    if (!disk || (!disk.model && !disk.serial)) return '';
    const kind = disk.media === 'SSD' ? 'SSD' : disk.media === 'HDD' ? 'hard disk' : 'disk';
    const bus = disk.bus && !/^(unknown|0)$/i.test(disk.bus) ? ` on ${disk.bus}` : '';
    const vol = disk.vol ? `volume serial ${disk.vol.slice(0, 4)}-${disk.vol.slice(4)}` : '';
    return [disk.model || 'A disk', `${kind}${bus}`, disk.serial ? `serial ${disk.serial}` : 'no serial given', vol].filter(Boolean).join(', ');
  }

  function card(key, name, sub, activity, stateText, picks, note = '', usb = false) {
    const row = staffRow({ key, name, avatar: 'PC', sub, state: activity === 'offline' ? 'off' : 'on', stateText, activity, title: stateText, onClick: () => app.openPc?.(key === 'pc:mine' ? 'here' : key.slice(3)), mutable: false });
    // A USB node has no drives to offer: said in a note that opens, not as an empty list.
    const none = usb
      ? el('details', { class: 'bk-usb' }, el('summary', { text: 'USB node: no drives to show' }),
        el('p', { class: 'set-about', text: 'A USB node runs from its USB stick. It has no access to any of the drives inside that PC, so none of them can be a backup drive, and backups are never kept on the stick itself.' }))
      : el('span', { class: 'set-about', text: 'No drives to show' });
    return el('li', { class: `bk-pc${note ? ' later' : ''}` }, ...row.childNodes,
      el('div', { class: 'bk-picks' }, ...(picks.length ? picks : [none])),
      note ? el('p', { class: 'set-about bk-note', text: `${note}.` }) : null);
  }

  /**
   * What is being copied to drive `x` now: this PC's copy (one sent from here) or the copy its own PC runs (as its hello
   * says), with how many wait for it; null when nothing is.
   */
  function copyOf(x) {
    const c = st.data.copy;
    const waiting = c.queue.filter(q => q.drive === x.id).length + (x.copy?.waiting?.length ?? 0);
    if (c.state === 'moving' && c.drive === x.id) return { ...c, waiting };
    if (x.copy?.state === 'moving') return { state: 'moving', now: x.copy.now, got: x.copy.got, bytes: x.copy.bytes, to: `${x.name}${x.pcName ? ` on ${pcShown({ id: x.pc, name: x.pcName })}` : ''}`, said: '', waiting, pc: x.pc, there: true };
    return null;
  }

  /** "<model> is backed up on <drive>." said of a backup that is not whole now: old news, so not shown. */
  const saidStale = said => {
    const got = /^(.+) is backed up on /.exec(said);
    return !!got && allDrives().some(d => (d.missing ?? []).some(v => v.name === got[1]));
  };

  /** The copy queue: how far the one running is, how many wait, and Stop; else how the last one ended. `x`: a linked PC's drive, its own copy. */
  function copyLines(tell, x) {
    const c = x ? copyOf(x) ?? { state: 'idle', said: x.copy?.said ?? '', queue: [] } : { ...st.data.copy, waiting: st.data.copy.queue.length };
    if (c.state !== 'moving') return c.said && !saidStale(c.said) ? [el('p', { class: 'set-about', text: c.said })] : [];
    const part = c.bytes ? Math.min(1, c.got / c.bytes) : 0;
    const fill = el('span');
    fill.style.width = `${Math.round(part * 100)}%`;
    return [el('div', { class: 'bk-going' },
      el('span', { class: 'ms-spin', 'aria-hidden': 'true' }),
      el('span', { text: `Backing up ${c.now || 'a model'}${c.to ? ` to ${c.to}` : ''}: ${Math.floor(part * 100)}%${c.bytes ? ` of ${size(c.bytes)}` : ''}${c.waiting ? ` · ${c.waiting} waiting` : ''}` }),
      el('button', { class: 'btn quiet', type: 'button', 'data-bk': `stop${c.there ? `-${c.pc}` : ''}`, onclick: () => change('/api/backups/stop', c.there ? { pc: c.pc } : {}, tell) }, 'Stop'),
      el('div', { class: 'storage-bar bk-going-bar' }, fill))];
  }

  // ---- Making a drive a backup drive ----

  function addDrive(x) {
    const name = /** @type {HTMLInputElement} */ (el('input', { type: 'text', maxlength: '60', value: x.label && !/^(new volume|local disk)$/i.test(x.label) ? x.label : 'Archive', 'aria-label': 'Name of the backup drive' }));
    const said = el('p', { class: 'set-said', role: 'status' });
    const go = /** @type {HTMLButtonElement} */ (el('button', { class: 'btn primary', type: 'submit' }, 'Make it a backup drive'));
    const box = /** @type {HTMLDialogElement} */ (el('dialog', { class: 'small-dlg bk-add', 'aria-labelledby': 'bk-add-title' }));
    const form = el('form', {
      onsubmit: async e => {
        e.preventDefault();
        go.disabled = true;
        said.textContent = 'Setting it up…';
        const r = await change('/api/backups/drive', { do: 'add', drive: x.drive, name: name.value.trim(), ...(x.pc ? { pc: x.pc } : {}) }, t => { said.textContent = t; say(t); });
        go.disabled = false;
        if (!r) return;
        box.close();
        const made = allDrives().find(v => v.letter === x.drive && v.plugged && pcOf(v) === (x.pc ?? ''));
        if (made) openDrive(made.id);
        // Adding a drive scans it: what a backup there would copy, said before anything starts.
        if (made && !made.pc) runScan(made);
      },
    },
    // Which drive this is, by more than its letter: its name, format and kind, then the physical disk (src/diskid.ts).
    el('p', { text: `${x.pcName ? `${x.pcName}, ` : ''}${x.drive}${x.label ? ` "${x.label}"` : ''}${x.fs ? `, ${x.fs}` : ''}, ${size(x.total)}, ${size(x.free)} free${KIND_WORDS[x.kind] ? `, ${KIND_WORDS[x.kind]}` : ''}.` }),
    el('p', { class: 'bk-disk', text: diskSaid(x.disk) ? `Disk: ${diskSaid(x.disk)}.` : x.pc ? 'That PC does not say which disk this is (its TOMLIN is older, or Windows did not say).' : 'Windows did not say which disk this is.' }),
    el('p', { class: 'set-about', text: 'Model backups go in its TOMLIN\\models folder, beside its models. A model already there is not copied again, and one elsewhere on the same disk is skipped. Backups on it are locked: they can be copied, but not deleted or moved off while it is a backup drive.' }),
    el('label', { class: 'bk-name' }, 'Name it', name),
    said,
    el('div', { class: 'team-actions' }, go, el('button', { class: 'btn', type: 'button', onclick: () => box.close() }, 'Cancel')));
    box.append(el('div', { class: 'dlg-top' }, el('h2', { id: 'bk-add-title', text: `Back up to ${x.drive}${x.pcName ? ` on ${x.pcName}` : ''}` }), el('button', { class: 'btn quiet dlg-x', type: 'button', title: 'Close', 'aria-label': 'Close', onclick: () => box.close() }, '✕')), form);
    box.addEventListener('close', () => box.remove());
    document.body.append(box);
    box.showModal();
    name.select();
  }

  // ---- A backup drive's window ----

  function openDrive(id) {
    st.box?.close();
    st.open = id;
    st.ticks = new Set();
    st.boxDrawn = '';
    const box = /** @type {HTMLDialogElement} */ (el('dialog', { class: 'bk-dlg', 'aria-labelledby': 'bk-dlg-title' },
      el('div', { class: 'bk-top' }, el('h2', { id: 'bk-dlg-title' }), el('button', { class: 'btn quiet dlg-x', type: 'button', title: 'Close', 'aria-label': 'Close', onclick: () => box.close() }, '✕')),
      el('div', { class: 'bk-body' }),
      el('div', { class: 'bk-foot' }, el('div', { class: 'bk-fit' }), el('p', { class: 'set-said bk-dlg-said', role: 'status' }))));
    box.addEventListener('close', () => {
      box.remove();
      if (st.box === box) st.box = null;
    });
    st.box = box;
    document.body.append(box);
    box.showModal();
    draw();
  }

  const boxSay = t => {
    const p = st.box?.querySelector('.bk-dlg-said');
    if (p) p.textContent = t || '';
  };

  /** The drive's room for more: free less the 5 GB kept, less what is waiting or being copied to it. */
  function roomLeft(x) {
    const c = st.data.copy;
    const names = [...c.queue.filter(q => q.drive === x.id).map(q => q.name), ...(x.copy?.waiting ?? [])];
    const waiting = names.map(n => st.data.models.find(m => m.name === n)).filter(Boolean);
    const now = copyOf(x);
    const going = now ? Math.max(0, now.bytes - now.got) : 0;
    return Math.max(0, (x.room ?? 0) - sum(waiting) - going);
  }
  const waitingOn = (x, m) => st.data.copy.queue.some(q => q.drive === x.id && q.name === m.name) || (x.copy?.waiting ?? []).includes(m.name);
  const onDrive = (x, m) => x.list.some(e => e.kind === m.kind && onceKey(e) === onceKey(m)) && !x.missing.some(v => v.name === m.name);
  /** Can be ticked for this drive: not on it whole, and not waiting for it already. */
  /**
   * A backup of this model on the drive with a file missing or at another size there: backing it up again never fills it
   * in or writes over it (on this PC's drives and a linked PC's alike), so it is not offered; the page says why and to
   * delete that backup first.
   */
  const brokenOn = (x, m) => x.missing.find(v => v.name === m.name) ?? null;
  /** A file there but not the one backed up (another size, or its SHA-256 no longer matching): never written over. */
  const damagedOf = gone => [...new Set([...(gone.differ ?? []), ...(gone.changed ?? [])])];
  /** A SHA-256 written down for each missing file of that backup: only then can the server prove a file put back is this model's. */
  const summed = (x, gone) => { const e = x.list.find(v => v.name === gone.name); return !!e && gone.files.every(n => (e.files ?? []).some(f => String(f.rel).split('/').pop() === n && /^[0-9a-f]{64}$/i.test(f.sha256 ?? ''))); };
  const brokenWords = (gone, x) => `A file in that backup ${gone.changed?.length ? 'changed since it was backed up' : gone.differ?.length ? 'differs' : 'is missing'}${x && !x.pc && !damagedOf(gone).length && !summed(x, gone) ? ' and no SHA-256 was written down for it, so a file put back could not be proved to be this model' : ''}: delete that backup first to back it up again`;
  // A backup on this PC's drive with a file simply missing may be made again (the server puts the file back when its
  // SHA-256 shows it is this model, else says why). One with a damaged file, one with no SHA-256 written down for the
  // missing file (nothing to prove it by), or one on a linked PC's drive (a send never fills one in), is not offered.
  const unfit = (x, m) => !!brokenOn(x, m) && (damagedOf(brokenOn(x, m)).length > 0 || !!x.pc || !summed(x, brokenOn(x, m)));
  const canTick = (x, m) => !onDrive(x, m) && !waitingOn(x, m) && !unfit(x, m);
  const ticked = x => st.data.models.filter(m => st.ticks.has(idOf(m)) && canTick(x, m));

  /** This PC's models under the model each is a quant of. */
  function groups() {
    const left = [...st.data.models];
    const out = st.data.groups.map(g => {
      const quants = [];
      for (const name of g.quants) {
        const i = left.findIndex(m => m.name === name);
        if (i >= 0) quants.push(...left.splice(i, 1));
      }
      return { model: g.model, quants };
    }).filter(g => g.quants.length);
    return [...out, ...left.map(m => ({ model: m.name, quants: [m] }))];
  }

  /**
   * One quant of each model: the one staff use, else the largest that fits the room left. Models staff use go first; a
   * model with a quant on the drive (or waiting for it) already is left alone.
   */
  function onePerModel(x) {
    const all = groups();
    const staffOf = g => g.quants.find(m => m.staff.length);
    let left = roomLeft(x);
    const out = [];
    for (const g of [...all.filter(staffOf), ...all.filter(v => !staffOf(v))]) {
      if (g.quants.some(m => !canTick(x, m))) continue;
      const s = staffOf(g);
      const pick = s && s.bytes <= left ? s : [...g.quants].sort((a, b) => b.bytes - a.bytes).find(m => m.bytes <= left);
      if (!pick) continue;
      out.push(pick);
      left -= pick.bytes;
    }
    return out;
  }

  function fastSelect(x, models, none) {
    st.ticks = new Set(models.map(idOf));
    boxSay(models.length || !none ? '' : none);
    drawBox();
  }

  function drawBox() {
    const box = st.box;
    if (!box?.open || !st.data) return;
    const x = allDrives().find(v => v.id === st.open);
    if (!x) return box.close();
    const on = x.pc ? ` on ${pcShown({ id: x.pc, name: x.pcName })}` : '';
    /** @type {HTMLElement} */ (box.querySelector('h2')).textContent = x.plugged ? `${x.name} (${x.letter}${on})` : `${x.name} (not plugged in${on})`;
    const body = /** @type {HTMLElement} */ (box.querySelector('.bk-body'));
    // A linked PC's copy moving on (x.copy.got) is left out: its line is drawn by drawFit below, the rest stays put.
    const still = x.copy ? { ...x, copy: { ...x.copy, got: 0 } } : x;
    const sig = JSON.stringify([still, st.data.models, st.data.groups, st.data.copy.queue, st.data.copy.state, st.data.runners, !!st.map, st.mapAt]);
    // Drawn again only when something changed, and not under a number being typed.
    if (sig !== st.boxDrawn && !(document.activeElement instanceof HTMLInputElement && document.activeElement.type === 'number')) {
      st.boxDrawn = sig;
      const top = body.scrollTop;
      body.replaceChildren(...(x.reading ? [el('p', { class: 'set-about', role: 'status' }, loadingList())] : []), roomPart(x), ...(x.plugged && !x.pc ? [scanPart(x)] : []), autoPart(x), ...(x.pc ? [] : [downloadsPart(x), runnersPart(x)]), ...(x.plugged ? [pickPart(x)] : []), heldPart(x), endPart(x));
      body.scrollTop = top;
    }
    drawFit(x);
  }

  /**
   * Scan for models (this PC's own backup drives): what a backup to it would do now, worked out as Auto backups do it
   * (models not backed up anywhere yet that fit, those in its models folder listed in place, those elsewhere on its disk
   * skipped), then Start backup. Run by itself once, right after a drive is made a backup drive.
   */
  async function runScan(x) {
    st.scan = { id: x.id, busy: true, data: null, said: '' };
    st.boxDrawn = '';
    drawBox();
    try {
      const r = await api('/api/backups/drive', { do: 'scan', id: x.id });
      st.scan = { id: x.id, busy: false, data: r.scan, said: r.said };
    } catch (e) {
      st.scan = { id: x.id, busy: false, data: null, said: e.message };
    }
    st.boxDrawn = '';
    drawBox();
  }

  function scanPart(x) {
    const s = st.scan?.id === x.id ? st.scan : null;
    const scan = el('button', { class: 'btn', type: 'button', 'data-bk': 'scan', disabled: !!s?.busy, onclick: () => runScan(x) }, s?.data ? 'Scan again' : 'Scan for models');
    if (!s) return el('div', { class: 'bk-scan' }, scan);
    if (s.busy) return el('div', { class: 'bk-scan' }, el('p', { class: 'bk-going' }, el('span', { class: 'ms-spin', 'aria-hidden': 'true' }), 'Scanning for models…'));
    const d = s.data;
    const go = d ? [...d.inPlace, ...(d.sides ?? []), ...d.copy] : [];
    const list = (title, items, words = m => `${m.name}, ${size(m.bytes)}`) => (items.length ? el('details', {}, el('summary', { text: `${title} (${items.length})` }), el('ul', {}, ...items.map(m => el('li', { text: words(m) })))) : null);
    return el('div', { class: 'bk-scan' },
      el('p', { text: s.said }),
      ...(d ? [
        list('To copy', d.copy),
        list('Already in its models folder, locked where they are', d.inPlace),
        list('Backed up already, side files to add', d.sides ?? []),
        renamedPart(x, d.renamed ?? []),
        list('Elsewhere on its own disk, skipped', d.sameDisk, m => `${m.name}, in ${m.where}`),
        list('Do not fit', d.left),
        list('Not tried again until the drive changes', d.held, m => m),
      ] : []),
      el('div', { class: 'team-actions' },
        go.length ? el('button', {
          class: 'btn primary', type: 'button', 'data-bk': 'scan-start',
          onclick: async () => {
            const r = await change('/api/backups/copy', { drive: x.id, via: 'scan', models: go.map(m => ({ kind: m.kind, id: m.id })) }, boxSay);
            if (r) st.scan = null;
            st.boxDrawn = '';
            drawBox();
          },
        }, `Start backup to ${d.name} (${d.letter})`) : null,
        scan));
  }

  /**
   * Files the scan found at the size of a backup's missing file (renamed, perhaps): not locked, each with Put its name
   * back, which renames it only when its SHA-256 is the one written down for that backup.
   */
  function renamedPart(x, items) {
    if (!items.length) return null;
    return el('div', {},
      el('p', { class: 'set-about', text: 'At the size of a backup\'s missing file (renamed, perhaps). Not locked. Put its name back checks its SHA-256 first, so a different file is never renamed.' }),
      el('ul', { class: 'bk-held bk-renamed' }, ...items.map(m => el('li', {},
        el('span', { text: `${m.name}, ${size(m.bytes)}: the missing file of ${m.of}?` }),
        el('button', {
          class: 'btn quiet', type: 'button', 'data-bk': `rename-${m.rel}`,
          onclick: async e => {
            e.target.disabled = true;
            boxSay('Checking its SHA-256…');
            const r = await change('/api/backups/drive', { do: 'rename', id: x.id, rel: m.rel, of: m.of }, boxSay);
            if (r) st.scan = null;
            st.boxDrawn = '';
            drawBox();
          },
        }, 'Put its name back')))));
  }

  function roomPart(x) {
    return el('p', { text: x.plugged ? `Room for backups: ${size(x.room)} (${size(x.free)} free of ${size(x.total)}, less the 5 GB kept for the system).` : `This drive is ${x.said}. Plug it in to back up to it. What it held then is listed below and still counts as backed up.` });
  }

  function autoPart(x) {
    const set = body => change('/api/backups/drive', { do: 'auto', id: x.id, ...(x.pc ? { pc: x.pc } : {}), ...body }, boxSay);
    const sw = (on, label) => el('button', { class: 'btn', type: 'button', 'aria-pressed': String(x.auto === on), 'data-bk': `auto-${label}`, onclick: () => { st.boxDrawn = ''; set({ auto: on }); } }, label);
    const cap = el('input', {
      type: 'number', min: '0', step: '1', class: 'bk-cap', value: x.cap ? String(Math.round(x.cap / GIB)) : '', placeholder: 'all', 'aria-label': 'Most Auto backups may fill, in GB',
      onchange: async e => {
        const gb = Number(e.target.value);
        e.target.blur();
        if (await set({ cap: gb > 0 ? Math.round(gb * GIB) : 0 })) boxSay(gb > 0 ? `Auto backups may fill up to ${size(gb * GIB)}.` : 'Auto backups may fill all its room.');
      },
    });
    return el('div', { class: 'bk-auto' },
      el('span', { text: 'Auto backups' }), el('span', { class: 'storage-seg' }, sw(true, 'On'), sw(false, 'Off')),
      el('label', {}, 'Fill up to ', cap, ' GB'),
      el('span', { class: 'set-about', text: 'On: while it is plugged in, TOMLIN fills it by itself, one model at a time: models that cannot be downloaded again and have no other copy first, then the ones staff use (one quant each), then the rest, most used first. Never into the 5 GB kept, never past the cap.' }));
  }

  /** New downloads (this PC's own drives): a model that finishes downloading here is backed up to it by itself. */
  function downloadsPart(x) {
    const sw = (on, label) => el('button', { class: 'btn', type: 'button', 'aria-pressed': String(x.downloads === on), 'data-bk': `downloads-${label}`, onclick: () => { st.boxDrawn = ''; change('/api/backups/drive', { do: 'auto', id: x.id, downloads: on }, boxSay); } }, label);
    return el('div', { class: 'bk-auto' },
      el('span', { text: 'New downloads' }), el('span', { class: 'storage-seg' }, sw(true, 'On'), sw(false, 'Off')),
      el('span', { class: 'set-about', text: 'On: a model that finishes downloading on this PC is backed up here by itself, when it has no backup yet and fits. One already in its models folder is locked where it is; one elsewhere on its disk is not copied.' }));
  }

  /**
   * Runners (this PC's own drives): this PC's runners (the llama.cpp and stable-diffusion builds, CUDA included) kept
   * on the drive too, in TOMLIN\runners, each file checked; what it holds, and Back up runners now.
   */
  function runnersPart(x) {
    const sw = (on, label) => el('button', { class: 'btn', type: 'button', 'aria-pressed': String(x.runners === on), 'data-bk': `runners-${label}`, onclick: () => { st.boxDrawn = ''; change('/api/backups/drive', { do: 'auto', id: x.id, runners: on }, boxSay); } }, label);
    const j = st.data.runners ?? { running: false, now: '', said: '', drive: '' };
    const held = x.runnersHeld;
    // What the last run to this drive said (x.runnersSaid), never another drive's; one running elsewhere is said as such.
    const said = x.runnersSaid ? ` ${x.runnersSaid}` : '';
    const line = j.running && j.drive === x.id ? `Backing up runners… ${j.now}`
      : j.running ? 'A runner backup to another drive runs now.'
        : !x.plugged ? 'Not plugged in: what it holds of the runners is read when it is plugged in again.'
          : held ? `${plural(held.count, 'runner')} here, ${size(held.bytes)}, last checked ${new Date(held.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}.${said}` : x.runnersSaid || 'No runners here yet.';
    return el('div', { class: 'bk-auto' },
      el('span', { text: 'Runners' }), el('span', { class: 'storage-seg' }, sw(true, 'On'), sw(false, 'Off')),
      x.plugged ? el('button', { class: 'btn quiet', type: 'button', 'data-bk': 'runners-now', disabled: !!j.running, onclick: () => { st.boxDrawn = ''; change('/api/backups/drive', { do: 'runners', id: x.id }, boxSay); } }, 'Back up runners now') : null,
      el('span', { class: 'set-about', text: `On: this PC's runners (the programs that run the models: CPU, Vulkan, CUDA and pictures) are kept here too, in TOMLIN\\runners, each file checked, and kept up to date every 30 minutes. The app itself and its data folder are not. ${line}` }));
  }

  function pickPart(x) {
    const free = st.data.models.filter(m => canTick(x, m));
    const fast = (label, title, models, none) => el('button', { class: 'btn quiet', type: 'button', title, onclick: () => fastSelect(x, models(), none) }, label);
    const rows = groups().flatMap(g => [
      el('tr', { class: 'bk-group' }, el('th', { colspan: '5', scope: 'colgroup', text: g.model })),
      ...g.quants.map(m => modelRow(x, m)),
    ]);
    return el('div', {},
      el('div', { class: 'bk-fast' }, el('span', { text: 'Select:' }),
        fast('At risk only', 'Models with no backup, no second copy, and nowhere to get them again', () => free.filter(atRisk), 'Nothing is at risk: every model has a backup, a second copy or somewhere to get it again.'),
        fast('One per model', 'One quant of each model: the one staff use, else the largest that fits', () => onePerModel(x), 'Nothing to add: each model has a quant here already, or none fits.'),
        fast('Used by staff', 'The models your staff are given', () => free.filter(m => m.staff.length), 'No model your staff use is left to add.'),
        fast('None', 'Untick everything', () => [], '')),
      rows.length ? el('table', { class: 'bk-table' },
        el('thead', {}, el('tr', {}, ...['Model', 'Size', 'On', 'Get again?', 'Backup'].map(t => el('th', { scope: 'col', text: t })))),
        el('tbody', {}, ...rows))
        : el('p', { class: 'set-about', text: 'No PC has models to back up.' }),
      el('p', { class: 'set-about', text: 'Models on every PC are listed once. Each is copied from the PC with the drive when it has it, else from this PC, else from a linked PC that lets its models be copied, and checked where it lands.' }));
  }

  function modelRow(x, m) {
    const here = onDrive(x, m);
    const waiting = waitingOn(x, m);
    const others = heldBy(m).filter(v => v.id !== x.id).map(v => v.name);
    const tick = el('input', {
      type: 'checkbox', checked: st.ticks.has(idOf(m)), 'aria-label': `Back up ${m.name}`, 'data-id': idOf(m),
      onchange: e => {
        if (e.target.checked) st.ticks.add(idOf(m));
        else st.ticks.delete(idOf(m));
        boxSay('');
        drawFit(x);
      },
    });
    const again = getAgain(m);
    return el('tr', { class: here ? 'bk-here' : '' },
      el('td', {}, el('span', { class: 'bk-quant', text: m.quant || m.name, title: m.name }), m.staff.length ? el('span', { class: 'set-about', text: `  used by ${m.staff.join(', ')}` }) : null),
      el('td', { class: 'bk-num', text: size(m.bytes) }),
      el('td', { text: onWords(m) }),
      el('td', { class: again === 'nowhere' ? 'bk-nowhere' : '', text: again }),
      el('td', {}, here ? el('span', { class: 'bk-done', text: 'on this drive' }) : waiting ? el('span', { text: 'waiting' }) : unfit(x, m) ? el('span', { class: 'bk-nowhere', text: brokenWords(brokenOn(x, m), x) }) : el('label', { class: 'bk-tick' }, tick, brokenOn(x, m) ? 'its backup here has a file missing: tick to put it back' : others.length ? `also on ${others.join(', ')}` : '')));
  }

  /** The fit bar and Back up selected, redrawn on every tick. */
  function drawFit(x) {
    const dlg = st.box;
    const box = dlg?.querySelector('.bk-fit');
    if (!dlg || !box) return;
    // The ticks follow what was drawn (a fast select, or one that is on the drive now).
    for (const t of /** @type {NodeListOf<HTMLInputElement>} */ (dlg.querySelectorAll('input[type="checkbox"][data-id]'))) t.checked = st.ticks.has(t.dataset.id ?? '');
    const picked = ticked(x);
    const bytes = sum(picked);
    const room = roomLeft(x);
    const over = bytes > room;
    const why = !x.plugged ? 'The drive is not plugged in.' : over ? `The models ticked need ${size(bytes)}, and there is room for ${size(room)}. Untick ${size(bytes - room)}.` : !picked.length ? 'Tick the models to back up.' : '';
    const fill = el('span');
    fill.style.width = `${room ? Math.min(100, (bytes / room) * 100) : bytes ? 100 : 0}%`;
    const go = el('button', {
      class: 'btn primary', type: 'button', disabled: !!why, title: why || null,
      onclick: async e => {
        e.target.disabled = true;
        const r = await change('/api/backups/copy', { drive: x.id, ...(x.pc ? { pc: x.pc } : {}), models: picked.map(m => ({ kind: m.kind, id: m.id })) }, boxSay);
        if (r) st.ticks = new Set();
        st.boxDrawn = '';
        drawBox();
      },
    }, `Back up selected (${size(bytes)})`);
    const focused = box.contains(document.activeElement);
    box.replaceChildren(
      ...(x.plugged ? [
        el('div', { class: `bk-bar${over ? ' over' : ''}`, role: 'img', 'aria-label': `${size(bytes)} ticked, room for ${size(room)}` }, fill),
        el('div', { class: 'bk-fit-line' }, el('span', { class: over ? 'bk-over' : '', text: over || !picked.length ? (why || '') : `${plural(picked.length, 'model')} ticked, ${size(bytes)} of ${size(room)}. ${size(room - bytes)} left after.` }), go),
      ] : []),
      // How the last copy ended is said only in the window of the drive it went to.
      ...(x.pc ? copyLines(boxSay, x) : st.data.copy.state === 'moving' || String(st.data.copy.to).startsWith(`${x.name} (`) ? copyLines(boxSay) : []));
    if (focused) /** @type {HTMLElement | null} */ (box.querySelector('button:not(:disabled)'))?.focus();
  }

  /**
   * A backup's files not there whole: the missing ones, then any there at another size, and what to do. A missing file
   * is put back only by this PC's own backup to its own drive, and only with a SHA-256 written down to prove it by; on a
   * linked PC's drive (a send never fills one in) or without that SHA-256, the backup is deleted first.
   */
  function goneWords(gone, x) {
    const changed = Array.isArray(gone.changed) ? gone.changed : [];
    const differ = (Array.isArray(gone.differ) ? gone.differ : []).filter(f => !changed.includes(f));
    const missing = gone.files.filter(f => !differ.includes(f) && !changed.includes(f));
    const parts = [
      missing.length ? `files missing: ${missing.join(', ')}` : '',
      differ.length ? `not the size written down: ${differ.join(', ')}` : '',
      changed.length ? `changed since it was backed up (its SHA-256 no longer matches): ${changed.join(', ')}` : '',
    ].filter(Boolean).join('; ');
    const what = differ.length || changed.length ? 'Delete that backup first to back it up again'
      : x.pc ? 'A backup sent from here never fills one in: delete that backup first to back it up again'
        : !summed(x, gone) ? 'No SHA-256 was written down for it, so a file put back could not be proved to be this model: delete that backup first to back it up again'
          : 'Back it up again to put the file back';
    return `${parts}. ${what}`;
  }

  /** What the drive holds already. */
  function heldPart(x) {
    const list = [...x.list].sort((a, b) => a.name.localeCompare(b.name));
    return el('div', {},
      el('h3', { class: 'storage-h', text: `Backed up on this drive (${list.length}${list.length ? `, ${heldSize(x)}` : ''})` }),
      list.length ? el('ul', { class: 'bk-held' }, ...list.map(e => {
        const gone = x.missing.find(v => v.name === e.name);
        // Written to since it was backed up: its SHA-256 is being read again (src/server/backups.ts sumCheck).
        const checking = !gone && (x.checking ?? []).some(v => v.name === e.name);
        return el('li', {}, el('span', { text: e.name }), el('span', { class: 'bk-num', text: size(e.bytes) }),
          el('span', { class: gone ? 'bk-nowhere' : 'set-about', text: gone ? goneWords(gone, x) : checking ? 'written to since it was backed up: checking its SHA-256…' : `from ${e.from || 'a PC'}, ${String(e.at ?? '').slice(0, 10)}` }));
      })) : x.damaged && (!x.pc || x.mend === true) ? mendPart(x) : el('p', { class: 'set-about', text: 'Nothing yet.' }),
      foundPart(x));
  }

  /** Files on the drive that no backup's line names (found when its list was mended): seen, and deleted only when asked. */
  function foundPart(x) {
    const found = Array.isArray(x.found) ? x.found : [];
    if (!found.length) return null;
    return el('div', {},
      el('h3', { class: 'storage-h', text: `Found on this drive (${found.length}, ${size(found.reduce((n, f) => n + f.bytes, 0))})` }),
      el('p', { class: 'set-about', text: 'Files no backup on this drive lists, found when its list was mended. One may be another PC\'s only backup. No backup writes over them; the same model backed up here takes its own file back.' }),
      el('ul', { class: 'bk-held' }, ...found.map(f => el('li', {}, el('span', { text: f.rel }), el('span', { class: 'bk-num', text: size(f.bytes) }),
        el('button', {
          class: 'btn quiet', type: 'button',
          onclick: async () => {
            if (!(await askPopup('Delete this file', `Delete ${f.rel} from ${x.name}? No backup on the drive lists it, so it may be another PC's only backup. It cannot be got back.`, 'Delete it', 'Keep it'))) return;
            await change('/api/backups/drive', { do: 'forget-found', id: x.id, rel: f.rel, ...(x.pc ? { pc: x.pc } : {}) }, boxSay);
            st.boxDrawn = '';
            drawBox();
          },
        }, 'Delete')))));
  }

  /** The drive's list is there but cannot be read: "Mend the list" puts back this PC's last copy of it. */
  function mendPart(x) {
    return el('div', {},
      el('p', { class: 'bk-nowhere', text: 'The list of backups on this drive cannot be read (it may be damaged). The backups on it are still there. Mend the list keeps the damaged file beside it and puts back the copy of the list this PC kept when it last read it.' }),
      mendButton(x, 'btn'));
  }

  /** Mend the list: a damaged list put back; on one that reads, files no line names are listed as found. */
  function mendButton(x, cls) {
    return el('button', {
      class: cls, type: 'button', title: 'Lists any file on the drive that no backup names under Found on this drive (and puts back a damaged list)',
      onclick: async e => {
        e.target.disabled = true;
        await change('/api/backups/drive', { do: 'mend', id: x.id, ...(x.pc ? { pc: x.pc } : {}) }, boxSay);
        st.boxDrawn = '';
        drawBox();
      },
    }, 'Mend the list');
  }

  function endPart(x) {
    return el('div', { class: 'bk-end' },
      el('button', { class: 'btn', type: 'button', onclick: () => textFile(x.id, boxSay, pcOf(x)) }, 'Generate text file (this drive)'),
      el('button', { class: 'btn quiet', type: 'button', onclick: () => textFile('all', boxSay) }, 'Generate text file (all backup drives)'),
      // A linked PC's drive only when its TOMLIN mends lists (an older one refuses it).
      x.plugged && !x.damaged && (!x.pc || x.mend === true) ? mendButton(x, 'btn quiet') : null,
      el('button', {
        class: 'btn quiet', type: 'button',
        onclick: async () => {
          if (!(await askPopup('Stop using this drive', `Stop using ${x.name} for backups? The backups on it stay there. Make it a backup drive again and they are listed again.`, 'Stop using it', 'Keep it'))) return;
          const r = await change('/api/backups/drive', { do: 'remove', id: x.id, ...(x.pc ? { pc: x.pc } : {}) }, boxSay);
          if (!r) return;
          st.box?.close();
          say(r.said);
        },
      }, 'Stop using this drive'));
  }

  /** The text file handed to the browser to save. */
  async function textFile(drive, tell, pc = '') {
    let res;
    try {
      res = await fetch(`/api/backups/text?drive=${encodeURIComponent(drive)}${pc ? `&pc=${encodeURIComponent(pc)}` : ''}`);
    } catch {
      return tell('TOMLIN is not answering, so the file was not made. Try again in a moment.');
    }
    if (!res.ok) return tell((await res.text().catch(() => '')) || `The file was not made: TOMLIN answered ${res.status}.`);
    const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'TOMLIN-backups.txt';
    const a = /** @type {HTMLAnchorElement} */ (el('a', { href: URL.createObjectURL(await res.blob()), download: name }));
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    tell(`Saved as "${name}".`);
  }

  // ---- The two tabs of Model storage ----

  function tab(which) {
    st.tab = which;
    $('#ms-view-drives').hidden = which !== 'drives';
    $('#ms-view-backups').hidden = which !== 'backups';
    $('#ms-tab-drives').setAttribute('aria-pressed', String(which === 'drives'));
    $('#ms-tab-backups').setAttribute('aria-pressed', String(which === 'backups'));
    if (which !== 'backups') return;
    say('');
    st.drawn = '';
    st.mapAt = 0;
    // Seen before: drawn at once as it was, then read again.
    draw();
    load();
  }
  app.modelStoreTab = tab;
  $('#ms-tab-drives').addEventListener('click', () => tab('drives'));
  $('#ms-tab-backups').addEventListener('click', () => tab('backups'));
  $('#bk-again').addEventListener('click', async () => {
    say('Looking…');
    st.mapAt = 0;
    try {
      await api('/api/backups?fresh=1');
      say('');
    } catch (e) {
      say(e.message);
    }
    load();
  });
})();
