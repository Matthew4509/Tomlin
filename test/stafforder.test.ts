// The left panel's Staff list: the top five with "Show all", and a hire dragged to a new place in the list. The order
// is kept in staff.json (Staff.order), so every list follows it. Run: node --test test/stafforder.test.ts
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Staff } from '../src/staff.ts';

const made: string[] = [];
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const home = read('public/home.js');

test('the team is put in the order given, kept across a restart; unknown and repeated ids are passed over', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sm-order-'));
  made.push(dir);
  const s = await Staff.load(dir);
  const ids: string[] = [];
  for (const name of ['Ada', 'Ben', 'Cy', 'Dot']) ids.push((await s.hire(name, 'coder', 'junior')).id);
  const [a, b, c, d] = ids;
  await s.order([d, a, 'nobody', d, 7]);
  // The named ones first, in that order; the others keep their places after them.
  assert.deepEqual(s.list().map(m => m.id), [d, a, b, c]);
  assert.deepEqual((await Staff.load(dir)).list().map(m => m.id), [d, a, b, c]);
  await s.order('not a list');
  assert.deepEqual(s.list().map(m => m.id), [d, a, b, c]);
  await s.order([c, b, a, d]);
  assert.deepEqual(s.list().map(m => m.name), ['Cy', 'Ben', 'Ada', 'Dot']);
});

test('a row dropped on another goes before it or after it', () => {
  const src = /const staffOrder = \(ids, id, at, after\) => \{[\s\S]*?\n\};\n/.exec(home)![0];
  const order = new Function(`${src}\nreturn staffOrder;`)() as (ids: string[], id: string, at: string, after: boolean) => string[];
  const ids = ['a', 'b', 'c', 'd', 'e'];
  assert.deepEqual(order(ids, 'e', 'a', false), ['e', 'a', 'b', 'c', 'd']);
  assert.deepEqual(order(ids, 'a', 'c', true), ['b', 'c', 'a', 'd', 'e']);
  assert.deepEqual(order(ids, 'a', 'c', false), ['b', 'a', 'c', 'd', 'e']);
  assert.deepEqual(order(ids, 'c', 'e', true), ['a', 'b', 'd', 'e', 'c']);
  // Dropped on someone not in the list: nothing moves.
  assert.deepEqual(order(ids, 'a', 'zz', true), ids);
  assert.deepEqual(ids, ['a', 'b', 'c', 'd', 'e'], 'the list given is not changed');
});

test('the list shows the top five, then Show all, and folds back with Show top 5', () => {
  assert.match(home, /const STAFF_TOP = 5;/);
  assert.match(home, /if \(!all\) rows\.length = STAFF_TOP;/);
  assert.ok(home.includes('text: all ? `Show top ${STAFF_TOP}` : `Show all (${more} more)`'));
  // Remembered on this screen, and the button says whether the list is open.
  assert.match(home, /const all = store\('rail-staff-all'\) === '1';/);
  assert.match(home, /'aria-expanded': String\(all\)/);
});

test('the drag is the one that moves a hire to a PC: a row takes it, the server keeps the order', () => {
  assert.match(home, /deskDrag\(li, s\);\n    staffReorder\(li, s\);/);
  assert.match(home, /await api\('\/api\/staff', \{ action: 'order', ids \}\);/);
  assert.match(read('src/server/team.ts'), /else if \(b\.action === 'order'\) \{\n[^\n]*\n        await staff\.order\(b\.ids\);/);
  const css = read('public/style.css');
  assert.match(css, /\.rail-drop-before \{ box-shadow: inset 0 2px 0 var\(--accent\); \}/);
  assert.match(css, /\.rail-drop-after \{ box-shadow: inset 0 -2px 0 var\(--accent\); \}/);
});
