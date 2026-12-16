// @ts-check
// Settings, Manage: one press each for the linked PCs as a whole. Update all (the same run as Network's Update all
// linked PCs, update.js updateAllLinked), Scan for hardware changes (this PC and every linked PC read their hardware again,
// src/jobrun/hwscan.ts), Add my new sticks (linking.js addMySticks), and Shut down all linked PCs (each asks its own PIN unless it holds this admin PC's key; this PC stays on).
// The work is done where it always was; this page only gathers it. Uses app.js's helpers (el, api, $, askHere, sayHere)
// and home.js's (updateAllLinked, powerOffWithPin, askHostPin, canTurnOff, refreshPcs).
'use strict';

{
  /** @type {{ pcs: any[]; read: boolean; offSaid: string; linuxSaid: string; linuxWait: any[]; results: { title: string; at: number; said?: string; rows: { pc: string; status: string; kind?: string }[] } | null }} */
  const mg = { pcs: [], read: false, offSaid: '', linuxSaid: '', linuxWait: [], results: null };

  /**
   * Results, under the tiles: the last Scan for hardware changes or Add my new sticks, one row a PC (its name, and what
   * became of it). Kept when the page draws itself again after the run, until the page is opened again.
   */
  function resultsPart() {
    const r = mg.results;
    if (!r) return null;
    const time = new Date(r.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return el('section', { class: 'set-part', 'aria-labelledby': 'manage-results-title', 'data-manage': 'results' },
      el('h3', { id: 'manage-results-title', text: `Results: ${r.title}, ${time}` }),
      r.said ? el('p', { class: 'hint', text: r.said }) : null,
      r.rows.length
        ? el('table', { class: 'set-table manage-results' },
          el('thead', {}, el('tr', {}, el('th', { text: 'PC' }), el('th', { text: 'Status' }))),
          el('tbody', {}, ...r.rows.map(x => el('tr', { 'data-kind': x.kind ?? '' }, el('td', {}, el('strong', { text: x.pc })), el('td', { text: x.status })))))
        : r.said ? null : el('p', { class: 'hint', text: 'Nothing to list.' }));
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
  // The same three marks, smaller, on a linked PC's own window (pcs.js), in the same order: Update, Scan, Shut down.
  app.manageIcon = (which, size = 16) => {
    const svg = mark({ update: ICON_UPDATE, scan: ICON_SCAN, off: ICON_OFF }[which]);
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('aria-hidden', 'true');
    return svg;
  };

  async function load() {
    try {
      mg.pcs = (await api('/api/nodes/others')).pcs ?? [];
    } catch {
      mg.pcs = [];
    }
    mg.read = true;
    draw();
  }

  function draw() {
    const box = $('#manage-body');
    if (!box) return;
    const pcs = mg.pcs;
    const canUpdate = pcs.filter(p => p.ok && p.update && !p.update.why && !p.updating);
    const canOff = pcs.filter(p => typeof canTurnOff === 'function' && canTurnOff(p));
    const none = mg.read && !pcs.length;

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
      scanSaid.replaceChildren(el('span', { class: 'net-spin', 'aria-hidden': 'true' }), 'Reading the hardware of this PC and each linked PC…');
      try {
        const r = await api('/api/network/hardware-scan', {});
        mg.results = { title: 'Scan for hardware changes', at: Date.now(), rows: (r.rows ?? []).map(x => ({ pc: x.pc, status: x.status, kind: x.changed ? 'changed' : '' })), said: r.rows ? '' : r.said };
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
        const said = await addMySticks(step, undefined, rows);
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
      el('div', { class: 'manage-tiles' },
        row('update', mark(ICON_UPDATE), 'Update all',
          checking ? checkingLine('Checking which linked PCs are behind this one…') : canUpdate.length ? `${canUpdate.length} linked PC${canUpdate.length === 1 ? ' is' : 's are'} behind this one.` : 'All up to date.',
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
          'Finds every PC started from a stick minted here that is not linked yet, a stick minted again included, and adds it with this PC\'s admin key: no code. Then Update all takes the ones that are behind.',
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
