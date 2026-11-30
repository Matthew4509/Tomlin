// Audit of the server-side fixes for the test faults of 29 November (Web in chat, a busy linked PC, idle chat models
// making way before every picture, a decoding picture's time left, the office's drawing state). Each test is named
// after its finding and says what must hold. A P0 fails now and passes once fixed; a P1 or P2 is marked todo so the
// suite stays green; a test with neither is a guard that passes now. Stand-ins only, on 127.0.0.1: a made-up chat
// runner, a made-up linked PC that speaks the sealed link, a made-up picture runner, and a TOMLIN started in this
// process on a home of its own under the temp folder. No real model, no real runner, nothing beyond 127.0.0.1.
// Run: node --test test/audit-1129b-chat.test.ts
import { test, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer as httpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { useTestEnv } from './env.ts';

const TOP = join(tmpdir(), 'tomlin-audit-chat', `run-${process.pid}`);
rmSync(TOP, { recursive: true, force: true });
mkdirSync(TOP, { recursive: true });
const HOME = join(TOP, 'home');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise<number>((ok, no) => {
  const s = net.createServer();
  s.on('error', no);
  s.listen(0, '127.0.0.1', () => {
    const port = (s.address() as { port: number }).port;
    s.close(() => ok(port));
  });
});
async function waitFor(what: string, check: () => boolean | Promise<boolean>, ms = 30_000): Promise<void> {
  for (const t0 = Date.now(); !(await check()); await sleep(20)) if (Date.now() - t0 > ms) throw new Error(`Waited ${ms / 1000} s for ${what}`);
}

// ---- a made-up chat runner for the model "here" (answers every ask with one word) ----
const runner = httpServer((req, res) => {
  req.resume();
  req.on('end', () => {
    if (req.url?.startsWith('/props')) return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ chat_template_caps: { supports_tools: true } }));
    if (!req.url?.startsWith('/v1/chat/completions')) return void res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' }, finish_reason: null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], timings: { predicted_n: 5, predicted_per_second: 50, prompt_n: 5, prompt_per_second: 50 } })}\n\n`);
    res.end('data: [DONE]\n\n');
  });
});
const RUNNER = await freePort();
await new Promise<void>(r => runner.listen(RUNNER, '127.0.0.1', r));

// ---- a TOMLIN in this process, on its own home ----
const PORT = await freePort();
useTestEnv({ TOMLIN_HOME: HOME, TOMLIN_PORT: String(PORT), TOMLIN_NO_TOAST: '1', TOMLIN_NO_PCLOOK: '1', TOMLIN_OPEN: '', TOMLIN_STARTUP_DIR: join(HOME, 'startup'), TOMLIN_MODELS_FILE: join(HOME, 'models-folder.txt'), TOMLIN_INSTALL_ROOT: join(HOME, 'install'), TOMLIN_DESKTOP_DIR: join(HOME, 'desktop'), TOMLIN_START_MENU_DIR: join(HOME, 'start-menu'), TOMLIN_UNINSTALL_KEY: 'none', TOMLIN_OLLAMA: join(TOP, 'no-ollama') });
mkdirSync(join(HOME, 'startup'), { recursive: true });
mkdirSync(join(HOME, 'models', 'chat'), { recursive: true });
mkdirSync(join(HOME, 'data'), { recursive: true });
writeFileSync(join(HOME, 'models-folder.txt'), '');
writeFileSync(join(HOME, 'models', 'chat', 'fake-8B.gguf'), 'GGUF-not-really');

await import('../src/server.ts');
const panes = await import('../src/server/panes.ts');
const core = await import('../src/server/core.ts');
const link = await import('../src/link.ts');
const { WEB_LINE } = await import('../src/webtools.ts');
const { webUnusedWords } = await import('../src/toolsnotice.ts');
const { etaLeft, Images } = await import('../src/images.ts');
const { Store } = await import('../src/store.ts');
const { SLOW_HELLO_MS } = await import('../src/jobrun/who.ts');

const modelId = panes.chatList()[0].id;
const pane = panes.main() as unknown as { worker: { port: number; view: Record<string, unknown> } };
pane.worker.port = RUNNER;
pane.worker.view = { ...pane.worker.view, state: 'connected', model: modelId, modelName: 'fake-8B', device: 'cpu', pid: 1 };
const BASE = `http://127.0.0.1:${PORT}`;
await waitFor('TOMLIN to answer', () => fetch(`${BASE}/api/status`).then(r => r.ok, () => false), 120_000);
const post = async (p: string, b: unknown) => {
  const r = await fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  const text = await r.text();
  let body: any = text;
  try {
    body = JSON.parse(text);
  } catch {
    // an event stream
  }
  return { status: r.status, body, text };
};
const events = (text: string) => [...text.matchAll(/^event: ([\w-]+)\ndata: (.*)$/gm)].map(m => ({ event: m[1], data: JSON.parse(m[2]) }));
/** One chat send, read as it comes: `onEvent` sees each event while the answer is still being written. */
async function sendLive(b: unknown, onEvent: (event: string, data: any) => void | Promise<void>): Promise<{ text: string; ms: number }> {
  const t0 = Date.now();
  const r = await fetch(`${BASE}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  const reader = r.body!.getReader();
  const dec = new TextDecoder();
  let text = '';
  let at = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    text += dec.decode(value, { stream: true });
    let i;
    while ((i = text.indexOf('\n\n', at)) >= 0) {
      const block = text.slice(at, i);
      at = i + 2;
      const ev = /^event: ([\w-]+)/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (ev && data) await onEvent(ev, JSON.parse(data));
    }
  }
  return { text, ms: Date.now() - t0 };
}

// ---- a made-up linked PC that speaks the sealed link (src/link.ts): its hello is fast, slow, never, or not sealed ----
const KEYS = randomBytes(64);
const seenIds = new link.Seen();
const far = {
  /** How its hello answers: after this many ms, or never, or with a page that is not the sealed link's. */
  hello: 0 as number | 'never' | 'html',
  hellos: 0,
  can: ['turns', 'web'] as string[],
  model: 'Far-30B',
  guest: null as unknown,
  /** What each /worker/run asked. */
  runs: [] as Record<string, unknown>[],
  /** What the model there "does" for the next run. */
  script: 'answer' as 'answer' | 'tool-then-answer',
  toolsUsed: null as unknown,
  toolResults: [] as Record<string, unknown>[],
  gotResult: () => {},
};
const readBody = (req: IncomingMessage) => new Promise<Record<string, unknown>>(ok => {
  let raw = '';
  req.on('data', c => (raw += c));
  req.on('end', () => {
    try {
      ok(JSON.parse(raw || '{}'));
    } catch {
      ok({});
    }
  });
});
const farPc = httpServer(async (req, res: ServerResponse) => {
  const path = new URL(req.url ?? '/', 'http://x').pathname;
  const raw = await readBody(req);
  const opened = link.openRequest(KEYS, raw, path, seenIds);
  if ('error' in opened) return void res.writeHead(403, { 'content-type': 'application/json' }).end(JSON.stringify({ error: opened.error }));
  const answer = (value: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ box: link.sealAnswer(KEYS, opened.id, 0, value) }));
  if (path === '/worker/hello') {
    far.hellos++;
    if (far.hello === 'never') return;
    if (far.hello === 'html') return void res.writeHead(200, { 'content-type': 'text/html' }).end('<html><body>A router page</body></html>');
    if (far.hello > 0) await sleep(far.hello);
    if (res.destroyed) return;
    return void answer({ name: 'Far PC', model: far.model, ctx: 32768, version: '2.2.3', can: far.can, models: [], ...(far.guest ? { guest: far.guest } : {}) });
  }
  if (path === '/worker/run') {
    far.runs.push(opened.body);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    let n = 0;
    const say = (event: string, data: unknown) => res.write(link.sealedEvent(KEYS, opened.id, ++n, event, data));
    if (far.script === 'tool-then-answer') {
      const got = new Promise<void>(r => (far.gotResult = r));
      say('tool', { id: 'c1', name: 'web_search', args: JSON.stringify({ query: 'made-up words' }), round: '1' });
      await Promise.race([got, sleep(20_000)]);
    }
    say('text', { text: 'An answer from the far PC.' });
    say('done', { model: far.model, ...(far.toolsUsed ? { tools: far.toolsUsed } : {}) });
    return void res.end();
  }
  if (path === '/worker/tool-result') {
    far.toolResults.push(opened.body);
    far.gotResult();
  }
  return void answer({ ok: true });
});
const FAR = await freePort();
await new Promise<void>(r => farPc.listen(FAR, '127.0.0.1', r));
const GONE = await freePort(); // nothing listens here: a PC that is off

const PC = 'a1b2c3d4';
const PC_OFF = 'b1b2c3d4';
await core.store.saveSettings({ remotes: [
  { id: PC, name: 'Far PC', url: `http://127.0.0.1:${FAR}`, token: 'made-up-token', key: link.keysText(KEYS) },
  { id: PC_OFF, name: 'Off PC', url: `http://127.0.0.1:${GONE}`, token: 'made-up-token', key: link.keysText(randomBytes(64)) },
] } as never);
const hire = async (name: string, model: string) => {
  const r = await post('/api/staff', { action: 'hire', name, role: 'default', level: 'default', model });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 400));
  return `staff:${(r.body.staff as { id: string; name: string }[]).find(x => x.name === name)!.id}`;
};
const FAR_WHO = await hire('Far Bot', `remote:${PC}`);
const OFF_WHO = await hire('Off Bot', `remote:${PC_OFF}`);
const systemOf = (run: Record<string, unknown>) => ((run.turns as { role: string; content: string }[] | undefined) ?? []).filter(t => t.role === 'system').map(t => t.content).join('\n');
const count = (text: string, part: string) => text.split(part).length - 1;
const setWeb = async (mode: 'auto' | 'ask') => core.store.saveSettings({ permissions: { ...(await core.store.settings()).permissions, web: mode } } as never);

// Every test starts with the far PC answering at once, as an admin link with the web tools and nothing more.
beforeEach(() => {
  Object.assign(far, { hello: 0, can: ['turns', 'web'], guest: null, script: 'answer', toolsUsed: null });
});

after(async () => {
  runner.closeAllConnections();
  runner.close();
  farPc.closeAllConnections();
  farPc.close();
  setTimeout(() => {
    rmSync(TOP, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    process.exit(0);
  }, 300);
});

// ======================================================================================================================
// B. A busy linked PC: the second, longer hello (src/jobrun/who.ts candidate)
// ======================================================================================================================

test('C-01: a linked PC whose hello takes 5 s gets the message answered, or the Pick a backup window, not a fault', { timeout: 120_000 }, async () => {
  far.hello = 5000;
  far.script = 'answer';
  try {
    const r = await sendLive({ chatId: '', who: FAR_WHO, message: 'Say hello.' }, () => {});
    const ev = events(r.text);
    const said = ev.find(e => e.event === 'status' && /slow to answer/.test(String(e.data.text)));
    assert.ok(said, 'the chat was told the PC is slow and that it waits');
    const end = ev.find(e => ['done', 'backup', 'error'].includes(e.event));
    // After waiting for the slow hello the chat must use what it learned: the answer, or the backup window as before.
    assert.notEqual(end?.event, 'error', `the wait ended in a fault after ${Math.round(r.ms / 1000)} s: ${String(end?.data.text).slice(0, 200)}`);
  } finally {
    far.hello = 0;
  }
});

test('C-02: Stop pressed while the chat waits for a slow linked PC ends the wait within 3 s', { timeout: 120_000 }, async () => {
  far.hello = 'never';
  try {
    let chatId = '';
    let stopAt = 0;
    const t0 = Date.now();
    const r = await sendLive({ chatId: '', who: FAR_WHO, message: 'Say hello again.' }, async (ev, data) => {
      if (ev === 'chat') chatId = String(data.chat);
      if (ev === 'status' && /slow to answer/.test(String(data.text)) && !stopAt) {
        stopAt = Date.now();
        await post('/api/chat/stop', { chatId });
      }
    });
    assert.ok(stopAt, 'the slow wait began');
    const after = t0 + r.ms - stopAt;
    assert.ok(after < 3000, `the stream ended ${Math.round(after / 1000)} s after Stop (the second hello has ${SLOW_HELLO_MS / 1000} s and does not hear Stop)`);
  } finally {
    far.hello = 0;
  }
});

test('C-03: a linked PC that never answers still ends in Pick a backup, after both tries', { timeout: 120_000 }, async () => {
  far.hello = 'never';
  try {
    const r = await sendLive({ chatId: '', who: FAR_WHO, message: 'Say hello.' }, () => {});
    const ev = events(r.text);
    const backup = ev.find(e => e.event === 'backup');
    assert.ok(backup, r.text.slice(-400));
    assert.match(String(backup.data.why), /off or not answering/);
    assert.ok(r.ms < 3000 + SLOW_HELLO_MS + 8000, `took ${r.ms} ms`);
  } finally {
    far.hello = 0;
  }
});

test('C-04: a linked PC that is off (refused) or answers with a page is called off at once, with no 20 s wait', { timeout: 60_000 }, async () => {
  const off = await sendLive({ chatId: '', who: OFF_WHO, message: 'Say hello.' }, () => {});
  assert.ok(events(off.text).some(e => e.event === 'backup'), off.text.slice(-300));
  assert.ok(off.ms < 8000, `a refused PC took ${off.ms} ms`);
  assert.ok(!/slow to answer/.test(off.text));
  far.hello = 'html';
  try {
    const page = await sendLive({ chatId: '', who: FAR_WHO, message: 'Say hello.' }, () => {});
    assert.ok(events(page.text).some(e => e.event === 'backup'), page.text.slice(-300));
    assert.ok(page.ms < 8000, `a PC answering with a page took ${page.ms} ms`);
    assert.ok(!/slow to answer/.test(page.text));
  } finally {
    far.hello = 0;
  }
});

test('C-05: three sends in a row in one chat to a linked PC that never answers end about as soon as one does', { todo: 'P2', timeout: 170_000 }, async () => {
  far.hello = 0;
  const first = await sendLive({ chatId: '', who: FAR_WHO, message: 'Start.' }, () => {});
  const chatId = /"chat":"([a-f0-9]{12})"/.exec(first.text)?.[1] ?? '';
  assert.ok(chatId, first.text.slice(-300));
  far.hello = 'never';
  far.hellos = 0;
  const t0 = Date.now();
  await Promise.all([0, 1, 2].map(i => sendLive({ chatId, who: FAR_WHO, message: `Send ${i}.` }, () => {})));
  const ms = Date.now() - t0;
  far.hello = 0;
  // One send takes 3 s and then SLOW_HELLO_MS. Each later send first waits 10 s for the one before it (still held in
  // its hello, which does not hear the stop), then asks the PC twice itself.
  assert.ok(ms < 3000 + SLOW_HELLO_MS + 8000, `three sends took ${Math.round(ms / 1000)} s and asked the PC ${far.hellos} times`);
});

// ======================================================================================================================
// A. Web in chat: the line in the system turn, and the note under the answer
// ======================================================================================================================

test('C-06: Web on for a model on a linked PC: the model is told once; Web off: not at all', { timeout: 60_000 }, async () => {
  await setWeb('auto');
  far.script = 'answer';
  far.toolsUsed = null;
  far.runs.length = 0;
  const on = await post('/api/chat', { chatId: '', who: FAR_WHO, message: 'Search the web for the weather.', web: true });
  assert.ok(events(on.text).some(e => e.event === 'done'), on.text.slice(-400));
  assert.equal(far.runs.length, 1);
  assert.equal(count(systemOf(far.runs[0]), WEB_LINE), 1, 'once in the system turn');
  assert.ok(far.runs[0].web, 'and the PC was asked to run the web tools');
  far.runs.length = 0;
  const off = await post('/api/chat', { chatId: '', who: FAR_WHO, message: 'Search the web for the weather.', web: false });
  assert.ok(events(off.text).some(e => e.event === 'done'), off.text.slice(-400));
  assert.equal(count(systemOf(far.runs[0]), WEB_LINE), 0, 'Web off: the line is not there');
  assert.equal(far.runs[0].web, undefined);
});

test('C-07: the "did not use it" note is said once when nothing was looked up, and not when the PC says what it read', { timeout: 60_000 }, async () => {
  await setWeb('auto');
  far.script = 'answer';
  far.toolsUsed = null;
  const idle = await post('/api/chat', { chatId: '', who: FAR_WHO, message: 'Search the web for the weather.', web: true });
  const note = String(events(idle.text).find(e => e.event === 'done')?.data.note ?? '');
  assert.equal(count(note, 'Web is on, but the model did not use it'), 1, note);
  // A message that did not ask for the web: no note.
  const plain = await post('/api/chat', { chatId: '', who: FAR_WHO, message: 'What is two and two?', web: true });
  assert.doesNotMatch(String(events(plain.text).find(e => e.event === 'done')?.data.note ?? ''), /did not use it/);
  far.toolsUsed = [{ name: 'web_search', input: 'the weather', said: '3 results', ok: true }];
  try {
    const used = await post('/api/chat', { chatId: '', who: FAR_WHO, message: 'Search the web for the weather.', web: true });
    assert.doesNotMatch(String(events(used.text).find(e => e.event === 'done')?.data.note ?? ''), /did not use it/);
  } finally {
    far.toolsUsed = null;
  }
});

test('C-08: Web refused on the permission card (the model did call the tool) is not said as "the model did not use it"', { timeout: 60_000 }, async () => {
  await setWeb('ask');
  far.can = ['turns', 'web', 'outbox', 'tooltalk'];
  far.script = 'tool-then-answer';
  far.runs.length = 0;
  far.toolResults.length = 0;
  try {
    // A hello first, so this PC knows that one takes its tools (the chat reads what it last said).
    await post('/api/chat', { chatId: '', who: FAR_WHO, message: 'Say hello.', web: false }).catch(() => undefined);
    far.runs.length = 0;
    far.toolResults.length = 0;
    let chatId = '';
    let asked = 0;
    const r = await sendLive({ chatId: '', who: FAR_WHO, message: 'Search the web for the weather.', web: true }, async (ev, data) => {
      if (ev === 'chat') chatId = String(data.chat);
      if (ev === 'permit') {
        asked++;
        await post('/api/chat/permit', { chatId, answer: 'no' });
      }
    });
    const done = events(r.text).find(e => e.event === 'done');
    assert.ok(done, r.text.slice(-500));
    assert.ok(asked >= 1, 'the card was shown: the model did call the web tool');
    assert.ok(far.toolResults.length >= 1, 'and it was told no');
    // The person said no. The note must not blame the model, or send the person to a larger model.
    assert.doesNotMatch(String(done.data.note ?? ''), /the model did not use it|try a larger model/, String(done.data.note));
  } finally {
    far.can = ['turns', 'web'];
    far.script = 'answer';
    await setWeb('auto');
    await post('/api/chat', { chatId: '', who: FAR_WHO, message: 'Say hello.', web: false }).catch(() => undefined);
  }
});

test('C-09: a PC this one is only a guest on, with the web switched off for guests, is not told "Web is on" and its model is not blamed', { timeout: 60_000 }, async () => {
  await setWeb('auto');
  // As a node says it to a guest (src/jobrun/node.ts): its caps for guests, the web among them, here switched off.
  far.guest = { label: 'Guest', expires: null, caps: { answer: 2000, prompt: 32000, web: false, tools: false } };
  far.script = 'answer';
  try {
    await post('/api/chat', { chatId: '', who: FAR_WHO, message: 'Say hello.', web: false });
    far.runs.length = 0;
    const r = await post('/api/chat', { chatId: '', who: FAR_WHO, message: 'Search the web for the weather.', web: true });
    const done = events(r.text).find(e => e.event === 'done');
    assert.ok(done, r.text.slice(-400));
    // That PC drops the web from a guest's request (it deletes it), so the model there has no web tools.
    assert.equal(count(systemOf(far.runs[0]), WEB_LINE), 0, 'the model was told it can search the web, on a PC that gives a guest no web');
    assert.doesNotMatch(String(done.data.note ?? ''), /the model did not use it|try a larger model/);
  } finally {
    far.guest = null;
    await post('/api/chat', { chatId: '', who: FAR_WHO, message: 'Say hello.', web: false }).catch(() => undefined);
  }
});

test('C-10: a site named only in passing does not bring the "may be made up" note', { todo: 'P2' }, () => {
  assert.equal(webUnusedWords('I bought this kettle from some-shop.com last year. How do I descale it with vinegar?'), '');
});

// ======================================================================================================================
// C. Pictures: the time left while decoding, and Stop while chat models make way
// ======================================================================================================================

test('C-11: etaLeft gives a whole number from 0 up, or null: never NaN and never below 0 while decoding', () => {
  assert.equal(etaLeft('decoding', 109, 10_000, 70_000), 49);
  assert.equal(etaLeft('decoding', 5, 10_000, 9_000_000), 0);
  assert.equal(etaLeft('decoding', null, 10_000, 70_000), null);
  assert.equal(etaLeft('decoding', -5, 10_000, 10_000), 0);
  assert.equal(etaLeft('decoding', 1e9, 10_000, 10_000), 1e9);
  assert.equal(etaLeft('drawing', 120, 10_000, 9_000_000), 120, 'only while decoding');
  // The clock put back while it decodes: never more than the estimate.
  assert.ok((etaLeft('decoding', 30, 100_000, 40_000) ?? 0) >= 30);
});

test('C-12: a picture drawn again after the card ran out of memory starts its second decode with the whole estimate, not 0', { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(TOP, 'pane-'));
  mkdirSync(join(dir, 'registry'));
  mkdirSync(join(dir, 'data'));
  mkdirSync(join(dir, 'models', 'image'), { recursive: true });
  writeFileSync(join(dir, 'models', 'image', 'big.gguf'), 'x');
  writeFileSync(join(dir, 'registry', 'big.json'), JSON.stringify({ id: 'big', kind: 'image', name: 'Big', about: '', licence: '', quant: '', minRamGB: 8, minVramGB: 4, native: 512, quality: { draft: 512, mid: 512, high: 512 }, defaults: { steps: 5, cfg: 1.5, sampler: 'euler', scheduler: '', negative: '' }, files: [{ role: 'model', repo: 'x/y', rev: 'main', path: 'big.gguf', bytes: 2_277_040_742, sha256: '0'.repeat(64) }] }));
  let status: unknown = { status: 'processing' };
  const sd = httpServer((req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(req.url!.includes('img_gen') ? { id: 'j1' } : status));
  });
  await new Promise<void>(ok => sd.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(sd.address() as { port: number }).port}`;
  const im: any = new Images({ root: dir, models: join(dir, 'models'), data: join(dir, 'data'), store: new Store(join(dir, 'data')), runtimes: {}, hardware: { gpus: [{ name: 'A 4 GB card', total: 4 * 2 ** 30, integrated: false }], ram: 24 * 2 ** 30 }, sampler: {} } as any);
  Object.assign(im.pane.view, { state: 'connected', model: 'big', device: 'vulkan', asked: 'auto' });
  Object.defineProperty(im.pane.worker, 'base', { get: () => base, configurable: true });
  im.decoder = 'full';
  let restarts = 0;
  im.restart = async () => {
    restarts++;
    status = { status: 'processing' };
    return true;
  };
  try {
    const job = await im.generate({ prompt: 'a waterfall', source: 'api', quality: 'mid', drafts: 1 });
    assert.ok('id' in job, JSON.stringify(job));
    await waitFor('the picture to be drawing', () => im.jobView()?.state === 'drawing', 10_000);
    // As the runner prints them: the last step at 2 s a step, then the decode begins.
    im.onRunnerLine('  |==================================================| 5/5 - 2.00s/it');
    im.onRunnerLine('[INFO ] stable-diffusion.cpp - decoding 1 latents');
    await sleep(100);
    const first = im.jobView();
    assert.equal(first.state, 'decoding');
    assert.ok(first.etaSeconds > 0, `the first decode starts with its estimate: ${first.etaSeconds}`);
    // The decode outlasts its estimate and the card then runs out of memory: drawn again (the weights kept in RAM).
    await sleep(first.etaSeconds * 1000 + 600);
    status = { status: 'failed', error: { message: 'generate_image returned no results' } };
    await waitFor('the picture to be started again', () => restarts >= 1 && im.jobView()?.state === 'drawing', 10_000);
    im.onRunnerLine('  |==================================================| 5/5 - 2.00s/it');
    im.onRunnerLine('[INFO ] stable-diffusion.cpp - decoding 1 latents');
    await sleep(100);
    const second = im.jobView();
    assert.equal(second.state, 'decoding');
    assert.equal(second.etaSeconds, first.etaSeconds, `the second decode began just now, yet its time left is ${second.etaSeconds} s (0 reads "taking longer than usual")`);
    await im.cancel(job.id).catch(() => undefined);
  } finally {
    sd.closeAllConnections();
    await new Promise(ok => sd.close(ok));
  }
});

test('C-13: a picture for a linked PC that was stopped before it was asked for (while chat models made way) is not drawn', { timeout: 30_000 }, async () => {
  const { drawForPc } = await import('../src/server/pictures.ts');
  const images = panes.images as any;
  const was = { generate: images.generate, cancel: images.cancel, takeAway: images.takeAway };
  let cancelled = false;
  let end = () => {};
  const job = { id: 'made-up-job', state: 'drawing', error: null, done: new Promise<void>(r => (end = r)) };
  images.generate = async () => job;
  images.cancel = async () => {
    cancelled = true;
    job.state = 'cancelled';
    end();
    return { restarted: false };
  };
  images.takeAway = () => null;
  try {
    const ac = new AbortController();
    ac.abort();
    const got = await Promise.race([drawForPc({ prompt: 'a waterfall', mode: 'custom', forPc: 'Another PC' }, () => {}, ac.signal), sleep(3000).then(() => 'still drawing')]);
    assert.ok(cancelled, `Stop came before the picture was asked for, and the picture was drawn all the same (${JSON.stringify(got)})`);
  } finally {
    end();
    Object.assign(images, was);
  }
});
