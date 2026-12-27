// @ts-check
// Install onto a drive (PLAN.md, phase D3), in a linked stick's window on the admin PC (pcs.js, More): its drives as the
// stick reads them (POST /api/network/drive-list), the warning naming the drive picked, in plain words, and a
// box that must hold eraseall, then the install's progress pop-up (the Mint pop-up's look, usb.js), which follows the
// install through this PC's transfers list (GET /api/network/transfers, kind 'drive-install'), so closing the window
// never stops it. Uses app.js's helpers (el, api) and puts its ways in on app.driveInstall.
'use strict';

/** The words shown before a drive is wiped. */
const DRIVE_WARN = 'This will install to the drive, and wipe all files, if you agree type in eraseall';
/** The word that must be typed. The server checks it again. */
const DRIVE_WORD = 'eraseall';
const DRIVE_SECURE = "Secure Boot is on: turn it off in this PC's setup first, or it will not start from the drive.";

/**
 * Typed exactly eraseall, in lower case. Spaces before or after are let go (a stray space from a paste is not a
 * different answer); capitals, a space inside, or anything more are not.
 */
const driveWordOk = text => String(text ?? '').trim() === DRIVE_WORD;

/**
 * One install, as this PC's transfers list says it, read for the pop-up. Kept in this one place, so the names the
 * install's transfer gives (src/jobrun, D2) are matched here only. Read:
 * - state: 'working', then 'done', or 'failed' / 'stopped'; said: its last words ("Installed", or "It stopped at step
 *   n of N: name. why");
 * - the step: step, steps and stepName as numbers and words, else stage as words ("Step 3 of 9: Copying the system");
 * - how far: done of bytes, else done as a share (0 to 1) when bytes is 0, else the steps done.
 * No transfer (`null`): this PC lost it (TOMLIN here was started again), which says nothing of the install itself.
 * @param {any} t
 * @returns {{ end: '' | 'done' | 'failed', step: number, steps: number, name: string, pct: number, said: string }}
 */
function driveRead(t) {
  if (!t) return { end: 'failed', step: 0, steps: 0, name: '', pct: 0, said: "This PC lost track of the install (TOMLIN here was started again while it ran). That PC's own screen says how it ended." };
  let step = Number(t.step) || 0;
  let steps = Number(t.steps) || 0;
  let name = typeof t.stepName === 'string' ? t.stepName : '';
  if (!steps) {
    // The server sends the words in `step` ("Step 4 of 9: Copy the system"); `stage` kept for older shapes.
    const m = /^Step (\d+) of (\d+): (.+?)\.?$/.exec(String(typeof t.step === 'string' ? t.step : t.stage ?? '').trim());
    if (m) [step, steps, name] = [Number(m[1]), Number(m[2]), m[3]];
  }
  const done = Number(t.done) || 0;
  const bytes = Number(t.bytes) || 0;
  const share = bytes > 0 ? done / bytes : done > 0 && done <= 1 ? done : steps ? (step - 1) / steps : 0;
  const end = t.state === 'done' ? 'done' : t.state === 'failed' || t.state === 'stopped' ? 'failed' : '';
  const pct = end === 'done' ? 100 : Math.max(0, Math.min(100, Math.round(share * 100)));
  return { end, step, steps, name, pct, said: typeof t.said === 'string' ? t.said : '' };
}

/** "Step 3 of 9: Copying the system", or a word while it starts. */
const driveStepWords = r => (r.steps ? `Step ${r.step} of ${r.steps}: ${r.name}` : 'Starting');

/** What a drive is, in one line: model, size, serial. */
const driveName = d => [d.model || 'A drive with no model name', d.sizeWords, d.serial ? `serial ${d.serial}` : ''].filter(Boolean).join(', ');

/** What is on a drive: its holds words, and each part with its kind, label and size. */
function driveOnIt(d) {
  const parts = (Array.isArray(d.parts) ? d.parts : []).map(p => [p.path, p.fstype || 'no file system', p.label ? `"${p.label}"` : '', p.size ? driveSize(p.size) : ''].filter(Boolean).join(' '));
  return `${d.holds || 'Nothing that can be read'}${parts.length ? ` (${parts.join('; ')})` : ''}`;
}

/** A size as drive makers count it (10^9 bytes a GB), as the drive list's sizeWords. */
const driveSize = n => (n >= 1e12 ? `${(n / 1e12).toFixed(1)} TB` : n >= 1e9 ? `${Math.round(n / 1e9)} GB` : `${Math.max(1, Math.round(n / 1e6))} MB`);

/**
 * The installs this page knows of, by PC: the transfer's id and the drive's model (for "Installed onto <model>").
 * `pop`: the pop-up; `pc`: the PC it shows; `shut`: closed by its button while that install runs.
 */
const driveUi = { runs: /** @type {Record<string, { id: string, model: string, t: any }>} */ ({}), pop: /** @type {HTMLDialogElement | null} */ (null), pc: '', timer: 0, shut: false, ask: /** @type {HTMLDialogElement | null} */ (null) };

/** The install running for that PC as this page last read it, or null. */
const driveRunning = pc => {
  const run = driveUi.runs[pc];
  return run && !driveRead(run.t).end ? run : null;
};

/** The window that lists the drives, made once. */
function driveAskBox() {
  if (!driveUi.ask) {
    const box = el('dialog', { class: 'small-dlg drive-dlg', 'aria-labelledby': 'drive-dlg-title' });
    document.body.append(box);
    driveUi.ask = box;
  }
  return driveUi.ask;
}

/** Counts each "Install onto a drive…" press: only the answer to the last one is drawn into the shared box. */
let driveAsked = 0;

/** "Install onto a drive…" pressed: that PC is asked for its drives, and they are listed to pick one. */
async function driveOpen(pc, pcName) {
  const box = driveAskBox();
  // Two PCs' Install onto a drive pressed one after the other: the first PC's late answer must not take the box
  // (the heading and the drive picked would silently be that PC's).
  const turn = ++driveAsked;
  const close = el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => box.close() });
  box.replaceChildren(el('div', { class: 'help-body' },
    el('h2', { id: 'drive-dlg-title', text: `Install onto a drive: ${pcName}` }),
    el('p', { class: 'hint', role: 'status', text: 'Reading its drives…' }),
    el('div', { class: 'team-actions' }, close)));
  if (!box.open) box.showModal();
  let list;
  try {
    list = await api('/api/network/drive-list', { pc });
  } catch (e) {
    if (turn !== driveAsked) return;
    box.replaceChildren(el('div', { class: 'help-body' },
      el('h2', { id: 'drive-dlg-title', text: `Install onto a drive: ${pcName}` }),
      el('p', { class: 'fault-line', role: 'alert', text: e.message }),
      el('div', { class: 'team-actions' }, close)));
    return;
  }
  if (turn !== driveAsked) return;
  driveListDraw(box, pc, list);
}

/** The drives listed: each allowed one is a button; a refused one is greyed with its reason and cannot be picked. */
function driveListDraw(box, pc, list) {
  const name = list.pcName || 'that PC';
  const drives = Array.isArray(list.drives) ? list.drives : [];
  const rows = drives.map(d => {
    const lines = [
      el('strong', { class: 'drive-row-name', text: driveName(d) }),
      el('span', { class: 'drive-row-on', text: `On it: ${driveOnIt(d)}` }),
      d.ok && d.note ? el('span', { class: 'hint', text: d.note }) : null,
      !d.ok ? el('span', { class: 'drive-row-why', text: `Not offered: ${d.why || 'TOMLIN cannot install onto this drive.'}` }) : null,
    ];
    const row = el('button', { class: `drive-row${d.ok ? '' : ' drive-off'}`, type: 'button', 'data-path': d.path, 'aria-disabled': d.ok ? 'false' : 'true', onclick: () => { if (d.ok) driveWarnDraw(box, pc, list, d); } }, ...lines);
    row.disabled = !d.ok;
    return row;
  });
  const close = el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => box.close() });
  box.replaceChildren(el('div', { class: 'help-body' },
    el('h2', { id: 'drive-dlg-title', text: `Install onto a drive: ${name}` }),
    list.why ? el('p', { class: 'fault-line', role: 'alert', text: list.why }) : null,
    list.secureBoot === true ? el('p', { class: 'fault-line', text: DRIVE_SECURE }) : null,
    el('p', { class: 'hint', text: 'Pick the drive to put TOMLIN on. Everything on it is wiped. Its own setup (the boot order) is not changed: once it is done, take the stick out and restart that PC.' }),
    rows.length ? el('div', { class: 'drive-rows', role: 'group', 'aria-label': `The drives of ${name}` }, ...rows) : el('p', { class: 'hint', text: `${name} has no drive TOMLIN can see.` }),
    el('div', { class: 'team-actions' }, close)));
}

/** A drive picked: the warning naming it, the words above, and the box for eraseall. */
function driveWarnDraw(box, pc, list, d) {
  const name = list.pcName || 'that PC';
  const input = el('input', { type: 'text', class: 'drive-word', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Type eraseall to agree' });
  const fault = el('p', { class: 'fault-line', role: 'alert', hidden: true });
  // Off unless ticked: one install stick for many PCs would otherwise put a copy of every model on each of them.
  const n = list.models?.count ?? 0;
  const copy = n ? el('input', { type: 'checkbox', 'data-key': 'drive-copy-models' }) : null;
  const copyRow = copy ? el('label', { class: 'drive-copy' }, copy, ` Also copy the stick's ${n === 1 ? 'model' : `${n} models`} to the drive (${(list.models.bytes / 1e9).toFixed(1)} GB)`) : null;
  const go = el('button', { class: 'btn danger', type: 'button', text: 'Install' });
  go.disabled = true;
  input.addEventListener('input', () => { go.disabled = !driveWordOk(input.value); });
  go.onclick = async () => {
    if (!driveWordOk(input.value)) return;
    go.disabled = true;
    fault.hidden = true;
    try {
      const r = await api('/api/network/drive-install', { pc, path: d.path, serial: d.serial, word: input.value.trim(), ...(copy?.checked ? { models: true } : {}) });
      if (!r?.started || !r.id) throw new Error(r?.error || 'The install did not start.');
      driveUi.runs[pc] = { id: String(r.id), model: d.model || driveName(d), t: { state: 'working', id: r.id } };
      box.close();
      drivePopShow(pc);
    } catch (e) {
      fault.textContent = e.message;
      fault.hidden = false;
      go.disabled = !driveWordOk(input.value);
    }
  };
  const back = el('button', { class: 'btn', type: 'button', text: 'Back', onclick: () => driveListDraw(box, pc, list) });
  const close = el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => box.close() });
  box.replaceChildren(el('div', { class: 'help-body' },
    el('h2', { id: 'drive-dlg-title', text: `Install onto a drive: ${name}` }),
    el('p', {}, 'The drive: ', el('strong', { text: driveName(d) }), '.'),
    el('p', { text: `On it now: ${driveOnIt(d)}.` }),
    d.note ? el('p', { class: 'hint', text: d.note }) : null,
    list.secureBoot === true ? el('p', { class: 'fault-line', text: DRIVE_SECURE }) : null,
    el('p', { class: 'drive-warn', text: DRIVE_WARN }),
    copyRow,
    copyRow ? el('p', { class: 'hint', text: 'Left off, the drive gets no copy: it is sent models later as any PC is. Tick it only for PCs that should keep their own.' }) : null,
    input,
    fault,
    el('div', { class: 'team-actions' }, back, close, go)));
  input.focus();
}

/** The progress pop-up for that PC's install: opened when it starts, from More, and when its window opens while it runs. */
function drivePopShow(pc) {
  if (!driveUi.pop) {
    const box = el('dialog', { class: 'small-dlg usb-pop drive-pop', 'aria-labelledby': 'drive-pop-title' });
    // Closed by its button or Esc: the install goes on; Show install progress (More) opens it again.
    box.addEventListener('close', () => { driveUi.shut = true; });
    document.body.append(box);
    driveUi.pop = box;
  }
  driveUi.pc = pc;
  driveUi.shut = false;
  drivePopDraw();
  if (!driveUi.pop.open) driveUi.pop.showModal();
  driveFollow();
}

function drivePopDraw() {
  const box = driveUi.pop;
  const run = driveUi.runs[driveUi.pc];
  if (!box || !run) return;
  const r = driveRead(run.t);
  const close = el('button', { class: 'btn primary', type: 'button', text: 'Close', onclick: () => box.close() });
  box.replaceChildren(el('div', { class: 'help-body' },
    el('h2', { id: 'drive-pop-title', text: !r.end ? 'Installing onto a drive' : r.end === 'done' ? 'Installed' : 'Install stopped' }),
    // Done: "Installed" large, in green. Stopped: where and why in red.
    r.end === 'done' ? el('p', { class: 'drive-done', role: 'status' }, el('span', { class: 'usb-done-word', text: `Installed onto ${run.model}.` }), ' Take the stick out and restart that PC.')
    : r.end ? el('p', { class: 'fault-line', role: 'alert', text: /^It stopped at /.test(r.said) || !r.steps ? r.said || 'It stopped.' : `It stopped at ${driveStepWords(r).replace(/^Step/, 'step')}. ${r.said}` })
    : el('p', { class: 'usb-pop-now', role: 'status', 'aria-live': 'polite' }, el('strong', { text: driveStepWords(r) }), '…'),
    !r.end ? el('progress', { max: '100', value: String(r.pct), 'aria-label': `Install, ${r.pct}% done` }) : null,
    !r.end ? el('p', { class: 'hint', text: `${r.pct}% done` }) : null,
    !r.end ? el('p', { text: 'You can close this window, it will continue in the background.' }) : null,
    el('div', { class: 'team-actions' }, close)));
}

/** Asks this PC's transfers list every 2 s while an install this page knows of runs, and draws the pop-up. */
function driveFollow() {
  clearTimeout(driveUi.timer);
  if (!Object.keys(driveUi.runs).some(pc => driveRunning(pc))) return;
  driveUi.timer = setTimeout(async () => {
    /** @type {any} */
    let list = null;
    try {
      list = (await api('/api/network/transfers')).transfers;
    } catch {
      // TOMLIN did not answer just now: asked again.
    }
    if (Array.isArray(list)) {
      for (const [pc, run] of Object.entries(driveUi.runs)) {
        if (!driveRunning(pc)) continue;
        const t = list.find(x => x && x.id === run.id) ?? null;
        run.t = t;
        // Ended while its pop-up was closed: opened once more, to say Installed or where it stopped.
        if (driveRead(t).end && driveUi.shut && driveUi.pc === pc) drivePopShow(pc);
      }
    }
    if (driveUi.pop?.open) drivePopDraw();
    driveFollow();
  }, 2000);
}

/** A stick's window opened: an install running for it (started from any page of this PC) shows its pop-up. */
async function driveWatch(pc) {
  let list;
  try {
    list = (await api('/api/network/transfers')).transfers;
  } catch {
    return;
  }
  const t = (Array.isArray(list) ? list : []).filter(x => x && x.kind === 'drive-install' && x.pc === pc && x.state === 'working').at(-1);
  if (!t) return;
  const known = driveUi.runs[pc];
  driveUi.runs[pc] = { id: String(t.id), model: known?.id === t.id ? known.model : String(t.what ?? '').replace(/^Install onto (a drive: )?/i, '') || 'the drive', t };
  drivePopShow(pc);
}

app.driveInstall = { open: driveOpen, show: drivePopShow, running: driveRunning, watch: driveWatch };
