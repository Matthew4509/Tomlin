// @ts-check
// Add my new sticks (Settings, Manage; manage.js): the sticks minted here that are on the home network are linked, and named.
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/** The names a PC has before anyone names it: a stick's, a node's, TOMLIN's own (each may have a number after it). */
const STOCK_NAME = /^(USB node|Worker PC|TOMLIN)( \d+)?$/i;

/**
 * Add my new sticks (Settings, Manage): the home network is scanned as Find PCs on my network does, and every PC started
 * from a stick minted here that is not linked yet (a stick minted again at an old address too) is added with the admin
 * key, one after another. A stick still called "USB node" is named after its hardware ("HP EliteDesk 800 G1 SFF
 * 24 GB"); a name another linked PC has already gets a number ("... 2"). A stick minted again on a PC this one knows (its
 * address or network card) takes that PC back, name and staff. `say` gets each step; the end line is returned.
 * `page` is the page's own names unless a test gives its own. `rows`, when given, gets one line a stick for the results
 * list under the button: its name and what became of it (already linked, new PC found and added, minted again, not
 * added, or not found on the network).
 * @param {(line: string) => void} [say]
 * @param {any} [page]
 * @param {{ pc: string; status: string; kind: 'linked' | 'added' | 'again' | 'failed' | 'missing' }[]} [rows]
 */
async function addMySticks(say = () => {}, page, rows) {
  // The page's names (script-level in app.js, home.js and linking.js), read only when no `page` is given.
  const p = page ?? { api, $, app, refreshPcs, refreshOthers };
  say('Looking for your sticks on the home network (a few seconds)…');
  const { found } = await p.api('/api/remotes', { action: 'scan', port: Number(p.$('#node-scan-port')?.value) || 8741 });
  const fresh = found.filter(f => f.mine && !(f.linked && !f.broken));
  const row = (pc, status, kind) => rows?.push({ pc, status, kind });
  for (const f of found.filter(x => x.mine && x.linked && !x.broken)) row(f.name, `Already linked (${f.url.replace('http://', '')})`, 'linked');
  if (!fresh.length) {
    if (rows) await missing(p, found, row);
    return found.some(f => f.mine) ? 'Every stick minted here that answered is linked already.' : 'No PC started from a stick minted here answered on your home network. Check that each is switched on and plugged into the network.';
  }
  const names = new Set(((await p.api('/api/nodes/others').catch(() => ({ pcs: [] }))).pcs ?? []).map(p => p.name.toLowerCase()));
  const added = [];
  const failed = [];
  for (const [k, f] of fresh.entries()) {
    say(`Adding ${k + 1} of ${fresh.length}: "${f.name}" at ${f.url.replace('http://', '')}…`);
    try {
      const { linked } = await p.api('/api/remotes', { action: 'add', url: f.url, adminKey: true });
      // Minted again on a PC this one knows: it is that PC again, under its own name, with its staff.
      if (linked.healed) {
        const back = f.heals?.name ?? linked.name;
        names.add(back.toLowerCase());
        added.push(`"${back}" (minted again)`);
        row(back, 'Minted again: linked under its new key, with its name and staff', 'again');
        continue;
      }
      // Named after its hardware when it has a stock name (src/pcmake.ts), numbered when that name is taken.
      const base = STOCK_NAME.test(linked.name) && linked.suggest ? linked.suggest : linked.name;
      let name = base;
      for (let n = 2; names.has(name.toLowerCase()); n++) name = `${base} ${n}`;
      if (name !== linked.name) await p.api('/api/pc/profile', { id: linked.id, name }).catch(() => (name = linked.name));
      names.add(name.toLowerCase());
      added.push(`"${name}"`);
      row(name, `New PC found: added (${f.url.replace('http://', '')})`, 'added');
    } catch (e) {
      failed.push(`"${f.name}" at ${f.url.replace('http://', '')}: ${e.message}`);
      row(f.name, `Not added: ${e.message}`, 'failed');
    }
  }
  if (rows) await missing(p, found, row);
  await p.app.loadFaces?.();
  p.refreshPcs();
  p.refreshOthers();
  return [added.length ? `Added ${added.length} stick${added.length === 1 ? '' : 's'}: ${added.join(', ')}. One that is behind this PC can now be updated with Update all.` : '', failed.length ? `Not added: ${failed.join(' ')}` : ''].filter(Boolean).join(' ');
}

/**
 * The sticks on this PC's list (not marked lost) that no PC on the network answered as: "Unable to find". Asked only
 * when a results list is kept; a list that cannot be read leaves them out.
 */
async function missing(p, found, row) {
  const seen = new Set(found.map(f => f.self).filter(Boolean));
  const sticks = (await p.api('/api/usb').catch(() => ({ sticks: [] }))).sticks ?? [];
  for (const s of sticks) {
    if (s.lost || (s.pc && seen.has(s.pc)) || (s.pc && s.on)) continue;
    row(`${s.pcName || s.name} (${s.shown})`, 'Unable to find: not answering on the home network (switched off, or started from another system)', 'missing');
  }
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { STOCK_NAME, addMySticks });
