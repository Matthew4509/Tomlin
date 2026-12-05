// @ts-check
// Network and This PC (nodes.js): which page a part is on, and saving a change to this node.
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/**
 * Shows the part named (linked, guests, advanced); pc and sharing open This PC at that part. `page` is nodes.js's own
 * names unless a test gives its own.
 * @param {string} name
 * @param {any} [page]
 */
function netSection(name, page) {
  // The page's names (script-level in nodes.js and app.js), read only when no `page` is given.
  const p = page ?? { NET_ROLES, THISPC_PARTS, thisPcAt, netRole, store, app };
  if (p.THISPC_PARTS[name]) return p.thisPcAt(name);
  if (name === 'guests') return void p.app.openGuests?.();
  const now = p.store('net-role');
  if (p.NET_ROLES[now]?.includes(name)) return p.netRole(now);
  p.netRole(['admin', 'node'].find(r => p.NET_ROLES[r].includes(name)));
}

/**
 * Saves a change to this node (true when it was saved); `onSaved` gets the answer, before the page is drawn again.
 * `page` is nodes.js's own names unless a test gives its own.
 * @param {Record<string, any>} body
 * @param {(reply: any) => void} [onSaved]
 * @param {any} [page]
 */
async function nodeShare(body, onSaved, page) {
  // The page's names (script-level in home.js, nodes.js and app.js), read only when no `page` is given.
  const p = page ?? { homeUi, api, nodeFault, nodePinNeed, askAppPin, store, openAppLockNew, refreshNodes };
  // While this PC is a node, a change needs the app lock PIN: asked when the server says so, again after a wrong one.
  let appPin;
  let saved = false;
  p.homeUi.nodeSaving = (p.homeUi.nodeSaving ?? 0) + 1;
  try {
    for (;;) {
      try {
        const reply = await p.api('/api/share', appPin === undefined ? body : { ...body, appPin });
        p.nodeFault('');
        p.nodePinNeed(false);
        saved = true;
        onSaved?.(reply);
      } catch (e) {
        if (e.data?.needAppPin) {
          appPin = await p.askAppPin(appPin === undefined ? '' : e.message);
          if (appPin !== null) continue;
          p.nodeFault('');
        } else if (e.data?.needAppLock) {
          // A node must have the app lock: its window opens straight away, and the switch says so once, beside itself
          // (not in red at the top too). Once the PIN is saved (the app locks and the page opens again), this page comes
          // back and the tick is finished: the node turns on without being ticked again.
          p.nodeFault('');
          p.nodePinNeed(true);
          p.store('node-on-after-lock', body.on === true ? '1' : '');
          p.openAppLockNew();
        } else {
          p.nodeFault(e.message);
        }
      }
      break;
    }
  } finally {
    p.homeUi.nodeSaving--;
  }
  p.homeUi.drawn.paired = p.homeUi.drawn.passes = p.homeUi.drawn.passSync = p.homeUi.drawn.passAsks = p.homeUi.drawn.peers = null;
  await p.refreshNodes();
  return saved;
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { netSection, nodeShare });
