// A second audit of the remote link to TOMLIN OS (src/remotelink.ts, src/remoterun.ts, src/server/remote.ts, and what
// src/keep.ts does with data/remote-link.json). Each test is named for what must hold. R-01 to R-09 and
// UI-1 (public/remote.js) are fixed and run as plain tests; the P2 ones still open are todo. Run: node --test test/audit-1129b-remote.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import * as keep from '../src/keep.ts';
import { listZip } from '../src/zip.ts';
import * as rl from '../src/remotelink.ts';
import { RemoteRunner, remoteNameOf, type RemoteDeps } from '../src/remoterun.ts';

const PIN = '483920';
const P2 = { todo: 'P2' };
const pause = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (what: () => boolean | Promise<boolean>, ms = 4000): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await what())) {
    if (Date.now() > end) throw new Error('waited too long');
    await pause(5);
  }
};

type Part = { n: number; box: string; done: boolean };

/** TOMLIN OS's door and the browser in one (as in test/remotelink.test.ts). */
class FakeOs {
  code = rl.newRemoteCode();
  pending: { pairId: string; ask: rl.RemoteAsk; priv: import('node:crypto').webcrypto.CryptoKey; c: rl.CodeKeys } | null = null;
  answer: unknown = null;
  keys: rl.RemoteKeys | null = null;
  tokenHash = '';
  confirmed = false;
  removed = false;
  queue: { id: string; box: string }[] = [];
  parts = new Map<string, Part[]>();
  polls = 0;
  calls: string[] = [];

  async open(homeCode: string): Promise<void> {
    const c = await rl.codeKeys(rl.joinRemoteCodes(this.code, rl.cleanRemoteCode(homeCode)!));
    const { ask, priv } = await rl.webAsk(c, 'Sam at example.com');
    this.pending = { pairId: c.pairId, ask, priv, c };
  }

  async confirm(): Promise<void> {
    const p = this.pending!;
    this.keys = (await rl.webFinish(p.c, p.ask, p.priv, this.answer)).keys;
    this.confirmed = true;
  }

  fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const op = new URL(url).searchParams.get('op') ?? '';
    const b = JSON.parse(String(init.body)) as Record<string, unknown>;
    this.calls.push(op);
    const say = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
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

  /** A request sealed as the browser seals it, put in the mailbox. */
  async put(door: string, body: unknown): Promise<string> {
    const q = await rl.sealRequest(this.keys!, door, body);
    this.queue.push(q);
    return q.id;
  }

  async answersOf(id: string): Promise<{ event: string; data: Record<string, unknown> }[]> {
    await until(() => !!this.parts.get(id)?.some(p => p.done));
    const out = [];
    for (const p of this.parts.get(id)!.sort((a, b) => a.n - b.n)) {
      const opened = await rl.openAnswerPart(this.keys!, id, p.n, p.box);
      assert.ok(opened);
      out.push(opened);
    }
    return out;
  }

  async ask(door: string, body: unknown): Promise<{ event: string; data: Record<string, unknown> }[]> {
    return this.answersOf(await this.put(door, body));
  }
}

interface Rig {
  os: FakeOs;
  disk: { state: unknown; fail: boolean; readFails: number };
  gate: { held: boolean; waiting: number; open(): void };
  runner: RemoteRunner;
  deps: RemoteDeps;
}

/** A runner over a stand-in file (which can be made to refuse writes or reads) and a stand-in model door. */
function rig(o: { hang?: boolean; name?: string; from?: Rig } = {}): Rig {
  const os = o.from?.os ?? new FakeOs();
  const disk = o.from?.disk ?? { state: {} as unknown, fail: false, readFails: 0 };
  const waiters: (() => void)[] = [];
  const gate = { held: false, waiting: 0, open: () => { gate.held = false; for (const w of waiters.splice(0)) w(); } };
  const busy = () => Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
  const local: RemoteDeps['local'] = async (path, init) => {
    if (path === '/v1/models') {
      if (gate.held) {
        gate.waiting++;
        await new Promise<void>(r => waiters.push(r));
      }
      return new Response(JSON.stringify({ object: 'list', data: [{ id: 'qwen-test', object: 'model' }] }), { status: 200 });
    }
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
        c.close();
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const deps: RemoteDeps = {
    read: async () => {
      if (disk.readFails > 0) {
        disk.readFails--;
        throw busy();
      }
      return structuredClone(disk.state);
    },
    write: async s => {
      if (disk.fail) throw busy();
      disk.state = structuredClone(s);
    },
    fetch: os.fetch, local, name: () => o.name ?? 'Study PC', version: '9.9.9', secondMs: 5,
  };
  return { os, disk, gate, runner: new RemoteRunner(deps), deps };
}

async function linked(o: Parameters<typeof rig>[0] = {}, guard = 'pin', secret: string | undefined = PIN): Promise<Rig> {
  const s = rig(o);
  const v = await s.runner.setOn(true);
  await s.os.open(v.homeCode!.code);
  await s.runner.link('https://example.com/desk/', s.os.code, guard, secret);
  await s.os.confirm();
  await until(async () => (await s.runner.view()).phase === 'connected');
  return s;
}

const opened = async (s: Rig, pin: string | undefined = PIN): Promise<string> => {
  const [r] = await s.os.ask('unlock', pin === undefined ? {} : { pin });
  assert.equal(r.event, 'result');
  return String(r.data.session);
};

const answersSent = (s: Rig): number => s.os.calls.filter(c => c === 'answer').length;

// ---- P0 ----

test('R-01: wrong tries are counted even while the kept file cannot be written (held by another program, a full disk): eight wrong tries, then the right PIN opens nothing', { timeout: 60_000 }, async () => {
  const s = await linked();
  try {
    s.disk.fail = true;
    for (let i = 0; i < 8; i++) {
      const [r] = await s.os.ask('unlock', { pin: String(700_000 + i) });
      assert.equal(r.event, 'error', 'a wrong try never opens the app');
    }
    s.disk.fail = false;
    const [r] = await s.os.ask('unlock', { pin: PIN });
    assert.equal(r.event, 'error', 'after more than five wrong tries the right PIN must not open the app');
    assert.equal(r.data.code, 'paused');
    assert.equal((await s.runner.view()).pinLocked, true, 'and the page at home says remote use is paused');
  } finally {
    s.runner.stop();
  }
});

test('R-02: a restore point sent to another PC holds no copy of the kept link file, a damaged one set aside included (and no set-aside copy of the sharing file)', async () => {
  const top = await mkdtemp(join(tmpdir(), 'tomlin-audit-1129b-'));
  try {
    const home = keep.resolveHome({ TOMLIN_HOME: join(top, 'TOMLIN') });
    await mkdir(home.data, { recursive: true });
    const kept = { version: 1, on: true, id: 'abcdefgh1234', link: { address: 'https://example.com/', webName: 'x', toHome: 'A'.repeat(43), toWeb: 'B'.repeat(43), token: 'C'.repeat(43), made: '2026-01-01T00:00:00.000Z' }, guard: 'none', pin: null, pinFails: 0, pinLocked: false };
    await writeFile(join(home.data, 'remote-link.json'), JSON.stringify(kept));
    // The name src/atomic.ts gives a file it could not read (cut short by a power loss): both keys and the pass are in it.
    await writeFile(join(home.data, 'remote-link.json.damaged-2026-01-02T03-04-05-678Z'), JSON.stringify(kept).slice(0, 320));
    await writeFile(join(home.data, 'share.json.damaged-2026-01-02T03-04-05-678Z'), '{"code":"not for anyone else"');
    // The settings file holds the keys to every linked PC: a set-aside copy of it, and a save's half-written copy.
    await writeFile(join(home.data, 'settings.json.damaged-2026-01-02T03-04-05-678Z'), '{"remotes":[{"id":"a","token":"not for anyone else"');
    await writeFile(join(home.data, 'remote-link.json.4242-0a1b2c3d.tmp'), JSON.stringify(kept));
    await writeFile(join(home.data, 'settings.json'), '{}');
    await writeFile(join(home.data, 'chat.json'), '[]');
    const name = await keep.backup(home, 'audit', { forOtherPc: true });
    const names = (await listZip(join(home.backups, name))).map(z => z.name);
    assert.ok(names.includes('chat.json'), 'the chats are in it');
    assert.deepEqual(names.filter(n => n.startsWith('remote-link.json')), [], 'no copy of the link\'s keys leaves this PC');
    assert.deepEqual(names.filter(n => n.startsWith('share.json')), [], 'nor a copy of the sharing code');
    assert.deepEqual(names.filter(n => n.startsWith('settings.json')), ['settings.json'], 'nor a set-aside copy of the settings, with the keys to the linked PCs');
  } finally {
    await rm(top, { recursive: true, force: true });
  }
});

test('R-02: a restore point kept on another PC that comes back with set-aside copies of the never-sent files is put back without them', async () => {
  const top = await mkdtemp(join(tmpdir(), 'tomlin-audit-1129b-'));
  try {
    const home = keep.resolveHome({ TOMLIN_HOME: join(top, 'TOMLIN') });
    await mkdir(home.data, { recursive: true });
    const copies = ['remote-link.json.damaged-2026-01-02T03-04-05-678Z', 'share.json.damaged-2026-01-02T03-04-05-678Z', 'settings.json.damaged-2026-01-02T03-04-05-678Z', 'app-lock.json.damaged-2026-01-02T03-04-05-678Z'];
    for (const f of copies) await writeFile(join(home.data, f), '{"key":"from somewhere else"');
    await writeFile(join(home.data, keep.ELSEWHERE_MARK), '{"left":[]}');
    await writeFile(join(home.data, 'settings.json'), '{}');
    await writeFile(join(home.data, 'chat.json'), '[]');
    // A whole backup stands in for the restore point as it came back: it carries the mark and the copies.
    const name = await keep.backup(home, 'came back');
    const inZip = (await listZip(join(home.backups, name))).map(z => z.name);
    for (const f of copies) assert.ok(inZip.includes(f), `${f} is in the restore point`);
    for (const f of [...copies, keep.ELSEWHERE_MARK]) await rm(join(home.data, f), { force: true });
    const said = await keep.restore(home, name, '9.9.9');
    assert.match(said, /^Restored/);
    const now = await readdir(home.data);
    assert.ok(now.includes('chat.json'), 'the chats are back');
    assert.deepEqual(now.filter(f => f.includes('.damaged-')), [], 'no set-aside copy of a never-sent file is put back');
  } finally {
    await rm(top, { recursive: true, force: true });
  }
});

// ---- P1 ----

test('R-03: switching "Allow remote connections" off stops asking TOMLIN OS at once, even when the kept file cannot be written just then', async () => {
  const s = await linked();
  try {
    s.disk.fail = true;
    await s.runner.setOn(false).catch(() => undefined);
    await pause(60);
    const polls = s.os.polls;
    await pause(150);
    assert.equal(s.os.polls, polls, 'nothing more is asked after Off was pressed');
  } finally {
    s.runner.stop();
  }
});

test('R-04: a request already being answered when the link is removed sends nothing afterwards', async () => {
  const s = await linked();
  try {
    const session = await opened(s);
    s.gate.held = true;
    await s.os.put('status', { session });
    await until(() => s.gate.waiting > 0);
    await s.runner.remove();
    const sent = answersSent(s);
    s.gate.open();
    await pause(150);
    assert.equal(answersSent(s), sent, 'no answer goes out once the link has been removed here');
  } finally {
    s.gate.open();
    s.runner.stop();
  }
});

test('R-05: a request already being answered when remote connections are switched off sends nothing afterwards', async () => {
  const s = await linked({}, 'none', undefined);
  try {
    const session = await opened(s, undefined);
    s.gate.held = true;
    await s.os.put('status', { session });
    await until(() => s.gate.waiting > 0);
    await s.runner.setOn(false);
    const sent = answersSent(s);
    s.gate.open();
    await pause(150);
    assert.equal(answersSent(s), sent, 'no answer goes out while switched off');
  } finally {
    s.gate.open();
    s.runner.stop();
  }
});

test('R-06: closing the app (lock) ends the chat it was running', async () => {
  const s = await linked({ hang: true });
  try {
    const session = await opened(s);
    const id = await s.os.put('chat', { session, messages: [{ role: 'user', content: 'Hi' }] });
    await until(() => (s.os.parts.get(id)?.length ?? 0) > 0);
    const [r] = await s.os.ask('lock', { session });
    assert.equal(r.event, 'result');
    await until(() => !!s.os.parts.get(id)?.some(p => p.done), 1000);
  } finally {
    s.runner.stop();
  }
});

test('R-07: changing what remote connection requires at home ends the chats the opened apps were running', async () => {
  const s = await linked({ hang: true });
  try {
    const session = await opened(s);
    const id = await s.os.put('chat', { session, messages: [{ role: 'user', content: 'Hi' }] });
    await until(() => (s.os.parts.get(id)?.length ?? 0) > 0);
    await s.runner.setGuard('password', 'a-new-long-password');
    await until(() => !!s.os.parts.get(id)?.some(p => p.done), 1000);
  } finally {
    s.runner.stop();
  }
});

test('R-08: the kept file held by another program at the app\'s start: once it can be read, TOMLIN OS is asked again without the switch being touched', async () => {
  const first = await linked();
  first.runner.stop();
  const s = rig({ from: first });
  try {
    s.disk.readFails = 1;
    await s.runner.start().catch(() => undefined);
    const v = await s.runner.view();
    assert.equal(v.on && !!v.link, true, 'the link is as it was kept');
    const polls = s.os.polls;
    await until(() => s.os.polls > polls, 500);
  } finally {
    s.runner.stop();
  }
});

test('R-09: putting an older backup back does not switch remote connections on again, or bring back "neither" where a PIN is asked now', async () => {
  const top = await mkdtemp(join(tmpdir(), 'tomlin-audit-1129b-'));
  try {
    const home = keep.resolveHome({ TOMLIN_HOME: join(top, 'TOMLIN') });
    await mkdir(home.data, { recursive: true });
    const then = { version: 1, on: true, id: 'abcdefgh1234', link: { address: 'https://example.com/', webName: 'x', toHome: 'A'.repeat(43), toWeb: 'B'.repeat(43), token: 'C'.repeat(43), made: '2026-01-01T00:00:00.000Z' }, guard: 'none', pin: null, pinFails: 0, pinLocked: false };
    await writeFile(join(home.data, 'remote-link.json'), JSON.stringify(then));
    await writeFile(join(home.data, 'settings.json'), '{}');
    const name = await keep.backup(home, 'older');
    // Since then: switched off at this PC, and a PIN asked for.
    const now = { ...then, on: false, guard: 'pin', pin: { salt: 'S'.repeat(22), hash: 'H'.repeat(43) } };
    await writeFile(join(home.data, 'remote-link.json'), JSON.stringify(now));
    const said = await keep.restore(home, name, '9.9.9');
    assert.match(said, /^Restored/);
    const after = rl.cleanRemoteState(JSON.parse(await readFile(join(home.data, 'remote-link.json'), 'utf8').catch(() => '{}')));
    assert.equal(after.on, false, 'remote connections stay off');
    assert.notEqual(after.link && after.guard, 'none', 'no link comes back that asks for nothing');
  } finally {
    await rm(top, { recursive: true, force: true });
  }
});

// ---- The page (public/remote.js), run whole in a small stand-in page ----

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** remote.js over stand-in elements: ids, disabled, focus, and a server whose answers are let go by hand. */
function remotePage(first: Any) {
  const doc: Any = { body: { id: '' } };
  doc.activeElement = doc.body;
  class Node {
    tagName: string;
    children: Any[] = [];
    parent: Any = null;
    id = '';
    disabled = false;
    value = '';
    checked = false;
    open = false;
    textContent = '';
    className = '';
    selectionStart: number | null = null;
    selectionEnd: number | null = null;
    listeners: Record<string, ((e: Any) => void)[]> = {};
    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }
    setAttribute(k: string, v: string) {
      if (k === 'id') this.id = v;
      if (k === 'disabled') this.disabled = true;
    }
    addEventListener(type: string, f: (e: Any) => void) {
      (this.listeners[type] ??= []).push(f);
    }
    append(...kids: Any[]) {
      for (const k of kids) {
        if (typeof k === 'string') continue;
        k.parent = this;
        this.children.push(k);
      }
    }
    replaceChildren(...kids: Any[]) {
      for (const c of this.children) c.parent = null;
      this.children = [];
      // As a browser does: focus on an element taken off the page falls to the page body.
      if (doc.activeElement instanceof Node && !doc.activeElement.onPage()) doc.activeElement = doc.body;
      this.append(...kids);
    }
    onPage(): boolean {
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      let at: Any = this;
      while (at.parent) at = at.parent;
      return at === box;
    }
    closest(sel: string): Any {
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      for (let at: Any = this; at; at = at.parent) if (`#${at.id}` === sel) return at;
      return null;
    }
    focus() {
      if (!this.disabled && this.onPage()) doc.activeElement = this;
    }
    setSelectionRange() { /* nothing to select here */ }
    fire(type: string) {
      for (const f of this.listeners[type] ?? []) f({ preventDefault() { /* nothing */ } });
    }
  }
  const box: Any = new Node('div');
  box.id = 'remote-page';
  const find = (at: Any, id: string): Any => {
    if (at.id === id) return at;
    for (const c of at.children) {
      const got = find(c, id);
      if (got) return got;
    }
    return null;
  };
  doc.createElement = (tag: string) => new Node(tag);
  doc.getElementById = (id: string) => find(box, id);
  const waiting: ((v: Any) => void)[] = [];
  let news = first;
  const appJs = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const elAt = appJs.indexOf('const el = (tag');
  const elJs = appJs.slice(elAt, appJs.indexOf('\n};', elAt) + 3);
  const ctx: Any = {
    document: doc, app: {}, homeUi: { view: 'elsewhere' }, showSettingsPage: () => undefined, confirm: () => true,
    setTimeout: () => 0, clearTimeout: () => undefined, Date, JSON,
    $: (sel: string) => (sel === '#remote-page' ? box : null),
    // A press is answered when the test lets it go; the page's own asking for news is answered at once.
    api: (_path: string, body?: unknown) => (body === undefined ? Promise.resolve(news) : new Promise(ok => waiting.push(ok))),
  };
  vm.createContext(ctx);
  vm.runInContext(`${elJs}\n${readFileSync(new URL('../public/remote.js', import.meta.url), 'utf8')}\n;globalThis.page = { remoteUi, remoteDraw, remoteLoad };`, ctx);
  const settle = async () => {
    for (let k = 0; k < 20; k++) await Promise.resolve();
    await pause(0);
  };
  return {
    doc, ui: ctx.page.remoteUi as Any, byId: (id: string) => find(box, id) as Any,
    focused: () => String(doc.activeElement.id),
    load: async (v: Any) => { news = v; await ctx.page.remoteLoad(); await settle(); },
    answer: async (v: Any) => { waiting.shift()!(v); await settle(); },
  };
}

const viewOf = (o: Record<string, unknown> = {}) => ({
  on: true, phase: 'connected', said: 'Connected.', note: '', name: 'Study PC', guard: 'pin', pinLocked: false, homeCode: null, lastOk: '2026-01-01T00:00:00.000Z', recent: [],
  link: { address: 'https://example.com/', webName: 'Sam at example.com', made: '2026-01-01T00:00:00.000Z' }, ...o,
});

test('UI-1: the keyboard stays where it was on the remote page: after a press is answered, after the page asks for news, and on the nearest control when the one pressed is gone', async () => {
  // The switch: greyed out while the server is asked, focused again when it answers.
  const a = remotePage(viewOf());
  await a.load(viewOf());
  a.byId('remote-on').focus();
  a.byId('remote-on').checked = false;
  a.byId('remote-on').fire('change');
  assert.equal(a.byId('remote-on').disabled, true, 'greyed out while it is asked');
  await a.answer(viewOf({ on: false, phase: 'off' }));
  assert.equal(a.focused(), 'remote-on', 'the switch has the keyboard again');

  // A button with no box of its own to return to: New code, while not linked.
  const code = { code: 'ABCD-EFGH-JKMN-PQRS', expires: '2026-01-01T00:10:00.000Z' };
  const b = remotePage(viewOf({ link: null, phase: 'unlinked', homeCode: code }));
  await b.load(viewOf({ link: null, phase: 'unlinked', homeCode: code }));
  b.byId('remote-newcode').focus();
  b.byId('remote-newcode').fire('click');
  await b.answer(viewOf({ link: null, phase: 'unlinked', homeCode: { ...code, code: 'WXYZ-EFGH-JKMN-PQRS' } }));
  assert.equal(b.focused(), 'remote-newcode');

  // Allow again goes from the page once pressed: the nearest control takes the keyboard, not the page body.
  const c = remotePage(viewOf({ pinLocked: true }));
  await c.load(viewOf({ pinLocked: true }));
  c.byId('remote-allow').focus();
  c.byId('remote-allow').fire('click');
  await c.answer(viewOf());
  assert.equal(c.byId('remote-allow'), null);
  assert.equal(c.focused(), 'remote-change');

  // Change what it requires opens the form on the choice in force; Cancel goes back to the button.
  c.byId('remote-change').fire('click');
  assert.equal(c.focused(), 'remote-guard-pin');
  c.byId('remote-cancel').focus();
  c.byId('remote-cancel').fire('click');
  assert.equal(c.focused(), 'remote-change');

  // The page asking for news: the fold's heading keeps the keyboard, and the fold stays open.
  const d = remotePage(viewOf());
  await d.load(viewOf());
  const fold = d.byId('remote-guide-sum');
  fold.focus();
  fold.parent.open = true;
  fold.parent.fire('toggle');
  await d.load(viewOf({ lastOk: '2026-01-01T00:00:20.000Z' }));
  assert.notEqual(d.byId('remote-guide-sum'), fold, 'the page was drawn again');
  assert.equal(d.focused(), 'remote-guide-sum');
  assert.equal(d.byId('remote-guide-sum').parent.open, true, 'the fold is still open');

  // Focus moved off the page while the server was asked is left where the person put it.
  const e = remotePage(viewOf());
  await e.load(viewOf());
  e.byId('remote-on').focus();
  e.byId('remote-on').fire('change');
  const other = { id: 'somewhere-else', closest: () => null };
  e.doc.activeElement = other;
  await e.answer(viewOf());
  assert.equal(e.doc.activeElement, other);
});

// ---- P2 ----

test('R-10: a PC name with a space as its 60th character still links', P2, async () => {
  const s = rig({ name: remoteNameOf(`${'P'.repeat(59)} Cx`) });
  try {
    const v = await s.runner.setOn(true);
    await s.os.open(v.homeCode!.code);
    const after = await s.runner.link('https://example.com/desk/', s.os.code, 'pin', PIN);
    assert.ok(after.link);
  } finally {
    s.runner.stop();
  }
});

test('R-11: a code typed with a character no code has (0, 1, O, I, L) is said to be mistyped, with nothing asked of TOMLIN OS', P2, async () => {
  const s = rig();
  try {
    await s.runner.setOn(true);
    await s.runner.link('https://example.com/desk/', '0000-1111-OOOO-LLLL', 'pin', PIN).catch(() => undefined);
    assert.deepEqual(s.os.calls, [], 'a code that cannot be one is refused here');
  } finally {
    s.runner.stop();
  }
});
