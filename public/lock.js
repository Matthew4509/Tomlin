// @ts-check
// The app lock (src/applock.ts): the padlock in the top bar, the "Create a new PIN" window, the full-page lock screen,
// and the App lock part of the bell window. The server refuses everything while locked; this page only shows it.
// A1: the lock is a PIN (a number pad) or a password (a text box), chosen by the person. A2: 10 recovery codes, shown
// once, each of which sets a new PIN or password once from the lock screen.
'use strict';

/** `view` is the last /api/applock answer (a server shape, open here; null until the first one). */
const appLockUi = { view: /** @type {any} */ (null), booted: false, lastTouch: 0 };
const lockWord = kind => (kind === 'password' ? 'password' : 'PIN');

/** A box for the lock's PIN (digits; a number pad on a touch screen) or password (anything, any length). */
function fitSecret(input, kind) {
  if (kind === 'password') {
    input.removeAttribute('pattern');
    input.removeAttribute('inputmode');
    input.maxLength = 256;
  } else {
    input.setAttribute('pattern', '[0-9 ]*');
    input.setAttribute('inputmode', 'numeric');
    input.maxLength = 16;
  }
}
app.lockKind = () => appLockUi.view?.kind ?? 'pin';
app.fitSecret = fitSecret;

/** The [ PIN | Password ] switch: `box` holds two role=radio buttons; `pick` is told the kind on each change. */
function kindSwitch(box, kind, pick) {
  const set = k => {
    for (const b of box.querySelectorAll('[data-kind]')) b.setAttribute('aria-checked', String(b.dataset.kind === k));
    radioRove(box);
    pick(k);
  };
  for (const b of box.querySelectorAll('[data-kind]')) b.onclick = () => set(b.dataset.kind);
  set(kind);
  return () => box.querySelector('[aria-checked="true"]')?.dataset.kind ?? 'pin';
}

/** The strength line under a new password (weak / OK / strong, src/lock.ts strength): it refuses nothing. */
function strengthLine(input, line, kindNow) {
  let n = 0;
  const draw = async () => {
    const mine = ++n;
    if (kindNow() !== 'password' || !input.value) {
      line.hidden = true;
      return;
    }
    const r = await api('/api/applock', { action: 'strength', pin: input.value }).catch(() => null);
    if (mine !== n || !r?.strength) return;
    line.textContent = `Strength: ${r.strength}${r.strength === 'weak' ? ' (still allowed; a longer one is harder to guess)' : ''}`;
    line.dataset.strength = r.strength;
    line.hidden = false;
  };
  input.addEventListener('input', draw);
  return draw;
}

/** Generate: 4 plain words in both boxes, shown on the line beside it so they can be written down. */
async function generateInto(a, b, said, draw) {
  const r = await api('/api/applock', { action: 'generate' }).catch(err => ({ error: err.message }));
  if (!r.words) return void (said.textContent = r.error ?? '');
  a.value = b.value = r.words;
  said.textContent = `Your password: ${r.words}. Write it down before you go on.`;
  draw();
}

/**
 * Each part of the page says here whether it holds what a page starting again would lose: a job running on its stream
 * (that ends the job), or text typed and not saved. With any of it, a lock hides the page instead of starting it again.
 */
app.workHere = [];

/** The lock screen over everything (every other part of the page is hidden, open windows are closed). `keepPages`: a page shown in the app stays open behind it, hidden. */
function showAppLock(view, keepPages = false) {
  app.lockShown = true;
  for (const d of /** @type {NodeListOf<HTMLDialogElement>} */ (document.querySelectorAll('dialog[open]'))) if (!keepPages || !d.classList.contains('as-page')) d.close();
  document.body.classList.add('app-locked');
  $('#applock').hidden = false;
  const wait = view?.waitMinutes ?? 0;
  const kind = view?.kind ?? 'pin';
  // Straight after "Save PIN and lock" (and its recovery codes) the lock screen says why it is there, so a lock that
  // shuts at once, as that button says, is not a surprise.
  const justSet = store('applock-just-set') === '1';
  // Turning this PC on as a node made the lock: the screen is headed as that step, not as a locked app.
  const nodeNext = justSet && store('node-on-after-lock') === '1';
  $('#applock-title').textContent = nodeNext ? 'NODE SETUP' : 'Access is restricted.';
  const about = wait ? `Too many wrong tries. Wait ${wait} minute${wait > 1 ? 's' : ''}, then try again.`
    : justSet ? `Type the ${lockWord(kind)} you just made to open TOMLIN.${nodeNext ? ' Then this PC turns on as a node.' : ''}`
    : '';
  $('#applock-about').hidden = !about;
  $('#applock-about').textContent = about;
  const box = $('#applock-open-pin');
  fitSecret(box, kind);
  box.placeholder = kind === 'password' ? 'Password' : 'PIN';
  box.setAttribute('aria-label', kind === 'password' ? 'Password' : 'PIN');
  drawPad(kind);
  $('#applock-recover-open').hidden = !view?.codes?.left;
  // Unlock (and Set it and open) are off while one is sent; a lock shown again on a page kept through the last one finds
  // them still off, and Enter does not send a form whose button is off.
  $('#applock-open').disabled = false;
  $('#applock-recover-go').disabled = false;
  drawLockNode(view);
  box.focus();
}

/** A PIN lock shows a number pad under its box (a password lock, a text box only). Each key types into the box. */
function drawPad(kind) {
  const pad = $('#applock-pad');
  pad.hidden = kind !== 'pin';
  if (pad.hidden || pad.childElementCount) return;
  const box = $('#applock-open-pin');
  const key = (text, label, press) => el('button', { class: 'btn', type: 'button', text, 'aria-label': label, onclick: () => {
    press();
    box.focus();
  } });
  for (const d of ['1', '2', '3', '4', '5', '6', '7', '8', '9']) pad.append(key(d, d, () => (box.value += d)));
  pad.append(key('⌫', 'Delete the last digit', () => (box.value = box.value.slice(0, -1))), key('0', '0', () => (box.value += '0')), key('Clear', 'Clear', () => (box.value = '')));
}

const clock = iso => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/**
 * Whether the node's last ask is still worth saying at `now`: one counting down to the forced stop always is; else only
 * until its hours have run out from when it was sent (an ask with no hours: for an hour).
 */
const askLive = (a, now) => !!a && (!!(a.forceAt && !a.forced && Date.parse(a.forceAt) > now) || now < Date.parse(a.at) + (Number(a.hours) > 0 ? Number(a.hours) : 1) * 3_600_000);

/**
 * On a node, the lock screen carries "Send now": whoever sits at this PC asks the admin PC to halt all use for 1, 2, 4
 * or 8 hours, no PIN needed. The main PC decides (it may be running work there); nothing stops here until it says yes.
 */
function drawLockNode(view) {
  const n = view?.node;
  $('#applock-node').hidden = !n?.on;
  drawUpdating(n);
  if (!n?.on) return;
  const now = Date.now();
  // An ask left unanswered, or answered no, is said only for as long as it asked for: "Sent at 2:45 am" goes once its hours have passed.
  const a = askLive(n.ask, now) ? n.ask : null;
  // "Send now" pressed: no new work from then; the work running has the minute to finish and save, then it is ended.
  const counting = a && !a.forced && a.forceAt ? Math.max(0, Math.ceil((Date.parse(a.forceAt) - now) / 1000)) : null;
  $('#applock-ask-row').hidden = !!n.away || counting !== null;
  $('#applock-node-line').textContent = counting !== null
    ? `Sent at ${clock(a.at)}: no new work from now (${a.seen ? 'the host has it' : now - Date.parse(a.at) > 120_000 ? 'not reached the host yet' : 'on its way to the host'}).`
    : n.away && n.until
    ? `All use halted until ${clock(n.until)}${a?.answer === 'yes' && a.by ? ` ("${a.by}" said yes)` : a?.forced ? ' (stopped from this PC)' : ''}. The PC is yours until then; TOMLIN starts again by itself.`
    : n.away ? `All use halted since ${clock(n.away)}. The admin PC can start it again.`
    : a && !a.answer ? `Sent at ${clock(a.at)}: ${a.seen ? 'the host has it.' : now - Date.parse(a.at) > 120_000 ? 'not reached the host yet (it may be off). Hosting stops here anyway.' : 'on its way to the host.'}`
    : a?.answer === 'no' ? `The host said not now (${clock(a.answeredAt)}).`
    : '';
  const count = $('#applock-count');
  count.hidden = counting === null;
  count.textContent = counting === null ? '' : counting > 5 ? `Forcing hosting to stop in ${counting} seconds… (the work running can finish and save)` : counting > 0 ? `Saving work and stopping… ${counting}` : 'Stopping hosting now…';
  // Off with an end time: the minutes left, counting down, and Extend for more.
  const left = n.away && n.until && counting === null ? Math.max(0, Math.ceil((Date.parse(n.until) - now) / 60_000)) : null;
  $('#applock-extend-row').hidden = left === null;
  $('#applock-off').textContent = left === null ? '' : left >= 60 ? `TOMLIN is off for ${Math.floor(left / 60)} h ${left % 60} min` : `TOMLIN is off for ${left} min${left === 1 ? '' : 's'}`;
  // What TOMLIN itself is using here: its processes on the processor, its models on the graphics card.
  const use = n.use;
  $('#applock-use').hidden = !use;
  if (use) $('#applock-use').textContent = `TOMLIN is using: CPU ${use.cpu === null ? 'reading…' : `${use.cpu}%`}${use.card ? ` · GPU ${use.gpu === null ? 'not known' : `${use.gpu}%`}` : ''}`;
  // Apps running their own work here say so (2.4.2): one line each, under TOMLIN's own.
  const apps = Array.isArray(use?.apps) ? use.apps : [];
  $('#applock-apps').hidden = !apps.length;
  $('#applock-apps').textContent = apps.join('\n');
}

// The countdown and the minutes left tick every second from the state last read (it is read again every 4 s).
setInterval(() => {
  if (app.lockShown && appLockUi.view?.node?.on) drawLockNode(appLockUi.view);
}, 1000);

$('#applock-extend').addEventListener('click', async () => {
  const btn = $('#applock-extend');
  btn.disabled = true;
  $('#applock-fault').hidden = true;
  try {
    appLockUi.view = await api('/api/applock', { action: 'extend', hours: Number($('#applock-extend-hours').value) });
    drawLockNode(appLockUi.view);
  } catch (err) {
    $('#applock-fault').textContent = err.message;
    $('#applock-fault').hidden = false;
  }
  btn.disabled = false;
});

/** "Keep this window open": an update coming in from the main PC, on the lock screen or (unlocked) at the foot of the page. */
function drawUpdating(n) {
  const u = n?.updating;
  const text = !u ? '' : u.starting ? `Starting TOMLIN ${u.version}. Keep this window open.` : `"${u.from}" is updating TOMLIN here to ${u.version}. Keep this window open: it starts again by itself.`;
  for (const p of [$('#applock-update'), $('#node-updating')]) {
    p.textContent = text;
    p.hidden = !text;
  }
  if (app.lockShown) $('#node-updating').hidden = true;
}

$('#applock-ask').addEventListener('click', async () => {
  const btn = $('#applock-ask');
  btn.disabled = true;
  $('#applock-fault').hidden = true;
  try {
    appLockUi.view = await api('/api/applock', { action: 'ask', hours: Number($('#applock-hours').value) });
    drawLockNode(appLockUi.view);
  } catch (err) {
    $('#applock-fault').textContent = err.message;
    $('#applock-fault').hidden = false;
  }
  btn.disabled = false;
});

/**
 * A node's screen reads its state every 4 seconds: the host's answer, the end of the hours asked for, an update coming
 * in. While the update restarts TOMLIN it does not answer; once it answers with a new version (or the same version with
 * other files: its build id changed) the page loads again. A build id not read yet ('' just after start) is not a change.
 */
/** @type {{ version: string, build: string } | null} */
let lockSeen = null;
setInterval(async () => {
  const was = appLockUi.view;
  if (!was?.node?.on) return;
  try {
    const v = await api('/api/applock');
    const said = v.node?.version ? { version: v.node.version, build: v.node.build || '' } : null;
    lockSeen ??= said;
    if (said && lockSeen && (said.version !== lockSeen.version || (said.build && lockSeen.build && said.build !== lockSeen.build))) {
      // TOMLIN started again as another version: words typed and not sent are kept for the page that loads, as a lock keeps them.
      app.keepDraft?.();
      return location.reload();
    }
    if (said?.build && lockSeen && !lockSeen.build) lockSeen = said;
    appLockUi.view = { ...was, ...v };
    // The note at the top of the page (adminpc.js drawLockout) follows the lockout from this same read: no timer of its own.
    app.drawLockout?.(v);
    if (app.lockShown) drawLockNode(v);
    else drawUpdating(v.node);
  } catch {
    if (was.node.updating) drawUpdating({ ...was.node, updating: { ...was.node.updating, starting: true } });
  }
}, 4000);

// While this PC works for a linked PC, the top bar says for whom: never the words or the picture (F7 E2).
app.onStatus.push(s => {
  const chip = $('#serving-chip');
  const list = s.serving ?? [];
  chip.hidden = !list.length;
  chip.textContent = list.length > 1 ? `${list[0]} (+${list.length - 1})` : list[0] ?? '';
});

/** A call was refused as locked. A page that was open has chats on it: it starts again, so they leave the page too. */
app.appLocked = () => {
  // The first lock's codes are on screen (the lock shut at once): they stay until I've saved them is pressed.
  if (app.lockShown || appLockUi.showingCodes) return;
  if (appLockUi.booted && appLockUi.view?.open) {
    if (app.workHere.some(held => held())) return void lockKeepingWork();
    app.keepDraft?.();
    location.reload();
  }
  else showAppLock(appLockUi.view);
};

/** Locked with work on this page: the server is shut as always and everything is hidden, but the page does not start again. */
async function lockKeepingWork() {
  app.lockShown = true;
  const windows = [...document.querySelectorAll('dialog[open]')].filter(d => !d.classList.contains('as-page'));
  appLockUi.kept = { windows };
  const v = await api('/api/applock').catch(() => null);
  appLockUi.view = v ?? { ...appLockUi.view, open: false };
  showAppLock(appLockUi.view, true);
}

/** The lock opened again: a page kept through it carries on where it was; otherwise it starts again, as it does on opening. */
async function appLockOpened() {
  store('applock-just-set', '');
  const kept = appLockUi.kept;
  if (!kept) return location.reload();
  appLockUi.kept = null;
  app.lockShown = false;
  document.body.classList.remove('app-locked');
  $('#applock').hidden = true;
  for (const box of [$('#applock-open-pin'), $('#applock-code-a'), $('#applock-code-b'), $('#applock-new1'), $('#applock-new2')]) box.value = '';
  appLockUi.view = await api('/api/applock').catch(() => appLockUi.view);
  drawPadlock();
  for (const d of kept.windows) if (!d.open) d.showModal();
  app.keptThroughLock?.();
}

function drawPadlock() {
  const v = appLockUi.view;
  const btn = $('#applock-btn');
  btn.hidden = !v;
  if (!v) return;
  // On: a shut padlock that locks at once. Off: an open one that offers to set a PIN.
  $('#applock-shackle').setAttribute('d', v.on ? 'M8 11V7a4 4 0 0 1 8 0v4' : 'M8 11V7a4 4 0 0 1 7.5-2');
  btn.title = v.on ? 'Lock TOMLIN now (the PIN opens it again)' : 'App lock: set a PIN for the whole app';
  btn.setAttribute('aria-label', v.on ? 'Lock now' : 'App lock: set a PIN');
}

async function appLockBoot() {
  try {
    appLockUi.view = await api('/api/applock');
  } catch {
    return; // not answering: app.js already says so in the top bar
  }
  if (appLockUi.view.on && !appLockUi.view.open) return showAppLock(appLockUi.view);
  appLockUi.booted = true;
  drawPadlock();
}

$('#applock-btn').addEventListener('click', async () => {
  if (!appLockUi.view?.on) return openAppLockNew();
  const keep = app.workHere.some(held => held());
  if (!keep) app.keepDraft?.();
  try {
    await api('/api/applock', { action: 'lock' });
  } catch (e) {
    // Not locked by the server: the page stays as it is and says so (a reload would open it unlocked, and the lock
    // screen would stand over a lock the server never set).
    return sayHere(barBox(), `Not locked: ${e.message}`);
  }
  if (keep) await lockKeepingWork();
  else location.reload();
});

// ---- The new lock window: Create a new PIN, Confirm PIN, the tick, the warning, Save PIN and lock ----

const appNew = $('#applock-new');
function appNewFault(text) {
  $('#applock-new-fault').textContent = text;
  $('#applock-new-fault').hidden = !text;
}
/** The new-PIN window's auto-lock minutes: the choices Settings offers, less Never; 15 unless one is set. */
function fillAppIdle() {
  const v = appLockUi.view;
  const box = $('#applock-idle');
  box.replaceChildren(...(v?.idleChoices ?? [5, 10, 15, 30, 60]).filter(m => m > 0).map(m => el('option', { value: String(m), text: String(m) })));
  box.value = String(v?.idleMinutes > 0 ? v.idleMinutes : 15);
}
/** The window's words follow the kind picked: the same wording for a PIN and for a password. */
function drawNewKind(kind) {
  const w = lockWord(kind);
  $('#applock-pin-label').textContent = `Create a new ${w}`;
  $('#applock-pin2-label').textContent = `Confirm ${w}`;
  $('#applock-rule').textContent = kind === 'password' ? 'Any length. A few plain words are easy to remember and hard to guess.' : '4 to 12 digits.';
  $('#applock-agree-text').textContent = `I confirm if I lose my ${w} I will be locked out`;
  $('#applock-warn').textContent = `You will need this ${w} (or a recovery code) to open TOMLIN.`;
  $('#applock-save').textContent = `Save ${w} and lock`;
  $('#applock-gen-row').hidden = kind !== 'password';
  $('#applock-gen-words').textContent = '';
  for (const i of [$('#applock-pin'), $('#applock-pin2')]) {
    fitSecret(i, kind);
    i.value = '';
  }
  $('#applock-strength').hidden = true;
}
const newKind = kindSwitch($('#applock-kind'), 'pin', drawNewKind);
const newStrength = strengthLine($('#applock-pin'), $('#applock-strength'), newKind);
$('#applock-gen').addEventListener('click', () => generateInto($('#applock-pin'), $('#applock-pin2'), $('#applock-gen-words'), newStrength));
function openAppLockNew() {
  appNewFault('');
  fillAppIdle();
  drawNewKind(newKind());
  $('#applock-agree').checked = false;
  appNew.showModal();
  $('#applock-pin').focus();
}
$('#applock-cancel').addEventListener('click', () => appNew.close());
$('#applock-new-form').addEventListener('submit', async e => {
  e.preventDefault();
  if (!$('#applock-agree').checked) return appNewFault(`Tick "${$('#applock-agree-text').textContent}" first: without it the app does not open.`);
  $('#applock-save').disabled = true;
  // The lock shuts as the server saves it: other calls answer 423 from then on, which must not reload the page before
  // the recovery codes come back and are shown.
  appLockUi.showingCodes = true;
  try {
    const r = await api('/api/applock', { action: 'set', kind: newKind(), pin: $('#applock-pin').value, pin2: $('#applock-pin2').value, agree: true, idleMinutes: Number($('#applock-idle').value) });
    $('#applock-pin').value = '';
    $('#applock-pin2').value = '';
    // A PIN set: the window's close is not a Cancel, so a node waiting for the PIN keeps waiting (nodes.js).
    app.lockSetJustNow = true;
    appNew.close();
    // A2: the first lock's recovery codes, shown once; the page locks once I've saved them is pressed, and the lock screen then
    // says the lock is on and which PIN opens it.
    store('applock-just-set', '1');
    if (r.recoveryCodes) await showCodes(r.recoveryCodes, newKind());
    // As the padlock does: work on this page keeps the page through the lock; otherwise the boxes' words are kept over
    // the reload (cold audit of 9f9ea427).
    if (app.workHere.some(held => held())) {
      appLockUi.showingCodes = false;
      // The page stays: its Save PIN button is ready again for the next time the window is opened.
      $('#applock-save').disabled = false;
      return void (await lockKeepingWork());
    }
    app.keepDraft?.();
    location.reload();
  } catch (err) {
    appLockUi.showingCodes = false;
    appNewFault(err.message);
    $('#applock-save').disabled = false;
  }
});

// ---- The lock screen ----

$('#applock-form').addEventListener('submit', async e => {
  e.preventDefault();
  const fault = $('#applock-fault');
  $('#applock-open').disabled = true;
  try {
    const pin = $('#applock-open-pin').value;
    await api('/api/applock', { action: 'unlock', pin });
    // The server is open now: the page's own guard (api() refuses every door but the lock's while the lock screen is up)
    // must not refuse the node's switch below, or the node stays off and its PIN is asked again after the reload.
    app.lockShown = false;
    // Opened after the PIN was made for picking Node on This PC: the node is switched on now, as the role picked,
    // with the PIN just typed, so it is not asked a third time after the page opens again (it is never kept). The page
    // then says it is done.
    if (store('node-on-after-lock') === '1') {
      const on = await api('/api/share', { on: true, ...nodeOnAfterLockBody(store), appPin: pin }).then(() => true, () => false);
      if (on) {
        store('node-on-after-lock', '');
        store('node-allow-after-lock', '');
        store('node-on-done', '1');
      }
    }
    await appLockOpened();
    // Opened without a reload (windows kept through the lock): said here; after a reload, home.js says it as it loads.
    app.nodeOnDone?.();
    // A node its owner locked out: the card offers to remove the lock after every unlock (after a reload, as the page
    // loads), and the note at the top of the page says it (adminpc.js lockedOutAsk).
    app.lockedOutAsk?.();
  } catch (err) {
    fault.textContent = err.message;
    fault.hidden = false;
    $('#applock-open-pin').value = '';
    $('#applock-open-pin').focus();
    $('#applock-open').disabled = false;
  }
});

// ---- A2: "Use a recovery code" on the lock screen ----

const recoverKind = kindSwitch($('#applock-recover-kind'), 'pin', kind => {
  const w = lockWord(kind);
  $('#applock-new1-label').textContent = `New ${w}`;
  $('#applock-new2-label').textContent = `The new ${w} again`;
  $('#applock-recover-rule').textContent = kind === 'password' ? 'Any length.' : '4 to 12 digits.';
  $('#applock-recover-gen-row').hidden = kind !== 'password';
  $('#applock-recover-gen-words').textContent = '';
  for (const i of [$('#applock-new1'), $('#applock-new2')]) {
    fitSecret(i, kind);
    i.value = '';
  }
  $('#applock-recover-strength').hidden = true;
});
/**
 * The recovery code in two boxes of five with the dash between, as Windows asks for a key: letters come out in capitals,
 * the fifth one moves on to the second box, Backspace in an empty second box goes back, and a whole code pasted (with
 * or without its dash) fills both. The server reads the code without its dash either way.
 */
const codeBoxA = $('#applock-code-a');
const codeBoxB = $('#applock-code-b');
const codeChars = v => v.toUpperCase().replace(/[^A-Z0-9]/g, '');
function recoveryCodeTyped() {
  return `${codeChars(codeBoxA.value)}-${codeChars(codeBoxB.value)}`;
}
codeBoxA.addEventListener('input', () => {
  const v = codeChars(codeBoxA.value);
  codeBoxA.value = v.slice(0, 5);
  // A whole code pasted or typed on: the rest goes into the second box.
  if (v.length > 5) codeBoxB.value = v.slice(5, 10);
  if (v.length >= 5) {
    codeBoxB.focus();
    codeBoxB.setSelectionRange(codeBoxB.value.length, codeBoxB.value.length);
  }
});
codeBoxB.addEventListener('input', () => {
  codeBoxB.value = codeChars(codeBoxB.value).slice(0, 5);
});
codeBoxB.addEventListener('paste', e => {
  const v = codeChars(e.clipboardData?.getData('text') ?? '');
  if (v.length <= 5) return;
  e.preventDefault();
  codeBoxA.value = v.slice(0, 5);
  codeBoxB.value = v.slice(5, 10);
});
codeBoxB.addEventListener('keydown', e => {
  if (e.key === 'Backspace' && !codeBoxB.value) {
    e.preventDefault();
    codeBoxA.focus();
    codeBoxA.setSelectionRange(codeBoxA.value.length, codeBoxA.value.length);
  }
});
const recoverStrength = strengthLine($('#applock-new1'), $('#applock-recover-strength'), recoverKind);
$('#applock-recover-gen').addEventListener('click', () => generateInto($('#applock-new1'), $('#applock-new2'), $('#applock-recover-gen-words'), recoverStrength));
function recoverShown(on) {
  $('#applock-form').hidden = on;
  $('#applock-recover').hidden = !on;
  $('#applock-recover-fault').hidden = true;
  if (!on) return void $('#applock-open-pin').focus();
  /** @type {HTMLElement | null} */ ($('#applock-recover-kind').querySelector(`[data-kind="${appLockUi.view?.kind ?? 'pin'}"]`))?.click();
  $('#applock-code-a').value = '';
  $('#applock-code-b').value = '';
  $('#applock-code-a').focus();
}
$('#applock-recover-open').addEventListener('click', () => recoverShown(true));
$('#applock-recover-back').addEventListener('click', () => recoverShown(false));
$('#applock-recover').addEventListener('submit', async e => {
  e.preventDefault();
  const fault = $('#applock-recover-fault');
  $('#applock-recover-go').disabled = true;
  try {
    await api('/api/applock', { action: 'recover', code: recoveryCodeTyped(), kind: recoverKind(), pin: $('#applock-new1').value, pin2: $('#applock-new2').value });
    await appLockOpened();
  } catch (err) {
    fault.textContent = err.message;
    fault.hidden = false;
    $('#applock-recover-go').disabled = false;
  }
});

// ---- A2: the codes window: shown once, with Copy / Save as text file / Print; I've saved them closes it ----

/**
 * Shows the codes until I've saved them is pressed (Escape does not close it); ends once it is closed. `locks`: the kind
 * of a lock just made (the first lock), which shuts TOMLIN once the window closes: the window says so first.
 */
function showCodes(codes, locks) {
  const dlg = $('#codes-dlg');
  $('#codes-next').hidden = !locks;
  $('#codes-next').textContent = locks ? `The app lock is on now. Once you press I've saved them, TOMLIN locks: open it with the ${lockWord(locks)} you just made.` : '';
  const nl = '\r\n';
  const text = [`TOMLIN recovery codes (made ${new Date().toLocaleString()})`, 'Each code works once, to set a new PIN or password on the lock screen (Use a recovery code).', '', ...codes.map((c, i) => `${String(i + 1).padStart(2)}. ${c}`), ''].join(nl);
  const said = t => ($('#codes-said').textContent = t);
  $('#codes-list').replaceChildren(...codes.map(c => el('li', { text: c })));
  said('');
  $('#codes-copy').onclick = async () => {
    try {
      await navigator.clipboard.writeText(text);
      said('Copied. Paste them somewhere safe (not only on this PC).');
    } catch {
      said('This browser did not let the page copy. Select the codes and copy them, or use Save as text file.');
    }
  };
  $('#codes-save').onclick = () => {
    const a = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/plain' })), download: 'TOMLIN recovery codes.txt' });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    said('Saved as "TOMLIN recovery codes.txt" (in Downloads). Keep a copy somewhere safe, away from this PC.');
  };
  $('#codes-print').onclick = () => {
    const w = window.open('', '_blank', 'width=600,height=700');
    if (!w) return said('The print window was blocked. Use Save as text file, then print that.');
    const pre = w.document.createElement('pre');
    pre.style.font = '16px/1.6 monospace';
    pre.textContent = text;
    w.document.title = 'TOMLIN recovery codes';
    w.document.body.append(pre);
    w.focus();
    w.print();
  };
  appLockUi.showingCodes = true;
  return new Promise(/** @param {(value?: void) => void} done */ done => {
    dlg.oncancel = e => e.preventDefault();
    $('#codes-form').onsubmit = e => {
      e.preventDefault();
      $('#codes-list').replaceChildren();
      appLockUi.showingCodes = false;
      dlg.close();
      done();
    };
    dlg.showModal();
    $('#codes-done').focus();
  });
}

// Something done in the page (not the once-a-second polling) starts the "lock by itself" clock again.
for (const type of ['pointerdown', 'keydown', 'wheel']) {
  window.addEventListener(type, () => {
    const v = appLockUi.view;
    if (!v?.on || !v.idleMinutes || app.lockShown || Date.now() - appLockUi.lastTouch < 30_000) return;
    appLockUi.lastTouch = Date.now();
    api('/api/applock', { action: 'touch' }).catch(() => undefined);
  }, { passive: true, capture: true });
}

// ---- The App lock part of the Settings page ----

/** sd-server takes no key (src/picturelock.ts): what the lock does and does not do for picture models, said plainly. */
const PICTURE_WORDS = 'Picture models: while TOMLIN is locked, a picture model you loaded is unloaded once it has had nothing to draw for 2 minutes (a linked PC drawing here loads one for its pictures, kept 10 minutes after its last one). While TOMLIN is open, a loaded picture model can be used by any program on this PC: its runner takes no key, so TOMLIN cannot lock it. Chat models take a key.';

/**
 * Lock, on Data and lock: the App lock row (On or Off, and the recovery codes left), with Change PIN…, New recovery
 * codes… and Disable PIN lock… folded under it, each opening its own card; then Lock by itself on a row of its own.
 * Off: one row with Set a PIN.
 */
app.appLockBox = (said = '') => {
  const v = appLockUi.view;
  if (!v) return null;
  const note = app.setSaid();
  const say = text => {
    note.textContent = text;
  };
  const tag = on => el('span', { class: `set-tag${on ? '' : ' off'}`, text: on ? 'On' : 'Off' });
  if (!v.on) {
    note.textContent = said;
    return app.setPart('Lock', app.setCard(app.setRow({ icon: 'lock', name: 'App lock', about: 'A PIN that locks chats, jobs and files on this PC', side: [tag(false), app.setButton('Set a PIN…', () => {
      /** @type {HTMLDialogElement | null} */ (document.querySelector('dialog.mute-dlg[open], #settings[open]'))?.close();
      openAppLockNew();
    }, { main: true })] })), note);
  }
  const idle = el('select', { 'aria-label': 'Lock by itself' });
  for (const m of v.idleChoices) idle.append(el('option', { value: String(m), text: m ? `After ${m} minutes` : 'Never (only the padlock)' }));
  idle.value = String(v.idleMinutes);
  idle.addEventListener('change', async () => {
    try {
      appLockUi.view = await api('/api/applock', { action: 'idle', idleMinutes: Number(idle.value) });
      say('Saved.');
    } catch (err) {
      say(err.message);
    }
  });
  const w = lockWord(v.kind);
  note.textContent = said;
  // A2: the recovery codes: how many are left, a nudge below 3, and New set (the current lock or a current code).
  const c = v.codes;
  const codesWords = v.codesDamaged ? 'the recovery codes file is damaged' : !c ? 'no recovery codes yet' : `${c.left} of ${c.total} recovery codes left`;
  const nudge = v.codesDamaged ? 'The recovery codes file is damaged, so no code works. Make a new set.'
    : !c ? 'No recovery codes yet. Make a set: each code can set a new PIN or password once if you forget yours.'
    : c.left < 3 ? (c.left ? `Only ${c.left} recovery code${c.left > 1 ? 's' : ''} left. Make a new set.` : 'No recovery codes left. Make a new set.') : '';
  const lock = app.setRow({ icon: 'lock', name: 'App lock', about: `Opens with a ${w} · ${codesWords}`, side: tag(true), open: !!nudge, inside: [
    nudge ? el('p', { class: 'applock-warn', role: 'note', text: nudge }) : null,
    el('div', { class: 'set-line' },
      app.setButton(`Change ${w}…`, () => changeCard(v), { main: true }),
      app.setButton(c ? 'New recovery codes…' : 'Make recovery codes…', () => codesCard(v)),
      app.setButton(`Disable ${w} lock…`, () => offCard(v), { danger: true })),
    el('details', { class: 'set-more' }, el('summary', { text: 'What the lock does and does not cover' }),
      el('p', { class: 'set-note', text: 'The padlock in the top bar locks TOMLIN at once; a restart or a new browser also starts locked. It locks the app, not the files on disk.' }),
      el('p', { class: 'set-note', text: PICTURE_WORDS })),
  ] });
  return app.setPart('Lock', app.setCard(lock, app.setRow({ icon: 'timer', name: 'Lock by itself', about: 'After this long with nothing done', side: idle })), note);
};

/** The App lock row drawn again (after a card changed the lock), with `said` under it. */
const redrawLockRow = (said = '') => $('#settings-lock').replaceChildren(app.appLockBox(said) ?? '');

/**
 * A card over Settings for one App lock action, one step at a time. Escape and its X close it at any step; nothing was
 * changed unless the server said yes (then `card.didChange()`: closing it redraws the row, or it is redrawn at once when
 * the card was closed while the server was still answering).
 * `step(heading, parts, buttons)`: each step is a form, so Enter in a box presses its one submit button (the step's main
 * one); the focus goes to the step's first box, or else its first button.
 */
function lockCard() {
  const title = el('h2', { id: 'lock-card-title' });
  const body = el('div', { class: 'lock-card-body' });
  const dlg = /** @type {HTMLDialogElement} */ (el('dialog', { class: 'small-dlg lock-card', 'aria-labelledby': 'lock-card-title' },
    el('div', { class: 'dlg-top' }, title, closeX(() => dlg.close())), body));
  const card = {
    dlg,
    changed: false,
    after: () => redrawLockRow(),
    didChange() {
      card.changed = true;
      if (!dlg.open) card.after();
    },
    /** The server's words for a refusal, in the card (wrong PIN, too many tries, a node must keep its lock). */
    fault: el('p', { class: 'fault', role: 'alert', hidden: true }),
    tell(text) {
      card.fault.textContent = text;
      card.fault.hidden = !text;
    },
    step(heading, parts, buttons, go) {
      title.textContent = heading;
      card.tell('');
      const form = el('form', { class: 'lock-card-step', novalidate: true }, ...parts, card.fault, el('div', { class: 'team-actions' }, ...buttons));
      // One press at a time: Enter pressed again while the server answers sends nothing more.
      let busy = false;
      form.addEventListener('submit', async e => {
        e.preventDefault();
        if (busy) return;
        busy = true;
        try {
          await go?.();
        } finally {
          busy = false;
        }
      });
      body.replaceChildren(form);
      (/** @type {HTMLElement | null} */ (form.querySelector('input')) ?? form.querySelector('.team-actions button'))?.focus();
    },
  };
  dlg.addEventListener('close', () => {
    dlg.remove();
    if (card.changed) card.after();
  });
  document.body.append(dlg);
  dlg.showModal();
  return card;
}

/** A card's button: with no `onclick` it is the step's submit (its main button, pressed by Enter in a box too). */
const cardButton = (text, onclick, kind = '') => el('button', { class: `btn${kind ? ` ${kind}` : ''}`, type: onclick ? 'button' : 'submit', text, ...(onclick ? { onclick } : {}) });
const cardField = (label, input) => el('label', { class: 'field' }, el('span', { text: label }), input);
/** A box for the current PIN or password (or a recovery code: the card's form does not check the box's pattern). */
function currentBox(kind) {
  const i = /** @type {HTMLInputElement} */ (el('input', { type: 'password', autocomplete: 'current-password' }));
  fitSecret(i, kind);
  return i;
}
/** A wrong PIN keeps the box for another go, with the server's words in the card. */
function wrongAgain(card, box, err) {
  card.tell(err?.message || 'That did not work. Try again.');
  box.focus();
  box.select();
}

/** Disable PIN lock…: Turn off the PIN lock? (Cancel, Continue), the current PIN (Back, Disable PIN lock), then PIN lock is now off (Done). */
function offCard(v) {
  const w = lockWord(v.kind);
  const card = lockCard();
  card.after = () => {
    drawPadlock();
    redrawLockRow();
  };
  const askFirst = () => card.step(`Turn off the ${w} lock?`, [
    el('p', { text: `TOMLIN then opens without a ${w} on this PC. Your recovery codes are kept for when you set one again.` }),
  ], [cardButton('Cancel', () => card.dlg.close()), cardButton('Continue', null, 'primary')], typePin);
  const typePin = () => {
    const box = currentBox(v.kind);
    card.step(`Disable ${w} lock`, [
      cardField(`Current ${w}`, box),
      el('p', { class: 'hint', text: `Type your current ${w} (or a recovery code) to turn the lock off.` }),
    ], [cardButton('Back', askFirst), cardButton(`Disable ${w} lock`, null, 'danger')], async () => {
      if (!box.value) return wrongAgain(card, box, new Error(`Type your current ${w} (or a recovery code) first.`));
      try {
        appLockUi.view = await api('/api/applock', { action: 'off', current: box.value });
        box.value = '';
        card.didChange();
        card.step(`${w === 'PIN' ? 'PIN' : 'Password'} lock is now off.`, [
          el('p', { text: `TOMLIN opens without a ${w} on this PC. Your recovery codes are kept for when you set one again.` }),
        ], [cardButton('Done', null, 'primary')], () => card.dlg.close());
      } catch (err) {
        wrongAgain(card, box, err);
      }
    });
  };
  askFirst();
}

/** Change PIN…: the current PIN, Open TOMLIN with (A1), the new one twice, Change PIN; then Your PIN is changed (Done). */
function changeCard(v) {
  const w = lockWord(v.kind);
  const card = lockCard();
  const current = currentBox(v.kind);
  const newBox = () => /** @type {HTMLInputElement} */ (el('input', { type: 'password', autocomplete: 'new-password' }));
  const pin = newBox();
  const pin2 = newBox();
  // A1: the new one may be the other kind (PIN to password or back).
  const kindBox = el('div', { class: 'lock-kind', role: 'radiogroup', 'aria-label': 'Open TOMLIN with' },
    el('button', { type: 'button', role: 'radio', 'aria-checked': 'false', 'data-kind': 'pin', text: 'PIN' }),
    el('button', { type: 'button', role: 'radio', 'aria-checked': 'false', 'data-kind': 'password', text: 'Password' }));
  const strong = el('p', { class: 'set-note lock-strength', role: 'status', hidden: true });
  const genWords = el('span', { class: 'set-note', role: 'status' });
  const genRow = el('div', { class: 'set-line' });
  const pinLabel = el('span');
  const pin2Label = el('span');
  const kindNow = kindSwitch(kindBox, v.kind, k => {
    for (const i of [pin, pin2]) {
      fitSecret(i, k);
      i.value = '';
    }
    pinLabel.textContent = `New ${lockWord(k)}`;
    pin2Label.textContent = `New ${lockWord(k)} again`;
    genRow.hidden = k !== 'password';
    genWords.textContent = '';
    strong.hidden = true;
  });
  const draw = strengthLine(pin, strong, kindNow);
  genRow.append(cardButton('Generate', () => generateInto(pin, pin2, genWords, draw)), genWords);
  card.step(`Change ${w}`, [
    cardField(`Current ${w}`, current),
    el('p', { class: 'hint', text: `Or a recovery code in place of the current ${w}.` }),
    el('div', { class: 'field' }, el('span', { text: 'Open TOMLIN with' }), kindBox),
    el('label', { class: 'field' }, pinLabel, pin),
    strong,
    el('label', { class: 'field' }, pin2Label, pin2),
    genRow,
  ], [cardButton('Cancel', () => card.dlg.close()), cardButton(`Change ${w}`, null, 'primary')], async () => {
    if (!current.value) return wrongAgain(card, current, new Error(`Type your current ${w} (or a recovery code) first.`));
    try {
      appLockUi.view = await api('/api/applock', { action: 'change', current: current.value, kind: kindNow(), pin: pin.value, pin2: pin2.value });
      current.value = pin.value = pin2.value = '';
      card.didChange();
      card.step(`Your ${lockWord(appLockUi.view.kind)} is changed.`, [
        el('p', { text: 'Any other browser that had TOMLIN open is locked now.' }),
      ], [cardButton('Done', null, 'primary')], () => card.dlg.close());
    } catch (err) {
      // A wrong current PIN keeps the cursor there; the rest (two new ones that differ, too short) goes to the new one.
      if (err?.status === 403 || err?.status === 429) return wrongAgain(card, current, err);
      card.tell(err?.message || 'That did not work. Try again.');
      pin.focus();
    }
  });
}

/** New recovery codes…: the current PIN, then the codes shown as on the first lock (showCodes), then the row redrawn. */
function codesCard(v) {
  const w = lockWord(v.kind);
  const made = !!v.codes;
  const card = lockCard();
  const box = currentBox(v.kind);
  card.step(made ? 'New recovery codes' : 'Make recovery codes', [
    el('p', { text: made ? 'A new set of 10 codes: the old ones stop working.' : 'A set of 10 codes: each one can set a new PIN or password once if you forget yours.' }),
    cardField(`Current ${w}`, box),
    el('p', { class: 'hint', text: `Or one of your recovery codes in place of the current ${w}.` }),
  ], [cardButton('Cancel', () => card.dlg.close()), cardButton(made ? 'Make new codes' : 'Make codes', null, 'primary')], async () => {
    if (!box.value) return wrongAgain(card, box, new Error(`Type your current ${w} (or a recovery code) first.`));
    try {
      const { recoveryCodes, ...view } = await api('/api/applock', { action: 'codes-new', current: box.value });
      box.value = '';
      appLockUi.view = view;
      card.dlg.close();
      await showCodes(recoveryCodes);
      redrawLockRow(made ? 'New recovery codes are made. The old ones no longer work.' : 'Recovery codes are made.');
    } catch (err) {
      wrongAgain(card, box, err);
    }
  });
}

void appLockBoot();
