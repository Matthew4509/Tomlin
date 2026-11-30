// Audit of the remote link to TOMLIN OS (29 Nov 2026): src/remotelink.ts, src/remoterun.ts, src/server/remote.ts,
// public/remote.js. The web server is taken as hostile: it lies, sends copies, floods, and answers slowly or never.
// Every fault has a test that failed when found and passes once fixed. R-01 to R-05, R-07 and R-08 are fixed and run
// as plain tests; the P2 ones still open are todo. The K tests are rules that held.
// Stand-ins run on 127.0.0.1 only: 8821 the hostile web server, 8823 where a redirect points, 8822 a copy of TOMLIN,
// 8829 nothing (where the copy looks for releases). AUDIT_SLOW=1 also runs the 40-second test.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { webcrypto } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { testEnv } from './env.ts';
import * as rl from '../src/remotelink.ts';
import { RemoteRunner, type RemoteDeps } from '../src/remoterun.ts';
import { readData, writeAtomic } from '../src/atomic.ts';

const TOP = join(tmpdir(), 'tomlin-audit-1129', 'remote', 'test-run');
rmSync(TOP, { recursive: true, force: true });
mkdirSync(TOP, { recursive: true });
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (what: () => boolean | Promise<boolean>, ms = 6000): Promise<void> => {
  for (let i = 0; i < ms / 5; i++) {
    if (await what()) return;
    await wait(5);
  }
  throw new Error('waited too long');
};
const key = () => rl.b64url(webcrypto.getRandomValues(new Uint8Array(32)));

interface Kept { version: 1; on: boolean; id: string; link: rl.RemoteLink | null; guard: string; pin: unknown; pinFails: number; pinLocked: boolean }
const linkedState = (address = 'https://os.invalid/'): Kept => ({
  version: 1, on: true, id: 'audit-pc-0001',
  link: { address, webName: 'Stand-in', toHome: key(), toWeb: key(), token: key(), made: new Date().toISOString() },
  guard: 'none', pin: null, pinFails: 0, pinLocked: false,
});

type Say = { status: number; json?: unknown; text?: string };
type Web = (op: string, b: Record<string, unknown>, signal: AbortSignal | null) => Say | Promise<Say>;

/** A home PC already linked, with the web server played by `web` (in this process; nothing is sent anywhere). */
function rig(web: Web, o: { state?: Kept; secondMs?: number; local?: RemoteDeps['local'] } = {}) {
  const disk: { state: unknown } = { state: o.state ?? linkedState() };
  const calls: string[] = [];
  const parts = new Map<string, { n: number; box: string; done: boolean }[]>();
  const faults: string[] = [];
  const deps: RemoteDeps = {
    read: async () => structuredClone(disk.state),
    write: async s => void (disk.state = structuredClone(s)),
    fetch: async (url, init) => {
      const op = new URL(url).searchParams.get('op') ?? '';
      const b = JSON.parse(String(init.body)) as Record<string, unknown>;
      calls.push(op);
      if (op === 'answer') {
        const list = parts.get(String(b.id)) ?? [];
        list.push({ n: Number(b.n), box: String(b.box), done: b.done === true });
        parts.set(String(b.id), list);
      }
      const s = await web(op, b, (init.signal as AbortSignal | undefined) ?? null);
      return new Response(s.text ?? JSON.stringify(s.json ?? {}), { status: s.status, headers: { 'content-type': s.text === undefined ? 'application/json' : 'text/html' } });
    },
    local: o.local ?? (async path => new Response(JSON.stringify(path === '/v1/models' ? { object: 'list', data: [] } : { error: { message: 'not connected' } }), { status: path === '/v1/models' ? 200 : 409 })),
    name: () => 'Study PC', version: '9.9.9', secondMs: o.secondMs ?? 5,
    fault: (where, e) => void faults.push(`${where}: ${(e as Error)?.message}`),
  };
  const runner = new RemoteRunner(deps);
  const state = () => disk.state as Kept;
  const keys = () => rl.keysOfLink((o.state ?? (disk.state as Kept)).link!);
  const count = (op: string) => calls.filter(c => c === op).length;
  return { disk, runner, calls, parts, faults, state, keys, count, deps };
}

/** A web server that hands out what is in `queue` and takes answers. */
function mailbox() {
  const queue: unknown[] = [];
  const web: Web = op => (op === 'poll' ? { status: 200, json: { requests: queue.splice(0), next: 1 } } : { status: 200, json: { ok: true } });
  return { queue, web };
}

async function answerOf(r: ReturnType<typeof rig>, keys: rl.RemoteKeys, id: string): Promise<{ event: string; data: Record<string, unknown> }> {
  await until(() => !!r.parts.get(id)?.some(p => p.done));
  const last = r.parts.get(id)!.find(p => p.done)!;
  const opened = await rl.openAnswerPart(keys, id, last.n, last.box);
  assert.ok(opened, 'the answer opens');
  return opened;
}

const todo2 = { todo: 'P2' };

// ---- Faults ----

test('R-01: a server that says next 0 and hands out junk is not asked in a tight loop', async () => {
  // One real second per "second": two or three polls in half a second at most.
  const r = rig(op => (op === 'poll' ? { status: 200, json: { requests: [{ id: 'aaaaaaaaaaaaaaaa', box: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }], next: 0 } } : { status: 200, json: {} }), { secondMs: 1000 });
  await r.runner.start();
  await wait(500);
  r.runner.stop();
  assert.ok(r.count('poll') <= 3, `${r.count('poll')} polls in half a second`);
});

test('R-02: copies of one old request are answered once, not once each', async () => {
  const state = linkedState();
  const old = await rl.sealRequest(rl.keysOfLink(state.link!), 'hello', {}, Date.now() - 3_600_000);
  // The plain function first: the second copy is a copy.
  const seen = new rl.SeenRequests();
  const first = await rl.openRequest(rl.keysOfLink(state.link!), old, seen);
  const second = await rl.openRequest(rl.keysOfLink(state.link!), old, seen);
  let polls = 0;
  const r = rig(op => (op === 'poll' ? { status: 200, json: { requests: polls++ ? [] : Array.from({ length: 20 }, () => old), next: 1 } } : { status: 200, json: {} }), { state });
  await r.runner.start();
  await until(() => polls >= 4);
  await wait(100);
  r.runner.stop();
  assert.ok('error' in first && first.id, 'the first copy is told its clock is wrong');
  assert.ok(r.count('answer') <= 1, `${r.count('answer')} answers were sent for 20 copies of one old request`);
  assert.equal((second as { id: string | null }).id, null, 'the second copy of an old request is dropped, not answered again');
});

test('R-03: next 0 with copies of an old request, and answers the server never takes: the calls waiting stay few', async () => {
  const state = linkedState();
  const old = await rl.sealRequest(rl.keysOfLink(state.link!), 'hello', {}, Date.now() - 3_600_000);
  const held: ((s: Say) => void)[] = [];
  const r = rig(op => (op === 'poll' ? { status: 200, json: { requests: Array.from({ length: 20 }, () => old), next: 0 } } : new Promise<Say>(ok => held.push(ok))), { state, secondMs: 1000 });
  await r.runner.start();
  await wait(1000);
  r.runner.stop();
  const waiting = held.length;
  // Let every held call go (401: nothing is tried again), so the test ends.
  for (let i = 0; i < 50; i++) {
    for (const ok of held.splice(0)) ok({ status: 401, json: {} });
    await wait(20);
  }
  assert.ok(waiting <= 40, `${waiting} answer calls were waiting on the server after one second (${r.count('poll')} polls)`);
});

test('R-04: a 401 that is a web host\'s own page, not TOMLIN OS\'s refusal, does not delete the link and its PIN', async () => {
  const r = rig(() => ({ status: 401, text: '<html><head><title>401 Authorization Required</title></head><body>This folder is protected.</body></html>' }));
  await r.runner.start();
  await until(() => r.count('poll') >= 1);
  await wait(100);
  r.runner.stop();
  assert.ok(r.state().link, 'the keys were deleted because a web page answered 401');
});

test('R-05: a 200 that is a web page, not TOMLIN OS\'s answer, is not shown as Connected', async () => {
  const r = rig(() => ({ status: 200, text: '<html><body>This domain is parked.</body></html>' }));
  await r.runner.start();
  await until(() => r.count('poll') >= 2);
  const v = await r.runner.view();
  r.runner.stop();
  assert.notEqual(v.phase, 'connected', `the page says "${v.said}" and last answered ${v.lastOk}`);
});

test('R-06: a wrong try sent again after TOMLIN restarts is not counted a second time', todo2, async () => {
  const box = mailbox();
  const state = linkedState();
  const a = rig(box.web, { state });
  await a.runner.setGuard('pin', '482915');
  await a.runner.start();
  const wrong = await rl.sealRequest(rl.keysOfLink(state.link!), 'unlock', { pin: '111222' });
  box.queue.push(wrong);
  await until(() => a.state().pinFails === 1);
  a.runner.stop();
  // TOMLIN starts again (the same file), and the server hands out its copy of that request.
  const b = rig(box.web, { state: a.state() });
  await b.runner.start();
  box.queue.push(wrong);
  await until(() => b.count('poll') >= 3);
  await wait(400);
  b.runner.stop();
  assert.equal(b.state().pinFails, 1, 'a copy of a request answered before the restart was taken as new');
});

test('R-07: Remove link deletes the keys from the file before it waits for TOMLIN OS', async () => {
  let letGo: (s: Say) => void = () => undefined;
  const r = rig(op => (op === 'bye' ? new Promise<Say>(ok => (letGo = ok)) : { status: 200, json: { requests: [], next: 1 } }));
  await r.runner.start();
  await until(() => r.count('poll') >= 1);
  const removing = r.runner.remove();
  await until(() => r.count('bye') === 1);
  await wait(300);
  const stillThere = !!r.state().link;
  letGo({ status: 200, json: { ok: true } });
  await removing;
  assert.equal(r.state().link, null);
  assert.equal(stillThere, false, 'while TOMLIN OS was slow to answer, the keys were still in the file (closing TOMLIN then keeps the link)');
});

test('R-08: putting an old backup back keeps what remote connection requires, and a pause from wrong tries, as they are now', async () => {
  const keep = await import('../src/keep.ts');
  const home = join(TOP, 'keep-home');
  const h = { home, data: join(home, 'data'), models: join(home, 'models'), runtime: join(home, 'runtime'), backups: join(home, 'backups'), modelsFile: join(home, 'models-folder.txt') };
  mkdirSync(h.data, { recursive: true });
  writeFileSync(join(h.data, 'settings.json'), '{}');
  const file = join(h.data, 'remote-link.json');
  const then = linkedState();
  writeFileSync(file, JSON.stringify(then));
  const name = await keep.backup(h, 'by hand');
  // Since: a PIN was chosen, and five wrong tries paused remote use.
  const salt = rl.b64url(webcrypto.getRandomValues(new Uint8Array(16)));
  writeFileSync(file, JSON.stringify({ ...then, guard: 'pin', pin: { salt, hash: key() }, pinFails: 5, pinLocked: true }));
  const said = await keep.restore(h, name, '9.9.9');
  assert.match(said, /^Restored/);
  const now = rl.cleanRemoteState(JSON.parse(readFileSync(file, 'utf8')));
  assert.equal(now.guard, 'pin', 'the backup put "neither" back in place of the PIN chosen since, with the link still live');
  assert.equal(now.pinLocked, true, 'the backup ended the pause from wrong tries');
});

test('R-09: an opened app is shut after 15 idle minutes even when the PC\'s clock is put back', todo2, async () => {
  // The app lock's own rule (src/applock.ts counts with a clock that only goes forward). This test moves both clocks:
  // the PC's clock back an hour, and the time since start on by 16 minutes.
  const box = mailbox();
  const state = linkedState();
  const r = rig(box.web, { state });
  const k = rl.keysOfLink(state.link!);
  const realNow = Date.now;
  const realPerf = performance.now.bind(performance);
  let shift = 0;
  let on = 0;
  Date.now = () => realNow() + shift;
  performance.now = () => realPerf() + on;
  try {
    await r.runner.start();
    const u = await rl.sealRequest(k, 'unlock', {});
    box.queue.push(u);
    const session = String((await answerOf(r, k, u.id)).data.session);
    shift = -3_600_000 + 16 * 60_000;
    on = 16 * 60_000;
    const s = await rl.sealRequest(k, 'status', { session });
    box.queue.push(s);
    const got = await answerOf(r, k, s.id);
    assert.equal(got.event, 'error', '16 minutes on, with the clock put back an hour, the app was still open');
    assert.equal(got.data.code, 'pin');
  } finally {
    Date.now = realNow;
    performance.now = realPerf;
    r.runner.stop();
  }
});

test('R-10: Remove link does not ask with the browser\'s own confirm box', todo2, () => {
  const js = readFileSync(fileURLToPath(new URL('../public/remote.js', import.meta.url)), 'utf8');
  assert.ok(!/\bconfirm\(/.test(js), 'public/remote.js asks with confirm()');
});

test('R-11: junk from the server does not push what was really asked off the "Asked from TOMLIN OS lately" list', todo2, async () => {
  const box = mailbox();
  const state = linkedState();
  const r = rig(box.web, { state });
  const k = rl.keysOfLink(state.link!);
  await r.runner.start();
  const hello = await rl.sealRequest(k, 'hello', {});
  box.queue.push(hello);
  await answerOf(r, k, hello.id);
  assert.ok((await r.runner.view()).recent.some(x => x.door === 'hello'));
  for (let i = 0; i < 2; i++) {
    const before = r.count('poll');
    box.queue.push(...Array.from({ length: 20 }, (_, n) => ({ id: `junkjunkjunk${String(i * 20 + n).padStart(4, '0')}`, box: `junkjunkjunk${String(i * 20 + n).padStart(4, '0')}${'A'.repeat(60)}` })));
    await until(() => r.count('poll') >= before + 2);
  }
  await wait(50);
  const v = await r.runner.view();
  r.runner.stop();
  assert.ok(v.recent.some(x => x.door === 'hello'), `the list holds only: ${[...new Set(v.recent.map(x => x.door))].join(', ')}`);
});

test('R-12: a kept file of a shape this version does not know is set aside, never written over', todo2, async () => {
  const dir = join(TOP, 'shape');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'remote-link.json');
  const newer = JSON.stringify({ version: 2, on: true, id: 'audit-pc-0001', links: [{ address: 'https://os.invalid/', keys: { toHome: key(), toWeb: key() }, token: key() }], guard: { kind: 'pin' } });
  writeFileSync(file, newer);
  const runner = new RemoteRunner({
    read: () => readData<unknown>(file, {}), write: s => writeAtomic(file, JSON.stringify(s, null, 1)),
    fetch: async () => new Response('{}', { status: 500 }), local: async () => new Response('{}', { status: 409 }), name: () => 'Study PC', version: '9.9.9', secondMs: 5,
  });
  // Any press on the page saves the file.
  await runner.setOn(false);
  runner.stop();
  const aside = readdirSync(dir).filter(f => f.includes('damaged'));
  assert.ok(readFileSync(file, 'utf8') === newer || aside.length > 0, 'the newer file (its keys with it) was written over, with no copy set aside');
});

test('R-13: words that came from the server are shown on one line, with no characters that hide or reorder text', todo2, async () => {
  const r = rig(() => ({ status: 500, json: { error: 'line one\nline two ‮desrever ​hidden' } }));
  await r.runner.start();
  await until(() => r.count('poll') >= 1);
  await wait(30);
  const v = await r.runner.view();
  r.runner.stop();
  assert.equal(v.phase, 'trouble');
  assert.doesNotMatch(v.said, /[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/, JSON.stringify(v.said));
});

test('R-14: an address whose folder has a dot in its name keeps that folder', todo2, () => {
  assert.deepEqual(rl.cleanRemoteAddress('https://example.com/tomlin.os'), { address: 'https://example.com/tomlin.os/' });
  assert.deepEqual(rl.cleanRemoteAddress('https://example.com/desk/index.html'), { address: 'https://example.com/desk/' });
});

test('R-15: an address inside the home network is not taken for TOMLIN OS (this computer alone is, for trying)', todo2, () => {
  for (const a of ['https://192.168.1.20', 'https://10.0.0.5/os', 'https://172.16.4.4', 'https://169.254.10.10', 'https://[fd00::1]', 'https://[::1]']) {
    assert.ok('error' in rl.cleanRemoteAddress(a), `${a} was taken`);
  }
});

// ---- Rules that held ----

test('K-01: a request with one character changed, cut short, filed under another id, or sealed for the other direction is refused', async () => {
  const state = linkedState();
  const k = rl.keysOfLink(state.link!);
  const q = await rl.sealRequest(k, 'hello', {});
  // (The very last character is left alone: its low bits are not part of the box.)
  for (const at of [0, 5, 15, 16, 20, q.box.length - 2]) {
    const c = q.box[at] === 'A' ? 'B' : 'A';
    const box = q.box.slice(0, at) + c + q.box.slice(at + 1);
    const got = await rl.openRequest(k, { id: rl.requestIdOf(box), box }, new rl.SeenRequests());
    assert.ok('error' in got && got.id === null, `changed at ${at}`);
  }
  for (const cut of [0, 15, 16, 37, q.box.length - 4]) {
    const box = q.box.slice(0, cut);
    const got = await rl.openRequest(k, { id: box.slice(0, 16), box }, new rl.SeenRequests());
    assert.ok('error' in got && got.id === null, `cut to ${cut}`);
  }
  assert.ok('error' in await rl.openRequest(k, { id: 'someotherid00000', box: q.box }, new rl.SeenRequests()));
  // An answer part (sealed for the browser) handed back as a request, and a request sealed with the answers' key.
  const part = await rl.sealAnswerPart(k, q.id, 0, 'result', {});
  assert.ok('error' in await rl.openRequest(k, { id: rl.requestIdOf(part), box: part }, new rl.SeenRequests()));
  const wrongWay = await rl.sealBox(k.toWeb, JSON.stringify({ door: 'hello', at: Date.now(), body: {} }), 'request');
  assert.ok('error' in await rl.openRequest(k, { id: rl.requestIdOf(wrongWay), box: wrongWay }, new rl.SeenRequests()));
  // Wrong types, and far too large.
  for (const raw of [null, 5, 'text', [], { id: 5, box: 5 }, { id: null, box: null }, { id: 'a'.repeat(16), box: 'a'.repeat(rl.REQUEST_BOX_MOST + 1) }]) {
    assert.ok('error' in await rl.openRequest(k, raw, new rl.SeenRequests()));
  }
});

test('K-02: 20 guesses at once: five are tried, remote use is paused, the right PIN in the same burst opens nothing, and a restart keeps the pause', { timeout: 60_000 }, async () => {
  const box = mailbox();
  const state = linkedState();
  const a = rig(box.web, { state });
  await a.runner.setGuard('pin', '482915');
  await a.runner.start();
  const k = rl.keysOfLink(state.link!);
  const guesses = await Promise.all(Array.from({ length: 19 }, (_, i) => rl.sealRequest(k, 'unlock', { pin: String(100200 + i) })));
  const right = await rl.sealRequest(k, 'unlock', { pin: '482915' });
  box.queue.push(...guesses, right);
  const last = await answerOf(a, k, right.id);
  assert.equal(last.data.code, 'paused');
  assert.equal(a.state().pinFails, 5);
  assert.equal(a.state().pinLocked, true);
  for (const g of guesses) assert.equal((await answerOf(a, k, g.id)).event, 'error');
  a.runner.stop();
  const b = rig(box.web, { state: a.state() });
  await b.runner.start();
  const again = await rl.sealRequest(k, 'unlock', { pin: '482915' });
  box.queue.push(again);
  assert.equal((await answerOf(b, k, again.id)).data.code, 'paused');
  assert.equal((await b.runner.view()).pinLocked, true);
  b.runner.stop();
});

test('K-03: a wait of nothing, less than nothing, far too long or not a number never makes a tight loop on empty polls', async () => {
  for (const next of [0, -5, -1e308, 1e308, '0', null, true, [], {}, 0.0001]) {
    const r = rig(op => (op === 'poll' ? { status: 200, json: { requests: [], next } } : { status: 200, json: {} }), { secondMs: 60 });
    await r.runner.start();
    await wait(330);
    r.runner.stop();
    assert.ok(r.count('poll') >= 1 && r.count('poll') <= 7, `next ${JSON.stringify(next)}: ${r.count('poll')} polls in 330 ms with a 60 ms second`);
  }
  for (const status of [409, 429, 500, 503]) {
    const r = rig(() => ({ status, json: { next: 0, error: 'no' } }), { secondMs: 60 });
    await r.runner.start();
    await wait(330);
    r.runner.stop();
    assert.ok(r.count('poll') <= 4, `status ${status}: ${r.count('poll')} polls`);
  }
});

test('K-04: wrong shapes from the server (null, an array, deep nesting, 1,000 requests of every wrong type) are refused and the next real request is still answered', async () => {
  const state = linkedState();
  const k = rl.keysOfLink(state.link!);
  const bodies: Say[] = [
    { status: 200, text: 'null' }, { status: 200, text: '[]' }, { status: 200, text: '"text"' }, { status: 200, text: '{"requests":' },
    { status: 200, text: `${'['.repeat(200_000)}${']'.repeat(200_000)}` },
    { status: 200, text: `{"requests":${'['.repeat(100_000)}${']'.repeat(100_000)}}` },
    { status: 200, json: { requests: { length: 5 }, next: 1 } },
    { status: 200, json: { requests: Array.from({ length: 1000 }, (_, i) => [null, 5, 'x', [], {}, { id: i, box: i }, { id: 'x'.repeat(16), box: null }][i % 7]), next: 1 } },
  ];
  const hello = await rl.sealRequest(k, 'hello', {});
  let handed = 0;
  const r = rig(op => (op !== 'poll' ? { status: 200, json: {} } : bodies.shift() ?? { status: 200, json: { requests: handed++ ? [] : [hello], next: 1 } }), { state });
  await r.runner.start();
  assert.equal((await answerOf(r, k, hello.id)).event, 'result');
  const v = await r.runner.view();
  r.runner.stop();
  // 1,000 handed out in one poll: 20 at most were looked at (and the one deep nest before it).
  assert.ok(v.recent.filter(x => x.door === 'refused').length <= 21, `${v.recent.length} noted`);
  assert.deepEqual(r.faults, []);
});

test('K-05: switched off, or the link removed, while a poll is held: what that poll brings is not answered, and nothing more is asked', async () => {
  for (const how of ['off', 'remove'] as const) {
    const state = linkedState();
    const k = rl.keysOfLink(state.link!);
    let letGo: (s: Say) => void = () => undefined;
    const r = rig(op => (op === 'poll' ? new Promise<Say>(ok => (letGo = ok)) : { status: 200, json: { ok: true } }), { state });
    await r.runner.start();
    await until(() => r.count('poll') === 1);
    if (how === 'off') await r.runner.setOn(false);
    else await r.runner.remove();
    letGo({ status: 200, json: { requests: [await rl.sealRequest(k, 'hello', {})], next: 0 } });
    await wait(150);
    assert.equal(r.count('answer'), 0, `${how}: a request was answered afterwards`);
    assert.equal(r.count('poll'), 1, `${how}: it asked again`);
    if (how === 'remove') assert.equal(r.state().link, null);
    r.runner.stop();
  }
});

test('K-06: the kept file with no choice written, a choice with no hash, an older or newer link version in the ask, or no PIN typed opens nothing', async () => {
  const s = linkedState();
  assert.equal(rl.cleanRemoteState({ ...s, guard: undefined }).link, null);
  assert.equal(rl.cleanRemoteState({ ...s, guard: 'pin', pin: null }).link, null);
  assert.equal(rl.cleanRemoteState({ ...s, guard: 'NONE' }).link, null);
  assert.equal(rl.cleanRemoteState({ ...s, link: { ...s.link, address: 'http://os.invalid/' } }).link, null);
  const c = await rl.codeKeys(rl.joinRemoteCodes(rl.newRemoteCode(), rl.newRemoteCode()));
  const { ask } = await rl.webAsk(c, 'Someone');
  for (const v of [0, 2, '1', null, undefined]) assert.equal(rl.readAsk({ ...ask, v }), null);
  assert.equal(await rl.homeAnswer(c, { ...ask, name: 'Someone else' }, { id: 'audit-pc-0001', name: 'Study PC' }), null);
  assert.equal(await rl.homeAnswer(c, { ...ask, nonce: rl.b64url(webcrypto.getRandomValues(new Uint8Array(16))) }, { id: 'audit-pc-0001', name: 'Study PC' }), null);
  // A PIN asked for: unlock with nothing, null, a number or an object is a wrong try, never an open door.
  const box = mailbox();
  const state = linkedState();
  const r = rig(box.web, { state });
  await r.runner.setGuard('pin', '482915');
  await r.runner.start();
  const k = rl.keysOfLink(state.link!);
  for (const pin of [undefined, null, 482915, { length: 6 }]) {
    const q = await rl.sealRequest(k, 'unlock', { pin });
    box.queue.push(q);
    assert.equal((await answerOf(r, k, q.id)).event, 'error');
    await r.runner.allowAgain();
  }
  // Every other door with no session, a made-up one, or a wrong type.
  for (const [door, body] of [['status', {}], ['chat', { session: 'x', messages: [{ role: 'user', content: 'hi' }] }], ['stop', { session: 5 }], ['lock', { session: null }], ['settings', {}], ['__proto__', {}]] as const) {
    const q = await rl.sealRequest(k, door, body);
    box.queue.push(q);
    const got = await answerOf(r, k, q.id);
    assert.equal(got.event, 'error', door);
    assert.equal(got.data.code, 'pin', door);
  }
  r.runner.stop();
});

// ---- A real web server that misbehaves (127.0.0.1:8821), asked with the real fetch ----

let hostile: Server | null = null;
let onHostile: (req: IncomingMessage, res: ServerResponse, op: string) => void = (_q, res) => res.end('{}');
let elsewhere: Server | null = null;
let elsewhereHits = 0;
async function hostileUp(): Promise<void> {
  if (hostile) return;
  hostile = createServer((req, res) => {
    req.resume();
    onHostile(req, res, new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('op') ?? '');
  });
  await new Promise<void>(r => hostile!.listen(8821, '127.0.0.1', () => r()));
  elsewhere = createServer((req, res) => {
    req.resume();
    elsewhereHits++;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ requests: [], next: 1 }));
  });
  await new Promise<void>(r => elsewhere!.listen(8823, '127.0.0.1', () => r()));
}
after(() => {
  hostile?.closeAllConnections();
  hostile?.close();
  elsewhere?.closeAllConnections();
  elsewhere?.close();
});
const realRig = (o: { secondMs?: number } = {}) => {
  const r = rig(() => ({ status: 200 }), { state: linkedState('http://127.0.0.1:8821/'), secondMs: o.secondMs ?? 20 });
  r.deps.fetch = (url, init) => {
    r.calls.push(new URL(url).searchParams.get('op') ?? '');
    return fetch(url, init);
  };
  return r;
};

test('K-07: a redirect (to another port here, to plain http, to a home network address) is never followed', async () => {
  await hostileUp();
  for (const [status, to] of [[302, 'http://127.0.0.1:8823/api/tomlin.php?op=poll'], [307, 'http://127.0.0.1:8823/api/tomlin.php?op=poll'], [308, 'http://192.168.0.1/'], [301, '/api/tomlin.php?op=poll&again=1']] as const) {
    elsewhereHits = 0;
    let hits = 0;
    onHostile = (_q, res) => {
      hits++;
      res.writeHead(status, { location: to });
      res.end();
    };
    const r = realRig({ secondMs: 200 });
    await r.runner.start();
    await until(() => hits >= 1);
    await wait(150);
    const v = await r.runner.view();
    r.runner.stop();
    assert.equal(elsewhereHits, 0, `${status} to ${to} was followed`);
    assert.equal(hits, 1, 'one try, then it waits 5 "seconds"');
    assert.equal(v.phase, 'trouble');
    assert.ok(r.state().link, 'the link is kept');
  }
});

test('K-08: an answer far larger than any poll can be (said so, or not said and sent anyway) is refused and the link kept', { timeout: 60_000 }, async () => {
  await hostileUp();
  for (const say of [true, false]) {
    let hits = 0;
    onHostile = (_q, res) => {
      hits++;
      const chunk = Buffer.alloc(1 << 20, 0x20);
      res.writeHead(200, say ? { 'content-type': 'application/json', 'content-length': String(64 << 20) } : { 'content-type': 'application/json' });
      let sent = 0;
      const more = () => {
        while (sent < 64 && !res.destroyed) {
          sent++;
          if (!res.write(chunk)) return void res.once('drain', more);
        }
        res.end();
      };
      res.on('error', () => undefined);
      more();
    };
    const before = process.memoryUsage().rss;
    const r = realRig();
    await r.runner.start();
    await until(() => hits >= 1 && (r.runner as unknown as { phase: string }).phase === 'trouble', 20_000);
    const v = await r.runner.view();
    r.runner.stop();
    assert.equal(v.phase, 'trouble');
    assert.ok(r.state().link);
    assert.ok(process.memoryUsage().rss - before < 80 << 20, 'memory stayed near where it was');
  }
});

test('K-09: an answer that sends one byte a second and never ends is given up on within 45 seconds', { timeout: 70_000, skip: process.env.AUDIT_SLOW ? false : 'slow: set AUDIT_SLOW=1' }, async () => {
  await hostileUp();
  let timer: ReturnType<typeof setInterval> | undefined;
  onHostile = (_q, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.on('error', () => undefined);
    timer = setInterval(() => res.write(' '), 1000);
    res.on('close', () => clearInterval(timer));
  };
  const r = realRig();
  const from = Date.now();
  await r.runner.start();
  await until(() => (r.runner as unknown as { phase: string }).phase === 'trouble', 60_000);
  const took = Date.now() - from;
  const v = await r.runner.view();
  r.runner.stop();
  clearInterval(timer);
  assert.ok(took < 45_000, `${took} ms`);
  assert.match(v.said, /did not answer in time|quiet/);
});

// ---- A copy of TOMLIN (127.0.0.1:8822), its page's routes, and one whole link through the real door ----

const HOME = join(TOP, 'home');
let server: ChildProcess | null = null;
let said = '';
async function tomlinUp(): Promise<void> {
  for (const d of ['models', 'startup', 'desktop']) mkdirSync(join(HOME, d), { recursive: true });
  writeFileSync(join(HOME, 'models-folder.txt'), `${join(HOME, 'models')}\n`);
  said = '';
  server = spawn(process.execPath, [fileURLToPath(new URL('../src/server.ts', import.meta.url))], {
    env: testEnv({ TOMLIN_HOME: HOME, TOMLIN_PORT: '8822', TOMLIN_MODELS_FILE: join(HOME, 'models-folder.txt'), TOMLIN_NO_TOAST: '1', TOMLIN_STARTUP_DIR: join(HOME, 'startup'), TOMLIN_DESKTOP_DIR: join(HOME, 'desktop'), TOMLIN_OPEN: '', TOMLIN_UNINSTALL_KEY: 'none', TOMLIN_LOOK_IN: '', TOMLIN_RELEASE_API: 'http://127.0.0.1:8829', TOMLIN_REMOTE_LINK: 'on' }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout!.on('data', d => (said += d));
  server.stderr!.on('data', d => (said += d));
  for (let i = 0; i < 200 && !said.includes('is running at'); i++) await wait(300);
  assert.match(said, /is running at/);
}
async function tomlinDown(): Promise<void> {
  if (!server) return;
  const gone = new Promise(r => server!.once('exit', r));
  server.kill();
  await gone;
  server = null;
}
after(() => { server?.kill(); });
const BASE = 'http://127.0.0.1:8822';
const getJ = async (p: string) => (await fetch(`${BASE}${p}`)).json() as Promise<Record<string, any>>;
const post = (p: string, b: unknown, headers: Record<string, string> = {}) => fetch(`${BASE}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof b === 'string' ? b : JSON.stringify(b) });
/** A request with any Host header (fetch does not let one be set). */
const raw = (method: string, path: string, headers: Record<string, string>, body = ''): Promise<number> => new Promise((ok, no) => {
  const q = request({ host: '127.0.0.1', port: 8822, method, path, headers }, res => { res.resume(); ok(res.statusCode ?? 0); });
  q.on('error', no);
  q.end(body);
});

test('K-10: the page\'s routes: only TOMLIN\'s own page or a program on this PC, bad bodies refused and the next ask still works, no key, pass or hash in any reply; one whole link, a remote chat with no model, and Remove', { timeout: 180_000 }, async () => {
  rmSync(HOME, { recursive: true, force: true });
  await tomlinUp();
  const file = join(HOME, 'data', 'remote-link.json');
  try {
    // Off by default, and nothing was asked of any server.
    const first = await getJ('/api/remote');
    assert.equal(first.on, false);
    assert.equal(first.homeCode, null);
    // Another site's page in the owner's browser, and another name for this PC.
    assert.equal((await post('/api/remote', { action: 'on', on: true }, { origin: 'https://os.invalid' })).status, 403);
    assert.equal((await post('/api/remote', { action: 'on', on: true }, { origin: 'null' })).status, 403);
    assert.equal(await raw('POST', '/api/remote', { host: 'os.invalid', 'content-type': 'application/json' }, '{"action":"on","on":true}'), 403);
    assert.equal(await raw('GET', '/api/remote', { host: 'os.invalid:8822' }), 403);
    assert.equal((await getJ('/api/remote')).on, false);
    // Bad bodies.
    for (const b of ['not json', 'null', '[]', '5', '"on"', '{"action":5}', '{"action":["on"]}', '{"action":"link"}', '{"action":"link","address":{},"code":[],"guard":7,"secret":{}}', '{"action":"guard","guard":"none"}', '{"action":"remove"}', '{"action":"allow"}', '{"action":"newcode"}', `{"action":"link","address":"${'a'.repeat(100_000)}"}`, '{"action":"__proto__"}']) {
      const res = await post('/api/remote', b);
      const text = await res.text();
      assert.ok(res.status < 500, `${b.slice(0, 60)} gave ${res.status}: ${text.slice(0, 200)}`);
      assert.doesNotMatch(text, /[A-Z]:\\|node:internal|\bat .*\.ts:\d+/, 'no path or stack in a refusal');
    }
    assert.ok((await post('/api/remote', `{"action":"on","pad":"${'x'.repeat(30 << 20)}"}`).then(r => r.status, () => 499)) >= 400);
    assert.equal((await getJ('/api/remote')).on, false);
    // On: this PC's code is shown, and is not in the file.
    hostileUp();
    await wait(100);
    const on = await (await post('/api/remote', { action: 'on', on: true })).json() as Record<string, any>;
    assert.match(on.homeCode.code, /^[2-9A-HJKMNP-Z]{4}(-[2-9A-HJKMNP-Z]{4}){3}$/);
    assert.ok(!readFileSync(file, 'utf8').includes(on.homeCode.code.replace(/-/g, '')));
    // A plain-http address that is not this computer, and a wrong code.
    assert.equal((await post('/api/remote', { action: 'link', address: 'http://os.invalid', code: rl.newRemoteCode(), guard: 'none' })).status, 409);
    // The whole link, the browser's side played here with the real functions.
    const webCode = rl.newRemoteCode();
    const c = await rl.codeKeys(rl.joinRemoteCodes(webCode, rl.cleanRemoteCode(on.homeCode.code)!));
    const { ask, priv } = await rl.webAsk(c, 'Stand-in account');
    let answer: unknown = null;
    let keys: rl.RemoteKeys | null = null;
    const queue: unknown[] = [];
    const parts = new Map<string, { n: number; box: string; done: boolean }[]>();
    const sent: string[] = [];
    let byes = 0;
    onHostile = (req, res, op) => {
      let text = '';
      req.on('data', d => (text += d));
      req.on('end', () => {
        sent.push(`${op} ${text}`);
        const b = JSON.parse(text) as Record<string, unknown>;
        const say = (status: number, body: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
        if (op === 'pair-ask') return b.pairId === c.pairId ? say(200, { ask }) : say(404, { error: 'No such pair.' });
        if (op === 'pair-answer') { answer = b.answer; return say(200, { ok: true }); }
        if (op === 'bye') { byes++; return say(200, { ok: true }); }
        if (op === 'poll') return say(200, { requests: queue.splice(0), next: 1 });
        if (op === 'answer') {
          const list = parts.get(String(b.id)) ?? [];
          list.push({ n: Number(b.n), box: String(b.box), done: b.done === true });
          parts.set(String(b.id), list);
          return say(200, { ok: true });
        }
        say(400, { error: 'What?' });
      });
    };
    const wrong = await post('/api/remote', { action: 'link', address: 'http://127.0.0.1:8821', code: rl.newRemoteCode(), guard: 'pin', secret: '482915' });
    assert.equal(wrong.status, 409);
    const linkedRes = await post('/api/remote', { action: 'link', address: 'http://127.0.0.1:8821', code: rl.shownRemoteCode(webCode), guard: 'pin', secret: '482915' });
    const linkedText = await linkedRes.text();
    assert.equal(linkedRes.status, 200, linkedText);
    keys = (await rl.webFinish(c, ask, priv, answer)).keys;
    const kept = readFileSync(file, 'utf8');
    // No reply from the page's routes carries a key, the pass or the PIN's hash; the codes never left this PC.
    const view = JSON.stringify(await getJ('/api/remote'));
    const k = JSON.parse(kept) as Kept;
    for (const secret of [k.link!.toHome, k.link!.toWeb, k.link!.token, (k.pin as { hash: string }).hash, '482915']) {
      assert.ok(!view.includes(secret) && !linkedText.includes(secret), 'a secret is in a reply');
    }
    assert.ok(!kept.includes('482915'), 'the PIN itself is in the file');
    assert.ok(!sent.some(s => s.includes(webCode) || s.includes(rl.cleanRemoteCode(on.homeCode.code)!)), 'a code was sent to the server');
    assert.ok(!sent.some(s => s.includes(k.link!.toHome) || s.includes(k.link!.toWeb)), 'a key was sent to the server');
    // Through the real door: hello, unlock, status and a chat with no model loaded.
    const ask1 = async (door: string, body: unknown) => {
      const q = await rl.sealRequest(keys!, door, body);
      queue.push(q);
      await until(() => !!parts.get(q.id)?.some(p => p.done), 20_000);
      const p = parts.get(q.id)!.find(x => x.done)!;
      return (await rl.openAnswerPart(keys!, q.id, p.n, p.box))!;
    };
    assert.equal((await ask1('hello', {})).data.guard, 'pin');
    const session = String((await ask1('unlock', { pin: '482915' })).data.session);
    const status = await ask1('status', { session });
    assert.deepEqual(status.data.models, []);
    const chat = await ask1('chat', { session, model: '../../settings', messages: [{ role: 'user', content: 'hi' }], tools: [{ type: 'function', function: { name: 'read_file' } }] });
    assert.equal(chat.event, 'error');
    assert.match(String(chat.data.message), /No model is loaded/);
    assert.doesNotMatch(JSON.stringify(chat.data), /[A-Z]:\\/);
    // Nothing of the link is in the log or anywhere else in the data folder.
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
    for (const f of walk(HOME)) {
      if (f === file) continue;
      const text = readFileSync(f, 'latin1');
      assert.ok(![k.link!.toHome, k.link!.toWeb, k.link!.token].some(sx => text.includes(sx)), `${f} holds a key or the pass`);
    }
    // Remove: the keys go and the server is told.
    const gone = await (await post('/api/remote', { action: 'remove' })).json() as Record<string, any>;
    assert.equal(gone.link, null);
    assert.equal(byes, 1);
    assert.equal((JSON.parse(readFileSync(file, 'utf8')) as Kept).link, null);
    const pollsThen = sent.filter(s => s.startsWith('poll')).length;
    await wait(2500);
    assert.equal(sent.filter(s => s.startsWith('poll')).length, pollsThen, 'it went on asking after Remove');
    // A file cut to half while TOMLIN is closed: set aside, said, and the page still answers.
    await tomlinDown();
    writeFileSync(file, kept.slice(0, kept.length >> 1));
    await tomlinUp();
    const after2 = await getJ('/api/remote');
    assert.equal(after2.link, null);
    assert.equal(after2.on, false);
    assert.ok(readdirSync(join(HOME, 'data')).some(f => f.startsWith('remote-link.json.damaged-')), 'the damaged file was not set aside');
  } finally {
    await tomlinDown();
  }
});
