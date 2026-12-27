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
          // The ticks of the role picked (Node) go with it, so the node turns on with them.
          p.store('node-allow-after-lock', body.on === true && body.allow ? JSON.stringify(body.allow) : '');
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

/**
 * The ticks a node starts with the first time it is turned on, as the server sets them when none are sent
 * (src/jobrun/node.ts setShare): Allow all, and PCs its host introduces may connect directly.
 */
const NODE_FIRST_ALLOW = { pull: true, backup: true, update: true, tune: true, receive: true, give: true, lend: true, off: true, peer: true };
/** Ticks that say a PC was a node with its own permissions once (the first-time set is not put over them). */
const NODE_OWN_TICKS = ['pull', 'backup', 'update', 'tune', 'receive', 'give', 'lend', 'peer'];

/**
 * What to save for a role picked at the top of This PC (null: nothing to change, or it cannot be picked here).
 * Admin turns the node off; Node and Backup turn it on (or keep it on) with Enable backups off or on. Guest pass is
 * given by other PCs' passes, so it is never saved from here; a Bootable USB node never keeps backups.
 * @param {'admin' | 'node' | 'backup' | 'guest'} want
 * @param {{ on?: boolean, usbNode?: boolean, allow?: Record<string, boolean> } | null | undefined} sh
 * @returns {{ on?: boolean, allow?: Record<string, boolean> } | null}
 */
function roleBody(want, sh) {
  if (!sh) return null;
  const on = sh.on === true;
  if (want === 'admin') return on ? { on: false } : null;
  if (want !== 'node' && want !== 'backup') return null;
  const backup = want === 'backup';
  if (backup && sh.usbNode === true) return null;
  const now = sh.allow ?? {};
  if (on) return (now.backup === true) === backup ? null : { allow: { ...now, backup } };
  // Never a node with ticks of its own: it starts with the first-time set, as the server gives it, with backups as picked.
  const own = NODE_OWN_TICKS.some(k => now[k] === true);
  return { on: true, allow: { ...(own ? now : { ...now, ...NODE_FIRST_ALLOW }), backup } };
}

/**
 * The node turned on after the app lock's PIN is made and typed (lock.js, adminpc.js, the no-PIN button): the ticks of
 * the role that was picked, kept beside "node-on-after-lock" (none kept: the server's first-time set).
 * @param {(key: string, value?: string) => string | null} keep the page's store()
 * @returns {{ allow?: Record<string, boolean> }}
 */
function nodeOnAfterLockBody(keep) {
  try {
    const allow = JSON.parse(keep('node-allow-after-lock') || 'null');
    return allow && typeof allow === 'object' ? { allow } : {};
  } catch {
    return {};
  }
}

/**
 * "Primary purpose: Node | Backup" beside the permissions: a preset only, saved as the ticks it sets. Node switches on
 * every permission but Enable backups (backups off); Backup switches Enable backups on and every other one off.
 * @param {'node' | 'backup'} want
 * @param {string[]} keys the switches on the page (their data-allow)
 * @returns {Record<string, boolean>}
 */
function purposeAllow(want, keys) {
  return Object.fromEntries(keys.map(k => [k, want === 'node' ? k !== 'backup' : k === 'backup']));
}
/**
 * The preset the ticks match, or null when they match neither (changed by hand): neither button shows as picked then.
 * @param {Record<string, boolean | undefined>} allow
 * @param {string[]} keys
 * @returns {'node' | 'backup' | null}
 */
function purposeOf(allow, keys) {
  for (const want of /** @type {const} */ (['node', 'backup'])) {
    const p = purposeAllow(want, keys);
    if (keys.every(k => (allow[k] === true) === p[k])) return want;
  }
  return null;
}

/**
 * "CPU threads apps may use" (src/compute.ts THREAD_CHOICES): the select filled with the choices this PC offers, the
 * saved one picked. Drawn again only when the choices change, so a pick being made is not lost to a refresh.
 * @param {HTMLSelectElement} sel
 * @param {{ choice: string, choices: { value: string, label: string }[] } | null | undefined} v
 */
function threadsShown(sel, v) {
  if (!v) return;
  const sig = JSON.stringify(v.choices);
  if (sel.dataset.sig !== sig) {
    sel.dataset.sig = sig;
    sel.replaceChildren(...v.choices.map(c => Object.assign(document.createElement('option'), { value: c.value, textContent: c.label })));
  }
  if (document.activeElement !== sel) sel.value = v.choice;
}
if (typeof globalThis !== 'undefined') Object.assign(globalThis, { netSection, nodeShare, roleBody, nodeOnAfterLockBody, NODE_FIRST_ALLOW, purposeAllow, purposeOf, threadsShown });
