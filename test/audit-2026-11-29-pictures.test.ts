// Audit of the pictures area, 29 Nov 2026 (report only): the gallery list and its files, drafts and kept pictures,
// character sets, reference pictures, the picture queue and Stop, and the picture routes. Each test is named after its
// finding; P1 and P2 faults are todo (they fail now and pass once fixed), the "(holds)" ones pass now. Nothing here loads
// a model or draws: the picture runner is a stand-in on 127.0.0.1 (in this process, and one small process on 8832), and
// one real TOMLIN copy runs on 8831 with a throwaway home. Run alone: node --test test/audit-2026-11-29-pictures.test.ts
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:http';
import { closeSync, existsSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { testEnv } from './env.ts';
import { Gallery, type Picture } from '../src/gallery.ts';
import { Faces } from '../src/faces.ts';
import { Images, refPictures } from '../src/images.ts';
import { Store } from '../src/store.ts';

const ROOT = join(import.meta.dirname, '..');
const AUDIT = join(tmpdir(), 'tomlin-audit-1129', 'pictures', 'test-run');
rmSync(AUDIT, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
mkdirSync(AUDIT, { recursive: true });
const PORT = 8831;
const RUNNER_PORT = 8832;
const GB = 2 ** 30;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const PNG64 = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#336699' } }).png().toBuffer();
const PNG512 = await sharp({ create: { width: 512, height: 512, channels: 3, background: '#996633', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).png().toBuffer();

const pic = (id: string, extra: Partial<Picture> = {}): Picture => ({
  id, at: new Date().toISOString(), prompt: `the words of ${id}`, modelPrompt: '', negative: '', mode: 'custom', model: 'm', modelName: 'M', seed: 1, steps: 4, cfg: 1,
  sampler: 'euler', generated: { width: 64, height: 64 }, target: { width: 64, height: 64 }, fit: 'crop', device: 'cpu', seconds: 1, draft: false,
  original: '', output: '', format: 'png', bytes: 1, kept: false, ...extra,
});
let made = 0;
const dirOf = (name: string) => {
  const d = join(AUDIT, `${name}-${made++}`);
  mkdirSync(d, { recursive: true });
  return d;
};
/** Every file under `d` with its size. */
function tree(d: string): Record<string, number> {
  const out: Record<string, number> = {};
  const walk = (p: string, rel: string) => {
    for (const f of readdirSync(p, { withFileTypes: true })) f.isDirectory() ? walk(join(p, f.name), `${rel}${f.name}/`) : (out[rel + f.name] = statSync(join(p, f.name)).size);
  };
  if (existsSync(d)) walk(d, '');
  return out;
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// ==== The gallery list and its files (src/gallery.ts) ====

test('PIC29-03: a kept picture taken back to Drafts is not cleared at the next sweep for its old date', { todo: 'P1' }, async () => {
  const g = new Gallery(dirOf('unkeep'));
  const out = await g.save('old.png', PNG64);
  await g.add(pic('old1', { at: new Date(Date.now() - 60 * 86_400_000).toISOString(), kept: true, output: out, original: out }));
  await g.keep('old1', false);
  const cleared = await g.clearDrafts(30);
  assert.equal(cleared, 0, 'kept for two months, moved to Drafts a moment ago, and deleted by the 30-day sweep at once');
  assert.ok(existsSync(join(g.dir, out)), 'its file is gone');
});

test('PIC29-04: a deleted picture leaves none of its words in the picture list on the disk', { todo: 'P1' }, async () => {
  const g = new Gallery(dirOf('deleted'));
  const out = await g.save('x.png', PNG64);
  await g.add(pic('del1', { output: out, original: out }));
  await g.remove('del1');
  assert.ok(!existsSync(join(g.dir, out)), 'the file went (holds)');
  assert.ok(!readFileSync(join(g.dir, 'gallery.jsonl'), 'utf8').includes('the words of del1'), 'gallery.jsonl still holds the deleted picture\'s prompt, model and file names');
});

test('PIC29-16: a draft dated a year ahead (a clock that ran fast) or with no readable date is still cleared one day', { todo: 'P2' }, async () => {
  const g = new Gallery(dirOf('ahead'));
  const out = await g.save('f.png', PNG64);
  await g.add(pic('fut1', { at: new Date(Date.now() + 365 * 86_400_000).toISOString(), output: out, original: out }));
  await g.add(pic('nan1', { at: 'not a date', output: out, original: out }));
  // 300 days on, with drafts kept 7 days: neither is ever looked at.
  assert.equal(await g.clearDrafts(7, Date.now() + 300 * 86_400_000), 2);
});

test('PIC29-19: one list line without its device (hand-edited, or from another version) does not stop the time guesses', { todo: 'P2' }, async () => {
  const d = dirOf('nodevice');
  const { device: _d, ...line } = pic('nd1', { output: '2026-11/a.png' });
  writeFileSync(join(d, 'gallery.jsonl'), `${JSON.stringify(line)}\n${JSON.stringify(pic('ok1', { output: '2026-11/c.png', seconds: 9 }))}\n`);
  const g = new Gallery(d);
  assert.equal((await g.list()).total, 2);
  assert.equal((await g.secondsHere()).get('m'), 9);
});

test('PIC29-R5 (holds): a list cut short, with a byte-order mark, with lines of the wrong shape, is read for its whole pictures and never written over by a save', async () => {
  const d = dirOf('damaged');
  const good = [pic('g1', { output: '2026-11/a.png', kept: true }), pic('g2', { output: '2026-11/b.png', kept: true })];
  const text = `﻿${JSON.stringify(good[0])}\nnull\n[1,2]\n5\n{"id":5}\n{"id":"half","at":1}\n{"id":"cut","at":"2026-11-01T00:00:00.000Z","prom\n${JSON.stringify(good[1])}\n{"id":"g2","altTe`;
  writeFileSync(join(d, 'gallery.jsonl'), text);
  const g = new Gallery(d);
  assert.deepEqual((await g.list()).pictures.map(p => p.id).sort(), ['g1', 'g2']);
  await g.keep('g1', false);
  const now = readFileSync(join(d, 'gallery.jsonl'), 'utf8');
  assert.ok(now.startsWith(text), 'what was in the list is still there, byte for byte');
  assert.equal((await new Gallery(d).list(0, 60, 'drafts')).total, 1, 'the change is read back after a restart');
});

// ==== Profile photos (src/faces.ts) ====

test('PIC29-17: five profile photos set at once are five photos', { todo: 'P2' }, async () => {
  const f = new Faces(dirOf('faces'));
  const who = ['manager', 'me', 'staff:a', 'staff:b', 'staff:c'];
  await Promise.all(who.map(w => f.set(w, PNG64, { id: 'p', prompt: 'x' })));
  assert.deepEqual(Object.keys(await f.all()).sort(), [...who].sort(), 'each save read the list before the others wrote it: the photos are on the disk but not listed');
});

// ==== Reference pictures (src/images.ts refPictures) ====

test('PIC29-05: a phone photo used as a reference reaches the model the way up it is shown (its EXIF turn is applied)', { todo: 'P1' }, async () => {
  const d = dirOf('refs');
  // 40 wide and 20 high on the disk, marked "turn a quarter": every viewer shows it 20 wide and 40 high.
  writeFileSync(join(d, 'phone.jpg'), await sharp({ create: { width: 40, height: 20, channels: 3, background: '#ff0000' } }).jpeg().withMetadata({ orientation: 6 }).toBuffer());
  const [b64] = await refPictures([join(d, 'phone.jpg')], 4);
  const m = await sharp(Buffer.from(b64, 'base64')).metadata();
  assert.deepEqual([m.width, m.height], [20, 40], `the runner is given it ${m.width} x ${m.height}: on its side`);
});

test('PIC29-14: a 300 MB file with a picture\'s ending is passed over without being read into memory', { todo: 'P2', timeout: 60_000 }, async () => {
  const d = dirOf('bigref');
  const big = join(d, 'big.png');
  const fd = openSync(big, 'w');
  ftruncateSync(fd, 300 * 2 ** 20);
  closeSync(fd);
  const base = process.memoryUsage().rss;
  let peak = 0;
  const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss - base); }, 5);
  const got = await refPictures([big], 4);
  clearInterval(timer);
  rmSync(big, { force: true });
  assert.equal(got.length, 0, 'it is not a picture (holds)');
  assert.ok(peak < 150 * 2 ** 20, `the whole file was read first: memory rose by ${Math.round(peak / 2 ** 20)} MB`);
});

test('PIC29-15: an SVG drawing saved with a PNG ending is not drawn and handed to the model as a reference', { todo: 'P2' }, async () => {
  const d = dirOf('svgref');
  writeFileSync(join(d, 'drawing.png'), '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="red"/></svg>');
  assert.equal((await refPictures([join(d, 'drawing.png')], 4)).length, 0);
});

test('PIC29-R6 (holds): a zero-byte reference and one that is not there are passed over; an animated WebP gives one still', async () => {
  const d = dirOf('oddrefs');
  writeFileSync(join(d, 'zero.png'), '');
  const two = Buffer.concat([await sharp({ create: { width: 16, height: 16, channels: 4, background: '#f00' } }).raw().toBuffer(), await sharp({ create: { width: 16, height: 16, channels: 4, background: '#0f0' } }).raw().toBuffer()]);
  writeFileSync(join(d, 'anim.webp'), await sharp(two, { raw: { width: 16, height: 32, channels: 4, pageHeight: 16 } as never }).webp({ loop: 0, delay: [100, 100] }).toBuffer());
  const got = await refPictures([join(d, 'zero.png'), join(d, 'gone.png'), join(d, 'anim.webp')], 4);
  assert.equal(got.length, 1);
  const m = await sharp(Buffer.from(got[0], 'base64')).metadata();
  assert.deepEqual([m.format, m.width, m.height], ['png', 16, 16]);
});

// ==== The Images pane on a stand-in runner ====

type Handler = (url: string) => { status?: number; text: string } | null;
async function withPane(handler: Handler, fn: (im: any, dir: string) => Promise<void>) {
  const dir = dirOf('pane');
  mkdirSync(join(dir, 'registry'));
  mkdirSync(join(dir, 'data'));
  mkdirSync(join(dir, 'models', 'image'), { recursive: true });
  writeFileSync(join(dir, 'models', 'image', 'm.gguf'), 'x');
  writeFileSync(join(dir, 'registry', 'm.json'), JSON.stringify({ id: 'm', kind: 'image', name: 'Made-up model', about: '', licence: 'test', quant: '', minRamGB: 1, minVramGB: 0, native: 512, quality: { draft: 512, mid: 512, high: 512 }, defaults: { steps: 4, cfg: 1, sampler: 'euler', scheduler: '', negative: '' }, files: [{ role: 'model', repo: 'x/y', rev: 'main', path: 'm.gguf', bytes: 1, sha256: '0'.repeat(64) }] }));
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const out = handler(req.url!);
      if (out === null) return;
      res.writeHead(out.status ?? 200, { 'content-type': 'application/json' }).end(out.text);
    });
  });
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const im: any = new Images({ root: dir, models: join(dir, 'models'), data: join(dir, 'data'), store: new Store(join(dir, 'data')), runtimes: {}, hardware: { gpus: [], ram: 24 * GB }, sampler: {}, chatPane: { view: { state: 'disconnected' } }, fit: () => ({ level: 'ok', need: 0, free: 0, otherOn: false }) } as any);
  Object.assign(im.pane.view, { state: 'connected', model: 'm', device: 'cpu', asked: 'cpu' });
  Object.defineProperty(im.pane.worker, 'base', { get: () => base, configurable: true });
  Object.defineProperty(im.pane.worker, 'pid', { get: () => 1234, configurable: true });
  im.pane.worker.tail = () => '';
  im.decoder = 'full';
  im.restart = async () => true;
  try {
    await fn(im, dir);
  } finally {
    server.closeAllConnections();
    await new Promise(ok => server.close(ok));
  }
}
const okJob = (png: Buffer): Handler => url => (url.includes('img_gen') ? { text: JSON.stringify({ id: 'j1' }) } : { text: JSON.stringify({ status: 'completed', result: { images: [{ b64_json: png.toString('base64') }] } }) });
const working: Handler = url => (url.includes('img_gen') ? { text: JSON.stringify({ id: 'j1' }) } : { text: JSON.stringify({ status: 'working' }) });
async function draw(im: any, extra: object = {}) {
  const job = await im.generate({ prompt: 'a lighthouse on a cliff', source: 'api', quality: 'mid', drafts: 1, ...extra });
  assert.ok('id' in job, JSON.stringify(job));
  await Promise.race([job.done, sleep(20_000)]);
  return job;
}

test('PIC29-02: a picture the runner sends cut short (a whole header, half the data) is a failed picture, never a finished one in the gallery', { todo: 'P1', timeout: 40_000 }, async () => {
  await withPane(okJob(PNG512.subarray(0, Math.floor(PNG512.length / 2))), async (im, dir) => {
    const job = await draw(im);
    assert.equal(job.state, 'failed', `it ended "${job.state}" with ${job.results.length} picture kept`);
    assert.deepEqual(Object.keys(tree(join(dir, 'data', 'images'))).filter(f => f !== 'gallery.jsonl'), [], 'a file that cannot be opened whole is in the gallery folder');
  });
});

test('PIC29-11: the pictures waiting to be drawn have a limit (a burst of 500 is not all taken)', { todo: 'P2', timeout: 40_000 }, async () => {
  await withPane(working, async im => {
    const got = await Promise.all(Array.from({ length: 500 }, (_, i) => im.generate({ prompt: `a lighthouse, number ${i}`, source: 'api', quality: 'mid', drafts: 4 })));
    const taken = got.filter((r: object) => 'id' in r).length;
    await im.cancel();
    await sleep(600);
    assert.ok(taken < 500, `all ${taken} were queued, four drafts each, with no word`);
  });
});

test('PIC29-12: a linked PC\'s picture that cannot be listed (the list is read-only) leaves no file behind', { todo: 'P2', timeout: 40_000 }, async () => {
  await withPane(okJob(PNG512), async (im, dir) => {
    const g = join(dir, 'data', 'images');
    const from = { png: PNG512, modelPrompt: 'x', mode: 'custom', modelName: 'M', pc: 'Worker', seconds: 1 };
    await im.receive({ ...from, prompt: 'first one' });
    const before = Object.keys(tree(g)).sort();
    chmodSync(join(g, 'gallery.jsonl'), 0o444);
    let said = '';
    try {
      await im.receive({ ...from, prompt: 'second one' });
    } catch (e) {
      said = (e as Error).message;
    } finally {
      chmodSync(join(g, 'gallery.jsonl'), 0o666);
    }
    assert.match(said, /could not be written/, 'it says why (holds)');
    assert.deepEqual(Object.keys(tree(g)).sort(), before, 'the unlisted picture\'s file stays in the gallery folder for good');
  });
});

test('PIC29-R8 (holds): making drafts, a final and a WebP picture and deleting them leaves only the list in the folder', { timeout: 60_000 }, async () => {
  await withPane(okJob(PNG512), async (im, dir) => {
    const g = join(dir, 'data', 'images');
    const ids: string[] = [];
    for (const extra of [{}, { mode: 'blog', full: true, width: 800, height: 400 }, { quality: 'draft' }]) {
      const job = await draw(im, extra);
      assert.equal(job.state, 'done', job.error ?? '');
      ids.push(...job.results.map((p: Picture) => p.id));
    }
    const fin = await im.generate({ prompt: '', source: 'page', finalOf: ids[0] });
    await Promise.race([fin.done, sleep(20_000)]);
    ids.push(...fin.results.map((p: Picture) => p.id));
    assert.ok(Object.keys(tree(g)).length >= 9, 'pictures, originals and image sources were written');
    for (const id of ids) assert.deepEqual(await im.gallery.remove(id), []);
    assert.deepEqual(Object.keys(tree(g)), ['gallery.jsonl']);
    assert.equal((await new Gallery(g).list()).total, 0, 'and none is listed after a restart');
  });
});

test('PIC29-R2 (holds): Cancel while a drawn picture is being finished keeps no file and no list entry, and the next picture draws', { timeout: 60_000 }, async () => {
  const big = await sharp({ create: { width: 2048, height: 2048, channels: 3, background: '#996633', noise: { type: 'gaussian', mean: 128, sigma: 60 } } }).png().toBuffer();
  await withPane(okJob(big), async (im, dir) => {
    const job = await im.generate({ prompt: 'a lighthouse on a cliff', source: 'api', quality: 'mid', drafts: 1, mode: 'blog', full: true, width: 1024, height: 1024 });
    for (let i = 0; i < 20_000 && !['done', 'failed', 'finishing'].includes(job.state); i++) await sleep(1);
    if (job.state === 'finishing') await im.cancel(job.id);
    await Promise.race([job.done, sleep(20_000)]);
    await sleep(300);
    if (job.state === 'cancelled') {
      assert.equal((await im.gallery.list()).total, 0);
      assert.deepEqual(Object.keys(tree(join(dir, 'data', 'images'))).filter(f => f !== 'gallery.jsonl'), []);
    }
    const next = await draw(im, { width: 512, height: 512 });
    assert.equal(next.state, 'done', next.error ?? '');
  });
});

test('PIC29-R3 (holds): Cancel ends the picture runner\'s process within seconds, though the runner ignores a polite stop and never finishes', { timeout: 60_000 }, async () => {
  const dir = dirOf('stop');
  const script = join(dir, 'runner.mjs');
  writeFileSync(script, `import { createServer } from 'node:http';
createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(req.url.includes('img_gen') ? JSON.stringify({ id: 'j1' }) : JSON.stringify({ status: 'working' })); }); }).listen(${RUNNER_PORT}, '127.0.0.1', () => console.log('up'));
process.on('SIGTERM', () => {}); process.on('SIGINT', () => {});
`);
  mkdirSync(join(dir, 'registry'));
  mkdirSync(join(dir, 'data'));
  mkdirSync(join(dir, 'models', 'image'), { recursive: true });
  writeFileSync(join(dir, 'models', 'image', 'm.gguf'), 'x');
  writeFileSync(join(dir, 'registry', 'm.json'), JSON.stringify({ id: 'm', kind: 'image', name: 'Made-up model', about: '', licence: 'test', quant: '', minRamGB: 1, minVramGB: 0, native: 512, quality: { draft: 512, mid: 512, high: 512 }, defaults: { steps: 4, cfg: 1, sampler: 'euler', scheduler: '', negative: '' }, files: [{ role: 'model', repo: 'x/y', rev: 'main', path: 'm.gguf', bytes: 1, sha256: '0'.repeat(64) }] }));
  const im: any = new Images({ root: dir, models: join(dir, 'models'), data: join(dir, 'data'), store: new Store(join(dir, 'data')), runtimes: {}, hardware: { gpus: [], ram: 24 * GB }, sampler: {}, chatPane: { view: { state: 'disconnected' } }, fit: () => ({ level: 'ok', need: 0, free: 0, otherOn: false }) } as any);
  const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  try {
    await new Promise<void>((ok, no) => {
      child.stdout!.once('data', () => ok());
      child.once('exit', () => no(new Error('the stand-in runner ended at start')));
    });
    // The real pane and worker hold the stand-in as their runner; only the second start (there is no real runner) is left out.
    const w = im.pane.worker;
    w.child = child;
    w.port = RUNNER_PORT;
    Object.assign(w.view, { state: 'connected', model: 'm', device: 'cpu', asked: 'cpu', pid: child.pid });
    im.lastConnect = { id: 'm', asked: 'cpu', threads: 1 };
    im.decoder = 'full';
    im.connect = async () => ({ error: 'no second stand-in' });
    const job = await im.generate({ prompt: 'a lighthouse on a cliff', source: 'api', quality: 'mid', drafts: 1 });
    for (let i = 0; i < 100 && job.state !== 'drawing'; i++) await sleep(50);
    assert.equal(job.state, 'drawing');
    const t0 = Date.now();
    await im.cancel(job.id);
    while (alive(child.pid!) && Date.now() - t0 < 10_000) await sleep(50);
    assert.ok(!alive(child.pid!), 'the runner still runs 10 s after Cancel');
    assert.ok(Date.now() - t0 < 8000);
    await Promise.race([job.done, sleep(5000)]);
    assert.equal(job.state, 'cancelled');
    assert.equal((await im.gallery.list()).total, 0);
  } finally {
    if (child.pid && alive(child.pid)) child.kill('SIGKILL');
  }
});

// ==== A real TOMLIN copy on 8831: the picture, card and board routes ====

const PROJECT = '20261129-1200-abcd';
const home = join(AUDIT, 'home');
const ws = join(home, 'data', 'workspace');
const gal = join(home, 'data', 'images');
const base = `http://127.0.0.1:${PORT}`;
const NAMES = ['fox', 'boat', 'tree', 'hill', 'lake', 'moon', 'star', 'rock', 'gone', 'pond', 'reed', 'dune'];
const idOf = (name: string) => `aaaaaaaaaa${String(NAMES.indexOf(name)).padStart(2, '0')}`;
let proc: ChildProcess | null = null;
let said = '';

const get = async (path: string) => {
  const r = await fetch(base + path);
  const data = Buffer.from(await r.arrayBuffer());
  let body: any = null;
  try {
    body = JSON.parse(data.toString('utf8'));
  } catch {
    // not JSON: a picture
  }
  return { status: r.status, body, bytes: data.length, cache: r.headers.get('cache-control') ?? '' };
};
const post = async (path: string, b: unknown, o: { raw?: boolean; headers?: Record<string, string> } = {}) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...o.headers }, body: o.raw ? String(b) : JSON.stringify(b) });
  return { status: r.status, body: await r.json().catch(() => null) as any };
};
const card = (name: string, words = '', kind = 'character') => ({ kind, name, words, avoid: '', refs: [] as string[] });
const cardsNow = async () => ((await get(`/api/cards?project=${PROJECT}`)).body?.cards ?? []) as Array<{ kind: string; name: string; words: string; avoid: string; refs: string[]; pictures: string[]; folder: string }>;

before(async () => {
  mkdirSync(join(ws, 'jobs', PROJECT), { recursive: true });
  writeFileSync(join(ws, 'jobs', PROJECT, 'project.json'), JSON.stringify({ id: PROJECT, created: '2026-11-29T12:00:00.000Z', name: 'Story', folder: 'Story', team: null, answers: { statement: 'A story' } }));
  writeFileSync(join(ws, 'jobs', PROJECT, 'scope.md'), '# Scope\n');
  writeFileSync(join(ws, 'jobs', PROJECT, 'design.md'), '# Design\n');
  mkdirSync(join(ws, 'Story'), { recursive: true });
  mkdirSync(join(gal, '2026-11'), { recursive: true });
  const lines = NAMES.map(n => pic(idOf(n), { at: '2026-11-27T10:00:00.000Z', prompt: n, original: `2026-11/${n}-1-original.png`, output: `2026-11/${n}.png`, kept: true }));
  for (const p of lines) {
    writeFileSync(join(gal, p.original), PNG64);
    writeFileSync(join(gal, p.output), PNG64);
  }
  // One picture's file is gone from the folder, though the list still names it.
  rmSync(join(gal, '2026-11', 'gone.png'));
  writeFileSync(join(gal, 'gallery.jsonl'), `${lines.map(l => JSON.stringify(l)).join('\n')}\n`);
  // A clip on the Videos shelf that started from the "star" picture.
  mkdirSync(join(home, 'data', 'videos', '2026-11'), { recursive: true });
  writeFileSync(join(home, 'data', 'videos', '2026-11', 'clip-a.webm'), 'x');
  writeFileSync(join(home, 'data', 'videos', 'clips.jsonl'), `${JSON.stringify({ id: 'c1c1c1c1c1c1', at: '2026-11-27T10:00:00.000Z', prompt: 'x', seconds: 1, width: 8, height: 8, quality: 'draft', model: 'v', file: '2026-11/clip-a.webm', mime: 'video/webm', bytes: 1, tookMs: 1, who: '', chat: '', start: { path: join(gal, '2026-11', 'star.png') } })}\n`);
  writeFileSync(join(home, 'models.txt'), '');
  const env = testEnv({ TOMLIN_HOME: home, TOMLIN_PORT: String(PORT), TOMLIN_NO_TOAST: '1', TOMLIN_NO_PCLOOK: '1', TOMLIN_MODELS_FILE: join(home, 'models.txt'), TOMLIN_OPEN: '', TOMLIN_STARTUP_DIR: join(home, 'startup'), TOMLIN_DESKTOP_DIR: join(home, 'desktop'), TOMLIN_START_MENU_DIR: join(home, 'start-menu'), TOMLIN_INSTALL_ROOT: join(home, 'install'), TOMLIN_UNINSTALL_KEY: 'none' });
  proc = spawn(process.execPath, [join(ROOT, 'src', 'server.ts')], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stdout!.on('data', d => (said += d));
  proc.stderr!.on('data', d => (said += d));
  for (const t0 = Date.now(); !/is running at/.test(said); await sleep(200)) {
    if (proc.exitCode !== null) throw new Error(`The copy ended at start:\n${said}`);
    if (Date.now() - t0 > 300_000) throw new Error(`The copy did not start:\n${said}`);
  }
});

after(async () => {
  if (proc && proc.exitCode === null) {
    const gone = new Promise(r => proc!.once('exit', r));
    proc.kill();
    await gone;
  }
  rmSync(AUDIT, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
});

test('PIC29-01: a picture whose file cannot be read is never answered "200, nothing, keep for a year"', { todo: 'P1' }, async () => {
  const ok = await get('/api/images/file/2026-11/fox.png');
  assert.deepEqual([ok.status, ok.bytes], [200, PNG64.length], 'a picture that is there is served (holds)');
  const r = await get('/api/images/file/2026-11/gone.png');
  assert.ok(r.status !== 200 || r.bytes > 0, `answered ${r.status} with ${r.bytes} bytes and "${r.cache}": the browser keeps the empty picture for a year, also when the file was only held for a moment`);
});

test('PIC29-R4 (holds): no picture, card, board or sample route reads outside its folders, whatever the name says', async () => {
  for (const path of ['/api/images/file/2026-11/..%2F..%2Fsettings.json', '/api/images/file/..%2Fgallery.jsonl', '/api/images/file/2026-11%2F..%2Fgallery.jsonl', '/api/images/file/2026-11/fox.png%00.txt', '/api/images/file/%E0%A4%A']) {
    assert.equal((await get(path)).status, 404, path);
  }
  assert.equal((await get('/api/stylesamples/file?model=..%2F..%2Fimages&style=photo')).status, 404);
  assert.equal((await get('/api/images/sources?folder=..%2F..')).status, 400);
  assert.equal((await get(`/api/images/sources?folder=${encodeURIComponent(join(home, 'data'))}`)).status, 400);
  assert.equal((await get('/api/cards?project=..%2F..')).status, 404);
  assert.equal((await get('/api/board?project=..%2F..')).status, 404);
  for (const name of ['..', '../x', 'a/b', 'a\\b', 'x.', 'CON', 'a:b', '']) {
    const r = await post('/api/cards/save', { project: PROJECT, card: card(name) });
    assert.equal(r.status, 400, `"${name}" was taken as a card's name`);
  }
  assert.deepEqual(readdirSync(join(ws, 'Story')), [], 'nothing was made in the project folder');
});

test('PIC29-R9 (holds): bad bodies (not JSON, null, a list, wrong types) to every picture write route are refused in words, another site\'s page is refused, and the copy carries on', { timeout: 120_000 }, async () => {
  const routes = ['/api/images/generate', '/api/images/from-source', '/api/images/cancel', '/api/images/finalise', '/api/images/again', '/api/images/keep', '/api/images/delete', '/api/images/alt', '/api/images/enhance', '/api/images/from-chat', '/api/cards/save', '/api/cards/remove', '/api/cards/picture', '/api/board/move', '/api/board/share', '/api/faces'];
  const bodies = ['not json', 'null', '[1,2]', '"words"', '{"id":{"a":1},"ids":"x","project":5,"card":7,"chat":[],"prompt":{"x":1},"who":[],"kind":{},"name":[]}', `{"project":"${PROJECT}","card":null,"kind":null,"name":null,"picture":null,"to":null,"chat":"","prompt":null}`, `{"prompt":"${'x'.repeat(300_000)}","chat":""}`];
  for (const route of routes) for (const b of bodies) {
    const r = await post(route, b, { raw: true });
    assert.ok(r.status < 500, `${route} answered ${r.status} to ${b.slice(0, 40)}: ${JSON.stringify(r.body).slice(0, 200)}`);
    if (r.status >= 400) assert.ok(typeof r.body?.error === 'string' && !/\bat .*:\d+:\d+|[A-Z]:\\/.test(r.body.error), `${route}: ${JSON.stringify(r.body).slice(0, 200)}`);
  }
  assert.equal((await post('/api/images/delete', { ids: [idOf('rock')] }, { headers: { origin: 'http://other-site.invalid' } })).status, 403);
  const list = await get('/api/images/gallery?shelf=gallery&limit=200');
  assert.equal(list.status, 200);
  assert.ok(list.body.pictures.some((p: Picture) => p.id === idOf('rock')));
});

test('PIC29-18: "delete all in this chat" with no chat named is refused, not taken as every picture that is in no chat', { todo: 'P2' }, async () => {
  // Asked for a chat that has no pictures first, so the check below never deletes on a copy where this is fixed.
  const before = (await get('/api/images/gallery?limit=200')).body.total;
  const r = await post('/api/images/delete', { chat: '', which: 'recent' });
  assert.equal(r.status, 400, `answered ${r.status}: with which "all" it deletes every kept picture drawn by the queue, the API or in a chat since deleted (${before} here)`);
});

test('PIC29-06: a card removed and added again in another letter case (Ember, then ember) is listed', { todo: 'P1' }, async () => {
  assert.equal((await post('/api/cards/save', { project: PROJECT, card: card('Ember', 'a young red fox') })).status, 200);
  assert.equal((await post('/api/cards/remove', { project: PROJECT, kind: 'character', name: 'Ember' })).status, 200);
  const r = await post('/api/cards/save', { project: PROJECT, card: card('ember', 'a grey wolf') });
  assert.equal(r.status, 200);
  assert.equal(r.body.saved, 'ember', 'it says it was saved (holds)');
  assert.ok((await cardsNow()).some(c => c.name.toLowerCase() === 'ember'), 'saved, and in no list: its card.json sits in the old "Ember" folder, which is read as no card');
});

test('PIC29-07: a card saved from a stale editor (the card it had open is gone) never writes over another card of the name typed', { todo: 'P2' }, async () => {
  await post('/api/cards/save', { project: PROJECT, card: { ...card('Juniper', 'a tall woman in a green coat'), avoid: 'hat' } });
  await post('/api/cards/picture', { project: PROJECT, kind: 'character', name: 'Juniper', picture: idOf('fox') });
  const r = await post('/api/cards/save', { project: PROJECT, card: card('Juniper', 'a grey heron'), was: 'Ash' });
  const now = (await cardsNow()).find(c => c.name === 'Juniper')!;
  assert.ok(r.status === 409 || now.words === 'a tall woman in a green coat', `answered ${r.status}; Juniper's words are now "${now.words}", her avoid words "${now.avoid}" and ${now.refs.length} ticks`);
});

test('PIC29-08: five pictures added to one card at once are five pictures in its folder', { todo: 'P2' }, async () => {
  await post('/api/cards/save', { project: PROJECT, card: card('Rowan', 'a boy with a kite') });
  const got = await Promise.all(['boat', 'tree', 'hill', 'lake', 'moon'].map(n => post('/api/cards/picture', { project: PROJECT, kind: 'character', name: 'Rowan', picture: idOf(n) })));
  const added = got.filter(r => r.status === 200).length;
  const files = readdirSync(join(ws, 'Story', 'specialists', 'characters', 'Rowan')).filter(f => f.endsWith('.png'));
  assert.equal(files.length, added, `${added} said "added" (${[...new Set(got.map(r => r.body?.added ?? r.body?.error))].join(' | ')}), ${files.length} in the folder: each wrote over the last`);
  assert.equal(added, 5);
});

test('PIC29-20: a card\'s file holds the card only (not its folder and a list of pictures from the moment a picture was added)', { todo: 'P2' }, async () => {
  await post('/api/cards/save', { project: PROJECT, card: card('Hazel', 'a girl with a red scarf') });
  await post('/api/cards/picture', { project: PROJECT, kind: 'character', name: 'Hazel', picture: idOf('pond') });
  const file = JSON.parse(readFileSync(join(ws, 'Story', 'specialists', 'characters', 'Hazel', 'card.json'), 'utf8'));
  assert.deepEqual(Object.keys(file).sort(), ['at', 'avoid', 'kind', 'name', 'refs', 'words']);
});

test('PIC29-09: a card.json saved with a byte-order mark (Notepad, PowerShell) is still a card', { todo: 'P2' }, async () => {
  await post('/api/cards/save', { project: PROJECT, card: card('Linden', 'an old man with a cane') });
  const file = join(ws, 'Story', 'specialists', 'characters', 'Linden', 'card.json');
  writeFileSync(file, `﻿${readFileSync(file, 'utf8')}`);
  assert.ok((await cardsNow()).some(c => c.name === 'Linden'), 'the card is gone from Character sets with no word; the gallery\'s own list reads past the mark');
});

test('PIC29-10: a card with more than 40 pictures in its folder shows its newest, or says that some are not shown', { todo: 'P2' }, async () => {
  await post('/api/cards/save', { project: PROJECT, card: card('Pine forest', 'tall pines in fog', 'location') });
  const dir = join(ws, 'Story', 'specialists', 'locations', 'Pine forest');
  for (let i = 0; i < 45; i++) {
    const f = join(dir, `plate ${String(i).padStart(2, '0')}.png`);
    writeFileSync(f, PNG64);
    const t = new Date(Date.now() - (50 - i) * 60_000);
    utimesSync(f, t, t);
  }
  const r = await get(`/api/cards?project=${PROJECT}`);
  const c = r.body.cards.find((x: { name: string }) => x.name === 'Pine forest');
  assert.equal(c.pictures.length, 40, 'forty are listed (holds)');
  assert.ok(c.pictures.some((p: string) => p.endsWith('plate 44.png')) || JSON.stringify(r.body).includes('not shown') || typeof c.more === 'number', 'the five newest are left out, and nothing says so');
});

test('PIC29-13: a picture deleted while a clip started from it leaves the disk once that clip is deleted too', { todo: 'P2' }, async () => {
  const d = await post('/api/images/delete', { ids: [idOf('star')] });
  assert.equal(d.status, 200);
  assert.match(d.body.note ?? '', /start of a clip/, 'it says the file stays for the clip (holds)');
  assert.ok(existsSync(join(gal, '2026-11', 'star.png')), 'kept while the clip needs it (holds)');
  assert.equal((await post('/api/clips/delete', { id: 'c1c1c1c1c1c1' })).status, 200);
  assert.ok(!existsSync(join(gal, '2026-11', 'star.png')), 'the picture is in no list and cannot be opened, and its file stays for good');
});

test('PIC29-R1 (holds): Keep, back to Drafts and Delete are on the disk at once and read the same after a restart of the list', async () => {
  const id = idOf('reed');
  assert.equal((await post('/api/images/keep', { id, kept: false })).body.kept, false);
  assert.equal(new Gallery(gal).list(0, 200, 'drafts').then(l => l.pictures.some(p => p.id === id)) instanceof Promise, true);
  assert.ok((await new Gallery(gal).list(0, 200, 'drafts')).pictures.some(p => p.id === id));
  assert.equal((await post('/api/images/keep', { id, kept: true })).body.kept, true);
  assert.ok((await new Gallery(gal).list(0, 200, 'gallery')).pictures.some(p => p.id === id));
  const d = await post('/api/images/delete', { ids: [id, id, 'nothing', 7] });
  assert.equal(d.body.deleted, 1);
  assert.deepEqual(readdirSync(join(gal, '2026-11')).filter(f => f.startsWith('reed')), [], 'the picture and its original are gone');
  assert.ok(!(await new Gallery(gal).list(0, 200)).pictures.some(p => p.id === id));
  assert.equal((await get('/api/images/file/2026-11/reed.png')).status, 404);
  assert.equal((await post('/api/images/keep', { id, kept: true })).status, 404, 'a deleted picture cannot be kept back');
});
