// @ts-check
// Network and This PC: this PC as a node (its switch, name, setup code, PIN, port and address), what linked PCs and
// guests may do here, the models other PCs may use, and a linked PC's permissions changed from here.
// A plain script of the one page: it shares home.js's names (homeUi, setView, keepFocus, ...) and runs after it, in the
// order index.html lists (home.js, nodes.js, linking.js, update.js, adminpc.js).
'use strict';

// ---- Network (this PC as a node, and the models other PCs may use; finding and linking PCs) and This PC:
// models and updates (the models on this PC, Update this install) as tiles with their
// memory bars, and the models on this PC. Every figure comes from /api/nodes (measured by the memory samplers). ----

const NODE_GB = n => `${(n / 2 ** 30).toFixed(n >= 10 * 2 ** 30 ? 0 : 1)} GB`;

/** A memory bar: each part shaded differently and named in the line under it. */
function memBar(bar, label) {
  const track = el('div', { class: 'mbar', role: 'img', 'aria-label': `${label}: ${bar.text}` });
  for (const s of bar.segments) {
    const part = el('span', { class: `mb mb-${s.kind}`, title: `${s.label}: ${NODE_GB(s.bytes)}` });
    // Set through the style property: the page's security policy ignores a style attribute.
    part.style.width = `${(s.share * 100).toFixed(2)}%`;
    track.append(part);
  }
  return el('div', { class: 'mbar-box' }, el('span', { class: 'mbar-title', text: label }), track, el('span', { class: 'hint', text: bar.text }));
}

/**
 * A linked PC's memory on its card, short: the name on the left, "7.1 GB used of 32 GB" on the right, the bar under
 * them. The long words (models loaded, other programs, free) stay in the bar's tooltip and its spoken label.
 */
function memLine(bar, label) {
  const used = bar.segments.filter(s => s.kind !== 'free').reduce((n, s) => n + s.bytes, 0);
  const total = used + (bar.segments.find(s => s.kind === 'free')?.bytes ?? 0);
  const box = memBar(bar, label);
  box.classList.add('mbar-short');
  box.title = bar.text;
  /** @type {Element} */ (box.querySelector('.mbar-title')).after(el('span', { class: 'mbar-sum', text: `${used < 0.05 * 2 ** 30 ? '0 GB' : NODE_GB(used)} used of ${NODE_GB(total)}` }));
  /** @type {Element} */ (box.querySelector(':scope > .hint')).remove();
  return box;
}

function drawNodes(n) {
  homeUi.nodes = n;
  drawNodeSwitch(n);
  app.drawNetMap?.();
  // This PC's memory and what is loaded are in the top bar (its rings and the models loaded). The models list on
  // Settings > This PC is the one in this PC's window (pcs.js), drawn when the page opens.
}

/** A model hidden, shown or deleted: the lists a model is picked from are read again (chat, Hire staff, Edit Staff). */
function modelListsChanged() {
  loadModels().catch(() => undefined);
  teamLoad().catch(() => undefined);
  app.hireRedraw?.();
}

/**
 * Network is about the other PCs: the linked ones, guests, direct links, admin access and the cluster. This PC itself (as a
 * node, its setup and the sharing and cluster permissions) is on This PC: the node and storage tabs are links to it, and a
 * part asked for by its old name (pc, sharing) opens This PC there (netSection).
 */
const NET_ROLES = {
  admin: ['linked', 'guests', 'advanced'],
};
/** The parts of this PC that moved to This PC: their element there. */
const THISPC_PARTS = { pc: '#role-switch', node: '#role-switch', sharing: '#thispc-sharing' };
function netRole(role) {
  const at = NET_ROLES[role] ? role : 'admin';
  for (const s of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#nodes .net-sec'))) s.hidden = !NET_ROLES[at].includes(s.dataset.sec);
  for (const b of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#net-menu .net-tab'))) {
    const on = b.dataset.role === at;
    b.classList.toggle('on', on);
    if (on) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  store('net-role', at);
}
// netSection (shows the part named; pc and sharing open This PC at that part): public/lib/nodepage.js.
app.netSection = netSection;
for (const b of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#net-menu .net-tab'))) b.addEventListener('click', () => (b.dataset.thispc ? thisPcAt(b.dataset.thispc) : netRole(b.dataset.role)));
netRole(store('net-role'));

/** This PC's role (the choice at the top), then, as a node, its setup (name, setup code, optional PIN, port) and the PCs linked to it. */
function drawNodeSwitch(n) {
  const sh = n.share;
  const typing = el => document.activeElement === el;
  // While a change is being saved (and its PIN window is open) the boxes keep what was just clicked; once it is saved, or
  // cancelled, they show what the server has, focused or not (a tick cannot be half typed). Drawn from the 3-second
  // refresh before, a box could show the opposite of the server after the PIN window, and the next click undid the change.
  const saving = homeUi.nodeSaving > 0;
  roleSwitchShow();
  // Under the choice: what a node does next, or why it is not shared; nothing while it is not a node.
  const line = sh.error ? `Not shared: ${sh.error}` : sh.on && sh.listening ? 'Enter the setup code into the other PCs to allow them remote access.' : '';
  $('#node-on-line').textContent = line;
  $('#node-on-line').hidden = !line;
  // Everything that only exists while this PC is a node (its setup, the permissions, the PIN and port) is hidden together,
  // the Sharing and cluster permissions part with it.
  for (const g of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.node-gated'))) g.hidden = !sh.on;
  $('#thispc-sharing').hidden = !sh.on;
  $('#net-sharing-off').hidden = sh.on;
  // "Open sharing permissions" said why the ticks were not showing: gone once they show.
  if (sh.on) $('#node-allow-why').hidden = true;
  // "A node must have the app lock" beside the switch: gone once the node is on or the lock is set.
  if (sh.on || sh.appLock) nodePinNeed(false);
  // A node running with no PIN (its owner refused one) says so under the switch, for as long as it has none.
  $('#node-nopin-note').hidden = !(sh.on && sh.noPin);
  if (!typing($('#node-name')) && !saving) $('#node-name').value = sh.name;
  if (!typing($('#node-port')) && !saving) $('#node-port').value = String(sh.port);
  $('#node-code').textContent = sh.code;
  // Each setup code links one PC, then a new one is made (audit X4): who used the last one, and when.
  const ll = sh.lastLinked;
  $('#node-linked').hidden = !ll;
  $('#node-linked').textContent = ll ? `Last linked: "${ll.name}" on ${new Date(ll.at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}, with the code before this one (each code links one PC). Not you? Remove it under "PCs linked to this one" below.${ll.dropped ? ` The oldest link, "${ll.dropped}", was removed to make room (10 at most).` : ''}` : '';
  // Too many wrong setup codes from the home network in 10 minutes: linking waits (S3).
  $('#node-link-paused').hidden = !sh.linkPaused;
  $('#node-link-paused').textContent = sh.linkPaused ? `(!) Linking to this PC is paused for ${sh.linkPaused} minute${sh.linkPaused > 1 ? 's' : ''}: too many wrong setup codes were typed from your home network. If nobody here typed them, press New code.` : '';
  const asig = JSON.stringify(sh.addresses);
  if (asig !== homeUi.drawn.addrs) {
    homeUi.drawn.addrs = asig;
    // The home connection first; a virtual-machine, hotspot or VPN one is marked as not the one to type (2.0.64).
    const addrs = [...sh.addresses].sort((x, y) => (x.kind === 'home' ? 0 : 1) - (y.kind === 'home' ? 0 : 1));
    $('#node-addrs').replaceChildren(...(addrs.length ? addrs.map(a => {
      const copy = el('button', { class: 'link', type: 'button', text: 'Copy' });
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(a.address);
          copy.textContent = 'Copied';
        } catch {
          copy.textContent = 'Select it and copy';
        }
        setTimeout(() => { copy.textContent = 'Copy'; }, 2000);
      });
      return el('div', { class: 'node-code-row' }, el('code', { class: 'node-addr', text: a.address }), el('span', { class: 'hint', text: a.kind && a.kind !== 'home' ? `${a.via} (ignore: not your home network)` : a.via }), copy);
    }) : [el('p', { class: 'hint', text: 'No home-network address: this PC is not connected to a router (check its Wi-Fi or cable).' })]));
  }
  if (!saving) $('#node-autostart').checked = !!sh.autostart;
  // The PC is asked to step aside on the lock screen only ("Send host": the main PC decides). While it is logged out,
  // this says so, and Start it again here brings it back before the hours are up.
  const away = sh.away ? new Date(sh.away).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : null;
  $('#node-away').hidden = !away;
  $('#node-away-line').textContent = away
    ? `Stopped for a while since ${away}. The main PC was told "I need to log off for now" and sends the work elsewhere. It can start this PC again (within the hour it asks first), or press Start it again here.`
    : '';
  if (!saving) $('#node-pin-on').checked = sh.pinOn;
  $('#node-pin-line').hidden = !sh.pinOn;
  // Drawn again only when the PIN changes, so a click on New PIN is never lost to a refresh.
  if (sh.pinOn && $('#node-pin-line').dataset.pin !== sh.pin) {
    $('#node-pin-line').dataset.pin = sh.pin;
    $('#node-pin-line').replaceChildren(`PIN: ${sh.pin} `, el('button', { class: 'link', type: 'button', text: 'New PIN', onclick: async () => {
      // Asked first, as New code is: a PC that links from then on needs the new PIN.
      if (await askHere($('#node-pin-ask'), 'Make a new link PIN? PCs already linked keep working; the old PIN stops working for new links.', 'Make a new PIN', 'Keep this PIN', false)) nodeShare({ newPin: true });
    } }));
  }
  // A new admin PC linked while others still are (this PC sold, moved, or its old admin PC replaced): a card that names
  // them, with Remove the others or Keep them all. Kept them: not asked again for that link (kept in this browser).
  const kept = (() => { try { return localStorage.getItem('tomlin.linkedKept') ?? ''; } catch { return ''; } })();
  const ll2 = sh.lastLinked;
  const fresh = ll2 ? sh.paired.filter(x => !x.guest && x.name === ll2.name).sort((p, q) => String(q.at).localeCompare(String(p.at)))[0] : null;
  const before = fresh ? sh.paired.filter(x => !x.guest && x !== fresh) : [];
  const linkedCard = fresh && before.length && kept !== ll2.at ? el('div', { class: 'set-card node-linked-card', role: 'status' },
    el('p', {}, el('strong', { text: `Now linked to "${fresh.name}".` }), ` Still linked from before: ${before.map(x => `"${x.name}"`).join(', ')}. A PC that was sold, moved to another network or replaced should not keep its link here.`),
    el('div', { class: 'node-code-row' },
      el('button', { class: 'btn', type: 'button', text: before.length === 1 ? `Remove "${before[0].name}"` : 'Remove the others', onclick: async e => {
        /** @type {HTMLButtonElement} */ (e.currentTarget).disabled = true;
        for (const x of before) if (!(await nodeShare({ unpairId: x.id }))) break;
      } }),
      el('button', { class: 'btn quiet', type: 'button', text: 'Keep them all', onclick: e => { try { localStorage.setItem('tomlin.linkedKept', ll2.at); } catch { /* a browser that keeps nothing asks again */ } /** @type {HTMLElement} */ (e.currentTarget).closest('.node-linked-card')?.remove(); homeUi.drawn.paired = ''; } }))) : null;
  const psig = JSON.stringify(sh.paired) + (linkedCard ? '|card' : '');
  if (psig !== homeUi.drawn.paired) {
    homeUi.drawn.paired = psig;
    $('#node-paired').replaceChildren(...(linkedCard ? [linkedCard] : []), ...(sh.paired.length ? [el('p', { class: 'hint', text: 'PCs linked to this one:' }), ...sh.paired.map((x, k) => el('div', { class: 'job-remote' }, el('span', { text: x.name }), el('span', { class: 'hint', text: x.old ? 'linked before the link was encrypted: link it again from that PC' : x.guest ? `guest, since ${new Date(x.at).toLocaleDateString()}${x.expires ? `, until ${new Date(x.expires).toLocaleDateString()}` : ''}` : `since ${new Date(x.at).toLocaleDateString()}` }),
      el('button', { class: 'link', type: 'button', text: 'Remove', onclick: async () => { if (await askHere($('#node-paired-ask'), `Stop lending to "${x.name}"? It would need the setup code again.`, `Stop lending to ${x.name}`, 'Keep it linked')) nodeShare({ unpair: k, unpairId: x.id }); } })))] : []));
  }
  // A4: new PCs asking for backups kept here, each with Allow / Don't allow (owner.js).
  app.drawClaims?.(sh.claims);
  drawNodeShare(sh);
  drawNodeAllow(sh);
  drawGuestPasses(sh);
  drawDirectLinks(sh);
  drawHostPinsHeld(n.hostPins ?? [], sh);
}

/**
 * The admin PCs that gave this PC their admin key (or, before 2.1.31, a typed host PIN), under the PCs
 * linked to this one: each named, with Take it away (that host then asks this PC's own PIN again).
 */
function drawHostPinsHeld(list, sh) {
  const sig = JSON.stringify([list, sh.paired.map(x => [x.id, x.name])]);
  if (sig === homeUi.drawn.hostPins) return;
  homeUi.drawn.hostPins = sig;
  const nameOf = x => sh.paired.find(p => p.id === x.id)?.name ?? x.name;
  $('#node-host-pins').replaceChildren(...(list.length ? [el('p', { class: 'hint', text: 'Admin PCs that hold a key for this PC (unlocking that PC updates this PC, turns it off or deletes a model, still only with the ticks above):' }),
    ...list.map(x => el('div', { class: 'job-remote' }, el('span', { text: nameOf(x) }), el('span', { class: 'hint', text: x.at ? `since ${new Date(x.at).toLocaleDateString()}` : '' }),
      el('button', { class: 'link', type: 'button', text: 'Take it away', onclick: async () => { if (await askHere($('#node-paired-ask'), `Take the ${x.key ? 'admin key' : 'old host PIN'} away from "${nameOf(x)}"? It then asks for this PC's own app lock PIN again to update it, turn it off or delete a model. It stays linked.`, 'Take it away', 'Keep it')) nodeShare({ hostPinDrop: x.id }); } })))] : []));
}

/** A direct copy being followed on the page: the pair, the model's name, and the timer that asks how it goes. */
const peerFollow = { timer: 0 };

/**
 * Direct links between PCs (src/jobrun/peersync.ts on a host, src/peerlink.ts on a node): the links on this PC, each with
 * Remove; the pairs this PC introduced, each with Check, Copy a model and End; and Introduce two linked PCs. The part is
 * shown only when there is something to show or do (a node with links, or a host with two PCs that can talk directly).
 */
function drawDirectLinks(sh) {
  const view = sh.peerLinks ?? { pairs: [], pcs: [] };
  const here = sh.peersHere ?? [];
  const pcs = view.pcs ?? [];
  const able = pcs.filter(p => p.can !== false);
  $('#direct-links').hidden = !here.length && !(view.pairs ?? []).length && able.length < 2;
  const sig = JSON.stringify([view, here]);
  if (sig === homeUi.drawn.peers) return;
  homeUi.drawn.peers = sig;
  // Drawn again after every saved change (and when the lists change): what was chosen in Introduce and in each Copy
  // list is put back when it is still there, so a pick being made is not reset to the first PCs or model.
  const a = $('#node-peer-a');
  const b = $('#node-peer-b');
  const keptA = a.value;
  const keptB = b.value;
  /** @type {Record<string, string>} */
  const keptCopy = {};
  for (const s of /** @type {NodeListOf<HTMLSelectElement>} */ ($('#node-peer-pairs').querySelectorAll('select[data-pair]'))) keptCopy[s.dataset.pair ?? ''] = s.selectedOptions[0]?.dataset.key ?? '';
  const said = $('#node-peer-said');
  const ask = $('#node-peer-ask');
  const when = t => new Date(t).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const scopeWords = s => (s ?? []).map(x => ({ copy: 'copies models', runner: 'sends runners', cluster: 'cluster' })[x] ?? x).join(', ');
  // Two linked PCs with one name are told apart by their computer name (app.pcShown).
  const nm = p => app.pcShown(p.id, p.name);
  $('#node-peers-here').replaceChildren(...(here.length ? [el('p', { class: 'hint', text: 'Linked directly to this PC:' }),
    ...here.map(p => el('div', { class: 'job-remote' },
      el('span', { text: p.name }),
      el('span', { class: 'hint', text: `introduced by "${p.host}" · ${scopeWords(p.scopes)}` }),
      el('span', { class: 'hint', text: p.lastUsed ? `last used ${when(p.lastUsed)}` : 'not used yet' }),
      el('button', { class: 'link', type: 'button', text: 'Remove', onclick: async () => { if (await askHere(ask, `Remove the direct link with "${p.name}"? It stops at once on this PC, and "${p.host}" cannot put it back.`, 'Remove the link', 'Keep it')) nodeShare({ peerRemoveHere: p.id }); } })))] : []));
  // The pairs this PC introduced: each with how it stands, Check, Copy a model and End.
  const syncWords = s => (s.sync === 'latest' ? '' : ` · "${nm(s)}" ${s.said || 'has not been told yet'}`);
  const modelsOf = id => (pcs.find(x => x.id === id)?.models ?? []);
  const copyPick = p => {
    const choices = [[p.a, p.b], [p.b, p.a]].flatMap(([from, to]) => modelsOf(from.id).map(m => ({ from, to, m })));
    if (!choices.length) return el('span', { class: 'hint', text: 'Neither PC shares a model to copy.' });
    const copyKey = c => `${c.from.id}|${c.to.id}|${c.m.id}`;
    const pair = `${p.a.id}|${p.b.id}`;
    const sel = el('select', { 'aria-label': `The model to copy between "${nm(p.a)}" and "${nm(p.b)}"`, 'data-pair': pair }, ...choices.map((c, i) => el('option', { value: String(i), 'data-key': copyKey(c), text: `${c.m.name}: from ${nm(c.from)} to ${nm(c.to)}` })));
    const was = choices.findIndex(c => copyKey(c) === keptCopy[pair]);
    if (was >= 0) sel.value = String(was);
    const go = el('button', { class: 'btn', type: 'button', text: 'Copy it', onclick: async () => {
      const c = choices[Number(sel.value)];
      said.textContent = `Asking "${nm(c.to)}" to copy ${c.m.name} from "${nm(c.from)}"…`;
      await nodeShare({ peerCopy: { from: c.from.id, to: c.to.id, kind: c.m.kind, model: c.m.id } }, () => followCopy(c));
    } });
    return el('span', { class: 'node-peer-copy' }, sel, go);
  };
  $('#node-peer-pairs').replaceChildren(...((view.pairs ?? []).length ? [el('p', { class: 'hint', text: 'PCs this one introduced to each other:' }),
    ...view.pairs.map(p => el('div', { class: 'job-remote node-peer-pair' },
      el('span', { text: `${nm(p.a)} and ${nm(p.b)}` }),
      el('span', { class: 'hint', text: `${scopeWords(p.scopes)}${syncWords(p.a)}${syncWords(p.b)}` }),
      el('button', { class: 'link', type: 'button', text: 'Check', title: 'Each PC tries to reach the other directly now', onclick: () => {
        said.textContent = `Asking "${nm(p.a)}" and "${nm(p.b)}" to reach each other…`;
        nodeShare({ peerCheck: { a: p.a.id, b: p.b.id } }, r => { said.textContent = (r.peerCheck ?? []).map(l => `${l.from} to ${l.to}: ${l.ok ? `reached${l.address ? ` at ${l.address}` : ''}${l.ms ? ` in ${l.ms} ms` : ''}` : l.said || 'not reached'}`).join('. '); });
      } }),
      el('button', { class: 'link', type: 'button', text: 'End', onclick: async () => { if (await askHere(ask, `End the direct link between "${nm(p.a)}" and "${nm(p.b)}"? Each is told now, or when it is next on.`, 'End it', 'Keep it')) nodeShare({ peerRemove: { a: p.a.id, b: p.b.id } }); } }),
      copyPick(p)))] : []));
  // Introduce: two different linked PCs (one that runs an older TOMLIN is named as such, and refused by the host).
  // A PC that cannot be chosen is greyed, and one line says why (the reason was repeated in both lists, for each PC).
  const choosable = p => p.can !== false && p.allowed;
  const opts = () => pcs.map(p => el('option', { value: p.id, text: nm(p), disabled: !choosable(p) }));
  a.replaceChildren(...opts());
  b.replaceChildren(...opts());
  const open = [...a.options].map((o, i) => (o.disabled ? -1 : i)).filter(i => i >= 0);
  a.selectedIndex = open[0] ?? -1;
  b.selectedIndex = open[1] ?? open[0] ?? -1;
  const putBack = (s, v) => {
    if (v && [...s.options].some(o => o.value === v && !o.disabled)) s.value = v;
  };
  putBack(a, keptA);
  putBack(b, keptB);
  const stuck = pcs.filter(p => !choosable(p));
  const why = $('#node-peer-why');
  why.hidden = !stuck.length;
  why.textContent = stuck.length ? `Greyed PCs cannot be chosen: ${stuck.map(p => `${nm(p)} (${p.can === false ? 'older TOMLIN' : 'its owner has not ticked it'})`).join(', ')}.` : '';
  $('#node-peer-make').onclick = async () => {
    if (a.value === b.value) return void (said.textContent = 'Pick two different PCs.');
    said.textContent = '';
    await nodeShare({ peerIntroduce: { a: a.value, b: b.value, scopes: ['copy'] } }, () => { said.textContent = 'Introduced: each is told now, or when it is next on.'; });
  };
}

/** Follows a direct copy on the page until it ends: how much has come, then what it said. */
function followCopy(c) {
  clearTimeout(peerFollow.timer);
  const said = $('#node-peer-said');
  // Failed asks in a row: one is asked again 3 s later (the copy goes on meanwhile), up to 5, then the fault stays.
  let missed = 0;
  const tick = async () => {
    try {
      const r = await api('/api/share', { peerCopy: { from: c.from.id, to: c.to.id, action: 'state' } });
      missed = 0;
      const t = r.peerCopy?.transfer;
      if (!t) return void (said.textContent = `"${c.to.name}" has no copy under way from "${c.from.name}".`);
      if (t.state === 'working') {
        said.textContent = `"${c.to.name}" is copying ${t.what} from "${c.from.name}": ${gb(t.done)} of ${gb(t.bytes)}.`;
        peerFollow.timer = setTimeout(tick, 3000);
      } else said.textContent = t.said || `The copy ${t.state}.`;
    } catch (e) {
      said.textContent = ++missed < 5 ? `${e.message} Asking again…` : e.message;
      if (missed < 5) peerFollow.timer = setTimeout(tick, 3000);
    }
  };
  tick();
}

/** What was typed on each guest's request for more time (its reason and length), by "<pc>|<id>", kept over a redraw. */
/** @type {Map<string, { reason: string, length: string }>} */
const passAskTyped = new Map();
/**
 * Guest passes: one line each (its name, when it ends, last seen, the PCs and models it is for, or the host that gave
 * it; Remove; an ended one greyed, marked expired); a line for each linked node saying whether it holds the latest
 * passes; and "Make a guest pass" (name, length, and the PCs with their models: this PC when it is a node, and each
 * linked node). The code is shown once, from the answer that made it, and kept only on this page until Done.
 */
function drawGuestPasses(sh) {
  const when = t => new Date(t).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const pcs = (sh.passNodes ?? []).map(p => ({ ...p, models: p.self ? (sh.shareable ?? []) : (p.models ?? []) }));
  const pcName = id => (pcs.find(p => p.id === id)?.name ?? 'a PC no longer linked');
  const modelName = (pc, id) => pcs.find(p => p.id === pc)?.models.find(m => m.id === id)?.name ?? id;
  const sig = JSON.stringify([sh.passes, pcs.map(p => [p.id, p.name, p.models.map(m => [m.id, m.name])])]);
  if (sig !== homeUi.drawn.passes) {
    homeUi.drawn.passes = sig;
    const passes = sh.passes ?? [];
    // A code still on show whose pass was removed goes too.
    const made = $('#node-pass-made');
    if (made.dataset.pass && !passes.some(x => x.id === made.dataset.pass)) {
      made.replaceChildren();
      made.hidden = true;
      delete made.dataset.pass;
    }
    // Where a pass works: each PC with its models (made here), or the host that gave it and this PC's models.
    // A row shows how many models on each PC; the names are one press away (a PC's whole list was repeated on every row).
    const count = n => (n ? `${n} model${n === 1 ? '' : 's'}` : 'no models');
    const whereShort = x => {
      if (x.from) return `from "${x.from}": ${count(x.models.length)}`;
      return x.nodes.map(id => `${pcName(id)} (${count((x.nodeModels?.[id] ?? x.models).length)})`).join('; ');
    };
    const where = x => {
      if (x.from) return `from "${x.from}": ${x.models.length ? x.models.map(id => modelName(sh.passNodes?.find(p => p.self)?.id, id)).join(', ') : 'no models'}`;
      return x.nodes.map(id => {
        const ms = x.nodeModels?.[id] ?? x.models;
        return `${pcName(id)} (${ms.length ? ms.map(m => modelName(id, m)).join(', ') : 'no models'})`;
      }).join('; ');
    };
    // Guests whose link was renewed after their request: each one's new end (the pass itself may have ended).
    const renewedWords = x => (x.renewals ?? []).map(r => `"${r.name}"${r.pcName ? ` on ${r.pcName}` : ''} renewed ${r.until ? `until ${when(r.until)}` : 'with no end'}${r.live ? '' : ' (ended)'}`).join('; ');
    const ended = x => !!x.expired && !(x.renewals ?? []).some(r => r.live);
    const row = x => el('div', { class: `job-remote${ended(x) ? ' pass-expired' : ''}` },
      el('span', { text: x.label }),
      el('span', { class: 'hint', text: x.expired ? `expired ${when(x.expires)}` : x.expires ? `until ${when(x.expires)}` : 'no limit' }),
      el('span', { class: 'hint', text: x.lastSeen ? `last seen here ${when(x.lastSeen)}` : 'not used here yet' }),
      el('span', { class: 'hint', text: whereShort(x) }),
      x.from || x.nodes.length ? el('details', { class: 'net-more pass-models' }, el('summary', { text: 'Which models' }), el('span', { class: 'hint', text: where(x) })) : null,
      (x.renewals ?? []).length ? el('span', { class: 'hint ok', text: renewedWords(x) }) : null,
      el('button', { class: 'link', type: 'button', text: 'Remove', onclick: async () => { if (await askHere($('#node-pass-ask'), x.from ? `Remove the guest pass "${x.label}" on this PC? A PC linked here with it stops at once. "${x.from}" gave it, and keeps it for its other PCs.` : `Remove the guest pass "${x.label}"? A PC linked with it stops at once on every PC it is for, and its code links nothing more.`, 'Remove the pass', 'Keep it')) nodeShare({ passRemove: x.id }); } }));
    // In use first; ended ones (not renewed for anyone) folded away under Expired (n).
    const live = passes.filter(x => !ended(x));
    const gone = passes.filter(ended);
    $('#node-pass-list').replaceChildren(...live.map(row));
    $('#node-pass-expired').replaceChildren(...gone.map(row));
    $('#node-pass-expired-fold').hidden = !gone.length;
    $('#node-pass-expired-sum').textContent = `Expired (${gone.length})`;
    passLive = live.length;
    $('#node-pass-none').hidden = live.length > 0;
    $('#node-pass-none').textContent = passes.length ? 'No guest passes in use.' : 'No guest passes yet.';
    passCount = passes.length;
    drawPassRow();
  }
  // Requests for more time from guests whose pass expired: one line each, answered here (Approve renews the same link).
  const asig = JSON.stringify(sh.passAsks ?? []);
  if (asig !== homeUi.drawn.passAsks) {
    homeUi.drawn.passAsks = asig;
    // What was typed for a request no longer listed (answered, here or elsewhere) goes with it.
    const asked = new Set((sh.passAsks ?? []).map(q => `${q.pc ?? ''}|${q.id}`));
    for (const k of passAskTyped.keys()) if (!asked.has(k)) passAskTyped.delete(k);
    const ago = t => {
      const m = Math.max(0, Math.round((Date.now() - Date.parse(t)) / 60_000));
      return m < 60 ? `${m} minute${m === 1 ? '' : 's'}` : m < 2880 ? `${Math.round(m / 60)} hour${Math.round(m / 60) === 1 ? '' : 's'}` : `${Math.round(m / 1440)} days`;
    };
    $('#node-pass-asks').replaceChildren(...(sh.passAsks ?? []).map(q => {
      // Renew for: a number of days or Never expires, the last one used first.
      // A reason half typed and a length picked are kept by request through a redraw (another request, a saved change).
      const typedKey = `${q.pc ?? ''}|${q.id}`;
      const typed = passAskTyped.get(typedKey);
      const length = el('select', { 'aria-label': `Renew ${q.name} for` }, ...(sh.renewLengths ?? []).map(x => el('option', { value: x.id, text: x.label, selected: x.id === (typed?.length ?? q.defaultLength) })));
      const reason = el('input', { type: 'text', maxlength: '200', placeholder: 'Reason (optional)', 'aria-label': `Reason to give ${q.name}` });
      reason.value = typed?.reason ?? '';
      const keep = () => passAskTyped.set(typedKey, { reason: reason.value, length: length.value });
      reason.addEventListener('input', keep);
      length.addEventListener('change', keep);
      const send = answer => nodeShare({ passAnswer: { pc: q.pc, id: q.id, answer, length: length.value, reason: reason.value } });
      return el('div', { class: 'pass-ask-line' },
        el('p', { text: `"${q.name}"${q.pc ? ` on "${q.pcName}"` : ''}: guest pass ended ${ago(q.expired)} ago. "${q.text}"` }),
        el('div', { class: 'team-actions' }, el('label', { class: 'pass-renew' }, 'Renew for ', length),
          el('button', { class: 'btn primary', type: 'button', text: 'Approve', onclick: () => send('renew') }),
          reason,
          el('button', { class: 'btn', type: 'button', text: 'Deny', onclick: () => send('deny') }),
          el('button', { class: 'btn danger', type: 'button', text: 'Block', onclick: async () => { if (await askHere($('#node-pass-ask'), `Block "${q.name}"? It cannot ask again; its pass stays ended.`, 'Block it', 'Cancel')) send('block'); } })));
    }));
  }
  // This PC as a node: who is running and who is waiting in its line, "Host goes first", and the guest caps.
  $('#node-line-box').hidden = !sh.on;
  if (sh.on && sh.line) {
    const what = x => `"${x.name}"${x.guest ? ' (guest)' : ''}: ${x.what === 'picture' ? 'a picture' : 'an answer'}${x.model ? ` on ${x.model}` : ''}`;
    const run = (sh.line.running ?? []).map(x => `${what(x)} for ${x.seconds} s`);
    const wait = (sh.line.waiting ?? []).map((x, i) => `${i + 1}. ${what(x)}, waiting ${x.seconds} s`);
    // The models loaded now: how many each writes together, and why fewer than asked.
    const slotLines = (sh.slotsNow ?? []).filter(x => x.slots > 1 || x.note).map(x => `${x.name}: ${x.slots} at once.${x.note ? ` ${x.note}` : ''}`);
    $('#node-slots-now').hidden = !slotLines.length;
    $('#node-slots-now').textContent = slotLines.join(' ');
    // An empty line says nothing (a line that is empty is not news).
    $('#node-line').textContent = run.length || wait.length ? `Running: ${run.join('; ') || 'nothing'}. Waiting: ${wait.join('; ') || 'nobody'}.` : '';
    $('#node-line').hidden = !run.length && !wait.length;
    if (!homeUi.nodeSaving) {
      $('#node-host-first').checked = sh.hostFirst !== false;
      $('#node-at-once').value = String(sh.atOnce ?? 1);
      /** @type {HTMLSelectElement} */ ($('#node-free-unused')).value = String(sh.freeUnused ?? 10);
      /** @type {HTMLSelectElement} */ ($('#node-free-unused')).disabled = sh.usbNode === true;
      $('#node-free-unused-line').textContent = sh.usbNode === true ? 'This is a Bootable USB node: a dedicated worker, it never frees a model for being unused.' : $('#node-free-unused-line').dataset.text ??= $('#node-free-unused-line').textContent;
      // 0 is no limit: the box is empty and off, and its No limit tick on.
      for (const [k, dflt] of [['answer', 2000], ['prompt', 32000]]) {
        const v = sh.guestCaps?.[k] ?? dflt;
        /** @type {HTMLInputElement} */ ($(`#node-cap-${k}-none`)).checked = v === 0;
        /** @type {HTMLInputElement} */ ($(`#node-cap-${k}`)).disabled = v === 0;
        if (document.activeElement !== $(`#node-cap-${k}`)) /** @type {HTMLInputElement} */ ($(`#node-cap-${k}`)).value = v === 0 ? '' : String(v);
      }
      $('#node-cap-web').checked = sh.guestCaps?.web !== false;
      $('#node-cap-tools').checked = sh.guestCaps?.tools !== false;
    }
  }
  // Each linked node: whether it holds the latest passes made here (only once there are any).
  const own = sh.passesMade || (sh.passes ?? []).some(x => !x.from) || pcs.some(p => !p.self && p.sync !== 'latest');
  // The off system of a box whose other system answers now is that PC: not a line of its own (UI walk P1-1). One that
  // is off holds what it took when last on, and says it is off now.
  const sync = pcs.filter(p => !p.self && !app.pcIsTwin?.(p.id));
  const offNow = p => (homeUi.pcs ?? []).find(x => x.id === p.id)?.activity === 'offline';
  const ssig = JSON.stringify([own, sync.map(p => [p.id, app.pcLabel(p.id), p.sync, p.said, offNow(p)])]);
  if (ssig !== homeUi.drawn.passSync) {
    homeUi.drawn.passSync = ssig;
    const words = p => p.sync === 'latest' ? `has the latest passes${offNow(p) ? ' (off now: it took them when last on)' : ''}`
      : p.sync === 'off' ? `is behind: it ${p.said}`
      : p.sync === 'old' ? `cannot hold passes: it ${p.said}`
      : p.sync === 'refused' ? `is behind: it ${p.said}`
      : `is behind: ${p.said}`;
    $('#node-pass-sync').replaceChildren(...(own && sync.length ? sync.map(p => el('p', { class: `hint${p.sync === 'latest' ? ' ok' : ''}`, text: `${app.pcLabel(p.id)} ${words(p)}.` })) : []));
  }
  // The PCs and their model ticks, drawn again only when the PCs or their models change, so a tick is not lost to the
  // 3-second refresh.
  const fsig = JSON.stringify(pcs.map(p => [p.id, p.name, passPcSpecs(p), p.models.map(m => [m.id, m.name])]));
  if (fsig !== homeUi.drawn.passModels) {
    homeUi.drawn.passModels = fsig;
    const ticked = new Set([.../** @type {NodeListOf<HTMLInputElement>} */ (document.querySelectorAll('#node-pass-nodes input:checked'))].map(t => t.value));
    const openPcs = new Set([.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#node-pass-nodes details[open]'))].map(d => d.dataset.pc));
    $('#node-pass-make').disabled = !pcs.length;
    $('#node-pass-nodes').replaceChildren(...(pcs.length ? pcs.map(p => el('div', { class: 'node-pass-pc' },
      el('label', { class: 'check node-pass-pcname' }, el('input', { type: 'checkbox', value: `pc:${p.id}`, 'data-pc': p.id, checked: ticked.has(`pc:${p.id}`) }), ' ', el('b', { text: p.self ? `This PC (${app.pcLabel('here')})` : app.pcLabel?.(p.id) || p.name }), el('span', { class: 'hint', text: passPcSpecs(p) })),
      // The models are one press away: a PC with many would otherwise list them all, again, for every pass.
      el('details', { class: 'net-more node-pass-models', 'data-pc': p.id, open: openPcs.has(p.id) || p.models.some(m => ticked.has(`m:${p.id}:${m.id}`)) }, el('summary', { text: `Models (${p.models.length})` }), ...passModelCols(p, ticked))))
      : [el('p', { class: 'hint', text: 'Pick Node at the top of This PC, or link a node under Find other PCs, to make a guest pass for it.' })]));
  }
}

/**
 * What tells a PC on the guest pass form apart, as the left panel says it: its computer name or address when two share
 * a name, its RAM and card memory, and its make and model ("256 GB / 12 GB VRAM · HP Z820").
 */
function passPcSpecs(p) {
  const hw = app.status?.hardware;
  const mem = p.self ? (hw?.ram?.total ? { ram: hw.ram.total, vram: hw.gpu && !hw.gpu.shared ? hw.gpu.total : 0 } : null) : homeUi.pcMem?.[p.id];
  const bits = [p.self ? '' : pcTwinWords()[p.id] ?? '', mem?.ram ? memWords(mem.ram, mem.vram) : '', pcMake(p.self ? 'here' : p.id)].filter(Boolean);
  return bits.length ? ` · ${bits.join(' · ')}` : '';
}

/**
 * One PC's models on the guest pass form: chat models in the left column, picture models in the right, each a tick, with
 * the advice for a shared network above them (each model loaded takes its own memory on that PC).
 */
function passModelCols(p, ticked) {
  if (!p.models.length) return [el('p', { class: 'hint', text: p.self ? 'No models on this PC yet.' : 'No models there yet, or it has not answered since it was linked.' })];
  const tick = m => el('label', { class: 'check' }, el('input', { type: 'checkbox', value: `m:${p.id}:${m.id}`, 'data-pc-model': p.id, 'data-model': m.id, checked: ticked.has(`m:${p.id}:${m.id}`) }), ` ${m.name}`);
  const col = (title, list) => el('div', { class: 'node-pass-col' }, el('b', { text: title }), ...(list.length ? list.map(tick) : [el('span', { class: 'hint', text: 'None' })]));
  return [
    el('p', { class: 'hint node-pass-warn', text: '(!) With several people on the network, share one model per PC: each model in use takes its own memory there, so two at once can slow or stop both.' }),
    el('div', { class: 'node-pass-cols' }, col('Chat', p.models.filter(m => m.kind !== 'image')), col('Pictures', p.models.filter(m => m.kind === 'image'))),
  ];
}

/** A pass just made: its code, shown this once, with Copy and Done. */
function showPassCode(made) {
  const box = $('#node-pass-made');
  const copy = el('button', { class: 'link', type: 'button', text: 'Copy' });
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(made.code);
      copy.textContent = 'Copied';
    } catch {
      copy.textContent = 'Select it and copy';
    }
    setTimeout(() => { copy.textContent = 'Copy'; }, 2000);
  });
  const ends = made.expires ? `It ends ${new Date(made.expires).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}.` : 'It has no end date: remove it when it is no longer needed.';
  box.replaceChildren(
    el('p', { text: `Guest pass for "${made.label}". On that PC: Network, Find other PCs, then type this code as the setup code of any PC the pass is for. It is shown only now: copy it or write it down. ${ends}` }),
    el('div', { class: 'node-code-row' }, el('code', { class: 'node-code', text: made.code }), copy, el('button', { class: 'link', type: 'button', text: 'Done', onclick: () => { box.replaceChildren(); box.hidden = true; delete box.dataset.pass; } })));
  box.dataset.pass = made.id;
  box.hidden = false;
}

/**
 * Test network: one line for each linked PC (does it answer, is its TOMLIN the same, which of its ticks stop something here)
 * and one for each pair this PC introduced (can they reach each other now). It only asks: nothing is changed on any PC.
 */
$('#node-test-net').addEventListener('click', async () => {
  const btn = $('#node-test-net');
  const out = $('#node-test-out');
  btn.disabled = true;
  out.hidden = false;
  out.replaceChildren(el('p', { class: 'hint', text: 'Testing every linked PC…' }));
  const row = (ok, name, text) => el('div', { class: 'pc-test-row' }, el('span', { class: 'sdot', 'data-state': ok ? 'on' : 'off', 'aria-hidden': 'true' }), el('strong', { text: name }), el('span', { class: 'hint', text }));
  try {
    const [{ pcs }, nodes] = await Promise.all([api('/api/nodes/others'), api('/api/nodes')]);
    const blocks = [['pull', 'Sharing of models'], ['receive', 'Accept models from linked PCs'], ['lend', 'Allow to be used as part of a cluster'], ['peer', 'Let PCs my host introduces connect directly']];
    const rows = pcs.map(p => {
      if (!p.ok) return row(false, p.name, `does not answer${p.error ? `: ${p.error}` : ''}`);
      const version = p.update ? `behind this PC (${p.version})` : p.pull ? `ahead of this PC (${p.version})` : p.version ? `same TOMLIN (${p.version})` : 'TOMLIN version not reported';
      const off = p.allow ? blocks.filter(([k]) => p.allow[k] === false).map(([, w]) => w) : [];
      return row(!p.update && !p.pull && !off.length, p.name, `answers · ${version}${off.length ? ` · off there: ${off.join(', ')}` : ''}`);
    });
    const byId = Object.fromEntries(pcs.map(p => [p.id, p]));
    const pairs = nodes.share?.peerLinks?.pairs ?? [];
    for (const pr of pairs) {
      const a = byId[pr.a.id];
      const b = byId[pr.b.id];
      const name = `${pr.a.name} and ${pr.b.name}`;
      if (!a?.ok || !b?.ok) { rows.push(row(false, name, 'cannot be tested while one of them is off')); continue; }
      try {
        const r = await api('/api/share', { peerCheck: { a: pr.a.id, b: pr.b.id } });
        const lines = r.peerCheck ?? [];
        rows.push(row(lines.length > 0 && lines.every(l => l.ok), name, lines.length ? lines.map(l => `${l.from} to ${l.to}: ${l.ok ? 'reached' : l.said || 'not reached'}`).join(' · ') : 'no answer'));
      } catch (e) {
        rows.push(row(false, name, e.message));
      }
    }
    const answering = pcs.filter(p => p.ok).length;
    const unpaired = answering > 1 && !pairs.length ? el('p', { class: 'hint', text: 'No two of these PCs are linked to each other directly yet.' }) : null;
    out.replaceChildren(...[...(pcs.length ? rows : [el('p', { class: 'hint', text: 'No other PCs linked yet.' })]), unpaired].filter(Boolean));
    drawOthers(pcs);
  } catch (e) {
    out.replaceChildren(el('p', { class: 'fault-line', role: 'alert', text: e.message }));
  }
  btn.disabled = false;
});

// "+ Add a node" on the Network map: Linked PCs, with the Add another PC fold open (it was a button under Guest passes,
// where it did not belong).
app.addNode = () => app.openAddPc();
// Linked PCs, Guest: connect to someone else's network with the guest pass they gave you: Add another PC, its address
// and code boxes open (the same link as a node's, with the guest pass code in the code box).
$('#net-join-guest').addEventListener('click', () => {
  app.addNode();
  $('#node-addr-box').open = true;
  // It is someone else's PC: the guest pass choice is picked for them.
  const guest = /** @type {HTMLInputElement | null} */ (document.querySelector('input[name="node-addr-kind"][value="guest"]'));
  if (guest) guest.checked = true;
  $('#node-addr-box').scrollIntoView({ block: 'nearest' });
  $('#node-addr').focus();
});
// Guest passes, as the Node row is: one switch with a line saying the state; on, the passes and the new-pass form open
// under it. It stays on while any pass is listed (turning it off would not end them), and is kept in this browser.
let passCount = 0;
/** How many passes are in use (not expired). */
let passLive = 0;
function drawPassRow() {
  const on = passCount > 0 || store('guest-passes-on') === '1';
  const ended = passCount - passLive;
  $('#pass-on').checked = on;
  $('#pass-area').hidden = !on;
  $('#node-pass-create').hidden = !on;
  const line = !on ? 'Off. Turn on to let users access your network with a passcode.'
    : passCount ? `On. ${passLive} in use${ended ? `, ${ended} expired` : ''}.` : 'On. Press New guest pass: each one has its own code.';
  $('#pass-on-line').textContent = line;
  // The card on Network says the same in one line.
  $('#net-guests-line').textContent = on ? line : 'Off. Each pass has its own code and end date.';
}
$('#pass-on').addEventListener('change', e => {
  const said = $('#pass-on-said');
  if (!/** @type {HTMLInputElement} */ (e.target).checked && passCount > 0) {
    /** @type {HTMLInputElement} */ (e.target).checked = true;
    said.textContent = 'Remove the guest passes below first: turning this off does not end them.';
    said.hidden = false;
    return;
  }
  said.hidden = true;
  store('guest-passes-on', /** @type {HTMLInputElement} */ (e.target).checked ? '1' : '');
  drawPassRow();
  if (/** @type {HTMLInputElement} */ (e.target).checked && !passCount && $('#node-pass-new').hidden) $('#node-pass-create').click();
});
app.passesOn = () => {
  store('guest-passes-on', '1');
  drawPassRow();
};
drawPassRow();
// New guest pass opens its form.
$('#node-pass-create').addEventListener('click', e => {
  const form = $('#node-pass-new');
  form.hidden = !form.hidden;
  /** @type {HTMLElement} */ (e.currentTarget).setAttribute('aria-expanded', String(!form.hidden));
  if (!form.hidden) $('#node-pass-label').focus();
});
$('#node-host-first').addEventListener('change', e => nodeShare({ hostFirst: /** @type {HTMLInputElement} */ (e.target).checked }));
$('#node-free-unused').addEventListener('change', e => nodeShare({ freeUnused: Number(/** @type {HTMLSelectElement} */ (e.target).value) }));
$('#node-at-once').addEventListener('change', e => nodeShare({ atOnce: Number(/** @type {HTMLSelectElement} */ (e.target).value) }));
// What guests may do here: the two sizes (No limit sends 0), web through this PC, and the tools of their own app.
const saveGuestCaps = () => nodeShare({ guestCaps: {
  answer: $('#node-cap-answer-none').checked ? 0 : Number($('#node-cap-answer').value) || 2000,
  prompt: $('#node-cap-prompt-none').checked ? 0 : Number($('#node-cap-prompt').value) || 32000,
  web: $('#node-cap-web').checked,
  tools: $('#node-cap-tools').checked,
} });
for (const id of ['#node-cap-answer', '#node-cap-prompt', '#node-cap-answer-none', '#node-cap-prompt-none', '#node-cap-web', '#node-cap-tools']) $(id).addEventListener('change', saveGuestCaps);

// One pass a press: a second press while the first is being made (a double click) makes no second pass, whose code
// would be shown in place of the first one's. A flag, as the 3-second refresh may enable the button meanwhile.
let passMaking = false;
$('#node-pass-make').addEventListener('click', async () => {
  if (passMaking) return;
  const said = $('#node-pass-said');
  const label = $('#node-pass-label').value.trim();
  const nodes = [.../** @type {NodeListOf<HTMLInputElement>} */ (document.querySelectorAll('#node-pass-nodes input[data-pc]:checked'))].map(t => ({
    id: t.dataset.pc,
    models: [.../** @type {NodeListOf<HTMLInputElement>} */ (document.querySelectorAll('#node-pass-nodes input[data-pc-model]:checked'))].filter(m => m.dataset.pcModel === t.dataset.pc).map(m => m.dataset.model),
  }));
  if (!label) return void (said.textContent = 'Give the pass the name of the person it is for first.');
  if (!nodes.length) return void (said.textContent = 'Tick at least one PC the pass is for.');
  if (!nodes.some(n => n.models.length)) return void (said.textContent = 'Tick at least one model the guest may use.');
  said.textContent = '';
  const btn = $('#node-pass-make');
  passMaking = true;
  btn.disabled = true;
  try {
    await nodeShare({ passMake: { label, length: $('#node-pass-length').value, nodes } }, r => {
      if (!r?.madePass) return;
      showPassCode(r.madePass);
      $('#node-pass-label').value = '';
      $('#node-pass-new').hidden = true;
      $('#node-pass-create').setAttribute('aria-expanded', 'false');
    });
  } finally {
    passMaking = false;
    btn.disabled = false;
  }
});
// A model ticked ticks its PC too.
$('#node-pass-nodes').addEventListener('change', e => {
  const t = /** @type {HTMLInputElement} */ (e.target);
  const pc = t.dataset?.pcModel;
  if (pc && t.checked) {
    const box = /** @type {HTMLInputElement | null} */ (document.querySelector(`#node-pass-nodes input[data-pc="${CSS.escape(pc)}"]`));
    if (box) box.checked = true;
  }
});

/**
 * "Sharing permissions": Allow all, Sharing of models, Enable backups, Allow host to update TOMLIN remotely, Allow host
 * to test and change model run settings, Accept models from linked PCs (2.0.61: before, sending a model here needed no tick),
 * Let linked PCs pull TOMLIN updates from here (2.0.61: a linked PC takes this PC's app files to update itself),
 * Allow to be used as part of a cluster (Cluster and a chat's Max mode both borrow with it; on every PC, off until ticked). Each tick is saved
 * at once (with the app lock PIN); a refused or cancelled PIN puts the ticks back as saved at the next refresh.
 */
function drawNodeAllow(sh) {
  const a = sh.allow ?? { pull: false, backup: false, update: false, tune: false, lend: false, receive: false, give: false, off: true };
  if (!homeUi.nodeSaving) {
    for (const t of /** @type {NodeListOf<HTMLInputElement>} */ (document.querySelectorAll('#node-allow [data-allow]'))) t.checked = a[/** @type {string} */ (t.dataset.allow)] === true;
    const all = $('#node-allow-all');
    // On a USB stick backups are always off (src/carry.ts ownAllow): Allow all does not wait for them there.
    const backupOk = a.backup || sh.usbNode === true;
    all.checked = a.pull && backupOk && a.update && a.tune && a.off && a.receive && a.give && a.lend && a.peer === true && a.compute === true && a.gpu === true;
    all.indeterminate = !all.checked && (a.pull || a.backup || a.update || a.tune || a.off || a.receive || a.give || a.lend || a.peer === true || a.compute === true || a.gpu === true);
    if (sh.lend) lendIdleShown(sh.lend.idle);
    purposeShown(a);
    threadsShown(/** @type {HTMLSelectElement} */ ($('#node-compute-threads')), sh.computeThreads);
  }
  // A USB stick never keeps backups (src/carry.ts ownAllow): its tick is greyed and its tip says why.
  const stickTick = /** @type {HTMLInputElement} */ ($('#allow-backup'));
  stickTick.disabled = sh.usbNode === true;
  $('#allow-backup-tip').textContent = sh.usbNode === true ? 'Off on a USB stick: a stick never keeps backups (too little room, and nothing kept over a power-off). Tick it on a PC instead.' : 'This is a local git, that backs up host\'s projects to this node.';
  gpuAgreeLine(sh, a);
  clockShown(sh);
  // Lending (Cluster or Max mode): whom this PC lends its card memory to now, or how the last loan ended.
  const lend = sh.lend;
  const at = t => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  $('#node-lend-now').hidden = !lend?.to && !lend?.ended;
  $('#node-lend-now').textContent = lend?.to ? `Lending its card memory to "${lend.to}" since ${at(lend.since)}.` : lend?.ended ? `Last lent to "${lend.ended.to}": ended at ${at(lend.ended.at)} (${lend.ended.why}).` : '';
  // Run settings a linked PC changed here since TOMLIN started (newest first).
  const when = t => new Date(t).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const changes = (sh.runChanges ?? []).slice(0, 3);
  // And the permissions a linked host changed here (src/permset.ts), so this PC's owner sees what was changed and by whom.
  const perms = (sh.permChanges ?? []).slice(0, 3);
  $('#node-run-changes').hidden = !changes.length && !perms.length;
  $('#node-run-changes').textContent = [...perms.map(c => `${c.said.replace(/\.$/, '')} on ${when(c.at)}.`), ...changes.map(c => `Guessing model for ${c.name} set to ${c.draftName || 'none'} by "${c.by}" on ${when(c.at)}.`)].join(' ');
  $('#node-restarts').hidden = sh.restarts !== false;
  const up = sh.updated;
  $('#node-updated').hidden = !up;
  $('#node-updated').textContent = up ? `✓ Updated to TOMLIN ${up.version} ${up.pulled ? `from "${up.by}" (taken here)` : `by "${up.by}"`} on ${new Date(up.at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}.` : '';
  const kept = sh.kept ?? [];
  const day = t => new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short' });
  const size = n => (n >= GB ? gb(n) : n >= 2 ** 20 ? `${Math.round(n / 2 ** 20)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  $('#node-kept').textContent = kept.length
    ? `Restore points kept here: ${kept.map(k => `${k.name} (${k.count}, ${size(k.bytes)}, newest ${day(k.newest)})`).join('; ')}. They are in the TOMLIN folder, "backups from other PCs"; the PC they came from can still bring them back if the tick is taken off.`
    : '';
  // Projects backed up here (a git repository for each PC): Save a copy takes the newest out, even with that PC gone.
  const projects = sh.projects ?? [];
  const psig = JSON.stringify(projects);
  if (psig !== homeUi.drawn.projects) {
    homeUi.drawn.projects = psig;
    $('#node-projects').replaceChildren(...projects.map(k => {
      const said = el('span', { class: 'hint', role: 'status' });
      const save = el('button', { class: 'link', type: 'button', text: 'Save a copy', title: 'Writes the newest backup\'s files into a new folder on this PC' });
      save.addEventListener('click', async () => {
        save.disabled = true;
        said.textContent = 'Saving…';
        try {
          said.textContent = `${(await api('/api/share/projects-out', { key: k.key })).said}.`;
        } catch (e) {
          said.textContent = e.message;
        }
        save.disabled = false;
      });
      return el('p', { class: 'hint' }, `Projects of "${k.name}" kept here: ${k.backups} backup${k.backups === 1 ? '' : 's'}, newest ${new Date(k.at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} (${k.files} file${k.files === 1 ? '' : 's'}), a git repository in ${k.folder}. `, save, ' ', said);
    }));
  }
}
function saveAllow(changed) {
  const now = Object.fromEntries([.../** @type {NodeListOf<HTMLInputElement>} */ (document.querySelectorAll('#node-allow [data-allow]'))].map(t => [t.dataset.allow, t.checked]));
  // Network backups under Where this PC keeps things follows Enable backups (public/pcs.js, a node with it on is a Backup).
  return nodeShare({ allow: { ...now, ...changed } }).then(ok => {
    void app.thisPcRead?.();
    return ok;
  });
}
for (const t of document.querySelectorAll('#node-allow [data-allow]')) t.addEventListener('change', () => {
  const box = /** @type {HTMLInputElement} */ (t);
  return box.dataset.allow === 'gpu' && box.checked ? gpuTurnOn(box) : saveAllow({});
});

// ---- GPU compute and Microsoft's shader compiler (src/gpucompiler.ts) ----
// On Windows, GPU compute is turned on here only after this PC's owner agrees, in TOMLIN's own window, to Microsoft's
// shader compiler (d3dcompiler_47.dll) being copied from this PC's Windows folder. A PC with GPU compute on from before
// keeps it on and shows one line with Agree beside the switch (Not now hides it in this browser).

/** This PC's answer about it, as last drawn (agreed: the date, or null). @type {{ windows: boolean, agreed: string | null } | null} */
let gpuCompilerNow = null;

/** The window: true on "Agree and turn on", false on Cancel, Escape or the X. */
function gpuAgreeAsk() {
  return new Promise(resolve => {
    const dlg = /** @type {HTMLDialogElement} */ ($('#gpuc-dlg'));
    let done = false;
    const end = v => {
      if (done) return;
      done = true;
      if (dlg.open) dlg.close();
      resolve(v);
    };
    $('#gpuc-form').onsubmit = e => {
      e.preventDefault();
      end(true);
    };
    $('#gpuc-cancel').onclick = () => end(false);
    dlg.onclose = () => end(false);
    dlg.showModal();
  });
}

/** What the server said after Agree (copied, or Windows has no such file), beside the switch. */
function gpuSaidShown(text) {
  $('#allow-gpu-said').hidden = !text;
  $('#allow-gpu-said').textContent = text || '';
}

/** "Run GPU compute for apps" ticked: on Windows without the agreement, the window first; Cancel leaves it off. */
async function gpuTurnOn(tick) {
  const c = gpuCompilerNow;
  if (!c?.windows || c.agreed) return saveAllow({});
  tick.checked = false;
  if (!(await gpuAgreeAsk())) return;
  tick.checked = true;
  await gpuAgreeSave(true);
}

/** Agree: the server copies the file, keeps the agreement and turns GPU compute on. `all`: with the other switches as shown. */
function gpuAgreeSave(all) {
  const now = Object.fromEntries([.../** @type {NodeListOf<HTMLInputElement>} */ (document.querySelectorAll('#node-allow [data-allow]'))].map(t => [t.dataset.allow, t.checked]));
  return nodeShare(all ? { allow: { ...now, gpu: true }, gpuAgree: true } : { gpuAgree: true }, r => gpuSaidShown(r?.gpuSaid ?? ''));
}

/** The line beside the switch: GPU compute on from before, on Windows, with no agreement yet. */
function gpuAgreeLine(sh, a) {
  gpuCompilerNow = sh.gpuCompiler ?? null;
  const c = gpuCompilerNow;
  $('#allow-gpu-agree').hidden = !(c?.windows && !c.agreed && a.gpu === true && store('gpu-agree-later') !== '1');
}
$('#allow-gpu-agree-go').addEventListener('click', async e => {
  const go = /** @type {HTMLButtonElement} */ (e.target);
  go.disabled = true;
  await gpuAgreeSave(false);
  go.disabled = false;
});
$('#allow-gpu-agree-later').addEventListener('click', () => {
  store('gpu-agree-later', '1');
  $('#allow-gpu-agree').hidden = true;
});
// "clock outdate sync [auto]" (src/clocksync.ts): Auto, Ask first or Only warn; what the admin PC's hello showed of the
// gap between the two clocks; and on Windows, until it is done, "Set up clock sync" (one Windows prompt, once).
function clockShown(sh) {
  const c = sh.clock;
  $('#node-clock-tile').hidden = !c;
  // Its own card above the permissions (shown with them, for Node and Backup): none at all with nothing to show.
  if (!c) {
    $('#thispc-clock').hidden = true;
    return;
  }
  if (!homeUi.nodeSaving) /** @type {HTMLSelectElement} */ ($('#node-clock-sync')).value = c.mode ?? 'auto';
  $('#node-clock-line').hidden = !c.warning;
  $('#node-clock-line').textContent = c.warning ?? '';
  const how = c.mode === 'warn' ? ''
    : c.can ? ''
      : c.os === 'windows' ? 'Windows asks for an administrator once before TOMLIN may set this PC\'s clock: press Set up clock sync. Until then the clock is only warned about.'
        : c.os === 'linux' ? 'This Debian has no rule letting TOMLIN set the clock (a stick minted before it): mint the stick again, or install TOMLIN again. Until then the clock is only warned about.'
          : 'TOMLIN cannot set the clock on this system: it is only warned about.';
  $('#node-clock-how').hidden = !how;
  $('#node-clock-how').textContent = how;
  $('#node-clock-setup').hidden = !(c.os === 'windows' && !c.can && c.mode !== 'warn');
  $('#node-clock-said').hidden = !c.setupSaid;
  $('#node-clock-said').textContent = c.setupSaid ?? '';
}
$('#node-clock-sync').addEventListener('change', e => nodeShare({ clockSync: /** @type {HTMLSelectElement} */ (e.target).value }));
$('#node-clock-setup').addEventListener('click', async e => {
  const go = /** @type {HTMLButtonElement} */ (e.target);
  go.disabled = true;
  $('#node-clock-said').hidden = false;
  $('#node-clock-said').textContent = 'Windows asks whether TOMLIN may make its clock task: answer Yes there.';
  await nodeShare({ clockSetup: true });
  go.disabled = false;
});
// Allow all ticks every switch here, "Allow host to turn this PC off", "Let PCs my host introduces connect to this PC
// directly" and CPU and GPU compute for apps with them. GPU compute on Windows still needs its own Agree: this tick never
// copies Microsoft's shader compiler (the Agree line under the switch is the only way it is copied).
$('#node-allow-all').addEventListener('change', e => {
  const on = /** @type {HTMLInputElement} */ (e.target).checked;
  saveAllow({ pull: on, backup: on, update: on, tune: on, off: on, receive: on, give: on, lend: on, peer: on, compute: on, gpu: on });
});
// Primary purpose: Node | Backup (public/lib/nodepage.js purposeAllow): a preset of every switch here, in one save, as
// Allow all is. The ticks can still be changed one by one after; neither button shows as picked when they match neither.
const allowKeys = () => [.../** @type {NodeListOf<HTMLInputElement>} */ (document.querySelectorAll('#node-allow [data-allow]'))].map(t => String(t.dataset.allow));
function purposeShown(a) {
  const now = purposeOf(a, allowKeys());
  for (const want of ['node', 'backup']) $(`#node-purpose-${want}`).setAttribute('aria-pressed', String(now === want));
  // A Bootable USB node never keeps backups (src/carry.ts ownAllow).
  const stick = homeUi.nodes?.share?.usbNode === true;
  /** @type {HTMLButtonElement} */ ($('#node-purpose-backup')).disabled = stick;
  $('#node-purpose-backup').title = stick ? 'A PC started from a Bootable USB stick never keeps backups for other PCs.' : '';
}
for (const want of /** @type {const} */ (['node', 'backup'])) $(`#node-purpose-${want}`).addEventListener('click', () => void saveAllow(purposeAllow(want, allowKeys())));
// "CPU threads apps may use" on the Run compute for apps tile: saved at once (src/compute.ts), with the app lock PIN as asked.
$('#node-compute-threads').addEventListener('change', e => void nodeShare({ computeThreads: /** @type {HTMLSelectElement} */ (e.target).value }));
/** The idle minutes: the control shows the chosen one, and a plain-text reading of the line gets it too (not all six choices run together). */
function lendIdleShown(minutes) {
  $('#node-lend-idle').value = String(minutes);
  $('#node-lend-idle-text').textContent = String($('#node-lend-idle').value);
}
$('#node-lend-idle').addEventListener('change', e => {
  const minutes = /** @type {HTMLSelectElement} */ (e.target).value;
  lendIdleShown(minutes);
  nodeShare({ lendIdle: Number(minutes) });
});

/** "Models other PCs can use": every model on this PC, in two columns in the See list window (nothing to tick: linked PCs may use them all). */
function drawNodeShare(sh) {
  // Who is using this PC's models now: busy (answering or drawing for them) or loaded for them.
  const use = sh.inUse ?? [];
  const pcs = u => (u.pcs.length ? u.pcs.map(p => `"${p}"`).join(' and ') : 'a linked PC');
  // Said only while a linked PC uses this PC (nothing when it is idle).
  $('#node-busy').hidden = !use.length;
  $('#node-busy').textContent = use.length
    ? `Busy for linked PCs now: ${use.map(u => `${u.name} ${u.busy ? (u.kind === 'image' ? 'is drawing for' : 'is answering') : 'is loaded for'} ${pcs(u)}`).join('; ')}.${use.some(u => !u.busy) ? ' A model loaded for a linked PC is dropped by itself after 10 minutes unused (a picture model: 10 minutes after its last picture).' : ''}`
    : '';
  $('#node-busy').dataset.busy = use.some(u => u.busy) ? 'yes' : use.length ? 'loaded' : 'no';
  const list = sh.shareable ?? [];
  const sig = JSON.stringify(list);
  if (sig === homeUi.drawn.share) return;
  homeUi.drawn.share = sig;
  const row = m => el('li', {}, el('span', { class: 'share-model-name', text: m.name }), el('span', { class: 'share-model-size', text: `${(m.bytes / 2 ** 30).toFixed(1)} GB` }));
  // Two columns side by side, text LLMs | image LLMs (one under the other on a narrow window). The server lists a model
  // found twice (TOMLIN's folder and the other folder) once.
  const col = (title, ms) => el('div', { class: 'share-col' }, el('h4', { text: title }), ms.length ? el('ul', {}, ...ms.map(row)) : el('p', { class: 'hint', text: 'None on this PC.' }));
  const chat = list.filter(m => m.kind !== 'image');
  const pics = list.filter(m => m.kind === 'image');
  $('#node-share-list').replaceChildren(...(list.length ? [col('Text LLMs', chat), col('Image LLMs', pics)]
    : [el('p', { class: 'hint', text: 'No models on this PC yet. Get one under Models: linked PCs can use it straight away.' })]));
  $('#node-share-line').textContent = list.length ? `${list.length} model${list.length > 1 ? 's' : ''}: linked PCs can hire staff on ${list.length > 1 ? 'any of them' : 'it'}.` : '';
}

// See list: the models are in a window of their own, not on the page (Esc or the X closes it; the focus goes back to See list).
$('#node-share-open').addEventListener('click', () => /** @type {HTMLDialogElement} */ ($('#node-share-dlg')).showModal());
$('#node-share-dlg').addEventListener('close', () => /** @type {HTMLElement} */ ($('#node-share-open')).focus());

// Its own line: the refresh after a change redraws the others, and a refusal must stay readable.
// On the page that made the change: This PC (the node, its setup, the ticks) or Network (direct links, guest passes).
function nodeFault(text) {
  const here = homeUi.view === 'thispc' ? '#thispc-fault' : '#node-fault';
  for (const id of ['#thispc-fault', '#node-fault']) {
    const box = $(id);
    box.textContent = id === here ? text ?? '' : '';
    box.hidden = id !== here || !text;
  }
}

/** Closes of the PIN window made by askAppPin itself, whose close events have not come yet. */
let nodePinClosing = 0;

/**
 * The app lock PIN, when the server still asks it (never while this page is unlocked). `other`: another PC's name, whose own PIN is
 * asked to update it (audit X2); it may be a password there, so the box takes either. Null when Cancel is pressed.
 */
function askAppPin(fault, other, doing) {
  const dlg = $('#node-pin');
  return new Promise(resolve => {
    let done = false;
    const end = v => {
      if (done) return;
      done = true;
      $('#node-pin-input').value = '';
      // The close event comes later (much later in a hidden tab): it must not end the next ask, the one after a wrong PIN.
      if (dlg.open) {
        nodePinClosing++;
        dlg.close();
      }
      resolve(v);
    };
    // Closed some other way (Escape, the Close button at the top): a cancel.
    dlg.onclose = () => {
      if (nodePinClosing > 0) nodePinClosing--;
      else end(null);
    };
    // A1: the app lock may be a password: the box and its words follow the kind.
    const kind = doing?.kind ?? (other ? 'password' : app.lockKind?.() ?? 'pin');
    const w = kind === 'password' ? 'password' : 'PIN';
    app.fitSecret?.($('#node-pin-input'), kind);
    $('#node-pin-title').textContent = other ? 'Enter in PIN' : `Type the app lock ${w}`;
    $('#node-pin-label').textContent = other ? 'PIN (or password)' : kind === 'password' ? 'Password' : 'PIN';
    // The button says what pressing it does: "Change it" read as changing the PIN (3 Nov).
    $('#node-pin-ok').textContent = other ? `Update "${other}"` : 'Apply the change';
    $('#node-pin-about').textContent = other
      ? 'To update, enter the PIN of that PC once. It then takes this PC\'s admin key and does not ask again while this PC is unlocked.'
      : `Type the ${w} that opens TOMLIN.`;
    // A delete or a removal on another PC names itself (the words above are for an update).
    if (doing?.button) $('#node-pin-ok').textContent = doing.button;
    if (doing?.about) $('#node-pin-about').textContent = doing.about;
    if (doing?.title) $('#node-pin-title').textContent = doing.title;
    if (doing?.label) $('#node-pin-label').textContent = doing.label;
    $('#node-pin-fault').textContent = fault ?? '';
    $('#node-pin-fault').hidden = !fault;
    $('#node-pin-input').value = '';
    $('#node-pin-form').onsubmit = e => {
      e.preventDefault();
      end($('#node-pin-input').value);
    };
    $('#node-pin-cancel').onclick = () => end(null);
    dlg.showModal();
    $('#node-pin-input').focus();
  });
}

/**
 * "Update it" for linked PC `pc` ({ id, name }): a PC that asks its own app lock PIN (audit X2) has it asked here, and
 * again after a wrong one. The update as started, or null when Cancel is pressed.
 */
async function updatePcWithPin(pc, held, how = {}) {
  // A PC that holds this PC's admin key asks nothing. Else (Update all) the PIN that opened the PC before this one is
  // tried first (never kept past that run), so PCs that share one PIN ask for it once. A PC that refuses it asks its own.
  let nodePin = held?.pin;
  for (;;) {
    try {
      const r = await api('/api/network/update', { pc: pc.id, ...(nodePin === undefined ? {} : { nodePin }), ...(how.anyway ? { anyway: true } : {}) });
      if (held && nodePin !== undefined) held.pin = nodePin;
      markPcDid(pc.id, 'update');
      return r;
    } catch (e) {
      // Work in progress there that the update would interrupt: nothing was started. Said with its two choices, here
      // (one PC), or handed back to Update all, which lists every such PC once the others have started.
      if (Array.isArray(e.data?.busy) && !how.anyway) {
        // Named as its card is (two linked PCs can share a name): the name the server gives, else the one pressed.
        const busy = { pc: { ...pc, name: e.data.pcName || pc.name }, items: e.data.busy, words: e.message, canWait: e.data.canWait !== false };
        if (how.collect) return { busy };
        return (await askBusyUpdate([busy], '', held))[0] ?? null;
      }
      if (!e.data?.needNodePin) throw e;
      const tried = nodePin !== undefined;
      nodePin = await askAppPin(tried ? e.message : '', pc.name);
      if (nodePin === null) return null;
    }
  }
}

/** Update all's first line: "2 PCs are updating now. 1 PC has work in progress that an update would interrupt: Worker PC (downloading …)." */
function updateAllWords(started, busy) {
  const pcs = n => `${n} ${n === 1 ? 'PC' : 'PCs'}`;
  return [
    started ? `${pcs(started)} ${started === 1 ? 'is' : 'are'} updating now.` : '',
    busy.length ? `${pcs(busy.length)} ${busy.length === 1 ? 'has' : 'have'} work in progress that an update would interrupt: ${busy.map(b => `${b.pc.name} (${b.items.join(', ')})`).join('; ')}.` : '',
  ].filter(Boolean).join(' ');
}

const busyUpdateDlg = el('dialog', { class: 'small-dlg', 'aria-labelledby': 'busy-update-title' });
document.body.append(busyUpdateDlg);

/**
 * The linked PCs an update was not started on, because work is in progress there that it would interrupt (`list`: each
 * { pc: { id, name }, items, words, canWait }), each with two choices: Update now anyway, and Update once it's done
 * (the ask then waits on this PC and starts by itself: Network shows it on that PC's card, with Stop). `head`: Update
 * all's summary, over the list. Gives the updates started with "anyway", once the window closes.
 */
function askBusyUpdate(list, head, held) {
  return new Promise(resolve => {
    const started = [];
    const one = list.length === 1;
    const rows = list.map(b => {
      const said = el('p', { class: 'hint', role: 'status', hidden: true });
      const fault = el('p', { class: 'fault', role: 'alert', hidden: true });
      const say = (words, bad) => {
        (bad ? fault : said).textContent = words;
        (bad ? fault : said).hidden = false;
        (bad ? said : fault).hidden = true;
      };
      const acts = el('div', { class: 'team-actions busy-update-acts' });
      const press = async (btn, run) => {
        for (const x of acts.querySelectorAll('button')) x.disabled = true;
        try {
          if (await run()) acts.remove();
        } catch (err) {
          say(err.message, true);
        }
        for (const x of acts.querySelectorAll('button')) x.disabled = false;
      };
      const anyway = el('button', { class: 'btn', type: 'button', text: 'Update now anyway', onclick: e => press(e.currentTarget, async () => {
        const r = await updatePcWithPin(b.pc, held, { anyway: true });
        // Its PIN was not typed: the choices stay.
        if (!r) return false;
        started.push(r);
        say(`Updating ${b.pc.name} now.`);
        // One PC: its steps screen opens next, as after Update it.
        if (one) busyUpdateDlg.close();
        return true;
      }) });
      const later = b.canWait ? el('button', { class: 'btn primary', type: 'button', text: 'Update once it\'s done', onclick: e => press(e.currentTarget, async () => {
        await api('/api/network/update-later', { pc: b.pc.id });
        say(`Waiting: ${b.pc.name} is looked at every 30 seconds, and its update starts by itself once nothing is in progress there (for up to 24 hours). Its card under Network, Linked PCs says so, with Stop.`);
        return true;
      }) }) : null;
      acts.append(...[anyway, later].filter(Boolean));
      return el('div', { class: 'busy-update-pc' },
        el('p', { text: b.words }),
        b.canWait ? null : el('p', { class: 'hint', text: `${b.pc.name} asks its own PIN for an update, and a PIN is never kept to use later: so only Update now anyway is offered. Or press Update it again once it is done.` }),
        acts, said, fault);
    });
    busyUpdateDlg.replaceChildren(el('div', { class: 'help-body' },
      el('div', { class: 'dlg-top' },
        el('h2', { id: 'busy-update-title', text: one ? 'Work in progress on that PC' : 'Work in progress on some PCs' }),
        el('button', { class: 'btn quiet dlg-x', type: 'button', text: '✕', title: 'Close', 'aria-label': 'Close', onclick: () => busyUpdateDlg.close() })),
      head ? el('p', { text: head }) : null,
      el('p', { class: 'hint', text: 'Nothing was started there. An update starts the new version on that PC, which ends whatever runs there: a download carries on afterwards from where it was, an answer or a test is lost.' }),
      ...rows,
      el('div', { class: 'team-actions busy-update-foot' }, el('button', { class: 'btn', type: 'button', text: 'Close', onclick: () => busyUpdateDlg.close() }))));
    busyUpdateDlg.onclose = () => {
      resolve(started);
      // The waiting PCs' cards say so at once.
      if (typeof refreshOthers === 'function') refreshOthers();
    };
    busyUpdateDlg.showModal();
  });
}

const shutAnywayDlg = el('dialog', { class: 'small-dlg', 'aria-labelledby': 'shut-anyway-title' });
document.body.append(shutAnywayDlg);
/**
 * A linked PC that is busy with work for linked PCs, or (a Linux PC, `inUse`) has a terminal in use: shut it down anyway
 * (that work is ended first, and the terminal closed)? True for yes.
 */
function askShutAnyway(name, said, inUse = false, held = false) {
  return new Promise(resolve => {
    let yes = false;
    const done = v => {
      yes = v;
      shutAnywayDlg.close();
    };
    shutAnywayDlg.replaceChildren(el('div', { class: 'help-body' },
      el('div', { class: 'dlg-top' },
        el('h2', { id: 'shut-anyway-title', text: inUse ? `"${name}" is in use` : `"${name}" is busy` }),
        el('button', { class: 'btn quiet dlg-x', type: 'button', text: '✕', title: 'Close', 'aria-label': 'Close', onclick: () => done(false) })),
      el('p', { text: said }),
      el('p', { class: 'hint', text: held
        ? 'Shut down anyway turns it off now: what it is doing is cut, and must be started again there (a download carries on later from where it was).'
        : inUse
        ? 'Shut down anyway turns it off now, and every session open there ends. It has no desktop running, so nothing else is open there.'
        : 'Shut down anyway ends the work it runs for linked PCs (an answer is lost; a download carries on later from where it was), then turns it off. Work its own owner started there is never ended this way.' }),
      el('div', { class: 'team-actions busy-update-acts' },
        el('button', { class: 'btn', type: 'button', text: 'Shut down anyway', onclick: () => done(true) }),
        el('button', { class: 'btn primary', type: 'button', text: 'Keep it on', onclick: () => done(false) }))));
    shutAnywayDlg.onclose = () => resolve(yes);
    shutAnywayDlg.showModal();
  });
}

/**
 * "Turn it off" for linked PC `pc` ({ id, name }): that PC asks its own app lock PIN (as for an update), here and again after
 * a wrong one. The answer, or null when Cancel is pressed. One PC per call: a cluster is turned off by asking each in turn.
 */
async function powerOffWithPin(pc) {
  // A PC that holds this PC's admin key asks nothing; one that does not asks its own PIN once.
  let nodePin;
  let anyway = false;
  // Someone typing in a terminal there (a Linux PC with no desktop): asked on its own, never taken from the busy question.
  let anywayInUse = false;
  // Its own downloads, copies, moves or an update coming in would be cut: asked on its own too.
  let anywayHeld = false;
  for (;;) {
    try {
      const r = await api('/api/network/power-off', { pc: pc.id, ...(nodePin === undefined ? {} : { nodePin }), ...(anyway ? { anyway: true } : {}), ...(anywayInUse ? { anywayInUse: true } : {}), ...(anywayHeld ? { anywayHeld: true } : {}) });
      markPcDid(pc.id, 'off');
      return r;
    } catch (e) {
      // Busy with work for linked PCs (an answer that may never end): asked once whether to end it and shut down anyway.
      if (e.data?.busy && !anyway) {
        if (!(await askShutAnyway(pc.name, e.message))) throw e;
        anyway = true;
        continue;
      }
      if (e.data?.inUse && !anywayInUse) {
        if (!(await askShutAnyway(pc.name, e.message, true))) throw e;
        anywayInUse = true;
        continue;
      }
      if (e.data?.held && !anywayHeld) {
        if (!(await askShutAnyway(pc.name, e.message, false, true))) throw e;
        anywayHeld = true;
        continue;
      }
      if (!e.data?.needNodePin) throw e;
      const tried = nodePin !== undefined;
      nodePin = await askAppPin(tried ? e.message : '', pc.name, { button: `Shut down "${pc.name}"`, about: 'To shut down, enter the PIN of that PC once. It then takes this PC\'s admin key and does not ask again while this PC is unlocked.' });
      if (nodePin === null) return null;
    }
  }
}

// ---- That PC's permissions, changed from here (src/permset.ts): its owner's tick "Allow host to test and change model run
// settings" there, and its PIN typed here for each change unless it holds this PC's admin key. Never that tick itself. ----

/** The switches, in the order and words of that PC's own Network page (src/permset.ts PERM_KEYS, PERM_WORDS). */
const PERM_TICKS = [
  ['lend', 'Allow to be used as part of a cluster'],
  // No switch for unencrypted links: the host decides for the whole cluster or Max mode load (src/jobrun/maxhost.ts plainWanted).
  ['update', 'Allow host to update TOMLIN remotely'],
  ['off', 'Allow host to turn this PC off'],
  ['backup', 'Enable backups'],
  ['receive', 'Accept models from linked PCs'],
  ['give', 'Let linked PCs pull TOMLIN updates from here'],
  ['pull', 'Sharing of models'],
  // Only on a PC whose TOMLIN has the compute doors (2.2.84 on): an older one would refuse the change.
  ['compute', 'Run compute for apps'],
  // Only on a PC whose TOMLIN has the GPU door (2.2.88 on).
  ['gpu', 'Run GPU compute for apps'],
];
/** The PCs whose permissions fold is open: it stays open while Network draws the cards again. */
const permOpen = new Set();

/** One change to linked PC `pc`'s permissions, its PIN asked here (and again after a wrong one). Null on Cancel. */
async function permSetWithPin(pc, set) {
  let nodePin;
  for (;;) {
    try {
      return await api('/api/network/perm-set', nodePin === undefined ? { pc: pc.id, set } : { pc: pc.id, set, nodePin });
    } catch (e) {
      if (!e.data?.needNodePin) throw e;
      nodePin = await askAppPin(nodePin !== undefined ? e.message : '', pc.name, { button: 'Change it', about: `To change "${pc.name}"'s permissions, enter the PIN of that PC.` });
      if (nodePin === null) return null;
    }
  }
}

/** "Permissions on <PC>": its switches, as it said last, each changed there with a PIN; or why they cannot be. */
/** What TOMLIN's GPU check found on that PC (2.2.88 on): its card for apps' GPU compute, or why none. */
function gpuLine(p) {
  const g = p.gpu;
  if (!g) return null;
  return el('p', { class: 'hint', text: g.ok ? `Graphics card for apps' GPU compute: ${g.adapter} (${g.backend === 'vulkan' ? 'Vulkan' : 'Direct3D 12'}).` : `No graphics card for apps' GPU compute: ${g.reason}.` });
}

function permsPart(p) {
  if (!p.ok || !p.can?.includes('perm-set')) return null;
  const fold = el('details', { class: 'net-more node-perms' }, el('summary', { text: `Permissions on "${app.pcShown(p.id, p.name)}": cluster, updates, backups, models, apps` }));
  // Its graphics card line goes last, beside Run GPU compute for apps: first, it read as if the whole fold were about GPU compute.
  const gl = gpuLine(p);
  fold.open = permOpen.has(p.id);
  fold.addEventListener('toggle', () => (fold.open ? permOpen.add(p.id) : permOpen.delete(p.id)));
  if (p.allow?.tune !== true) {
    fold.append(el('p', { class: 'hint', text: `To change these from here, "${app.pcShown(p.id, p.name)}" ticks "Allow host to test and change model run settings" there first (This PC, Sharing and cluster permissions). That one switch is only ever changed at that PC.` }));
    if (gl) fold.append(gl);
    return fold;
  }
  const said = el('p', { class: 'hint', role: 'status' });
  const now = k => p.allow?.[k] === true;
  fold.append(el('p', { class: 'hint', text: 'Each change needs that PC\'s own PIN (none is asked when that PC holds this PC\'s admin key), and is said on that PC\'s screen and in its log.' }),
    el('div', { class: 'perm-cols' }, ...PERM_TICKS.filter(([k]) => (k !== 'compute' || p.can?.includes('compute')) && (k !== 'gpu' || p.can?.includes('gpu-compute'))).map(([k, words]) => el('label', { class: 'node-role', ...(k === 'backup' && p.usb ? { title: `"${app.pcShown(p.id, p.name)}" runs from a USB stick, and a stick never keeps backups.` } : {}) }, el('input', { type: 'checkbox', checked: now(k) && !(k === 'backup' && p.usb), disabled: k === 'backup' && p.usb === true, 'data-key': `perm:${p.id}:${k}`, onchange: async e => {
      const on = /** @type {HTMLInputElement} */ (e.target).checked;
      e.target.disabled = true;
      try {
        const r = await permSetWithPin(p, { [k]: on });
        if (!r) /** @type {HTMLInputElement} */ (e.target).checked = !on;
        said.textContent = r ? r.said : 'Not changed (no PIN given).';
      } catch (err) {
        /** @type {HTMLInputElement} */ (e.target).checked = !on;
        said.textContent = err.message;
      }
      e.target.disabled = false;
      refreshOthers();
    } }), ` ${words}`))), said);
  if (gl) fold.append(gl);
  return fold;
}

// ---- Melody on startup on a linked Bootable USB stick (src/melodyswitch.ts): switched here, played from its next start ----
const MELODY_ABOUT = 'Plays a short tune on successful startup, or an error beep if there is an issue';

/**
 * The switch on a stick's card: shown only when the stick says its melody (to the admin PC it was minted for, from a
 * TOMLIN that has the switch); greyed with why when its start script is older than the switch. Null otherwise.
 */
function melodyPart(p) {
  const m = p.ok && p.usb === true ? p.melody : null;
  if (!m) return null;
  const can = m.can === true && p.can?.includes('melody-set');
  const said = el('span', { class: 'hint', role: 'status', text: can ? '' : `${m.why || 'Update the stick to switch this from here'}.` });
  const box = el('input', { type: 'checkbox', role: 'switch', checked: m.on === true, disabled: !can, 'aria-label': 'Melody on startup', 'data-key': `melody:${p.id}`, onchange: async () => {
    const on = box.checked;
    box.disabled = true;
    let nodePin;
    try {
      for (;;) {
        try {
          const r = await api('/api/network/melody-set', { pc: p.id, on, ...(nodePin === undefined ? {} : { nodePin }) });
          said.textContent = r.said;
          m.on = on;
          break;
        } catch (e) {
          if (!e.data?.needNodePin) throw e;
          nodePin = await askAppPin(nodePin !== undefined ? e.message : '', p.name, { button: 'Change it', about: `To switch the melody on "${p.name}", enter the PIN of that PC.` });
          if (nodePin === null) {
            box.checked = !on;
            said.textContent = 'Not changed (no PIN given).';
            break;
          }
        }
      }
    } catch (e) {
      box.checked = !on;
      said.textContent = e.message;
    }
    box.disabled = false;
  } });
  return el('div', { class: 'node-update', title: MELODY_ABOUT },
    el('label', { class: 'set-sw' }, box, el('i', { 'aria-hidden': 'true' })),
    el('span', { text: 'Melody on startup' }),
    said);
}

/** Whether this PC may offer to turn linked PC `p` off: it answers, runs a TOMLIN that can, and its owner's tick is on. */
const canTurnOff = p => p.ok && !p.away && p.can?.includes('power-off') && p.allow?.off === true;

/**
 * The words for a linked PC whose TOMLIN differs from this PC's (p.update when it is behind, p.pull when it is ahead):
 * both versions named, and a button that says which PC changes. `line` has no full stop at the end.
 */
function pcVersionWords(p, behind) {
  const x = behind ? p.update : p.pull;
  const them = `"${app.pcShown(p.id, p.name)}"`;
  const mine = x.other ? `${x.mine}, build ${x.build}` : x.mine;
  const theirs = x.other ? `${p.version}, build ${p.build}` : p.version;
  const line = `This PC runs ${mine}; ${them} runs ${theirs}`;
  const button = behind
    ? (x.other ? `Update ${them} to this PC's files` : `Update ${them} to ${x.mine}`)
    : (x.other ? `Update this PC to ${them}'s files` : `Update this PC to ${p.version}`);
  return { line, button };
}

/**
 * Where pullWithAsk asks: inside the window it was pressed in (a box outside an open window cannot be pressed), else the
 * Other PCs part's box.
 * @returns {HTMLElement}
 */
function pullAskBox() {
  // The PC window is looked for by name as well: a browser that does not focus a pressed button leaves no trail.
  const dlg = document.activeElement?.closest?.('dialog[open]') ?? document.querySelector('#pc-dlg[open]');
  if (!dlg) return $('#node-others-ask');
  let box = /** @type {HTMLElement | null} */ (dlg.querySelector(':scope > .pull-ask'));
  if (!box) {
    box = el('div', { class: 'pull-ask', hidden: true });
    dlg.append(box);
  }
  return box;
}

/**
 * Update this PC from linked PC `pc` ({ id, name, version, build }): said plainly first (the files come from
 * that PC, not from TOMLIN's maker; this PC restarts into them), then started. The pull as started, or null on Cancel.
 */
async function pullWithAsk(pc) {
  const box = pullAskBox();
  const ok = await askHere(box, `Update this PC to TOMLIN ${pc.version}${pc.build ? ` (build ${pc.build})` : ''} from "${pc.name}"? The files come from that PC, not from TOMLIN's maker: only the ones that differ are copied, each checked against the list TOMLIN's maker signed for that release. Then TOMLIN restarts here (about 30 seconds): anything being written or drawn stops. The old version stays beside the new one.`, 'Update this PC', 'Not now', false);
  if (!ok) return null;
  // Security audit U-1: a TOMLIN there with no signed list is warned of first, as an unsigned zip is: Install anyway,
  // and with an app lock here its PIN (asked again after a wrong one).
  /** @type {{ anyway?: true, appPin?: string }} */
  let more = {};
  for (;;) {
    try {
      return await api('/api/network/pull', { pc: pc.id, ...more });
    } catch (e) {
      if (e.data?.needAnyway && !more.anyway) {
        if (!(await askHere(box, `Warning: ${e.message}`, 'Install it anyway', 'Cancel'))) return null;
        more = { anyway: true };
        continue;
      }
      if (e.data?.needPin && more.anyway) {
        const appPin = await askAppPin(more.appPin === undefined ? '' : e.message, undefined, { about: 'A TOMLIN that is not signed by TOMLIN\'s maker is taken from another PC only with this PC\'s app lock PIN (or password).', button: 'Install anyway' });
        if (appPin === null) return null;
        more = { anyway: true, appPin };
        continue;
      }
      throw e;
    }
  }
}

/**
 * The box under the role choice when Node was refused for want of an app lock: where the PIN is set, and a
 * button that opens the same App lock window. Gone once the node is saved, or the lock is on.
 */
function nodePinNeed(show) {
  $('#node-pin-need').hidden = !show;
}
$('#node-pin-set').addEventListener('click', () => {
  store('node-on-after-lock', '1');
  openAppLockNew();
});
// Or no PIN at all: the button works only once the person ticked that they refuse one and acknowledge the risks.
$('#node-nopin-tick').addEventListener('change', e => { $('#node-nopin-go').disabled = !/** @type {HTMLInputElement} */ (e.target).checked; });
$('#node-nopin-go').addEventListener('click', async e => {
  const go = /** @type {HTMLButtonElement} */ (e.target);
  if (!$('#node-nopin-tick').checked) return;
  go.disabled = true;
  // As the role picked (Node) when the PIN was asked for.
  const role = nodeOnAfterLockBody(store);
  store('node-on-after-lock', '');
  store('node-allow-after-lock', '');
  const ok = await nodeShare({ on: true, refusePin: true, ...role });
  if (ok) $('#node-nopin-tick').checked = false;
  go.disabled = !$('#node-nopin-tick').checked;
});
// The App lock window shut with no PIN set (Cancel, its X or Escape): the node is not waiting for a PIN any more (the
// switch is off, as the server has it). A PIN set clears these itself before the window closes (lock.js, nodes.js).
$('#applock-new').addEventListener('close', () => {
  if (app.lockSetJustNow) return void (app.lockSetJustNow = false);
  store('node-on-after-lock', '');
  store('node-allow-after-lock', '');
});

// nodeShare (saves a change to this node; true when it was saved): public/lib/nodepage.js.
$('#node-autostart').addEventListener('change', e => nodeShare({ autostart: /** @type {HTMLInputElement} */ (e.target).checked }));
$('#node-back-btn').addEventListener('click', () => nodeShare({ back: true }));

// Windows settings for a node on its own: Check reads which are done (src/nodewin.ts) and marks each step; it changes
// nothing. It runs by itself when the fold is opened.
async function winCheck() {
  const said = $('#win-said');
  const btn = /** @type {HTMLButtonElement} */ ($('#win-check'));
  btn.disabled = true;
  said.textContent = 'Reading this PC\'s settings…';
  try {
    const res = await fetch('/api/share/windows', { cache: 'no-store' });
    const r = await res.json().catch(() => ({}));
    // A refusal (or an answer with no steps) is said as one: never "All done here." for steps that were not read.
    if (!res.ok || (!r.unknown && !Array.isArray(r.steps))) throw new Error(r.error?.message ?? r.error ?? `TOMLIN answered ${res.status}.`);
    if (r.unknown) said.textContent = 'These settings are read on Windows only.';
    else {
      for (const s of r.steps ?? []) {
        const tick = document.querySelector(`.win-steps [data-win="${s.id}"] .win-tick`);
        if (!tick) continue;
        tick.textContent = s.ok === true ? `✓ ${s.said}` : s.ok === false ? `✗ ${s.said}` : s.said;
        tick.className = `win-tick${s.ok === true ? ' ok' : s.ok === false ? ' no' : ''}`;
      }
      const left = (r.steps ?? []).filter(s => s.ok === false).length;
      said.textContent = left ? `${left} still to do: paste its box, then Check again.` : 'All done here.';
    }
  } catch (e) {
    said.textContent = `Could not check: ${e.message}`;
  }
  btn.disabled = false;
}
$('#win-check').addEventListener('click', () => void winCheck());
$('#node-hibernate').addEventListener('toggle', e => { if (/** @type {HTMLDetailsElement} */ (e.target).open) void winCheck(); });

// The one choice at the top of This PC: Admin or Node (public/lib/pcwords.js pcRole). Admin turns the node off; Node
// turns it on (asking for the app lock PIN, or offering to go on without one, as a node always has). A node that keeps
// other PCs' backups (Enable backups on, "Backup" on other PCs' cards) is a Node here too: Primary purpose beside the
// permissions picks its ticks. Guest pass is shown only while it is this PC's role: other PCs' passes give it.
/** @type {Record<'admin' | 'node' | 'guest', string>} */
const ROLE_IDS = { admin: '#role-admin', node: '#role-node', guest: '#role-guest' };
/** The role picked and being saved (its PIN window may be open): shown until the save ends. */
let rolePicked = /** @type {'admin' | 'node' | null} */ (null);
function roleSwitchShow() {
  const sh = homeUi.nodes?.share;
  const role = rolePicked ?? pcRole(sh, app.thisPcGuest === true);
  const now = role === 'backup' ? 'node' : role;
  for (const [r, id] of Object.entries(ROLE_IDS)) $(id).setAttribute('aria-checked', String(r === now));
  $('#role-guest').hidden = now !== 'guest';
  $('#role-guest-line').hidden = now !== 'guest';
  // Not a node: one line to the page where this PC finds and links other PCs, and none of the node's settings.
  $('#role-connect').hidden = now !== 'admin' && now !== 'guest';
  radioRove(/** @type {HTMLElement} */ ($('#role-switch')));
}
app.roleSwitchShow = roleSwitchShow;
/** A role picked: saved through the node's one path (nodeShare: the app lock PIN, or the no-PIN choice, as asked). */
async function rolePick(/** @type {'admin' | 'node' | 'guest'} */ want) {
  const sh = homeUi.nodes?.share;
  // Node on a PC that is a node already (Enable backups on or off) changes nothing: its ticks stay as they are.
  const body = want === 'guest' || (want === 'node' && sh?.on === true) ? null : roleBody(want, sh);
  if (!body || rolePicked) return roleSwitchShow();
  rolePicked = /** @type {'admin' | 'node'} */ (want);
  roleSwitchShow();
  try {
    await nodeShare(body);
  } finally {
    rolePicked = null;
    roleSwitchShow();
  }
  void app.thisPcRead?.();
}
for (const [role, id] of Object.entries(ROLE_IDS)) $(id).addEventListener('click', () => void rolePick(/** @type {'admin' | 'node' | 'guest'} */ (role)));
$('#role-connect-open').addEventListener('click', () => app.openAddPc?.());
$('#node-name').addEventListener('change', e => nodeShare({ name: /** @type {HTMLInputElement} */ (e.target).value }));
$('#node-port').addEventListener('change', e => nodeShare({ port: Number(/** @type {HTMLInputElement} */ (e.target).value) }));
$('#node-pin-on').addEventListener('change', e => nodeShare({ pinOn: /** @type {HTMLInputElement} */ (e.target).checked }));
// Sold, given away or moved: a new setup code, and every link to this PC ended (its admin PCs and its guests), so a PC
// it was linked to before no longer reaches it. The server already ends a host's guest passes with its link.
$('#node-code-reset').addEventListener('click', async () => {
  if (await askHere($('#node-code-ask'), 'Make a new setup code and end every link to this PC? Every PC linked to it now, admin PCs and guests alike, loses its link and needs the new code to link again. For a PC that is sold, given away or moved to another network.', 'End every link', 'Keep the links', false)) nodeShare({ newCode: true, unpairAll: true });
});
$('#node-code-new').addEventListener('click', async () => {
  if (await askHere($('#node-code-ask'), 'Make a new setup code? PCs already linked keep working; the old code stops working for new links.', 'Make a new code', 'Keep this code', false)) nodeShare({ newCode: true });
});
