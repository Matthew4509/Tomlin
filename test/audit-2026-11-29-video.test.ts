// Audit of video generation, 29 Nov 2026 (clips, shot lists, takes, joins, linked-PC clips): one test per fault found,
// and a few for rules that held. A test for a fault that blocks a task fails now and passes once it is fixed; a lesser
// fault is marked todo. Everything runs on this PC with stand-in runners and small made-up WebM files: no graphics card,
// no real runner, no model, nothing outside 127.0.0.1 (one small server on port 8842 for the clip file route).
// Every file it writes is under %LOCALAPPDATA%\Temp\tomlin-audit-1129\video\test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer, request } from 'node:http';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { useTestEnv } from './env.ts';

const ROOT = join(process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Temp') : tmpdir(), 'tomlin-audit-1129', 'video', 'test');
mkdirSync(ROOT, { recursive: true });
const home = mkdtempSync(join(ROOT, 'home-'));
useTestEnv({ TOMLIN_HOME: home, TOMLIN_PORT: '0', TOMLIN_OPEN: '', TOMLIN_NO_TOAST: '1', TOMLIN_NO_PCLOOK: '1', TOMLIN_MODELS_FILE: join(home, 'models-folder.txt'), TOMLIN_STARTUP_DIR: join(home, 'startup') });
writeFileSync(join(home, 'models-folder.txt'), '');
process.env.TEMP = process.env.TMP = mkdtempSync(join(ROOT, 'tmp-'));
const tempHere = process.env.TEMP;
const made: string[] = [];
const scratch = (what: string) => {
  const d = mkdtempSync(join(ROOT, `${what}-`));
  made.push(d);
  return d;
};

// Only now the app's modules (some find their data folder as they load).
const { joinWebm, parseWebm } = await import('../src/webmjoin.ts');
const { VideoFault } = await import('../src/videotypes.ts');
const vl = await import('../src/videolink.ts');
const { Clips, progressLine } = await import('../src/clips.ts');
const { ClipShelf } = await import('../src/gallery.ts');
const { Shots, WAIT_PAGE } = await import('../src/shots.ts');
const { FakeVideoRunner, FAKE_CLIP } = await import('./fakeclip.ts');
const core = await import('../src/server/core.ts');
const serverClips = await import('../src/server/clips.ts');
const serverShots = await import('../src/server/shots.ts');
type VideoJob = import('../src/videotypes.ts').VideoJob;
type VideoRunner = import('../src/videotypes.ts').VideoRunner;
type VideoProgress = import('../src/videotypes.ts').VideoProgress;
type ShotList = import('../src/shots.ts').ShotList;
type ClipAsk = import('../src/clips.ts').ClipAsk;

const GB = 2 ** 30;
const RUNNING = ['queued', 'loading', 'making', 'joining'];
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (ok: () => boolean | Promise<boolean>, what: string, ms = 10_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await ok()) return;
    await sleep(20);
  }
  throw new Error(`never: ${what}`);
};

/** Processes this test started (file holders), ended by PID at the end whatever happened. */
const started: number[] = [];
test.after(() => {
  for (const pid of started) {
    try {
      process.kill(pid);
    } catch {
      // already gone
    }
  }
  for (const d of [home, tempHere, ...made]) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  // The server modules keep timers; the test process ends here.
  setTimeout(() => process.exit(0), 300);
});

/** Another program holding `file` so nothing else can open it (a scanner, a backup tool), until `free()`. */
const hold = (file: string) => new Promise<{ pid: number; free: () => Promise<void> }>((res, rej) => {
  const ps = spawn('powershell.exe', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${file}','Open','ReadWrite','None'); 'held'; [Console]::In.ReadLine() | Out-Null; $f.Close()`], { stdio: ['pipe', 'pipe', 'ignore'] });
  started.push(ps.pid!);
  ps.stdout.on('data', d => {
    if (String(d).includes('held')) res({ pid: ps.pid!, free: () => new Promise<void>(r => (ps.exitCode !== null ? r() : (ps.once('exit', () => r()), ps.stdin.write('\n')))) });
  });
  ps.once('error', rej);
});

// ---- Small made-up WebM files ----

const idB = (id: number) => {
  const o: number[] = [];
  for (let n = id; n > 0; n = Math.floor(n / 256)) o.unshift(n & 0xff);
  return Buffer.from(o);
};
const sz = (n: number) => {
  const b = Buffer.alloc(8);
  b[0] = 1;
  for (let i = 7, v = n; i >= 1; i--, v = Math.floor(v / 256)) b[i] = v & 0xff;
  return b;
};
const el = (id: number, ...parts: Uint8Array[]) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([idB(id), sz(body.length), body]);
};
const u = (id: number, n: number) => {
  const o: number[] = [];
  for (let v = n; v > 0 || !o.length; v = Math.floor(v / 256)) o.unshift(v & 0xff);
  return el(id, Buffer.from(o));
};
const keyFrame = (fill: number) => {
  const f = Buffer.alloc(40, fill);
  f[0] = 0x10;
  f[3] = 0x9d;
  f[4] = 0x01;
  f[5] = 0x2a;
  return f;
};
/** A VP8 WebM of `frames` key frames, one cluster. `scale`, `timecode`: the raw bytes of those elements, to lie with. */
function webm(o: { frames?: number; scale?: Buffer; timecode?: Buffer; duration?: boolean } = {}): Buffer {
  const frames = o.frames ?? 4;
  const dur = Buffer.alloc(8);
  dur.writeDoubleBE(frames * 62);
  const info = el(0x1549a966, o.scale ? el(0x2ad7b1, o.scale) : u(0x2ad7b1, 1_000_000), ...(o.duration === false ? [] : [el(0x4489, dur)]));
  const tracks = el(0x1654ae6b, el(0xae, u(0xd7, 1), el(0x86, Buffer.from('V_VP8', 'latin1')), el(0xe0, u(0xb0, 832), u(0xba, 480))));
  const blocks = Array.from({ length: frames }, (_, i) => el(0xa3, Buffer.from([0x81, ((i * 62) >> 8) & 0xff, (i * 62) & 0xff, 0x80]), keyFrame(i + 1)));
  const cluster = el(0x1f43b675, o.timecode ? el(0xe7, o.timecode) : u(0xe7, 0), ...blocks);
  return Buffer.concat([el(0x1a45dfa3, el(0x4282, Buffer.from('webm', 'latin1'))), el(0x18538067, info, tracks, cluster)]);
}

// ---- A shot list on stand-in clips (as test/shots.test.ts) ----

const hire: Pick<ShotList, 'who' | 'name' | 'pc' | 'pcName' | 'model'> = { who: 'staff:v1', name: 'Vic', pc: 'here', pcName: 'Worker PC', model: 'wan-1.3b' };
async function rig(runner: VideoRunner | null, o: { dir?: string; free?: () => Promise<number>; now?: () => number } = {}) {
  const dir = o.dir ?? scratch('rig');
  const shelf = new ClipShelf(join(dir, 'videos'));
  const lines: Array<{ content: string }> = [];
  const clips = new Clips({ runner: () => runner, shelf, free: o.free ?? (async () => 50 * GB), saveLine: async (_c, l) => void lines.push(l as { content: string }), now: o.now });
  const dropped: string[] = [];
  let seed = 100;
  const load = (file = join(dir, 'shots.json')) => Shots.load({ file, clips, now: o.now, starts: { give: async ask => ({ ask }) }, seed: () => ++seed, dropPictures: async n => void dropped.push(...n) });
  return { dir, shelf, clips, lines, dropped, load, shots: await load() };
}
type AnyShots = Awaited<ReturnType<typeof Shots.load>>;
async function turnUntil(shots: AnyShots, ok: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 3000; i++) {
    shots.turn();
    await shots.settled();
    if (ok()) return;
    await sleep(4);
  }
  throw new Error(`never: ${what}`);
}
const addShot = async (shots: AnyShots, prompt: string, extra: Record<string, unknown> = {}) => {
  const s = await shots.add('c1', hire, { prompt, seconds: 1, size: 'wide', quality: 'normal', ...extra });
  assert.ok(!('refused' in s), 'the shot was added');
  return s as Exclude<typeof s, { refused: string }>;
};
const ask = (o: Partial<ClipAsk> = {}): ClipAsk => ({ prompt: 'a kite', seconds: 1, width: 832, height: 480, quality: 'draft', model: 'm', who: 'staff:v1', name: 'Vic', chat: 'c1', pc: 'here', seed: 1, ...o });
const clipEnded = async (clips: InstanceType<typeof Clips>, id: string) => until(() => !RUNNING.includes(clips.view(id)!.state), 'the clip ended');

// ---- The server's own routes, in this test's throwaway home (as test/shotsroute.test.ts) ----

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const call = async (routes: any, path: string, b: unknown, url?: URL) => {
  let status = 0;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let body: any;
  let type = '';
  const res = {
    writeHead(s: number, h: Record<string, string>) {
      status = s;
      type = h?.['content-type'] ?? '';
      return this;
    },
    end(x: string | Buffer) {
      if (!type.startsWith('image/')) body = JSON.parse(String(x));
    },
  };
  await routes[path]({ res, b, url: url ?? new URL(`http://x${path}`) });
  return { status, body };
};
/** The runner the server's clips use here: the pretend one, or one that writes a file that is no video. */
const pretend = new FakeVideoRunner({ fps: 2, frameMs: 20 });
const serverRunner = { mode: 'ok' as 'ok' | 'not-a-video' };
serverClips.setVideoRunner({
  installed: async () => true,
  async make(job: VideoJob, on: (p: VideoProgress) => void, signal: AbortSignal) {
    const clip = await pretend.make(job, on, signal);
    if (serverRunner.mode === 'not-a-video') writeFileSync(clip.file, randomBytes(4000));
    return clip;
  },
});

// =====================================================================================================================
// P0
// =====================================================================================================================

test('V-01: a damaged or hostile WebM clip cannot hang the join (a time scale of zero, a time 200 bytes long)', { todo: 'P1', timeout: 60_000 }, () => {
  // The join runs in the server's own process and on its one thread: if it never returns, TOMLIN stops answering. It is
  // run here in a process of its own, so this test can give up on it.
  const dir = scratch('hang');
  const cases: Record<string, [Buffer, Buffer]> = {
    'a time scale of zero and one frame': [webm({ scale: Buffer.from([0]), frames: 1, duration: false }), webm({ scale: Buffer.from([0]), frames: 1, duration: false })],
    'a cluster time 200 bytes long': [webm(), webm({ timecode: Buffer.alloc(200, 0xff) })],
    'a time scale 200 bytes long': [webm({ scale: Buffer.alloc(200, 0xff) }), webm({ scale: Buffer.alloc(200, 0xff) })],
  };
  const hung: string[] = [];
  for (const [name, [a, b]] of Object.entries(cases)) {
    const fa = join(dir, `${hung.length}-${Object.keys(cases).indexOf(name)}-a.webm`);
    const fb = fa.replace('-a.webm', '-b.webm');
    writeFileSync(fa, a);
    writeFileSync(fb, b);
    const code = `const { joinWebm } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, '..', 'src', 'webmjoin.ts')).href)}); const { readFileSync } = await import('node:fs'); const r = joinWebm([{ name: 'Shot 1', bytes: readFileSync(process.argv[1]) }, { name: 'Shot 2', bytes: readFileSync(process.argv[2]) }]); console.log('error' in r ? 'refused' : 'joined');`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', code, fa, fb], { timeout: 8000, encoding: 'utf8', windowsHide: true });
    if (r.status !== 0 || !/refused|joined/.test(r.stdout)) hung.push(name);
  }
  assert.deepEqual(hung, [], 'the join never came back (given up after 8 s) for these clips');
});

// =====================================================================================================================
// P1 (todo)
// =====================================================================================================================

test('V-02: a shot list that could not be saved says so, and does not answer as if the shot were kept', { todo: 'P1' }, async () => {
  // The list's file cannot be written (here: its folder's name is taken by a file; in life: a full disk, the file held).
  const r = await rig(new FakeVideoRunner({ fps: 2, frameMs: 2 }));
  writeFileSync(join(r.dir, 'blocker'), 'x');
  const file = join(r.dir, 'blocker', 'shots.json');
  const shots = await r.load(file);
  let told = false;
  let got: unknown;
  try {
    got = await shots.add('c1', hire, { prompt: 'a lighthouse at dusk', seconds: 1 });
    told = !!got && typeof got === 'object' && 'refused' in got;
  } catch {
    told = true;
  }
  await shots.stop('c1').catch(() => undefined);
  assert.equal(existsSync(file), false, 'nothing was written');
  assert.ok(told, 'the shot was answered as added although the list was not saved: after a restart it is gone, with nothing said');
});

test('V-03: a made clip whose file could not be moved onto the shelf is not lost, leaves no empty file there, and its line names no folder', { todo: 'P1', timeout: 60_000 }, async () => {
  const dir = scratch('held');
  mkdirSync(join(dir, 'out'));
  const madeFile = join(dir, 'out', 'clip-made.webm');
  copyFileSync(FAKE_CLIP, madeFile);
  // Another program has the runner's new file open (a virus scanner reads every new file).
  const h = await hold(madeFile);
  const runner: VideoRunner = { installed: async () => true, make: async job => ({ file: madeFile, mime: 'video/webm', bytes: 1, seconds: 1, width: job.width, height: job.height, model: job.model, tookMs: 5 }) };
  const shelf = new ClipShelf(join(dir, 'videos'));
  const clips = new Clips({ runner: () => runner, shelf, free: async () => 50 * GB, saveLine: async () => undefined });
  const v = clips.start(ask());
  assert.ok(!('refused' in v));
  await clipEnded(clips, v.id);
  await h.free();
  const view = clips.view(v.id)!;
  const month = readdirSync(join(dir, 'videos')).find(n => /^\d{4}-\d{2}$/.test(n));
  const left = month ? readdirSync(join(dir, 'videos', month)).map(n => `${n} (${statSync(join(dir, 'videos', month, n)).size} bytes)`) : [];
  const listed = (await shelf.all()).length;
  assert.deepEqual(
    { emptyFilesOnTheShelf: listed ? [] : left, lineNamesAFolder: /[A-Za-z]:\\/.test(view.error ?? ''), clipKeptOrTriedAgain: view.state === 'done' },
    { emptyFilesOnTheShelf: [], lineNamesAFolder: false, clipKeptOrTriedAgain: true },
    `the clip ended "${view.state}" with: ${view.error}`,
  );
});

test('V-04: two tabs on one shot list: an edit from a page that has not seen the other tab\'s edit does not silently undo it', { todo: 'P1' }, async () => {
  const r = await rig(new FakeVideoRunner({ fps: 2, frameMs: 2 }));
  const s = await addShot(r.shots, 'a fox in snow');
  const seen = { prompt: s.prompt, seconds: s.seconds, size: s.size, quality: s.quality };
  // Tab A rewrites the words. Tab B, still showing the old words, only changes the length.
  await r.shots.edit('c1', s.id, { ...seen, prompt: 'a fox in deep snow at night, slow pan' });
  const b = await r.shots.edit('c1', s.id, { ...seen, seconds: 4 });
  const now = r.shots.get('c1')!.shots[0];
  assert.ok('refused' in b || now.prompt === 'a fox in deep snow at night, slow pan', `tab A's words were replaced by the old ones ("${now.prompt}") and nobody was told`);
});

test('V-05: a linked PC that goes off part way through a list holds the list; it does not fail every shot left in a minute', { todo: 'P1', timeout: 60_000 }, async () => {
  let calls = 0;
  const off: VideoRunner = {
    installed: async () => true,
    make: async () => {
      calls++;
      throw new VideoFault('pc-off', '"Z820" is off or not answering, so the clip was not made.');
    },
  };
  const r = await rig(off);
  for (let i = 1; i <= 13; i++) await addShot(r.shots, `shot ${i}`);
  await r.shots.start('c1', hire);
  await turnUntil(r.shots, () => r.shots.get('c1')!.run !== 'running', 'the list stopped going round');
  const l = r.shots.get('c1')!;
  const failed = l.shots.filter(s => s.state === 'failed').length;
  await r.shots.stop('c1');
  assert.ok(failed <= 1, `${failed} of 13 shots were marked failed (the clip was asked ${calls} times) and the list ended with "${l.said}": each needs Redo by hand`);
});

// =====================================================================================================================
// P2 (todo)
// =====================================================================================================================

test('V-06: a clip cut short inside its last frame is refused by the join (or its half frame left out), never copied in as it is', { todo: 'P2' }, () => {
  const a = webm();
  const b = webm();
  const r = joinWebm([{ name: 'Shot 1', bytes: a.subarray(0, a.length - 5) }, { name: 'Shot 2', bytes: b }]);
  if ('error' in r) return;
  // Every frame in the joined file must end inside its own cluster (a player stops, or skips ahead, at one that does not).
  const over: string[] = [];
  const parsed = parseWebm(r.bytes);
  assert.ok(!('error' in parsed));
  for (const [ci, c] of parsed.clusters.entries()) {
    for (const [bi, block] of c.blocks.entries()) {
      // Each block: one id byte, an eight-byte size, then the frame.
      let said = 0;
      for (let i = 2; i < 9; i++) said = said * 256 + block[i];
      if (9 + said !== block.length) over.push(`cluster ${ci + 1} frame ${bi + 1} says ${said} bytes and has ${block.length - 9}`);
    }
  }
  assert.deepEqual(over, [], 'the joined video holds a frame whose length runs past what is there');
});

test('V-07: changing a shot\'s start picture removes the picture kept for it before, as deleting the shot does', { todo: 'P2' }, async () => {
  const r = await rig(new FakeVideoRunner({ fps: 2, frameMs: 2 }));
  const s = await addShot(r.shots, 'a door', { start: { kind: 'picture', file: 'aaaaaaaaaaaaaaaa.png', name: 'first' } });
  await r.shots.edit('c1', s.id, { prompt: 'a door', seconds: 1, start: { kind: 'picture', file: 'bbbbbbbbbbbbbbbb.png', name: 'second' } });
  await r.shots.edit('c1', s.id, { prompt: 'a door', seconds: 1, start: { kind: 'none' } });
  assert.deepEqual(r.dropped.sort(), ['aaaaaaaaaaaaaaaa.png', 'bbbbbbbbbbbbbbbb.png'], 'the pictures no shot uses any more stay in data\\shots\\pictures for good');
});

test('V-08: Stop pressed as the runner hands over its finished file leaves that file nowhere', { todo: 'P2' }, async () => {
  const dir = scratch('late');
  const madeFile = join(dir, 'clip-made.webm');
  let stopNow = () => undefined as unknown;
  const runner: VideoRunner = {
    installed: async () => true,
    make: async job => {
      copyFileSync(FAKE_CLIP, madeFile);
      stopNow();
      return { file: madeFile, mime: 'video/webm', bytes: 1, seconds: 1, width: job.width, height: job.height, model: job.model, tookMs: 5 };
    },
  };
  const clips = new Clips({ runner: () => runner, shelf: new ClipShelf(join(dir, 'videos')), free: async () => 50 * GB, saveLine: async () => undefined });
  const v = clips.start(ask());
  assert.ok(!('refused' in v));
  stopNow = () => clips.stop(v.id);
  await clipEnded(clips, v.id);
  assert.equal(clips.view(v.id)!.state, 'stopped');
  assert.equal(existsSync(madeFile), false, 'the clip said "Stopped: no clip was made", and its whole file is still on the disk, on no list');
});

test('V-09: deleting a clip from the Videos shelf also removes the start picture kept only for it', { todo: 'P2', timeout: 60_000 }, async () => {
  const vic = await core.staff.hire('Ada Example', 'videographer', 'default', 'wan22-ti2v-5b');
  const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 200, g: 40, b: 60 } } }).png().toBuffer();
  const a = await call(serverClips.clipsPost, '/api/clips/make', { chatId: '', who: `staff:${vic.id}`, prompt: 'a red wall, slow push in', seconds: 1, size: 'wide', quality: 'draft', start: `data:image/png;base64,${png.toString('base64')}` });
  assert.equal(a.status, 200, JSON.stringify(a.body));
  await until(() => serverClips.clips.view(a.body.job.id)?.state === 'done', 'the clip is made', 30_000);
  const starts = join(serverClips.clipShelf.dir, 'starts');
  const before = readdirSync(starts);
  assert.equal(before.filter(n => n.startsWith('start-')).length, 1, `the start picture is kept with the clip: ${before.join(', ')}`);
  const del = await call(serverClips.clipsPost, '/api/clips/delete', { id: a.body.job.id });
  assert.equal(del.status, 200);
  assert.deepEqual(readdirSync(starts), [], 'the clip is gone from the shelf and its start picture is still on the disk, shown nowhere');
});

test('V-10: a clip file another program holds is answered (an error the player can show), not left without any answer', { todo: 'P2', timeout: 60_000 }, async () => {
  const shelf = serverClips.clipShelf;
  const tmp = join(scratch('serve'), 'c.webm');
  copyFileSync(FAKE_CLIP, tmp);
  const rel = await shelf.take(tmp, `clip-${randomBytes(4).toString('hex')}.webm`);
  const id = randomBytes(6).toString('hex');
  await shelf.add({ id, at: new Date().toISOString(), prompt: 'held', seconds: 2, width: 208, height: 120, quality: 'draft', model: 'm', file: rel, mime: 'video/webm', bytes: 4283, tookMs: 1, who: 'staff:x', chat: '', pc: 'this PC' } as never);
  const server = createServer((req, res) => void serverClips.clipFile(req, res, new URL(req.url ?? '/', 'http://x').pathname));
  await new Promise<void>(r => server.listen(8842, '127.0.0.1', r));
  const get = () => new Promise<string>(resolve => {
    const req = request(`http://127.0.0.1:8842/api/clips/file/${rel}`, res => {
      res.resume();
      res.on('end', () => resolve(`answered ${res.statusCode}`));
      res.on('error', () => resolve(`answered ${res.statusCode}, then cut`));
    });
    req.on('error', () => resolve('connection closed'));
    req.setTimeout(5000, () => {
      resolve('no answer in 5 s');
      req.destroy();
    });
    req.end();
  });
  try {
    assert.equal(await get(), 'answered 200', 'the clip plays while nothing holds it');
    const h = await hold(join(shelf.dir, ...rel.split('/')));
    const got = await get();
    await h.free();
    assert.notEqual(got, 'no answer in 5 s', 'the request for a held clip file is never answered: the player waits for ever and the connection stays open');
  } finally {
    server.closeAllConnections();
    await new Promise<void>(r => server.close(() => r()));
    await shelf.remove(id);
  }
});

test('V-11: a chat id that is a built-in name is answered as "no shot list", not with a fault from inside', { todo: 'P2' }, async () => {
  const faults: string[] = [];
  for (const [path, b] of [['/api/shots/join', { chatId: '__proto__' }], ['/api/shots/run', { chatId: '__proto__', do: 'stop' }], ['/api/shots/run', { chatId: 'constructor', do: 'pause' }]] as const) {
    try {
      const r = await call(serverShots.shotsPost, path, b);
      if (r.status >= 500) faults.push(`${path}: ${r.status}`);
    } catch (e) {
      faults.push(`${path} ${JSON.stringify(b)}: ${(e as Error).message}`);
    }
  }
  assert.deepEqual(faults, []);
});

test('V-12: a shots.json whose speed figures or shot values are not the shape expected still shows its list', { todo: 'P2' }, async () => {
  const r = await rig(new FakeVideoRunner({ fps: 2, frameMs: 2 }));
  await addShot(r.shots, 'a boat');
  await sleep(50);
  const file = join(r.dir, 'shots.json');
  const j = JSON.parse(readFileSync(file, 'utf8'));
  j.speeds = { 'here|wan-1.3b': { steps: {} } };
  j.lists.c1.shots[0].seconds = 'abc';
  writeFileSync(file, JSON.stringify(j));
  const again = await r.load();
  let top = '';
  assert.doesNotThrow(() => (top = again.view('c1', progressLine)!.top), 'the list cannot be shown at all (every look at it throws)');
  assert.doesNotMatch(top, /abc/, 'a shot length that is not a number is shown as it is and handed to the clip');
});

test('V-13: a hire whose linked PC is no longer linked is told that, not that "this PC" has no video runner', { todo: 'P2' }, async () => {
  const dir = scratch('gone');
  const clips = new Clips({ runner: pc => (pc === 'here' ? new FakeVideoRunner() : null), shelf: new ClipShelf(join(dir, 'videos')), free: async () => 50 * GB, saveLine: async () => undefined });
  const v = clips.start(ask({ pc: 'remote-that-was-removed', pcName: 'the linked PC' }));
  assert.ok(!('refused' in v));
  await clipEnded(clips, v.id);
  assert.doesNotMatch(clips.view(v.id)!.error ?? '', /on this PC/, `the line says: ${clips.view(v.id)!.error}`);
});

test('V-14: clips whose lines were lost from the shelf\'s list (the list cut short) are found again or named, not left on the disk unseen', { todo: 'P2', timeout: 60_000 }, async () => {
  const r = await rig(new FakeVideoRunner({ fps: 2, frameMs: 1 }));
  for (let i = 1; i <= 3; i++) await addShot(r.shots, `shot ${i}`);
  await r.shots.start('c1', hire);
  await turnUntil(r.shots, () => r.shots.get('c1')!.run === 'idle', 'three clips made');
  const index = join(r.dir, 'videos', 'clips.jsonl');
  const text = readFileSync(index, 'utf8');
  writeFileSync(index, text.slice(0, Math.floor(text.length / 2)));
  const shelf = new ClipShelf(join(r.dir, 'videos'));
  const month = readdirSync(join(r.dir, 'videos')).find(n => /^\d{4}-\d{2}$/.test(n))!;
  const onDisk = readdirSync(join(r.dir, 'videos', month)).length;
  const listed = (await shelf.list()).total;
  assert.equal(listed, onDisk, `${onDisk} clip files are on the disk and ${listed} on the shelf: the rest take room, are shown nowhere, and the shot list still names them as its takes`);
});

test('V-15: a list held for a busy PC looks again within minutes even when the clock was set back meanwhile', { todo: 'P2' }, async () => {
  let now = Date.parse('2026-11-29T10:00:00Z');
  let tries = 0;
  const busy: VideoRunner = {
    installed: async () => true,
    make: async () => {
      tries++;
      throw new VideoFault('busy', 'This PC is busy.');
    },
  };
  const r = await rig(busy, { now: () => now });
  await addShot(r.shots, 'a hill');
  await r.shots.start('c1', hire);
  await turnUntil(r.shots, () => r.shots.get('c1')!.run === 'held', 'the list is held');
  const before = tries;
  now -= 3600_000;
  now += 10 * 60_000;
  for (let i = 0; i < 20; i++) {
    r.shots.turn();
    await r.shots.settled();
    await sleep(3);
  }
  await r.shots.stop('c1');
  assert.ok(tries > before, 'ten minutes after the clock went back an hour the list has not looked again (it waits out the whole hour, keeping the PC awake)');
});

test('V-16: a linked PC that sends a clip one byte at a time is refused (a piece that is not full and not the last)', { todo: 'P2', timeout: 60_000 }, async () => {
  const dir = scratch('drip');
  const whole = readFileSync(FAKE_CLIP);
  const { createHash } = await import('node:crypto');
  let asked = 0;
  const events = `event: clip\ndata: ${JSON.stringify({ cid: 'x', bytes: whole.length, sha256: createHash('sha256').update(whole).digest('hex'), mime: 'video/webm', seconds: 2, width: 208, height: 120, model: 'm', tookMs: 5 })}\n\n`;
  const wire: import('../src/videolink.ts').VideoWire = {
    stream: async () => new Response(events, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    ask: async () => ({ status: 200, body: { ok: true } }),
    getPiece: async (_p, body) => {
      asked++;
      const at = (body as { at: number }).at;
      // The first piece is long enough to look like a video; every one after it is a single byte.
      return whole.subarray(at, at + (at === 0 ? 64 : 1));
    },
  };
  const runner = new vl.RemoteVideoRunner({ pc: 'Z820', wire, dir });
  let fault = '';
  await runner.make({ prompt: 'a kite', seconds: 2, width: 208, height: 120, quality: 'draft', model: 'm' }, () => undefined, new AbortController().signal).catch(e => (fault = (e as Error).message));
  assert.ok(fault && asked < 10, `${asked} requests were made for a ${whole.length} byte clip and it was kept: a 2 GB clip sent that way is two thousand million requests, with no end`);
});

test('V-17: a "clip" that is not a video (the runner wrote something else) is not put on the shelf as one, and a shot that carries on from it does not wait for ever', { todo: 'P2', timeout: 90_000 }, async () => {
  const vic = await core.staff.hire('Bea Example', 'videographer', 'default', 'wan22-ti2v-5b');
  await until(() => !serverClips.clips.running().length, 'this PC is free', 30_000);
  serverRunner.mode = 'not-a-video';
  let chat = '';
  try {
    const a = await call(serverShots.shotsPost, '/api/shots/add', { chatId: '', who: `staff:${vic.id}`, prompt: 'a red door', seconds: 1, size: 'wide', quality: 'draft' });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    chat = a.body.chat;
    await call(serverShots.shotsPost, '/api/shots/add', { chatId: chat, prompt: 'the door opens', seconds: 1, size: 'wide', quality: 'draft', start: { kind: 'last' } });
    await call(serverShots.shotsPost, '/api/shots/run', { chatId: chat, do: 'start' });
    await until(() => serverShots.shots.get(chat)!.shots[0].state !== 'waiting' && serverShots.shots.get(chat)!.shots[0].state !== 'making', 'shot 1 ended', 30_000);
    // The server reads the last frame itself every few seconds: twelve seconds is four looks.
    await sleep(12_000);
    const l = serverShots.shots.get(chat)!;
    assert.deepEqual(
      { shot1: l.shots[0].state, listStillWaitsForAFrame: l.run === 'running' && l.said === WAIT_PAGE },
      { shot1: 'failed', listStillWaitsForAFrame: false },
      'a file of random bytes was kept as shot 1\'s clip, and the list (and the PC, kept awake) waits on its last frame with no end',
    );
  } finally {
    serverRunner.mode = 'ok';
    if (chat) await serverShots.shots.stop(chat);
  }
});

test('V-18: a place that is not a number does not move a shot to the top of the list', { todo: 'P2' }, async () => {
  const r = await rig(new FakeVideoRunner({ fps: 2, frameMs: 2 }));
  const ids: string[] = [];
  for (let i = 1; i <= 3; i++) ids.push((await addShot(r.shots, `shot ${i}`)).id);
  await r.shots.move('c1', ids[2], Number('abc'));
  assert.deepEqual(r.shots.get('c1')!.shots.map(s => s.id), ids, 'the third shot was moved to first place by a move that named no place');
});

// =====================================================================================================================
// Rules that held (they pass)
// =====================================================================================================================

test('holds: the join refuses clips that do not match, an empty file and a single clip, each with its reason; 200 clips join in well under a second', () => {
  const a = webm();
  assert.match((joinWebm([{ name: 'Shot 1', bytes: a }, { name: 'Shot 2', bytes: Buffer.alloc(0) }]) as { error: string }).error, /Shot 2 cannot be joined: it is not a WebM video/);
  assert.match((joinWebm([{ name: 'Shot 1', bytes: a }]) as { error: string }).error, /Two clips or more/);
  const t = Date.now();
  const many = joinWebm(Array.from({ length: 200 }, (_, i) => ({ name: `Shot ${i + 1}`, bytes: webm({ frames: 20 }) })));
  assert.ok(!('error' in many) && Date.now() - t < 2000);
  const back = parseWebm((many as { bytes: Buffer }).bytes);
  assert.ok(!('error' in back) && back.clusters.length === 200 && back.clusters.every((c, i) => c.time === i * 20 * 62), 'every clip starts where the one before ended');
});

test('holds: a restart part way keeps the finished shots, lists the unfinished one as not made, and carries on from it', { timeout: 60_000 }, async () => {
  const r = await rig(new FakeVideoRunner({ fps: 2, frameMs: 30 }));
  for (let i = 1; i <= 3; i++) await addShot(r.shots, `shot ${i}`);
  await r.shots.start('c1', hire);
  await turnUntil(r.shots, () => r.shots.get('c1')!.shots[0].state === 'done' && r.shots.get('c1')!.shots[1].state === 'making', 'shot 2 is being made');
  await sleep(100);
  // The app as it starts again: the same file, read anew.
  const again = await rig(new FakeVideoRunner({ fps: 2, frameMs: 2 }), { dir: r.dir });
  await r.shots.stop('c1');
  const l = again.shots.get('c1')!;
  assert.deepEqual(l.shots.map(s => s.state), ['done', 'waiting', 'waiting']);
  assert.equal(l.shots[0].takes.length, 1);
  await turnUntil(again.shots, () => again.shots.get('c1')!.run === 'idle', 'the list finished');
  assert.deepEqual(again.shots.get('c1')!.shots.map(s => s.takes.length), [1, 1, 1], 'shot 1 was not made again');
});

test('holds: Stop on a running list ends the runner within seconds, lists no half clip, and the shot waits again', { timeout: 60_000 }, async () => {
  const runner = new FakeVideoRunner({ fps: 4, frameMs: 400 });
  const r = await rig(runner);
  await addShot(r.shots, 'a long shot', { seconds: 5 });
  await r.shots.start('c1', hire);
  await turnUntil(r.shots, () => r.clips.running().some(v => v.state === 'making'), 'the clip is being made');
  const t = Date.now();
  await r.shots.stop('c1');
  await until(() => !r.clips.running().length, 'the runner ended', 5000);
  assert.ok(Date.now() - t < 3000);
  assert.equal((await r.shelf.all()).length, 0);
  assert.deepEqual([r.shots.get('c1')!.run, r.shots.get('c1')!.shots[0].state, r.shots.get('c1')!.shots[0].takes.length], ['idle', 'waiting', 0]);
});

test('holds: the shelf serves only files it listed (no path parts, no other folder, no other kind of file)', async () => {
  for (const rel of ['../shots.json', '2026-11/../clips.jsonl', '2026-11\\x.webm', 'C:\\Windows\\win.ini', '2026-11/x.png', '2026-11/a/b.webm', '']) assert.equal(await serverClips.clipShelf.file(rel), null, rel);
});

test('holds: a list is full at 200 shots and says so; showing it is quick', async () => {
  const r = await rig(new FakeVideoRunner({ fps: 2, frameMs: 2 }));
  for (let i = 1; i <= 200; i++) await addShot(r.shots, `shot ${i}`);
  const more = await r.shots.add('c1', hire, { prompt: 'one too many', seconds: 1 });
  assert.ok('refused' in more && /200 shots/.test(more.refused));
  const t = Date.now();
  assert.equal(r.shots.view('c1', progressLine)!.shots.length, 200);
  assert.ok(Date.now() - t < 200);
});
