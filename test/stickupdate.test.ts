// Updates for Bootable USB sticks (src/stickupdate.ts, plan step 7): the release-signed stick file list, a stick taking
// an update from its admin PC into its persistent part, what it refuses, the admin PC's checks, and the start script's
// choice of copy with its fall back to the minted one (tools/usbnode/pick.sh).
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import * as stickupdate from '../src/stickupdate.ts';
import * as update from '../src/update.ts';
import { publicOf } from '../src/release.ts';
import type { Wire } from '../src/carry.ts';

const made: string[] = [];
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'sm-stick-'));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
const put = (root: string, rel: string, text: string) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};
const pem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const pub = publicOf(pem);
const otherPem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

/** A copy of the app as a release holds it (with the Windows parts a stick never takes), or as a stick runs it. */
function aCopy(root: string, version: string, o: { stick?: boolean; extra?: Record<string, string> } = {}) {
  const files: Record<string, string> = {
    'package.json': JSON.stringify({ name: 'tomlin', version }),
    'src/server.ts': `// server ${version}\n`,
    'src/carry.ts': '// the same in both\n',
    'public/app.js': '// page\n',
    'tools/usbnode/start.sh': '#!/bin/sh\n',
    'node_modules/sharp/index.js': 'x'.repeat(3000),
    ...(o.stick
      ? { 'node_modules/@img/sharp-linux-x64/lib/sharp.node': 'linux build', 'runtime/llama-cpu/llama-server': 'runner' }
      : { 'node_modules/@img/sharp-win32-x64/lib/sharp.node': 'windows build', 'Start TOMLIN.cmd': '@echo off\r\n', 'runtime/node/node.exe': 'exe' }),
    ...o.extra,
  };
  for (const [rel, text] of Object.entries(files)) put(root, rel, text);
  return root;
}

test('the stick list is what Mint copies: no Windows builds, no runners, no launchers', async () => {
  const root = aCopy(join(tmp(), 'tomlin-2.2.5'), '2.2.5');
  const paths = (await stickupdate.stickFiles(root)).map(f => f.path);
  // In APP_PARTS order (src, public, tools, registry, node_modules, package.json…), each folder sorted.
  assert.deepEqual(paths, ['src/carry.ts', 'src/server.ts', 'public/app.js', 'tools/usbnode/start.sh', 'node_modules/sharp/index.js', 'package.json']);
});

test('a signed list checks out with its key only, for its version, and not once a file or size in it is changed', async () => {
  const root = aCopy(join(tmp(), 'tomlin-2.2.5'), '2.2.5');
  const list = stickupdate.signStickList(pem, '2.2.5', await stickupdate.stickFiles(root));
  const ok = stickupdate.checkStickList(JSON.parse(JSON.stringify(list)), '2.2.5', pub);
  assert.equal(typeof ok, 'object');
  assert.match(stickupdate.checkStickList(list, '2.2.6', pub) as string, /for TOMLIN 2\.2\.5, not 2\.2\.6/);
  assert.match(stickupdate.checkStickList(stickupdate.signStickList(otherPem, '2.2.5', list.files), '2.2.5', pub) as string, /not signed with the TOMLIN release key/);
  const bigger = { ...list, files: list.files.map((f, k) => (k ? f : { ...f, bytes: f.bytes + 1 })) };
  assert.match(stickupdate.checkStickList(bigger, '2.2.5', pub) as string, /not signed/);
  const added = { ...list, files: [...list.files, { path: 'src/evil.ts', bytes: 1, sha: 'a'.repeat(64) }] };
  assert.match(stickupdate.checkStickList(added, '2.2.5', pub) as string, /not signed/);
  // Paths outside a stick's app files are refused before the signature is even read.
  for (const path of ['../x', 'runtime/llama-cpu/llama-server', 'Start TOMLIN.cmd', 'node_modules/@img/sharp-win32-x64/a.node', 'data/settings.json']) {
    const bad = { ...list, files: [...list.files, { path, bytes: 1, sha: 'a'.repeat(64) }] };
    assert.match(stickupdate.checkStickList(bad, '2.2.5', pub) as string, /not a stick's app file/, path);
  }
  assert.match(stickupdate.checkStickList(null, '2.2.5', pub) as string, /without the signed list/);
  assert.match(stickupdate.checkStickList({ ...list, files: list.files.filter(f => f.path !== 'src/server.ts') }, '2.2.5', pub) as string, /no src\/server\.ts/);
});

test('the admin PC sends only a signed release whose files are still as signed', async () => {
  const root = aCopy(join(tmp(), 'tomlin-2.2.5'), '2.2.5');
  const own = () => update.appFiles(root);
  assert.match(await stickupdate.ownStickList(root, '2.2.5', own) as string, /not a signed release/);
  // The real key is not here: a list signed with another key is not this release's.
  writeFileSync(join(root, stickupdate.STICK_FILES), JSON.stringify(stickupdate.signStickList(pem, '2.2.5', await stickupdate.stickFiles(root))));
  assert.match(await stickupdate.ownStickList(root, '2.2.5', own) as string, /cannot be used: the list of files was not signed/);
});

/** A stick running 2.2.4 from its minted copy, with its persistent part's apps folder, and a wire to its doors. */
function aStick(o: { key?: string; busy?: () => string | null } = {}) {
  const base = tmp();
  const root = aCopy(join(base, 'opt', 'app'), '2.2.4', { stick: true });
  const apps = join(base, 'state', 'apps');
  const done: { dir: string; version: string }[] = [];
  const handle = update.updateSide({
    root,
    version: '2.2.4',
    build: () => 'f'.repeat(16),
    allowed: () => true,
    pcName: () => 'USB node',
    restarts: true,
    busy: o.busy ?? (() => null),
    freeBytes: async () => Infinity,
    pinCheck: async (_pin, who) => (who === 'admin' ? { ok: true as const } : { status: 403, error: 'takes updates only from the admin PC it was minted for' }),
    stick: {
      parent: apps,
      keepOwn: stickupdate.STICK_KEEP_OWN,
      list: b => {
        const l = stickupdate.checkStickList(b.signed, String(b.version ?? ''), o.key ?? pub);
        return typeof l === 'string' ? l : l.files;
      },
    },
    done: async (dir, version) => void done.push({ dir, version }),
  });
  const wire = (who = 'admin'): Wire => ({
    ask: async (p, b) => {
      const a = await handle(p, b, { key: who, name: 'Admin PC' });
      if (a.status !== 200) throw new Error(String(a.json.error));
      return a.json;
    },
    getPiece: async () => Buffer.alloc(0),
    putPiece: async (p, b, piece) => {
      const a = await handle(p, b, { key: who, name: 'Admin PC' }, piece);
      if (a.status !== 200) throw new Error(String(a.json.error));
      return a.json;
    },
  });
  return { root, apps, done, wire };
}

async function aRelease() {
  const root = aCopy(join(tmp(), 'tomlin-2.2.5'), '2.2.5', { extra: { 'src/new-part.ts': '// new in 2.2.5\n' } });
  return { root, list: stickupdate.signStickList(pem, '2.2.5', await stickupdate.stickFiles(root)) };
}
const send = (w: Wire, root: string, list: stickupdate.StickList, signed: unknown = list) =>
  update.pushUpdate(w, { version: '2.2.5', root, files: list.files, signed, progress: () => undefined, signal: new AbortController().signal });

test('a stick takes a signed update from its admin into its persistent part, keeping its Linux builds and its minted copy', async () => {
  const stick = aStick();
  const rel = await aRelease();
  const folder = await send(stick.wire(), rel.root, rel.list);
  assert.equal(folder, 'tomlin-2.2.5');
  const dir = join(stick.apps, 'tomlin-2.2.5');
  assert.deepEqual(stick.done, [{ dir, version: '2.2.5' }]);
  assert.equal(readFileSync(join(dir, 'src', 'new-part.ts'), 'utf8'), '// new in 2.2.5\n');
  assert.equal(readFileSync(join(dir, 'src', 'server.ts'), 'utf8'), '// server 2.2.5\n');
  // The Linux picture tools the release does not carry come from the stick's own copy; nothing of Windows comes.
  assert.equal(readFileSync(join(dir, 'node_modules', '@img', 'sharp-linux-x64', 'lib', 'sharp.node'), 'utf8'), 'linux build');
  for (const p of ['Start TOMLIN.cmd', 'node_modules/@img/sharp-win32-x64', 'runtime']) assert.equal(existsSync(join(dir, ...p.split('/'))), false, p);
  // The minted copy is untouched, for going back.
  assert.equal(readFileSync(join(stick.root, 'src', 'server.ts'), 'utf8'), '// server 2.2.4\n');
});

test('a stick refuses an unsigned list, one signed with another key, another PC than its admin, and a file not as signed', async () => {
  const rel = await aRelease();
  const unsigned = aStick();
  await assert.rejects(send(unsigned.wire(), rel.root, rel.list, null), /without the signed list/);
  const otherKey = aStick({ key: publicOf(otherPem) });
  await assert.rejects(send(otherKey.wire(), rel.root, rel.list), /not signed with the TOMLIN release key/);
  const stranger = aStick();
  await assert.rejects(send(stranger.wire('someone-else'), rel.root, rel.list), /only from the admin PC/);
  // The admin's folder changed after the list was signed: the stick throws that file away.
  const changed = aStick();
  writeFileSync(join(rel.root, 'src', 'new-part.ts'), '// changed after signing\n');
  await assert.rejects(send(changed.wire(), rel.root, rel.list), /did not arrive as it was sent|more came than the file holds/);
  for (const s of [unsigned, otherKey, stranger, changed]) {
    assert.deepEqual(s.done, []);
    assert.ok(!existsSync(join(s.apps, 'tomlin-2.2.5')));
  }
});

test('Update for a stick: one minted before 2.2.5 is told to mint once; a newer one needs no tick and no PIN', () => {
  const pc = { name: 'USB node', ok: true, version: '2.2.4', away: null, restarts: false, allowUpdate: false, usb: true };
  assert.match(update.updateWhy({ ...pc, can: ['update', 'update-pin'] }, '2.2.5')!, /mint the stick again once with this version/);
  assert.equal(update.updateWhy({ ...pc, can: ['update', stickupdate.CAN] }, '2.2.5'), '');
  assert.match(update.updateWhy({ ...pc, away: '2026-11-30T10:00:00Z', can: [stickupdate.CAN] }, '2.2.5')!, /being used by its owner/);
  assert.equal(update.updateWhy({ ...pc, version: '2.2.5', can: [stickupdate.CAN] }, '2.2.5'), null);
});

test('a release carries stick-files.json to every PC; an older PC that refuses the name is sent the copy without it', () => {
  assert.equal(update.safeAppPath(stickupdate.STICK_FILES), stickupdate.STICK_FILES);
  assert.ok(update.NEWER_FILES.includes(stickupdate.STICK_FILES));
});

test('a copy that started is the one started from now on, and the other copies are removed', () => {
  const apps = tmp();
  for (const n of ['tomlin-2.2.5', 'tomlin-2.2.6', 'set-aside-tomlin-2.2.7-1']) put(apps, `${n}/package.json`, '{}');
  writeFileSync(join(apps, 'trying'), 'tomlin-2.2.6\n');
  assert.match(stickupdate.confirmCopy(apps, 'tomlin-2.2.6'), /tomlin-2\.2\.6 started.*removed: /);
  assert.equal(readFileSync(join(apps, 'good'), 'utf8'), 'tomlin-2.2.6\n');
  assert.deepEqual(readdirSync(apps).sort(), ['good', 'tomlin-2.2.6']);
  assert.equal(stickupdate.confirmCopy(apps, '../etc'), '');
});

// ---- tools/usbnode/pick.sh, where a shell is found (Git's sh on Windows) ----
const PICK = resolve(import.meta.dirname, '..', 'tools', 'usbnode', 'pick.sh');
const sh = ['sh', 'C:\\Program Files\\Git\\bin\\sh.exe', 'C:\\Program Files\\Git\\usr\\bin\\sh.exe'].find(s => spawnSync(s, ['-c', 'exit 0']).status === 0);
const pick = (apps: string) => {
  const r = spawnSync(sh!, [PICK.replace(/\\/g, '/'), apps.replace(/\\/g, '/')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
const whole = (apps: string, n: string) => {
  put(apps, `${n}/package.json`, '{}');
  put(apps, `${n}/src/server.ts`, '');
};

test('pick.sh: the minted copy with nothing sent; a copy just sent on trial; the good one after; back when one never started', { skip: !sh && 'no sh on this PC' }, () => {
  const apps = tmp();
  assert.equal(pick(apps), '');
  assert.equal(pick(join(apps, 'not-there')), '');
  whole(apps, 'tomlin-2.2.5');
  writeFileSync(join(apps, 'next'), 'tomlin-2.2.5\n');
  assert.equal(pick(apps), 'tomlin-2.2.5');
  assert.equal(readFileSync(join(apps, 'trying'), 'utf8').trim(), 'tomlin-2.2.5');
  assert.equal(existsSync(join(apps, 'next')), false);
  // It started (TOMLIN said so): started again at the next start.
  stickupdate.confirmCopy(apps, 'tomlin-2.2.5');
  assert.equal(pick(apps), 'tomlin-2.2.5');
  stickupdate.confirmCopy(apps, 'tomlin-2.2.5');
  // A newer copy is sent and never says it started: set aside, and the good one before it starts.
  whole(apps, 'tomlin-2.2.6');
  writeFileSync(join(apps, 'next'), 'tomlin-2.2.6\n');
  assert.equal(pick(apps), 'tomlin-2.2.6');
  assert.equal(pick(apps), 'tomlin-2.2.5');
  assert.ok(readdirSync(apps).some(n => n.startsWith('set-aside-tomlin-2.2.6-')));
  assert.equal(existsSync(join(apps, 'tomlin-2.2.6')), false);
  // The good one itself fails to start: back to the minted copy.
  assert.equal(pick(apps), '');
  assert.equal(existsSync(join(apps, 'good')), false);
});

test('pick.sh never starts a name that leaves its folder or a copy that is not whole', { skip: !sh && 'no sh on this PC' }, () => {
  const apps = tmp();
  put(apps, 'tomlin-2.2.5/package.json', '{}');
  for (const n of ['../tomlin-2.2.5', 'tomlin-2.2.5/../x', 'evil', 'tomlin-2.2.5']) {
    writeFileSync(join(apps, 'next'), `${n}\n`);
    assert.equal(pick(apps), '', n);
  }
  assert.match(readFileSync(join(apps, 'log'), 'utf8'), /not a whole copy/);
});
