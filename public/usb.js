// @ts-check
// Settings, Bootable USB: run TOMLIN on a diskless node. Four yellow steps (get Rufus; get the ISO and the parts; image
// the stick with Rufus; pick it and Mint), the admin key above them, the list of sticks minted here with when each was last seen, and the kinds of hardware the linked PCs have
// with the best run settings found for each. The server does the work (src/server/usb.ts); this page draws what it
// says and asks again every second while a download or Mint runs. Uses app.js's helpers (el, api, $) and mute.js's
// showSettingsPage.

/** `view` is the /api/usb answer and `kinds` the PC kinds read from a stick (server shapes). */
const usbUi = { view: /** @type {any} */ (null), timer: 0, drive: '', picked: false, said: '', loadFault: false, takeFor: '', kinds: /** @type {any[] | null} */ (null), kindsSaid: '', rate: {}, minting: false, starting: false, popShut: false, pop: /** @type {HTMLDialogElement | null} */ (null),
  /** Copy model to USB: open for which drive, Text or Image, the rows last read, the ticked ids, its words. */
  models: /** @type {{ drive: string, kind: 'text' | 'image', rows: any[] | null, free: number | null, picked: Set<string>, said: string, seen?: string } | null} */ (null),
  /** Take TOMLIN off the stick asked about, for this drive: the question is kept over the page's draws until answered. */
  removeAsk: '',
  /** The Mint pop-up's changing parts, by its shape (done, and the fault): updated in place while the shape stays. */
  popParts: /** @type {{ shape: string, head: HTMLElement, step: HTMLElement | null, bar: HTMLProgressElement | null, hint: HTMLElement | null } | null} */ (null) };

/** The tune a stick plays once TOMLIN has started there: tools/usbnode/tune.sh's "notes ok", in Hz and seconds. */
const STARTUP_TUNE = [[659, 0.09], [784, 0.09], [1047, 0.15]];
/** One AudioContext for the listen button, made on the first press (a browser lets sound start only from a press). */
let usbTuneCtx = /** @type {AudioContext | null} */ (null);
/** Plays STARTUP_TUNE here, as a square wave, near the PC speaker's sound. Nothing when the browser has no sound. */
function usbPlayTune() {
  try {
    const ctx = (usbTuneCtx ??= new AudioContext());
    if (ctx.state === 'suspended') void ctx.resume();
    let at = ctx.currentTime + 0.03;
    for (const [freq, len] of STARTUP_TUNE) {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = 'square';
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.08, at);
      g.gain.setValueAtTime(0.08, at + len - 0.01);
      g.gain.linearRampToValueAtTime(0, at + len);
      o.connect(g).connect(ctx.destination);
      o.start(at);
      o.stop(at + len + 0.02);
      at += len;
    }
  } catch {
    // No sound on this browser: the hint under the tick still says what is played.
  }
}
/** A small speaker with sound waves, for the listen button. */
function usbSpeakerIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: 16, height: 16, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' })) svg.setAttribute(k, String(v));
  for (const d of ['M11 5L6 9H3v6h3l5 4z', 'M15.5 8.5a5 5 0 0 1 0 7', 'M18.5 5.5a9 9 0 0 1 0 13']) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

const usbMb = n => (n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 2 ** 20))} MB`);
const usbStep = (n, title, ...body) => el('section', { class: 'set-part usb-step', 'aria-label': `Step ${n}: ${title}` },
  el('h3', {}, el('span', { class: 'hs-step', 'aria-hidden': 'true', text: String(n) }), title),
  el('div', { class: 'set-card usb-card' }, ...body));

async function usbDo(body, after) {
  try {
    const r = await api('/api/usb', body);
    usbUi.said = '';
    usbUi.loadFault = false;
    if (r.key !== undefined) usbUi.view = r;
    after?.(r);
  } catch (e) {
    usbUi.said = e.message;
    usbUi.loadFault = false;
  }
  await usbLoad();
}

/** True while the keyboard is in a text box or the drive list on this page: the 5 s look does not draw over it. */
function usbTyping() {
  const a = /** @type {HTMLInputElement | null} */ (document.activeElement);
  if (!a?.closest?.('#usb-page')) return false;
  return a.tagName === 'SELECT' || a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && a.type !== 'checkbox');
}

/** `poll`: asked by the page's own timer, not after a press (then the page is drawn whatever has focus). */
async function usbLoad(poll = false) {
  try {
    usbUi.view = await api('/api/usb');
    // A fault of an earlier look goes once a look works (a press's own fault stays until the next press).
    if (usbUi.loadFault) usbUi.said = '';
    usbUi.loadFault = false;
  } catch (e) {
    usbUi.said = e.message;
    usbUi.loadFault = true;
  }
  // The next look is set before drawing, so a fault while drawing never leaves the page stuck on "working…".
  clearTimeout(usbUi.timer);
  // While a download or Mint runs, its lines are asked for every second; the drive list every 5 s while the page is open.
  const going = Object.values(usbUi.view?.tasks ?? {}).some(t => t && !t.done);
  if (homeUi.view === 'usb') usbUi.timer = setTimeout(() => usbLoad(true), going ? 1000 : 5000);
  // A name being typed, or the drive list open: not drawn over (it is drawn at the next look once focus leaves it).
  if (!(poll && usbTyping())) usbDraw();
  // A Mint running shows its progress pop-up (unless closed for this run; Show progress opens it again). A Mint this page
  // watched run opens it once more at its end, to say done or where it stopped. Mint runs in the server's "stick" lane
  // (src/server/usb.ts), shared with taking TOMLIN off a stick.
  const mint = usbMint();
  if (mint && !mint.done) {
    usbUi.minting = true;
    if (!usbUi.popShut) usbPopShow();
  } else if (usbUi.minting && mint?.done) {
    usbUi.minting = false;
    usbPopShow();
  }
  if (usbUi.pop?.open) usbPopDraw();
}

/** The Mint in the stick lane (running, or the last one), or null. */
const usbMint = () => (usbUi.view?.tasks?.stick?.kind === 'mint' ? usbUi.view.tasks.stick : null);

/** Mint's share done overall: its steps, and the bytes done within the step it is on. Null before its first step. */
function usbMintPct(t) {
  if (t.done && !t.error) return 100;
  if (!t.steps) return null;
  const inStep = t.of ? Math.min(1, t.got / t.of) : 0;
  return Math.min(100, Math.round(((t.step - 1 + inStep) / t.steps) * 100));
}

/** "Step 3 of 6: Copying Node.js and the chat runners onto the stick", or a word while it starts. */
const usbStepWords = t => (t.steps ? `Step ${t.step} of ${t.steps}: ${t.stepName}` : 'Starting');

/** Mint's progress pop-up: opened when Mint is pressed, and whenever a Mint is running as the page draws. */
function usbPopShow() {
  if (!usbUi.pop) {
    const box = el('dialog', { class: 'small-dlg usb-pop', 'aria-labelledby': 'usb-pop-title' });
    // Closed by its button or Esc: the Mint goes on, the small status stays on the page with Show progress beside it.
    box.addEventListener('close', () => { usbUi.popShut = true; });
    document.body.append(box);
    usbUi.pop = box;
  }
  usbUi.popShut = false;
  usbPopDraw();
  if (!usbUi.pop.open) usbUi.pop.showModal();
}

function usbPopDraw() {
  const box = usbUi.pop;
  if (!box) return;
  const t = (!usbUi.starting && usbMint()) || { done: false, error: '', step: 0, steps: 0, stepName: '', got: 0, of: 0, lines: [] };
  const pct = usbMintPct(t);
  const pace = !t.done && t.of ? usbPace(t) : '';
  const title = !t.done ? 'Minting the stick' : t.error ? 'Mint stopped' : 'Mint is done';
  const hintText = `${pct ?? 0}% done${!t.done && t.of ? ` · this step ${usbMb(t.got)} of ${usbMb(t.of)}` : ''}${pace ? ` · ${pace}` : ''}`;
  // Drawn each second while a Mint runs: while it is the same kind of window (running, done, stopped with this fault)
  // only its words and bar change, so Close and the place a screen reader is at stay as they are.
  const shape = JSON.stringify([t.done, t.error ?? '']);
  const parts = usbUi.popParts;
  if (parts && parts.shape === shape && box.contains(parts.head)) {
    parts.head.textContent = title;
    if (parts.step) parts.step.textContent = usbStepWords(t);
    if (parts.bar) {
      parts.bar.value = pct ?? 0;
      parts.bar.setAttribute('aria-label', `Mint, ${pct ?? 0}% done`);
    }
    if (parts.hint) parts.hint.textContent = hintText;
    return;
  }
  const close = el('button', { class: 'btn primary', type: 'button', 'data-key': 'usb-pop-close', text: 'Close', onclick: () => box.close() });
  const head = el('h2', { id: 'usb-pop-title', text: title });
  const step = !t.done ? el('strong', { text: usbStepWords(t) }) : null;
  const bar = /** @type {HTMLProgressElement | null} */ (!t.done || !t.error ? el('progress', { max: '100', value: String(pct ?? 0), 'aria-label': `Mint, ${pct ?? 0}% done` }) : null);
  const hint = !t.done || !t.error ? el('p', { class: 'hint', text: hintText }) : null;
  usbUi.popParts = { shape, head, step, bar, hint };
  // Another kind of window (it started, ended or stopped): drawn anew, the keyboard kept on Close.
  keepPlace(box, () => box.replaceChildren(el('div', { class: 'help-body' },
    head,
    // Done: "done" in green. Stopped: the fault in red, with the step it stopped at.
    t.done && !t.error ? el('p', { class: 'usb-done' }, 'Mint: ', el('span', { class: 'usb-done-word', text: 'done' }), '. The stick is ready to be used.')
    : t.done ? el('p', { class: 'fault-line', role: 'alert', text: `It stopped at ${t.steps ? usbStepWords(t).replace(/^Step/, 'step') : 'the start'}. ${t.error}` })
    : el('p', { class: 'usb-pop-now', role: 'status', 'aria-live': 'polite' }, step, '…'),
    bar,
    hint,
    !t.done ? el('p', { text: 'You can close this window, it will continue in the background.' }) : null,
    el('div', { class: 'team-actions' }, close))));
}

/** Mint pressed: the progress pop-up opens at once (saying it is starting), then follows the Mint the server begins. */
async function usbMintGo(body) {
  usbUi.minting = false;
  usbUi.starting = true;
  usbPopShow();
  await usbDo(body, r => {
    usbUi.starting = false;
    if (r?.started) usbUi.minting = true;
  });
  // Refused (said in red on the page): the pop-up closes, as no Mint started.
  if (usbUi.starting) {
    usbUi.starting = false;
    usbUi.pop?.close();
  }
}

/** The admin key: made once here, and never shown or written to a stick. */
function usbKeyCard(v) {
  const again = el('details', { class: 'usb-other' }, el('summary', { text: 'Lost this PC\'s key, or moving to a new admin PC?' }),
    el('p', { class: 'hint', text: 'A new admin key cannot link any stick minted with this one. Every stick has to be minted again here, and the list below starts empty.' }),
    el('div', { class: 'usb-row' }, el('button', { class: 'btn', type: 'button', 'data-key': 'usb-key-new', text: 'Make a new admin key', onclick: () => { if (confirm('Make a new admin key? Every stick minted with the old one must be minted again before this PC can link it.')) usbDo({ action: 'key-make', again: true }); } })));
  return el('section', { class: 'set-part', 'aria-labelledby': 'usb-key-title' },
    el('h3', { id: 'usb-key-title', text: 'Admin key' }),
    el('div', { class: 'set-card usb-card' },
      v.key
        ? el('p', {}, `This PC holds the admin key (tag ${v.tag}). It never leaves this PC and is never written to a stick. Each stick gets an identity of its own at Mint, so a stick links only to this PC, this PC links only to the sticks on its list below, and a lost or copied stick is no use to anyone else.`)
        : el('p', {}, 'An admin key ties the USB to your admin account, and allows you, and only you, to send work to the machine'),
      v.key ? again : el('div', { class: 'usb-row' }, el('button', { class: 'btn primary', type: 'button', 'data-key': 'usb-key-make', text: 'Make the admin key', onclick: () => usbDo({ action: 'key-make' }) }))));
}

/** "5 minutes ago" for a time, or "never". */
function usbAgo(at) {
  if (!at) return 'never';
  const s = Math.max(0, (Date.now() - Date.parse(at)) / 1000);
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)} minutes ago`;
  if (s < 129600) return `${Math.round(s / 3600)} hours ago`;
  return `${Math.round(s / 86400)} days ago (${new Date(at).toLocaleDateString()})`;
}

/** Every stick minted here: which PC it is, when last seen, and Mark lost (or Found). */
function usbSticksPart(v) {
  const list = v.sticks ?? [];
  if (!list.length) return null;
  const row = s => el('tr', { 'data-stick': s.id, class: s.lost ? 'usb-lost' : '' },
    el('td', {}, el('strong', { text: s.name }), el('span', { class: 'hint', text: ` ${s.shown}` })),
    el('td', { text: `${new Date(s.at).toLocaleDateString()}${s.drive ? `, ${s.drive}` : ''}` }),
    el('td', { text: s.lost ? 'Marked lost' : s.pcName ? `${s.pcName}${s.on ? ' (answering now)' : ''}` : s.pc ? 'Linked, not answering now' : 'Not linked yet' }),
    el('td', { text: usbAgo(s.lastSeen) }),
    el('td', {}, s.lost
      ? el('button', { class: 'btn', type: 'button', text: 'Found', title: 'It may link again', onclick: () => usbDo({ action: 'stick-found', id: s.id }) })
      : el('button', { class: 'btn', type: 'button', text: 'Mark lost', title: 'Never linked again, and its link here is removed', onclick: () => { if (confirm(`Mark "${s.name}" (${s.shown}) lost? This PC removes its link and will not link it again until you press Found.`)) usbDo({ action: 'stick-lost', id: s.id }); } })),
    el('td', {}, el('button', { class: 'icon-btn', type: 'button', title: 'Remove this stick from the list', 'aria-label': `Remove ${s.name} (${s.shown}) from the list`, onclick: () => { if (confirm('Are you sure? This removes the PC that was connected.')) usbDo({ action: 'stick-delete', id: s.id }); } }, trashIcon())));
  return el('section', { class: 'set-part', 'aria-labelledby': 'usb-sticks-title' },
    el('h3', { id: 'usb-sticks-title', text: `Sticks minted here (${list.length})` }),
    el('div', { class: 'set-card usb-card' },
      el('p', { class: 'hint', text: 'Last seen is when this PC last heard from the PC started from the stick, linked or found by a scan. Mark a stick lost if it goes missing: a copy of it then reaches nothing.' }),
      // In a scroll box: on a phone the table is wider than its card, and Mark lost and the bin were cut off (UI walk P2-4).
      el('div', { class: 'table-wrap' }, el('table', { class: 'set-table usb-sticks' },
        el('thead', {}, el('tr', {}, el('th', { text: 'Stick' }), el('th', { text: 'Minted' }), el('th', { text: 'PC' }), el('th', { text: 'Last seen' }), el('th', {}), el('th', {}))),
        el('tbody', {}, ...list.map(row))))));
}

/** How fast a download goes, from the bytes seen each second (smoothed), and the time left at that speed. */
function usbPace(t) {
  if (!t || t.done || !t.of) return t && (usbUi.rate[t.kind] = null), '';
  const now = Date.now();
  const r = usbUi.rate[t.kind];
  if (!r || t.got < r.got) {
    usbUi.rate[t.kind] = { at: now, got: t.got, speed: 0 };
    return 'working out the time left…';
  }
  const secs = (now - r.at) / 1000;
  if (secs >= 0.8) {
    const now1 = (t.got - r.got) / secs;
    r.speed = r.speed ? r.speed * 0.7 + now1 * 0.3 : now1;
    r.at = now;
    r.got = t.got;
  }
  if (!r.speed) return 'working out the time left…';
  const left = (t.of - t.got) / r.speed;
  const time = left < 60 ? 'under a minute' : left < 3600 ? `about ${Math.round(left / 60)} min` : `about ${Math.floor(left / 3600)} h ${Math.round((left % 3600) / 60)} min`;
  return `${usbMb(r.speed)}/s, ${time} left`;
}

/** The download or Mint running now (or the last one): a bar, its speed and time left, and its lines. */
/** How many of a download's or Mint's lines its box shows (the newest). */
const USB_LINES_SHOWN = 5;

function usbTaskBox(t) {
  if (!t) return null;
  const mint = t.kind === 'mint';
  // Mint's bar is overall (its steps, and the bytes within the step); a download's is its bytes.
  const pct = mint ? usbMintPct(t) : t.of ? Math.min(100, Math.round((t.got / t.of) * 100)) : null;
  const pace = mint ? '' : usbPace(t);
  const show = mint ? el('button', { class: 'btn', type: 'button', 'data-key': 'usb-show', text: 'Show progress', onclick: usbPopShow }) : null;
  return el('div', { class: 'usb-task', role: 'status', 'aria-live': 'polite' },
    // Finished well: said larger, with "done" in green, so it is seen above the lines.
    t.done && !t.error ? el('p', { class: 'usb-done' }, el('strong', { text: t.what }), ': ', el('span', { class: 'usb-done-word', text: 'done' }), '.')
    : el('p', {}, el('strong', { text: t.what }), t.done ? `: stopped${mint && t.steps ? ` at ${usbStepWords(t).replace(/^Step/, 'step')}` : ''}.`
      : mint ? `: ${usbStepWords(t)}${pct !== null ? ` (${pct}%)` : ''}…`
      : pct !== null ? `: ${pct}% (${usbMb(t.got)} of ${usbMb(t.of)})${pace ? ` · ${pace}` : ''}` : ': working…', show ? ' ' : null, show),
    pct !== null && !t.done ? el('progress', { max: '100', value: String(pct), 'aria-label': `${t.what}, ${pct}%` }) : null,
    t.error ? el('p', { class: 'fault-line', role: 'alert', text: t.error }) : null,
    // The last few lines only: the whole list grew past the box and had to be scrolled while it was redrawn each second.
    t.lines.length ? el('pre', { class: 'usb-lines', text: t.lines.slice(-USB_LINES_SHOWN).join('\n') }) : null,
    // Minted: the next thing most want is a model on it, so a PC started from it has one with no network copy.
    mint && t.done && !t.error && usbUi.models?.drive !== usbUi.drive ? el('div', { class: 'usb-row' }, el('button', { class: 'btn primary', type: 'button', 'data-key': 'usb-models-offer', text: 'Add a model to the stick', title: 'Copies a chat model from this PC onto the stick (this PC keeps its copy)', onclick: usbModelsOpen })) : null);
}

/** Opens Copy model to USB for the stick picked now, read fresh. */
function usbModelsOpen() {
  usbUi.models = { drive: usbUi.drive, kind: 'text', rows: null, free: null, picked: new Set(), said: '' };
  void usbModelsLoad();
  usbDraw();
}

/** Copy model to USB: this PC's chat models, each said to fit on the stick or not (src/usbmint.ts stickModelRows). */
async function usbModelsLoad() {
  const m = usbUi.models;
  if (!m) return;
  try {
    const r = await api('/api/usb', { action: 'stick-models', drive: m.drive });
    if (usbUi.models !== m) return;
    m.rows = r.rows;
    m.free = r.free;
    m.said = '';
    for (const id of [...m.picked]) if (!r.rows.some(x => x.id === id && x.state === 'fits')) m.picked.delete(id);
  } catch (e) {
    m.said = e.message;
  }
  usbDraw();
}

/**
 * The window: Text and Image to switch between, a row a model with its size, ticked to copy; one that does not fit
 * is greyed out with why. The total of the ticked ones is said against the stick's free space.
 * @param {boolean} busy
 * @param {any} task the stick's task (a copy that ended has its rows read again)
 */
function usbModelsBox(busy, task) {
  const m = usbUi.models;
  if (!m) return null;
  const ended = task?.kind === 'models' && task.done ? `${task.lines.length}|${task.error}` : '';
  if (ended && m.seen !== ended) {
    m.seen = ended;
    void usbModelsLoad();
  }
  const gbs = n => gbText(n);
  const kindBtn = (kind, text) => el('button', { class: `btn${m.kind === kind ? ' primary' : ''}`, type: 'button', 'data-key': `usb-kind-${kind}`, 'aria-pressed': String(m.kind === kind), text, onclick: () => { m.kind = kind; usbDraw(); } });
  const head = el('div', { class: 'usb-row', role: 'group', 'aria-label': 'Which models' }, kindBtn('text', 'Text models'), kindBtn('image', 'Image models'));
  if (m.kind === 'image') return el('div', { class: 'usb-models' }, head, el('p', { class: 'hint', text: 'Picture models are not read from the stick yet: a PC started from it keeps picture models on its own part. Send one to it once it is linked (Models, Send to a PC).' }));
  if (!m.rows) return el('div', { class: 'usb-models' }, head, el('p', { class: 'hint', text: m.said || 'Reading this PC\'s models and the stick…' }));
  const rows = m.rows;
  const picked = rows.filter(r => m.picked.has(r.id));
  const total = picked.reduce((s, r) => s + r.need, 0);
  const room = m.free === null ? null : Math.max(0, m.free - 256 * 2 ** 20);
  const over = room !== null && total > room;
  const list = el('ul', { class: 'usb-model-list' }, ...rows.map(r => {
    const can = r.state === 'fits';
    const box = el('input', { type: 'checkbox', 'data-key': `usb-model:${r.id}`, checked: m.picked.has(r.id), disabled: !can || busy, 'aria-label': r.name, onchange: e => { if (e.target.checked) m.picked.add(r.id); else m.picked.delete(r.id); usbDraw(); } });
    return el('li', { class: can ? '' : 'usb-model-off' }, el('label', {}, box, ' ', el('b', { text: r.name }), ` · ${gbs(r.bytes)}`, r.why ? el('span', { class: 'hint', text: ` · ${r.why}` }) : null, r.note ? el('span', { class: 'hint', 'data-key': `usb-model-note:${r.id}`, text: ` · ${r.note}` }) : null));
  }));
  const go = el('button', { class: 'btn primary', type: 'button', 'data-key': 'usb-models-go', text: picked.length > 1 ? `Copy ${picked.length} to the stick` : 'Copy to the stick', disabled: busy || !picked.length || over, onclick: () => usbDo({ action: 'stick-models-copy', drive: m.drive, ids: [...m.picked] }, () => { m.picked.clear(); m.rows = null; void usbModelsLoad(); }) });
  return el('div', { class: 'usb-models' }, head,
    el('p', { class: 'hint', text: `${room === null ? 'The stick\'s free space could not be read.' : `${gbs(room)} free on the stick for models.`} Ticked: ${picked.length ? gbs(total) : 'none'}.${over ? ' That is more than the stick has: untick some.' : ''}` }),
    rows.length ? list : el('p', { class: 'hint', text: 'No chat model is on this PC yet.' }),
    m.said ? el('p', { class: 'fault-line', role: 'alert', text: m.said }) : null,
    el('div', { class: 'usb-row' }, go));
}

function usbDraw() {
  const box = $('#usb-page');
  const v = usbUi.view;
  if (!box) return;
  if (!v) return void box.replaceChildren(el('p', { class: 'fault-line', text: usbUi.said || 'Reading…' }));
  // Each lane is busy on its own: the ISO and the parts download side by side; Mint waits for the parts.
  const tk = v.tasks ?? {};
  const on = l => !!(tk[l] && !tk[l].done);

  // 1. Rufus.
  const one = usbStep(1, 'Get Rufus',
    el('p', {}, 'Download Rufus (it\'s free) from ', el('a', { href: 'https://rufus.ie/', target: '_blank', rel: 'noopener noreferrer', text: 'rufus.ie' }), '. Rufus is needed to image the usb drive.'),
    el('div', { class: 'usb-row' }, el('a', { class: 'btn', href: 'https://rufus.ie/', target: '_blank', rel: 'noopener noreferrer', text: 'Open rufus.ie' })));

  // 2. The ISO, and the parts Mint puts on the stick.
  const partsMissing = v.parts.filter(p => !p.here);
  const cudaBox = el('input', { type: 'checkbox', id: 'usb-cuda' });
  // From the files on disk the first time; then as ticked (the page is drawn again every 5 s), as the other ticks keep theirs.
  cudaBox.checked = $('#usb-cuda') ? $('#usb-cuda').checked : v.cudaParts.every(p => p.here) && v.cudaParts.length > 0;
  // Two separate downloads, both needed once: the ISO is what Rufus writes in step 3; the parts are what Mint adds to
  // the stick in step 4. Neither is inside the other.
  // Two runner builds go on the stick (each the same build as this PC's runners): each line names its build, or the
  // two lines of each kind read the same.
  const buildOf = file => /^(?:cudart-)?llama-(b\d+)-/.exec(file)?.[1] ?? '';
  const partWords = file => (buildOf(file) ? `${partKind(file)}, build ${buildOf(file)}` : partKind(file));
  const builds = [...new Set([...v.parts, ...v.cudaParts].map(p => buildOf(p.file)).filter(Boolean))];
  const partKind = file => (/^node-/.test(file) ? 'Node.js for Linux: runs TOMLIN on the stick'
    : /cudart/.test(file) ? 'NVIDIA\'s CUDA runtime, for the CUDA build'
      : /cuda/.test(file) ? 'llama.cpp, CUDA build: NVIDIA RTX 20 series and newer'
        : /vulkan/.test(file) ? 'llama.cpp, Vulkan build: AMD, Intel and older NVIDIA cards'
          : /^llama-/.test(file) ? 'llama.cpp for the processor: runs the chat models'
            : /sharp-libvips/.test(file) ? 'Picture tools for Linux (libvips)'
              : /sharp/.test(file) ? 'Picture tools for Linux'
                : file);
  const partsList = el('ul', { class: 'usb-parts' }, ...[...v.parts, ...v.cudaParts.filter(c => !v.parts.some(p => p.file === c.file))].map(p =>
    el('li', { class: p.here ? 'ok' : '' }, el('span', { text: `${p.here ? '✓ ' : ''}${partWords(p.file)}${p.optional ? ' (only with the CUDA tick)' : ''}` }), el('span', { class: 'hint', text: usbMb(p.bytes) }))));
  const two = usbStep(2, 'Download the Linux ISO and the extra parts',
    el('p', {}, 'Two downloads, each with its own button and bar, and both can run at once. The ISO is what Rufus writes to the stick in step 3. The extra parts are what Mint adds to the stick in step 4.'),
    el('h4', { text: 'A. The Linux ISO, for Rufus (step 3)' }),
    el('p', {}, `Debian 13 Live, the small one with no desktop: ${v.iso.file} (${usbMb(v.iso.bytes)}). It goes into your Downloads folder and is checked against its SHA-256 (${v.iso.sha256.slice(0, 16)}…).`),
    el('p', { class: v.iso.here ? 'hint ok' : 'hint', text: v.iso.here ? `✓ In your Downloads folder: ${v.iso.path}` : 'Not downloaded yet.' }),
    el('div', { class: 'usb-row' },
      el('button', { class: v.iso.here ? 'btn' : 'btn primary', type: 'button', 'data-key': 'usb-iso', text: v.iso.here ? 'Check it again' : `Download the ISO (${usbMb(v.iso.bytes)})`, disabled: on('iso'), onclick: () => usbDo({ action: v.iso.here ? 'iso-check' : 'iso' }) })),
    tk.iso ? usbTaskBox(tk.iso) : null,
    el('h4', { text: 'B. The extra parts, for Mint (step 4)' }),
    el('p', {}, `What Mint copies onto the stick beside Debian. The chat runners are the same ${builds.length > 1 ? `builds (${builds.join(' and ')})` : `build (${builds[0] ?? 'b11284'})`} as this PC's, so a cluster's parts match. ${partsMissing.length ? `${usbMb(partsMissing.reduce((s, p) => s + p.bytes, 0))} to download.` : 'All here and checked.'}`),
    partsList,
    el('label', { class: 'check' }, cudaBox, `Also the CUDA build for NVIDIA cards, RTX 20 series and newer (${usbMb(v.cudaParts.reduce((s, p) => s + p.bytes, 0))} more). Older NVIDIA cards, AMD and Intel use Vulkan, which is always included.`),
    el('div', { class: 'usb-row' },
      el('button', { class: partsMissing.length ? 'btn primary' : 'btn', type: 'button', 'data-key': 'usb-parts', text: partsMissing.length ? `Download the extra parts (${usbMb(partsMissing.reduce((s, p) => s + p.bytes, 0))})` : 'Check the parts again', disabled: on('parts') || (on('stick') && tk.stick.kind === 'mint'), onclick: () => usbDo({ action: 'parts', cuda: $('#usb-cuda').checked }) })),
    tk.parts ? usbTaskBox(tk.parts) : null);

  // 3. Rufus images the stick. 4. The stick is picked and minted.
  const drives = v.drives ?? [];
  // A stick picked by hand stays picked when it is missing from one look (a slow drive, a stick being reseated): it is
  // shown as not plugged in, and Mint waits for it. Only a choice the page made itself moves to another stick.
  const gone = usbUi.picked && usbUi.drive && !drives.some(d => d.root === usbUi.drive) ? usbUi.drive : '';
  if (!gone && !drives.some(d => d.root === usbUi.drive)) usbUi.drive = drives.find(d => !d.why)?.root ?? drives[0]?.root ?? '';
  const pick = el('select', { id: 'usb-drive', 'aria-label': 'The stick to mint' }, ...(drives.length ? drives.map(d => el('option', { value: d.root, text: `${d.root} ${d.why ? '(not a Debian live stick yet)' : d.minted ? `(minted${d.tag && d.tag !== v.tag ? ' by another admin' : d.tag ? ' by this PC' : ''})` : '(ready to mint)'}${d.free !== null ? `, ${usbMb(d.free)} free` : ''}` })) : gone ? [] : [el('option', { value: '', text: 'No USB stick plugged in' })]),
    ...(gone ? [el('option', { value: gone, text: `${gone} (not plugged in)` })] : []));
  pick.value = usbUi.drive;
  pick.addEventListener('change', () => { usbUi.drive = pick.value; usbUi.picked = true; usbUi.removeAsk = ''; usbDraw(); });
  const chosen = drives.find(d => d.root === usbUi.drive);
  // Mint over another admin's stick is ticked for one stick: another stick picked starts it unticked.
  if (usbUi.takeFor !== usbUi.drive) {
    const take = /** @type {HTMLInputElement | null} */ ($('#usb-take'));
    if (take) take.checked = false;
    usbUi.takeFor = usbUi.drive;
  }
  // The name as typed, even emptied: "USB node" only when the box is drawn the first time.
  const before = /** @type {HTMLInputElement | null} */ ($('#usb-name'));
  const name = el('input', { type: 'text', id: 'usb-name', maxlength: '40', autocomplete: 'off', value: before ? before.value : 'USB node' });
  const tick = (id, text, on, off = false) => {
    const t = el('input', { type: 'checkbox', id, ...(off ? { disabled: true } : {}) });
    t.checked = off ? false : $(`#${id}`) ? $(`#${id}`).checked : on;
    return el('label', { class: off ? 'check muted' : 'check' }, t, text);
  };
  const three = usbStep(3, 'Use Rufus to image the USB drive',
    el('ol', { class: 'usb-howto' },
      el('li', {}, 'In Rufus: Go to Device, Choose the stick. Boot selection, SELECT, then the ISO from step 2.'),
      el('li', {}, 'Persistent partition size: about a third of the stick (8 to 12 GB on a 32 GB stick). It keeps the node\'s settings and the models sent to it.'),
      el('li', {}, 'Press START. When Rufus asks, pick "Write in ISO Image mode (Recommended)". DD mode makes a stick TOMLIN cannot be added to.'),
      el('li', {}, 'When Rufus says READY, leave the stick in and come back here')));
  const four = usbStep(4, 'Select the stick and Mint',
    el('div', { class: 'usb-row' },
      el('label', { class: 'field' }, el('span', { text: 'The stick' }), pick),
      el('button', { class: 'btn', type: 'button', 'data-key': 'usb-look', text: 'Look again', onclick: () => usbLoad() })),
    chosen?.why ? el('p', { class: 'hint', text: chosen.why }) : null,
    gone ? el('p', { class: 'hint', text: `The stick in ${gone} is not plugged in now. Put it back, or pick another stick.` }) : null,
    el('label', { class: 'field' }, el('span', { text: 'Name the PCs started from it take at first (you can rename each one later)' }), name),
    chosen?.minted && chosen.tag && chosen.tag !== v.tag ? tick('usb-take', 'Mint over another admin\'s stick (the PCs started from it become yours)', false) : null,
    // An install stick (src/installkey.ts): also installs TOMLIN on a PC with Debian installed; each such PC waits for
    // your approval in Settings, Add another PC, Find PCs on my network. Deactivate the stick to stop new ones.
    // Greyed until installing on a real Debian PC has been tested (src/installkey.ts INSTALL_STICKS_READY).
    tick('usb-install', `Also an install stick: it can install TOMLIN on PCs with Debian installed (each waits for your approval)${v.installReady ? '' : ` (${v.installNotReady || 'not available yet'})`}`, false, !v.installReady),
    // Off unless ticked: the stick's start script plays it (tools/usbnode/tune.sh), so it is heard even when TOMLIN never starts.
    el('div', { class: 'usb-row usb-melody' }, tick('usb-melody', 'Melody on startup', false),
      el('button', { class: 'icon-btn', type: 'button', 'data-key': 'usb-melody-listen', title: 'Click to listen to how it sounds', 'aria-label': 'Listen to the startup melody', onclick: () => usbPlayTune() }, usbSpeakerIcon())),
    el('p', { class: 'hint', text: 'Plays a short tune on successful startup, or an error beep if there is an issue' }),
    el('div', { class: 'usb-row' },
      el('button', { class: 'btn primary', type: 'button', 'data-key': 'usb-mint', text: 'Mint', disabled: on('stick') || on('parts') || !v.key || !chosen || !!chosen.why || partsMissing.length > 0, title: 'Writes TOMLIN and a new identity for this stick onto it (never the admin key), and puts "TOMLIN node" first in its boot menu', onclick: () => usbMintGo({ action: 'mint', drive: usbUi.drive, name: $('#usb-name').value, cuda: $('#usb-cuda').checked, takeOver: $('#usb-take')?.checked === true, install: $('#usb-install')?.checked === true, melody: $('#usb-melody')?.checked === true }) }),
      chosen?.minted && usbUi.removeAsk !== usbUi.drive ? el('button', { class: 'btn', type: 'button', id: 'usb-remove', text: 'Take TOMLIN off the stick', title: 'Takes TOMLIN and its boot menu entry off this stick. The stick stays plugged in, and the rest of what is on it is left alone.', disabled: on('stick'), onclick: () => { usbUi.removeAsk = usbUi.drive; usbDraw(); $('#usb-remove-keep')?.focus(); } }) : null),
    // Asked first, naming the stick: the PCs started from it stop being nodes until it is minted again.
    chosen?.minted && usbUi.removeAsk === usbUi.drive ? el('div', { class: 'usb-row page-ask', role: 'alert' },
      el('span', { text: `Take TOMLIN off the stick in ${usbUi.drive}? Its boot menu entry goes too, and a PC started from it no longer starts TOMLIN. The rest of what is on the stick is left alone.` }),
      el('button', { class: 'btn danger', type: 'button', id: 'usb-remove-yes', text: 'Take it off', disabled: on('stick'), onclick: () => { const drive = usbUi.removeAsk; usbUi.removeAsk = ''; void usbDo({ action: 'remove', drive }); } }),
      el('button', { class: 'btn quiet', type: 'button', id: 'usb-remove-keep', text: 'Keep it', onclick: () => { usbUi.removeAsk = ''; usbDraw(); } })) : null,
    !v.key ? el('p', { class: 'hint', text: 'Make the admin key first (above).' }) : partsMissing.length ? el('p', { class: 'hint', text: 'Download the extra parts first (step 2, B).' }) : null,
    chosen?.minted ? el('div', { class: 'usb-row' }, el('button', { class: 'btn', type: 'button', 'data-key': 'usb-models-open', text: usbUi.models?.drive === usbUi.drive ? 'Close Copy model to USB' : 'Copy model to USB', disabled: on('stick'), title: 'Puts chat models from this PC on the stick, so a PC started from it has them with no network copy', onclick: () => { if (usbUi.models?.drive === usbUi.drive) { usbUi.models = null; usbDraw(); } else usbModelsOpen(); } })) : null,
    chosen?.minted && usbUi.models?.drive === usbUi.drive ? usbModelsBox(on('stick'), tk.stick) : null,
    tk.stick ? usbTaskBox(tk.stick) : null,
    el('h4', { text: 'Then' }),
    el('ol', { class: 'usb-howto' },
      el('li', {}, 'Take the stick out, put it in the PC that is to be a node, with a network cable, and start that PC from it (F9, F12 or Esc for its boot menu; "TOMLIN node" starts by itself after 5 seconds). The first start takes a few minutes. Its screen shows its address.'),
      el('li', {}, 'An NVIDIA card is found by itself at each start: the first start with a network cable builds its driver in the background (10 to 20 minutes, Secure Boot off) and keeps a copy on the stick, so later starts load it in seconds with no network. Until then the card is not used and the PC lends its processor and memory.'),
      el('li', {}, 'Here: Add another PC finds it on your network. A PC started from a stick minted here says "Made with your admin key": press Add.'),
      // An install stick is used differently (src/usbmint.ts INSTALL_WORDS): said here too, not only in Mint's lines.
      el('li', {}, 'An install stick (Also an install stick ticked) also puts TOMLIN on a PC that already has Debian: start that PC from its own drive and start the installer by hand, or start it from the stick and pick "Install TOMLIN onto this PC\'s Debian" in its boot menu. The steps are in Help, Bootable USB, "Installing on a PC that has Debian", and on the stick in tomlin\\INSTALL-ON-DEBIAN.txt. To put TOMLIN on an empty drive instead: start that PC from the stick, then use Install onto a drive in its window on this PC, which wipes the drive you pick.')),
    el('div', { class: 'usb-row' }, el('button', { class: 'btn primary', type: 'button', 'data-key': 'usb-addpc', text: 'Add another PC', title: 'Opens Add another PC and scans your network', onclick: () => { app.openAddPc?.(); $('#node-scan')?.click(); } })),
    // What a minted stick takes later, and what it never does by itself: said before it is minted.
    el('h4', { text: 'Updates later' }),
    el('ul', { class: 'usb-howto' },
      el('li', {}, 'TOMLIN: this PC sends each new version to the stick when you press Update all (Settings, Manage). The stick keeps it on its persistent part, with its start script.'),
      el('li', {}, 'Linux (Debian): the stick never updates its Linux by itself. When you press Check Linux updates (Settings, Manage), this PC downloads Debian\'s updates once for all your sticks, keeps them in its backup folder and sends them; each stick checks Debian\'s signature before it installs anything. The kernel and NVIDIA\'s driver are held.'),
      el('li', {}, 'Still from the internet, by the stick itself: at its first start a few packages from Debian (for reading its hardware, and Vulkan), NVIDIA\'s driver once when it finds an NVIDIA card, and the time from Debian\'s web server at each start.'),
      el('li', {}, 'A newer Linux kernel, a newer Node.js or a change to the boot menu needs a new Mint.')));

  const minted = usbSticksPart(v);

  // The keyboard stays on the same box or button (by its id or data-key) across the redraw.
  keepPlace(box, () => box.replaceChildren(...[usbUi.said ? el('p', { class: 'fault-line', role: 'alert', text: usbUi.said }) : null, usbKeyCard(v), one, two, three, four, minted, usbKindsPart()].filter(Boolean)));
}

// ---- Best settings per kind of hardware ----

function usbKindsPart() {
  const k = usbUi.kinds;
  const body = !k ? [el('p', { class: 'hint', text: 'Press Read to list every linked PC by its kind of hardware.' })]
    : !k.length ? [el('p', { class: 'hint', text: 'No PC read yet.' })]
      : k.map(kind => el('article', { class: 'usb-kind' },
        el('h4', { text: kind.label }),
        el('p', { class: 'hint', text: `${kind.pcs.length} PC${kind.pcs.length === 1 ? '' : 's'}: ${kind.pcs.map(p => `${p.name}${p.usb ? ' (USB stick)' : ''}${p.on ? '' : ' (off)'}`).join(', ')}` }),
        kind.models.length ? el('table', { class: 'usb-best' },
          el('thead', {}, el('tr', {}, el('th', { text: 'Model' }), el('th', { text: 'Best' }), el('th', { text: 'Settings' }), el('th', { text: 'Each PC now' }), el('th', { text: '' }))),
          el('tbody', {}, ...kind.models.map(m => el('tr', {},
            el('td', { text: m.model }),
            el('td', { text: `${m.best.tps} tok/s on ${m.best.pcName}` }),
            el('td', { text: usbSettingsWords(m.best.settings) }),
            el('td', {}, ...m.each.map(x => el('div', { class: x.slow ? 'usb-slow' : '' }, `${x.name}: ${x.tps} tok/s`, x.slow ? ': under 85% of its twin: check its RAM, cooling and driver' : ''))),
            el('td', {}, kind.pcs.length > 1 ? el('button', { class: 'btn', type: 'button', 'data-key': `usb-twins:${kind.kind}:${m.model}`, text: 'Use on its twins', title: 'Sets these run settings for this model on every other PC of this kind', onclick: () => usbTwins(kind.kind, m.model) }) : null)))))
          : el('p', { class: 'hint', text: 'No speed known yet on this kind: run a speed test on one of its PCs (Network, the PC, its model, Test speed).' })));
  return el('section', { class: 'set-part', 'aria-labelledby': 'usb-kinds-title' },
    el('div', { class: 'set-head' }, el('h3', { id: 'usb-kinds-title', text: 'Best settings per kind of hardware' }),
      el('button', { class: 'btn', type: 'button', 'data-key': 'usb-kinds-read', text: k ? 'Read again' : 'Read', onclick: usbKinds })),
    el('p', { class: 'hint', text: 'PCs with the same processor, memory and cards are one kind: the best settings found on one suit its twins. A twin much slower than the best usually has bad RAM, a hot card or the wrong driver.' }),
    el('div', { class: 'set-card usb-card' }, ...body, usbUi.kindsSaid ? el('pre', { class: 'usb-lines', text: usbUi.kindsSaid }) : null));
}

const usbSettingsWords = s => [s.cache ? `context cache ${s.cache}` : '', s.kvRam === true ? 'context in RAM' : s.kvRam === false ? 'context on the card' : '', s.draft ? `guessing model ${s.draft}` : '', s.ctx ? `context ${Math.round(s.ctx / 1024)}k` : ''].filter(Boolean).join(', ') || 'the usual settings';

async function usbKinds() {
  try {
    usbUi.kinds = (await api('/api/usb/kinds')).kinds;
  } catch (e) {
    usbUi.kindsSaid = e.message;
  }
  usbDraw();
}

async function usbTwins(kind, model) {
  try {
    const r = await api('/api/usb', { action: 'twins', kind, model });
    usbUi.kindsSaid = r.said.join('\n');
  } catch (e) {
    usbUi.kindsSaid = e.message;
  }
  usbDraw();
}

app.openUsb = () => {
  showSettingsPage('usb', '#settings-usb');
  // A Mint running as the page opens shows its pop-up again, even if it was closed before.
  usbUi.popShut = false;
  usbDraw();
  void usbLoad();
};
