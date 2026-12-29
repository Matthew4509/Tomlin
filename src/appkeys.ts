// App keys: what lets another program on this PC use TOMLIN's small app API (/app/v1/..., src/server/apps.ts).
// One key per app, made in Settings, API (with this PC's app lock PIN when it has a lock). The key itself is shown once and never kept:
// the file (data/app-keys.json) holds only its SHA-256 hash, with the app's name, its ticks (what it may do), the PCs it
// may use, when it ends and how many calls a minute it may make. Every call is noted in a short log
// (data/app-calls.json, the last 500) that Settings, API shows.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { notSaved } from './log.ts';

export const KEYS_FILE = 'app-keys.json';
export const CALLS_FILE = 'app-calls.json';
export const KEY_PREFIX = 'tml_';
/** A key ends this many days after it is made, unless another number is picked. */
export const DEFAULT_DAYS = 90;
export const MAX_DAYS = 365;
/** Calls a minute a key may make, unless another number is picked. */
/** Raised from 60 and 600 (11 Dec 2026): a key answers only on this PC, and an app that farms work out makes many calls. */
export const DEFAULT_PER_MINUTE = 300;
export const MAX_PER_MINUTE = 3000;
export const MAX_KEYS = 50;
/** A key's `expires` when it never ends. */
export const NEVER = 'never';
/** When a key ends, in ms: Infinity when it never does. */
export const endsAt = (k: { expires: string }): number => (k.expires === NEVER ? Infinity : Date.parse(k.expires));
/** "Free a model only after it sat unused this many minutes" (the key's idle rule), unless another number is picked. */
export const DEFAULT_IDLE_MINUTES = 10;
export const MAX_IDLE_MINUTES = 240;
export const LOG_MAX = 500;
/** A download bigger than this is asked on screen each time, whatever the key's ticks. */
export const ASK_OVER_BYTES = 10 * 2 ** 30;

/**
 * What a key can be ticked for. 'tick': granted when the key is made. 'ask': the tick is needed AND TOMLIN asks on
 * screen every time. Anything not listed here has no route at all (linking PCs, PINs, updates, settings, turning a PC
 * off, app keys themselves): no key can ever do it.
 */
export const TICKS = [
  { id: 'pcs', kind: 'tick', group: 'recommended', label: 'See PCs', about: 'Name, idle or busy, live load, owner away, graphics card, memory and drives. Never addresses, codes or keys.' },
  { id: 'models', kind: 'tick', group: 'recommended', label: 'See models', about: 'Names, sizes and which PC each is on.' },
  { id: 'staff', kind: 'tick', group: 'recommended', label: 'See staff', about: 'Names, roles and models.' },
  { id: 'chat', kind: 'tick', group: 'recommended', label: 'Chat with staff', about: 'Waits its turn like a person would; never jumps the queue.' },
  { id: 'modelLoad', kind: 'tick', group: 'recommended', label: 'Load or free a model', about: 'Never while it is answering, and frees a model only after it sat unused for the minutes below.' },
  { id: 'staffCreate', kind: 'tick', group: 'advanced', label: 'Create staff', about: 'Only on models already in the list. Giving them their own instructions is asked on screen first.' },
  { id: 'staffChange', kind: 'tick', group: 'advanced', label: 'Change staff', about: 'Name, role, model and their own instructions (new instructions are asked on screen first).' },
  { id: 'download', kind: 'tick', group: 'advanced', label: 'Download a model', about: 'From Hugging Face only, to the drive TOMLIN would pick. Over 10 GB, TOMLIN asks you each time.' },
  { id: 'forceFree', kind: 'tick', group: 'advanced', label: 'Force-free a model', about: 'Frees a model at any time, without waiting for its unused minutes. Still never while it is answering.' },
  { id: 'compute', kind: 'tick', group: 'advanced', label: 'Run compute on PCs', about: 'Runs a WebAssembly program the app sends on the CPU and memory of the PCs ticked below, with no files, network or other programs, and reserves a PC for it. Each linked PC must also allow it.' },
  { id: 'gpu', kind: 'tick', group: 'advanced', label: 'Run GPU compute on PCs', about: 'Runs a WebGPU compute shader the app sends on the graphics card of the PCs ticked below. A shader reads and writes only the memory it is given (no files, network or other programs), but graphics drivers have faults, so it is its own tick. Each linked PC must also allow it.' },
  { id: 'outside', kind: 'tick', group: 'advanced', label: 'Hold PCs for the app\'s own work', about: 'Holds a PC for work the app runs itself, outside TOMLIN. TOMLIN\'s own chats and the PC\'s owner come first: the app is told, has 55 seconds to save, and at 60 seconds TOMLIN goes ahead. Each linked PC must also allow compute.' },
  { id: 'agents', kind: 'tick', group: 'advanced', label: 'See and run agents', about: 'Lists the agents and their jobs, runs or stops a job TOMLIN has approved, pauses it, and reads its reports.' },
  { id: 'agentsChange', kind: 'ask', group: 'advanced', label: 'Create or change agent jobs', about: 'TOMLIN shows you the job, its tools and where it runs, and asks you each time. Deleting a job asks too.' },
  { id: 'memory', kind: 'tick', group: 'advanced', label: 'See memory', about: 'Reads the team\'s and each hire\'s memory lines. Lines that look like a password or key are never sent.' },
  { id: 'memoryAdd', kind: 'tick', group: 'advanced', label: 'Suggest memory lines', about: 'Adds a line to a hire\'s or the team\'s Inbox. Nothing is sent to a model until you keep it on the Memory page.' },
  { id: 'roles', kind: 'ask', group: 'advanced', label: 'Change global roles', about: 'Changes or resets a role\'s default text for every hire on it. TOMLIN asks you each time.' },
  { id: 'staffDelete', kind: 'ask', group: 'advanced', label: 'Delete staff', about: 'TOMLIN asks you each time. Their chats are kept.' },
  { id: 'modelDelete', kind: 'ask', group: 'advanced', label: 'Delete a model', about: 'TOMLIN asks you each time. A linked PC\'s own PIN rules still apply.' },
  { id: 'chatsDelete', kind: 'ask', group: 'advanced', label: 'Delete chats', about: 'TOMLIN asks you each time.' },
] as const;
/** The ticks a new key starts with ("Tick all recommended"): seeing, chatting, loading and freeing. */
export const RECOMMENDED: readonly Tick[] = TICKS.filter(t => t.group === 'recommended').map(t => t.id);
export type Tick = typeof TICKS[number]['id'];
const TICK_IDS = new Set<string>(TICKS.map(t => t.id));

export interface AppKey {
  /** A short id for the page and the log (not secret). */
  id: string;
  name: string;
  /** SHA-256 of the key, in hex. The key itself is never kept. */
  hash: string;
  ticks: Tick[];
  /** The PCs it may use: 'here' and linked PCs' ids. */
  pcs: string[];
  made: string;
  /** When it ends (ISO), or NEVER: set up once (by IT, say) and left. Not recommended: a key that never ends is never retired by itself. */
  expires: string;
  perMinute: number;
  /** /models/free frees only a model unused this long (0: at once); the "forceFree" tick skips the wait. */
  idleMinutes: number;
  /** When it last made a call that passed its key check. */
  last?: string;
  /** Switched off in Settings, API: refused until it is switched on again. */
  paused?: true;
}

export interface AppCall {
  at: string;
  /** The app's name; '' for a call with no key or a wrong one. */
  app: string;
  route: string;
  status: number;
  /** A few words on what was asked or why it was refused. */
  said?: string;
}

export const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');
/** A new key: tml_ and 32 random bytes. */
export const newKey = () => KEY_PREFIX + randomBytes(32).toString('base64url');
const KEY_SHAPE = /^tml_[A-Za-z0-9_-]{43}$/;

export const cleanName = (v: unknown) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) : '');
export const cleanTicks = (v: unknown): Tick[] => TICKS.map(t => t.id).filter(id => Array.isArray(v) && v.includes(id));
export const cleanPcs = (v: unknown): string[] => [...new Set((Array.isArray(v) ? v : []).filter((x): x is string => typeof x === 'string' && (x === 'here' || /^[0-9a-f]{8}$/.test(x))))];
export const cleanDays = (v: unknown) => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MAX_DAYS ? (v as number) : null);
export const cleanPerMinute = (v: unknown) => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MAX_PER_MINUTE ? (v as number) : null);
export const cleanIdleMinutes = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_IDLE_MINUTES ? (v as number) : null);

function cleanKey(raw: unknown): AppKey | null {
  const k = raw as Partial<AppKey> | null;
  if (!k || typeof k !== 'object' || typeof k.id !== 'string' || typeof k.hash !== 'string' || !/^[0-9a-f]{64}$/.test(k.hash)) return null;
  const name = cleanName(k.name);
  const expires = k.expires === NEVER || (typeof k.expires === 'string' && Number.isFinite(Date.parse(k.expires))) ? (k.expires as string) : null;
  if (!name || !expires) return null;
  return { id: k.id.slice(0, 16), name, hash: k.hash, ticks: cleanTicks(k.ticks), pcs: cleanPcs(k.pcs), made: typeof k.made === 'string' ? k.made : expires === NEVER ? new Date(0).toISOString() : expires, expires, perMinute: cleanPerMinute(k.perMinute) ?? DEFAULT_PER_MINUTE, idleMinutes: cleanIdleMinutes(k.idleMinutes) ?? DEFAULT_IDLE_MINUTES, ...(typeof k.last === 'string' ? { last: k.last } : {}), ...(k.paused === true ? { paused: true as const } : {}) };
}

/** A key as the page sees it: never the hash. */
export function publicKey(k: AppKey, now = Date.now()) {
  const { hash: _hash, ...rest } = k;
  return { ...rest, expired: endsAt(k) <= now, ...(k.expires === NEVER ? { never: true } : {}) };
}

/** Said to an app whose key is switched off. */
export const PAUSED_WORDS = "This app's key is paused in TOMLIN, Settings, API.";

export type KeyCheck = { ok: true; key: AppKey } | { ok: false; status: 401 | 403 | 429; code: 'no_key' | 'wrong_key' | 'expired_key' | 'paused_key' | 'too_many_calls'; error: string; app: string; wait?: number };

export interface KeysIo {
  /** Saves the keys file (the whole list). */
  saveKeys: (keys: AppKey[]) => Promise<void>;
  /** Saves the call log (the whole list). */
  saveCalls: (calls: AppCall[]) => Promise<void>;
  now?: () => number;
}

export class AppKeys {
  private keys: AppKey[];
  private calls: AppCall[];
  private io: KeysIo;
  private now: () => number;
  /** When each key called in the last minute (in memory: a restart starts the count again). */
  private recent = new Map<string, number[]>();
  private saving: Promise<void> = Promise.resolve();

  constructor(keysRaw: unknown, callsRaw: unknown, io: KeysIo) {
    const list = (keysRaw as { keys?: unknown } | null)?.keys;
    this.keys = (Array.isArray(list) ? list : []).map(cleanKey).filter((k): k is AppKey => !!k).slice(0, MAX_KEYS);
    this.calls = (Array.isArray(callsRaw) ? callsRaw : []).filter((c): c is AppCall => !!c && typeof c === 'object' && typeof (c as AppCall).at === 'string' && typeof (c as AppCall).route === 'string').slice(-LOG_MAX);
    this.io = io;
    this.now = io.now ?? Date.now;
  }

  list(): AppKey[] {
    return this.keys;
  }

  get(id: unknown): AppKey | undefined {
    return this.keys.find(k => k.id === id);
  }

  /** The newest call first. */
  log(): AppCall[] {
    return [...this.calls].reverse();
  }

  /**
   * A new key. The key itself is in the answer, once: only its hash is kept. `pcOk` says whether a PC id may be on a
   * key (a linked PC that is there and not a guest link). `replace`: a key of that name already there is removed in the
   * same save (its old key stops working at once), where otherwise the name is refused.
   */
  async make(o: { name: unknown; ticks: unknown; pcs: unknown; days?: unknown; never?: unknown; perMinute?: unknown; idleMinutes?: unknown }, pcOk: (id: string) => boolean, replace = false): Promise<{ key: string; made: AppKey } | { error: string }> {
    const name = cleanName(o.name);
    if (!name) return { error: 'Give the app a name first.' };
    const same = (k: AppKey) => k.name.toLowerCase() === name.toLowerCase();
    const kept = replace ? this.keys.filter(k => !same(k)) : this.keys;
    if (kept.some(same)) return { error: `There is already a key called "${name}". Pick another name, or remove that key first.` };
    if (kept.length >= MAX_KEYS) return { error: `There are ${MAX_KEYS} keys already. Remove one you no longer use first.` };
    const rest = this.fields(o, pcOk, true);
    if ('error' in rest) return rest;
    const key = newKey();
    const made: AppKey = { id: randomBytes(6).toString('hex'), name, hash: hashKey(key), ticks: rest.ticks!, pcs: rest.pcs!, made: new Date(this.now()).toISOString(), expires: rest.never ? NEVER : new Date(this.now() + rest.days! * 86_400_000).toISOString(), perMinute: rest.perMinute!, idleMinutes: rest.idleMinutes! };
    await this.io.saveKeys([...kept, made]);
    for (const k of this.keys) if (!kept.includes(k)) this.recent.delete(k.id);
    this.keys = [...kept, made];
    return { key, made };
  }

  /** The ticks, PCs, end and call limit as asked; for a change only what was given. */
  private fields(o: { ticks?: unknown; pcs?: unknown; days?: unknown; never?: unknown; perMinute?: unknown; idleMinutes?: unknown }, pcOk: (id: string) => boolean, all: boolean): { ticks?: Tick[]; pcs?: string[]; days?: number; never?: true; perMinute?: number; idleMinutes?: number } | { error: string } {
    const out: { ticks?: Tick[]; pcs?: string[]; days?: number; never?: true; perMinute?: number; idleMinutes?: number } = {};
    // "Never expires" (not recommended): the days are not asked.
    if (o.never === true) out.never = true;
    if (all || o.ticks !== undefined) {
      if (Array.isArray(o.ticks) && o.ticks.some(t => !TICK_IDS.has(String(t)))) return { error: 'One of those ticks is not something a key can have.' };
      out.ticks = cleanTicks(o.ticks);
    }
    if (all || o.pcs !== undefined) {
      const pcs = cleanPcs(o.pcs);
      if (!Array.isArray(o.pcs) || pcs.length !== o.pcs.length) return { error: 'One of those PCs is not one a key can use.' };
      const bad = pcs.find(id => id !== 'here' && !pcOk(id));
      if (bad) return { error: 'One of those PCs is not linked to this one as its own (a guest link never carries app calls). Pick again.' };
      if (!pcs.length) return { error: 'Tick at least one PC the app may use.' };
      out.pcs = pcs;
    }
    if (!out.never && (all || o.days !== undefined)) {
      const days = o.days === undefined ? DEFAULT_DAYS : cleanDays(o.days);
      if (!days) return { error: `A key lasts 1 to ${MAX_DAYS} days.` };
      out.days = days;
    }
    if (all || o.perMinute !== undefined) {
      const per = o.perMinute === undefined ? DEFAULT_PER_MINUTE : cleanPerMinute(o.perMinute);
      if (!per) return { error: `The call limit is 1 to ${MAX_PER_MINUTE} a minute.` };
      out.perMinute = per;
    }
    if (all || o.idleMinutes !== undefined) {
      const idle = o.idleMinutes === undefined ? DEFAULT_IDLE_MINUTES : cleanIdleMinutes(o.idleMinutes);
      if (idle === null) return { error: `"Free a model only after it sat unused" is 0 to ${MAX_IDLE_MINUTES} minutes.` };
      out.idleMinutes = idle;
    }
    return out;
  }

  /** Changes a key's ticks, PCs, end (`days` from now) or call limit. Its name and the key itself stay. */
  async change(id: unknown, o: { ticks?: unknown; pcs?: unknown; days?: unknown; never?: unknown; perMinute?: unknown; idleMinutes?: unknown }, pcOk: (id: string) => boolean): Promise<{ changed: AppKey } | { error: string; status?: number }> {
    const was = this.get(id);
    if (!was) return { error: 'That key is not there any more.', status: 404 };
    // A never-ending key told it should end, with no days given, gets the usual days from now.
    const f = this.fields(o.never === false && o.days === undefined && was.expires === NEVER ? { ...o, days: DEFAULT_DAYS } : o, pcOk, false);
    if ('error' in f) return f;
    const changed: AppKey = { ...was, ...(f.ticks ? { ticks: f.ticks } : {}), ...(f.pcs ? { pcs: f.pcs } : {}), ...(f.never ? { expires: NEVER } : f.days ? { expires: new Date(this.now() + f.days * 86_400_000).toISOString() } : {}), ...(f.perMinute ? { perMinute: f.perMinute } : {}), ...(f.idleMinutes !== undefined ? { idleMinutes: f.idleMinutes } : {}) };
    const next = this.keys.map(k => (k.id === was.id ? changed : k));
    await this.io.saveKeys(next);
    this.keys = next;
    return { changed };
  }

  /** Switches a key off (paused: every call is refused) or back on. The key, its ticks and its end stay. */
  async pause(id: unknown, paused: boolean): Promise<{ changed: AppKey } | { error: string; status?: number }> {
    const was = this.get(id);
    if (!was) return { error: 'That key is not there any more.', status: 404 };
    const { paused: _was, ...rest } = was;
    const changed: AppKey = paused ? { ...rest, paused: true } : rest;
    const next = this.keys.map(k => (k.id === was.id ? changed : k));
    await this.io.saveKeys(next);
    this.keys = next;
    return { changed };
  }

  /** Removes a key: it stops working at once. */
  async remove(id: unknown): Promise<boolean> {
    const was = this.get(id);
    if (!was) return false;
    const next = this.keys.filter(k => k.id !== was.id);
    await this.io.saveKeys(next);
    this.keys = next;
    this.recent.delete(was.id);
    return true;
  }

  /**
   * The key a call carries (its Authorization header), checked: there, not ended, and within its calls a minute. A
   * call that passes is counted.
   */
  /**
   * `counted`: false for a route that does not count against the calls a minute (the compute routes: one job runs on a
   * PC at a time, which holds them back by itself). A function is asked with the key, so a call the key has not the
   * tick for is counted all the same.
   */
  check(authorization: string | undefined, counted: boolean | ((key: AppKey) => boolean) = true): KeyCheck {
    const m = /^Bearer\s+(\S+)$/i.exec((authorization ?? '').trim());
    if (!m) return { ok: false, status: 401, code: 'no_key', app: '', error: 'This call needs an app key: send "Authorization: Bearer tml_..." (make a key in TOMLIN, Settings, API).' };
    const wrong: KeyCheck = { ok: false, status: 401, code: 'wrong_key', app: '', error: 'That app key is not one of this PC\'s keys. It may have been removed: make a new one in TOMLIN, Settings, API.' };
    if (!KEY_SHAPE.test(m[1])) return wrong;
    const hash = Buffer.from(hashKey(m[1]), 'hex');
    let key: AppKey | undefined;
    for (const k of this.keys) if (timingSafeEqual(hash, Buffer.from(k.hash, 'hex'))) key = k;
    if (!key) return wrong;
    const now = this.now();
    if (endsAt(key) <= now) return { ok: false, status: 401, code: 'expired_key', app: key.name, error: `The key for "${key.name}" ended on ${key.expires.slice(0, 10)}. Give it more days in TOMLIN, Settings, API, or make a new one.` };
    if (key.paused) return { ok: false, status: 403, code: 'paused_key', app: key.name, error: PAUSED_WORDS };
    if (typeof counted === 'function') counted = counted(key);
    const times = (this.recent.get(key.id) ?? []).filter(t => now - t < 60_000);
    if (counted && times.length >= key.perMinute) {
      this.recent.set(key.id, times);
      const wait = Math.max(1, Math.ceil((times[0] + 60_000 - now) / 1000));
      return { ok: false, status: 429, code: 'too_many_calls', app: key.name, wait, error: `"${key.name}" may make ${key.perMinute} calls a minute. Wait ${wait} second${wait === 1 ? '' : 's'}, then try again.` };
    }
    if (counted) times.push(now);
    this.recent.set(key.id, times);
    // "Last used", kept in the keys file: saved at most once a minute for each key, so a busy app writes little.
    const lastAt = key.last ? Date.parse(key.last) : 0;
    key.last = new Date(now).toISOString();
    if (now - lastAt >= 60_000) this.saving = this.saving.then(() => this.io.saveKeys(this.keys)).catch(notSaved('apps', 'the app keys'));
    return { ok: true, key };
  }

  /** Notes one call in the log (the last 500 are kept). Never throws. */
  note(call: Omit<AppCall, 'at'>): void {
    const at = new Date(this.now()).toISOString();
    this.calls.push({ at, app: call.app.slice(0, 40), route: call.route.slice(0, 120), status: call.status, ...(call.said ? { said: call.said.replace(/\s+/g, ' ').slice(0, 200) } : {}) });
    if (this.calls.length > LOG_MAX) this.calls.splice(0, this.calls.length - LOG_MAX);
    // One save at a time, each of the list as it is then; a save that fails loses only log lines.
    const calls = [...this.calls];
    this.saving = this.saving.then(() => this.io.saveCalls(calls)).catch(notSaved('apps', 'the app call list'));
  }

  /** Waits until the log is saved (tests). */
  saved(): Promise<void> {
    return this.saving;
  }
}

// ---- Asked on screen: an 'ask' action waits here until someone at this PC presses Allow or Don't allow ----

/** No answer on screen for this long is a no. */
export const ASK_MS = 5 * 60_000;
/** The most questions waiting at once; one more is refused without being asked. */
export const ASKS_MAX = 20;

export interface AppAsk {
  id: string;
  /** The app's name. */
  app: string;
  /** Exactly what it wants, in words. */
  what: string;
  /** What it would set up, line by line, shown under the question (an agent job's whole recipe). */
  lines?: string[];
  /** An agent job's Task, in full: shown in a block of its own under the lines. */
  task?: string;
  at: string;
  /** When it turns into a no by itself. */
  until: string;
}
export type AskAnswer = 'allow' | 'refuse' | 'timeout' | 'gone' | 'full';

/**
 * No person reads a question and presses Allow this fast: an Allow sooner than this after the question appeared is a
 * program answering for itself, and is not taken (Don't allow is taken at any time).
 */
export const ASK_MIN_ALLOW_MS = 1500;

export class AppAsks {
  private waiting = new Map<string, { ask: AppAsk; done: (a: AskAnswer) => void; timer: ReturnType<typeof setTimeout>; shown: number }>();
  private ms: number;
  private minAllowMs: number;

  constructor(ms = ASK_MS, minAllowMs = ASK_MIN_ALLOW_MS) {
    this.ms = ms;
    this.minAllowMs = minAllowMs;
  }

  list(): AppAsk[] {
    return [...this.waiting.values()].map(w => w.ask);
  }

  /**
   * Asks on screen and waits: 'allow' or 'refuse' as pressed, 'timeout' when nobody answered in time, 'gone' when the
   * app stopped waiting (`signal`), 'full' when too many questions wait already. Nothing is done until it says 'allow'.
   */
  ask(app: string, what: string, signal?: AbortSignal, lines?: string[], task?: string): Promise<AskAnswer> {
    if (this.waiting.size >= ASKS_MAX) return Promise.resolve('full');
    if (signal?.aborted) return Promise.resolve('gone');
    return new Promise(resolve => {
      const id = randomBytes(8).toString('hex');
      const end = (a: AskAnswer) => {
        const w = this.waiting.get(id);
        if (!w) return;
        clearTimeout(w.timer);
        this.waiting.delete(id);
        signal?.removeEventListener('abort', gone);
        resolve(a);
      };
      const gone = () => end('gone');
      const timer = setTimeout(() => end('timeout'), this.ms);
      const now = Date.now();
      this.waiting.set(id, { ask: { id, app, what, ...(lines?.length ? { lines: [...lines] } : {}), ...(task ? { task } : {}), at: new Date(now).toISOString(), until: new Date(now + this.ms).toISOString() }, done: end, timer, shown: now });
      signal?.addEventListener('abort', gone, { once: true });
    });
  }

  /**
   * The answer pressed on screen: true when taken, false when that question is not waiting any more, 'early' for an
   * Allow sooner than a person could give it (the question stays waiting).
   */
  answer(id: unknown, allow: boolean, now = Date.now()): boolean | 'early' {
    const w = typeof id === 'string' ? this.waiting.get(id) : undefined;
    if (!w) return false;
    if (allow && now - w.shown < this.minAllowMs) return 'early';
    w.done(allow ? 'allow' : 'refuse');
    return true;
  }
}

/**
 * The seconds left before `key` may free a model last used at `used` (ms), by its idle rule; 0: free now. A key with
 * "forceFree" never waits.
 */
export function idleWait(key: Pick<AppKey, 'idleMinutes' | 'ticks'>, used: number | undefined, now = Date.now()): number {
  if (key.ticks.includes('forceFree') || !used || !key.idleMinutes) return 0;
  return Math.max(0, Math.ceil((used + key.idleMinutes * 60_000 - now) / 1000));
}

/**
 * The PCs as the key window names them (L3): two or more with the same name ("Worker PC") get their computer's own name
 * beside it, so they can be told apart; this PC says so.
 */
export function pcNamesApart(pcs: { id: string; name: string; computer: string; here: boolean }[]): { id: string; name: string }[] {
  const count = new Map<string, number>();
  for (const p of pcs) count.set(p.name.toLowerCase(), (count.get(p.name.toLowerCase()) ?? 0) + 1);
  return pcs.map(p => {
    const same = (count.get(p.name.toLowerCase()) ?? 0) > 1 && p.computer && p.computer.toLowerCase() !== p.name.toLowerCase();
    return { id: p.id, name: `${p.name}${same ? ` (${p.computer})` : ''}${p.here ? ' (this PC)' : ''}` };
  });
}

/** A key ending within this many days is warned about, on GET /me and in every answer's header. */
export const WARN_DAYS = 14;
/** Whole days left before a key ends (0 on its last day); null when it never ends. */
export const daysLeft = (k: { expires: string }, now = Date.now()): number | null => (k.expires === NEVER ? null : Math.max(0, Math.floor((endsAt(k) - now) / 86_400_000)));
/** What an app is told about its key's end: ending soon, or never ending (not recommended); '' otherwise. */
export function expiryWarning(k: { expires: string }, now = Date.now()): string {
  const left = daysLeft(k, now);
  if (left === null) return 'This key never expires (not recommended): remove it in TOMLIN, Settings, API when the app is no longer used.';
  if (left > WARN_DAYS) return '';
  return `This key expires in ${left === 0 ? 'less than a day' : `${left} day${left === 1 ? '' : 's'}`} (${k.expires.slice(0, 10)}). Give it more days in TOMLIN, Settings, API.`;
}
