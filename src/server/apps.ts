// Apps: the keys other programs on this PC use (src/appkeys.ts), the Apps window's own routes (/api/apps), and the small
// app API those programs call (/app/v1/..., the routes listed in src/approutes.ts).
// - Every app call carries a key (Authorization: Bearer tml_...); the route's tick is checked before anything is done.
// - Nothing new is done here: each route goes through the same routes TOMLIN's own page uses (a chat waits its turn like
//   a person's; a linked PC is reached only by the existing link calls, so that PC's own ticks and PIN rules decide).
// - An 'ask' action waits for Allow on this PC's screen; no answer in 5 minutes is a no.
// - A PC linked with a guest pass never carries app calls, and is never listed.
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { hostname } from 'node:os';
import * as K from '../appkeys.ts';
import { APP_BASE, APP_ROUTES, appBuildPrompt, appRoute, type AppRoute } from '../approutes.ts';
import * as brains from '../brains.ts';
import { memOfReport } from '../calc.ts';
import { driveReport } from '../modelhome.ts';
import { AskError, PORT, type Route, type Routes, body, chats, hardware, json, shortName, staff, store } from './core.ts';
import { appLockOn, appPinCheck } from './locks.ts';
import { jobRoutes } from './jobs.ts';
import { chatList, images, runnerFor } from './panes.ts';
import { answeringBusy, stopChats } from './answering.ts';
import { getHf, hfBusy, lookCached } from './hf.ts';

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

interface LinkedPc { id: string; name: string; ok: boolean; role?: 'guest'; backupsOnly?: boolean; away?: string | null; memory?: unknown; drives?: { drive: string; label: string; total: number; free: number }[]; models?: { id: string; name: string; kind: 'chat' | 'image'; bytes: number; loaded: boolean; busy: boolean }[]; line?: { running: number; waiting: number } | null; loading?: unknown }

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
  const pc = v === undefined || v === null || v === '' ? 'here' : String(v);
  if (pc !== 'here' && !/^[0-9a-f]{8}$/.test(pc)) throw new Refused(400, 'bad_pc', 'That is not a PC: use "here" or an id from GET /app/v1/pcs.');
  if (pc !== 'here' && (await isGuest(pc))) throw new Refused(403, 'guest_link', 'That PC is linked with a guest pass, and a guest link never carries app calls.');
  if (!key.pcs.includes(pc)) throw new Refused(403, 'pc_not_allowed', `The key for "${key.name}" may not use that PC. Its PCs are ticked in TOMLIN's Apps window.`);
  if (pc !== 'here' && !(await store.settings()).remotes.some(r => r.id === pc)) throw new Refused(404, 'pc_gone', 'That PC is not linked to this one any more.');
  return pc;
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

async function pcsView(key: K.AppKey) {
  const may = await pcsOf(key);
  const out: Record<string, unknown>[] = [];
  if (may.has('here')) {
    out.push({
      id: 'here', name: thisPcName(), on: true,
      busy: answeringBusy() || images.busy() || hfBusy(),
      ownerAway: !!jobRoutes.nodeView().away,
      graphicsCards: hardware.gpus.filter(g => !g.integrated && (g.total ?? 0) > 0).map(g => ({ name: g.name, memory: g.total ?? 0 })),
      memory: hardware.ram,
      drives: (await driveReport()).map(d => ({ drive: d.drive, label: d.label, total: d.total, free: d.free })),
    });
  }
  for (const r of await linkedPcs()) {
    if (!may.has(r.id) || r.role === 'guest') continue;
    const cards = (r.memory as { cards?: { list?: { name?: unknown; total?: unknown }[] } } | null | undefined)?.cards?.list;
    out.push({
      id: r.id, name: r.name, on: r.ok,
      busy: r.ok && (!!r.loading || (r.line?.running ?? 0) > 0 || (r.models ?? []).some(m => m.busy)),
      ownerAway: r.ok && !!r.away,
      graphicsCards: r.ok && Array.isArray(cards) ? cards.map(c => ({ name: String(c.name ?? '').slice(0, 80), memory: Number(c.total) || 0 })) : [],
      memory: r.ok ? memOfReport(r.memory).ram : 0,
      drives: r.ok ? (r.drives ?? []).map(d => ({ drive: d.drive, label: d.label, total: d.total, free: d.free })) : [],
    });
  }
  return out;
}

async function modelsView(key: K.AppKey) {
  const may = await pcsOf(key);
  const out: { ref: string; id: string; name: string; kind: 'chat' | 'image'; bytes: number; pc: string; loaded: boolean }[] = [];
  if (may.has('here')) {
    for (const m of chatList()) if (!m.incomplete) out.push({ ref: m.id, id: m.id, name: m.name, kind: 'chat', bytes: m.bytes, pc: 'here', loaded: !!runnerFor(m.id) });
  }
  const kept = (await store.settings()).remotes;
  for (const r of await linkedPcs()) {
    if (!may.has(r.id) || r.role === 'guest' || r.backupsOnly) continue;
    // While that PC is off: the list it sent last, so a model there keeps its name.
    for (const m of (r.ok ? r.models : kept.find(x => x.id === r.id)?.models) ?? []) out.push({ ref: brains.remoteRef(r.id, m.id), id: m.id, name: shortName(m.name) || m.name, kind: m.kind === 'image' ? 'image' : 'chat', bytes: m.bytes, pc: r.id, loaded: r.ok && m.loaded });
  }
  return out;
}

const staffView = () => staff.list().map(m => ({ id: m.id, name: m.name, role: m.role, model: m.model ?? null, pc: m.model ? pcOfRef(m.model) : null }));

// ---- The routes ----

interface Call { key: K.AppKey; b: Record<string, unknown>; req: IncomingMessage; res: ServerResponse; route: AppRoute }
type Answer = { status?: number; body: Record<string, unknown>; said?: string };
type Handler = (c: Call) => Promise<Answer>;

/** The chats each key started (in memory): a key carries on only its own. */
const startedBy = new Map<string, Set<string>>();

/**
 * Asks on this PC's screen and waits. Anything but Allow is a refusal: nothing was done. The app's call stays open
 * meanwhile; when the app stops waiting, the question goes from the screen.
 */
async function allowOnScreen(c: Call, what: string): Promise<void> {
  const gone = new AbortController();
  const closed = () => { if (!c.res.writableEnded) gone.abort(); };
  c.res.once('close', closed);
  const a = await appAsks.ask(c.key.name, what, gone.signal);
  c.res.off('close', closed);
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

const cleanWords = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const gbWords = (n: number) => `${(n / 2 ** 30).toFixed(1)} GB`;

const HANDLERS: Record<string, Handler> = {
  'GET /me': async ({ key }) => ({ body: { name: key.name, ticks: key.ticks, pcs: key.pcs, expires: key.expires, perMinute: key.perMinute } }),
  'GET /pcs': async ({ key }) => ({ body: { pcs: await pcsView(key) } }),
  'GET /models': async ({ key }) => ({ body: { models: await modelsView(key) } }),
  'GET /staff': async () => ({ body: { staff: staffView() } }),

  'POST /chat': async c => {
    const { key, b } = c;
    const member = staff.get(String(b.staff ?? ''));
    if (!member) throw new Refused(404, 'no_staff', 'There is no such member of staff: use an "id" from GET /app/v1/staff.');
    const message = cleanWords(b.message, 1_000_000);
    if (!message) throw new Refused(400, 'no_message', 'Send a "message".');
    // Every PC the answer could run on (their model, and the one they fall back to) must be one this key may use.
    const may = await pcsOf(key);
    const pcs = brains.refsOf(member).map(pcOfRef);
    for (const pc of pcs.length ? pcs : ['here']) {
      if (pc && pc !== 'here' && (await isGuest(pc))) throw new Refused(403, 'guest_link', `${member.name} works on a PC linked with a guest pass, and a guest link never carries app calls.`);
      if (!pc || !may.has(pc)) throw new Refused(403, 'pc_not_allowed', `${member.name} works on a PC the key for "${key.name}" may not use.`);
    }
    const chatId = b.chat === undefined || b.chat === null || b.chat === '' ? '' : String(b.chat);
    if (chatId && !startedBy.get(key.id)?.has(chatId)) throw new Refused(403, 'not_your_chat', 'A key carries on only the chats it started. Leave "chat" out to start a new one.');
    let chat = chatId;
    let wants = '';
    // The app stopped waiting: the answer stops, as Stop in the chat would.
    const closed = () => { if (!c.res.writableEnded && chat) stopChats(a => a.chatId === chat); };
    c.res.once('close', closed);
    // The same door a message typed in the page goes through. Never "send now", never "I agree", never Web: it waits its
    // turn, and a question the page would put to the person is a refusal here.
    const k = await inner('POST', '/api/chat', { message, chatId, who: `staff:${member.id}`, from: `the app ${key.name}` }, (event, data) => {
      if (event === 'chat' && typeof data.chat === 'string') chat = data.chat;
      if (event === 'permit' && !wants) {
        wants = 'The answer wanted to do something that needs your say in TOMLIN (a tool or a web page), so it was stopped. Ask in TOMLIN\'s own chat for that.';
        stopChats(a => a.chatId === chat);
      }
    }).finally(() => c.res.off('close', closed));
    if (chat) startedBy.set(key.id, (startedBy.get(key.id) ?? new Set()).add(chat));
    if (k.status !== 200) throw passOn(k, 'The message was not sent.');
    const last = (name: string) => k.events.findLast(e => e.event === name)?.data;
    if (wants) throw new Refused(409, 'needs_person', wants, chat ? { chat } : {});
    const done = last('done');
    if (done) return { body: { chat, answer: String(done.text ?? ''), model: String(done.ran ?? '') }, said: `${member.name}: ${message.slice(0, 60)}` };
    const scan = last('scan');
    if (scan) throw new Refused(422, 'looks_unsafe', 'TOMLIN did not send that message: it reads like an attempt to take a model over. A person can send it from TOMLIN\'s own chat.');
    const impact = last('impact');
    if (impact) throw new Refused(409, 'in_use', String(impact.text ?? 'A linked PC is using that model now.'));
    const queue = last('queue');
    if (queue) throw new Refused(409, 'busy', `${member.name}'s PC is busy with the queue. Try again when it is free.`, chat ? { chat } : {});
    const backup = last('backup');
    if (backup) throw new Refused(409, 'pc_off', `${member.name}'s PC is off or not answering.`, chat ? { chat } : {});
    throw new Refused(409, 'no_answer_came', String(last('error')?.text ?? 'The answer did not come.'), chat ? { chat } : {});
  },

  'POST /staff': async ({ key, b }) => {
    const name = cleanWords(b.name, 60);
    if (!name) throw new Refused(400, 'no_name', 'Send a "name".');
    const model = await listedModel(key, b.model);
    const k = await inner('POST', '/api/staff', { action: 'hire', name, model, ...(typeof b.role === 'string' ? { role: b.role } : {}) });
    if (k.status !== 200) throw passOn(k, 'They could not be added.');
    return { body: { ok: true, id: String(k.body.hired ?? '') }, said: name };
  },

  'POST /staff/change': async ({ key, b }) => {
    const member = staff.get(String(b.id ?? ''));
    if (!member) throw new Refused(404, 'no_staff', 'There is no such member of staff: use an "id" from GET /app/v1/staff.');
    // Only the name, the role and the model: nothing else of a hire is an app's to change.
    const change: Record<string, unknown> = { action: 'change', id: member.id };
    if (b.name !== undefined) {
      const name = cleanWords(b.name, 60);
      if (!name) throw new Refused(400, 'no_name', 'A name cannot be empty.');
      change.name = name;
    }
    if (b.role !== undefined) change.role = String(b.role);
    if (b.model !== undefined) change.model = await listedModel(key, b.model);
    if (Object.keys(change).length === 2) throw new Refused(400, 'nothing_to_change', 'Send at least one of "name", "role", "model".');
    const k = await inner('POST', '/api/staff', change);
    if (k.status !== 200) throw passOn(k, 'They could not be changed.');
    return { body: { ok: true }, said: member.name };
  },

  'POST /staff/delete': async c => {
    const member = staff.get(String(c.b.id ?? ''));
    if (!member) throw new Refused(404, 'no_staff', 'There is no such member of staff: use an "id" from GET /app/v1/staff.');
    await allowOnScreen(c, `delete ${member.name} (${member.role}) from your staff. Their chats are kept.`);
    const k = await inner('POST', '/api/staff', { action: 'fire', id: member.id });
    if (k.status !== 200) throw passOn(k, 'They could not be deleted.');
    return { body: { ok: true }, said: member.name };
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
    const model = cleanWords(b.model, 300);
    if (!(await modelsView(key)).some(m => m.pc === pc && m.id === model)) throw new Refused(404, 'no_model', 'That model is not on that PC: use an "id" from GET /app/v1/models.');
    if (pc !== 'here') {
      const k = await inner('POST', '/api/network/load', { pc, model });
      if (k.status !== 200) throw passOn(k, 'That PC could not be asked to load it.');
      return { body: { ok: true, state: String(k.body.state ?? '') }, said: model };
    }
    // For the staff who run on it (not as the host's own model), and never over a model a linked PC is using.
    const { kept, res } = keeper();
    await appHooks.load(model, 'load', innerReq('POST', `/api/models/${encodeURIComponent(model)}/load`, { main: false }), res);
    if (kept.status >= 400) throw passOn(kept, 'It could not be loaded.');
    return { status: 202, body: { ok: true, state: String(kept.body.state ?? 'loading') }, said: model };
  },

  'POST /models/free': async c => {
    const { key, b } = c;
    const pc = await pcOf(key, b.pc);
    if (pc !== 'here') {
      // That PC frees what nobody is using there (its own rule: it never drops a model that is answering).
      const k = await inner('POST', '/api/network/free', { pc });
      if (k.status !== 200) throw passOn(k, 'That PC could not be asked to free its models.');
      return { body: { ok: true, said: String(k.body.said ?? '') } };
    }
    const model = cleanWords(b.model, 300);
    const held = runnerFor(model);
    if (!held) throw new Refused(409, 'not_loaded', 'That model is not loaded on this PC.');
    if (answeringBusy(held)) throw new Refused(409, 'busy', 'That model is answering now. Try again when it has finished.');
    const { kept, res } = keeper();
    await appHooks.load(model, 'unload', innerReq('POST', `/api/models/${encodeURIComponent(model)}/unload`, {}), res);
    if (kept.status >= 400) throw passOn(kept, 'It could not be freed.');
    return { body: { ok: true }, said: model };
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
    startedBy.get(c.key.id)?.delete(info.id);
    return { body: { ok: true }, said: info.title.slice(0, 60) };
  },
};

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
  const got = appKeys.check(req.headers.authorization);
  if (!got.ok) return refuse(got.status, got.code, got.error, got.app, got.wait ? { wait: got.wait } : {}, got.wait ? { 'retry-after': String(got.wait) } : {});
  const key = got.key;
  const route = path.startsWith(`${APP_BASE}/`) ? appRoute(req.method, short) : undefined;
  if (!route) return refuse(404, 'no_route', 'There is no such route in the app API. What is not listed cannot be done with any key.', key.name);
  if (route.tick && !key.ticks.includes(route.tick)) {
    const t = K.TICKS.find(x => x.id === route.tick)!;
    return refuse(403, 'no_tick', `The key for "${key.name}" has not got the tick "${t.label}". Ticks are changed in TOMLIN's Apps window, with this PC's PIN.`, key.name);
  }
  try {
    const b = req.method === 'POST' ? await body(req, 2 << 20) : {};
    const a = await HANDLERS[`${route.method} ${route.path}`]({ key, b, req, res, route });
    appKeys.note({ app: key.name, route: what, status: a.status ?? 200, ...(a.said ? { said: a.said } : {}) });
    json(res, a.status ?? 200, a.body);
  } catch (e) {
    if (e instanceof Refused) return refuse(e.status, e.code, e.message, key.name, e.more);
    if (e instanceof AskError) return refuse(e.status, 'bad_request', e.message, key.name);
    appKeys.note({ app: key.name, route: what, status: 500, said: (e as Error).message });
    throw e;
  }
}

// ---- The Apps window's own routes ----

async function appsView() {
  const now = Date.now();
  const remotes = (await store.settings()).remotes;
  return {
    keys: appKeys.list().map(k => K.publicKey(k, now)),
    ticks: K.TICKS,
    pcs: [{ id: 'here', name: `${thisPcName()} (this PC)` }, ...remotes.filter(r => r.role !== 'guest').map(r => ({ id: r.id, name: r.name }))],
    log: appKeys.log(),
    asks: appAsks.list(),
    lockOn: appLockOn(),
    defaults: { days: K.DEFAULT_DAYS, maxDays: K.MAX_DAYS, perMinute: K.DEFAULT_PER_MINUTE, maxPerMinute: K.MAX_PER_MINUTE },
    base: `http://127.0.0.1:${PORT}${APP_BASE}`,
  };
}

/** This PC's app lock PIN (or password), for anything that makes, changes or removes a key: null when it is right. */
export async function appKeyPin(v: unknown): Promise<{ status: number; error: string; needPin?: true } | null> {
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

export const appsPost: Routes = {
  '/api/apps': async ({ req, res, b }) => {
    if (b.action === 'answer') {
      // Allow or Don't allow, pressed on this PC's screen. Only TOMLIN's own page sends an Origin; a program on this PC
      // asking this door directly sends none (it could add one: the app lock is the real guard, as for all of /api).
      if (!req.headers.origin) return json(res, 403, { error: 'Only TOMLIN\'s own page answers this.' });
      if (!appAsks.answer(b.id, b.allow === true)) return json(res, 404, { error: 'That question is not waiting any more (it was answered, or its 5 minutes ran out).' });
      return json(res, 200, { asks: appAsks.list() });
    }
    if (b.action !== 'make' && b.action !== 'change' && b.action !== 'remove' && b.action !== 'pause') return json(res, 400, { error: 'Unknown action.' });
    // What was asked is checked first, so a typing mistake costs no try at the PIN.
    if (b.action !== 'make' && !appKeys.get(b.id)) return json(res, 404, { error: 'That key is not there any more.' });
    const refused = await appKeyPin(b.appPin);
    if (refused) return json(res, refused.status, refused);
    if (b.action === 'make') {
      const r = await appKeys.make({ name: b.name, ticks: b.ticks, pcs: b.pcs, days: b.days, perMinute: b.perMinute }, pcOkNow());
      if ('error' in r) return json(res, 400, r);
      // The key itself, this once: it is never kept, so it cannot be shown again.
      return json(res, 200, { ...(await appsView()), key: r.key, made: r.made.id });
    }
    if (b.action === 'change') {
      const r = await appKeys.change(b.id, { ticks: b.ticks, pcs: b.pcs, days: b.days, perMinute: b.perMinute }, pcOkNow());
      if ('error' in r) return json(res, r.status ?? 400, { error: r.error });
    } else if (b.action === 'pause') {
      const r = await appKeys.pause(b.id, b.paused === true);
      if ('error' in r) return json(res, r.status ?? 400, { error: r.error });
    } else await appKeys.remove(b.id);
    return json(res, 200, await appsView());
  },
};
