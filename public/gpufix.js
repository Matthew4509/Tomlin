// @ts-check
// Graphics card check and driver fix (src/nvfix.ts), in a linked Linux node's window on the admin PC (pcs.js, More):
// what its NVIDIA card is doing (POST /api/network/gpu-check), why it is not used with CUDA when it is not, and, where
// TOMLIN can help, Fix: NVIDIA's driver put in on that PC by its root helper (POST /api/network/gpu-fix), only after the
// warning below is ticked. While the fix runs, that PC's TOMLIN is stopped, so the check is asked again every 10 s and
// "not reachable" is said as expected. Uses app.js's helpers (el, api) and puts its way in on app.gpuFix.
'use strict';

const GPU_EVERY_MS = 10_000;
/** The longest the window follows a fix (it goes on on that PC if the window is closed). */
const GPU_FOLLOW_MS = 60 * 60_000;

/** `run` counts each opening and each fix followed: an answer that comes back after a newer one began is dropped. */
const gpuUi = { box: /** @type {HTMLDialogElement | null} */ (null), timer: 0, run: 0 };

function gpuBox() {
  if (!gpuUi.box) {
    const box = el('dialog', { class: 'small-dlg gpu-dlg', 'aria-labelledby': 'gpu-dlg-title' });
    box.addEventListener('close', () => { clearTimeout(gpuUi.timer); gpuUi.timer = 0; });
    document.body.append(box);
    gpuUi.box = box;
  }
  return gpuUi.box;
}

/** The window's frame: its title, what goes inside, and Close. */
function gpuDraw(pcName, ...inside) {
  const box = gpuBox();
  box.replaceChildren(el('div', { class: 'help-body' },
    el('h2', { id: 'gpu-dlg-title', text: `Graphics card: ${pcName}` }),
    ...inside,
    el('div', { class: 'team-actions' }, el('button', { class: 'btn', type: 'button', text: 'Close', onclick: () => box.close() }))));
  if (!box.open) box.showModal();
}

/** The finding as lines: its title marked by level, what was found, what to do. */
function gpuFinding(f) {
  const mark = f.level === 'ok' ? 'OK' : f.level === 'none' ? '' : f.level === 'warn' ? 'Note' : 'Fault';
  return [
    el('p', { class: f.level === 'fault' ? 'fault-line' : 'hint', role: f.level === 'fault' ? 'alert' : 'status' }, el('strong', { text: `${mark ? `${mark}: ` : ''}${f.title}` })),
    el('ul', { class: 'gpu-lines' }, ...(Array.isArray(f.lines) ? f.lines : []).map(l => el('li', { text: String(l) }))),
    f.todo ? el('p', { text: f.todo }) : null,
  ];
}

/**
 * The kernel and NVIDIA packages whose old holds TOMLIN released on that installed PC (src/nvfix.ts readReleased), as one
 * line; null when there are none (an older PC sends none).
 */
function gpuReleased(facts) {
  const names = (Array.isArray(facts?.released) ? facts.released : []).filter(x => typeof x === 'string' && /^(?:linux-image-|linux-headers-|linux-kbuild-|nvidia-|libnvidia-|firmware-nvidia-)[a-z0-9.+-]{0,100}$/.test(x)).slice(0, 64);
  return names.length ? el('p', { class: 'hint', text: `TOMLIN released its old holds on: ${names.join(', ')}. Hold any again with: sudo apt-mark hold <name>. After a kernel update, run the Graphics card check again.` }) : null;
}

/** "Graphics card check…" pressed: that PC is asked about its card. */
async function gpuOpen(pc, pcName) {
  // A fix followed before (its tick may be waiting for an answer) stops drawing here.
  clearTimeout(gpuUi.timer);
  const run = ++gpuUi.run;
  gpuDraw(pcName, el('p', { class: 'hint', role: 'status', text: 'Checking its graphics card…' }));
  let r;
  try {
    r = await api('/api/network/gpu-check', { pc });
  } catch (e) {
    if (run === gpuUi.run) gpuDraw(pcName, el('p', { class: 'fault-line', role: 'alert', text: e.message }));
    return;
  }
  if (run !== gpuUi.run) return;
  const f = r.finding ?? {};
  const fixBtn = f.fix && r.canFix ? el('button', { class: 'btn', type: 'button', text: `Fix: install NVIDIA's driver ${f.fix.driver}…`, onclick: () => gpuWarn(pc, pcName, f) }) : null;
  gpuDraw(pcName, ...gpuFinding(f), gpuReleased(r.facts), fixBtn ? el('div', { class: 'team-actions' }, fixBtn) : null);
}

/** The warning before the fix: what it does, step by step, and a tick that must be set. */
function gpuWarn(pc, pcName, f) {
  const tick = el('input', { type: 'checkbox', id: 'gpu-agree' });
  const go = el('button', { class: 'btn primary', type: 'button', text: 'Install the driver', disabled: true });
  const said = el('p', { class: 'hint', role: 'status' });
  tick.addEventListener('change', () => { go.disabled = !tick.checked; });
  go.addEventListener('click', async () => {
    go.disabled = true;
    said.textContent = 'Asking that PC to start…';
    try {
      await api('/api/network/gpu-fix', { pc, agree: true });
      gpuFollow(pc, pcName, Date.now());
    } catch (e) {
      said.className = 'fault-line';
      said.textContent = e.message;
      go.disabled = !tick.checked;
    }
  });
  gpuDraw(pcName,
    el('p', { class: 'fault-line', role: 'alert' }, el('strong', { text: `This changes the graphics driver on "${pcName}", as its administrator, and needs it to reach the internet.` })),
    el('p', { text: 'On that PC, TOMLIN:' }),
    el('ol', { class: 'gpu-lines' }, ...f.fix.steps.map(s => el('li', { text: s }))),
    el('p', { class: 'hint', text: `From: ${f.fix.source}` }),
    el('p', { class: 'hint', text: 'A driver change can leave a PC with no working graphics until it is fixed by hand, though TOMLIN puts Debian\'s driver back when the install fails. A PC with a desktop may need a restart. Its chats and work stop while it runs.' }),
    el('label', { class: 'gpu-agree', for: 'gpu-agree' }, tick, ` I agree: let "${pcName}" download NVIDIA's driver from the internet and install it as administrator.`),
    el('div', { class: 'team-actions' }, go),
    said);
}

/** Follows the fix by checking again every 10 s until it ends (that PC is not reachable while its TOMLIN is stopped). */
function gpuFollow(pc, pcName, t0) {
  clearTimeout(gpuUi.timer);
  const run = ++gpuUi.run;
  const again = () => { gpuUi.timer = window.setTimeout(() => void tick(), GPU_EVERY_MS); };
  const tick = async () => {
    if (!gpuUi.box?.open || run !== gpuUi.run) return;
    const mins = Math.round((Date.now() - t0) / 60_000);
    /** @type {any} */
    let r = null;
    try {
      r = await api('/api/network/gpu-check', { pc });
    } catch {
      // Expected while its TOMLIN is stopped for the driver change.
    }
    // The window opened again (this PC or another) while the look was out: this follow ends, drawing nothing.
    if (run !== gpuUi.run || !gpuUi.box?.open) return;
    const fix = r?.facts?.fix ?? null;
    if (fix && (fix.state === 'done' || fix.state === 'restart' || fix.state === 'failed')) {
      gpuDraw(pcName, el('p', { class: fix.state === 'failed' ? 'fault-line' : 'hint', role: 'status', text: fix.said || fix.state }), ...gpuFinding(r.finding ?? {}));
      return;
    }
    gpuDraw(pcName,
      el('p', { class: 'hint', role: 'status', text: r ? (fix?.said || 'Starting…') : `"${pcName}" is not answering: that is expected while its TOMLIN is stopped for the driver change.` }),
      el('p', { class: 'hint', text: `${mins} minute${mins === 1 ? '' : 's'} so far (it takes 10 to 30). Closing this window does not stop it: open Graphics card check again later.` }));
    if (Date.now() - t0 < GPU_FOLLOW_MS) again();
  };
  void tick();
}

app.gpuFix = { open: gpuOpen };
