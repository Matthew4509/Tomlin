// @ts-check
// The top bar's activity chip, beside the models loaded: while a PC is updating, anything is downloading or waiting in
// a downloads list (this PC's or a linked PC's: src/dlqueue.ts), being backed up, or transferred between PCs or this
// PC's drives. It names the most important one (lib/activity.js): "Updating Z820 · 40% · 2 more". It all runs on the
// servers, so it carries on with this window closed. A press opens the Network activity window: each kind under its
// own heading in that order, with Stop; then the downloads list, one line per download,
// "Z820 · Qwen3-8B-Q4_K_M · 56%" or "pending", with Cancel; finished ones with Download again, and Clear finished.
// One that did not finish (cancelled, stopped, failed) keeps its half-downloaded file so Download again carries on;
// Remove deletes that file and takes the line out. Neither asks for a PIN.
'use strict';

const dlChip = $('#dl-chip');
const dlDlg = $('#dl-dlg');
/** The last lists read: { pcs: [{ pc, pcName, ok, why, canRemove, lines }] }, and the copies between PCs going now. */
/** @type {{ pcs: any[] }} */
let dlLast = { pcs: [] };
let dlCopies = [];
/** This PC's own drive jobs (GET /api/activity/here): a move between its drives, a model backed up to a drive. */
/** @type {{ move: any; backup: any } | null} */
let dlHere = null;
let dlSaid = '';
/** The line whose Remove was pressed and waits for a yes ("<pc>|<id>"): kept here, since the window redraws often. */
let dlAsked = '';
/** The Remove question already drawn (and so read out once, role="alert"): drawn again each 4 s with no alert role. */
let dlAlerted = '';

const dlOpen = x => x.state === 'running' || x.state === 'waiting';
const dlGB = n => (n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 2 ** 20))} MB`);

/** Every PC's lines as one list: the ones running, then the ones pending (in the order added), then the finished ones. */
function dlAll() {
  const all = dlLast.pcs.flatMap(p => p.lines.map(x => ({ ...x, pc: p.pc, pcName: p.pcName, pcOk: p.ok, canRemove: p.pc === 'here' || p.canRemove === true })));
  const rank = x => (x.state === 'running' ? 0 : x.state === 'waiting' ? 1 : 2);
  return all.sort((a, b) => rank(a) - rank(b) || (rank(a) < 2 ? String(a.added).localeCompare(String(b.added)) : String(b.ended).localeCompare(String(a.ended))));
}

async function dlRead() {
  const [lists, net, here] = await Promise.all([api('/api/network/downloads').catch(() => null), api('/api/network/transfers').catch(() => null), api('/api/activity/here').catch(() => null)]);
  if (lists) dlLast = lists;
  dlHere = here;
  // A download a linked PC makes is in its own list (shown once, there); the other copies between PCs are counted here.
  dlCopies = (net?.transfers ?? []).filter(t => t.state === 'working' && t.kind !== 'fetch');
  // The most important job first (lib/activity.js): an update, then a download, a backup, a transfer.
  const chip = actChip(actJobs(dlAll().filter(dlOpen), dlCopies, dlHere));
  dlChip.hidden = !chip && !dlDlg.open;
  if (chip) {
    dlChip.textContent = chip.text;
    dlChip.title = chip.title;
  }
  if (dlDlg.open) dlDraw();
}
app.refreshDownloads = dlRead;

async function dlDo(pc, id, act) {
  try {
    await api('/api/network/download-line', { pc, id, act });
    dlSaid = '';
  } catch (e) {
    dlSaid = e.message;
  }
  await dlRead();
}

/** When, in short: "5 Dec, 2:32 pm" (this year), "5 Dec 2025, 2:32 pm" (another); '' when not known. */
function dlWhen(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime()) || d.getTime() <= 0) return '';
  const day = d.toLocaleDateString([], { day: 'numeric', month: 'short', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
  return `${day}, ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}

function dlLine(x) {
  const running = x.state === 'running';
  // Finished: when it ended; still to come: when it was added.
  const when = dlOpen(x) ? (dlWhen(x.added) ? `added ${dlWhen(x.added)}` : '') : dlWhen(x.ended);
  const pct = running && x.bytes ? Math.floor((x.got / x.bytes) * 100) : 0;
  const fill = el('span', { class: 'dl-fill' });
  fill.style.width = `${pct}%`;
  const key = `${x.pc}|${x.id}`;
  const where = x.pc === 'here' ? 'this PC' : x.pcName;
  const act = dlOpen(x)
    ? el('button', { class: 'btn quiet', type: 'button', 'data-key': `${key}|cancel`, text: 'Cancel', title: running ? 'Stops it and takes it out of the list: the next one starts. What has come is kept, so Download again carries on from it.' : 'Takes it out of the list.', onclick: () => dlDo(x.pc, x.id, 'cancel') })
    : x.state === 'done' || !x.pcOk ? null
    // Remove asks once, on the line itself: the half file may be hours of downloading.
    : dlAsked === key && x.canRemove ? el('span', { class: 'dl-line-acts', role: dlAlerted === key ? 'group' : 'alert', 'aria-label': dlAlerted === key ? `Delete the half-downloaded file from ${where}?` : null },
      el('span', { text: `Delete the half-downloaded file from ${where}?` }),
      el('button', { class: 'btn danger', type: 'button', 'data-key': `${key}|remove-yes`, text: 'Remove', onclick: () => { dlAsked = ''; dlDo(x.pc, x.id, 'remove'); } }),
      el('button', { class: 'btn quiet', type: 'button', 'data-key': `${key}|keep`, text: 'Keep', onclick: () => { dlAsked = ''; dlDraw(); } }))
    : el('span', { class: 'dl-line-acts' },
      // A file of its name already here and not it: Fix now shows both and the choices (dlclash.js). This PC's lines only.
      x.clash && x.pc === 'here' && app.fixClash ? el('button', { class: 'btn primary', type: 'button', 'data-key': `${key}|fix`, text: 'Fix now', title: 'Shows the file already here beside the one wanted, with Delete, Keep and Show in folder.', onclick: () => app.fixClash?.(x.id) }) : null,
      el('button', { class: 'btn quiet', type: 'button', 'data-key': `${key}|again`, text: 'Download again', title: 'Back at the end of the list: it carries on from what it has.', onclick: () => dlDo(x.pc, x.id, 'again') }),
      // No Remove for a linked PC on an older TOMLIN with no door for it: Download again is all it can be asked.
      !x.canRemove ? null : el('button', { class: 'btn quiet', type: 'button', 'data-key': `${key}|remove`, text: 'Remove', title: `Deletes the half-downloaded file from ${where} and takes this line out of the list. No PIN is asked for.`, onclick: () => { dlAsked = key; dlDraw(); /** @type {HTMLElement | null} */ (dlDlg.querySelector(`[data-key="${CSS.escape(`${key}|keep`)}"]`))?.focus(); } }));
  const words = x.state === 'failed' ? `failed: ${x.error}` : running ? `${x.words} of ${dlGB(x.bytes)}` : x.words;
  return el('li', { class: `dl-line is-${x.state}` }, ...[
    el('span', { class: 'dl-line-pc', text: x.pcName }),
    el('span', { class: 'dl-line-name', title: `${x.repo} · into the ${x.where}${x.by && x.by !== 'This PC' ? ` · added by ${x.by}` : ''}`, text: x.name }),
    el('span', { class: x.state === 'failed' ? 'dl-line-words fault-line' : 'dl-line-words', text: words }),
    act ?? el('span'),
    when ? el('span', { class: 'dl-line-when', text: when }) : null,
    running ? el('div', { class: 'dl-track', 'aria-hidden': 'true' }, fill) : null].filter(Boolean));
}

/** Arriving at this PC, or going to the PC named: the words for each kind of copy between PCs (src/jobrun/copies.ts). */
const DL_HERE = ['copy', 'pull', 'bring', 'restore'];
/** Where a copy between PCs goes, in the words of its kind: "Updating Worker PC", "Backing up to Worker PC". */
function dlCopyWhere(t) {
  const here = DL_HERE.includes(t.kind);
  const kind = actKindOf(t);
  if (kind === 'update') return here ? `Updating this PC from ${t.pcName}` : `Updating ${t.pcName}`;
  if (kind === 'backup') return t.kind === 'restore' ? `Restoring to this PC from ${t.pcName}` : `Backing up to ${t.pcName}`;
  return here ? `Transferring to this PC from ${t.pcName}` : `Transferring to ${t.pcName}`;
}
/** One copy between PCs: "Transferring to Worker PC · Qwen3-8B · 34% of 12.0 GB · about 6 min left", with Stop. */
function dlCopyLine(t) {
  const pct = t.bytes ? Math.floor((t.done / t.bytes) * 100) : 0;
  const fill = el('span', { class: 'dl-fill' });
  fill.style.width = `${pct}%`;
  // Its PC went off part way: said, instead of a time left that no longer counts down.
  const words = t.away ? [t.bytes ? `${pct}% of ${dlGB(t.bytes)}` : '', `waiting for ${t.pcName} to come back`].filter(Boolean).join(' · ') : t.bytes ? [`${pct}% of ${dlGB(t.bytes)}`, dlLeft(t)].filter(Boolean).join(' · ') : t.wait || 'starting';
  return el('li', { class: 'dl-line is-running' },
    el('span', { class: 'dl-line-pc', text: dlCopyWhere(t) }),
    el('span', { class: 'dl-line-name', text: t.what }),
    el('span', { class: 'dl-line-words', text: words }),
    // An update has its own steps screen (network.js): opened from here as from the PC's card.
    t.kind === 'update' || t.kind === 'pull' ? el('button', { class: 'btn quiet', type: 'button', 'data-key': `copy|${t.id}|steps`, text: 'See steps', title: 'Shows each step of the update and how far it is.', onclick: () => { dlDlg.close(); app.showUpdate?.(t.id); } }) : null,
    el('button', { class: 'btn quiet', type: 'button', 'data-key': `copy|${t.id}|stop`, text: 'Stop', title: 'Stops it; what has come is kept, and copying it again carries on from there.', onclick: async () => { await api('/api/network/stop', { id: t.id }).catch(e => { dlSaid = e.message; }); await dlRead(); } }),
    el('div', { class: 'dl-track', 'aria-hidden': 'true' }, fill));
}
/**
 * A job on this PC's own drives (lib/activity.js): "This PC · Backing up Qwen3-8B to Archive · 34% of 12.0 GB · 2
 * waiting" or "This PC · Moving Qwen3-8B to D:\\models · 34% of 12.0 GB", with Stop.
 */
function dlDriveLine(j) {
  const x = j.item;
  const pct = x.bytes ? Math.floor((x.got / x.bytes) * 100) : 0;
  const fill = el('span', { class: 'dl-fill' });
  fill.style.width = `${pct}%`;
  const backup = j.src === 'drive-backup';
  const what = backup ? `Backing up ${x.now || 'a model'}${x.to ? ` to ${x.to}` : ''}` : `Moving ${x.now || 'the models'}${x.to ? ` to ${x.to}` : ''}`;
  const words = [x.bytes ? `${pct}% of ${dlGB(x.bytes)}` : 'starting', backup && x.waiting ? `${x.waiting} waiting` : ''].filter(Boolean).join(' · ');
  const stop = async () => { await api(backup ? '/api/backups/stop' : '/api/models/move/stop', {}).catch(e => { dlSaid = e.message; }); await dlRead(); };
  return el('li', { class: 'dl-line is-running' },
    el('span', { class: 'dl-line-pc', text: 'This PC' }),
    el('span', { class: 'dl-line-name', text: what }),
    el('span', { class: 'dl-line-words', text: words }),
    el('button', { class: 'btn quiet', type: 'button', 'data-key': `${j.src}|stop`, text: 'Stop', title: backup ? 'Stops this backup and the ones waiting; the model stays as it is.' : 'Stops the move; each model is still where it was until all of it is in place.', onclick: stop }),
    el('div', { class: 'dl-track', 'aria-hidden': 'true' }, fill));
}
/** Finished, in two parts: the ones that did not finish (failed, stopped, cancelled), five at first, then the newest
 *  downloaded, three at first; See more opens the rest of each and stays open while the window is (it redraws often). */
const DL_PROBLEMS_SHOWN = 5;
const DL_RECENT_SHOWN = 3;
const dlMore = { problems: false, recent: false };
dlDlg.addEventListener('close', () => { dlMore.problems = false; dlMore.recent = false; dlAsked = ''; });
/** A part of Finished: its heading, the first `n` lines, and See more (N more) or See less. */
function dlPart(key, title, lines, n) {
  if (!lines.length) return [];
  const shown = dlMore[key] ? lines : lines.slice(0, n);
  const more = lines.length > n
    ? el('button', { class: 'btn quiet dl-more', type: 'button', 'data-key': `more|${key}`, 'aria-expanded': String(dlMore[key]), text: dlMore[key] ? 'See less' : `See more (${lines.length - n} more)`, onclick: () => { dlMore[key] = !dlMore[key]; dlDraw(); } })
    : null;
  return [el('h4', { class: 'dl-part', text: title }), el('ol', { class: 'dl-lines' }, ...shown.map(dlLine)), more].filter(Boolean);
}

function dlDraw() {
  const all = dlAll();
  const open = all.filter(dlOpen);
  const done = all.filter(x => !dlOpen(x));
  const problems = done.filter(x => x.state !== 'done');
  const recent = done.filter(x => x.state === 'done');
  const off = dlLast.pcs.filter(p => !p.ok && p.why);
  const stay = dlStayOn(dlCopies, open);
  // Each kind under its own heading, the most important first (lib/activity.js); downloads keep their own list below.
  const jobs = actJobs([], dlCopies, dlHere);
  const parts = ACT_ORDER.flatMap(k => {
    if (k === 'download') return open.length ? [
      el('h3', { text: ACT_WORD.download }),
      el('p', { class: 'hint', text: 'From the internet. Each PC works through its own list, one download at a time, even with this PC turned off.' }),
      el('ol', { class: 'dl-lines' }, ...open.map(dlLine))] : [];
    const mine = jobs.filter(j => j.kind === k);
    return mine.length ? [el('h3', { text: ACT_WORD[k] }), el('ol', { class: 'dl-lines' }, ...mine.map(j => (j.src === 'copy' ? dlCopyLine(j.item) : dlDriveLine(j))))] : [];
  });
  // null for a part left out (el and replaceChildren would write it as text).
  // The window is drawn again every 4 s while open: the keyboard stays on the same button (each has a data-key).
  keepPlace(dlDlg, () => dlDlg.replaceChildren(...[
    // The title with an X at the top right; Close stays at the foot.
    el('div', { class: 'dlg-top dl-top' }, el('h2', { id: 'dl-title', text: 'Network activity' }),
      el('button', { class: 'btn quiet dlg-x', type: 'button', 'data-key': 'dl-x', text: '✕', title: 'Close', 'aria-label': 'Close', onclick: () => dlDlg.close() })),
    // What must stay on for it, first: so a PC is not switched off part way through a copy.
    stay.length ? el('p', { class: 'dl-stay' }, 'This runs in the background. Other PCs can be used or turned off, as long as these stay on: ', el('b', { text: stay.join(', ') }), '.') : null,
    !parts.length ? el('p', { class: 'hint', text: 'Nothing is updating, downloading, backing up or being transferred.' }) : null,
    ...parts,
    ...off.map(p => el('p', { class: 'hint', text: `${p.pcName}: ${p.why}` })),
    done.length ? el('h3', { text: 'Finished' }) : null,
    ...dlPart('problems', 'Did not finish', problems, DL_PROBLEMS_SHOWN),
    // A line between the two parts, to break the window up a little.
    problems.length && recent.length ? el('hr', { class: 'dl-break' }) : null,
    ...dlPart('recent', 'Downloaded', recent, DL_RECENT_SHOWN),
    dlSaid ? el('p', { class: 'fault-line', role: 'alert', text: dlSaid }) : null,
    el('div', { class: 'team-actions' }, ...[
      done.length ? el('button', { class: 'btn quiet', type: 'button', 'data-key': 'dl-clear', text: 'Clear finished', onclick: async () => { for (const p of new Set(done.filter(x => x.pcOk).map(x => x.pc))) await dlDo(p, '', 'clear'); } }) : null,
      el('button', { class: 'btn primary', type: 'button', 'data-key': 'dl-close', text: 'Close', onclick: () => dlDlg.close() })].filter(Boolean))].filter(Boolean)));
  dlAlerted = dlAsked;
}

dlChip.addEventListener('click', async () => {
  dlDraw();
  if (!dlDlg.open) dlDlg.showModal();
  await dlRead();
});
dlRead();
setInterval(() => {
  if (!document.hidden) dlRead();
}, 4000);
