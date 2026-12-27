// @ts-check
// Settings, Manage: one press each for the linked PCs as a whole. Update all (the same run as Network's Update all
// linked PCs, update.js updateAllLinked), Scan for hardware changes (this PC and every linked PC read their hardware again,
// src/jobrun/hwscan.ts), Add my new sticks (linking.js addMySticks), and Shut down all linked PCs (each asks its own PIN unless it holds this admin PC's key; this PC stays on).
// The work is done where it always was; this page only gathers it. Uses app.js's helpers (el, api, $, askHere, sayHere)
// and home.js's (updateAllLinked, powerOffWithPin, askHostPin, canTurnOff, refreshPcs).
'use strict';

{
  /** @typedef {{ pc: string; status: string; kind?: string; id?: string; state?: 'here' | 'on' | 'off'; seenAt?: string | null; oldCards?: { id: string; name: string; url: string }[]; moved?: string }} ResultRow */
  /**
   * A PC the hardware scan found on the network that is not linked here (addsticks.js newOnNetwork): how it is added, and
   * what became of it once Add now or Add all was pressed.
   * @typedef {{ f: any; way: 'stick' | 'install' | 'code'; result?: ResultRow; busy?: boolean }} FreshRow
   */
  // `failed`: why the linked PCs could not be read the last time ('' when they were): never taken as "none linked".
  /** @type {{ pcs: any[]; read: boolean; failed: string; offSaid: string; linuxSaid: string; linuxWait: any[]; results: { title: string; at: number; said?: string; rows: ResultRow[]; fresh?: FreshRow[] | null; freshSaid?: string; adding?: boolean } | null }} */
  const mg = { pcs: [], read: false, failed: '', offSaid: '', linuxSaid: '', linuxWait: [], results: null };

  /**
   * Asked before Add all, in a floating window over the page (so the focus is on it): what was found, one line a PC, the
   * one Add that adds them all (it has the focus), and Cancel. Cancel, Esc or closing it adds nothing; the focus goes back
   * where it was.
   * @param {{ text: string; items: string[]; yes: string; no: string }} a
   * @returns {Promise<boolean>}
   */
  const askList = a => new Promise(done => {
    const back = /** @type {HTMLElement | null} */ (document.activeElement);
    let answered = false;
    const end = ok => {
      if (answered) return;
      answered = true;
      if (dlg.open) dlg.close();
      dlg.remove();
      back?.focus?.();
      done(ok);
    };
    const go = el('button', { class: 'btn primary', type: 'button', text: a.yes, 'data-key': 'manage-add-these', onclick: () => end(true) });
    const dlg = el('dialog', { class: 'small-dlg ask-pop add-ask', 'aria-labelledby': 'add-ask-title' },
      el('div', { class: 'help-body' },
        // The X at the top right (lib/closex.js): the same as the no button.
        el('div', { class: 'dlg-top' }, el('h2', { id: 'add-ask-title', text: a.text }), closeX(() => end(false))),
        el('div', { class: 'add-ask-row' }, el('ul', { class: 'add-ask-list' }, ...a.items.map(t => el('li', { text: t }))), go),
        el('div', { class: 'team-actions' }, el('button', { class: 'btn', type: 'button', text: a.no, 'data-key': 'manage-add-cancel', onclick: () => end(false) }))));
    dlg.addEventListener('cancel', () => end(false));
    dlg.addEventListener('close', () => end(false));
    document.body.append(dlg);
    dlg.showModal();
    go.focus();
  });

  /** The page's names for addsticks.js, with its confirm (the floating window). */
  const pageFor = () => ({ api, $, app, refreshPcs, refreshOthers, ask: askList });

  /**
   * Under a PC just added: for each card of the other kind on the same box (kept until the owner says), that it looks like
   * the same PC, with Remove (asked first, then removed as Remove does: a card with staff on it asks what becomes of them)
   * and Keep both; then, folded under Details, what came over from a card it took over.
   * @param {ResultRow} x
   * @param {HTMLElement} box
   */
  const addedMore = (x, box) => [
    ...(x.oldCards ?? []).flatMap(c => [
      el('p', { class: 'manage-same', text: `It looks like the same PC as "${c.name}". If "${c.name}" no longer runs on this PC, remove it so the PC isn't listed twice in the left panel.` }),
      el('div', { class: 'team-actions' }, removeOld(x, c, box),
        el('button', { class: 'btn', type: 'button', 'data-key': `manage-keep-old:${c.id}`, text: 'Keep both', onclick: () => { x.oldCards = (x.oldCards ?? []).filter(y => y !== c); void load(); } }))]),
    x.moved ? el('details', { class: 'manage-more' }, el('summary', { text: 'Details' }), el('p', { class: 'hint', text: x.moved })) : null,
  ];
  const removeOld = (x, c, box) => el('button', { class: 'btn', type: 'button', 'data-key': `manage-remove-old:${c.id}`, text: `Remove "${c.name}"`,
    title: `Takes the old card "${c.name}" off this PC's list of linked PCs (asked first).`,
    onclick: async () => {
      if (!(await askHere(box, `Remove the old Windows card "${c.name}" (${String(c.url).replace(/^https?:\/\//, '')})? Do this only when Windows no longer runs on that PC: to link its Windows again you would need its setup code.`, 'Remove old Windows card', 'Keep it'))) return;
      let noted = '';
      try {
        const { hires } = await api('/api/remotes', { action: 'on-it', id: c.id });
        if (hires.length) {
          if (!(await app.removePc({ id: c.id, name: c.name, ok: false }, box))) return;
        } else {
          const said = await api('/api/remotes', { action: 'remove', id: c.id, forGood: true });
          // What became of its standing jobs there, said with the rest.
          noted = said?.note ? ` ${said.note}` : '';
          // Also under the top bar: the page is drawn again just after.
          if (said?.note) sayHere(barBox(), said.note);
        }
        x.oldCards = (x.oldCards ?? []).filter(y => y !== c);
        x.status = `${x.status} Removed "${c.name}".${noted}`;
      } catch (e) {
        sayHere(box, e.message);
        return;
      }
      await load();
    } });

  /** A linked PC not heard from for this long is listed under "Not seen for a week or more", with Disconnect. */
  const WEEK_MS = 7 * 24 * 60 * 60_000;
  /**
   * Which group a scan row goes in: connected, not connected, or not seen for a week or more. One with no last-seen time
   * (linked before TOMLIN kept it) is "not connected": it may have been on yesterday.
   */
  const groupOf = (/** @type {ResultRow} */ x, now = Date.now()) =>
    x.state !== 'off' ? 'on' : x.seenAt && now - Date.parse(x.seenAt) >= WEEK_MS ? 'gone' : 'off';
  // A tick (green) for a PC that answered, a cross (red) for one that did not.
  const stateMark = on => {
    const svg = mark(on ? 'M5 12.5l4.5 4.5L19 7.5' : 'M6.5 6.5l11 11M17.5 6.5l-11 11');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('stroke-width', '2.6');
    svg.setAttribute('class', on ? 'pc-mark pc-mark-on' : 'pc-mark pc-mark-off');
    svg.setAttribute('aria-hidden', 'true');
    return svg;
  };
  const seenWords = iso => iso ? `Last seen ${new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })}` : 'Last seen: not known';

  /**
   * Results, under the tiles: the last Scan for hardware changes or Add my new sticks, one row a PC (its name, and what
   * became of it). A scan's rows (each with a state) are in three groups: Connected (a green tick), Not connected (a red
   * cross), and Not seen for a week or more (a red cross and Disconnect, linking.js removePc, which asks first).
   * Kept when the page draws itself again after the run, until the page is opened again.
   */
  function resultsPart() {
    const r = mg.results;
    if (!r) return null;
    const time = new Date(r.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const head = el('h3', { id: 'manage-results-title', text: `Results: ${r.title}, ${time}` });
    const part = (...kids) => el('section', { class: 'set-part', 'aria-labelledby': 'manage-results-title', 'data-manage': 'results' }, head, ...kids.filter(Boolean));
    if (r.rows.length && r.rows.every(x => x.state)) {
      const now = Date.now();
      const table = (key, title, rows, words, gone) => rows.length
        ? el('div', { class: 'manage-group', 'data-group': key },
          el('h4', { text: `${title} (${rows.length})` }),
          el('table', { class: 'set-table manage-results' },
            el('thead', {}, el('tr', {}, el('th', { text: 'PC' }), el('th', { text: 'Status' }), gone ? el('th', {}, el('span', { class: 'sr-only', text: 'Disconnect' })) : null)),
            el('tbody', {}, ...rows.map(x => {
              const ask = el('div', { hidden: true });
              return el('tr', { 'data-kind': x.kind ?? '', 'data-state': x.state },
                el('td', {}, stateMark(x.state !== 'off'), ' ', el('strong', { text: x.pc })),
                el('td', {}, words(x), ask),
                gone ? el('td', {}, el('button', { class: 'btn', type: 'button', 'data-key': `manage-disconnect:${x.id}`, text: 'Disconnect', title: `Takes "${x.pc}" off this PC's list of linked PCs (asked first). To use it again you will need its setup code.`,
                  onclick: async () => {
                    if (!x.id || typeof app.removePc !== 'function') return;
                    if (!(await app.removePc({ id: x.id, name: x.pc, ok: false }, ask))) return;
                    if (mg.results) mg.results.rows = mg.results.rows.filter(y => y !== x);
                    await load();
                  } })) : null);
            }))))
        : null;
      const on = r.rows.filter(x => groupOf(x, now) === 'on');
      const off = r.rows.filter(x => groupOf(x, now) === 'off');
      const gone = r.rows.filter(x => groupOf(x, now) === 'gone');
      // New PCs first: they are what the person can act on now; the linked PCs follow.
      return part(
        freshPart(r),
        table('on', 'Connected', on, x => x.status),
        table('off', 'Not connected', off, x => `${x.status}. ${seenWords(x.seenAt)}.`),
        table('gone', 'Not seen for a week or more', gone, x => `${seenWords(x.seenAt)}.`, true));
    }
    const ask = el('div', { hidden: true });
    return part(
      r.said ? el('p', { class: 'hint', text: r.said }) : null,
      r.rows.length
        ? el('table', { class: 'set-table manage-results' },
          el('thead', {}, el('tr', {}, el('th', { text: 'PC' }), el('th', { text: 'Status' }))),
          el('tbody', {}, ...r.rows.map(x => el('tr', { 'data-kind': x.kind ?? '' }, el('td', {}, el('strong', { text: x.pc })), el('td', {}, x.status, ...addedMore(x, ask))))))
        : r.said ? null : el('p', { class: 'hint', text: 'Nothing to list.' }),
      ask);
  }

  /**
   * The scan's "New PCs on the network": every PC the network scan found that is not linked here (or refuses its link,
   * or waits for approval), with Add now (a stick minted here, or an installed PC: approved and added in one press), or,
   * for any other node (Windows always), "Needs its setup code" and a button that opens Find PCs for it (Add now on a
   * USB stick of another admin's: it still needs its code, typed there). Add all (N)
   * takes the sticks and installed PCs only, after a confirm that lists them.
   */
  function freshPart(r) {
    if (r.fresh === undefined) return null;
    if (r.fresh === null) return el('div', { class: 'manage-group', 'data-group': 'new' }, el('h4', { text: 'New PCs on the network' }), el('p', { class: 'hint', text: r.freshSaid || 'The home network could not be scanned just now.' }));
    const fresh = r.fresh;
    const ask = el('div', { hidden: true });
    const page = pageFor();
    const one = async x => {
      x.busy = true;
      draw();
      const rows = await addAllFound(page, [x]);
      x.result = rows[0];
      x.busy = false;
      await load();
    };
    const open = x => {
      app.openAddPc?.();
      const addr = /** @type {HTMLInputElement | null} */ ($('#node-addr'));
      if (addr && !addr.value) addr.value = x.f.url.replace('http://', '');
      /** @type {HTMLButtonElement | null} */ ($('#node-scan'))?.click();
    };
    const left = addAllOf(fresh.filter(x => !x.result || x.result.kind === 'failed'));
    const all = left.length > 1 ? el('button', { class: 'btn primary', type: 'button', 'data-key': 'manage-add-all', disabled: !!r.adding || fresh.some(x => x.busy), text: `Add all (${left.length})`,
      onclick: async () => {
        if (!(await askList(addAllAsk(left)))) return;
        r.adding = true;
        draw();
        await addAllFound(page, left, line => { r.freshSaid = line; draw(); }, (x, row) => { /** @type {FreshRow} */ (x).result = row; draw(); });
        r.adding = false;
        r.freshSaid = '';
        await load();
        if (typeof refreshPcs === 'function') refreshPcs();
        if (typeof refreshOthers === 'function') refreshOthers();
      } }) : null;
    const words = x => x.result ? x.result.status
      : x.busy ? 'Adding…'
      : x.way === 'code' && x.f.gone ? x.f.fix
      : x.way === 'code' ? `Needs its setup code (shown on that PC, on This PC).${x.f.install?.why ? ` Installed with an install stick, but not listed: ${x.f.install.why}.` : ''}`
      : x.way === 'install' ? `Installed from your stick "${x.f.install.stick || 'Install stick'}": press Add now to approve and add it.`
      : `${(x.f.from || 'Made with your admin key').replace(/^./, c => c.toUpperCase())}: press Add now${x.f.heals ? ` (${x.f.heals.text.replace(/: press Add .*$/, '')})` : ''}.`;
    const act = x => x.result && x.result.kind !== 'failed' ? []
      : x.way === 'code' ? [el('button', { class: 'btn', type: 'button', 'data-key': `manage-fresh-find:${x.f.url}`, text: x.f.usb && !x.f.gone ? 'Add now' : 'Open Find PCs', onclick: () => open(x) })]
      : [el('button', { class: 'btn primary', type: 'button', 'data-key': `manage-fresh-add:${x.f.url}`, text: 'Add now', disabled: !!r.adding || !!x.busy, onclick: () => void one(x) })];
    return el('div', { class: 'manage-group', 'data-group': 'new' },
      el('h4', { text: `New PCs on the network (${fresh.length})` }),
      fresh.length ? null : el('p', { class: 'hint', text: 'None: every node that answered is linked here already.' }),
      all,
      r.freshSaid ? el('p', { class: 'hint', role: 'status' }, el('span', { class: 'net-spin', 'aria-hidden': 'true' }), r.freshSaid) : null,
      ask,
      fresh.length ? el('table', { class: 'set-table manage-results' },
        el('thead', {}, el('tr', {}, el('th', { text: 'PC' }), el('th', { text: 'Status' }), el('th', {}, el('span', { class: 'sr-only', text: 'Add' })))),
        el('tbody', {}, ...fresh.map(x => el('tr', { 'data-kind': x.result?.kind ?? x.way, 'data-way': x.way },
          el('td', {}, el('strong', { text: x.result?.pc ?? x.f.name }), ' ', el('span', { class: 'hint', text: x.f.url.replace('http://', '') })),
          el('td', {}, words(x), ...(x.result && x.result.kind !== 'failed' ? addedMore(x.result, ask) : [])),
          el('td', {}, ...act(x)))))) : null);
  }

  /**
   * One tile (five across): a drawn mark, a short title, one short line, its button, the line it reports on, and the
   * longer words folded under "More" (shown only when there are any).
   */
  function row(key, icon, name, about, more, button, said) {
    return el('div', { class: 'manage-tile', 'data-manage': key },
      el('span', { class: 'set-tile', 'aria-hidden': 'true' }, icon),
      el('b', { class: 'manage-name', text: name }),
      // `about` in words, or already drawn (a turning ring before "Checking…" while the linked PCs are asked).
      typeof about === 'string' ? el('span', { class: 'set-about', text: about }) : about,
      el('span', { class: 'manage-go' }, button),
      said,
      more ? el('details', { class: 'manage-more' }, el('summary', { text: 'More' }), el('p', { class: 'hint', text: more })) : null);
  }
  // Drawn large (40 px in a 64 px square). Each path is one stroke; one with class "wave" pulses (style.css), unless the
  // person asked for less motion.
  const mark = paths => {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: 40, height: 40, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', focusable: 'false' })) svg.setAttribute(k, String(v));
    for (const one of [].concat(paths)) {
      const p = document.createElementNS(ns, 'path');
      const [d, cls] = typeof one === 'string' ? [one, ''] : one;
      p.setAttribute('d', d);
      if (cls) p.setAttribute('class', cls);
      svg.append(p);
    }
    return svg;
  };
  const ICON_UPDATE = 'M12 3v12M7 10l5 5 5-5M5 21h14';
  // A radar dish on its stand, sending waves out from its feed (the scan reads every PC again).
  const ICON_SCAN = ['M3.5 10.5a9 9 0 0 0 10 10z', 'M8.5 15.5 13 11', 'M13 11h.01', 'M7 19.5 5.5 22h5', ['M14.5 7.5a3.5 3.5 0 0 1 2 2', 'wave wave-1'], ['M15 4.5a6.5 6.5 0 0 1 4.5 4.5', 'wave wave-2'], ['M15.5 1.5a9.5 9.5 0 0 1 7 7', 'wave wave-3']];
  const ICON_OFF = 'M12 3v8M6.3 6.3a8 8 0 1 0 11.4 0';
  // A USB stick: its body, its plug and the two holes in the plug.
  const ICON_STICK = ['M8 9h8v12H8z', 'M10 3h4v6h-4z', 'M11 5.5h.01M13 5.5h.01'];
  // A drive: its case, the slant of its top and its light.
  const ICON_DRIVE = ['M3 13h18v6H3z', 'M3 13l3-8h12l3 8', 'M17 16h.01'];
  // The same three marks, smaller, on a linked PC's own window (pcs.js), in the same order: Update, Scan, Shut down.
  app.manageIcon = (which, size = 16) => {
    const svg = mark({ update: ICON_UPDATE, scan: ICON_SCAN, off: ICON_OFF, drive: ICON_DRIVE }[which]);
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('aria-hidden', 'true');
    return svg;
  };

  async function load() {
    try {
      mg.pcs = (await api('/api/nodes/others')).pcs ?? [];
      mg.failed = '';
    } catch (e) {
      mg.pcs = [];
      mg.failed = e.message;
    }
    mg.read = true;
    draw();
  }

  function draw() {
    const box = $('#manage-body');
    if (!box) return;
    const pcs = mg.pcs;
    const canUpdate = pcs.filter(p => p.ok && p.update && !p.update.why && !p.updating);
    // Off now, so not checked (one box once: the off system of a box whose other system answers is that PC; UI walk P2-8).
    const offNow = foldTwins(pcs).filter(p => !p.ok && p.role !== 'guest').length;
    const canOff = pcs.filter(p => typeof canTurnOff === 'function' && canTurnOff(p));
    const none = mg.read && !pcs.length && !mg.failed;

    // Until the linked PCs have answered (a few seconds): a turning ring and "Checking…" on the button and in the
    // line above it, so a greyed button is never left unexplained.
    const checking = !mg.read;
    const ring = () => el('span', { class: 'net-spin', 'aria-hidden': 'true' });
    const checkingLine = words => el('span', { class: 'set-about', role: 'status' }, ring(), words);
    const upSaid = el('span', { class: 'set-said', role: 'status' });
    const up = el('button', { class: canUpdate.length ? 'btn primary' : 'btn', type: 'button', 'data-key': 'manage-update', disabled: !canUpdate.length,
      onclick: async () => {
        up.disabled = true;
        // While it runs: Updating… after a spinning ring, as Scan now does.
        up.replaceChildren(el('span', { class: 'net-spin', 'aria-hidden': 'true' }), 'Updating…');
        upSaid.replaceChildren(el('span', { class: 'net-spin', 'aria-hidden': 'true' }), 'Updating the linked PCs that are behind this one…');
        await updateAllLinked();
        upSaid.textContent = '';
        await load();
      } });
    up.replaceChildren(...(checking ? [ring(), 'Checking…'] : [canUpdate.length ? `Update all (${canUpdate.length})` : 'Update all']));

    // Linux on the sticks (src/linuxupdate.ts): only when pressed, Check first, then Install for those that have some.
    const stickPcs = pcs.filter(p => p.usb);
    const linuxReady = stickPcs.filter(p => p.ok && (p.can ?? []).includes('linux-update'));
    const linuxOld = stickPcs.filter(p => p.ok && !(p.can ?? []).includes('linux-update'));
    const linuxSaid = el('span', { class: 'set-said', role: 'status', text: mg.linuxSaid });
    const linuxRun = async (p, action) => {
      const started = (await api('/api/network/linux', { pc: p.id, action })).transfer;
      let t = started;
      while (t.state === 'working') {
        await new Promise(r => setTimeout(r, 2000));
        try {
          t = (await api('/api/network/transfers')).transfers.find(x => x.id === started.id) ?? { ...started, state: 'failed', said: 'TOMLIN was restarted while it worked.' };
        } catch {
          // TOMLIN did not answer just now: asked again.
        }
        if (t.state === 'working') linuxSaid.replaceChildren(ring(), `"${p.name}": ${t.stage === 'get' ? 'downloading from Debian' : t.stage === 'send' ? 'sending' : t.stage === 'start' ? 'installing' : 'working it out'}${t.bytes ? ` (${Math.floor((t.done / t.bytes) * 100)}%)` : ''}…`);
      }
      return t;
    };
    const linuxAll = (action, list) => async () => {
      linuxCheck.disabled = true;
      if (linuxInstall) linuxInstall.disabled = true;
      const lines = [];
      const wait = [];
      for (const p of list) {
        try {
          const t = await linuxRun(p, action);
          lines.push(t.said || `"${p.name}": ${t.state}.`);
          if (action === 'check' && t.state === 'done' && !/^Linux is up to date/.test(t.said)) wait.push(p.id);
        } catch (e) {
          lines.push(`"${p.name}": ${e.message}`);
        }
        linuxSaid.textContent = lines.join(' ');
      }
      mg.linuxSaid = lines.join(' ');
      mg.linuxWait = action === 'check' ? wait : [];
      await load();
    };
    const linuxCheck = el('button', { class: 'btn', type: 'button', 'data-key': 'manage-linux', disabled: !linuxReady.length, onclick: linuxAll('check', linuxReady) },
      linuxReady.length ? `Check Linux updates (${linuxReady.length})` : 'Check Linux updates');
    const waiting = linuxReady.filter(p => (mg.linuxWait ?? []).includes(p.id));
    const linuxInstall = waiting.length ? el('button', { class: 'btn primary', type: 'button', 'data-key': 'manage-linux-install', onclick: linuxAll('install', waiting) }, `Install them (${waiting.length})`) : null;

    const scanSaid = el('span', { class: 'set-said', role: 'status' });
    const scan = el('button', { class: 'btn', type: 'button', 'data-key': 'manage-scan', onclick: async () => {
      scan.disabled = true;
      // While it runs: the button says Scanning…, and a spinning ring sits before the line.
      scan.textContent = 'Scanning…';
      scanSaid.replaceChildren(el('span', { class: 'net-spin', 'aria-hidden': 'true' }), 'Reading the hardware of this PC and each linked PC, and looking for new PCs on the home network…');
      // The network scan is the one Find PCs on my network uses: the PCs found that are not linked here are listed under
      // "New PCs on the network", each with Add now (nothing is added without a press).
      const net = api('/api/remotes', { action: 'scan', port: Number(/** @type {HTMLInputElement | null} */ ($('#node-scan-port'))?.value) || 8741 }).then(x => ({ fresh: newOnNetwork(x.found ?? []), said: '' }), e => ({ fresh: null, said: `The home network could not be scanned just now: ${e.message}` }));
      try {
        const r = await api('/api/network/hardware-scan', {});
        const n = await net;
        mg.results = { title: 'Scan for hardware changes', at: Date.now(), rows: (r.rows ?? []).map(x => ({ pc: x.pc, status: x.status, kind: x.changed ? 'changed' : '', id: x.id, state: x.state, seenAt: x.seenAt ?? null })), said: r.rows ? '' : r.said, fresh: n.fresh, freshSaid: n.said };
        if (!r.rows) scanSaid.textContent = r.said;
      } catch (e) {
        scanSaid.textContent = e.message;
      }
      scan.textContent = 'Scan now';
      scan.disabled = false;
      await load();
      // The left panel's PC cards read their new figures again.
      if (typeof refreshPcs === 'function') refreshPcs();
    } }, 'Scan now');

    const sticksSaid = el('span', { class: 'set-said', role: 'status' });
    const sticks = el('button', { class: 'btn', type: 'button', 'data-key': 'manage-sticks', onclick: async () => {
      sticks.disabled = true;
      sticks.textContent = 'Adding…';
      const step = t => sticksSaid.replaceChildren(el('span', { class: 'net-spin', 'aria-hidden': 'true' }), t);
      try {
        const rows = [];
        const said = await addMySticks(step, pageFor(), rows);
        sticksSaid.textContent = said;
        mg.results = { title: 'Add my new sticks', at: Date.now(), rows, said };
      } catch (e) {
        sticksSaid.textContent = e.message;
      }
      sticks.textContent = 'Add my new sticks';
      sticks.disabled = false;
      await load();
    } }, 'Add my new sticks');

    // What the last Shut down all said stays while the list is read again, until this page is opened again.
    const offSaid = el('span', { class: 'set-said', role: 'status', text: mg.offSaid });
    const ask = el('div', { hidden: true });
    const off = el('button', { class: 'btn', type: 'button', 'data-key': 'manage-off', disabled: !canOff.length,
      onclick: async () => {
        if (!(await askHere(ask, `Shut down ${canOff.map(p => `"${p.name}"`).join(', ')}? Each turns off about 15 seconds after it answers and stays off until someone switches it on again. This PC stays on.`, 'Shut them down', 'Keep them on'))) return;
        off.disabled = true;
        // While it runs: the button says Shutting down…, and a spinning ring sits before the line naming the PC asked now.
        off.textContent = 'Shutting down…';
        const said = [];
        const busy = name => offSaid.replaceChildren(el('span', { class: 'net-spin', 'aria-hidden': 'true' }), [...said, `Asking "${name}" to turn off…`].join(' '));
        // A PC that holds this PC's admin key asks nothing; one that does not asks its own PIN once.
        for (const p of canOff) {
          busy(p.name);
          try {
            const r = await powerOffWithPin(p);
            said.push(r ? r.said : `"${p.name}": not shut down (no PIN given).`);
          } catch (e) {
            said.push(`"${p.name}": ${e.message}`);
          }
          offSaid.textContent = mg.offSaid = said.join(' ');
        }
        off.disabled = false;
        await load();
      } });
    off.replaceChildren(...(checking ? [ring(), 'Checking…'] : [canOff.length ? `Shut down all (${canOff.length})` : 'Shut down all']));
    const cannotOff = pcs.filter(p => !canOff.includes(p));

    // Only what is there: a missing part left in would be written out as the word "null".
    box.replaceChildren(...[
      none ? el('p', { class: 'hint manage-none', text: 'No PC is linked to this one yet. Link one under Network, then its tools are here.' }) : null,
      mg.read && mg.failed ? el('p', { class: 'fault-line', role: 'alert', text: `The linked PCs could not be read just now (${mg.failed}), so what they need is not known. Open Manage again in a moment.` }) : null,
      el('div', { class: 'manage-tiles' },
        row('update', mark(ICON_UPDATE), 'Update all',
          checking ? checkingLine('Checking which linked PCs are behind this one…') : canUpdate.length ? `${canUpdate.length} linked PC${canUpdate.length === 1 ? ' is' : 's are'} behind this one.` : offNow ? `All that are on are up to date; ${offNow} ${offNow === 1 ? 'is' : 'are'} off, not checked.` : 'All up to date.',
          'Updates every linked PC that runs an older TOMLIN than this one, one after the other. One that does not hold this PC\'s admin key asks for its own PIN once.',
          up, upSaid),
        ...(stickPcs.length ? [row('linux', mark(ICON_UPDATE), 'Linux updates',
          linuxOld.length ? `${linuxOld.length} stick${linuxOld.length === 1 ? '' : 's'} must be minted again first.` : 'For the PCs started from a stick.',
          `Debian's updates for the PCs started from a stick, only when you press Check: this PC downloads them once for all the sticks (kept in the backup folder) and sends them, so the sticks never go to the internet for them. The kernel and NVIDIA's driver are held: a new kernel comes with a new Mint.${linuxOld.length ? ` Not ${linuxOld.map(p => `"${p.name}"`).join(', ')}: minted before this could be done, so mint ${linuxOld.length === 1 ? 'it' : 'them'} again (Settings, Bootable USB).` : ''}`,
          linuxInstall ? el('span', {}, linuxCheck, ' ', linuxInstall) : linuxCheck, linuxSaid)] : []),
        row('scan', mark(ICON_SCAN), 'Hardware scan',
          'Reads every PC\'s hardware again.',
          'Reads the processor, RAM and graphics cards of this PC and every linked PC again, and says what changed. TOMLIN otherwise reads them only when it starts.',
          scan, scanSaid),
        row('sticks', mark(ICON_STICK), 'Add my new sticks',
          'Links sticks minted here.',
          'Finds every PC started from a stick minted here that is not linked yet, a stick minted again included, and every PC installed from one of your install sticks that waits for your approval. It lists them all first, then adds each with this PC\'s admin key at one press (an installed PC is approved first): no code. Then Update all takes the ones that are behind.',
          sticks, sticksSaid),
        row('off', mark(ICON_OFF), 'Shut down all',
          checking ? checkingLine('Checking which linked PCs can be shut down…') : canOff.length ? `${canOff.length} linked PC${canOff.length === 1 ? '' : 's'} can be shut down.` : 'None can be shut down now.',
          `Turns off the linked PCs one after the other; this PC stays on.${cannotOff.length ? ` Not ${cannotOff.map(p => `"${p.name}"`).join(', ')}: off, in use by its owner, or not allowing it (its owner ticks "Allow host to turn this PC off").` : ''}`,
          off, offSaid)),
      resultsPart(),
      ask].filter(Boolean));
  }

  app.openManage = () => {
    mg.read = false;
    mg.offSaid = '';
    mg.results = null;
    draw();
    showSettingsPage('manage', '#settings-manage');
    void load();
  };
}
