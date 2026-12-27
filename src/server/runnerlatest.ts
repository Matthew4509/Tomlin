// Newer llama.cpp runners on this PC (Windows): Check now asks llama.cpp's GitHub for its newest build, Install downloads
// one per device (each file checked by SHA-256, as the pinned runners are), Use it puts it first for its device, Go back
// takes it away again (the shipped runners are never touched). The plain parts are src/runnerlatest.ts; the Updates page
// draws it (public/update.js). Also: which kinds of model this PC's runners read (src/runnerarch.ts), for the Hugging Face
// download page.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { writeAtomic } from '../atomic.ts';
import { log } from '../log.ts';
import { type Progress } from '../download.ts';
import { buildOf, pinKey, pinWhy, type Device, type RuntimePin } from '../runtimes.ts';
import { DEVICES, isLatestId, LATEST_IDS, newerThan, newestRelease, pinsForPc, pinsOfRelease, RELEASES_URL } from '../runnerlatest.ts';
import { archsIn } from '../runnerarch.ts';
import { latestHint } from '../runnerneed.ts';
import { hardware, json, latest, LATEST_FILE, runtimes, store, type Routes } from './core.ts';
import { runners } from './panes.ts';
import { answeringBusy } from './answering.ts';
import { unsafeWhy } from './runnercheck.ts';

interface Check {
  at: number;
  build: string;
  published: string;
  offer: Partial<Record<Device, RuntimePin>>;
  error: string;
  /** A failed look: until when the refusal's pointer takes it as the answer, not asking GitHub again (failKeptMs). */
  keptUntil?: number;
}
let last: Check | null = null;
let asking: Promise<Check> | null = null;

/** How long a look at GitHub is kept: Check now asks again after a minute, the refusal's pointer after an hour. */
const CHECK_KEPT_MS = 60_000;
const HINT_KEPT_MS = 60 * 60_000;
/** A failed look is kept for the refusal's pointer this long, so each refused load does not wait on GitHub again. */
const FAIL_KEPT_MS = 5 * 60_000;

/**
 * How long a failed look is kept (ms): FAIL_KEPT_MS, or until GitHub's own rate limit lifts when it turned this PC away
 * (Retry-After in seconds, else X-RateLimit-Reset as a time in seconds), never more than an hour.
 */
export function failKeptMs(status: number, headers: Pick<Headers, 'get'> | null, now = Date.now()): number {
  let wait = 0;
  if (headers && (status === 403 || status === 429)) {
    const after = Number(headers.get('retry-after'));
    const reset = Number(headers.get('x-ratelimit-reset'));
    if (Number.isFinite(after) && after > 0) wait = after * 1000;
    else if (Number.isFinite(reset) && reset > 0) wait = reset * 1000 - now;
  }
  return Math.min(HINT_KEPT_MS, Math.max(FAIL_KEPT_MS, wait));
}

/** Asks llama.cpp's GitHub for its newest build, and what of it this PC can use. Never throws: a fault is kept as `error`. */
export function checkLatest(fetchList: typeof fetch = fetch, timeoutMs = 20_000): Promise<Check> {
  asking ??= (async (): Promise<Check> => {
    let kept = FAIL_KEPT_MS;
    try {
      const r = await fetchList(RELEASES_URL, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'TOMLIN' }, signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) kept = failKeptMs(r.status, r.headers);
      if (!r.ok) throw new Error(r.status === 403 || r.status === 429 ? 'GitHub is turning this PC away for asking too often just now: try again in an hour' : `GitHub answered ${r.status}`);
      const rel = newestRelease(await r.json());
      if (!rel) throw new Error('llama.cpp\'s GitHub lists no build just now');
      const offer = pinsForPc(pinsOfRelease(rel, shippedPins()), hardware.gpus, hardware.nvidiaDriver ?? null);
      last = { at: Date.now(), build: rel.build, published: rel.published, offer, error: '' };
    } catch (e) {
      const why = (e as Error).name === 'TimeoutError' ? 'GitHub took too long to answer' : (e as Error).message;
      last = { at: Date.now(), build: last?.build ?? '', published: last?.published ?? '', offer: last?.offer ?? {}, error: `${why.replace(/\.$/, '')}. Check the internet connection, then press Check now again.`, keptUntil: Date.now() + kept };
    }
    return last;
  })().finally(() => {
    asking = null;
  });
  return asking;
}

const shippedPins = (): Record<string, RuntimePin> => Object.fromEntries(Object.entries(runtimes.pins).filter(([id]) => !isLatestId(id)));

/** The newest llama.cpp build installed here for a device (any runner of it, latest ones too), or ''. */
function newestHere(device: Device): string {
  const builds = Object.keys(runtimes.pins).filter(id => runtimes.pins[id].engine === 'llama' && runtimes.pins[id].device === device && runtimes.installedPin(id)).map(id => runtimes.buildOfPin(id));
  return builds.sort((a, b) => Number(b.slice(1)) - Number(a.slice(1)))[0] ?? '';
}

/** A download of a latest runner: how far it is, or how it ended. */
const getting = new Map<Device, { build: string; got: number; bytes: number; checking: boolean; error: string | null; done: boolean; stop: AbortController }>();

/** The models loaded (or loading) on runner `id` here, and whether one of them is answering. */
function onPin(id: string) {
  const panes = runners.filter(p => p.view.pin === id && (p.view.state === 'connected' || p.view.state === 'loading'));
  return { panes, answering: panes.filter(p => answeringBusy(p)) };
}

const answeringWords = (names: string[]) => `${names.join(' and ')} ${names.length > 1 ? 'are' : 'is'} answering on that runner now. Wait for ${names.length > 1 ? 'them' : 'it'} to finish, then try again.`;

/** Lets go of the models loaded on `id` that are not answering; refuses (words) when one is answering. */
async function letGoOf(id: string): Promise<string> {
  const on = onPin(id);
  if (on.answering.length) return answeringWords(on.answering.map(p => p.view.modelName ?? p.view.model ?? 'A model'));
  for (const p of on.panes) await p.disconnect();
  return '';
}

const save = () => writeAtomic(LATEST_FILE, JSON.stringify(latest, null, 2));

function view() {
  const devices = DEVICES.filter(d => last?.offer[d] || latest.pins[LATEST_IDS[d]] || getting.has(d));
  return {
    platform: process.platform,
    checked: last ? { at: new Date(last.at).toISOString(), build: last.build, published: last.published, error: last.error } : null,
    devices: devices.map(d => {
      const id = LATEST_IDS[d];
      const offer = last?.offer[d];
      const have = latest.pins[id];
      const g = getting.get(d);
      const installed = !!have && runtimes.installedPin(id);
      return {
        device: d,
        id,
        // Newest build of this device installed here, and whether llama.cpp's newest is newer.
        here: newestHere(d),
        offer: offer ? { build: buildOf(offer.name), name: offer.name, bytes: offer.parts.reduce((n, p) => n + p.bytes, 0), cuda: offer.cuda?.version ?? null, newer: newerThan(buildOf(offer.name), [newestHere(d)]), same: !!have && pinKey(have) === pinKey(offer) } : null,
        installed: installed ? { build: buildOf(have.name), name: have.name, bytes: runtimes.bytesPin(id) } : null,
        use: !!latest.use[d],
        why: installed ? pinWhy(have, hardware.gpus, hardware.nvidiaDriver ?? null, 'This PC', Object.values(runtimes.pins)) || unsafeWhy(id) : '',
        getting: g ? { build: g.build, got: g.got, bytes: g.bytes, checking: g.checking, error: g.error, done: g.done } : null,
      };
    }),
  };
}

const deviceOf = (b: Record<string, unknown>): Device | null => (DEVICES as string[]).includes(String(b.device)) ? (b.device as Device) : null;

async function install(device: Device): Promise<{ status: number; body: Record<string, unknown> }> {
  const offer = last?.offer[device];
  if (!offer) return { status: 409, body: { error: 'Press Check now first: there is no newer runner for that to install yet.' } };
  const id = LATEST_IDS[device];
  const now = getting.get(device);
  if (now && !now.done && !now.error) return { status: 409, body: { error: 'It is downloading already.' } };
  const was = latest.pins[id];
  if (was && pinKey(was) === pinKey(offer) && runtimes.installedPin(id)) return { status: 409, body: { error: `${offer.name} is on this PC already.` } };
  const busy = onPin(id).answering;
  if (busy.length) return { status: 409, body: { error: answeringWords(busy.map(p => p.view.modelName ?? p.view.model ?? 'A model')) } };
  const job = { build: buildOf(offer.name), got: 0, bytes: offer.parts.reduce((n, p) => n + p.bytes, 0), checking: false, error: null as string | null, done: false, stop: new AbortController() };
  getting.set(device, job);
  const putBack = () => {
    if (was) runtimes.pins[id] = was;
    else delete runtimes.pins[id];
  };
  void (async () => {
    // Its files are downloaded under its own id (each checked by SHA-256); an older latest one's files go only once the
    // new ones are all here, and never under a model that is answering. The pin is handed to the download and set only
    // to unpack it: while it downloads, the build installed under that id still reads as installed (and is used).
    try {
      const zips = await runtimes.fetchZipsPin(id, (p: Progress) => Object.assign(job, p), job.stop.signal, offer);
      const no = await letGoOf(id);
      if (no) throw new Error(`Downloaded, but not unpacked: ${no} The download is kept, so Install again is quick.`);
      runtimes.pins[id] = offer;
      await runtimes.unpackPin(id, zips);
      latest.pins[id] = offer;
      await save();
      job.done = true;
      log.info('runner', `Installed ${offer.name} from llama.cpp's GitHub (each file checked by SHA-256).`);
    } catch (e) {
      putBack();
      job.error = job.stop.signal.aborted ? 'Stopped. Install again to carry on from where it stopped.' : (e as Error).message;
    }
  })();
  return { status: 202, body: { ok: true } };
}

async function use(device: Device, on: boolean): Promise<{ status: number; body: Record<string, unknown> }> {
  const id = LATEST_IDS[device];
  if (!on) {
    delete latest.use[device];
    await save();
    return { status: 200, body: { said: 'Auto picks the runner for that device again, as before.' } };
  }
  const p = latest.pins[id];
  if (!p || !runtimes.installedPin(id)) return { status: 409, body: { error: 'Install it first, then choose Use it.' } };
  const why = pinWhy(p, hardware.gpus, hardware.nvidiaDriver ?? null, 'This PC', Object.values(runtimes.pins)) || unsafeWhy(id);
  if (why) return { status: 409, body: { error: why } };
  latest.use[device] = true;
  await save();
  log.info('runner', `${p.name} is used first for ${device} models on this PC.`);
  return { status: 200, body: { said: `${p.name} is used first from each model's next load. A model loaded now keeps its runner until it loads again.` } };
}

async function back(device: Device): Promise<{ status: number; body: Record<string, unknown> }> {
  const id = LATEST_IDS[device];
  const g = getting.get(device);
  if (g && !g.done && !g.error) {
    g.stop.abort();
    return { status: 409, body: { error: 'It was still downloading: that is stopped now. Press Go back again to take it away.' } };
  }
  if (!latest.pins[id] && !runtimes.pins[id]) return { status: 409, body: { error: 'There is no newer runner for that on this PC.' } };
  const no = await letGoOf(id);
  if (no) return { status: 409, body: { error: no } };
  delete latest.use[device];
  // Models held to it go back to Auto.
  const s = await store.settings();
  const held = Object.entries(s.run ?? {}).filter(([, r]) => r?.runner === id);
  for (const [model, r] of held) {
    const { runner: _gone, ...rest } = r;
    await store.saveSettings({ run: { [model]: rest } });
  }
  try {
    await runtimes.removePin(id);
  } catch (e) {
    return { status: 409, body: { error: `It could not be taken away (${(e as Error).message.replace(/\.$/, '')}). Drop every model and try again.` } };
  }
  delete latest.pins[id];
  delete runtimes.pins[id];
  getting.delete(device);
  await save();
  log.info('runner', `Went back from the newer llama.cpp runner for ${device}: its files were taken away${held.length ? `, and ${held.length} model${held.length > 1 ? 's' : ''} held to it went back to Auto` : ''}.`);
  return { status: 200, body: { said: `Done: the newer runner is gone from this PC${held.length ? `, and ${held.length === 1 ? 'the model held to it is' : `the ${held.length} models held to it are`} on Auto again` : ''}. The runners that come with TOMLIN are as they were.` } };
}

export const latestGet: Routes = {
  '/api/runtimes/latest': ({ res }) => json(res, 200, view()),
};

export const latestPost: Routes = {
  '/api/runtimes/latest': async ({ res, b }) => {
    const action = String(b.action ?? '');
    // The latest runners are llama.cpp's Windows builds: a Linux PC's runners come with its Bootable USB stick.
    if (process.platform !== 'win32') return json(res, 409, { error: 'On Linux the runners come with the Bootable USB stick: mint the stick again on your admin PC to get a newer one.' });
    if (action === 'check') {
      if (!last || last.error || Date.now() - last.at >= CHECK_KEPT_MS) await checkLatest();
      return json(res, 200, view());
    }
    const device = deviceOf(b);
    if (!device) return json(res, 400, { error: 'Say which runner: cpu, vulkan or cuda.' });
    const r = action === 'install' ? await install(device)
      : action === 'use' ? await use(device, b.on !== false)
        : action === 'back' ? await back(device)
          : action === 'stop' ? (getting.get(device)?.stop.abort(), { status: 200, body: {} })
            : { status: 400, body: { error: 'No such step: check, install, use, back or stop.' } };
    return json(res, r.status, { ...r.body, ...view() });
  },
};

// The "newer kind of model" refusal: a newer runner on GitHub at least as new as the model needs, newer than any here.
latestHint.reads = async (need: string) => {
  if (process.platform !== 'win32') return false;
  // A look that failed a moment ago (GitHub's rate limit, no internet) is the answer for a while too: no new wait.
  const kept = last && (last.error ? Date.now() < (last.keptUntil ?? 0) : Date.now() - last.at < HINT_KEPT_MS);
  const c = last && kept ? last : await checkLatest(fetch, 6000);
  if (c.error || !c.build || Number(c.build.slice(1)) < Number(need.slice(1))) return false;
  return DEVICES.some(d => c.offer[d] && newerThan(c.build, [newestHere(d)]));
};

// ---- Which kinds of model this PC's runners read, for the Hugging Face download page ----

const libName = () => (process.platform === 'win32' ? 'llama.dll' : 'libllama.so');
/** Per runner (its id and files), the kinds looked for and those found; read again when other kinds are asked about. */
const read = new Map<string, { asked: Set<string>; found: Promise<Set<string> | null> }>();

/**
 * For each chat runner installed here, the kinds of `candidates` its library names (one set per runner whose library
 * could be read). Each library is read once per runner build and list.
 */
export async function archsHere(candidates: Set<string>): Promise<Set<string>[]> {
  const ids = Object.keys(runtimes.pins).filter(id => runtimes.pins[id].engine === 'llama' && runtimes.installedPin(id));
  const sets = await Promise.all(ids.map(id => {
    const key = `${id}|${pinKey(runtimes.pins[id])}`;
    const had = read.get(key);
    if (had && had.asked === candidates) return had.found;
    const exe = runtimes.exePin(id);
    const found = exe ? readFile(join(dirname(exe), libName())).then(bytes => archsIn(bytes, candidates), () => null) : Promise.resolve(null);
    read.set(key, { asked: candidates, found });
    return found;
  }));
  return sets.filter((s): s is Set<string> => !!s);
}
