// Healing a stick minted again (src/stickheal.ts): which linked PC it takes over, by address then by network card, and
// the PC's name and photo moving to its new id (src/pcprofile.ts moveTo).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { healTarget, healWords } from '../src/stickheal.ts';
import { PcProfileStore } from '../src/pcprofile.ts';

const remotes = [
  { id: 'aaaa1111', url: 'http://192.168.1.50:8741', mac: 'AA-BB-CC-00-11-22' },
  { id: 'bbbb2222', url: 'http://192.168.0.20:8741', mac: 'aa:bb:cc:99:99:99' },
  { id: 'cccc3333', url: 'http://192.168.0.30:8741' },
];

test('a stick minted again takes over the PC at its address, else the PC with its network card, else none', () => {
  assert.equal(healTarget(remotes, 'http://192.168.1.50:8741', null)?.id, 'aaaa1111');
  // A new address from the router, the same card (written either way).
  assert.equal(healTarget(remotes, 'http://192.168.0.188:8741', 'aa:bb:cc:00:11:22')?.id, 'aaaa1111');
  assert.equal(healTarget(remotes, 'http://192.168.0.188:8741', 'AABBCC001122')?.id, 'aaaa1111');
  // A card no linked PC has, no card read, a broadcast card: a new PC.
  assert.equal(healTarget(remotes, 'http://192.168.0.188:8741', 'aa:bb:cc:12:34:56'), undefined);
  assert.equal(healTarget(remotes, 'http://192.168.0.188:8741', null), undefined);
  assert.equal(healTarget(remotes, 'http://192.168.0.188:8741', 'ff:ff:ff:ff:ff:ff'), undefined);
  // The PC itself, linked again under its own id, takes over nothing.
  assert.equal(healTarget(remotes, 'http://192.168.1.50:8741', null, 'aaaa1111'), undefined);
  assert.equal(healWords('HP EliteDesk 800 G1 SFF 24 GB', true), 'Minted again on "HP EliteDesk 800 G1 SFF 24 GB" (the same network card): press Add to put it back as "HP EliteDesk 800 G1 SFF 24 GB", with its staff.');
});

test('the PC\'s name, make and photo move to its new id; a new id with its own keeps it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sm-heal-'));
  try {
    const p = new PcProfileStore(dir);
    await p.setWords('aaaa1111', { name: 'HP 800 G1 24 GB', model: 'HP EliteDesk 800 G1 SFF' });
    // A photo as the store keeps it (the PNG itself is not looked at here).
    writeFileSync(join(dir, 'aaaa1111.png'), 'png');
    const all = await p.all();
    all.aaaa1111.photo = '2026-11-30T00:00:00.000Z';
    writeFileSync(join(dir, 'index.json'), JSON.stringify(all));
    await p.moveTo('aaaa1111', 'dddd4444');
    const after = await p.all();
    assert.equal(after.aaaa1111, undefined);
    assert.equal(after.dddd4444.name, 'HP 800 G1 24 GB');
    assert.equal(after.dddd4444.model, 'HP EliteDesk 800 G1 SFF');
    assert.ok(existsSync(join(dir, 'dddd4444.png')) && !existsSync(join(dir, 'aaaa1111.png')));
    await p.setWords('eeee5555', { name: 'Its own' });
    await p.setWords('ffff6666', { name: 'Old' });
    await p.moveTo('ffff6666', 'eeee5555');
    assert.equal((await p.get('eeee5555')).name, 'Its own');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
