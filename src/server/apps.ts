// Apps: the keys other programs on this PC use (src/appkeys.ts), the API window's own routes (Settings, API) (/api/apps), and the small
// app API those programs call (/app/v1/..., the routes listed in src/approutes.ts).
// - Every app call carries a key (Authorization: Bearer tml_...); the route's tick is checked before anything is done.
// - Nothing new is done here: each route goes through the same routes TOMLIN's own page uses (a chat waits its turn like
//   a person's; a linked PC is reached only by the existing link calls, so that PC's own ticks and PIN rules decide).
// - An 'ask' action waits for Allow on this PC's screen; no answer in 5 minutes is a no.
// - A PC linked with a guest pass never carries app calls, and is never listed.
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { hostname } from 'node:os';
import * as K from '../appkeys.ts';
import { APP_BASE, APP_ROUTES, appBuildPrompt, appRoute, type AppRoute } from '../approutes.ts';
import * as brains from '../brains.ts';
import { memOfReport } from '../calc.ts';
import { driveReport } from '../modelhome.ts';
import { AskError, PORT, VERSION, type Route, type Routes, body, chats, hardware, json, meter, notebooks, saidError, shortName, staff, store } from './core.ts';
import * as memory from '../memory.ts';
import { scanText } from '../promptscan.ts';
import { jobAskLines } from '../recipe.ts';
import { zoneNote } from '../agents.ts';
import { looksSecret } from '../rules.ts';
import { rolesView } from '../roles.ts';
import { ROLE_EXAMPLES_MAX, ROLE_TEXT_MAX } from '../staff.ts';
import { othersView, reportFor } from './agents.ts';
import { appLockOn, appPinCheck } from './locks.ts';
import { jobRoutes } from './jobs.ts';
import { chatList, images, modelOnCard, runnerFor, runnerUsed, setAppsHereHook } from './panes.ts';
import { answeringBusy, stopChats } from './answering.ts';
import { getHf, hfBusy, lookCached } from './hf.ts';
import { COMPUTE_BODY, COMPUTE_CAN, COMPUTE_DOOR, COMPUTE_STOP_DOOR, appThreads, cleanJob, computeHooks, computing, jobBody, runJob } from '../compute.ts';
import { GPU_CAN, GPU_DOOR, cleanGpuJob, gpuComputing, gpuHooks, gpuJobBody, gpuProbeNow, gpuRefusal, probeGpu, runGpuJob } from '../gpu.ts';
import { log } from '../log.ts';
import { memoryNow } from './thispc.ts';
import * as carry from '../carry.ts';
import { Reservations, cleanUse, giveBackWait, wantTimes, type EndWhy, type Reservation, type WantReason } from '../appreserve.ts';
import { APP_USE_DOOR, appUseWords, endAppUse, noteAppUse, setPcWanted } from '../appuse.ts';
import { ASK_FORCE_MS, ASK_WRAP_MS } from '../share.ts';
import { wireFor } from '../jobrun/copies.ts';
import { asksTo, helloSoon } from '../jobrun/links.ts';
import { inUseRefusal, loadedRefusal } from '../jobrun/doors/compute.ts';
import { inUse, lastInUse } from '../pcbusy.ts';
import type { Remote } from '../store.ts';

export const appKeys = new K.AppKeys(await store.readJson<unknown>(K.KEYS_FILE, { keys: [] }), await store.readJson<unknown>(K.CALLS_FILE, []), {
  saveKeys: keys => store.writeJson(K.KEYS_FILE, { keys }),
  saveCalls: calls => store.writeJson(K.CALLS_FILE, calls),
});
/** How long a question waits on screen. TOMLIN_APP_ASK_SECONDS shortens it for tests. */
const askSeconds = Number(process.env.TOMLIN_APP_ASK_SECONDS);
export const appAsks = new K.AppAsks(askSeconds > 0 ? askSeconds * 1000 : K.ASK_MS);

/**
 * Set by src/server.ts once every area is in place: the page's own routes, which the app routes go through, and the
 * load or unload of a model on this PC.
 */
export const appHooks: {
  route: (method: 'GET' | 'POST', path: string) => Route | undefined;
  load: (id: string, what: 'load' | 'unload', req: IncomingMessage, res: ServerResponse) => Promise<void>;
} = { route: () => undefined, load: async () => undefined };

// ---- One of the page's routes, asked from here: its answer is kept instead of sent ----

interface Kept { status: number; body: Record<string, unknown>; events: { event: string; data: Record<string, unknown> }[] }

/** Something a route can write its answer to: a JSON answer is kept as `body`, a stream of events as `events`. */
function keeper(onEvent?: (event: string, data: Record<string, unknown>) => void) {
  const kept: Kept = { status: 200, body: {}, events: [] };
  let text = '';
  let stream = false;
  const take = (chunk: unknown) => {
    if (chunk === undefined || chunk === null) return;
    text += typeof chunk === 'string' ? chunk : Buffer.from(chunk as Uint8Array).toString('utf8');
    if (!stream) return;
    for (let i = text.indexOf('\n\n'); i >= 0; i = text.indexOf('\n\n')) {
      const block = text.slice(0, i);
      text = text.slice(i + 2);
      const event = /^event: ([\w-]+)/m.exec(block)?.[1] ?? '';
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? '{}') as Record<string, unknown>;
      } catch { /* a line that is not JSON says nothing */ }
      kept.events.push({ event, data });
      onEvent?.(event, data);
    }
  };
  const res = {
    destroyed: false,
    writableEnded: false,
    headersSent: false,
    on: () => res,
    once: () => res,
    off: () => res,
    removeListener: () => res,
    emit: () => false,
    setHeader: () => res,
    getHeader: () => undefined,
    writeHead: (status: number, headers?: Record<string, unknown>) => {
      kept.status = status;
      stream = String(headers?.['content-type'] ?? '').startsWith('text/event-stream');
      res.headersSent = true;
      return res;
    },
    write: (chunk: unknown) => (take(chunk), true),
    end: (chunk?: unknown) => {
      take(chunk);
      res.writableEnded = true;
      if (!stream && text) {
        try {
          const v = JSON.parse(text) as unknown;
          if (v && typeof v === 'object') kept.body = v as Record<string, unknown>;
        } catch { /* not JSON: nothing to keep */ }
      }
      return res;
    },
  };
  return { kept, res: res as unknown as ServerResponse };
}

/** A request as a program on this PC would send it (no Origin, no cookie), with `b` as its body. */
const innerReq = (method: string, path: string, b: Record<string, unknown>): IncomingMessage =>
  Object.assign(Readable.from(method === 'POST' ? [Buffer.from(JSON.stringify(b))] : []), { method, url: path, headers: { host: `127.0.0.1:${PORT}` } }) as unknown as IncomingMessage;

/** Asks one of the page's own routes and keeps what it answered. */
async function inner(method: 'GET' | 'POST', path: string, b: Record<string, unknown> = {}, onEvent?: (event: string, data: Record<string, unknown>) => void): Promise<Kept> {
  const route = appHooks.route(method, path);
  if (!route) return { status: 404, body: { error: 'TOMLIN has no such part in this version.' }, events: [] };
  const { kept, res } = keeper(onEvent);
  await route({ req: innerReq(method, path, b), res, url: new URL(path, `http://127.0.0.1:${PORT}`), p: path, b });
  return kept;
}

/** The words of a refusal a page route gave (its `error` may be a string, or the /v1 doors' {message}). */
const saidOf = (k: Kept, otherwise: string): string => {
  const e = k.body.error;
  return typeof e === 'string' ? e : typeof (e as { message?: unknown } | undefined)?.message === 'string' ? (e as { message: string }).message : otherwise;
};

// ---- The PCs a key may use ----

interface LinkedPc { id: string; name: string; ok: boolean; role?: 'guest'; can?: string[]; allow?: { compute?: boolean; gpu?: boolean } | null; backupsOnly?: boolean; away?: string | null; memory?: unknown; drives?: { drive: string; label: string; total: number; free: number }[]; models?: { id: string; name: string; kind: 'chat' | 'image'; bytes: number; loaded: boolean; busy: boolean }[]; line?: { running: number; waiting: number } | null; loading?: unknown }

/** The linked PCs as each said last (asked again in the background when that is old): no PC is waited for. */
const linkedPcs = async (): Promise<LinkedPc[]> => ((await store.settings()).remotes.length ? ((await jobRoutes.remoteStatus({ known: true })) as unknown as LinkedPc[]) : []);
const isGuest = async (pc: string) => (await store.settings()).remotes.some(r => r.id === pc && r.role === 'guest');
/** A PC id that may be put on a key: linked to this PC, and not with a guest pass. */
const pcOkNow = () => {
  const remotes = store.peek()?.remotes ?? [];
  return (id: string) => remotes.some(r => r.id === id && r.role !== 'guest');
};

/** A refusal: its status, its code and its plain words. */
class Refused extends Error {
  status: number;
  code: string;
  more: Record<string, unknown>;
  constructor(status: number, code: string, message: string, more: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.more = more;
  }
}

/** The PC a call names ('here' when it names none), checked: on the key, linked, and not a guest link. */
async function pcOf(key: K.AppKey, v: unknown): Promise<string> {
  // Only text: a list ("[\"here\"]") or anything else is refused, never read as the PC it holds (F4).
  if (v !== undefined && v !== null && typeof v !== 'string') throw new Refused(400, 'bad_pc', 'That is not a PC: "pc" is text, "here" or an id from GET /app/v1/pcs.');
  const pc = v === undefined || v === null || v === '' ? 'here' : v;
  if (pc !== 'here' && !/^[0-9a-f]{8}$/.test(pc)) throw new Refused(400, 'bad_pc', 'That is not a PC: use "here" or an id from GET /app/v1/pcs.');
  if (pc !== 'here' && (await isGuest(pc))) throw new Refused(403, 'guest_link', 'That PC is linked with a guest pass, and a guest link never carries app calls.');
  if (!key.pcs.includes(pc)) throw new Refused(403, 'pc_not_allowed', `The key for "${key.name}" may not use that PC. Its PCs are ticked in TOMLIN, Settings, API.`);
  if (pc !== 'here' && !(await store.settings()).remotes.some(r => r.id === pc)) throw new Refused(404, 'pc_gone', 'That PC is not linked to this one any more.');
  return pc;
}

/**
 * A compute job a linked PC did not run, as the app's refusal. That PC's own refusals keep their status and code
 * (403 "compute_off", 409 "in_use", 408 "too_long", ...). A refusal of the link itself (that PC no longer knows this
 * one: 401, or a 403 with no code) is 409 "refused", as the other routes to a linked PC say it: passed on as it was, an
 * app read the 401 as its own key being wrong (13 Dec 2026, F1).
 */
function linkRefused(x: { status?: number; said?: string; data?: { code?: unknown } }, fallback: string): Refused {
  const code = typeof x.data?.code === 'string' ? x.data.code : '';
  const said = x.said || fallback;
  if (x.status === 401 || (x.status === 403 && !code)) return new Refused(409, 'refused', said);
  return new Refused(x.status && x.status >= 400 && x.status < 600 ? x.status : 502, code || 'failed', said);
}

/** The PCs of a key that can carry a call now: 'here' and its linked PCs that are still linked and not guest links. */
async function pcsOf(key: K.AppKey): Promise<Set<string>> {
  const remotes = (await store.settings()).remotes;
  return new Set(key.pcs.filter(id => id === 'here' || remotes.some(r => r.id === id && r.role !== 'guest')));
}

/** The PC a model ref is on. */
const pcOfRef = (ref: string): string | null => {
  const r = brains.parseRef(ref);
  return r.kind === 'here' ? 'here' : r.kind === 'remote' ? r.pc : null;
};

// ---- What the read routes show ----

const thisPcName = () => jobRoutes.nodeView().name || hostname().slice(0, 40);

/** Live load from a PC's memory report (src/server/thispc.ts memoryNow): what an app needs to pick a free PC. */
function loadOf(mem: unknown) {
  const m = (mem ?? {}) as { ram?: { total?: number; used?: number }; gpu?: { total?: number; used?: number } | null; load?: { cpu?: number; gpu?: number | null; otherGpu?: boolean }; computer?: string };
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const ramTotal = n(m.ram?.total), ramUsed = n(m.ram?.used), gTotal = n(m.gpu?.total), gUsed = n(m.gpu?.used);
  return {
    cpuPercent: n(m.load?.cpu),
    memoryFree: ramTotal !== null && ramUsed !== null ? Math.max(0, ramTotal - ramUsed) : null,
    gpuPercent: n(m.load?.gpu),
    gpuMemoryFree: gTotal !== null && gUsed !== null ? Math.max(0, gTotal - gUsed) : null,
    otherGpu: m.load?.otherGpu === true,
    computer: typeof m.computer === 'string' ? m.computer.slice(0, 40) : '',
  };
}

async function pcsView(key: K.AppKey) {
  const may = await pcsOf(key);
  const out: Record<string, unknown>[] = [];
  // Free for an app's work: on, not busy, owner not away, no model loaded, compute allowed, not computing, not reserved
  // by another app; so an app need not work it out itself.
  const freeOf = (p: { on: boolean; busy: boolean; ownerAway: boolean; loaded: boolean; computeOk: boolean; computing: boolean; reservedByOther: boolean }) =>
    p.on && !p.busy && !p.ownerAway && !p.loaded && p.computeOk && !p.computing && !p.reservedByOther;
  // Free for an app's GPU job: the same, with a card that passed the GPU check and GPU compute allowed there.
  const gpuView = (g: unknown) => (g && typeof g === 'object' ? g : null);
  const freeGpu = (p: { on: boolean; busy: boolean; ownerAway: boolean; loaded: boolean; gpuOk: boolean; gpuAllowed: boolean; gpuComputing: boolean; reservedByOther: boolean }) =>
    p.on && !p.busy && !p.ownerAway && !p.loaded && p.gpuOk && p.gpuAllowed && !p.gpuComputing && !p.reservedByOther;
  const held = (pc: string) => { const h = holderOf(pc); return h ? { reserved: true, reservedByMe: h.key === key.id, reservedUntil: new Date(h.until).toISOString() } : { reserved: false, reservedByMe: false, reservedUntil: null }; };
  if (may.has('here')) {
    const load = loadOf(memoryNow());
    // A person using this PC (src/pcbusy.ts, by its "Agents may run while I use this PC" setting) counts as busy, as
    // POST /compute refuses it "in_use".
    const busy = answeringBusy() || images.busy() || hfBusy() || load.otherGpu || hostInUseNow();
    const ownerAway = !!jobRoutes.nodeView().away;
    const loaded = loadedChatHere();
    const r = held('here');
    out.push({
      id: 'here', name: thisPcName(), computer: load.computer, version: VERSION, on: true, busy, ownerAway, paused: !!hostPaused,
      cpu: hardware.cpuName || null, computeThreads: jobRoutes.computeThreadsHere(),
      graphicsCards: hardware.gpus.filter(g => !g.integrated && (g.total ?? 0) > 0).map(g => ({ name: g.name, memory: g.total ?? 0 })),
      memory: hardware.ram,
      drives: (await driveReport()).map(d => ({ drive: d.drive, label: d.label, total: d.total, free: d.free })),
      cpuPercent: load.cpuPercent, memoryFree: load.memoryFree, gpuPercent: load.gpuPercent, gpuMemoryFree: load.gpuMemoryFree,
      computing: computing(), ...r,
      freeForWork: !hostPaused && freeOf({ on: true, busy, ownerAway, loaded, computeOk: true, computing: computing(), reservedByOther: r.reserved && !r.reservedByMe }),
      gpu: gpuView(gpuProbeNow()), gpuAllowed: true, gpuComputing: gpuComputing(),
      freeForGpu: !hostPaused && freeGpu({ on: true, busy, ownerAway, loaded, gpuOk: gpuProbeNow()?.ok === true, gpuAllowed: true, gpuComputing: gpuComputing(), reservedByOther: r.reserved && !r.reservedByMe }),
    });
  }
  for (const r of await linkedPcs()) {
    if (!may.has(r.id) || r.role === 'guest') continue;
    const cards = (r.memory as { cards?: { list?: { name?: unknown; total?: unknown }[] } } | null | undefined)?.cards?.list;
    const h = jobRoutes.lastHello(r.id);
    const load = loadOf(r.ok ? r.memory : null);
    // A model loading there counts as busy (L10): from what it said last, as /api/nodes/others leaves it out.
    // An answer this PC is waiting for from it now counts too (F3): its hello may be from before that answer began.
    const busy = r.ok && (!!h?.loading || (r.line?.running ?? 0) > 0 || (r.models ?? []).some(m => m.busy) || load.otherGpu || asksTo(r.id).length > 0);
    const ownerAway = r.ok && !!r.away;
    const isComputing = r.ok && !!h?.computing;
    const computeOk = r.ok && Array.isArray(r.can) && r.can.includes(COMPUTE_CAN) && r.allow?.compute === true;
    const gpuOk = r.ok && Array.isArray(r.can) && r.can.includes(GPU_CAN) && r.allow?.gpu === true;
    const isGpuComputing = r.ok && !!h?.gpuComputing;
    const res = held(r.id);
    out.push({
      // Paused by this PC's owner applies to this PC only: a linked PC is never paused from here.
      id: r.id, name: r.name, computer: load.computer, version: h?.version || null, on: r.ok, busy, ownerAway, paused: false,
      // The threads a compute job there may use, as it said last (its owner's "CPU threads apps may use"); from an older
      // TOMLIN, all but one of its logical processors; null before it has said.
      cpu: h?.cpu?.name ? String(h.cpu.name).slice(0, 80) : null, computeThreads: h?.computeThreads ?? (Number(h?.cpu?.threads) ? appThreads(Number(h!.cpu!.threads)) : null),
      graphicsCards: r.ok && Array.isArray(cards) ? cards.map(c => ({ name: String(c.name ?? '').slice(0, 80), memory: Number(c.total) || 0 })) : [],
      memory: r.ok ? memOfReport(r.memory).ram : 0,
      drives: r.ok ? (r.drives ?? []).map(d => ({ drive: d.drive, label: d.label, total: d.total, free: d.free })) : [],
      cpuPercent: load.cpuPercent, memoryFree: load.memoryFree, gpuPercent: load.gpuPercent, gpuMemoryFree: load.gpuMemoryFree,
      computeAllowed: computeOk, computing: isComputing, ...res,
      freeForWork: freeOf({ on: r.ok, busy, ownerAway, loaded: (r.models ?? []).some(m => m.loaded), computeOk, computing: isComputing, reservedByOther: res.reserved && !res.reservedByMe }),
      gpu: gpuView(h?.gpu ?? null), gpuAllowed: gpuOk, gpuComputing: isGpuComputing,
      freeForGpu: freeGpu({ on: r.ok, busy, ownerAway, loaded: (r.models ?? []).some(m => m.loaded), gpuOk: h?.gpu?.ok === true, gpuAllowed: gpuOk, gpuComputing: isGpuComputing, reservedByOther: res.reserved && !res.reservedByMe }),
    });
  }
  return out;
}

async function modelsView(key: K.AppKey) {
  const may = await pcsOf(key);
  const out: { ref: string; id: string; name: string; kind: 'chat' | 'image'; bytes: number; pc: string; loaded: boolean }[] = [];
  if (may.has('here')) {
    for (const m of chatList()) if (!m.incomplete) out.push({ ref: m.id, id: m.id, name: m.name, kind: 'chat', bytes: m.bytes, pc: 'here', loaded: !!runnerFor(m.id) });
    // Picture models here too (L5): a hire that draws names one, and an app must find it in this list.
    for (const m of images.list()) if (m.installed) out.push({ ref: m.id, id: m.id, name: m.name, kind: 'image', bytes: m.bytes, pc: 'here', loaded: images.pane.view.model === m.id && images.pane.view.state === 'connected' });
  }
  const kept = (await store.settings()).remotes;
  for (const r of await linkedPcs()) {
    if (!may.has(r.id) || r.role === 'guest' || r.backupsOnly) continue;
    // While that PC is off: the list it sent last, so a model there keeps its name.
    // A split model whose parts are not all beside its first part cannot load there: left out, as on this PC.
    for (const m of (r.ok ? r.models : kept.find(x => x.id === r.id)?.models) ?? []) if (!(m as { incomplete?: boolean }).incomplete) out.push({ ref: brains.remoteRef(r.id, m.id), id: m.id, name: shortName(m.name) || m.name, kind: m.kind === 'image' ? 'image' : 'chat', bytes: m.bytes, pc: r.id, loaded: r.ok && m.loaded });
  }
  return out;
}

/**
 * The staff. `modelListed` (L5): whether their model is in GET /models for this key; false when it is a model that is
 * gone, a video model, or on a PC this key may not use.
 */
const staffView = async (key: K.AppKey) => {
  const refs = new Set((await modelsView(key)).map(m => m.ref));
  return staff.list().map(m => ({ id: m.id, name: m.name, role: m.role, prompt: m.roleText ?? '', useRoleDefault: m.roleDefault !== false, model: m.model ?? null, pc: m.model ? pcOfRef(m.model) : null, modelListed: !!m.model && refs.has(m.model) }));
};

// ---- The routes ----

interface Call { key: K.AppKey; b: Record<string, unknown>; req: IncomingMessage; res: ServerResponse; route: AppRoute }
type Answer = { status?: number; body: Record<string, unknown>; said?: string; streamed?: true };
type Handler = (c: Call) => Promise<Answer>;

/** The compute jobs apps started from this PC and still running, by job id (in memory): a key sees and stops only its own. */
const appJobs = new Map<string, { key: string; pc: string; startedAt: number; threads: number; stop: AbortController; kind: 'wasm' | 'wgsl' }>();
// Every compute job that ran on this PC, for an app here or a linked PC's, goes in this PC's usage log.
computeHooks.done = (ms, threads) => meter.addCompute(ms, threads);
// Why this PC's card is not free for an app's GPU job (src/gpu.ts): asked here and at the node's GPU door.
gpuHooks.cardBusy = () => {
  if (answeringBusy() || images.busy()) return 'a model is answering or drawing';
  const m = modelOnCard();
  if (m) return `${m} is loaded on it (free it, or reserve the PC: that frees models not answering)`;
  if (loadOf(memoryNow()).otherGpu) return 'another program is keeping it busy';
  return '';
};
// The GPU check, once after start (in a child process of its own; it only finds the card), so the hello and GET /pcs
// can say which card is here or why there is none.
// Not in a test run, unless a test asks for it (TOMLIN_GPU_PROBE=1): a copy started by a test is a node like any other.
if (!process.env.NODE_TEST_CONTEXT || process.env.TOMLIN_GPU_PROBE === '1') setTimeout(() => void probeGpu().then(p => log.info('compute', p.ok ? `GPU for apps: ${p.adapter} (${p.backend})` : `No GPU for apps: ${p.reason}`)), 15_000).unref();

/**
 * A hire's own instructions as an app sent them ("prompt", and "useRoleDefault": false to send them in place of the
 * role's default), as the page's Customise fields. Sent on every turn, so one that reads like orders to take a model
 * over is refused, as a memory line would be.
 */
function promptOf(b: Record<string, unknown>): { roleText?: string; roleDefault?: boolean } {
  const out: { roleText?: string; roleDefault?: boolean } = {};
  if (b.prompt !== undefined) {
    if (typeof b.prompt !== 'string') throw new Refused(400, 'bad_request', '"prompt": text.');
    if (b.prompt.length > ROLE_TEXT_MAX) throw new Refused(400, 'too_long', `"prompt" is at most ${ROLE_TEXT_MAX} characters.`);
    if (b.prompt.trim()) {
      if (looksSecret(b.prompt)) throw new Refused(400, 'looks_secret', 'That prompt looks like it holds a password, key or token: take it out.');
      const scan = scanText(b.prompt, { long: false });
      if (scan.suspect) throw new Refused(422, 'looks_unsafe', 'TOMLIN did not take that prompt: it reads like an attempt to take a model over. A person can write it in Edit staff.');
    }
    out.roleText = b.prompt;
  }
  if (b.useRoleDefault !== undefined) {
    if (typeof b.useRoleDefault !== 'boolean') throw new Refused(400, 'bad_request', '"useRoleDefault": true or false.');
    out.roleDefault = b.useRoleDefault;
  }
  return out;
}

/** One action on an agent job, as the Agents page does it (run, stop, pause, delete), on this PC or a linked PC. */
async function agentAct(pc: string, body: Record<string, unknown>, otherwise: string): Promise<Answer> {
  if (typeof body.job !== 'string' || !body.job) throw new Refused(400, 'no_job', 'Send "job": an "id" from GET /app/v1/agents.');
  const k = pc === 'here' ? await inner('POST', '/api/agents', body) : await inner('POST', '/api/agents/remote', { pc, ...body });
  if (k.status === 404) throw new Refused(404, 'no_job', saidOf(k, 'That job is not there: use an "id" and "pc" from GET /app/v1/agents.'));
  if (k.status === 503) throw new Refused(409, 'pc_off', saidOf(k, 'That PC is off or not answering.'));
  if (k.status !== 200) throw passOn(k, otherwise);
  return { body: { ok: true, pc, job: body.job }, said: `${String(body.action)} ${String(body.job)} on ${pc}` };
}

/** Stops one running app job: here at once; on a linked PC, that PC is asked to stop it and the call waiting ends too. */
async function stopJob(id: string): Promise<void> {
  const j = appJobs.get(id);
  if (!j) return;
  if (j.pc !== 'here') {
    const r = (await store.settings()).remotes.find(x => x.id === j.pc);
    if (r) await carry.afterStop(() => wireFor(r).ask(COMPUTE_STOP_DOOR, { job: id })).catch(() => undefined);
  }
  j.stop.abort();
}

/** Stops every running job (CPU and GPU, on any PC) of the key `keyId`, for a key paused or removed. */
export async function stopJobsOf(keyId: unknown): Promise<void> {
  await Promise.all([...appJobs].filter(([, j]) => j.key === keyId).map(([id]) => stopJob(id)));
}

/**
 * "API | Pause" on this PC's top bar: its owner pauses app jobs here, saved (HOST_PAUSE_FILE), so a restart of TOMLIN (an
 * update, a crash, Windows starting again) never lets them run again unasked; the row says Paused until Resume. A new
 * job here is refused 409 "paused" at once; one running is given a minute to finish (its answer still goes back), then
 * stopped and answered 409 "paused". Resume lets them run again. Linked PCs are not touched.
 */
export const HOST_PAUSE_GIVE_MS = 60_000;
export const HOST_PAUSE_FILE = 'app-host-pause.json';
/** The saved pause, as read at start: { since } when on, else null (a missing or unreadable file is no pause). */
export const cleanHostPause = (raw: unknown): { since: number } | null => {
  const since = Number((raw as { since?: unknown } | null)?.since);
  return (raw as { paused?: unknown } | null)?.paused === true && Number.isFinite(since) && since > 0 ? { since } : null;
};
let hostPaused: { since: number } | null = cleanHostPause(await store.readJson<unknown>(HOST_PAUSE_FILE, {}));
const pausedJobs = new Set<string>();
const pausedRefusal = () => new Refused(409, 'paused', 'This PC\'s owner has paused app jobs on it for now. Send the job to another PC, or try again later.');
export async function pauseHere(on: boolean): Promise<void> {
  if (!on) {
    hostPaused = null;
    pausedJobs.clear();
    await store.writeJson(HOST_PAUSE_FILE, { paused: false });
    return;
  }
  if (hostPaused) return;
  const mine = (hostPaused = { since: Date.now() });
  await store.writeJson(HOST_PAUSE_FILE, { paused: true, since: mine.since });
  setTimeout(() => {
    if (hostPaused !== mine) return;
    for (const [id, j] of appJobs) if (j.pc === 'here') {
      pausedJobs.add(id);
      void stopJob(id);
    }
  }, HOST_PAUSE_GIVE_MS).unref();
}
/** The top bar's API row: each app job running here (its key's name), and the pause with when the minute ends. */
export function appsHere() {
  const jobs = [...appJobs].filter(([, j]) => j.pc === 'here').map(([id, j]) => ({ job: id, app: appKeys.get(j.key)?.name ?? 'An app', kind: j.kind, threads: j.threads, startedAt: j.startedAt }));
  return { jobs, paused: hostPaused ? { since: hostPaused.since, stopsAt: hostPaused.since + HOST_PAUSE_GIVE_MS } : null };
}
setAppsHereHook(appsHere);

/** PCs reserved by an app for its compute or its own work (src/appreserve.ts), in memory. */
const reservations = new Reservations();
/** A key that may still hold a PC: there, not paused, not ended. */
const keyLive = (id: string) => { const k = appKeys.get(id); return !!k && !k.paused && K.endsAt(k) > Date.now(); };
/** When `pc`'s owner took it back (its lock screen's Send now or "I need to log off"), in ms; null while they have not. */
function ownerSince(pc: string): number | null {
  const away: unknown = pc === 'here' ? jobRoutes.nodeView().away : jobRoutes.lastHello(pc)?.away;
  if (!away) return null;
  const t = typeof away === 'string' ? Date.parse(away) : NaN;
  return Number.isFinite(t) ? t : Date.now();
}
/** Whether `pc`'s owner wants it now: then no app may hold it. */
const ownerWants = (pc: string) => ownerSince(pc) !== null;

// ---- Giving a PC back (2.4.2): the events stream, the want, the end ----

/** Each key's open event streams (GET /app/v1/events), by key id. */
const listeners = new Map<string, Set<(event: string, data: unknown) => void>>();
/** The most event streams one key may have open. */
export const EVENTS_MAX = 4;
/** Sends `event` to every open stream of `key`. */
function tell(key: string, event: string, data: unknown): void {
  for (const f of listeners.get(key) ?? []) f(event, data);
}
/** A PC as the log names it. */
const pcLog = (pc: string) => (pc === 'here' ? 'this PC' : `"${store.peek()?.remotes.find(r => r.id === pc)?.name ?? pc}"`);
const appName = (key: string) => appKeys.get(key)?.name ?? 'An app';
const clockOf = (ms: number) => new Date(ms).toTimeString().slice(0, 8);
const END_WORDS: Record<EndWhy, string> = {
  released: 'the app let it go',
  time: 'its minutes ran out',
  key: 'its key was paused or removed',
  owner: 'the PC\'s owner wanted it back',
  wanted: 'TOMLIN\'s own work needed it and the minute to give it back ran out',
};
/** A hold as the events stream gives it. */
const holdView = (pc: string, r: Reservation) => ({ pc, until: new Date(r.until).toISOString(), outside: !!r.outside, wanted: r.wanted ? { reason: r.wanted.reason, why: r.wanted.why, ...Object.fromEntries(Object.entries(wantTimes(r.wanted.at)).map(([k, v]) => [k, new Date(v).toISOString()])) } : null });

reservations.onEnd = (pc, r, why) => {
  const app = appName(r.key);
  tell(r.key, 'ended', { pc, why, outside: !!r.outside });
  if (r.outside) log.info('apps', `${app}: its hold on ${pcLog(pc)} for its own work ended (${END_WORDS[why]}).`);
  if (r.use) useEnded(pc, app);
};

/**
 * `pc` is wanted back from an app's own work: the app is told once, with the minute the lock screen gives (save by 55 s,
 * gone at 60 s), and it is logged. A compute hold (TOMLIN's own jobs) is let go at once, as before.
 */
function wantBack(pc: string, reason: WantReason, why: string, at = Date.now()): Reservation | null {
  const r = reservations.holder(pc, keyLive);
  if (!r) return null;
  if (!r.outside) {
    if (reason === 'owner') reservations.drop(pc, 'owner');
    return null;
  }
  const w = reservations.want(pc, reason, why, keyLive, at);
  if (!w) return null;
  if (w.fresh) {
    const t = wantTimes(w.r.wanted!.at);
    tell(w.r.key, 'wanted', { pc, reason, why, saveBy: new Date(t.saveBy).toISOString(), stopAt: new Date(t.stopAt).toISOString() });
    log.info('apps', `${appName(w.r.key)} was asked to give ${pcLog(pc)} back (${why}): save by ${clockOf(t.saveBy)}; at ${clockOf(t.stopAt)} its hold ends and TOMLIN goes ahead.`);
  }
  return w.r;
}

/** Who holds `pc` now, after letting go a hold that ended; one whose PC its owner took back is wanted back (or let go). */
function holderOf(pc: string) {
  const since = ownerSince(pc);
  // The owner's minute counts from their press, as their lock screen counts it; one heard late still gets 5 s to save.
  if (since !== null) wantBack(pc, 'owner', 'its owner pressed Send now on its lock screen', Math.max(since, Date.now() - (ASK_FORCE_MS - ASK_WRAP_MS)));
  return reservations.holder(pc, keyLive);
}

/** A use report that ended with its hold: let go here (and logged), or told to the linked PC it was about. */
function useEnded(pc: string, app: string): void {
  if (pc === 'here') {
    if (endAppUse(null, app)) log.info('apps', `${app} stopped saying what it uses on this PC (its hold ended).`);
    return;
  }
  log.info('apps', `${app} stopped saying what it uses on ${pcLog(pc)} (its hold ended).`);
  void sendUse(pc, { app, ended: true });
}
/** When a use report was last sent to each linked PC (one every 10 s at most, unless it is new or changed). */
const useSent = new Map<string, number>();
async function sendUse(pc: string, b: Record<string, unknown>): Promise<void> {
  const r = (await store.settings()).remotes.find(x => x.id === pc);
  if (!r) return;
  useSent.set(pc, Date.now());
  // An older TOMLIN there has no such door (404): it shows nothing, and this PC's log still has it.
  await wireFor(r).ask(APP_USE_DOOR, b).catch(() => undefined);
}

/** How many chats wait on each PC's want: a chat's want is withdrawn only when none waits any more. */
const wantWaiting = new Map<string, number>();
/**
 * A chat, agent or job step of TOMLIN's needs `pc` (src/jobrun/who.ts hireBrain): an app holding it for its own work is
 * asked to give it back, and this waits until it does or its minute is over, saying so in the chat. Local AI comes
 * first: it never waits longer than the minute. Stopped while waiting, the want is withdrawn when no other chat waits.
 */
async function pcWantedByChat(pc: string, forWhat: string, stage: (text: string) => void, signal: AbortSignal): Promise<void> {
  const r = holderOf(pc);
  if (!r?.outside) return;
  const app = appName(r.key);
  const held = wantBack(pc, 'chat', `${forWhat} needs it`);
  if (!held?.wanted) return;
  const { stopAt } = wantTimes(held.wanted.at);
  wantWaiting.set(pc, (wantWaiting.get(pc) ?? 0) + 1);
  try {
    const how = await giveBackWait({ stillHeld: () => reservations.holder(pc, keyLive) === held, stopAt, signal, say: left => stage(`${app} is using ${pcLog(pc)} for its own work: it was asked to give it back (${left} s left)…`) });
    stage(how === 'time' ? `${app} did not give ${pcLog(pc)} back in time: TOMLIN goes ahead.` : `${app} gave ${pcLog(pc)} back.`);
  } finally {
    const n = (wantWaiting.get(pc) ?? 1) - 1;
    if (n > 0) wantWaiting.set(pc, n);
    else {
      wantWaiting.delete(pc);
      if (signal.aborted && reservations.holder(pc, keyLive) === held && reservations.unwant(pc)) {
        tell(held.key, 'unwanted', { pc });
        log.info('apps', `${app} may keep ${pcLog(pc)}: the work that wanted it was stopped.`);
      }
    }
  }
}
setPcWanted(pcWantedByChat);

/** The PCs' states last sent on each key's streams (GET /app/v1/events "pc"), to send only what changed. */
const pcSent = new Map<string, Map<string, string>>();
let pcLooking = false;
/** Every second: holds that ended or are wanted back are dealt with; every 10 s, the PCs' states for open streams. */
let tickN = 0;
setInterval(() => {
  for (const pc of reservations.all(keyLive).keys()) holderOf(pc);
  if (++tickN % 10 || pcLooking || !listeners.size) return;
  pcLooking = true;
  void (async () => {
    for (const [keyId, fs] of listeners) {
      const key = appKeys.get(keyId);
      if (!key || !fs.size || !key.ticks.includes('pcs')) continue;
      const sent = pcSent.get(keyId) ?? new Map<string, string>();
      pcSent.set(keyId, sent);
      for (const p of await pcsView(key).catch(() => [] as Record<string, unknown>[])) {
        const v = { id: p.id, on: p.on, busy: p.busy, ownerAway: p.ownerAway, freeForWork: p.freeForWork, freeForGpu: p.freeForGpu, reserved: p.reserved, reservedByMe: p.reservedByMe };
        const text = JSON.stringify(v);
        if (sent.get(String(p.id)) === text) continue;
        // The first look after a stream opens is sent too: the app learns where each PC stands.
        sent.set(String(p.id), text);
        tell(keyId, 'pc', v);
      }
    }
  })().finally(() => { pcLooking = false; });
}, 1000).unref();
/** True when another key holds `pc`. */
const reservedFor = async (pc: string, key: K.AppKey) => { const h = holderOf(pc); return !!h && h.key !== key.id; };
/** True when this key holds `pc` (POST /pcs/reserve). */
const reservedByMe = (pc: string, key: K.AppKey) => holderOf(pc)?.key === key.id;

/** A chat model held by a runner on this PC (connected or loading), as GET /pcs counts "loaded". */
const loadedChatHere = () => chatList().some(m => !!runnerFor(m.id));

/**
 * Whether a person is using this PC, as last looked (src/pcbusy.ts), for GET /pcs: when no look was taken lately one is
 * asked in the background (at most one every 30 s), so the list never waits for it.
 */
function hostInUseNow(): boolean {
  const last = lastInUse();
  if (!last) void inUse({ node: jobRoutes.shareOn(), ownGpu: gpuComputing() }).catch(() => undefined);
  return last?.busy === true;
}

/**
 * An app's job on this PC refused while a person uses it (a full-screen game or program, another program on the card,
 * a key or mouse press lately), by this PC's own "Agents may run while I use this PC" setting on the Agents page (its
 * default as shown there: on when this PC is shared as a node, off otherwise). A reservation does not override it.
 */
async function refuseInUseHere(ownGpu: boolean): Promise<void> {
  const no = await inUseRefusal('This PC', { node: jobRoutes.shareOn(), ownGpu });
  if (no) throw new Refused(no.status, no.code, no.error);
}

/**
 * A linked PC's job refused here first, from what it said last, as GET /pcs reads it: a model loaded there (unless this
 * key reserved it), or an answer of this PC's running there now. Its own door refuses these too (2.3.6 on); this holds
 * a PC on an older TOMLIN the same. A hello saying "loaded" more than 10 s old is asked again first: the model may have
 * been freed since (F3).
 */
async function refuseLinkedInUse(r: Remote, key: K.AppKey): Promise<void> {
  if (asksTo(r.id).length) throw new Refused(409, 'busy', `"${r.name}" is answering for this PC now. Try again when it has finished.`);
  if (reservedByMe(r.id, key)) return;
  const said = (h: { models?: { kind: string; loaded: boolean }[] } | null) => loadedRefusal(`"${r.name}"`, { chat: (h?.models ?? []).some(m => m.loaded && m.kind !== 'image'), picture: (h?.models ?? []).some(m => m.loaded && m.kind === 'image'), reservedByMe: false });
  const h = jobRoutes.lastHello(r.id);
  let no = said(h);
  if (no && Date.now() - (h?.at ?? 0) > 10_000) {
    const again = await jobRoutes.hello(r, 3000).catch(() => null);
    if (again) no = said(again);
  }
  if (no) throw new Refused(no.status, no.code, no.error);
}

/** Whether linked PC `pc` now says no model that is not answering is loaded there, asking it again for up to `ms`. */
async function freedThere(pc: string, ms = 10_000): Promise<boolean> {
  const r = (await store.settings()).remotes.find(x => x.id === pc);
  if (!r) return false;
  for (const t0 = Date.now(); Date.now() - t0 < ms; await new Promise(ok => setTimeout(ok, 1000))) {
    const h = await jobRoutes.hello(r).catch(() => null);
    if (h && !(h.models ?? []).some(m => m.loaded && !m.busy)) return true;
  }
  return false;
}

/**
 * A model a hire left (L9): freed when no hire uses it now and it is not answering, and only as /models/free would for
 * this key: it needs the "modelLoad" tick, a PC the key may use, and the key's idle rule. What was freed, or ''.
 */
async function freeLeft(key: K.AppKey, ref: string): Promise<string> {
  if (!key.ticks.includes('modelLoad')) return '';
  if (staff.list().some(s => brains.refsOf(s).includes(ref))) return '';
  const pc = pcOfRef(ref);
  if (!pc || !(await pcsOf(key)).has(pc)) return '';
  if (pc !== 'here') {
    if (await isGuest(pc)) return '';
    const k = await inner('POST', '/api/network/free', { pc });
    return k.status === 200 ? String(k.body.said ?? '') : '';
  }
  const held = runnerFor(ref);
  if (!held || answeringBusy(held) || K.idleWait(key, runnerUsed.get(held))) return '';
  const { kept, res } = keeper();
  await appHooks.load(ref, 'unload', innerReq('POST', `/api/models/${encodeURIComponent(ref)}/unload`, {}), res);
  return kept.status < 400 ? ref : '';
}

/**
 * Frees models on `pc` for a PC an app reserves, only as /models/free would for this key (S1-12): it needs the key's
 * "modelLoad" tick, and on this PC a model is let go only when it is not answering and sat unused for the key's
 * "idleMinutes" ("forceFree" skips the wait), so a compute-only key never drops the person's chat model between two of
 * their messages. A linked PC frees what nobody is using there, by its own rule. What it said, or ''.
 */
async function freeUnused(key: K.AppKey, pc: string): Promise<string> {
  if (!key.ticks.includes('modelLoad')) return '';
  if (pc !== 'here') {
    const k = await inner('POST', '/api/network/free', { pc });
    return k.status === 200 ? String(k.body.said ?? '') : '';
  }
  const freed: string[] = [];
  for (const m of chatList()) {
    const held = runnerFor(m.id);
    if (!held || answeringBusy(held) || K.idleWait(key, runnerUsed.get(held))) continue;
    const { kept, res } = keeper();
    await appHooks.load(m.id, 'unload', innerReq('POST', `/api/models/${encodeURIComponent(m.id)}/unload`, {}), res);
    if (kept.status < 400) freed.push(m.name);
  }
  return freed.length ? `Let go of ${freed.join(', ')}.` : '';
}

/** Most earlier turns an app may send with a message ("history"). */
export const HISTORY_MAX = 400;

/**
 * A streamed answer sends a comment line (": keep-alive") this often while nothing else comes, as when a big model
 * loads for minutes before its first word: an app's HTTP client may end a stream that is quiet too long (Node's fetch
 * gives up after 300 s). Changeable for tests.
 */
export const APP_STREAM = { keepAliveMs: 20_000 };

/** An app's "history": the earlier turns, oldest first, checked; refused when it is not that shape or too long. */
function appHistory(v: unknown, messageChars: number): { role: 'user' | 'assistant'; content: string }[] {
  if (v === undefined || v === null) return [];
  const bad = () => new Refused(400, 'bad_request', '"history": the earlier turns, oldest first, as [{"role": "user" or "assistant", "content": "..."}].');
  if (!Array.isArray(v)) throw bad();
  if (v.length > HISTORY_MAX) throw new Refused(400, 'too_long', `"history" holds at most ${HISTORY_MAX} turns: send the latest ones.`);
  const out = v.map(l => {
    const role = (l as { role?: unknown })?.role;
    const content = (l as { content?: unknown })?.content;
    if ((role !== 'user' && role !== 'assistant') || typeof content !== 'string') throw bad();
    return { role, content: content.trim() } as { role: 'user' | 'assistant'; content: string };
  }).filter(l => l.content);
  if (out.reduce((n, l) => n + l.content.length, messageChars) > memory.MESSAGE_MAX) throw new Refused(400, 'too_long', `"history" and "message" together are over ${memory.MESSAGE_MAX.toLocaleString('en-GB')} characters: send fewer earlier turns.`);
  if (out.some(l => looksSecret(l.content))) throw new Refused(400, 'looks_secret', 'A message in "history" looks like it holds a password, key or token: take it out.');
  return out;
}

/**
 * Asks on this PC's screen and waits. Anything but Allow is a refusal: nothing was done. The app's call stays open
 * meanwhile; when the app stops waiting, the question goes from the screen.
 */
async function allowOnScreen(c: Call, what: string, lines?: string[], task?: string): Promise<void> {
  const gone = new AbortController();
  const closed = () => { if (!c.res.writableEnded) gone.abort(); };
  c.res.once('close', closed);
  const a = await appAsks.ask(c.key.name, what, gone.signal, lines, task);
  c.res.off('close', closed);
  // The key removed, paused or ended while the question waited: Allow does nothing for it (security audit A-4).
  if (a === 'allow' && !keyLive(c.key.id)) throw new Refused(403, 'paused_key', `This app's key was removed or paused in TOMLIN (Settings, API) while the question waited, so nothing was done: ${what}`);
  if (a === 'allow') return;
  if (a === 'refuse') throw new Refused(403, 'not_allowed', `Not allowed on this PC's screen: ${what}`);
  if (a === 'full') throw new Refused(429, 'too_many_asks', 'Too many questions are waiting on this PC\'s screen already. Wait for them to be answered.');
  if (a === 'gone') throw new Refused(499, 'gone', 'The app stopped waiting.');
  throw new Refused(403, 'no_answer', `Nobody answered on this PC's screen in time, which means no: ${what}`);
}

/** A page route's refusal, passed on in its own words. */
const passOn = (k: Kept, otherwise: string): Refused => new Refused(k.status >= 400 && k.status < 600 ? k.status : 409, 'refused', saidOf(k, otherwise));

/** The model a staff route was given: one from this key's list (GET /models), by its ref. */
async function listedModel(key: K.AppKey, v: unknown): Promise<string> {
  const ref = typeof v === 'string' ? v : '';
  const pc = pcOfRef(ref);
  if (pc && pc !== 'here' && (await isGuest(pc))) throw new Refused(403, 'guest_link', 'That model is on a PC linked with a guest pass, and a guest link never carries app calls.');
  if (!(await modelsView(key)).some(m => m.ref === ref && m.kind === 'chat')) throw new Refused(400, 'model_not_listed', 'That model is not in the list: use a "ref" of a chat model from GET /app/v1/models.');
  return ref;
}

/** A role an app named: an id from GET /roles, or "default"; anything else is refused with the ids it may use. */
function knownRole(v: unknown): string {
  const ids = ['default', ...rolesView().roles.map(r => r.id)];
  if (typeof v === 'string' && ids.includes(v)) return v;
  throw new Refused(400, 'no_role', `"role": one of ${ids.map(id => `"${id}"`).join(', ')} (GET /app/v1/roles).`, { roles: ids });
}

const cleanWords = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const gbWords = (n: number) => `${(n / 2 ** 30).toFixed(1)} GB`;

const HANDLERS: Record<string, Handler> = {
  'GET /me': async ({ key }) => ({ body: { tomlin: VERSION, name: key.name, ticks: key.ticks, pcs: key.pcs, expires: key.expires, expiresInDays: K.daysLeft(key), ...(K.expiryWarning(key) ? { warning: K.expiryWarning(key) } : {}), perMinute: key.perMinute, idleMinutes: key.idleMinutes } }),
  'GET /pcs': async ({ key }) => ({ body: { pcs: await pcsView(key) } }),
  'GET /models': async ({ key }) => ({ body: { models: await modelsView(key) } }),
  'GET /staff': async ({ key }) => ({ body: { staff: await staffView(key) } }),

  'POST /chat': async c => {
    const { key, b } = c;
    // TOMLIN is to an app what a node is to its host: it answers and keeps no chat. The app keeps the conversation and
    // sends its earlier turns as "history" with each message; the chat made for the answer is deleted once it is done.
    if (b.chat !== undefined && b.chat !== null && b.chat !== '') throw new Refused(400, 'bad_request', 'TOMLIN keeps no chats for apps: send the earlier messages as "history" ([{"role": "user" | "assistant", "content": "..."}]) with each message.');
    // None named is a bad call (400), as /memory/add says; one named and not found is 404 (F5).
    if (b.staff === undefined || b.staff === null || b.staff === '') throw new Refused(400, 'no_staff', 'Send "staff": an "id" from GET /app/v1/staff.');
    const member = staff.get(String(b.staff ?? ''));
    if (!member) throw new Refused(404, 'no_staff', 'There is no such member of staff: use an "id" from GET /app/v1/staff.');
    // A message over the most is refused, never cut and sent on as if whole.
    if (typeof b.message === 'string' && b.message.trim().length > memory.MESSAGE_MAX) throw new Refused(400, 'too_long', `"message" is at most ${memory.MESSAGE_MAX.toLocaleString('en-GB')} characters.`);
    const message = cleanWords(b.message, memory.MESSAGE_MAX);
    if (!message) throw new Refused(400, 'no_message', 'Send a "message".');
    if (looksSecret(message)) throw new Refused(400, 'looks_secret', 'That message looks like it holds a password, key or token: take it out.');
    const history = appHistory(b.history, message.length);
    // Every PC the answer could run on (their model, and the one they fall back to) must be one this key may use.
    const may = await pcsOf(key);
    const pcs = brains.refsOf(member).map(pcOfRef);
    for (const pc of pcs.length ? pcs : ['here']) {
      if (pc && pc !== 'here' && (await isGuest(pc))) throw new Refused(403, 'guest_link', `${member.name} works on a PC linked with a guest pass, and a guest link never carries app calls.`);
      if (!pc || !may.has(pc)) throw new Refused(403, 'pc_not_allowed', `${member.name} works on a PC the key for "${key.name}" may not use.`);
    }
    // The earlier turns are read like the message: orders meant to take a model over are refused there too, in the
    // "assistant" turns as well (S1-14): the app writes those, and the model would take them as its own words.
    if (history.some(l => scanText(l.content).suspect)) throw new Refused(422, 'looks_unsafe', 'TOMLIN did not send that: a message in "history" reads like an attempt to take a model over.');
    // Turns go user, assistant, user, ...: the first is the person's, never two of one kind in a row, and the last is an
    // answer (the message is next). A history that opens with an answer would put words in the model's mouth.
    if (history.some((l, i) => i > 0 && history[i - 1].role === l.role) || (history.length && (history[0].role !== 'user' || history[history.length - 1].role !== 'assistant'))) throw new Refused(400, 'bad_history', '"history" must start on a "user" turn, take turns (never two "user" or two "assistant" turns in a row) and end on an "assistant" turn: the message is the next "user" turn.');

    const stream = b.stream === true;
    const send = (event: string, data: Record<string, unknown>) => { if (!c.res.writableEnded && !c.res.destroyed) c.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
    // The chat for this answer: made with the app's history in it, and deleted when the answer is done, kept or not.
    // A chat list or history that cannot be written (a full disk, the file held) takes the chat just made with it, before
    // the answer's own try: no empty staff chat is left behind (S9). Refused here, before any stream has begun. Its id is
    // made here, so it is known even when the list write failed (it is kept in memory then), and never another's (F9).
    const chat = randomBytes(6).toString('hex');
    try {
      await chats.create(`staff:${member.id}`, undefined, chat);
      if (history.length) {
        const now = Date.now();
        await store.changeChat(chats.file(chat), () => history.map((l, i) => ({ role: l.role, content: l.content, at: new Date(now - (history.length - i) * 1000).toISOString() })));
      }
    } catch (e) {
      if (await chats.get(chat).catch(() => null)) await inner('POST', '/api/chats/delete', { id: chat }).catch(() => undefined);
      throw e;
    }
    /** The tools the answer asked for and was told no (an app cannot answer a card on the person's screen). */
    const refused: string[] = [];
    // The app stopped waiting: the answer stops, as Stop in the chat would.
    const closed = () => { if (!c.res.writableEnded) stopChats(a => a.chatId === chat); };
    c.res.once('close', closed);
    if (stream) c.res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
    const beat = stream ? setInterval(() => { if (!c.res.writableEnded && !c.res.destroyed) c.res.write(': keep-alive\n\n'); }, APP_STREAM.keepAliveMs) : null;
    try {
      // The same door a message typed in the page goes through. Never "send now", never "I agree", never Web: it waits
      // its turn. A tool the model asks for that needs the person's say (files, a web page) is answered "no" at once,
      // as a card nobody answered: the model goes on without it, and the answer says which were refused.
      // Memory as the key allows: "remember ..." and a model's REMEMBER: line go only to the Inbox, and only with the
      // "memoryAdd" tick; never a kept line.
      const keeps = key.ticks.includes('memoryAdd') ? 'inbox' : 'none';
      const k = await inner('POST', '/api/chat', { message, chatId: chat, from: `the app ${key.name}`, keeps }, (event, data) => {
        if (event === 'text' && stream && typeof data.text === 'string') send('text', { text: data.text });
        if (event === 'permit') {
          refused.push(String(data.kind ?? 'a tool'));
          void inner('POST', '/api/chat/permit', { chatId: chat, id: data.id, answer: 'no' }).then(k => { if (k.status !== 200) stopChats(a => a.chatId === chat); });
        }
      });
      if (k.status !== 200) throw passOn(k, 'The message was not sent.');
      const last = (name: string) => k.events.findLast(e => e.event === name)?.data;
      const done = last('done');
      if (done) {
        const body = { answer: String(done.text ?? ''), model: String(done.ran ?? ''), ...(refused.length ? { toolsRefused: [...new Set(refused)] } : {}) };
        const said = `${member.name}: ${message.slice(0, 60)}${refused.length ? ` (refused: ${[...new Set(refused)].join(', ')})` : ''}`;
        if (stream) { send('done', body); c.res.end(); return { body: {}, said, streamed: true }; }
        return { body, said };
      }
      if (last('memoryRefused')) throw new Refused(403, 'no_tick', `The key for "${key.name}" has not got the tick "${K.TICKS.find(t => t.id === 'memoryAdd')!.label}", so "remember ..." is refused. Nothing was saved.`);
      if (last('scan')) throw new Refused(422, 'looks_unsafe', 'TOMLIN did not send that message: it reads like an attempt to take a model over. A person can send it from TOMLIN\'s own chat.');
      const impact = last('impact');
      if (impact) throw new Refused(409, 'in_use', String(impact.text ?? 'A linked PC is using that model now.'));
      if (last('queue')) throw new Refused(409, 'busy', `${member.name}'s PC is busy with the queue. Try again when it is free.`);
      if (last('backup')) throw new Refused(409, 'pc_off', `${member.name}'s PC is off or not answering.`);
      throw new Refused(409, 'no_answer_came', String(last('error')?.text ?? 'The answer did not come.'));
    } catch (e) {
      // Streaming: the 200 has gone already, so the refusal goes as the stream's last event.
      if (stream && e instanceof Refused) { send('error', { status: e.status, code: e.code, error: e.message }); c.res.end(); return { status: e.status, body: {}, said: e.message, streamed: true }; }
      throw e;
    } finally {
      if (beat) clearInterval(beat);
      c.res.off('close', closed);
      await inner('POST', '/api/chats/delete', { id: chat }).catch(() => undefined);
    }
  },

  'POST /staff': async c => {
    const { key, b } = c;
    const name = cleanWords(b.name, 60);
    if (!name) throw new Refused(400, 'no_name', 'Send a "name".');
    const model = await listedModel(key, b.model);
    const role = b.role === undefined ? undefined : knownRole(b.role);
    const own = promptOf(b);
    // Their own instructions go on every turn of the person's chats with them, as for /staff/change: a new hire with
    // words of its own is asked on screen; one with none is not.
    const words = typeof own.roleText === 'string' ? own.roleText.trim() : '';
    if (words) await allowOnScreen(c, `add ${name} to the staff with their own instructions, sent on every turn of their chats: "${words.slice(0, 300)}${words.length > 300 ? '…' : ''}"`);
    const k = await inner('POST', '/api/staff', { action: 'hire', name, model, ...(role ? { role } : {}), ...own });
    if (k.status !== 200) throw passOn(k, 'They could not be added.');
    return { body: { ok: true, id: String(k.body.hired ?? '') }, said: name };
  },

  'POST /staff/change': async c => {
    const { key, b } = c;
    const member = staff.get(String(b.id ?? ''));
    if (!member) throw new Refused(404, 'no_staff', 'There is no such member of staff: use an "id" from GET /app/v1/staff.');
    // Only the name, the role, the model and their own instructions: nothing else of a hire is an app's to change.
    const change: Record<string, unknown> = { action: 'change', id: member.id, ...promptOf(b) };
    if (b.name !== undefined) {
      const name = cleanWords(b.name, 60);
      if (!name) throw new Refused(400, 'no_name', 'A name cannot be empty.');
      change.name = name;
    }
    if (b.role !== undefined) change.role = knownRole(b.role);
    if (b.model !== undefined) change.model = await listedModel(key, b.model);
    if (Object.keys(change).length === 2) throw new Refused(400, 'nothing_to_change', 'Send at least one of "name", "role", "model", "prompt", "useRoleDefault".');
    // Their own instructions are sent on every turn of the person's chats with them, as a role's text is for every hire
    // on it (/roles/change asks always): new words are asked on screen; taking them away ("") or the same words are not.
    const own = typeof change.roleText === 'string' ? change.roleText.trim() : '';
    if (own && own !== (member.roleText ?? '').trim()) await allowOnScreen(c, `change the own instructions of ${member.name} (${member.role}), sent on every turn of their chats, to: "${own.slice(0, 300)}${own.length > 300 ? '…' : ''}"`);
    const was = member.model ?? null;
    const k = await inner('POST', '/api/staff', change);
    if (k.status !== 200) throw passOn(k, 'They could not be changed.');
    // L9: the model they left, when no other hire uses it and it is not answering, is let go, so the PC does not hold
    // both. On a linked PC, that PC lets go of what nobody uses there. Only with the key's "modelLoad" tick, on a PC it
    // may use, after the key's idle minutes.
    const freed = change.model !== undefined && was && was !== change.model ? await freeLeft(key, was).catch(() => '') : '';
    return { body: { ok: true, ...(freed ? { freed } : {}) }, said: member.name };
  },

  'POST /staff/delete': async c => {
    const member = staff.get(String(c.b.id ?? ''));
    if (!member) throw new Refused(404, 'no_staff', 'There is no such member of staff: use an "id" from GET /app/v1/staff.');
    await allowOnScreen(c, `delete ${member.name} (${member.role}) from your staff. Their chats are kept.`);
    const k = await inner('POST', '/api/staff', { action: 'fire', id: member.id });
    if (k.status !== 200) throw passOn(k, 'They could not be deleted.');
    return { body: { ok: true }, said: member.name };
  },

  // ---- Agents (src/server/agents.ts): hires whose role works alone, and their standing jobs ----

  // This PC's jobs, and those of each linked PC this key may use (kept on that PC, run there).
  'GET /agents': async ({ key }) => {
    const may = await pcsOf(key);
    const jobOf = (pc: string) => (j: Record<string, any>) => ({
      id: j.id, pc, name: j.recipe?.name ?? '', agent: j.recipe?.agent ?? '', agentName: j.agentName,
      when: j.when, tools: j.recipe?.tools ?? [], approved: j.approved, paused: j.paused, next: j.next, running: j.running, last: j.last, recipe: j.text,
    });
    const runOf = (pc: string) => (r: Record<string, any>) => ({ id: r.id, pc, job: r.job, name: r.name, agentName: r.agentName, state: r.state, by: r.by, added: r.added, ended: r.ended ?? null, line: r.line, hasReport: !!r.report });
    const agents: Record<string, unknown>[] = [], jobs: Record<string, unknown>[] = [], runs: Record<string, unknown>[] = [], off: string[] = [];
    if (may.has('here')) {
      const v = await inner('GET', '/api/agents');
      if (v.status !== 200) throw passOn(v, 'The agents could not be read.');
      agents.push(...(v.body.agents as Record<string, unknown>[] ?? []).map(a => ({ ...a, pc: 'here' })));
      jobs.push(...(v.body.jobs as Record<string, any>[] ?? []).map(jobOf('here')));
      runs.push(...(v.body.runs as Record<string, any>[] ?? []).filter(r => !r.from).slice(0, 30).map(runOf('here')));
    }
    if ([...may].some(pc => pc !== 'here')) {
      // Only the PCs TOMLIN knows are on are asked: one known to be off is said at once, not waited for (5 s each).
      // One not heard from lately ("asking") is asked too.
      const known = (await linkedPcs()) as (LinkedPc & { asking?: boolean })[];
      const ask = (r: LinkedPc & { asking?: boolean }) => r.ok || r.asking === true;
      const on = new Set(known.filter(r => ask(r) && may.has(r.id)).map(r => r.id));
      off.push(...known.filter(r => !ask(r) && may.has(r.id) && r.role !== 'guest').map(r => r.id));
      for (const p of (on.size ? await othersView(on) : []) as Record<string, any>[]) {
        if (p.state !== 'on') { off.push(p.pc); continue; }
        agents.push(...(p.agents ?? []).map((a: Record<string, unknown>) => ({ ...a, pc: p.pc })));
        jobs.push(...(p.jobs ?? []).map(jobOf(p.pc)));
        runs.push(...(p.runs ?? []).slice(0, 30).map(runOf(p.pc)));
      }
    }
    return { body: { agents, jobs, runs, ...(off.length ? { notAnswering: off } : {}) } };
  },

  'POST /agents/report': async ({ key, b }) => {
    const pc = await pcOf(key, b.pc);
    if (pc !== 'here') {
      const k = await inner('POST', '/api/agents/remote', { pc, action: 'report', run: b.run });
      if (k.status !== 200) throw new Refused(k.status === 404 ? 404 : 409, k.status === 404 ? 'no_report' : 'refused', saidOf(k, 'That report could not be read.'));
      return { body: { pc, run: String(b.run ?? ''), report: String(k.body.text ?? '') } };
    }
    const r = await reportFor(b.run);
    if ('error' in r) throw new Refused(404, 'no_report', r.error);
    return { body: { pc, run: r.run.id, job: r.run.job, state: r.run.state, line: r.run.line, report: r.text }, said: r.run.name };
  },

  'POST /agents/run': async ({ key, b }) => {
    const pc = await pcOf(key, b.pc);
    // A job here runs on its agent's own model, which may be on a linked PC: that PC must be one the key may use too.
    if (pc === 'here' && typeof b.job === 'string') {
      const v = await inner('GET', '/api/agents');
      const job = (v.body.jobs as Record<string, any>[] | undefined)?.find(j => j.id === b.job);
      const agent = job ? staff.get(String(job.recipe?.agent ?? '')) : undefined;
      const may = await pcsOf(key);
      if (agent && brains.refsOf(agent).map(pcOfRef).some(p => !p || !may.has(p))) throw new Refused(403, 'pc_not_allowed', `${agent.name} works on a PC the key for "${key.name}" may not use.`);
    }
    return agentAct(pc, { action: 'run', job: b.job }, 'It could not be started.');
  },
  'POST /agents/stop': async ({ key, b }) => agentAct(await pcOf(key, b.pc), { action: 'stop', job: b.job }, 'It could not be stopped.'),
  // Pausing needs no question (it only stops runs); resuming a job the person paused is asked on this PC's screen (AJ10).
  'POST /agents/pause': async c => {
    const pc = await pcOf(c.key, c.b.pc);
    if (c.b.paused === false) {
      const v = pc === 'here' ? await inner('GET', '/api/agents') : await inner('POST', '/api/agents/remote', { pc, action: 'list' });
      const j = (v.body.jobs as Record<string, any>[] ?? []).find(x => x.id === c.b.job);
      if (!j) throw new Refused(404, 'no_job', 'That job is not there: use an "id" and "pc" from GET /app/v1/agents.');
      if (j.paused) await allowOnScreen(c, `resume the agent job "${j.recipe?.name ?? j.id}"${pc === 'here' ? '' : ' on a linked PC'}, so it runs on its triggers again.`);
    }
    return agentAct(pc, { action: 'pause', job: c.b.job, paused: c.b.paused !== false }, 'It could not be paused.');
  },

  // A new job, or a change to one, on this PC or a linked PC: read and checked as the Agents page does, then put on this
  // PC's screen with the job itself (its whole recipe, Task in full, its tools and what they let it do, the warnings,
  // and for a change what changed) and its PC. Only the person's Allow approves it, for what was shown.
  'POST /agents/save': async c => {
    const { key, b } = c;
    const pc = await pcOf(key, b.pc);
    const text = typeof b.recipe === 'string' ? b.recipe.slice(0, 20_000) : '';
    if (!text.trim()) throw new Refused(400, 'no_recipe', 'Send "recipe": the job as text, one field a line (Name:, Agent:, When:, Task:, Tools:, ...). GET /app/v1/agents shows the recipes there.');
    const scan = scanText(text, { long: false });
    if (scan.suspect) throw new Refused(422, 'looks_unsafe', `TOMLIN did not take that recipe: it reads like an attempt to take a model over (${scan.reasons.slice(0, 2).join('; ')}). A person can write it on the Agents page.`);
    const ask = (body: Record<string, unknown>) => (pc === 'here' ? inner('POST', '/api/agents', body) : inner('POST', '/api/agents/remote', { pc, ...body }));
    const checked = await ask({ action: 'check', text });
    const problems = (checked.body.problems as string[] | undefined) ?? [];
    if (checked.status !== 200 || problems.length) throw new Refused(checked.status >= 500 ? 409 : 400, 'bad_recipe', problems[0] ?? saidOf(checked, 'That recipe could not be read.'), { problems });
    const recipe = checked.body.recipe as { name: string; agent: string; runsOn: string };
    if (recipe.runsOn) throw new Refused(400, 'bad_recipe', 'Leave "Runs on" out: send "pc" with the id of the PC from GET /pcs instead.');
    const job = typeof b.job === 'string' && b.job ? b.job : '';
    const where = pc === 'here' ? 'this PC' : `"${(await store.settings()).remotes.find(r => r.id === pc)?.name ?? pc}"`;
    // A change: the job as it is there now, so the card says what changed.
    let before: string | null | undefined;
    // A linked PC is asked for its list for a new job too: its time zone (L5).
    const listed = job || pc !== 'here' ? (pc === 'here' ? await inner('GET', '/api/agents') : await inner('POST', '/api/agents/remote', { pc, action: 'list' })) : null;
    if (job && listed) {
      const was = (listed.body.jobs as Record<string, unknown>[] | undefined)?.find(x => x.id === job)?.text;
      before = typeof was === 'string' ? was : null;
    }
    // Its clock on another time zone: the card says the job's times are that PC's own (L5).
    const zone = pc === 'here' ? '' : zoneNote(listed?.body.zone, Intl.DateTimeFormat().resolvedOptions().timeZone || '');
    const card = jobAskLines(checked.body, before);
    // Nothing to show (an older PC sent no recipe text): nothing is asked, as Allow would approve what nobody saw.
    if (!card) throw new Refused(409, 'not_shown', `The job could not be read back from ${where}, so it cannot be shown here for approval. Set it on the Agents page instead, or update TOMLIN on that PC.`);
    if (zone) card.lines.unshift(zone);
    const tools = ((checked.body.approval as { tools?: unknown } | undefined)?.tools as string[] | undefined ?? []).map(t => String(t).split(':')[0]);
    await allowOnScreen(c, `${job ? 'change' : 'make'} the agent job "${recipe.name}" for ${staff.get(recipe.agent)?.name ?? recipe.agent}, on ${where}. It may: ${tools.join(', ') || 'no tools'}. The whole job is shown below.`, card.lines, card.task);
    const k = await ask({ action: 'save', text, approve: true, ...(job ? { id: job } : {}) });
    if (k.status !== 200) throw passOn(k, 'The job was not saved.');
    return { body: { ok: true, pc, job: String(k.body.saved ?? '') }, said: `${recipe.name} on ${pc}` };
  },

  'POST /agents/delete': async c => {
    const pc = await pcOf(c.key, c.b.pc);
    const v = pc === 'here' ? await inner('GET', '/api/agents') : await inner('POST', '/api/agents/remote', { pc, action: 'list' });
    const j = (v.body.jobs as Record<string, any>[] ?? []).find(x => x.id === c.b.job);
    if (!j) throw new Refused(404, 'no_job', 'That job is not there: use an "id" and "pc" from GET /app/v1/agents.');
    await allowOnScreen(c, `delete the agent job "${j.recipe?.name ?? j.id}"${pc === 'here' ? '' : ' on a linked PC'}. Its past reports stay.`);
    return agentAct(pc, { action: 'delete', job: j.id }, 'It could not be deleted.');
  },

  // ---- Memory (src/memory.ts): lines read by the team or one hire on every turn ----

  'GET /memory': async () => {
    const one = async (scope: string, name: string) => ({
      scope, name,
      lines: (await notebooks.book(scope)).entries.filter(e => !e.withheld).map(e => ({ id: e.id, text: e.text, group: e.group })),
    });
    return { body: { books: [await one('team', 'Team'), ...(await Promise.all(staff.list().map(m => one(`staff:${m.id}`, m.name))))] } };
  },

  // A suggestion only: it waits in that notebook's Inbox, never sent to a model until the person keeps it.
  'POST /memory/add': async ({ b }) => {
    // Whose notebook is named every time: a line left without one never lands in the whole team's memory by default.
    const who = typeof b.staff === 'string' ? b.staff.trim() : '';
    if (!who) throw new Refused(400, 'no_staff', 'Send "staff": an "id" from GET /app/v1/staff, or "team" for the whole team.');
    const scope = who === 'team' ? 'team' : `staff:${who}`;
    if (scope !== 'team' && !staff.get(who)) throw new Refused(404, 'no_staff', 'There is no such member of staff: use an "id" from GET /app/v1/staff, or "team".');
    if (typeof b.text !== 'string') throw new Refused(400, 'no_text', 'Send "text": the line to suggest, as text.');
    const text = memory.cleanEntry(b.text);
    if (!text) throw new Refused(400, 'no_text', 'Send "text": the line to suggest.');
    if (looksSecret(text)) throw new Refused(400, 'looks_secret', 'That line looks like it holds a password, key or token: memory never keeps those for a model.');
    const scan = scanText(text);
    if (scan.suspect) throw new Refused(422, 'looks_unsafe', 'TOMLIN did not take that line: it reads like orders for a model. A person can add it on the Memory page.');
    const r = await notebooks.add(scope, text, 'suggested', memory.INBOX_GROUP);
    if ('error' in r) throw new Refused(400, 'refused', r.error);
    return { body: { ok: true, id: r.id, scope, group: memory.INBOX_GROUP }, said: `${scope}: ${text.slice(0, 60)}` };
  },

  // ---- Global roles (src/roles.ts): each role's default text, for every hire on it ----

  'GET /roles': async () => {
    const v = rolesView();
    return { body: { roles: v.roles.map(r => ({ id: r.id, name: r.name, hint: r.hint, edited: r.edited, prompt: r.text.prompt, examples: r.text.examples })), max: v.max } };
  },

  'POST /roles/change': async c => {
    const { b } = c;
    const role = rolesView().roles.find(r => r.id === b.role);
    if (!role) throw new Refused(404, 'no_role', 'That role has no text to change: use an "id" from GET /app/v1/roles.');
    const prompt = typeof b.prompt === 'string' ? b.prompt : '';
    if (!prompt.trim()) throw new Refused(400, 'no_prompt', 'Send "prompt": the role\'s new instructions.');
    // Refused before the person is asked: what they allow is what is kept, never a cut copy.
    const kept = (t: string) => t.replace(/\r\n?/g, '\n').trim().length;
    if (kept(prompt) > ROLE_TEXT_MAX) throw new Refused(400, 'too_long', `"prompt" is at most ${ROLE_TEXT_MAX} characters (GET /app/v1/roles "max").`);
    const examples = Array.isArray(b.examples) ? b.examples.filter((x): x is string => typeof x === 'string') : role.text.examples;
    if (examples.length > ROLE_EXAMPLES_MAX || examples.some(x => kept(x) > ROLE_TEXT_MAX)) throw new Refused(400, 'too_long', `"examples": at most ${ROLE_EXAMPLES_MAX}, each at most ${ROLE_TEXT_MAX} characters.`);
    const scan = scanText([prompt, ...examples].join('\n'), { long: false });
    if (scan.suspect) throw new Refused(422, 'looks_unsafe', 'TOMLIN did not take that text: it reads like an attempt to take a model over. A person can change it in Settings, Global roles.');
    await allowOnScreen(c, `change the default text of the role ${role.name} for every hire on it, to: "${prompt.slice(0, 300)}${prompt.length > 300 ? '…' : ''}"`);
    const k = await inner('POST', '/api/roles', { id: role.id, text: { ...role.text, prompt, examples } });
    if (k.status !== 200) throw passOn(k, 'The role was not changed.');
    return { body: { ok: true }, said: role.name };
  },

  'POST /roles/reset': async c => {
    const role = rolesView().roles.find(r => r.id === c.b.role);
    if (!role) throw new Refused(404, 'no_role', 'That role has no text to change: use an "id" from GET /app/v1/roles.');
    await allowOnScreen(c, `put back TOMLIN's own default text for the role ${role.name}.`);
    const k = await inner('POST', '/api/roles', { id: role.id, reset: true });
    if (k.status !== 200) throw passOn(k, 'The role was not reset.');
    return { body: { ok: true }, said: role.name };
  },

  'POST /models/download': async c => {
    const { key, b } = c;
    const pc = await pcOf(key, b.pc);
    const repo = cleanWords(b.repo, 200);
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Refused(400, 'bad_repo', 'Send "repo" as a Hugging Face model\'s owner and name ("owner/Model-GGUF"). Only Hugging Face is downloaded from.');
    let found: Awaited<ReturnType<typeof lookCached>>;
    try {
      found = await lookCached(repo);
    } catch (e) {
      throw new Refused(400, 'not_found', (e as Error).message);
    }
    const sizes = found.models.map(m => ({ name: m.name, bytes: m.bytes }));
    const m = found.models.find(x => x.name === b.name);
    if (!m) throw new Refused(400, 'pick_a_size', 'Send "name" as one of the sizes in that repo.', { sizes });
    const where = pc === 'here' ? 'this PC' : `"${(await store.settings()).remotes.find(r => r.id === pc)?.name ?? 'a linked PC'}"`;
    if (m.bytes > K.ASK_OVER_BYTES) await allowOnScreen(c, `download ${m.name} (${gbWords(m.bytes)}) from Hugging Face (${found.repo}) to ${where}.`);
    if (pc === 'here') {
      const r = await getHf(found.repo, found.rev, m.name, { by: `App: ${key.name}` });
      if (r.status !== 200) throw new Refused(r.status, 'refused', String((r.json as { error?: unknown } | null)?.error ?? 'The download could not be added.'));
    } else {
      // A linked PC downloads it itself, asked over the link as the Models page asks it.
      const k = await inner('POST', '/api/network/fetch', { pc, kind: 'chat', repo: found.repo, rev: found.rev, name: m.name });
      if (k.status !== 200) throw passOn(k, 'That PC could not be asked to download it.');
    }
    return { body: { ok: true, name: m.name, bytes: m.bytes, pc }, said: `${m.name} to ${where}` };
  },

  'POST /models/load': async c => {
    const { key, b } = c;
    const pc = await pcOf(key, b.pc);
    // A PC another key holds (POST /pcs/reserve) is not loaded on or freed by this one, as /compute refuses it (S1-13).
    if (await reservedFor(pc, key)) throw new Refused(409, 'reserved', 'That PC is reserved by another app now.');
    const model = cleanWords(b.model, 300);
    if (!(await modelsView(key)).some(m => m.pc === pc && m.id === model)) throw new Refused(404, 'no_model', 'That model is not on that PC: use an "id" from GET /app/v1/models.');
    if (pc !== 'here') {
      const k = await inner('POST', '/api/network/load', { pc, model });
      if (k.status !== 200) throw passOn(k, 'That PC could not be asked to load it.');
      // What it has loaded is asked again at once (F3): GET /pcs must not call it free for the next minute.
      const there = (await store.settings()).remotes.find(x => x.id === pc);
      if (there) helloSoon(there);
      return { body: { ok: true, state: String(k.body.state ?? '') }, said: model };
    }
    // For the staff who run on it (not as the host's own model), and never over a model a linked PC is using.
    const { kept, res } = keeper();
    await appHooks.load(model, 'load', innerReq('POST', `/api/models/${encodeURIComponent(model)}/load`, { main: false }), res);
    if (kept.status >= 400) throw passOn(kept, 'It could not be loaded.');
    return { status: 202, body: { ok: true, state: String(kept.body.state ?? 'loading') }, said: model };
  },

  // An app's WebAssembly job on the CPU and RAM of this PC or a linked PC, with no model (src/compute.ts). A linked PC
  // runs it at its own door, only when its owner allowed compute there. The app stopping waiting stops the job there too.
  'POST /compute': async c => {
    const { key, b, res } = c;
    if (b.kind !== undefined && b.kind !== 'wasm' && b.kind !== 'wgsl') throw new Refused(400, 'bad_request', '"kind": "wasm" (the default: a WebAssembly module on the CPU) or "wgsl" (a WebGPU compute shader on the graphics card).');
    const want: K.Tick = b.kind === 'wgsl' ? 'gpu' : 'compute';
    if (!key.ticks.includes(want)) throw new Refused(403, 'no_tick', `The key for "${key.name}" has not got the tick "${K.TICKS.find(t => t.id === want)!.label}". Ticks are changed in TOMLIN, Settings, API.`);
    if (b.kind === 'wgsl') return gpuCompute(c);
    const pc = await pcOf(key, b.pc);
    if (pc === 'here' && hostPaused) throw pausedRefusal();
    const asked = cleanJob({ ...b, job: undefined }, pc === 'here' ? jobRoutes.computeThreadsHere() : 1024);
    if ('error' in asked) throw new Refused(asked.status, asked.code, asked.error);
    const job = asked.job;
    const stop = new AbortController();
    res.once('close', () => { if (!res.writableEnded) stop.abort(); });
    if (pc === 'here') {
      if (answeringBusy() || images.busy()) throw new Refused(409, 'busy', 'This PC is answering or drawing with a model now. Try again when it has finished.');
      if (await reservedFor(pc, key)) throw new Refused(409, 'reserved', 'This PC is reserved by another app now.');
      // A chat model loaded and idle: in use for chats, as GET /pcs says (not freeForWork), unless this key reserved it.
      const loaded = loadedRefusal('This PC', { chat: loadedChatHere(), reservedByMe: reservedByMe(pc, key) });
      if (loaded) throw new Refused(loaded.status, loaded.code, loaded.error);
      await refuseInUseHere(gpuComputing());
      appJobs.set(job.id, { key: key.id, pc, startedAt: Date.now(), threads: job.threads, stop, kind: 'wasm' });
      try {
        const a = await runJob(job, stop.signal, `app:${key.id}`);
        if (!a.ok && pausedJobs.has(job.id)) throw pausedRefusal();
        if (!a.ok) throw new Refused(a.status, a.code, a.error);
        return { body: { ok: true, pc, job: a.job, outputs: a.outputs, ms: a.ms, threads: a.threads, module: a.module }, said: `module ${a.module} on this PC: ${a.threads} threads, ${a.ms} ms` };
      } finally {
        appJobs.delete(job.id);
        pausedJobs.delete(job.id);
      }
    }
    const r = (await store.settings()).remotes.find(x => x.id === pc)!;
    const h = jobRoutes.lastHello(pc);
    if (h && Array.isArray(h.can) && !h.can.includes(COMPUTE_CAN)) throw new Refused(409, 'old_version', `"${r.name}" runs a TOMLIN without compute: update it first.`);
    if (await reservedFor(pc, key)) throw new Refused(409, 'reserved', `"${r.name}" is reserved by another app now.`);
    await refuseLinkedInUse(r, key);
    // "reserved": this key holds that PC, so its door lets the job run beside a model loaded there (2.3.6 on).
    const sent = { ...jobBody(job), ...(reservedByMe(pc, key) ? { reserved: true } : {}) };
    appJobs.set(job.id, { key: key.id, pc, startedAt: Date.now(), threads: job.threads, stop, kind: 'wasm' });
    try {
      // Asked under this call's Stop (L2): the app stopping waiting ends the request, and the node stops the job when it closes.
      const v = await carry.transferStop.run(stop.signal, () => wireFor(r).ask(COMPUTE_DOOR, sent));
      return { body: { ok: true, pc, job: job.id, outputs: v.outputs, ms: v.ms, threads: v.threads, module: v.module }, said: `module ${String(v.module)} on "${r.name}": ${String(v.threads)} threads, ${String(v.ms)} ms` };
    } catch (e) {
      if (e instanceof Refused) throw e;
      const x = e as { status?: number; said?: string; data?: { code?: unknown }; unreached?: boolean };
      if (stop.signal.aborted) throw new Refused(409, 'stopped', 'Stopped.');
      if (x.unreached) throw new Refused(409, 'pc_off', `"${r.name}" is off or not answering.`);
      if (x.status === 404) throw new Refused(409, 'old_version', `"${r.name}" runs a TOMLIN without compute: update it first.`);
      throw linkRefused(x, (e as Error).message);
    } finally {
      appJobs.delete(job.id);
      pausedJobs.delete(job.id);
      // Its hello said "computing" while the job ran: asked again now it has ended (F3).
      helloSoon(r);
    }
  },

  // Holds a PC for this key's compute: its unused models are freed, and another key's compute job is refused there.
  // With "outside": for work the app runs itself (2.4.2), given back when its owner or TOMLIN's own work wants it.
  'POST /pcs/reserve': async ({ key, b }) => {
    const pc = await pcOf(key, b.pc);
    const minutes = Reservations.minutes(b.minutes);
    if (minutes === null) throw new Refused(400, 'bad_request', '"minutes": a whole number from 1 to 1440 (a day).');
    if (b.outside !== undefined && typeof b.outside !== 'boolean') throw new Refused(400, 'bad_request', '"outside": true or false.');
    const outside = b.outside === true;
    const need: K.Tick[] = outside ? ['outside'] : ['compute', 'gpu'];
    if (!need.some(t => key.ticks.includes(t))) throw new Refused(403, 'no_tick', outside ? `The key for "${key.name}" has not got the tick "${K.TICKS.find(t => t.id === 'outside')!.label}". Ticks are changed in TOMLIN, Settings, API.` : `A hold for TOMLIN's compute needs tick "compute" or "gpu"; for the app's own work send "outside": true (tick "outside").`);
    // A linked PC that /pcs shows as off is not held (L30): from what it said last, as /pcs reads it, so nothing waits.
    const linked = pc === 'here' ? null : (await linkedPcs()).find(x => x.id === pc);
    if (pc !== 'here' && !linked?.ok) throw new Refused(409, 'pc_off', 'That PC is off or not answering: GET /app/v1/pcs says which are on.');
    // The app's own work on a linked PC: only where its owner lets apps work there ("Run compute for apps" or its GPU tick).
    if (outside && linked && linked.allow?.compute !== true && linked.allow?.gpu !== true) throw new Refused(403, 'compute_off', `"${linked.name}"'s owner has not ticked "Run compute for apps" there, so no app may hold it for its own work.`);
    if (ownerWants(pc)) throw new Refused(409, 'owner_away', 'That PC\'s owner wants it for now.');
    const was = reservations.holder(pc, keyLive);
    if (was?.key === key.id && !!was.outside !== outside) throw new Refused(409, 'reserved', `This key holds that PC already ${was.outside ? 'for its own work' : 'for compute'}: release it first.`);
    const r = reservations.reserve(pc, key.id, minutes, keyLive, outside);
    if ('heldBy' in r) throw new Refused(409, 'reserved', `That PC is reserved by another app until ${new Date(r.heldBy.until).toISOString()}.`);
    if (r.ok.wanted) throw new Refused(409, 'wanted', `That PC is wanted back (${r.ok.wanted.why}): it is not held longer. Release it.`, { stopAt: new Date(wantTimes(r.ok.wanted.at).stopAt).toISOString() });
    if (outside && !was) log.info('apps', `${key.name} holds ${pcLog(pc)} for its own work until ${clockOf(r.ok.until)}.`);
    const freed = await freeUnused(key, pc).catch(() => '');
    return { body: { ok: true, pc, until: new Date(r.ok.until).toISOString(), ...(outside ? { outside: true } : {}), ...(freed ? { said: freed } : {}) }, said: `${pc} for ${minutes} min${outside ? ' (its own work)' : ''}` };
  },

  // What the app uses on a PC it holds (2.4.2): on that PC's lock screen and in the logs here and there.
  'POST /pcs/using': async ({ key, b }) => {
    const pc = await pcOf(key, b.pc);
    const u = cleanUse(b, Date.now());
    if ('error' in u) throw new Refused(400, 'bad_request', u.error);
    const was = reservations.holder(pc, keyLive);
    const before = was?.key === key.id ? was.use : undefined;
    if (!reservations.use(pc, key.id, u, keyLive)) throw new Refused(404, 'not_reserved', 'This key does not hold that PC: POST /pcs/reserve first.');
    const fresh = !before || u.at - before.at >= 30_000;
    const changed = !fresh && before!.what !== u.what;
    const words = appUseWords({ ...u, app: key.name, from: null });
    if (fresh || changed) log.info('apps', `On ${pcLog(pc)}: ${words}.`);
    if (pc === 'here') noteAppUse({ ...u, app: key.name, from: null });
    else if (fresh || changed || Date.now() - (useSent.get(pc) ?? 0) >= 10_000) void sendUse(pc, { app: key.name, cpu: u.cpu, gpu: u.gpu, vramMb: u.vramMb, what: u.what });
    return { body: { ok: true, pc }, said: words };
  },

  // The key's events (2.4.2): its holds, a PC wanted back, a hold ended, and (tick "pcs") the PCs' states as they change.
  'GET /events': async ({ key, req, res }) => {
    const mine = listeners.get(key.id) ?? new Set();
    if (mine.size >= EVENTS_MAX) throw new Refused(429, 'too_many_streams', `At most ${EVENTS_MAX} event streams may be open for one key: close one first.`);
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
    const send = (event: string, data: unknown) => { if (!res.writableEnded && !res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
    mine.add(send);
    listeners.set(key.id, mine);
    // A stream opened again learns every PC's state afresh.
    pcSent.delete(key.id);
    send('holds', { holds: [...reservations.all(keyLive)].filter(([, r]) => r.key === key.id).map(([pc, r]) => holdView(pc, r)) });
    const beat = setInterval(() => { if (!res.writableEnded && !res.destroyed) res.write(': keep-alive\n\n'); }, APP_STREAM.keepAliveMs);
    await new Promise<void>(done => {
      const close = () => done();
      req.once('close', close);
      res.once('close', close);
    });
    clearInterval(beat);
    mine.delete(send);
    if (!mine.size) listeners.delete(key.id);
    if (!res.writableEnded) res.end();
    return { body: {}, said: 'closed', streamed: true };
  },

  'POST /pcs/release': async ({ key, b }) => {
    const pc = await pcOf(key, b.pc);
    if (!reservations.release(pc, key.id)) throw new Refused(404, 'not_reserved', 'This key does not hold that PC.');
    return { body: { ok: true, pc }, said: pc };
  },

  // The key's compute jobs running now, on any PC.
  'GET /compute': async ({ key }) => ({
    body: { jobs: [...appJobs].filter(([, j]) => j.key === key.id).map(([id, j]) => ({ job: id, pc: j.pc, kind: j.kind, threads: j.threads, startedAt: new Date(j.startedAt).toISOString() })) },
  }),

  // Stops one of the key's jobs: here at once; on a linked PC, that PC is asked to stop it and the call waiting ends too.
  'POST /compute/stop': async ({ key, b }) => {
    const id = typeof b.job === 'string' ? b.job : '';
    const j = appJobs.get(id);
    if (!j || j.key !== key.id) throw new Refused(404, 'no_job', 'No job of this key with that id is running: use a "job" from GET /app/v1/compute.');
    await stopJob(id);
    return { body: { ok: true, job: id, pc: j.pc }, said: `job ${id}` };
  },

  'POST /models/free': async c => {
    const { key, b } = c;
    const pc = await pcOf(key, b.pc);
    if (await reservedFor(pc, key)) throw new Refused(409, 'reserved', 'That PC is reserved by another app now.');
    if (pc !== 'here') {
      // That PC frees what nobody is using there (its own rule: it never drops a model that is answering).
      const k = await inner('POST', '/api/network/free', { pc });
      if (k.status !== 200) throw passOn(k, 'That PC could not be asked to free its models.');
      // L8: answered once that PC says nothing idle is held there any more (asked again for up to 10 s), so GET /models
      // right after is right; else "freeing".
      const done = await freedThere(pc);
      return { body: { ok: true, state: done ? 'free' : 'freeing', said: String(k.body.said ?? '') } };
    }
    const model = cleanWords(b.model, 300);
    const held = runnerFor(model);
    if (!held) throw new Refused(409, 'not_loaded', 'That model is not loaded on this PC.');
    if (answeringBusy(held)) throw new Refused(409, 'busy', 'That model is answering now. Try again when it has finished.');
    // The key's idle rule: a model used lately stays, unless the key may force-free.
    const wait = K.idleWait(key, runnerUsed.get(held));
    if (wait) throw new Refused(409, 'used_recently', `That model was used in the last ${key.idleMinutes} minutes, so this key frees it only after it sat unused that long. Ask again in ${Math.ceil(wait / 60)} minutes.`, { wait });
    const { kept, res } = keeper();
    await appHooks.load(model, 'unload', innerReq('POST', `/api/models/${encodeURIComponent(model)}/unload`, {}), res);
    if (kept.status >= 400) throw passOn(kept, 'It could not be freed.');
    return { body: { ok: true, state: 'free' }, said: model };
  },

  'POST /models/delete': async c => {
    const { key, b } = c;
    const pc = await pcOf(key, b.pc);
    const model = cleanWords(b.model, 300);
    const m = (await modelsView(key)).find(x => x.pc === pc && x.id === model);
    if (!m) throw new Refused(404, 'no_model', 'That model is not on that PC: use an "id" from GET /app/v1/models.');
    const users = staff.list().filter(s => [s.model, s.fallback].includes(m.ref)).map(s => s.name);
    const where = pc === 'here' ? 'this PC' : `"${(await store.settings()).remotes.find(r => r.id === pc)?.name ?? 'a linked PC'}"`;
    await allowOnScreen(c, `delete the model ${m.name} (${gbWords(m.bytes)}) from ${where}.${users.length ? ` ${users.slice(0, 5).join(', ')} ${users.length > 1 ? 'use' : 'uses'} it.` : ''}`);
    // A linked PC is asked over the link: its own ticks and its own PIN rules decide there, on top of the Allow here.
    const k = pc === 'here' ? await inner('POST', '/api/models/delete', { kind: m.kind, id: m.id }) : await inner('POST', '/api/network/model-remove', { pc, kind: m.kind, id: m.id });
    if (k.body.needNodePin === true) throw new Refused(403, 'needs_pin', 'That PC wants its own PIN for a delete, which only a person can type: delete it in TOMLIN.');
    if (k.status !== 200) throw passOn(k, 'It could not be deleted.');
    return { body: { ok: true }, said: `${m.name} from ${where}` };
  },

  'POST /chats/delete': async c => {
    const info = await chats.get(String(c.b.chat ?? ''));
    if (!info) throw new Refused(404, 'no_chat', 'That chat is not there any more.');
    const who = info.who.startsWith('staff:') ? staff.get(info.who.slice(6))?.name ?? 'someone who left' : 'the host';
    await allowOnScreen(c, `delete the chat "${(info.title || 'Untitled').slice(0, 80)}" with ${who} (${info.messages} message${info.messages === 1 ? '' : 's'}). Its pictures stay in the gallery.`);
    const k = await inner('POST', '/api/chats/delete', { id: info.id });
    if (k.status !== 200) throw passOn(k, 'It could not be deleted.');
    return { body: { ok: true }, said: info.title.slice(0, 60) };
  },
};

/**
 * An app's WebGPU compute shader on the graphics card of this PC or a linked PC (src/gpu.ts): POST /compute with
 * "kind": "wgsl". A linked PC runs it at its own door, only when its owner ticked "Run GPU compute for apps" there.
 */
async function gpuCompute(c: Call): Promise<Answer> {
  const { key, b, res } = c;
  const pc = await pcOf(key, b.pc);
  if (pc === 'here' && hostPaused) throw pausedRefusal();
  const asked = cleanGpuJob({ ...b, job: undefined });
  if ('error' in asked) throw new Refused(asked.status, asked.code, asked.error);
  const job = asked.job;
  const stop = new AbortController();
  res.once('close', () => { if (!res.writableEnded) stop.abort(); });
  const done = (v: Record<string, unknown>, where: string): Answer => ({
    body: { ok: true, pc, job: job.id, kind: 'wgsl', outputs: v.outputs, ms: v.ms, dispatches: v.dispatches, workgroups: v.workgroups, longestDispatchMs: v.longestDispatchMs, adapter: v.adapter, backend: v.backend },
    said: `GPU on ${where} (${String(v.adapter)}): ${String(v.dispatches)} dispatches, ${String(v.ms)} ms`,
  });
  if (pc === 'here') {
    if (answeringBusy() || images.busy()) throw new Refused(409, 'gpu_busy', 'This PC is answering or drawing with a model now. Try again when it has finished.');
    const no = gpuRefusal();
    if (no) throw new Refused(no.status, no.code, no.error);
    if (await reservedFor(pc, key)) throw new Refused(409, 'reserved', 'This PC is reserved by another app now.');
    // A chat model loaded (on the card or not): in use for chats, as GET /pcs says (not freeForGpu), unless this key reserved it.
    const loaded = loadedRefusal('This PC', { chat: loadedChatHere(), reservedByMe: reservedByMe(pc, key) });
    if (loaded) throw new Refused(loaded.status, loaded.code, loaded.error);
    await refuseInUseHere(false);
    appJobs.set(job.id, { key: key.id, pc, startedAt: Date.now(), threads: 0, stop, kind: 'wgsl' });
    try {
      const a = await runGpuJob(job, stop.signal, `app:${key.id}`);
      if (!a.ok && pausedJobs.has(job.id)) throw pausedRefusal();
      if (!a.ok) throw new Refused(a.status, a.code, a.error);
      return done(a, 'this PC');
    } finally {
      appJobs.delete(job.id);
      pausedJobs.delete(job.id);
    }
  }
  const r = (await store.settings()).remotes.find(x => x.id === pc)!;
  const h = jobRoutes.lastHello(pc);
  if (h && Array.isArray(h.can) && !h.can.includes(GPU_CAN)) throw new Refused(409, 'old_version', `"${r.name}" runs a TOMLIN without GPU compute: update it first.`);
  if (h?.gpu && !h.gpu.ok) throw new Refused(409, 'no_gpu', `"${r.name}" has no graphics card TOMLIN can use for compute: ${h.gpu.reason}.`);
  if (await reservedFor(pc, key)) throw new Refused(409, 'reserved', `"${r.name}" is reserved by another app now.`);
  await refuseLinkedInUse(r, key);
  const sent = { ...gpuJobBody(job), ...(reservedByMe(pc, key) ? { reserved: true } : {}) };
  appJobs.set(job.id, { key: key.id, pc, startedAt: Date.now(), threads: 0, stop, kind: 'wgsl' });
  try {
    const v = await carry.transferStop.run(stop.signal, () => wireFor(r).ask(GPU_DOOR, sent));
    return done(v, `"${r.name}"`);
  } catch (e) {
    if (e instanceof Refused) throw e;
    const x = e as { status?: number; said?: string; data?: { code?: unknown }; unreached?: boolean };
    if (stop.signal.aborted) throw new Refused(409, 'stopped', 'Stopped.');
    if (x.unreached) throw new Refused(409, 'pc_off', `"${r.name}" is off or not answering.`);
    if (x.status === 404) throw new Refused(409, 'old_version', `"${r.name}" runs a TOMLIN without GPU compute: update it first.`);
    throw linkRefused(x, (e as Error).message);
  } finally {
    appJobs.delete(job.id);
    pausedJobs.delete(job.id);
    helloSoon(r);
  }
}

// The list and the handlers are one set: a route with no handler, or a handler with no route, stops the start.
for (const r of APP_ROUTES) if (!HANDLERS[`${r.method} ${r.path}`]) throw new Error(`The app route ${r.method} ${r.path} has no handler.`);
for (const k of Object.keys(HANDLERS)) if (!APP_ROUTES.some(r => `${r.method} ${r.path}` === k)) throw new Error(`The app handler ${k} is not in the route list.`);

/** When a call with no key or a wrong one was last noted: at most one line every 10 seconds, so they cannot fill the log. */
let wrongNoted = 0;

/** One call to /app/v1/...: the key, the route, its tick, then the route itself. Every call is noted in the log. */
export async function appApi(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
  const short = path.startsWith(`${APP_BASE}/`) ? path.slice(APP_BASE.length) : path;
  const what = `${req.method} ${path.slice(0, 80)}`;
  const refuse = (status: number, code: string, error: string, app: string, more: Record<string, unknown> = {}, headers: Record<string, string> = {}) => {
    if (app || Date.now() - wrongNoted > 10_000) {
      if (!app) wrongNoted = Date.now();
      appKeys.note({ app, route: what, status, said: error });
    }
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    if (!res.writableEnded && !res.destroyed) json(res, status, { error, code, ...more });
  };
  // The route is known first, so a compute call is not counted against the key's calls a minute; one the key has not
  // the tick for is counted all the same, so looping a refused route meets the limit too.
  const asked = path.startsWith(`${APP_BASE}/`) ? appRoute(req.method, short) : undefined;
  const ticked = (k: K.AppKey) => !asked?.tick || k.ticks.includes(asked.tick) || (!!asked.orTick && k.ticks.includes(asked.orTick)) || (!!asked.alsoTick && k.ticks.includes(asked.alsoTick));
  const got = appKeys.check(req.headers.authorization, k => !asked?.uncounted || !ticked(k));
  if (!got.ok) return refuse(got.status, got.code, got.error, got.app, got.wait ? { wait: got.wait } : {}, got.wait ? { 'retry-after': String(got.wait) } : {});
  const key = got.key;
  // The key's end, on every answer: an app shows it without asking GET /me (src/appkeys.ts expiryWarning).
  const warning = K.expiryWarning(key);
  if (warning) res.setHeader('x-tomlin-key-warning', warning);
  const left = K.daysLeft(key);
  res.setHeader('x-tomlin-key-expires-in-days', left === null ? 'never' : String(left));
  if (!asked) return refuse(404, 'no_route', 'There is no such route in the app API. What is not listed cannot be done with any key.', key.name);
  if (asked.tick && !ticked(key)) {
    const t = K.TICKS.find(x => x.id === asked.tick)!;
    return refuse(403, 'no_tick', `The key for "${key.name}" has not got the tick "${t.label}". Ticks are changed in TOMLIN, Settings, API.`, key.name);
  }
  try {
    // A compute job's module and input come as base64 (a third bigger), so that route takes the most its limits need.
    const b = req.method === 'POST' ? await body(req, asked.path === '/compute' ? COMPUTE_BODY : 2 << 20) : {};
    const a = await HANDLERS[`${asked.method} ${asked.path}`]({ key, b, req, res, route: asked });
    appKeys.note({ app: key.name, route: what, status: a.status ?? 200, ...(a.said ? { said: a.said } : {}) });
    // A streamed answer has written and ended itself.
    if (!a.streamed) json(res, a.status ?? 200, a.body);
  } catch (e) {
    if (e instanceof Refused) return refuse(e.status, e.code, e.message, key.name, e.more);
    if (e instanceof AskError) return refuse(e.status, 'bad_request', e.message, key.name);
    // The same words the answer says (a bug's raw message stays in the log, T19).
    appKeys.note({ app: key.name, route: what, status: 500, said: saidError(e) });
    throw e;
  }
}

// ---- The API window's own routes ----

async function appsView() {
  const now = Date.now();
  const remotes = (await store.settings()).remotes;
  return {
    keys: appKeys.list().map(k => K.publicKey(k, now)),
    ticks: K.TICKS,
    pcs: K.pcNamesApart([{ id: 'here', name: thisPcName(), computer: hostname().slice(0, 40), here: true }, ...remotes.filter(r => r.role !== 'guest').map(r => ({ id: r.id, name: r.name, computer: String((jobRoutes.lastHello(r.id)?.memory as { computer?: unknown } | null)?.computer ?? '').slice(0, 40), here: false }))]),
    log: appKeys.log(),
    asks: appAsks.list(),
    lockOn: appLockOn(),
    // "CPU threads apps may use" on this PC (one line in the Advanced fold): its apps' jobs here use that many at most.
    computeThreads: jobRoutes.computeThreadsView(),
    defaults: { days: K.DEFAULT_DAYS, maxDays: K.MAX_DAYS, perMinute: K.DEFAULT_PER_MINUTE, maxPerMinute: K.MAX_PER_MINUTE, idleMinutes: K.DEFAULT_IDLE_MINUTES, maxIdleMinutes: K.MAX_IDLE_MINUTES },
    recommended: K.RECOMMENDED,
    base: `http://127.0.0.1:${PORT}${APP_BASE}`,
  };
}

/** This PC's app lock PIN (or password), for anything that makes, changes or removes a key: null when it is right. */
export async function appKeyPin(v: unknown): Promise<{ status: number; error: string; needPin?: true } | null> {
  // No app lock on this PC: anyone at it can open TOMLIN anyway, so a PIN would guard nothing (Claude's own key is made
  // the same way, src/server/settings.ts). With a lock, its PIN is asked as before.
  if (!appLockOn()) return null;
  const ok = await appPinCheck(v, 'to make, change or remove an app key');
  if ('ok' in ok) return null;
  return { ...ok, ...(ok.status === 403 || ok.status === 429 ? { needPin: true as const } : {}) };
}

export const appsGet: Routes = {
  '/api/apps': async ({ res }) => json(res, 200, await appsView()),
  // The questions waiting on screen (asked every few seconds by the page).
  '/api/apps/asks': async ({ res }) => json(res, 200, { asks: appAsks.list() }),
  // The prompt for building an app against the app API, written from the route list (src/approutes.ts).
  '/api/apps/prompt': async ({ res }) => json(res, 200, { prompt: appBuildPrompt(PORT) }),
};

/** Whether a call carries an app's key (Authorization: Bearer tml_...): such a call is an app, never TOMLIN's own page. */
export const carriesAppKey = (req: IncomingMessage): boolean => /^Bearer\s+tml_/i.test(String(req.headers.authorization ?? ''));

export const appsPost: Routes = {
  '/api/apps': async ({ req, res, b }) => {
    // An app's key on the call marks it as an app: no app makes, changes, pauses or removes a key, or answers a question.
    if (carriesAppKey(req)) return json(res, 403, { error: 'An app\'s key cannot be used here: keys are made and changed only in TOMLIN, Settings, API.' });
    if (b.action === 'answer') {
      // Allow or Don't allow, pressed on this PC's screen. With an app lock, only a browser that unlocked TOMLIN gets here
      // (its cookie). With none, a program on this PC can reach every door a page can, so nothing here can tell it from
      // the page for sure; these stop an app answering its own question by mistake or by copying an example:
      // - a browser page of TOMLIN's own sends its Origin and "Sec-Fetch-Site: same-origin" (a program sends neither
      //   unless it fakes both);
      // - an app's key on the call marks it as an app;
      // - an Allow sooner than a person could press it (src/appkeys.ts ASK_MIN_ALLOW_MS) is not taken.
      const page = !!req.headers.origin && req.headers['sec-fetch-site'] === 'same-origin';
      if (!page) return json(res, 403, { error: 'Only TOMLIN\'s own page answers this: a person presses Allow or Don\'t allow there.' });
      const taken = appAsks.answer(b.id, b.allow === true);
      if (taken === 'early') return json(res, 409, { error: 'That Allow came sooner than a person could read the question, so it was not taken. The question is still waiting.' });
      if (!taken) return json(res, 404, { error: 'That question is not waiting any more (it was answered, or its 5 minutes ran out).' });
      return json(res, 200, { asks: appAsks.list() });
    }
    // "API | Pause" / Resume on this PC's top bar: app jobs here only, no PIN (this PC's own owner, at its screen).
    if (b.action === 'pause-here') {
      await pauseHere(b.on === true);
      return json(res, 200, appsHere());
    }
    if (b.action !== 'make' && b.action !== 'change' && b.action !== 'remove' && b.action !== 'pause') return json(res, 400, { error: 'Unknown action.' });
    // What was asked is checked first, so a typing mistake costs no try at the PIN.
    if (b.action !== 'make' && !appKeys.get(b.id)) return json(res, 404, { error: 'That key is not there any more.' });
    const refused = await appKeyPin(b.appPin);
    if (refused) return json(res, refused.status, refused);
    if (b.action === 'make') {
      const r = await appKeys.make({ name: b.name, ticks: b.ticks, pcs: b.pcs, days: b.days, never: b.never, perMinute: b.perMinute, idleMinutes: b.idleMinutes }, pcOkNow());
      if ('error' in r) return json(res, 400, r);
      // The key itself, this once: it is never kept, so it cannot be shown again.
      return json(res, 200, { ...(await appsView()), key: r.key, made: r.made.id });
    }
    if (b.action === 'change') {
      const r = await appKeys.change(b.id, { ticks: b.ticks, pcs: b.pcs, days: b.days, never: b.never, perMinute: b.perMinute, idleMinutes: b.idleMinutes }, pcOkNow());
      if ('error' in r) return json(res, r.status ?? 400, { error: r.error });
    } else if (b.action === 'pause') {
      const r = await appKeys.pause(b.id, b.paused === true);
      if ('error' in r) return json(res, r.status ?? 400, { error: r.error });
      if (b.paused === true) await stopJobsOf(b.id);
    } else {
      await appKeys.remove(b.id);
      await stopJobsOf(b.id);
    }
    return json(res, 200, await appsView());
  },
};
