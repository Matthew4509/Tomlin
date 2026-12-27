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
