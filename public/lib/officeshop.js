// @ts-check
// The office's shop (office.js): the kitchen table, where food is one at a time, and buying a piece or a treat.
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/**
 * The kitchen table and what waits to be delivered. `world` and `FOOD` are the office's own; `courierNow` gives the
 * delivery walking in now (or null).
 * @param {any} world
 * @param {Record<string, any>} FOOD
 * @param {() => any} courierNow
 */
function officeTable(world, FOOD, courierNow) {
  /** Food being paid for right now: the table is taken from the press, so a second press is refused before it is paid for. */
  let held = false;
  /** Waiting to be delivered, in turn: {kind: 'pizza'}, {kind: 'donuts'} or {kind: 'folder', who}. */
  /** @type {any[]} */
  const deliveries = [];
  /** Food on the table, or on its way there: one at a time. */
  const busy = () => held || world.pizzaOn || deliveries.some(d => FOOD[d.kind]) || !!FOOD[courierNow()?.job.kind];
  /** Food ordered for the table: false when the table is taken. */
  function order(kind) {
    if (busy()) return false;
    deliveries.push({ kind });
    return true;
  }
  return { deliveries, busy, order, hold: (/** @type {boolean} */ on) => { held = on; } };
}

/**
 * Buys `item` (the shop's tile `button` waits meanwhile). `p` is the office's surroundings: its `table` (officeTable),
 * `courier()`, `api`, `world`, `FOOD`, `present()` (who is in), `fullSay`, `fullSaid`, `officeData`, `num`, `wake`,
 * `SHOP_WORDS` and `say`.
 * @param {any} item
 * @param {{ disabled: boolean }} button
 * @param {any} p
 */
async function officeBuy(item, button, p) {
  const { table } = p;
  const present = p.present;
  // Nothing is paid for that cannot happen: nobody to buy a treat for, or the table taken.
  if (item.room === 'treats' && !present().length) return p.fullSay('Nobody is in the office to buy for: hire someone first.');
  if (p.FOOD[item.id] && table.busy()) return p.fullSay(`Food is on the table, or on its way: buy ${item.the} once it is eaten.`);
  if (item.id === 'coffee' && (p.courier()?.job.kind === 'coffee' || table.deliveries.some(d => d.kind === 'coffee'))) return p.fullSay('A coffee delivery is on its way already: buy another once it has been round.');
  button.disabled = true;
  const holdsTable = !!p.FOOD[item.id];
  if (holdsTable) table.hold(true);
  try {
    const d = await p.api('/api/office/buy', { item: item.id });
    if (holdsTable) table.hold(false);
    const hadTrophy = !!(p.world.serverRooms ?? p.world.rooms).trophy;
    p.officeData(d);
    const left = `${p.num(d.purse?.left)} tokens left to spend.`;
    if (item.id === 'coffee') {
      table.deliveries.push({ kind: 'coffee', who: present().filter(o => o.row.doing !== 'off').map(o => o.id), at: 0 });
      p.fullSay(`Coffee ordered (${p.num(item.price)} tokens): a coffee delivery comes in by the front door with one for each of them, wherever they are. ${left}`);
    } else if (p.FOOD[item.id]) {
      table.order(item.id);
      p.fullSay(`${item.name} ordered (${p.num(item.price)} tokens): ${item.id === 'cake' ? 'it comes' : 'they come'} in by the front door to the kitchen table. ${left}`);
    } else {
      // A piece: the fitter carries it in by the front door and sets it up (office.js callFitter); the staff cheer then.
      const now = d.shop?.find(i => i.id === item.id);
      const count = item.id === 'chairs' ? `, ${(now?.have ?? 0) * 2} of 6` : item.most > 1 ? `, ${now?.have ?? 0} of ${item.most}` : '';
      const them = /(s|cacti)$/.test(item.name) ? 'them' : 'it';
      const done = p.SHOP_WORDS[item.id]?.done;
      p.fullSay(`${item.name} bought${count} (${p.num(item.price)} tokens): the fitter is bringing ${them} in to set ${them} up${done ? `; then ${done}` : ''}. ${left}`);
    }
    // The purchase that finished everything brings the trophy case.
    if (!hadTrophy && d.rooms?.trophy) p.fullSay(`${p.fullSaid.textContent} That finishes everything: every piece is bought and the team has had every treat, so the fitter brings a trophy case for the corridor too (World's Best Boss).`);
    p.wake();
  } catch (e) {
    p.fullSay(e.message);
  } finally {
    if (holdsTable) table.hold(false);
    button.disabled = false;
  }
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { officeTable, officeBuy });
