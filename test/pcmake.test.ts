// A PC's maker and model, and the name offered for a PC just linked (src/pcmake.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeOf, readMake, shortCpu, suggestName } from '../src/pcmake.ts';

const GB = 2 ** 30;

test('maker and model read as one phrase, the maker said once, its placeholders as nothing', () => {
  assert.equal(makeOf('Hewlett-Packard', 'HP EliteDesk 800 G1 SFF'), 'HP EliteDesk 800 G1 SFF');
  assert.equal(makeOf('HP', 'HP Z240 Tower Workstation'), 'HP Z240 Tower Workstation');
  assert.equal(makeOf('Hewlett-Packard', 'HP Z820 Workstation'), 'HP Z820 Workstation');
  assert.equal(makeOf('Dell Inc.', 'OptiPlex 7010'), 'Dell OptiPlex 7010');
  assert.equal(makeOf('LENOVO', 'ThinkCentre M93p'), 'Lenovo ThinkCentre M93p');
  assert.equal(makeOf('ASUSTeK COMPUTER INC.', 'PRIME B450M-A'), 'ASUS PRIME B450M-A');
  assert.equal(makeOf('To Be Filled By O.E.M.', 'To Be Filled By O.E.M.'), '');
  assert.equal(makeOf('System manufacturer', 'System Product Name'), '');
  assert.equal(makeOf('Default string', 'Default string'), '');
  assert.equal(makeOf('', ''), '');
  assert.equal(makeOf('Gigabyte Technology Co., Ltd.', 'B450 AORUS M'), 'Gigabyte B450 AORUS M');
});

test('the suggested name: maker and model with the RAM, else processor, RAM and card, never over 40 characters', () => {
  const ram = (n: number) => ({ ram: { total: n * GB } });
  assert.equal(suggestName({ memory: { ...ram(24), make: 'HP EliteDesk 800 G1 SFF' } }), 'HP EliteDesk 800 G1 SFF 24 GB');
  // A stick from before 2.2.7 says no maker: its processor, RAM and card.
  assert.equal(suggestName({ cpu: { name: 'Intel(R) Core(TM) i5-4570 CPU @ 3.20GHz' }, memory: { ...ram(24), cards: { list: [{ name: 'NVIDIA Quadro K1200', total: 4 * GB }] } } }), 'Core i5-4570 24 GB Quadro K1200');
  assert.equal(suggestName({ cpu: { name: 'AMD Ryzen 7 5800X 8-Core Processor' }, memory: ram(32) }), 'Ryzen 7 5800X 32 GB');
  const long = suggestName({ memory: { ...ram(256), make: 'HP Z820 Workstation with an unusually long model name' } });
  assert.ok(long.length <= 40, long);
  assert.equal(suggestName(null), '');
  assert.equal(suggestName({ memory: null }), '');
  // Its words are what a PC's name may hold.
  assert.doesNotMatch(suggestName({ memory: { ...ram(8), make: 'Acme <b>"Box"</b>' } }), /[<>"]/);
});

test('a processor reads short', () => {
  assert.equal(shortCpu('Intel(R) Xeon(R) CPU E5-2670 0 @ 2.60GHz'), 'Xeon E5-2670 0');
  assert.equal(shortCpu('Intel(R) Core(TM) i7-6700K CPU @ 4.00GHz'), 'Core i7-6700K');
});

test('this PC\'s own maker and model is read once, the same answer each time', async () => {
  const a = await readMake();
  assert.equal(typeof a, 'string');
  assert.equal(await readMake(), a);
});
