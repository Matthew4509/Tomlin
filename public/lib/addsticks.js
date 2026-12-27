// @ts-check
// Add my new sticks (Settings, Manage; manage.js): the sticks minted here, and the PCs installed from this PC's install
// sticks, that are on the home network are linked, and named. The hardware scan's "New PCs on the network" uses the
// same parts (newOnNetwork, addFound, addAllAsk).
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/** The names a PC has before anyone names it: a stick's, a node's, TOMLIN's own (each may have a number after it). */
const STOCK_NAME = /^(USB node|Worker PC|TOMLIN)( \d+)?$/i;

/**
 * How a PC found on the network can be added from here: 'stick' (started from a stick minted here, or an installed PC
 * already approved: the admin key, no code), 'install' (installed from one of this PC's install sticks and waiting:
 * approved, then added the same way), 'code' (any other node, Windows always: its setup code, typed under Find PCs), or
 * '' (linked and working, a guest link, too old for the encrypted link, or a linked PC at a new address).
 * @param {any} f
 * @returns {'stick' | 'install' | 'code' | ''}
 */
function addWay(f) {
  if (f.old || f.moves) return '';
  if (f.install?.waiting && !f.mine) return 'install';
  if (f.mine && !(f.linked && !f.broken)) return 'stick';
  if (f.linked && !f.broken) return '';
  if (f.state === 'guest' || f.state === 'expired') return '';
  return 'code';
}

/**
 * The PCs a scan found that are not linked here (or are linked but refuse the link, or wait for approval), each with
 * how it is added.
 * @param {any[]} found
 * @returns {{ f: any; way: 'stick' | 'install' | 'code' }[]}
 */
function newOnNetwork(found) {
  return /** @type {{ f: any; way: 'stick' | 'install' | 'code' }[]} */ (found.map(f => ({ f, way: addWay(f) })).filter(x => x.way));
}

/** What Add all takes: only sticks of this admin's and installed PCs waiting; never a PC that needs its setup code. */
const addAllOf = (/** @type {{ f: any; way: string }[]} */ list) => list.filter(x => x.way === 'stick' || x.way === 'install');

const addrOf = (/** @type {any} */ f) => String(f.url).replace('http://', '');
/** Which of this PC's sticks a found PC came from, in words. */
const fromOf = (/** @type {any} */ f) => f.from || (f.install?.stick ? `installed from your stick "${f.install.stick}"` : f.mine ? 'started from a stick minted here' : '');

/**
 * The confirm before Add all, in few words (manage.js shows it in a floating window): what was found ("USB key found.",
 * "3 USB keys found.", "Installed PC found.", "2 new PCs found." when both kinds), one line a PC (its name and address),
 * and the one button that adds them all, or Cancel. An installed PC's line says which install stick it came from, as Add
 * approves it first; a stick minted again on a linked PC says which PC it is put back as, so the press is the person's
 * pick of it.
 * @param {{ f: any; way: string }[]} list
 */
function addAllAsk(list) {
  const n = list.length;
  const kind = list.every(x => x.way === 'stick') ? ['USB key', 'USB keys'] : list.every(x => x.way === 'install') ? ['Installed PC', 'installed PCs'] : ['new PC', 'new PCs'];
  return {
    text: n === 1 ? `${kind[0].replace(/^./, c => c.toUpperCase())} found.` : `${n} ${kind[1]} found.`,
    items: list.map(x => `${x.f.name} (${addrOf(x.f)})${x.way === 'install' ? `, ${fromOf(x.f)}` : ''}${x.f.heals ? `: ${String(x.f.heals.text).replace(/: press Add .*$/, '').replace(/^./, c => c.toLowerCase())}` : ''}`),
    yes: 'Add',
    no: 'Cancel',
  };
}

/**
 * @typedef {{ pc: string; status: string; kind: 'linked' | 'added' | 'again' | 'approved' | 'failed' | 'missing' | 'waiting' | 'skipped'; id?: string; oldCards?: { id: string; name: string; url: string }[]; moved?: string; done?: string[] }} AddRow
 */

/**
 * Adds one found PC with the admin key (an installed PC waiting is approved first), names it after its hardware when it
 * still has a stock name (a name taken already gets a number), and gives its result row: added, approved and added,
 * minted again, or failed and why, in one short line. `names`: the names in use, lower case (the new one is added to it).
 * The row's `done` lists the card ids this PC is now (the new one, and the old cards it took over); `moved` says what came
 * over from a card it took over (shown folded); `oldCards` are the cards of the other kind on the same box (kept until
 * the owner removes them: manage.js asks).
 * @param {any} p
 * @param {{ f: any; way: string }} x
 * @param {Set<string>} names
 * @returns {Promise<AddRow>}
 */
async function addFound(p, x, names) {
  const f = x.f;
  const at = addrOf(f);
  let approved = false;
  try {
    if (x.way === 'install') {
      await p.api('/api/usb', { action: 'install-approve', pc: f.install.waiting });
      approved = true;
    }
    // The linked PC its row (or the confirm) offered to put back: sent only from a page that shows it (`p.ask`, the
    // confirm), as Add takes a PC over by its address alone only when the person picked it (src/jobrun/linking.ts).
    const { linked } = await p.api('/api/remotes', { action: 'add', url: f.url, adminKey: true, ...(p.ask && f.heals?.id ? { heal: f.heals.id } : {}) });
    const done = [linked.id, ...(linked.healed?.from ? [linked.healed.from] : []), ...(linked.cards ?? []).map(c => c.id)];
    // Old cards it took over (a stick minted again says so in its own words), and a Windows card on the same box, kept.
    const took = (linked.cards ?? []).filter(c => c.id !== linked.healed?.from);
    const moved = took.length ? `Its staff, settings and cluster place came over from ${took.map(c => `"${c.name}"`).join(' and ')}.` : '';
    const oldCards = linked.otherKind ?? [];
    const more = { oldCards, ...(moved ? { moved } : {}), done };
    // Minted again on a PC this one knows: it is that PC again, under its own name, with its staff.
    if (linked.healed) {
      const back = f.heals?.name ?? linked.name;
      names.add(back.toLowerCase());
      return { pc: back, status: 'Minted again: linked under its new key, with its name and staff.', kind: 'again', id: linked.id, ...more };
    }
    // Named after its hardware when it has a stock name (src/pcmake.ts), numbered when that name is taken. A card it took
    // over keeps its name (moved with it), so that is the name.
    const base = took.length ? took[0].name : STOCK_NAME.test(linked.name) && linked.suggest ? linked.suggest : linked.name;
    let name = base;
    if (!took.length) {
      for (let n = 2; names.has(name.toLowerCase()); n++) name = `${base} ${n}`;
      if (name !== linked.name) await p.api('/api/pc/profile', { id: linked.id, name }).catch(() => (name = linked.name));
    }
    names.add(name.toLowerCase());
    const status = x.way === 'install' ? `${fromOf(f).replace(/^./, c => c.toUpperCase())}: approved and added (${at}).` : 'New PC added.';
    return { pc: name, status, kind: x.way === 'install' ? 'approved' : 'added', id: linked.id, ...more };
  } catch (e) {
    return { pc: f.name, status: approved ? `Approved, but not added: ${e.message} Press Add beside it under Find PCs.` : `Not added: ${e.message}`, kind: 'failed' };
  }
}

/** The names of the linked PCs now, lower case (a list that cannot be read: none). */
async function namesNow(p) {
  return new Set(((await p.api('/api/nodes/others').catch(() => ({ pcs: [] }))).pcs ?? []).map(x => String(x.name).toLowerCase()));
}

/**
 * Add all: each PC of `list` added one after another (addFound), `say` told before each ("Adding 3 of 50…"), and `row`
 * given each result as it comes. Gives the rows.
 * @param {any} p
 * @param {{ f: any; way: string }[]} list
 * @param {(line: string) => void} [say]
 * @param {(x: { f: any; way: string }, r: AddRow) => void} [row]
 */
async function addAllFound(p, list, say = () => {}, row = () => {}) {
  const names = await namesNow(p);
  const out = [];
  for (const [k, x] of list.entries()) {
    say(`Adding ${k + 1} of ${list.length}: "${x.f.name}" at ${addrOf(x.f)}…`);
    const r = await addFound(p, x, names);
    out.push(r);
    row(x, r);
  }
  return out;
}

/**
 * Add my new sticks (Settings, Manage): the home network is scanned as Find PCs on my network does, and every PC started
 * from a stick minted here that is not linked yet (a stick minted again at an old address too), and every PC installed
 * from one of this PC's install sticks that waits for approval, is added with the admin key, one after another. When the
 * page gives `ask` (its confirm), nothing is added until the owner presses its one button, which lists every PC first;
 * without it an installed PC is only listed as waiting, never approved. A stick still called "USB node" is named after
 * its hardware ("HP EliteDesk 800 G1 SFF 24 GB"); a name another linked PC has already gets a number ("... 2"). A stick
 * minted again on a PC this one knows (its address or network card) takes that PC back, name and staff. `say` gets each
 * step; the end line is returned. `page` is the page's own names unless a test gives its own. `rows`, when given, gets
 * one line a PC for the results list under the button: its name and what became of it (already linked, new PC found and
 * added, approved and added, minted again, not added, or not found on the network).
 * @param {(line: string) => void} [say]
 * @param {any} [page]
 * @param {AddRow[]} [rows]
 */
async function addMySticks(say = () => {}, page, rows) {
  // The page's names (script-level in app.js, home.js and linking.js), read only when no `page` is given.
  const p = page ?? { api, $, app, refreshPcs, refreshOthers };
  say('Looking for your sticks on the home network (a few seconds)…');
  const { found } = await p.api('/api/remotes', { action: 'scan', port: Number(p.$('#node-scan-port')?.value) || 8741 });
  const row = (pc, status, kind, more = {}) => rows?.push({ pc, status, kind, ...more });
  for (const f of found.filter(x => x.mine && x.linked && !x.broken)) row(f.name, `Already linked (${addrOf(f)})`, 'linked');
  const all = addAllOf(newOnNetwork(found));
  // No confirm to ask: an installed PC is only listed (approving one is always the owner's own press).
  const list = p.ask ? all : all.filter(x => x.way === 'stick');
  if (!p.ask) for (const x of all.filter(y => y.way === 'install')) row(x.f.name, `${fromOf(x.f).replace(/^./, c => c.toUpperCase())}: waiting for your approval (${addrOf(x.f)}). Press Approve beside it under Find PCs.`, 'waiting');
  if (!list.length) {
    if (rows) await missing(p, found, row, new Set());
    return found.some(f => f.mine) ? 'Every stick minted here that answered is linked already.' : 'No PC started from a stick minted here answered on your home network. Check that each is switched on and plugged into the network.';
  }
  if (p.ask && !(await p.ask(addAllAsk(list)))) {
    for (const x of list) row(x.f.name, `Not added: Not now was pressed (${addrOf(x.f)})`, 'skipped');
    if (rows) await missing(p, found, row, new Set());
    return 'Nothing was added.';
  }
  const done = new Set();
  const results = await addAllFound(p, list, say, (_x, r) => {
    for (const id of r.done ?? []) done.add(id);
    rows?.push(r);
  });
  if (rows) await missing(p, found, row, done);
  await p.app.loadFaces?.();
  p.refreshPcs();
  p.refreshOthers();
  const added = results.map((r, k) => ({ r, x: list[k] })).filter(({ r }) => r.kind !== 'failed');
  const failed = results.map((r, k) => ({ r, x: list[k] })).filter(({ r }) => r.kind === 'failed');
  const sticksOnly = added.every(({ x }) => x.way === 'stick');
  const what = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  return [
    added.length ? `Added ${what(added.length, sticksOnly ? 'stick' : 'PC')}: ${added.map(({ r }) => `"${r.pc}"${r.kind === 'again' ? ' (minted again)' : ''}`).join(', ')}. One that is behind this PC can now be updated with Update all.` : '',
    failed.length ? `Not added: ${failed.map(({ r, x }) => `"${x.f.name}" at ${addrOf(x.f)}: ${r.status.replace(/^(Not added|Approved, but not added): /, '').replace(/ Press Add beside it under Find PCs\.$/, '')}`).join(' ')}` : '',
  ].filter(Boolean).join(' ');
}

/**
 * The sticks on this PC's list (not marked lost) that no PC on the network answered as: "Unable to find". Asked only
 * when a results list is kept; a list that cannot be read leaves them out. `done`: the cards just added or taken over
 * (a stick whose PC is one of them was found, under its new self).
 */
async function missing(p, found, row, done) {
  const seen = new Set(found.map(f => f.self).filter(Boolean));
  const sticks = (await p.api('/api/usb').catch(() => ({ sticks: [] }))).sticks ?? [];
  for (const s of sticks) {
    if (s.lost || (s.pc && (seen.has(s.pc) || done.has(s.pc))) || (s.pc && s.on)) continue;
    row(`${s.pcName || s.name} (${s.shown})`, 'Unable to find: not answering on the home network (switched off, or started from another system)', 'missing');
  }
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { STOCK_NAME, addMySticks, addWay, newOnNetwork, addAllOf, addAllAsk, addFound, addAllFound });
