// The remote link to TOMLIN OS (src/remotelink.ts, src/remoterun.ts; docs/SPEC-2026-11-29-REMOTE-TOMLINOS-LINK.md):
// the code, linking, sealing, the PIN and the doors, run against a stand-in for TOMLIN OS's mailbox and for the browser.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as rl from '../src/remotelink.ts';
import { RemoteRunner, RemoteSaid, type RemoteDeps } from '../src/remoterun.ts';

const PIN = 'blue-kettle-42';
const until = async (what: () => boolean | Promise<boolean>, ms = 4000): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await what())) {
    if (Date.now() > end) throw new Error('waited too long');
    await new Promise(r => setTimeout(r, 5));
  }
};

/** TOMLIN OS's door and the browser in one: keeps sealed requests and answers, and plays the browser's side of linking. */
class FakeOs {
  code = rl.newRemoteCode();
  pending: { pairId: string; ask: rl.RemoteAsk; priv: import('node:crypto').webcrypto.CryptoKey; c: rl.CodeKeys } | null = null;
  answer: unknown = null;
  keys: rl.RemoteKeys | null = null;
  tokenHash = '';
  confirmed = false;
  removed = false;
  queue: { id: string; box: string }[] = [];
  parts = new Map<string, { n: number; box: string; done: boolean }[]>();
  polls = 0;
  byes = 0;
  calls: string[] = [];

  /** The browser, once the home PC's code has been typed into it. */
  async open(homeCode: string): Promise<void> {
    const c = await rl.codeKeys(rl.joinRemoteCodes(this.code, rl.cleanRemoteCode(homeCode)!));
    const { ask, priv } = await rl.webAsk(c, 'Sam at example.com');
    this.pending = { pairId: c.pairId, ask, priv, c };
  }

  /** The browser checks the home PC's answer and confirms. */
  async confirm(): Promise<void> {
    const p = this.pending!;
    const done = await rl.webFinish(p.c, p.ask, p.priv, this.answer);
    this.keys = done.keys;
    this.confirmed = true;
  }

  fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const op = new URL(url).searchParams.get('op') ?? '';
    const b = JSON.parse(String(init.body)) as Record<string, unknown>;
    this.calls.push(op);
    const say = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    assert.equal(init.redirect, 'error');
    if (op === 'pair-ask') return this.pending && b.pairId === this.pending.pairId ? say(200, { ask: this.pending.ask }) : say(404, { error: 'No such code.' });
    if (op === 'pair-answer') {
      if (!this.pending || b.pairId !== this.pending.pairId) return say(404, { error: 'No such code.' });
      this.answer = b.answer;
      this.tokenHash = (b.answer as rl.RemoteAnswer).tokenHash;
      return say(200, { ok: true });
    }
    const hash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(b.token)))).toString('hex');
    if (this.removed || hash !== this.tokenHash) return say(401, { error: 'No such link.' });
    if (op === 'bye') {
      this.byes++;
      this.removed = true;
      return say(200, { ok: true });
    }
    if (op === 'poll') {
      this.polls++;
      if (!this.confirmed) return say(409, { error: 'Not confirmed yet.', next: 1 });
      return say(200, { requests: this.queue.splice(0), next: 1 });
    }
    if (op === 'answer') {
      const list = this.parts.get(String(b.id)) ?? [];
      list.push({ n: Number(b.n), box: String(b.box), done: b.done === true });
      this.parts.set(String(b.id), list);
      return say(200, { ok: true });
    }
    return say(400, { error: 'What?' });
  };

  /** The browser asks a door and waits for the whole answer, opened. */
  async ask(door: string, body: unknown, at = Date.now()): Promise<{ event: string; data: Record<string, unknown> }[]> {
    const q = await rl.sealRequest(this.keys!, door, body, at);
    this.queue.push(q);
    return this.answersOf(q.id);
  }

  async answersOf(id: string): Promise<{ event: string; data: Record<string, unknown> }[]> {
    await until(() => !!this.parts.get(id)?.some(p => p.done));
    const out = [];
    for (const p of this.parts.get(id)!.sort((a, b) => a.n - b.n)) {
      const opened = await rl.openAnswerPart(this.keys!, id, p.n, p.box);
      assert.ok(opened, 'an answer part opens with the link\'s key, its request id and its place');
      out.push(opened);
    }
    return out;
  }
}

/** This TOMLIN's own /v1 door, as a model that answers "Hello there" in three pieces. */
function fakeLocal(o: { locked?: boolean; loaded?: boolean; hang?: boolean } = {}) {
  const seen: { path: string; body: Record<string, unknown> | null }[] = [];
  const local: RemoteDeps['local'] = async (path, init) => {
    seen.push({ path, body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null });
    if (o.locked) return new Response(JSON.stringify({ error: { message: 'TOMLIN is locked.' } }), { status: 423 });
    if (path === '/v1/models') return new Response(JSON.stringify({ object: 'list', data: o.loaded === false ? [] : [{ id: 'qwen-test', object: 'model' }] }), { status: 200 });
    if (o.loaded === false) return new Response(JSON.stringify({ error: { message: 'not connected' } }), { status: 409 });
    const enc = new TextEncoder();
    const piece = (t: string) => enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`);
    const signal = init?.signal;
    const body = new ReadableStream<Uint8Array>({
      async start(c) {
        c.enqueue(piece('Hello'));
        if (o.hang) {
          await new Promise<void>(r => signal?.addEventListener('abort', () => r()));
          return c.error(new Error('aborted'));
        }
        c.enqueue(piece(' there'));
        c.enqueue(enc.encode('data: {"choices":[{"delta":{"reasoning_content":"hidden"}}]}\n\ndata: [DONE]\n\n'));
        c.close();
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  return { local, seen };
}

function setup(o: Parameters<typeof fakeLocal>[0] = {}) {
  const os = new FakeOs();
  const disk: { state: unknown } = { state: {} };
  const model = fakeLocal(o);
  const faults: string[] = [];
  const runner = new RemoteRunner({
    read: async () => structuredClone(disk.state), write: async s => void (disk.state = structuredClone(s)),
    fetch: os.fetch, local: model.local, name: () => 'Study PC', version: '9.9.9', secondMs: 5,
    fault: (where, e) => void faults.push(`${where}: ${(e as Error).message}`),
  });
  return { os, disk, runner, model, faults };
}

/** Switched on, with this PC's code typed into TOMLIN OS (the browser has opened its side). */
async function ready(o: Parameters<typeof fakeLocal>[0] = {}) {
  const s = setup(o);
  const v = await s.runner.setOn(true);
  await s.os.open(v.homeCode!.code);
  return s;
}

async function linked(o: Parameters<typeof fakeLocal>[0] = {}, guard = 'password', secret: string | undefined = PIN) {
  const s = await ready(o);
  await s.runner.link('https://example.com/desk/', rl.shownRemoteCode(s.os.code).toLowerCase(), guard, secret);
  await s.os.confirm();
  await until(async () => (await s.runner.view()).phase === 'connected');
  return s;
}

const opened = async (s: Awaited<ReturnType<typeof linked>>, pin: string | undefined = PIN): Promise<string> => {
  const [r] = await s.os.ask('unlock', pin === undefined ? {} : { pin });
  assert.equal(r.event, 'result');
  return String(r.data.session);
};

test('a code is 16 letters and digits with the confusable ones left out, and is read however it is typed', () => {
  const code = rl.newRemoteCode();
  assert.match(code, /^[2-9A-HJKMNP-Z]{16}$/);
  assert.match(rl.shownRemoteCode(code), /^(?:[2-9A-Z]{4}-){3}[2-9A-Z]{4}$/);
  assert.equal(rl.cleanRemoteCode(` ${rl.shownRemoteCode(code).toLowerCase()} `), code);
  assert.equal(rl.cleanRemoteCode('ABCD-EFGH'), null);
  assert.equal(rl.cleanRemoteCode(`${code}X`), null);
});

test('the same code gives both ends the same keys; another code gives another pair id', async () => {
  const a = await rl.codeKeys('ABCDEFGH23456789');
  const b = await rl.codeKeys('ABCDEFGH23456789');
  const c = await rl.codeKeys('ABCDEFGH2345678A');
  assert.equal(a.pairId, b.pairId);
  assert.match(a.pairId, /^[\w-]{22}$/);
  assert.notEqual(a.pairId, c.pairId);
  assert.deepEqual(a.macKey, b.macKey);
});

test('linking gives both ends the same keys, and an answer made with another code is refused by the browser', async () => {
  const c = await rl.codeKeys(rl.newRemoteCode());
  const { ask, priv } = await rl.webAsk(c, 'Sam');
  const home = await rl.homeAnswer(c, ask, { id: 'home-pc-0001', name: 'Study PC' });
  assert.ok(home);
  const web = await rl.webFinish(c, ask, priv, home.answer);
  assert.deepEqual(web.keys, home.keys);
  assert.equal(web.name, 'Study PC');

  const other = await rl.codeKeys(rl.newRemoteCode());
  assert.equal(await rl.homeAnswer(other, ask, { id: 'home-pc-0001', name: 'Study PC' }), null, 'the home PC sends nothing to an ask that does not prove its code');
  await assert.rejects(rl.webFinish(c, ask, priv, { ...home.answer, name: 'Another PC' }), /did not prove/);
  await assert.rejects(rl.webFinish(c, ask, priv, { ...home.answer, tokenHash: 'a'.repeat(64) }), /did not prove/);
});

test('a box opens only with its key and its own extra words', async () => {
  const key = crypto.getRandomValues(new Uint8Array(32));
  const box = await rl.sealBox(key, 'hello', 'request');
  assert.equal(await rl.openBox(key, box, 'request'), 'hello');
  assert.equal(await rl.openBox(key, box, 'answer|x|0'), null);
  assert.equal(await rl.openBox(crypto.getRandomValues(new Uint8Array(32)), box, 'request'), null);
  assert.equal(await rl.openBox(key, `${box.slice(0, -2)}AA`, 'request'), null);
});

test('a request is refused when it is a copy, too old, or filed under another id', async () => {
  const keys = { toHome: crypto.getRandomValues(new Uint8Array(32)) };
  const seen = new rl.SeenRequests();
  const q = await rl.sealRequest(keys, 'status', { session: 's' });
  const first = await rl.openRequest(keys, q, seen);
  assert.ok('door' in first && first.door === 'status' && first.body.session === 's');
  assert.ok('error' in (await rl.openRequest(keys, q, seen)), 'the same request again is dropped');
  const old = await rl.sealRequest(keys, 'status', {}, Date.now() - 16 * 60_000);
  const late = await rl.openRequest(keys, old, new rl.SeenRequests());
  assert.ok('error' in late && /clocks/.test(late.error));
  const moved = await rl.openRequest(keys, { id: 'x'.repeat(16), box: q.box }, new rl.SeenRequests());
  assert.ok('error' in moved && moved.id === null);
});

test('the address must be https (http for this computer only), with no name or password in it', () => {
  assert.deepEqual(rl.cleanRemoteAddress('example.com/desk/index.html?x=1#y'), { address: 'https://example.com/desk/' });
  assert.deepEqual(rl.cleanRemoteAddress('https://example.com'), { address: 'https://example.com/' });
  assert.deepEqual(rl.cleanRemoteAddress('http://127.0.0.1:3042/'), { address: 'http://127.0.0.1:3042/' });
  assert.ok('error' in rl.cleanRemoteAddress('http://example.com'));
  assert.ok('error' in rl.cleanRemoteAddress('https://me:secret@example.com'));
  assert.ok('error' in rl.cleanRemoteAddress('file:///c:/x'));
  assert.ok('error' in rl.cleanRemoteAddress(''));
  assert.equal(rl.remoteDoor('https://example.com/desk/', 'poll'), 'https://example.com/desk/api/tomlin.php?op=poll');
});

test('a PIN is 6 to 12 digits, a password 8 to 64 characters, neither keeps nothing; none anyone would guess first', () => {
  assert.deepEqual(rl.cleanRemoteSecret('pin', '482913'), { secret: '482913' });
  for (const bad of ['12345', '', '111111', '123456', '987654', '4829x3', '1234567890123', 42]) assert.ok('error' in rl.cleanRemoteSecret('pin', bad), String(bad));
  assert.deepEqual(rl.cleanRemoteSecret('password', 'blue-kettle'), { secret: 'blue-kettle' });
  for (const bad of ['short', '', 'aaaaaaaa', 'x'.repeat(65), 42]) assert.ok('error' in rl.cleanRemoteSecret('password', bad), String(bad));
  assert.deepEqual(rl.cleanRemoteSecret('none', 'anything'), { secret: null });
  assert.equal(rl.cleanRemoteGuard('pin'), 'pin');
  assert.equal(rl.cleanRemoteGuard('off'), null);
});

test('the two codes are joined web code first, and either one wrong gives another pair id', async () => {
  const web = 'ABCDEFGH23456789';
  const home = 'QRSTUVWX98765432';
  assert.equal(rl.joinRemoteCodes(web, home), `${web}${home}`);
  const right = await rl.codeKeys(rl.joinRemoteCodes(web, home));
  assert.notEqual((await rl.codeKeys(rl.joinRemoteCodes(home, web))).pairId, right.pairId, 'the order matters');
  assert.notEqual((await rl.codeKeys(rl.joinRemoteCodes(web, 'QRSTUVWX98765433'))).pairId, right.pairId);
  assert.notEqual((await rl.codeKeys(rl.joinRemoteCodes('ABCDEFGH2345678A', home))).pairId, right.pairId);
});

test('the kept file: a link with no PIN, a short key or a plain-http address is no link', () => {
  const key = Buffer.alloc(32, 7).toString('base64url');
  const pin = { salt: Buffer.alloc(16).toString('base64url'), hash: Buffer.alloc(32).toString('base64url') };
  const link = { address: 'https://example.com/', webName: 'Sam', toHome: key, toWeb: key, token: key, made: '2026-11-29T00:00:00.000Z' };
  assert.ok(rl.cleanRemoteState({ on: true, id: 'home-pc-0001', link, pin }).link);
  assert.equal(rl.cleanRemoteState({ on: true, id: 'home-pc-0001', link, pin }).guard, 'pin', 'a file that says nothing asks for a PIN');
  assert.equal(rl.cleanRemoteState({ on: true, id: 'home-pc-0001', link }).link, null);
  assert.equal(rl.cleanRemoteState({ on: true, id: 'home-pc-0001', link, guard: 'password' }).link, null, 'a password chosen and its hash gone is no link');
  const open = rl.cleanRemoteState({ on: true, id: 'home-pc-0001', link, guard: 'none', pin, pinFails: 5, pinLocked: true });
  assert.ok(open.link && open.pin === null && !open.pinLocked, 'neither asked: a link with no hash kept, and nothing to pause');
  assert.equal(rl.cleanRemoteState({ on: true, link: { ...link, toHome: 'short' }, pin }).link, null);
  assert.equal(rl.cleanRemoteState({ on: true, link: { ...link, address: 'http://example.com/' }, pin }).link, null);
  const fresh = rl.cleanRemoteState(null);
  assert.equal(fresh.on, false);
  assert.match(fresh.id, /^[\w-]{16}$/);
  assert.equal(rl.cleanRemoteState({ pinFails: 5 }).pinLocked, true);
});

test('only roles and text pass the chat door', () => {
  const ok = rl.cleanChatAsk({ model: 'm', max_tokens: 100, tools: [{ x: 1 }], stream: false, messages: [{ role: 'user', content: 'hi', name: 'x' }] });
  assert.deepEqual(ok, { messages: [{ role: 'user', content: 'hi' }], model: 'm', max_tokens: 100 });
  assert.ok('error' in rl.cleanChatAsk({ messages: [] }));
  assert.ok('error' in rl.cleanChatAsk({ messages: [{ role: 'tool', content: 'x' }] }));
  assert.ok('error' in rl.cleanChatAsk({ messages: [{ role: 'user', content: [{ type: 'image_url' }] }] }));
  assert.ok('error' in rl.cleanChatAsk({ messages: [{ role: 'user', content: 'x'.repeat(200_001) }] }));
});

test('off by default: no code is shown, nothing is asked of TOMLIN OS, and linking is refused until it is switched on', async () => {
  const s = setup();
  await s.runner.start();
  const v = await s.runner.view();
  assert.equal(v.on, false);
  assert.equal(v.phase, 'off');
  assert.equal(v.homeCode, null);
  await assert.rejects(s.runner.link('https://example.com', s.os.code, 'password', PIN), RemoteSaid);
  assert.deepEqual(s.os.calls, []);
  s.runner.stop();
});

test('this PC shows a code of its own while on and not linked; New code replaces it', async () => {
  const s = setup();
  const v = await s.runner.setOn(true);
  assert.match(v.homeCode!.code, /^(?:[2-9A-Z]{4}-){3}[2-9A-Z]{4}$/);
  const left = Date.parse(v.homeCode!.expires) - Date.now();
  assert.ok(left > 9 * 60_000 && left <= 10 * 60_000, 'it lasts 10 minutes');
  assert.equal((await s.runner.view()).homeCode!.code, v.homeCode!.code, 'the same code while it lasts');
  assert.notEqual((await s.runner.newHomeCode()).homeCode!.code, v.homeCode!.code);
  assert.ok(!JSON.stringify(s.disk.state).includes(v.homeCode!.code.replace(/-/g, '')), 'it is never written to disk');
  s.runner.stop();
});

test('linking needs both codes: TOMLIN OS with the wrong home code, or this PC with the wrong web code, links nothing', async () => {
  // The browser was given a code that is not this PC's.
  const a = setup();
  await a.runner.setOn(true);
  await a.os.open(rl.newRemoteCode());
  await assert.rejects(a.runner.link('https://example.com', a.os.code, 'password', PIN), /no link waiting for these two codes/);
  assert.equal((await a.runner.view()).link, null);
  a.runner.stop();
  // This PC was given a code that is not TOMLIN OS's.
  const b = await ready();
  const before = (await b.runner.view()).homeCode!.code;
  await assert.rejects(b.runner.link('https://example.com', rl.newRemoteCode(), 'password', PIN), /no link waiting for these two codes/);
  assert.equal((await b.runner.view()).homeCode!.code, before, 'a mistyped code leaves this PC\'s code as it is, to try again');
  const v = await b.runner.link('https://example.com', b.os.code, 'password', PIN);
  assert.ok(v.link);
  assert.equal(v.homeCode, null);
  b.runner.stop();
});

test('linking: a choice of PIN, password or neither is needed, the file keeps only a hash, and polling waits for the browser', async () => {
  const s = await ready();
  const home = (await s.runner.view()).homeCode!.code.replace(/-/g, '');
  await assert.rejects(s.runner.link('https://example.com', s.os.code, undefined, PIN), /PIN, a password, or neither/);
  await assert.rejects(s.runner.link('https://example.com', s.os.code, 'pin', '123'), /6 to 12 digits/);
  await assert.rejects(s.runner.link('https://example.com', s.os.code, 'password', 'short'), /at least 8/);
  await assert.rejects(s.runner.link('https://example.com', 'ABCD', 'password', PIN), /16 letters and digits/);
  assert.deepEqual(s.os.calls, [], 'a bad choice or a code of the wrong length sends nothing');
  const v = await s.runner.link('https://example.com', s.os.code, 'password', PIN);
  assert.equal(v.link?.webName, 'Sam at example.com');
  assert.equal(v.guard, 'password');
  const kept = s.disk.state as rl.RemoteState;
  assert.ok(kept.link && kept.pin);
  const text = JSON.stringify(kept);
  assert.ok(!text.includes(PIN) && !text.includes(s.os.code) && !text.includes(home), 'the password and both codes are not kept');
  await until(async () => (await s.runner.view()).phase === 'waiting');
  await s.os.confirm();
  await until(async () => (await s.runner.view()).phase === 'connected');
  await assert.rejects(s.runner.link('https://example.com', s.os.code, 'password', PIN), /linked to a TOMLIN OS already/);
  s.runner.stop();
});

test('a code of this PC\'s works once: after TOMLIN OS has found the pair, a new one is needed', async () => {
  const s = await ready();
  const first = (await s.runner.view()).homeCode!.code;
  await s.runner.link('https://example.com', s.os.code, 'password', PIN);
  await s.runner.remove();
  const next = (await s.runner.view()).homeCode!.code;
  assert.notEqual(next, first);
  s.runner.stop();
});

test('with a PIN chosen, hello says so and only the digits open the app', async () => {
  const s = await linked({}, 'pin', '482913');
  const [hello] = await s.os.ask('hello', {});
  assert.equal(hello.data.guard, 'pin');
  const [wrong] = await s.os.ask('unlock', { pin: '482914' });
  assert.equal(wrong.data.code, 'pin');
  assert.match(String(wrong.data.message), /That PIN is not right\. 4 tries left\./);
  assert.ok((await opened(s, '482913')).length > 10);
  s.runner.stop();
});

test('with neither chosen, the app opens with nothing typed, and it can be changed to a password at this PC', async () => {
  const s = await linked({}, 'none', undefined);
  assert.equal((s.disk.state as rl.RemoteState).pin, null);
  const [hello] = await s.os.ask('hello', {});
  assert.equal(hello.data.guard, 'none');
  const [still] = await s.os.ask('status', {});
  assert.equal(still.data.code, 'pin', 'a session is still needed: unlock comes first');
  const session = await opened(s, undefined);
  const [status] = await s.os.ask('status', { session });
  assert.equal(status.event, 'result');
  await s.runner.setGuard('password', 'now-a-password');
  const [shut] = await s.os.ask('status', { session });
  assert.equal(shut.data.code, 'pin', 'the open app is shut');
  const [bare] = await s.os.ask('unlock', {});
  assert.equal(bare.data.code, 'pin');
  assert.ok((await opened(s, 'now-a-password')).length > 10);
  s.runner.stop();
});

test('hello needs nothing typed; every other door answers "pin" until the app is opened with the password', async () => {
  const s = await linked();
  const [hello] = await s.os.ask('hello', {});
  assert.equal(hello.event, 'result');
  assert.equal(hello.data.name, 'Study PC');
  assert.equal(hello.data.guard, 'password');
  for (const door of ['status', 'chat', 'stop', 'lock']) {
    const [r] = await s.os.ask(door, { session: 'made-up', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r.event, 'error', door);
    assert.equal(r.data.code, 'pin', door);
  }
  assert.equal(s.model.seen.length, 0, 'nothing reached the model');
  const session = await opened(s);
  const [status] = await s.os.ask('status', { session });
  assert.deepEqual(status.data, { name: 'Study PC', version: '9.9.9', locked: false, models: [{ id: 'qwen-test', kind: 'chat' }] });
  const [locked] = await s.os.ask('lock', { session });
  assert.equal(locked.data.locked, true);
  const [after] = await s.os.ask('status', { session });
  assert.equal(after.data.code, 'pin', 'a closed app needs the PIN again');
  s.runner.stop();
});

test('a chat is answered in pieces through this PC\'s own door, with only roles and text passed on', async () => {
  const s = await linked();
  const session = await opened(s);
  const parts = await s.os.ask('chat', { session, tools: [{ type: 'function' }], messages: [{ role: 'user', content: 'Say hello' }] });
  assert.equal(parts.at(-1)?.event, 'end');
  assert.equal(parts.filter(p => p.event === 'text').map(p => p.data.text).join(''), 'Hello there');
  const sent = s.model.seen.find(x => x.path === '/v1/chat/completions')!.body!;
  assert.deepEqual(sent, { messages: [{ role: 'user', content: 'Say hello' }], stream: true });
  const v = await s.runner.view();
  assert.ok(v.recent.some(r => r.door === 'chat' && r.ok));
  assert.ok(!JSON.stringify(v).includes('Say hello'), 'what was said is not kept in the list');
  s.runner.stop();
});

test('stop ends a chat that is still answering', async () => {
  const s = await linked({ hang: true });
  const session = await opened(s);
  const q = await rl.sealRequest(s.os.keys!, 'chat', { session, messages: [{ role: 'user', content: 'Go on' }] });
  s.os.queue.push(q);
  await until(() => (s.os.parts.get(q.id)?.length ?? 0) > 0);
  const [stopped] = await s.os.ask('stop', { session, id: q.id });
  assert.equal(stopped.data.stopped, true);
  const parts = await s.os.answersOf(q.id);
  assert.deepEqual(parts.at(-1), { event: 'end', data: { stopped: true } });
  s.runner.stop();
});

test('no model loaded, or TOMLIN locked at home: the chat says so in plain words', async () => {
  const none = await linked({ loaded: false });
  const [a] = await none.os.ask('chat', { session: await opened(none), messages: [{ role: 'user', content: 'hi' }] });
  assert.match(String(a.data.message), /No model is loaded/);
  none.runner.stop();
  const locked = await linked({ locked: true });
  const session = await opened(locked);
  const [b] = await locked.os.ask('chat', { session, messages: [{ role: 'user', content: 'hi' }] });
  assert.match(String(b.data.message), /locked on the home PC/);
  const [st] = await locked.os.ask('status', { session });
  assert.equal(st.data.locked, true);
  locked.runner.stop();
});

test('five wrong tries pause remote use, even for the right password, until it is allowed again at home', async () => {
  const s = await linked();
  const session = await opened(s);
  for (let i = 1; i <= 4; i++) {
    const [r] = await s.os.ask('unlock', { pin: `wrong-${i}` });
    assert.equal(r.data.code, 'pin');
    assert.match(String(r.data.message), new RegExp(`${5 - i} tr`));
  }
  const [fifth] = await s.os.ask('unlock', { pin: 'wrong-5' });
  assert.equal(fifth.data.code, 'paused');
  const [right] = await s.os.ask('unlock', { pin: PIN });
  assert.equal(right.data.code, 'paused', 'the right PIN does not open it while paused');
  const [old] = await s.os.ask('status', { session });
  assert.equal(old.data.code, 'pin', 'the apps that were open are shut');
  assert.equal((await s.runner.view()).pinLocked, true);
  assert.equal((s.disk.state as rl.RemoteState).pinLocked, true, 'the pause is kept across a restart');
  await s.runner.allowAgain();
  assert.equal((await opened(s)).length > 10, true);
  s.runner.stop();
});

test('a right try sets the count of wrong ones back to none, and a new password shuts the open apps', async () => {
  const s = await linked();
  for (let i = 0; i < 3; i++) await s.os.ask('unlock', { pin: 'nope-nope' });
  const session = await opened(s);
  assert.equal((s.disk.state as rl.RemoteState).pinFails, 0);
  await assert.rejects(s.runner.setGuard('password', 'abc'), RemoteSaid);
  await assert.rejects(s.runner.setGuard('whatever', 'a-new-password'), RemoteSaid);
  await s.runner.setGuard('password', 'a-new-password');
  const [r] = await s.os.ask('status', { session });
  assert.equal(r.data.code, 'pin');
  const [old] = await s.os.ask('unlock', { pin: PIN });
  assert.equal(old.data.code, 'pin');
  const [now] = await s.os.ask('unlock', { pin: 'a-new-password' });
  assert.equal(now.event, 'result');
  s.runner.stop();
});

test('switching off stops asking and keeps the link; switching on carries on', async () => {
  const s = await linked();
  await s.runner.setOn(false);
  const polls = s.os.polls;
  await new Promise(r => setTimeout(r, 60));
  assert.equal(s.os.polls, polls);
  assert.ok((await s.runner.view()).link);
  await s.runner.setOn(true);
  await until(() => s.os.polls > polls);
  s.runner.stop();
});

test('removing the link here tells TOMLIN OS and deletes the keys; removed there, this PC deletes them too', async () => {
  const a = await linked();
  const v = await a.runner.remove();
  assert.equal(v.link, null);
  assert.equal(a.os.byes, 1);
  const kept = a.disk.state as rl.RemoteState;
  assert.equal(kept.link, null);
  assert.equal(kept.pin, null);

  const b = await linked();
  b.os.removed = true;
  await until(async () => (await b.runner.view()).link === null);
  assert.equal((await b.runner.view()).note, 'TOMLIN OS removed this link.');
  assert.equal((b.disk.state as rl.RemoteState).link, null);
  const polls = b.os.polls;
  await new Promise(r => setTimeout(r, 60));
  assert.equal(b.os.polls, polls, 'it stops asking');
});

test('a request sealed with another key is not answered, and a door this TOMLIN does not have says so', async () => {
  const s = await linked();
  const stranger = await rl.sealRequest({ toHome: crypto.getRandomValues(new Uint8Array(32)) }, 'status', {});
  s.os.queue.push(stranger);
  const session = await opened(s);
  const [r] = await s.os.ask('install-model', { session });
  assert.equal(r.event, 'error');
  assert.match(String(r.data.message), /cannot do that yet/);
  assert.equal(s.os.parts.has(stranger.id), false);
  s.runner.stop();
});

test('TOMLIN OS unreachable: it says so and keeps trying; the link is kept', async () => {
  const s = await linked();
  const real = s.os.fetch;
  s.os.fetch = async () => {
    throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
  };
  // The runner holds the first fetch it was given, so the stand-in is swapped inside it.
  (s.runner as unknown as { deps: RemoteDeps }).deps.fetch = (u, i) => s.os.fetch(u, i);
  await until(async () => (await s.runner.view()).phase === 'trouble');
  assert.match((await s.runner.view()).said, /no site was found/);
  assert.ok((await s.runner.view()).link);
  s.os.fetch = real;
  await until(async () => (await s.runner.view()).phase === 'connected', 8000);
  s.runner.stop();
});

test('the page says it is a remote connection, what is needed, how to connect, and how to install TOMLIN OS', async () => {
  const { readFile } = await import('node:fs/promises');
  const js = await readFile(new URL('../public/remote.js', import.meta.url), 'utf8');
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /<p class="set-lead">A remote connection lets you use this PC's models/);
  for (const words of ['Remote connection through TOMLIN OS', 'What you need', 'How to connect', 'How to install it', 'Nothing on your modem or router.']) assert.ok(js.includes(words), words);
  // The one outside link: TOMLIN OS's release page, opened in a new tab that cannot reach back into this page.
  assert.deepEqual(js.match(/https?:\/\/[^'"\s)]+/g)?.filter(u => !u.includes('example.com')), ['https://github.com/Matthew4509/tomlinos/releases/latest']);
  assert.match(js, /target: '_blank', rel: 'noopener noreferrer'/);
  // Shown whole until this PC is linked, then folded so the link's own lines come first.
  assert.match(js, /box\.replaceChildren\(top, remoteWays\(\), remoteGuide\(v\), os,/);
});

test('next 0 after a poll that brought work is asked again at once; an empty poll that came straight back still waits', async () => {
  const s = await linked();
  const real = s.os.fetch;
  // The stand-in now says next 0 on every poll, and never holds.
  s.os.fetch = async (url, init) => {
    const res = await real(url, init);
    if (!url.includes('op=poll') || res.status !== 200) return res;
    const b = (await res.json()) as { requests: unknown[] };
    return new Response(JSON.stringify({ ...b, next: 0 }), { status: 200 });
  };
  (s.runner as unknown as { deps: RemoteDeps }).deps.fetch = (u, i) => s.os.fetch(u, i);
  await new Promise(r => setTimeout(r, 30));
  const before = s.os.polls;
  // secondMs is 5 in these tests: 100 ms of empty polls one "second" apart is about 20, never hundreds.
  await new Promise(r => setTimeout(r, 100));
  const empty = s.os.polls - before;
  // Only the upper bound is the point (a busy PC makes fewer): asked again at once, there would be hundreds.
  assert.ok(empty >= 1 && empty <= 40, `empty polls keep a second apart (${empty} in 100 ms)`);
  const session = await opened(s);
  const [status] = await s.os.ask('status', { session });
  assert.equal(status.event, 'result');
  s.runner.stop();
});

test('not in a release yet: the tile is greyed (Coming soon), the routes say so and the link never starts', async () => {
  const { readFileSync } = await import('node:fs');
  const srv = readFileSync('src/server/remote.ts', 'utf8');
  assert.match(srv, /export const REMOTE_READY = false;/);
  assert.match(srv, /startRemote = \(\): Promise<void> => \(remoteOn\(\) \? remote\.start\(\) : Promise\.resolve\(\)\)/);
  assert.match(srv, /if \(!remoteOn\(\)\) return json\(res, 409, \{ error: REMOTE_SOON, soon: true \}\);/);
  const html = readFileSync('public/index.html', 'utf8');
  assert.match(html, /data-setup="remote" data-about="Coming soon: [^"]+" disabled title="Coming soon">/);
  assert.match(readFileSync('public/homeview.js', 'utf8'), /disabled: b\.disabled/);
});
