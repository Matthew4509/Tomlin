// @ts-check
// Memory test (src/ramtest.ts, src/ramwatch.ts), in a linked Linux node's window on the admin PC (pcs.js, More): what
// that PC's kernel reported about memory errors, and TOMLIN's RAM test of part of its free memory (POST
// /api/network/ram-test). The test runs on that PC, never while it works; work that comes in stops it. This PC follows
// it and writes its result in this PC's log, so closing the window does not lose it. Uses app.js's helpers (el, api)
// and puts its way in on app.ramTest. Not on Windows.
'use strict';

const RAM_EVERY_MS = 5_000;

/** `run` counts each opening: an answer that comes back after a newer one began is dropped. */
const ramUi = { box: /** @type {HTMLDialogElement | null} */ (null), timer: 0, run: 0 };

function ramBox() {
  if (!ramUi.box) {
    // gpu-dlg: the same small window as the Graphics card check (its layout, and dlgx.js's X).
    const box = el('dialog', { class: 'small-dlg gpu-dlg ram-dlg', 'aria-labelledby': 'ram-dlg-title' });
    box.addEventListener('close', () => { clearTimeout(ramUi.timer); ramUi.timer = 0; });
    document.body.append(box);
    ramUi.box = box;
  }
  return ramUi.box;
}

function ramDraw(pcName, ...inside) {
  const box = ramBox();
  box.replaceChildren(el('div', { class: 'help-body' },
    el('h2', { id: 'ram-dlg-title', text: `Memory test: ${pcName}` }),
    ...inside,
    el('div', { class: 'team-actions' }, el('button', { class: 'btn', type: 'button', text: 'Close', onclick: () => box.close() }))));
  if (!box.open) box.showModal();
}

const ramGb = b => `${(b / 2 ** 30).toFixed(b >= 10 * 2 ** 30 ? 0 : 1)} GB`;

/** The test's state in words. */
function ramState(t) {
  if (!t || t.state === 'idle') return 'No test has run there since its TOMLIN started.';
  if (t.state === 'running') return `Testing ${ramGb(t.bytes)} of free memory: pass ${t.pass} of ${t.passes}, ${t.pattern}, ${Math.round((t.done ?? 0) * 100)}% done${t.errors ? `, ${t.errors} error${t.errors === 1 ? '' : 's'} so far` : ''}.`;
  const bad = (Array.isArray(t.bad) ? t.bad : []).slice(0, 3).map(b => `${String(b.pattern)}: wrote ${String(b.wrote)}, read ${String(b.read)}`);
  if (t.state === 'failed') return `The test could not run: ${t.why}`;
  if (t.state === 'stopped') return `Stopped (${t.why}) after ${Math.round((t.done ?? 0) * 100)}%: ${t.errors ? `${t.errors} error${t.errors === 1 ? '' : 's'} so far. ${bad.join('; ')}` : 'no error so far'}.`;
  if (t.errors) return `Errors found: ${t.errors} word${t.errors === 1 ? '' : 's'} read back wrong in ${ramGb(t.tested)}. ${bad.join('; ')}. That PC's RAM is faulty.`;
  return `Passed: ${ramGb(t.tested)} tested, ${t.passes} pass${t.passes === 1 ? '' : 'es'}, no error.`;
}

/** "Memory test…" pressed: that PC is asked what its kernel reported and how its test is. */
async function ramOpen(pc, pcName) {
  clearTimeout(ramUi.timer);
  const run = ++ramUi.run;
  ramDraw(pcName, el('p', { class: 'hint', role: 'status', text: 'Asking that PC…' }));
  /** @type {any} */
  let r;
  try {
    r = await api('/api/network/ram-test', { pc, action: 'state' });
  } catch (e) {
    if (run === ramUi.run) ramDraw(pcName, el('p', { class: 'fault-line', role: 'alert', text: e.message }));
    return;
  }
  if (run !== ramUi.run) return;
  ramShow(pc, pcName, r, run);
}

function ramShow(pc, pcName, r, run) {
  const t = r.test;
  const running = t?.state === 'running';
  const said = el('p', { class: 'hint', role: 'status' });
  const passes = el('select', { id: 'ram-passes', 'aria-label': 'Passes' }, ...[1, 2, 4].map(n => el('option', { value: String(n), text: `${n} pass${n === 1 ? '' : 'es'}` })));
  const start = el('button', { class: 'btn primary', type: 'button', text: 'Start the test', disabled: running });
  const stop = el('button', { class: 'btn', type: 'button', text: 'Stop the test', hidden: !running });
  start.addEventListener('click', async () => {
    start.disabled = true;
    said.textContent = 'Starting…';
    try {
      const a = await api('/api/network/ram-test', { pc, action: 'start', passes: Number(passes.value) });
      if (run === ramUi.run) ramShow(pc, pcName, { ...r, test: a.test }, run);
    } catch (e) {
      said.className = 'fault-line';
      said.textContent = e.message;
      start.disabled = false;
    }
  });
  stop.addEventListener('click', async () => {
    stop.disabled = true;
    try {
      const a = await api('/api/network/ram-test', { pc, action: 'stop' });
      if (run === ramUi.run) ramShow(pc, pcName, { ...r, test: a.test }, run);
    } catch (e) {
      said.className = 'fault-line';
      said.textContent = e.message;
      stop.disabled = false;
    }
  });
  const result = t && (t.errors > 0 || t.state === 'failed');
  ramDraw(pcName,
    el('p', { class: r.watchWarn ? 'fault-line' : 'hint', role: r.watchWarn ? 'alert' : 'status', text: r.watch || 'That PC said nothing about its kernel\'s memory reports.' }),
    el('p', { class: result ? 'fault-line' : 'hint', role: result ? 'alert' : 'status' }, el('strong', { text: ramState(t) })),
    el('p', { class: 'hint', text: 'The test writes patterns over part of that PC\'s free memory and reads them back, on one core. It tests only the memory Linux gives it, not what holds models or Linux itself: free its memory first (More, Free its memory) to test more. It never starts while that PC works, and work that comes in stops it. For a test of every byte, start that PC from a memtest86+ stick: its results stay on its own screen.' }),
    el('div', { class: 'team-actions' }, passes, start, stop),
    said);
  if (running) ramUi.timer = window.setTimeout(() => void ramTick(pc, pcName, run), RAM_EVERY_MS);
}

async function ramTick(pc, pcName, run) {
  if (!ramUi.box?.open || run !== ramUi.run) return;
  /** @type {any} */
  let r = null;
  try {
    r = await api('/api/network/ram-test', { pc, action: 'state' });
  } catch {
    // Not answering for a moment: asked again.
  }
  if (run !== ramUi.run || !ramUi.box?.open) return;
  if (r) ramShow(pc, pcName, r, run);
  else ramUi.timer = window.setTimeout(() => void ramTick(pc, pcName, run), RAM_EVERY_MS);
}

app.ramTest = { open: ramOpen };
