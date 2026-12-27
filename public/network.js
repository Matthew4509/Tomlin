// @ts-check
// "Models on my other PCs" (src/carry.ts): the models the linked PCs share with others, copied here over the
// home network; an update going to a linked PC; restore points kept on them. The copies run on the
// server, so closing this window does not stop them; while it is open it reads how they go once a second.
'use strict';

const netDlg = $('#net-dlg');
const netSize = n => (n >= GB ? gb(n) : n >= 2 ** 20 ? `${Math.round(n / 2 ** 20)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const netUp = w => `${w.charAt(0).toUpperCase()}${w.slice(1)}`;
/** @type {number | null} */
let netTimer = null;
/** Tiles opened by the person stay open while the window is drawn again (a copy ending, a refresh). */
const netOpen = new Set();
function netFold(key, details) {
  details.open = netOpen.has(key);
  details.addEventListener('toggle', () => {
    if (details.open) netOpen.add(key);
    else netOpen.delete(key);
  });
  return details;
}
/** Copies that were running at the last look: when one ends, the lists are read again (what is here has changed). */
let netRunning = new Set();

function netSaid(text) {
  $('#net-said').textContent = text ?? '';
}

/** Runs one of the window's actions; its fault is said at the top. */
async function netDo(path, body) {
  try {
    const r = await api(path, body);
    netSaid('');
    if (r.transfer) {
      drawNetTransfers([r.transfer, ...netLast.filter(t => t.id !== r.transfer.id)]);
      // Watched from now: when it ends, the lists are read again (and its button is pressable again).
      netRunning.add(r.transfer.id);
    }
    netWatch();
    return r;
  } catch (e) {
    netSaid(e.message);
    return null;
  }
}

let netLast = [];
/** The linked PCs as /api/nodes/others last gave them, for the grid (read again every 5 seconds while the window is open). */
let netPcsLast = [];
let netPcsAt = 0;
/**
 * Each PC's backup name and PIN rows (owner.js app.ownerRows), made once while the window is open and put back in each
 * draw: a copy that ends draws the window again, and new rows closed and emptied a name and PIN form being filled in.
 * Made anew when that PC's name or answering state changes, and when the window is opened again.
 * @type {Map<string, { sig: string, rows: HTMLElement }>}
 */
const netOwnerKept = new Map();
function netOwnerRows(p, bring) {
  const sig = `${p.name}|${p.ok}`;
  const kept = netOwnerKept.get(p.id);
  if (kept?.sig === sig) return kept.rows;
  const rows = app.ownerRows(p, bring);
  netOwnerKept.set(p.id, { sig, rows });
  return rows;
}
/** Two linked PCs with one name are told apart by their computer name (app.pcShown, public/home.js). */
const netPcName = (id, name) => app.pcShown?.(id, name) ?? name;
// One box, one cell: the off system of a box whose other system answers now is that PC (foldTwins; UI walk P1-1).
/** The grid of linked PCs (public/pcgrid.js), from the PCs and the transfers: an update shows in its PC's cell, not as a row. */
function drawNetGrid() {
  window.pcGrid?.draw($('#net-grid'), foldTwins(netPcsLast), netLast, { name: p => netPcName(p.id, p.name), computer: p => (homeUi.pcs ?? []).find(x => x.id === p.id)?.computer ?? '', onChanged: () => netReadPcs().then(netRead) });
}
async function netReadPcs() {
  try {
    netPcsLast = (await api('/api/nodes/others')).pcs ?? [];
    netPcsAt = Date.now();
  } catch {
    // The grid keeps what it had; the top line says when the server does not answer.
  }
}

/** Seconds as plain words: "40 s", "3 min", "1 h 5 min". */
const netSpan = s => (s < 60 ? `${Math.max(1, Math.round(s))} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`);

/**
 * How long a transfer still has, from its speed so far: '' until enough has moved to say (10 seconds and 1 MB), and while
 * nothing is counted yet it says how long it has been going instead, so a long compare does not look stuck.
 */
function netEta(t) {
  if (t.state !== 'working' || t.queued || !t.started) return '';
  const gone = (Date.now() - t.started) / 1000;
  if (!t.bytes || !t.done) return gone >= 5 ? ` (${netSpan(gone)} so far)` : '';
  if (t.done >= t.bytes || gone < 10 || t.done < 2 ** 20) return '';
  return ` · about ${netSpan(((t.bytes - t.done) * gone) / t.done)} left`;
}

function drawNetTransfers(list) {
  netLast = list;
  drawNetGrid();
  // An update to a linked PC shows in its cell of the grid (with See progress and Retry), not as a row of its own: with
  // many PCs, one row each was hundreds of lines.
  const rows = list.filter(t => t.kind !== 'update');
  const verb = x => { const t = { ...x, pcName: netPcName(x.pc, x.pcName) }; return (t.state === 'done'
    ? { copy: `Copied ${t.what} from "${t.pcName}"`, send: `Sent ${t.what} to "${t.pcName}"`, move: `Moved ${t.what} to "${t.pcName}"`, backup: `Backed up to "${t.pcName}"`, bring: `Brought back a restore point from "${t.pcName}"`, update: `Updated "${t.pcName}" to ${t.what}`, pull: `Took ${t.what} from "${t.pcName}" for this PC`, projects: `Projects backed up to "${t.pcName}"`, restore: `Brought projects back from "${t.pcName}"`, fetch: `Downloaded ${t.what} on "${t.pcName}"`, runner: `Sent ${t.what} to "${t.pcName}"` }
    : { copy: `Copying ${t.what} from "${t.pcName}"`, send: `Sending ${t.what} to "${t.pcName}"`, move: `Moving ${t.what} to "${t.pcName}"`, backup: `Backing up to "${t.pcName}"`, bring: `Bringing back a restore point from "${t.pcName}"`, update: `Updating "${t.pcName}" to ${t.what}`, pull: `Updating this PC to ${t.what} from "${t.pcName}"`, projects: `Backing up projects to "${t.pcName}"`, restore: `Bringing projects back from "${t.pcName}"`, fetch: `Downloading ${t.what} on "${t.pcName}"`, runner: `Sending ${t.what} to "${t.pcName}"` })[t.kind]; };
  // While one is going: the window can be closed (they run on the server), and more can be started (they wait their turn).
  const going = rows.some(t => t.state === 'working');
  const safe = going ? el('p', { class: 'hint', text: 'Safe to close this window: it carries on. You can also start more downloads; they wait their turn.' }) : null;
  // Drawn again every second while the window is open: the keyboard stays on the same Stop or See progress (data-key).
  const box = $('#net-transfers');
  keepPlace(box, () => box.replaceChildren(...rows.map(t => {
    const fill = el('div', { class: 'p-fill' });
    const frac = t.bytes ? t.done / t.bytes : 0;
    fill.style.width = `${Math.round(frac * 100)}%`;
    const working = t.state === 'working';
    // An update says only what was sent, in one short line.
    const sent = t.kind === 'update' && t.state !== 'failed' && t.state !== 'stopped'
      ? `Sent: ${!t.bytes ? (working ? 'comparing the files…' : 'nothing had changed.') : t.done < t.bytes ? `${netSize(t.done)} of ${netSize(t.bytes)}` : working ? `${netSize(t.bytes)}, starting it there…` : `${netSize(t.bytes)}. ${t.said}`}`
      : t.kind === 'pull' && t.state !== 'failed' && t.state !== 'stopped'
        ? `Copied here: ${!t.bytes ? (working ? 'comparing the files…' : 'nothing had changed.') : t.done < t.bytes ? `${netSize(t.done)} of ${netSize(t.bytes)}` : working ? `${netSize(t.bytes)}, checking and starting it…` : `${netSize(t.bytes)}. ${t.said}`}`
        : null;
    // A runner: downloaded here first (when its files are not here yet), sent, then checked and unpacked there.
    const runner = t.kind === 'runner' && working && t.bytes
      ? (t.stage === 'get' ? `Downloading it here first: ${netSize(t.done)} of ${netSize(t.bytes)}` : t.done < t.bytes ? `Sent ${netSize(t.done)} of ${netSize(t.bytes)}` : `Sent. "${t.pcName}" is checking and unpacking it…`)
      : null;
    // A move: sent, then checked byte for byte (this PC and that one read the same ranges), and only then removed here.
    const moveLine = t.kind === 'move' && working && t.bytes
      ? (t.stage === 'check' ? `Sent. Checking the copy on "${t.pcName}" byte for byte: ${netSize(t.done)} of ${netSize(t.bytes)}. Nothing is removed from this PC until it matches.` : `Sent ${netSize(t.done)} of ${netSize(t.bytes)}. This PC keeps its copy until the one on "${t.pcName}" is checked.`)
      : null;
    // A send or a copy: checked byte for byte after it arrives (both PCs read the same ranges), before it counts as a copy.
    const checkLine = (t.kind === 'send' || t.kind === 'copy') && working && t.bytes && t.stage === 'check'
      ? `Copied. Checking it byte for byte (this PC and "${t.pcName}" read the same parts): ${netSize(t.done)} of ${netSize(t.bytes)}.`
      : null;
    // Waiting its turn: a few run at a time (src/carry.ts Transfers.AT_ONCE), the rest start as those finish.
    const queued = working && t.queued ? 'Waiting its turn: it starts when one of the others finishes.' : working && t.kind === 'fetch' && t.wait ? `Pending: ${t.wait}.` : null;
    // Its PC went off part way: it waits for it (a day at most) and carries on by itself when that PC answers again.
    const away = working && !t.queued && t.away ? `Waiting for "${t.pcName}" to come back${t.bytes ? ` (${netSize(t.done)} of ${netSize(t.bytes)} so far)` : ''}. It carries on by itself when that PC is on again; Stop ends it.` : null;
    const line = away ?? (queued ?? sent ?? runner ?? moveLine ?? checkLine ?? (working ? (t.bytes ? `${netSize(t.done)} of ${netSize(t.bytes)}` : 'Starting…') : t.state === 'done' ? t.said : `${t.state === 'stopped' ? 'Stopped' : 'Did not finish'}: ${t.said}`)) + netEta(t);
    // Waiting on the other PC (comparing, starting, checking, unpacking): the bar can sit full or empty for a minute, so a
    // turning wheel shows it is still at work.
    const waitingThere = working && !queued && (away || !t.bytes || t.done >= t.bytes);
    return el('div', { class: 'net-row' },
      el('span', { class: 'net-name' }, el('strong', { text: verb(t) })),
      // A pull going (this PC taking an update): its steps screen again (it may have been closed).
      working && t.kind === 'pull' ? el('button', { class: 'btn quiet', type: 'button', 'data-key': `net-see:${t.id}`, text: 'See progress', onclick: () => { netDlg.close(); app.openUpdate(t); } }) : null,
      working ? el('button', { class: 'btn quiet', type: 'button', 'data-key': `net-stop:${t.id}`, text: 'Stop', onclick: () => netDo('/api/network/stop', { id: t.id }) }) : null,
      el('div', { class: 'progress' }, working ? el('div', { class: 'p-track' }, fill) : null, el('div', { class: 'p-text', role: t.state === 'failed' ? 'alert' : null }, waitingThere ? el('span', { class: 'net-spin', 'aria-hidden': 'true' }) : null, line)));
  }), ...(safe ? [safe] : [])));
}

function drawNet(v) {
  drawNetTransfers(v.transfers);
  const running = new Set(v.transfers.filter(t => t.state === 'working').map(t => `${t.kind}|${t.pc}|${t.what}`));
  const busyPc = pc => v.transfers.some(t => t.pc === pc && t.state === 'working');

  // What a PC is, as its last hello said: shown on hover of the (!) beside its name.
  const specText = p => {
    const s = p.specs ?? {};
    const parts = [
      p.cpu ? `${p.cpu.name || 'Processor'}, ${p.cpu.cores} cores${p.cpu.threads > p.cpu.cores ? `, ${p.cpu.threads} threads` : ''}` : null,
      s.ram ? `${gb(s.ram)} of RAM` : null,
      s.gpu ? `${s.gpu}${s.vram ? ` with ${gb(s.vram)}` : ''}` : null,
    ].filter(Boolean);
    return parts.length ? parts.join('\n') : 'Nothing is known about this PC yet: it has not told this PC what it is.';
  };
  const nameOf = p => el('strong', {}, p.name, ' ', el('span', { class: 'net-spec', tabindex: '0', role: 'img', 'aria-label': `About ${p.name}: ${specText(p).replace(/\n/g, ', ')}`, title: specText(p), text: '(!)' }));
  // An off PC says when it last answered, instead of only "off".
  const lastSeen = p => p.seenAt ? `Last seen ${new Date(p.seenAt).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` : 'Not answering now';

  // Shared by linked PCs: one tile for each PC, its models behind "See models installed" (a tile stays open while the window redraws).
  const modelsOn = p => v.rows.filter(r => r.on.some(o => o.pc === p.id));
  // Its video models, as it says them (none said by a TOMLIN before 2.1.34): sent from Models, Send to; copied there.
  const videoRows = p => (p.videos ?? []).map(x => el('div', { class: 'net-row' },
    el('span', { class: 'net-name' }, el('strong', { text: x.name }), el('br'), el('span', { class: 'hint', text: 'video model' })),
    el('span', { class: 'hint', text: x.here ? 'On this PC' : 'Not on this PC' })));
  $('#net-rows').replaceChildren(...(v.rows.length || v.pcs.some(p => p.videos?.length) ? v.pcs.map(p => {
    const mine = modelsOn(p);
    const total = mine.reduce((n, r) => n + (r.bytes || 0), 0);
    const vids = videoRows(p);
    const list = mine.map(r => {
      const o = r.on.find(x => x.pc === p.id);
      const about = [r.kind === 'image' ? 'picture model' : 'chat model', netSize(r.bytes)].join(' · ');
      /** @type {HTMLElement | null} */
      let action = null;
      if (r.here) action = el('span', { class: 'hint', text: 'On this PC' });
      else if (o.copy && running.has(`copy|${p.id}|${r.name}`)) action = el('span', { class: 'hint', text: 'Copying…' });
      else if (o.copy) action = el('button', { class: 'btn primary', type: 'button', text: 'Get a copy', title: `Copies it from "${p.name}" to this PC`, disabled: busyPc(p.id), onclick: e => { e.target.disabled = true; netDo('/api/network/copy', { pc: p.id, kind: r.kind, model: o.model }); } });
      // A PC that is off says so once on its tile, not under every model.
      const why = !r.here && !o.copy && p.ok && o.why ? `${netUp(o.why)}.` : '';
      return el('div', { class: 'net-row' },
        el('span', { class: 'net-name' }, el('strong', { text: r.name }), el('br'), el('span', { class: 'hint', text: about }), why ? el('br') : null, why ? el('span', { class: 'hint', text: why }) : null),
        action);
    });
    return el('article', { class: `net-tile${p.ok ? '' : ' is-off'}` },
      el('div', { class: 'net-tile-head' }, nameOf(p), el('span', { class: 'hint', text: p.ok ? `${mine.length + vids.length} model${mine.length + vids.length === 1 ? '' : 's'}${mine.length ? ` · ${netSize(total)}` : ''}` : lastSeen(p) })),
      mine.length || vids.length ? netFold(`models:${p.id}`, el('details', { class: 'net-more' }, el('summary', { text: `See models installed (${mine.length + vids.length})` }), el('div', { class: 'net-list' }, ...list, ...vids)))
        : el('p', { class: 'hint', text: p.ok ? 'Shares no models.' : '' }));
  }) : [el('p', { class: 'hint', text: v.pcs.length ? 'No shared models yet. Each node has to select "yes" to sharing. It will then display here.' : 'No PCs are linked to this one yet: link one under Network.' })]));

  drawKept(v.pcs);

  // Restore points: back up to a PC that allows it; the ones kept there, to bring back.
  $('#net-backups').replaceChildren(...(v.pcs.length ? v.pcs.map(p => {
    const list = el('div', { class: 'net-list' });
    const show = el('button', { class: 'link', type: 'button', text: 'Restore points kept there', disabled: !p.ok, onclick: async () => {
      show.disabled = true;
      list.replaceChildren(el('p', { class: 'hint', text: 'Asking…' }));
      try {
        const r = await api(`/api/network/backups?pc=${encodeURIComponent(p.id)}`);
        list.replaceChildren(...(r.backups.length ? r.backups.map(b => el('div', { class: 'net-row' },
          el('span', { class: 'net-name', text: `${keepName(b.name)} · ${netSize(b.bytes)}` }),
          el('button', { class: 'btn quiet', type: 'button', text: 'Bring back', onclick: e => { e.target.disabled = true; netDo('/api/network/bring', { pc: p.id, name: b.name, bytes: b.bytes }); } })))
          : [el('p', { class: 'hint', text: `None kept on "${p.name}".` })]));
      } catch (e) {
        list.replaceChildren(el('p', { class: 'hint', text: e.message }));
      }
      show.disabled = false;
    } });
    // Projects: a git repository there, backed up when something changed, as often as Settings, Data and lock says (src/gitstore.ts).
    const d = p.projectsDone;
    const projLine = p.projects ? `Projects: ${p.projects}.` : d ? `Projects: last backed up ${new Date(d.at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} (${d.files} file${d.files === 1 ? '' : 's'}). Backed up when something changed, as often as Settings, Data and lock says.` : 'Projects: not backed up there yet. Backed up when something changed, as often as Settings, Data and lock says.';
    return el('article', { class: `net-tile${p.ok ? '' : ' is-off'}` },
      el('div', { class: 'net-tile-head' }, nameOf(p), el('span', { class: 'hint', text: p.ok ? '' : lastSeen(p) })),
      netFold(`backups:${p.id}`, el('details', { class: 'net-more' }, el('summary', { text: 'See backups and restore points' }),
      el('div', { class: 'net-row' },
        el('span', { class: 'net-name' }, el('strong', { text: p.name }), p.backup ? el('br') : null, p.backup ? el('span', { class: 'hint', text: `${netUp(p.backup)}.` }) : null),
        p.backup ? null : el('button', { class: 'btn', type: 'button', text: 'Back up to it now', disabled: busyPc(p.id), onclick: e => { e.target.disabled = true; netDo('/api/network/backup', { pc: p.id }); } }),
        show),
      // A3 + A4 (owner.js): the backup name and PIN there; on a new PC, Get my backups.
      netOwnerRows(p, b => netDo('/api/network/bring', { pc: p.id, name: b.name, bytes: b.bytes })),
      el('div', { class: 'net-row' },
        el('span', { class: 'net-name hint', text: projLine }),
        p.projects ? null : el('button', { class: 'btn', type: 'button', text: 'Back up projects now', disabled: busyPc(p.id), onclick: e => { e.target.disabled = true; netDo('/api/network/projects', { pc: p.id }); } }),
        d || !p.projects ? el('button', { class: 'btn quiet', type: 'button', text: 'Bring projects back', disabled: !p.ok || busyPc(p.id), title: 'Copies the newest backup into a new folder on this PC ("restored projects"); nothing in your workspace is changed', onclick: e => { e.target.disabled = true; netDo('/api/network/projects-back', { pc: p.id }); } }) : null),
      list)));
  }) : [el('p', { class: 'hint', text: 'No PCs are linked to this one yet.' })]));
}

/** Every restore point kept on the linked PCs that answer, newest first, each with Bring back; or "No recent backups". */
let netKeptAsk = 0;
async function drawKept(pcs) {
  const ask = ++netKeptAsk;
  const box = $('#net-kept');
  const on = pcs.filter(p => p.ok);
  if (!on.length) return box.replaceChildren(el('p', { class: 'hint', text: 'No recent backups' }));
  box.replaceChildren(el('p', { class: 'hint', text: 'Asking…' }));
  const all = [];
  await Promise.all(on.map(async p => {
    try {
      for (const b of (await api(`/api/network/backups?pc=${encodeURIComponent(p.id)}`)).backups) all.push({ ...b, pc: p });
    } catch {
      // A PC that does not answer now lists nothing; its own row below says why.
    }
  }));
  if (ask !== netKeptAsk) return;
  all.sort((a, b) => b.name.localeCompare(a.name));
  box.replaceChildren(...(all.length ? all.map(b => el('div', { class: 'net-row' },
    el('span', { class: 'net-name', text: `${keepName(b.name)} · ${netSize(b.bytes)} · on "${b.pc.name}"` }),
    el('button', { class: 'btn quiet', type: 'button', text: 'Bring back', onclick: e => { e.target.disabled = true; netDo('/api/network/bring', { pc: b.pc.id, name: b.name, bytes: b.bytes }); } })))
    : [el('p', { class: 'hint', text: 'No recent backups' })]));
}

async function netRead() {
  try {
    if (Date.now() - netPcsAt > 5000) await netReadPcs();
    const v = await api('/api/network');
    drawNet(v);
    netRunning = new Set(v.transfers.filter(t => t.state === 'working').map(t => t.id));
    netSaid('');
  } catch (e) {
    netSaid(e.message);
  }
}

/** While the window is open and a copy runs: how it goes, once a second; the lists again when one ends. */
function netWatch() {
  if (netTimer) return;
  netTimer = setInterval(async () => {
    if (!netDlg.open) {
      clearInterval(netTimer);
      netTimer = null;
      return;
    }
    try {
      if (Date.now() - netPcsAt > 5000) await netReadPcs();
      const { transfers } = await api('/api/network/transfers');
      drawNetTransfers(transfers);
      const now = new Set(transfers.filter(t => t.state === 'working').map(t => t.id));
      const ended = [...netRunning].some(id => !now.has(id));
      netRunning = now;
      if (ended) await netRead();
    } catch {
      // the next second asks again
    }
  }, 1000);
}

/** Opens the window (its buttons, and Update it on a linked PC's tile, which shows the update going here). */
app.openNet = async () => {
  netSaid('Asking the linked PCs…');
  $('#net-rows').replaceChildren();
  netPcsAt = 0;
  netOwnerKept.clear();
  $('#net-kept').replaceChildren();
  $('#net-backups').replaceChildren();
  if (!netDlg.open) netDlg.showModal();
  await netRead();
  netWatch();
};
for (const b of document.querySelectorAll('[data-net]')) b.addEventListener('click', () => app.openNet());

// ---- Updating linked PCs: the window Update all and Fast update open, with only the linked PCs and how each update goes
// (the grid of public/pcgrid.js, read every 2 seconds while it is open). Models, restore points and copies stay in the
// window above. ----

const updsDlg = $('#upds-dlg');
/** @type {number | null} */
let updsTimer = null;
/** A read still going: the next tick waits for it (a linked PC that does not answer holds /api/nodes/others up). */
let updsBusy = false;
async function updsRead() {
  if (updsBusy) return;
  updsBusy = true;
  try {
    const [pcs, tr] = await Promise.all([api('/api/nodes/others'), api('/api/network/transfers')]);
    window.pcGrid?.draw($('#upds-grid'), foldTwins(pcs.pcs ?? []).filter(p => p.role !== 'guest'), tr.transfers ?? [], { name: p => netPcName(p.id, p.name), computer: p => (homeUi.pcs ?? []).find(x => x.id === p.id)?.computer ?? '', onChanged: updsRead, brief: true });
    // Under the tiles, each PC's update step by step (the same four steps as one PC's update screen), the latest per PC.
    const ups = new Map();
    for (const t of (tr.transfers ?? []).filter(x => x.kind === 'update')) if (!ups.has(t.pc) || (ups.get(t.pc).started ?? 0) < (t.started ?? 0)) ups.set(t.pc, t);
    $('#upds-steps').replaceChildren(...[...ups.values()].map(t => el('section', { class: 'upds-pc' },
      el('h3', { text: `${netPcName(t.pc, t.pcName)}: ${t.state === 'done' ? `updated to ${t.what.replace(/^TOMLIN /, '')}` : t.state === 'failed' || t.state === 'stopped' ? 'did not finish' : `updating to ${t.what.replace(/^TOMLIN /, '')}`}` }),
      el('ol', { class: 'upd-steps' }, ...updStepItems(t, updAt(t))),
      t.state === 'failed' || t.state === 'stopped' ? el('p', { class: 'fault-line', text: t.said }) : t.queued ? el('p', { class: 'hint', text: 'Waiting its turn: it starts when one of the other copies or updates finishes.' }) : null)));
    $('#upds-said').textContent = '';
  } catch (e) {
    $('#upds-said').textContent = e.message;
  } finally {
    updsBusy = false;
  }
}
app.openUpdates = async () => {
  $('#upds-said').textContent = 'Asking the linked PCs…';
  if (!updsDlg.open) updsDlg.showModal();
  await updsRead();
  if (updsTimer) return;
  updsTimer = setInterval(() => {
    if (!updsDlg.open) {
      clearInterval(updsTimer);
      updsTimer = null;
      return;
    }
    void updsRead();
  }, 2000);
};

// ---- The update screen: the four steps of "Update it", each ticked only once it has really happened ----
// A pull (Update this PC from it) shows the same screen with this PC's steps, then waits for this PC to start again.

const updDlg = $('#upd-dlg');
const UPD_STEPS = ['compare', 'send', 'start', 'check'];
/** @type {number | null} */
let updTimer = null;

/** Where each step stands: 0..3 the step under way, 4 all done. A step is never ticked before the PC says it is done. */
const updAt = t => (t.state === 'done' ? UPD_STEPS.length : Math.max(0, UPD_STEPS.indexOf(t.stage ?? 'compare')));

/** An update's four steps as list items: ticked up to `shown`, the one under way marked (with how far it has sent). */
function updStepItems(t, shown) {
  const pc = `"${t.pcName}"`;
  const pull = t.kind === 'pull';
  const version = t.what.replace(/^TOMLIN /, '');
  const sending = t.bytes ? (t.done < t.bytes ? `: ${netSize(t.done)} of ${netSize(t.bytes)}` : `: ${netSize(t.bytes)}`) : '';
  const labels = pull ? [
    `Comparing the files with ${pc}`,
    shown > 1 && !t.bytes ? 'Getting what changed: nothing had changed' : `Getting what changed from ${pc}${shown >= 1 ? sending : ''}`,
    'Checking every file on this PC',
    `Starting TOMLIN ${version} on this PC`,
  ] : [
    'Comparing the files',
    shown > 1 && !t.bytes ? 'Sending what changed: nothing had changed' : `Sending what changed${shown >= 1 ? sending : ''}`,
    `Starting the new version on ${pc}`,
    `Checking ${pc} answers with ${version}`,
  ];
  const failed = t.state === 'failed' || t.state === 'stopped';
  return labels.map((text, i) => {
    const state = i < shown ? 'done' : i === shown ? (failed ? 'failed' : 'now') : 'later';
    return el('li', { class: `upd-${state}`, 'aria-current': state === 'now' ? 'step' : null },
      el('span', { class: 'upd-mark', 'aria-hidden': 'true', text: { done: '✓', now: '●', failed: '✕', later: '○' }[state] }),
      el('span', { text }), state === 'now' && i === 1 && t.bytes ? updBar(t.done / t.bytes) : null);
  });
}

function drawUpd(t, shown) {
  const pc = `"${t.pcName}"`;
  const pull = t.kind === 'pull';
  const version = t.what.replace(/^TOMLIN /, '');
  const sending = t.bytes ? (t.done < t.bytes ? `: ${netSize(t.done)} of ${netSize(t.bytes)}` : `: ${netSize(t.bytes)}`) : '';
  const labels = pull ? [
    `Comparing the files with ${pc}`,
    shown > 1 && !t.bytes ? 'Getting what changed: nothing had changed' : `Getting what changed from ${pc}${shown >= 1 ? sending : ''}`,
    'Checking every file on this PC',
    `Starting TOMLIN ${version} on this PC`,
  ] : [
    'Comparing the files',
    shown > 1 && !t.bytes ? 'Sending what changed: nothing had changed' : `Sending what changed${shown >= 1 ? sending : ''}`,
    `Starting the new version on ${pc}`,
    `Checking ${pc} answers with ${version}`,
  ];
  const failed = t.state === 'failed' || t.state === 'stopped';
  $('#upd-title').textContent = pull
    ? (t.state === 'done' ? `This PC is starting TOMLIN ${version}` : `Updating this PC to TOMLIN ${version} from ${pc}`)
    : t.state === 'done' ? `${pc} is updated to TOMLIN ${version}` : `Updating ${pc} to TOMLIN ${version}`;
  $('#upd-steps').replaceChildren(...labels.map((text, i) => {
    const state = i < shown ? 'done' : i === shown ? (failed ? 'failed' : 'now') : 'later';
    return el('li', { class: `upd-${state}`, 'aria-current': state === 'now' ? 'step' : null },
      el('span', { class: 'upd-mark', 'aria-hidden': 'true', text: { done: '✓', now: '●', failed: '✕', later: '○' }[state] }),
      el('span', { text }), state === 'now' && i === 1 && t.bytes ? updBar(t.done / t.bytes) : null);
  }));
  const line = $('#upd-line');
  line.setAttribute('role', failed ? 'alert' : 'status');
  line.className = failed ? 'fault-line' : 'hint';
  line.textContent = failed ? `${t.state === 'stopped' ? 'Stopped' : 'Did not finish'}: ${t.said}`
    : t.state === 'done' && shown >= UPD_STEPS.length ? t.said
    : t.queued ? 'Waiting its turn: it starts when one of the other copies or updates finishes.'
    : shown === 2 && t.wait ? (pull ? `This PC is busy (${t.wait}): the new version starts when that is done.` : `${pc} is busy (${t.wait}): the new version starts there when that is done.`) : '';
  const over = failed || (t.state === 'done' && shown >= UPD_STEPS.length);
  $('#upd-keep').hidden = over;
  // Finished or stopped: a Done button (Close when it did not finish), focused once, so Enter closes the window.
  const done = $('#upd-done');
  const was = done.hidden;
  done.hidden = !over;
  done.textContent = failed ? 'Close' : 'Done';
  if (over && was) done.focus();
}

function updBar(frac) {
  const fill = el('div', { class: 'p-fill' });
  fill.style.width = `${Math.round(Math.min(1, frac) * 100)}%`;
  return el('div', { class: 'p-track' }, fill);
}

/**
 * Opens the screen for an update just started. It reads how it goes every half second; the steps on screen move on
 * at most one each 0.7 s, so a fast step is still seen, and never past where the update really is.
 */
/**
 * The steps screen again for an update under way (`id`, as a PC's `updating` gives it): from the PC's card in the left
 * panel, See progress on Network and in its window. Read fresh, so it opens where the update is now.
 */
app.showUpdate = async id => {
  const t = (await api('/api/network/transfers').catch(() => ({ transfers: [] }))).transfers.find(x => x.id === id);
  if (t) app.openUpdate(t);
  else app.refreshPcs?.();
};

app.openUpdate = transfer => {
  let t = transfer;
  let shown = 0;
  let moved = 0;
  clearInterval(updTimer);
  // A pull: this PC ends and starts the new version once it is in; the page opens again when it answers (keep.js
  // waitForRestart: another start time, or the lock screen).
  let before = null;
  let waiting = false;
  const restartSeen = () => {
    if (waiting || before === null) return;
    waiting = true;
    waitForRestart(before);
  };
  if (t.kind === 'pull') void fetch('/api/keep', { cache: 'no-store' }).then(r => r.json()).then(k => void (before = k.startedAt ?? null), () => undefined);
  $('#upd-x').onclick = () => updDlg.close();
  $('#upd-done').onclick = () => updDlg.close();
  drawUpd(t, shown);
  if (!updDlg.open) updDlg.showModal();
  // The PC's card turns its wheel at once (and stops when the window is closed on an update that has ended).
  app.refreshPcs?.();
  updDlg.addEventListener('close', () => app.refreshPcs?.(), { once: true });
  updTimer = setInterval(async () => {
    if (!updDlg.open) return void clearInterval(updTimer);
    try {
      t = (await api('/api/network/transfers')).transfers.find(x => x.id === t.id) ?? t;
    } catch {
      // the next half second asks again; a pull starting this PC's new version: TOMLIN here is ending.
      if (t.kind === 'pull' && t.stage === 'start') restartSeen();
    }
    if (t.kind === 'pull' && t.state === 'done') restartSeen();
    const real = updAt(t);
    // A fault is said at the step it happened in, at once.
    if (t.state === 'failed' || t.state === 'stopped') shown = real;
    else if (shown < real && Date.now() - moved >= 700) {
      shown++;
      moved = Date.now();
    }
    drawUpd(t, shown);
    if (t.state !== 'working' && (t.state !== 'done' || shown >= UPD_STEPS.length)) clearInterval(updTimer);
  }, 500);
};
