// Audit of folder locations, moves and backups (29 Nov 2026). Each test is one fault and fails until it is fixed; P1 and
// P2 ones are todo until then. Everything is made inside one temp folder; the test server listens on 127.0.0.1:8852.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { testEnv } from './env.ts';
import * as keep from '../src/keep.ts';
import { writeZip } from '../src/zip.ts';
import { ModelsHome, moveModels } from '../src/modelhome.ts';
import { sweepOldParts } from '../src/diskcare.ts';

const BASE = join(tmpdir(), 'tomlin-audit-1129', 'folders', 't');
mkdirSync(BASE, { recursive: true });
const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const PORT = 8852;
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const put = (file: string, v: unknown) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, typeof v === 'string' || Buffer.isBuffer(v) ? v : JSON.stringify(v)); };
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const scratch = (name: string) => mkdtempSync(join(BASE, `${name}-`));
const homeIn = (dir: string) => { mkdirSync(join(dir, 'data'), { recursive: true }); return keep.resolveHome({ TOMLIN_HOME: dir }); };

// ---- The test server: one at a time, each with its own home ----
let child: ChildProcess | null = null;
async function start(home: string): Promise<void> {
  await stop();
  child = spawn(process.execPath, ['src/server.ts'], { cwd: ROOT, stdio: 'ignore', windowsHide: true, env: testEnv({ TOMLIN_HOME: home, TOMLIN_PORT: String(PORT), TOMLIN_NO_TOAST: '1', TOMLIN_MODELS_FILE: join(home, 'other-models.txt') }) });
  for (let i = 0; i < 120; i++) {
    const ok = await fetch(`http://127.0.0.1:${PORT}/api/keep`).then(r => r.ok, () => false);
    if (ok) return;
    await wait(250);
  }
  throw new Error('the test server did not start');
}
async function stop(): Promise<void> {
  const c = child;
  child = null;
  if (!c || c.exitCode !== null) return;
  const gone = new Promise(r => c.once('exit', r));
  c.kill();
  await gone;
}
after(stop);
before(async () => {
  const busy = await fetch(`http://127.0.0.1:${PORT}/`).then(() => true, () => false);
  assert.equal(busy, false, `port ${PORT} must be free for this file`);
});
const post = async (path: string, body: unknown) => {
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, any> };
};
const get = async (path: string) => {
  const r = await fetch(`http://127.0.0.1:${PORT}${path}`);
  return { status: r.status, body: (await r.json().catch(() => ({}))) as Record<string, any> };
};

// ---- Backups and restore (src/keep.ts) ----

test('FL-01: putting an older backup back does not bring back a guest that was removed, sharing that was switched off, or an old USB admin key', { todo: 'P1' }, async () => {
  const h = homeIn(scratch('fl01'));
  put(join(h.data, 'settings.json'), {});
  put(join(h.data, 'version.json'), { data: 1, app: '2.2.2' });
  put(join(h.data, 'share.json'), { on: true, code: 'then', paired: [{ name: 'Guest laptop', hash: 'h1', role: 'guest' }], passes: [{ id: 'p1' }] });
  put(join(h.data, 'usb.json'), { key: 'then' });
  const name = await keep.backup(h, 'by hand');
  // Since that backup: the guest was removed, sharing was switched off, the USB admin key was made again.
  put(join(h.data, 'share.json'), { on: false, code: 'now', paired: [], passes: [] });
  put(join(h.data, 'usb.json'), { key: 'now' });
  const note = await keep.restore(h, name, '2.2.2');
  assert.match(note, /^Restored/);
  const share = json(join(h.data, 'share.json'));
  const told = /link|guest|sharing/i.test(note.replace(/app lock[^.]*\./i, ''));
  assert.ok((share.on === false && share.paired.length === 0) || told, 'the removed guest is linked again and sharing is on again, and the note does not say so');
  assert.equal(json(join(h.data, 'usb.json')).key, 'now', 'the USB admin key replaced since came back');
});

test('FL-07: with backups of much the same size, the weekly and quarterly ones the page promises are still there after the next backup', { todo: 'P1' }, async () => {
  const h = homeIn(scratch('fl07'));
  put(join(h.data, 'settings.json'), { a: 1 });
  const first = await keep.backup(h, 'by hand');
  const bytes = readFileSync(join(h.backups, first));
  const day = (ago: number) => { const d = new Date(Date.now() - ago * 86_400_000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} 101500 by hand.zip`; };
  // One a day for the last 6 days, one 2 weeks ago, one 3 weeks ago: all of them kept by age (keptByAge).
  const older = [1, 2, 3, 4, 5, 6, 14, 21].map(day);
  for (const n of older) writeFileSync(join(h.backups, n), bytes);
  assert.ok(older.every(n => keep.keptByAge([...older.map(name => ({ name, at: 0, bytes: bytes.length }))]).has(n)), 'the age rule keeps them all');
  await wait(1100);
  await keep.backup(h, 'by hand');
  const left = readdirSync(h.backups).filter(n => n.endsWith('.zip'));
  assert.ok(left.includes(day(21)), `the backup from 3 weeks ago went; ${left.length} are left of ${older.length + 2}`);
});

test('FL-08: backups dated ahead (made while the clock ran fast) do not push every real backup but one out', { todo: 'P2' }, async () => {
  const h = homeIn(scratch('fl08'));
  put(join(h.data, 'settings.json'), { a: 1 });
  const first = await keep.backup(h, 'real 0');
  const bytes = readFileSync(join(h.backups, first));
  const year = new Date().getFullYear() + 1;
  for (const d of ['01', '02', '03', '04', '05']) writeFileSync(join(h.backups, `${year}-12-${d} 101500 by hand.zip`), bytes);
  await wait(1100);
  await keep.backup(h, 'real 1');
  await wait(1100);
  await keep.backup(h, 'real 2');
  const real = readdirSync(h.backups).filter(n => / real \d\.zip$/.test(n));
  assert.ok(real.length >= 2, `only ${real.length} of the 3 backups made today is left`);
});

test('FL-09: a backup whose data is of a newer shape than this version knows is refused, not put back and then refused at every start', { todo: 'P2' }, async () => {
  const h = homeIn(scratch('fl09'));
  put(join(h.data, 'settings.json'), {});
  put(join(h.data, 'version.json'), { data: keep.DATA_VERSION, app: '2.2.2' });
  mkdirSync(h.backups, { recursive: true });
  await writeZip(join(h.backups, '2026-01-01 000000 newer.zip'), [{ name: 'settings.json', data: Buffer.from('{}') }, { name: 'version.json', data: Buffer.from(JSON.stringify({ data: keep.DATA_VERSION + 1, app: '9.0.0' })) }]);
  await keep.restore(h, '2026-01-01 000000 newer.zip', '2.2.2');
  const ready = await keep.prepare(h, join(BASE, 'no-app-here'), '2.2.2', undefined, { bring: 'never' });
  assert.notEqual(ready.state, 'too-new', 'after that restore TOMLIN refuses to start');
});

// ---- Moving models (src/modelhome.ts) ----

test('FL-04: Move with the new folder inside the old one moves each model once, not a level deeper at every press', { todo: 'P1' }, async () => {
  const usual = join(scratch('fl04'), 'models');
  const to = join(usual, 'chat', 'new');
  put(join(usual, 'chat', 'tiny-a.gguf'), Buffer.alloc(3000, 1));
  await moveModels([usual], to);
  assert.ok(existsSync(join(to, 'chat', 'tiny-a.gguf')), 'the first move puts it in the new folder');
  const again = await moveModels([usual], to);
  assert.equal(again.moved, 0, 'the second press moved it again');
  assert.ok(existsSync(join(to, 'chat', 'tiny-a.gguf')), 'the model is no longer where the new folder keeps its chat models');
});

test('FL-05: Move does not empty a folder a junction in the models folder leads to', { todo: 'P1' }, async () => {
  const base = scratch('fl05');
  const usual = join(base, 'models');
  const theirs = join(base, 'another program');
  put(join(usual, 'chat', 'mine.gguf'), Buffer.alloc(100, 1));
  put(join(theirs, 'their-model.gguf'), Buffer.alloc(200, 2));
  put(join(theirs, 'their notes.txt'), 'not a model');
  symlinkSync(theirs, join(usual, 'chat', 'shared'), 'junction');
  await moveModels([usual], join(base, 'new'));
  assert.deepEqual(readdirSync(theirs).sort(), ['their notes.txt', 'their-model.gguf'], 'the other program\'s files were moved out of its folder');
});

test('FL-16: a models-home.txt saved by Notepad as Unicode (UTF-16) still names the chosen folder', { todo: 'P2' }, () => {
  const base = scratch('fl16');
  const chosen = join(base, 'chosen');
  mkdirSync(chosen);
  writeFileSync(join(base, 'models-home.txt'), Buffer.from(`﻿${chosen}\r\n`, 'utf16le'));
  const h = new ModelsHome(join(base, 'models-home.txt'), join(base, 'models'));
  assert.equal(h.dir(), chosen);
  assert.equal(h.missing(), null);
});

// ---- Tidy-up (src/diskcare.ts) ----

test('FL-12: the hourly sweep leaves a person\'s own unfinished file in a folder that only sits beside TOMLIN\'s', { todo: 'P2' }, async () => {
  const base = scratch('fl12');
  const kept = join(base, 'my backups');
  const mine = join(kept, 'Tax 2025', 'accounts.zip.part');
  put(mine, 'mine');
  const old = Date.now() / 1000 - 9 * 86_400;
  utimesSync(mine, old, old);
  await sweepOldParts({ models: () => [], keptRoot: kept, runtimes: { downloadsDir: join(base, 'none'), downloadNames: () => [] } });
  assert.ok(existsSync(mine), 'a file in a sub-folder no linked PC made was deleted');
});

// ---- The routes, on a real server ----

test('FL-02 FL-13: a chosen workspace folder that is gone is said, not made again empty; and a backup says the workspace kept elsewhere is not in it', { todo: 'P1', timeout: 120_000 }, async () => {
  const base = scratch('fl02');
  await start(join(base, 'home'));
  const ws = join(base, 'usb', 'Work');
  mkdirSync(join(base, 'usb'));
  assert.equal((await post('/api/files/folder', { path: ws })).status, 200);
  assert.equal((await post('/api/files/save', { path: 'novel/chapter-1.md', text: 'my chapter' })).status, 200);
  const made = await post('/api/keep', { do: 'backup' });
  const faults: string[] = [];
  if (!/workspace|Files folder|projects/i.test(String(made.body.said))) faults.push(`the backup's words do not say the workspace is left out: ${made.body.said}`);
  // The drive it was on came back under another letter: the folder is not there.
  renameSync(join(base, 'usb'), join(base, 'usb-unplugged'));
  mkdirSync(join(base, 'usb'));
  const list = await get('/api/files');
  if (existsSync(ws)) faults.push('the missing workspace folder was made again, empty');
  if (list.status === 200 && Array.isArray(list.body.files) && !list.body.missing && !list.body.error) faults.push('the list reads as an empty workspace, with no word that the folder is missing');
  await stop();
  assert.deepEqual(faults, []);
});

test('FL-03: a workspace on a drive that is not there is said by name, not as "something went wrong"', { todo: 'P1', timeout: 120_000 }, async () => {
  const letter = 'QRSTUVWXYZ'.split('').find(l => !existsSync(`${l}:${String.fromCharCode(92)}`));
  assert.ok(letter, 'a drive letter this PC does not have');
  const home = join(scratch('fl03'), 'home');
  put(join(home, 'data', 'settings.json'), { workspace: `${letter}:${String.fromCharCode(92)}Work` });
  await start(home);
  const list = await get('/api/files');
  const note = await get('/api/keep');
  await stop();
  const said = `${list.body.error ?? ''} ${list.body.missing ?? ''} ${note.body.note ?? ''}`;
  assert.ok(said.includes(`${letter}:`), `nothing names the missing folder; Files answered ${list.status}: ${list.body.error ?? '(a list)'}`);
});

test('FL-06 FL-04b FL-10 FL-11 FL-14: choosing folders', { todo: 'P1', timeout: 120_000 }, async () => {
  const base = scratch('fl06');
  const home = join(base, 'home');
  await start(home);
  const faults: string[] = [];
  // FL-06: a folder of the person's own, with their own sub-folders, chosen for other PCs' backups.
  const mine = join(base, 'mine');
  put(join(mine, 'Holiday photos', 'a.txt'), 'x');
  put(join(mine, 'Tax 2025', 'b.txt'), 'x');
  const chose = await post('/api/backups/where', { dir: mine });
  if (chose.status === 200 && chose.body.kept) faults.push(`FL-06: ${chose.body.kept} of the person's own folders are counted as linked PCs' backups`);
  const back = await post('/api/backups/where', { dir: null });
  if (back.status !== 200) faults.push(`FL-06: the usual folder cannot be chosen again: ${back.body.error}`);
  // FL-04b: a models folder inside the models folder in use.
  const inside = await post('/api/models/where', { dir: join(home, 'models', 'chat', 'new') });
  if (inside.status === 200) faults.push('FL-04b: a models folder inside the models folder was taken');
  await post('/api/models/where', { dir: null });
  // FL-10: Windows' device names and a name ending in a dot.
  const odd = join(base, 'odd');
  for (const n of ['aux', 'trailing dot.']) {
    const r = await post('/api/models/where', { dir: `${odd}${String.fromCharCode(92)}${n}${String.fromCharCode(92)}models` });
    if (r.status === 200) faults.push(`FL-10: a models folder under "${n}" was taken and made`);
    await post('/api/models/where', { dir: null });
  }
  // FL-14: a folder given as a list.
  const listed = await post('/api/models/where', { dir: [join(base, 'as-a-list')] });
  if (listed.status === 200) faults.push('FL-14: a folder sent as a list was taken');
  await post('/api/models/where', { dir: null });
  // FL-11: Delete on a model in another program's connected folder.
  const other = join(base, 'another program');
  put(join(other, 'their-model-Q4_K_M.gguf'), Buffer.alloc(4096, 3));
  await post('/api/models/folder', { dir: other });
  const del = await post('/api/models/delete', { kind: 'chat', id: '*/their-model-Q4_K_M.gguf' });
  if (del.status === 200 || !existsSync(join(other, 'their-model-Q4_K_M.gguf'))) faults.push('FL-11: a model in another program\'s folder was deleted from it');
  await stop();
  // The odd folders go by their long names (Explorer cannot remove them).
  rmSync(`${String.fromCharCode(92).repeat(2)}?${String.fromCharCode(92)}${odd}`, { recursive: true, force: true });
  assert.deepEqual(faults, []);
});
