// The guest access review of 28 Nov 2026: a link kept as a guest stays one (P0), a guest's hello leaves out what it says
// of the owner (P2-1), a pass removed while its work waited starts nothing (P2-2), a guest's tool call is waited for 2
// minutes (P2-3), and a right link try takes back only its own count (P2-5).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PinGuard } from '../src/share.ts';
import { GUEST_TOOL_WAIT_MS, ToolWaits, nodeBox } from '../src/jobrun/tooltalk.ts';

const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('P0: a guest link stays a guest whatever a later hello says, so its model never gets this PC\'s tools', () => {
  const links = read('src/jobrun/links.ts');
  assert.match(links, /const role = h\.guest \|\| r\.role === 'guest' \? 'guest' as const : undefined;/);
  assert.match(links, /const tools = allTools && \(h\.guest \|\| r\.role === 'guest'\) \? onlyTools\(allTools, GUEST_SIDE_TOOLS\)/);
  assert.match(read('src/jobrun/copies.ts'), /role: h\.guest \|\| r\.role === 'guest' \? 'guest' : r\.role/);
  // The admin key and the agents' reports already go by the kept role.
  assert.match(read('src/jobrun/hostpins.ts'), /if \(!k \|\| r\.role === 'guest'\) return false;/);
  assert.match(read('src/server/agents.ts'), /s\.remotes\.filter\(r => r\.role !== 'guest'\)/);
});

test('P2-1: a guest\'s hello gives each pass model without when it was used, the hires on it, or the models it guesses with', () => {
  const node = read('src/jobrun/node.ts');
  assert.match(node, /const \{ usedAt: _u, assigned: _a, guessers: _g, draft: _d, \.\.\.rest \} = m;/);
  assert.match(node, /return \{ \.\.\.h, models: bare, state:/);
});

test('P2-2: a guest\'s pass is checked again when its turn in the line comes', () => {
  const node = read('src/jobrun/node.ts');
  assert.match(node, /const ended = v === 'go' && guest \? guestpass\.doorRefusal\(shareState, who, what === 'chat' \? '\/worker\/run' : '\/worker\/draw'\) : null;/);
  assert.ok(node.indexOf('const ended = v === ') < node.indexOf('line.start(entry.id);'));
});

test('P2-3: a guest\'s tool call times out after 2 minutes; the owner\'s own PCs still get 15', async () => {
  assert.equal(GUEST_TOOL_WAIT_MS, 2 * 60_000);
  const node = read('src/jobrun/node.ts');
  assert.match(node, /guest \? tooltalk\.GUEST_TOOL_WAIT_MS : tooltalk\.TOOL_WAIT_MS/);
  assert.match(node, /hostToolsFor\(b, send, link, keep\?\.rid, isGuest\)/);
  assert.match(node, /keepOf\(who\), guestRoom, guest\);/);
  assert.match(node, /hostToolsFor\(b, send, keepOf\(who\), keep\?\.rid, guest\)/);
  // The wait given to the box is the one used: a call with no result ends when it runs out.
  const waits = new ToolWaits();
  const box = nodeBox({ defs: [{ type: 'function', function: { name: 'read_file', parameters: {} } }], rounds: 4, parallel: [] }, () => undefined, waits, 'k|r|', 30);
  const t0 = Date.now();
  const out = await box.run('read_file', '{}', new AbortController().signal, 0);
  assert.match(String(out), /did not give a result in time/);
  assert.ok(Date.now() - t0 < 5000);
});

test('P2-5: a right link try takes back only its own count, so wrong ones before it still count', () => {
  let t = 0;
  const g = new PinGuard(() => t);
  for (let i = 0; i < 4; i++) g.wrong('10.0.0.9');
  // A right guest pass: counted first, then taken back.
  g.wrong('10.0.0.9');
  g.rightOnce('10.0.0.9');
  assert.equal(g.lockedFor('10.0.0.9'), 0);
  g.wrong('10.0.0.9');
  assert.ok(g.lockedFor('10.0.0.9') > 0, 'the fifth wrong try locks the address, right ones in between or not');
  // Right tries do not fill the network-wide count.
  const h = new PinGuard(() => t);
  for (let i = 0; i < 25; i++) {
    h.wrong(`10.0.1.${i}`);
    h.rightOnce(`10.0.1.${i}`);
  }
  assert.equal(h.pausedFor(), 0);
  t += 1;
  assert.match(read('src/jobrun/node.ts'), /guard\.rightOnce\(ip\);/);
});

test('first link: the person picks setup code or guest pass; a guest pass is kept as a guest whatever that PC says', () => {
  const linking = read('src/jobrun/linking.ts');
  assert.match(linking, /const asGuest = b\.asGuest === true && !own;/);
  assert.match(linking, /const made: Remote = \{ \.\.\.\(asGuest \? \{ role: 'guest' as const \} : \{\}\)/);
  assert.match(linking, /const role = h\?\.guest \|\| asGuest \? 'guest' : 'admin';/);
  assert.match(linking, /\.\.\.\(asGuest && h && !h\.guest \? \{ claimed: true \} : \{\}\)/);
  const page = read('public/home.js');
  // Admin is picked first; both link forms send the choice.
  assert.match(page, /radio\('admin', 'My own PC \(its setup code\)', true\)/);
  assert.match(page, /\.\.\.\(asGuest \? \{ asGuest: true \} : \{\}\)/);
  assert.match(page, /false, pickedGuest\(kind\)\);/);
  assert.match(page, /false, pickedGuest\(\$\('#node-addr-form'\)\)\);/);
  assert.match(read('public/index.html'), /name="node-addr-kind" value="admin" checked/);
});

test('P1: just linked to a newer guest network, two tiles: GitHub (recommended, greyed with no internet) and this network, each with its version', () => {
  const page = read('public/home.js');
  assert.doesNotMatch(page, /if \(!confirm\(words\)\) return;/);
  assert.match(page, /name: 'Update from GitHub \(recommended\)'/);
  assert.match(page, /const gitOff = !git \|\| git\.error \|\| !git\.newer;/);
  assert.match(page, /name: 'Update from this network', icon: PULL_NET_ICON, version: `TOMLIN \$\{pc\.pull\.version\}, the same as "\$\{pc\.name\}"`/);
  assert.match(page, /not checked against the release signature/);
  assert.match(page, /await api\('\/api\/install\/git-get', \{ version \}\);/);
  assert.match(read('src/jobrun/linking.ts'), /\{ version: h\.version, mine: d\.version, choose:/);
});
