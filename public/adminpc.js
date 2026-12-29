// @ts-check
// The admin PC: unlocked, it manages the linked PCs (its key and who holds it). Then the page's start-up for Network
// and This PC, which runs last, once every function of the files before it is on the page.
// A plain script of the one page: it shares home.js's names (homeUi, setView, keepFocus, ...) and runs after it, in the
// order index.html lists (home.js, nodes.js, linking.js, update.js, adminpc.js).
'use strict';

// ---- The admin PC (src/hostpin.ts HostKey, src/jobrun/hostpins.ts): unlocked, it manages the linked PCs ----

/** What the last admin key step said (Make a new key): stays through every refresh, until the next one. */
let hostKeySaid = '';
$('#host-key-new').addEventListener('click', async () => {
  if (!confirm('Make a new admin key?\n\nEach linked PC takes the new one at its next update, delete or turn-off, with nothing typed. A PC on TOMLIN 2.2.55 or older asks for its own app lock PIN once.')) return;
  try {
    await api('/api/network/host-pin', { action: 'key-reset' });
    hostKeySaid = 'Made a new key. Each linked PC takes it at its next update, delete or turn-off.';
  } catch (e) {
    hostKeySaid = e.message;
  }
  drawHostPin();
});
$('#host-key-lock').addEventListener('click', () => openAppLockNew());

/**
 * The Admin PC row under Linked PCs: the PIN that opens TOMLIN here is the admin step (there is no switch); with no PIN
 * here, none is asked. Which linked PCs hold this PC's key (as each last said), and which still ask their own PIN once.
 */
async function drawHostPin() {
  const v = await api('/api/network/host-pin', { action: 'view' }).catch(() => null);
  if (!v?.key) return;
  // Two linked PCs with one name are told apart by their computer name (app.pcShown).
  const names = list => list.map(p => `"${app.pcShown(p.id, p.name)}"`).join(', ');
  const noLock = v.key.lock === false;
  $('#host-key-title').textContent = noLock ? 'Admin PC: manages the linked PCs, with no PIN here' : 'Admin PC: manages the linked PCs while unlocked';
  $('#host-key-lock').hidden = !noLock;
  const keyed = v.pcs.filter(p => p.keyHeld);
  const free = v.pcs.filter(p => p.can && !p.keyHeld && p.free);
  const asks = v.pcs.filter(p => p.can && !p.keyHeld && !p.free);
  const old = v.pcs.filter(p => p.heard && !p.can);
  const held = keyed.length ? ` ${keyed.length} of ${v.pcs.length} linked PC${v.pcs.length > 1 ? 's' : ''} hold${keyed.length > 1 ? '' : 's'} this PC's key.` : '';
  $('#host-key-line').textContent = noLock
    ? `There is no PIN on this PC, so it updates, turns off or deletes models on the linked PCs with no PIN asked. Anyone at this PC can do that: set a PIN to make it the admin step.${held}`
    : `The PIN that opens TOMLIN here lets this PC update, turn off or delete models on the linked PCs. Nothing else is asked.${held}`;
  $('#host-key-pcs').textContent = [
    // Admin access was turned off here before there was no switch (2.1.31): said until a new key is made.
    v.key.wasOff ? 'Admin access was turned off on this PC before. There is no switch for it now, so it is on. A linked PC\'s owner can take the key away there.' : '',
    keyed.length ? `Holding the key: ${names(keyed)}.` : '',
    free.length ? `Not yet: ${names(free)}. Each takes it at its next update, delete or turn-off, with nothing typed.` : '',
    asks.length ? `Asks for its own app lock PIN once: ${names(asks)} (it was linked over 15 minutes before it was given one, it runs TOMLIN 2.2.55 or older, or its owner took the key away there).` : '',
    old.length ? `Too old to hold one until updated: ${names(old)}.` : '',
  ].filter(Boolean).join(' ');
  $('#host-key-new').hidden = !v.key.made;
  $('#host-key-said').textContent = hostKeySaid;
  $('#host-key-said').hidden = !hostKeySaid;
}

// ---- Start-up: the linked PCs are read every 30 s, and a node tick left unfinished at the app lock is finished ----

app.openNodes = openNodes;
setInterval(refreshOthers, 30_000);

// The node tick that opened the app lock's window is finished once the PIN is saved and the app is open again: Nodes
// opens and the node turns on, without finding the page and ticking it a second time.
/**
 * Turned on as a node at the unlock (lock.js), with the PIN just typed: This PC opens and says so once, with the way to
 * the permissions, in place of asking for the PIN a third time.
 */
async function nodeOnDone() {
  if (store('node-on-done') !== '1') return;
  store('node-on-done', '');
  await openThisPc();
  const box = el('dialog', { id: 'node-done', class: 'help', 'aria-labelledby': 'node-done-title' });
  const close = () => { box.close(); box.remove(); };
  box.append(el('div', { class: 'help-body' },
    el('h2', { id: 'node-done-title', text: 'This PC is a node' }),
    el('p', { text: 'Now set as a node, check permissions so another PC can connect to it' }),
    el('div', { class: 'team-actions' },
      el('button', { class: 'btn primary', type: 'button', text: 'Check permissions', onclick: () => { close(); app.openSharePermissions?.(); } }),
      el('button', { class: 'btn', type: 'button', text: 'Close', onclick: close }))));
  box.addEventListener('cancel', close);
  document.body.append(box);
  box.showModal();
}
app.nodeOnDone = nodeOnDone;
nodeOnDone().catch(() => undefined);

/**
 * A lockout on this node in words, for the note at the top of the page and the lockout card; null when there is none.
 * `n`: the lock's node view (src/jobrun/node.ts nodeView): `away` when it began, `until` its end if one is set, `ends`
 * when it starts again by itself (12 hours from the start when no end is set; never later).
 */
function lockoutWords(n, now = Date.now()) {
  if (!n?.on || !n.away) return null;
  // How long, in words: "3 h 20 min", "41 min", or days past two days ("42 days").
  const span = ms => {
    const min = Math.max(1, Math.ceil(ms / 60_000));
    if (min >= 48 * 60) return `${Math.floor(min / 1440)} days`;
    return min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`;
  };
  // A time, with its date when it is not today.
  const when = t => `${new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${new Date(t).toDateString() === new Date(now).toDateString() ? '' : ` on ${new Date(t).toLocaleDateString()}`}`;
  const since = Date.parse(n.away);
  const until = n.until ? Date.parse(n.until) : NaN;
  if (!Number.isNaN(until)) return {
    note: `TOMLIN is locked out on this PC: no one can use it for ${span(until - now)}.`,
    card: `This PC is locked out until ${when(until)} (${span(until - now)} left). Remove the lock, or change its time?`,
  };
  // No end set (an older lockout): since when and how long it has been, and when it ends by itself.
  const ends = n.ends ? Date.parse(n.ends) : NaN;
  const by = Number.isNaN(ends) ? '' : ` It has no end set, so it ends by itself ${ends > now ? `in ${span(ends - now)}` : 'within a minute'}.`;
  const ago = Number.isNaN(since) ? '' : ` (${span(now - since)})`;
  return {
    note: `TOMLIN is locked out on this PC since ${Number.isNaN(since) ? 'it was stopped' : when(since)}${ago}: no one can use it.${by}`,
    card: `This PC is locked out since ${Number.isNaN(since) ? 'it was stopped' : when(since)}${ago}.${by} Remove the lock, or change its time?`,
  };
}

/** Remove lock (the note's and the card's): as This PC's Start it again, the PIN asked again only if the server wants it. */
async function removeLockout() {
  const ok = await nodeShare({ back: true });
  drawLockout(await api('/api/applock').catch(() => null));
  return ok;
}

/**
 * The note at the top of the page, above any update or backup notice, while this node is locked out, with Remove lock
 * beside it. Drawn from the lock's own reads (lock.js, every 4 s on a node): it goes when the lockout ends or is removed.
 */
function drawLockout(v) {
  const said = v?.open ? lockoutWords(v.node) : null;
  // The top bar's chip follows this PC's lockout from the same read.
  lockUi.here = said ? v.node : null;
  lockUi.open = v ? v.open !== false : lockUi.open;
  drawLockChip();
  $('#lockout-note').hidden = !said;
  if (!said) return void ($('#lockout-note-said').hidden = true);
  // Only a change is written, so a screen reader does not read it again at each read.
  if ($('#lockout-note-text').textContent !== said.note) $('#lockout-note-text').textContent = said.note;
}
app.drawLockout = drawLockout;

// ---- PCs locked out: the top bar's chip ("PC locked", "2 PCs locked") and the card it opens ----

/** What the chip is drawn from: this PC's lockout (the lock's node view) and whether TOMLIN is open in this browser. */
/** @type {{ here: any, open: boolean }} */
const lockUi = { here: null, open: true };
/** The most a lockout runs, from when it began (src/share.ts AWAY_MOST_MS): Change time never offers later. */
const LOCK_MOST_MS = 12 * 3600_000;

/**
 * Every PC of the admin's locked out now: this PC (when it is a node locked out) and each linked PC whose owner locked
 * it (Home's PCs, /api/home/pcs: `awaySince`, `awayUntil`). A PC this one is only a guest on is left out: it takes no
 * Remove lock or Change time from here. `since`, `ends`: times in ms (NaN when that PC does not say).
 */
function lockedPcs() {
  const list = [];
  if (lockUi.here) list.push({ key: 'here', here: true, name: 'This PC', since: Date.parse(lockUi.here.away), ends: lockUi.here.ends ? Date.parse(lockUi.here.ends) : NaN });
  for (const p of homeUi.pcs ?? []) {
    if (p.activity !== 'owner' || p.guest || p.id === 'here') continue;
    list.push({ key: p.id, id: p.id, here: false, name: app.pcShown?.(p.id, p.name) ?? p.name, since: p.awaySince ? Date.parse(p.awaySince) : NaN, ends: p.awayUntil ? Date.parse(p.awayUntil) : NaN });
  }
  return list;
}

/** A time in words, with its day when it is not today. */
const lockAt = t => `${new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}${new Date(t).toDateString() === new Date().toDateString() ? '' : ` on ${new Date(t).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })}`}`;
/** How long is left, in words: "3 h 20 min", "41 min". */
const lockLeft = ms => {
  const min = Math.max(1, Math.ceil(ms / 60_000));
  return min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`;
};

/** One locked PC's line on the card: until when, or since when for a PC that does not say. */
function lockLine(x, now = Date.now()) {
  // A lockout set on a TOMLIN from before the 12-hour cap can say a later end, and an update cannot reach a locked PC to
  // cap it: said plainly, with Remove lock as the way to end it.
  if (!Number.isNaN(x.ends) && !Number.isNaN(x.since) && x.ends > x.since + LOCK_MOST_MS + 60_000) return `${x.name}: locked out since ${lockAt(x.since)}, set by an older TOMLIN to end at ${lockAt(x.ends)}, past the 12-hour most. Press Remove lock to end it, then update that PC.`;
  if (!Number.isNaN(x.ends)) return `${x.name}: locked out until ${lockAt(x.ends)} (${x.ends > now ? `${lockLeft(x.ends - now)} left` : 'ends within a minute'}).`;
  return `${x.name}: locked out${Number.isNaN(x.since) ? '' : ` since ${lockAt(x.since)}`}. That PC does not say until when (its TOMLIN is older).`;
}

/**
 * The new ends Change time offers, from now: 1, 3 and 6 hours, and the most (12 hours from when the lockout began),
 * each only while it is before the most; then End now (the same as Remove lock).
 */
function lockChoices(x, now = Date.now()) {
  const most = Number.isNaN(x.since) ? NaN : x.since + LOCK_MOST_MS;
  const out = [];
  for (const h of [1, 3, 6]) {
    const t = now + h * 3600_000;
    if (Number.isNaN(most) || t < most - 5 * 60_000) out.push({ value: new Date(t).toISOString(), text: `${h} hour${h > 1 ? 's' : ''} from now (${lockAt(t)})` });
  }
  if (!Number.isNaN(most) && most > now + 60_000) out.push({ value: new Date(most).toISOString(), text: `Until ${lockAt(most)} (the most: 12 hours from when it began)` });
  out.push({ value: 'now', text: 'End now' });
  return out;
}

/** Remove lock on one PC: this PC as the note's button does; a linked PC as its card's Start it again. */
async function lockRemove(x, confirm = false) {
  if (x.here) return (await removeLockout()) ? { ok: true } : { error: 'The lock was not removed: see This PC for why.' };
  try {
    await api('/api/remotes', { action: 'back', id: x.id, confirm });
    return { ok: true };
  } catch (e) {
    // Within an hour of the press there, that PC asks first: said on the card, and the button asks again.
    return { error: e.message, needConfirm: e.data?.needConfirm === true };
  }
}

/** Change time on one PC: a new end, up to 12 hours from when its lockout began (that PC refuses later). */
async function lockChange(x, until) {
  if (x.here) {
    let fault = '';
    const ok = await nodeShare({ awayUntil: until }, undefined, { homeUi, api, nodeFault: m => void (fault = m), nodePinNeed: () => undefined, askAppPin, store, openAppLockNew, refreshNodes });
    drawLockout(await api('/api/applock').catch(() => null));
    return ok ? { ok: true } : { error: fault || 'The time was not changed.' };
  }
  try {
    const r = await api('/api/remotes', { action: 'away-end', id: x.id, until });
    return { ok: true, text: r.text };
  } catch (e) {
    return { error: e.message };
  }
}

/** Read again after a change: this PC's lockout and the linked PCs, so the chip, the note and the padlocks follow. */
async function lockReadAgain() {
  drawLockout(await api('/api/applock').catch(() => null));
  await app.refreshPcs?.();
}

/**
 * One locked PC on a card: its line, Remove lock, and Change time (a new end from the list, then Change). `after`: run
 * once a change is made, with the words that say it was done (the card draws itself again).
 */
function lockRow(x, after, line = lockLine(x)) {
  const said = el('p', { class: 'set-said', role: 'status' });
  const pick = el('select', { 'aria-label': `New end for the lockout on ${x.name}`, 'data-key': `lock-time:${x.key}` }, ...lockChoices(x).map(c => el('option', { value: c.value, text: c.text })));
  let confirm = false;
  // Done: said on the row at once, its buttons kept off, then the card reads again (the row goes once that PC says so).
  const done = words => {
    said.textContent = words;
    remove.disabled = change.disabled = pick.disabled = true;
    after(words);
  };
  const remove = el('button', { class: 'btn primary', type: 'button', 'data-key': x.here ? 'node-away-remove' : `lock-remove:${x.key}`, text: 'Remove lock', onclick: async () => {
    remove.disabled = true;
    const r = await lockRemove(x, confirm);
    if (r.ok) return done(`Lock removed: ${x.name} can be used from the network again.`);
    remove.disabled = false;
    said.textContent = r.error;
    if (r.needConfirm) {
      confirm = true;
      remove.textContent = 'Remove lock anyway';
    }
  } });
  const change = el('button', { class: 'btn', type: 'button', 'data-key': `lock-change:${x.key}`, text: 'Change time', onclick: async () => {
    change.disabled = true;
    const now = pick.value === 'now';
    const r = now ? await lockRemove(x, true) : await lockChange(x, pick.value);
    if (r.ok) return done(now ? `Lock removed: ${x.name} can be used from the network again.` : r.text || `New end set: ${x.name} is locked out until ${lockAt(Date.parse(pick.value))}.`);
    change.disabled = false;
    said.textContent = r.error;
  } });
  return el('div', { class: 'lock-row', 'data-pc': x.key },
    el('p', { text: line }),
    el('div', { class: 'team-actions' }, remove, el('span', { class: 'lock-time' }, pick, change)),
    said);
}

/** The chip in the top bar while TOMLIN is open and any of the admin's PCs is locked out; it opens the card. */
function drawLockChip() {
  const chip = $('#lock-chip');
  if (!chip) return;
  const list = lockUi.open ? lockedPcs() : [];
  chip.hidden = !list.length;
  if (!list.length) return;
  const words = list.length === 1 ? 'PC locked' : `${list.length} PCs locked`;
  if ($('#lock-chip-text').textContent !== words) $('#lock-chip-text').textContent = words;
  chip.title = `${list.map(x => lockLine(x)).join('\n')}\nPress to remove a lock or change its time.`;
  // An open card follows a change made elsewhere (a lockout that ended, a new one).
  if ($('#lock-card')) drawLockCard();
}
app.drawLockChip = drawLockChip;

/** The card the chip (and a PC's padlock) opens: each locked PC with its end, Remove lock and Change time. */
function drawLockCard() {
  const box = $('#lock-card');
  if (!box) return;
  const list = lockedPcs();
  const body = /** @type {HTMLElement} */ (box.querySelector('.lock-list'));
  const saidAll = /** @type {HTMLElement} */ (box.querySelector('.lock-card-said'));
  // The last lock gone: the card says so, then closes by itself after a moment (Close closes it at once).
  if (!list.length) {
    if (!saidAll.textContent) return void /** @type {HTMLButtonElement | null} */ (box.querySelector('.close-done'))?.click();
    body.replaceChildren();
    if (!box.dataset.closing) { box.dataset.closing = '1'; setTimeout(() => /** @type {HTMLButtonElement | null} */ (box.querySelector('.close-done'))?.click(), 2500); }
    return;
  }
  // Not drawn again while a list is open or a button is pressed in it, so a pick is never lost under the hand.
  if (box.contains(document.activeElement) && document.activeElement !== box && body.dataset.seen === list.map(x => `${x.key}:${x.ends}`).join(' ')) return;
  body.dataset.seen = list.map(x => `${x.key}:${x.ends}`).join(' ');
  body.replaceChildren(...list.map(x => lockRow(x, words => { saidAll.textContent = words; void lockReadAgain(); })));
}

/** Opens the card of the PCs locked out (from the chip, or from a locked PC's padlock). */
function openLockCard() {
  if ($('#lock-card') || !lockedPcs().length) return;
  const box = el('dialog', { id: 'lock-card', class: 'help', 'aria-labelledby': 'lock-card-title' });
  const close = () => { box.close(); box.remove(); };
  const n = lockedPcs().length;
  box.append(el('div', { class: 'help-body' },
    el('h2', { id: 'lock-card-title', text: n > 1 ? 'PCs locked out' : 'PC locked out' }),
    el('p', { class: 'hint', text: 'No one can use a locked PC from the network. Remove lock starts it again now; Change time sets a new end, at most 12 hours from when the lockout began.' }),
    el('div', { class: 'lock-list' }),
    el('p', { class: 'set-said lock-card-said', role: 'status' }),
    el('div', { class: 'team-actions' }, el('button', { class: 'btn close-done', type: 'button', text: 'Close', onclick: close }))));
  box.addEventListener('cancel', close);
  document.body.append(box);
  drawLockCard();
  box.showModal();
}
app.openLockCard = openLockCard;
$('#lock-chip').addEventListener('click', openLockCard);
$('#lockout-note-remove').addEventListener('click', async () => {
  const btn = /** @type {HTMLButtonElement} */ ($('#lockout-note-remove'));
  btn.disabled = true;
  const ok = await removeLockout();
  btn.disabled = false;
  $('#lockout-note-said').textContent = ok ? '' : 'The lock was not removed: see This PC for why.';
  $('#lockout-note-said').hidden = ok;
});

/**
 * On a node its owner locked out ("I need to use this PC"): a card says so, with how long is left, and Remove lock
 * starts the sharing again at once. Shown at every page open and after every PIN unlock while the lockout lasts; Keep
 * it hides it for this page open only. (Asked once per unlock before: TOMLIN restarted by an update and unlocked again
 * showed none, and a lockout with no end ran on with no way to remove it on the page.)
 */
async function lockedOutAsk() {
  const v = await api('/api/applock').catch(() => null);
  drawLockout(v);
  const said = v?.open ? lockoutWords(v.node) : null;
  if (!said || $('#node-away-ask')) return;
  const box = el('dialog', { id: 'node-away-ask', class: 'help', 'aria-labelledby': 'node-away-ask-title' });
  const close = () => { box.close(); box.remove(); };
  // The same two actions as the top bar's card: Remove lock, and Change time (a new end, at most 12 hours from the start).
  const here = lockedPcs().find(x => x.here);
  box.append(el('div', { class: 'help-body' },
    el('h2', { id: 'node-away-ask-title', text: 'This PC is locked out' }),
    here ? lockRow(here, () => void lockReadAgain().then(() => setTimeout(close, 2500)), said.card) : el('p', { text: said.card }),
    el('div', { class: 'team-actions' },
      el('button', { class: 'btn', type: 'button', text: 'Keep it', onclick: close }))));
  box.addEventListener('cancel', close);
  document.body.append(box);
  box.showModal();
}
app.lockedOutAsk = lockedOutAsk;
lockedOutAsk().catch(() => undefined);

(async () => {
  if (store('node-on-after-lock') !== '1') return;
  const v = await api('/api/applock').catch(() => null);
  if (!v?.on || !v.open) return;
  const role = nodeOnAfterLockBody(store);
  store('node-on-after-lock', '');
  store('node-allow-after-lock', '');
  await openThisPc();
  await nodeShare({ on: true, ...role });
})();
