import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as B from '../src/board.ts';
import * as Q from '../src/queue.ts';
import type { QItem } from '../src/queue.ts';

let n = 0;
const t0 = Date.parse('2026-11-28T10:00:00.000Z');
const iso = (s: number) => new Date(t0 + s * 1000).toISOString();
function pic(o: Partial<QItem> = {}): QItem {
  n++;
  return { id: `p${n}`, kind: 'picture', state: 'waiting', title: `picture ${n}`, added: iso(0), project: 'film', ...o };
}
const done = (lane: string, secs: number, o: Partial<QItem> = {}) => pic({ state: 'done', lanes: [lane], started: iso(0), ended: iso(secs), ...o });
const card = (name: string) => ({ kind: 'character' as const, name });

const ivy: B.BoardArtist = { id: 'ivy', name: 'Ivy', lane: 'pc:z820', laneName: 'Z820', model: 'flux2-klein-4b', modelName: 'FLUX.2 Klein 4B' };
const juno: B.BoardArtist = { id: 'juno', name: 'Juno', lane: 'here', laneName: 'this PC', model: 'z-image-turbo', modelName: 'Z-Image Turbo' };
const wren: B.BoardArtist = { id: 'wren', name: 'Wren', lane: 'pc:hp800', laneName: 'HP 800', model: 'z-image-turbo', modelName: 'Z-Image Turbo' };
const kleinHere: B.BoardArtist = { ...juno, id: 'kit', name: 'Kit', model: 'flux2-klein-4b', modelName: 'FLUX.2 Klein 4B' };

test('a PC\'s time is the middle of its latest drawn pictures, from what it really did', () => {
  const items = [done('pc:z820', 18), done('pc:z820', 20), done('pc:z820', 400), done('here', 235), pic({ lanes: ['here'] })];
  assert.deepEqual(B.secondsPerLane(items), { 'pc:z820': 20, here: 235 });
});

test('only the latest TIMED_MOST pictures count, so a PC that got faster says so', () => {
  const old = Array.from({ length: 30 }, () => done('here', 900));
  const fresh = Array.from({ length: B.TIMED_MOST }, () => done('here', 200));
  assert.equal(B.secondsPerLane([...old, ...fresh]).here, 200);
});

test('the line groups the project\'s waiting and drawing pictures by card and artist, in queue order', () => {
  const a = pic({ card: card('Nok'), as: 'juno', state: 'running' });
  const b = pic({ card: card('Nok'), as: 'juno' });
  const c = pic({ card: card('Hana'), as: 'ivy' });
  const other = pic({ card: card('Nok'), as: 'juno', project: 'other' });
  const plain = pic({ as: 'ivy' });
  const finished = pic({ card: card('Hana'), as: 'ivy', state: 'done' });
  const g = B.lineOf([a, b, c, other, plain, finished], 'film');
  assert.deepEqual(g.map(x => [x.card.name, x.as, x.running, x.waiting]), [['Nok', 'juno', a.id, [b.id]], ['Hana', 'ivy', null, [c.id]]]);
});

test('the cast\'s model is the one most of its pictures use', () => {
  const items = [pic({ card: card('A'), as: 'ivy', state: 'done' }), pic({ card: card('B'), as: 'ivy' }), pic({ card: card('C'), as: 'juno', state: 'done' })];
  assert.equal(B.castModel(items, 'film', [ivy, juno]), 'flux2-klein-4b');
  assert.equal(B.castModel([], 'film', [ivy, juno]), '');
});

test('a PC\'s load: what draws there now (its time left) and everything waiting for it, other projects too', () => {
  const items = [pic({ state: 'running', id: 'r' }), pic(), pic({ project: 'other' }), pic({ state: 'done' })];
  const load = B.laneLoad(items, () => 'here', { here: 100 }, it => (it.id === 'r' ? 30 : null), 600);
  assert.equal(load.here, 230);
});

const base = { open: new Set(['pc:z820', 'here', 'pc:hp800']), modelOf: new Map<string, string>(), castModel: '', oneModel: false, unknown: 1800 };

test('Share out moves a whole card to the PC that ends it soonest (the Z820 sitting idle takes Hana from the slow PC)', () => {
  const g: B.LineGroup[] = [{ card: card('Hana'), as: 'juno', waiting: ['h1', 'h2', 'h3', 'h4', 'h5'], running: null }];
  const moves = B.shareOut({ ...base, groups: g, artists: [ivy, juno], load: { here: 5 * 235 }, secs: { 'pc:z820': 20, here: 235 } });
  assert.deepEqual(moves, [{ card: card('Hana'), from: 'juno', to: 'ivy', ids: ['h1', 'h2', 'h3', 'h4', 'h5'] }]);
});

test('Share out spreads cards when one PC would end later than another could', () => {
  // The fast PC has 10 min of work already; the slow one is free: one card goes to the slow PC, the other stays.
  const g: B.LineGroup[] = [
    { card: card('A'), as: 'ivy', waiting: ['a1', 'a2'], running: null },
    { card: card('B'), as: 'ivy', waiting: ['b1', 'b2'], running: null },
  ];
  const moves = B.shareOut({ ...base, groups: g, artists: [ivy, juno], load: { 'pc:z820': 600 + 4 * 20 }, secs: { 'pc:z820': 20, here: 235 } });
  assert.equal(moves.length, 1);
  assert.equal(moves[0].to, 'juno');
});

test('a card drawn already keeps its model: Share out never splits one character over two models', () => {
  const g: B.LineGroup[] = [{ card: card('Nok'), as: 'juno', waiting: ['n1', 'n2'], running: null }];
  const moves = B.shareOut({ ...base, groups: g, artists: [ivy, juno, wren], load: { here: 600 }, secs: { 'pc:z820': 20, here: 235, 'pc:hp800': 1800 }, modelOf: new Map([['character:Nok', 'z-image-turbo']]) });
  // Ivy is fastest but draws Klein: only Z-Image artists are offered, and the HP 800 ends later than this PC.
  assert.deepEqual(moves, []);
});

test('with one model for the cast, a new card goes only to artists with the cast\'s model', () => {
  const g: B.LineGroup[] = [{ card: card('Ryo'), as: 'ivy', waiting: ['r1'], running: null }];
  const moves = B.shareOut({ ...base, oneModel: true, castModel: 'flux2-klein-4b', groups: g, artists: [ivy, juno, kleinHere], load: { 'pc:z820': 5000 }, secs: { 'pc:z820': 20, here: 235 } });
  assert.deepEqual(moves.map(m => m.to), ['kit']);
});

test('a PC that is off is never picked, and one with no time measured only when no timed PC fits', () => {
  const g: B.LineGroup[] = [{ card: card('A'), as: 'juno', waiting: ['a1'], running: null }];
  const off = B.shareOut({ ...base, open: new Set(['here', 'pc:hp800']), groups: g, artists: [ivy, juno, wren], load: { here: 9000 }, secs: { 'pc:z820': 20, here: 235 } });
  assert.deepEqual(off, []);
  const onlyUntimed = B.shareOut({ ...base, open: new Set(['pc:hp800']), groups: g, artists: [juno, wren], load: {}, secs: {} });
  assert.deepEqual(onlyUntimed.map(m => m.to), ['wren']);
});

test('a card drawing now keeps its waiting pictures where they are', () => {
  const g: B.LineGroup[] = [{ card: card('Nok'), as: 'juno', waiting: ['n2'], running: 'n1' }];
  assert.deepEqual(B.shareOut({ ...base, groups: g, artists: [ivy, juno], load: { here: 500 }, secs: { 'pc:z820': 20, here: 235 } }), []);
});

test('reassign changes only waiting pictures, and says how many', () => {
  const a = pic({ as: 'juno' }), b = pic({ as: 'juno', state: 'running' }), c = pic({ as: 'juno', state: 'done' }), d = pic({ as: 'ivy' });
  const q = { paused: false, items: [a, b, c, d] };
  assert.equal(Q.reassign(q, [a.id, b.id, c.id, d.id], 'ivy'), 1);
  assert.deepEqual([a.as, b.as, c.as, d.as], ['ivy', 'juno', 'juno', 'ivy']);
});
