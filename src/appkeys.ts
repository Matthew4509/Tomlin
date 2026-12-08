// App keys: what lets another program on this PC use TOMLIN's small app API (/app/v1/..., src/server/apps.ts).
// One key per app, made in the Apps window with this PC's app lock PIN. The key itself is shown once and never kept:
// the file (data/app-keys.json) holds only its SHA-256 hash, with the app's name, its ticks (what it may do), the PCs it
// may use, when it ends and how many calls a minute it may make. Every call is noted in a short log
// (data/app-calls.json, the last 500) that the Apps window shows.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const KEYS_FILE = 'app-keys.json';
export const CALLS_FILE = 'app-calls.json';
export const KEY_PREFIX = 'tml_';
/** A key ends this many days after it is made, unless another number is picked. */
export const DEFAULT_DAYS = 90;
export const MAX_DAYS = 365;
/** Calls a minute a key may make, unless another number is picked. */
export const DEFAULT_PER_MINUTE = 60;
export const MAX_PER_MINUTE = 600;
export const MAX_KEYS = 50;
export const LOG_MAX = 500;
/** A download bigger than this is asked on screen each time, whatever the key's ticks. */
export const ASK_OVER_BYTES = 10 * 2 ** 30;

/**
 * What a key can be ticked for. 'tick': granted when the key is made. 'ask': the tick is needed AND TOMLIN asks on
 * screen every time. Anything not listed here has no route at all (linking PCs, PINs, updates, settings, turning a PC
 * off, app keys themselves): no key can ever do it.
 */
export const TICKS = [
  { id: 'pcs', kind: 'tick', label: 'See PCs', about: 'Name, idle or busy, owner away, graphics card, memory and drives. Never addresses, codes or keys.' },
  { id: 'models', kind: 'tick', label: 'See models', about: 'Names, sizes and which PC each is on.' },
  { id: 'staff', kind: 'tick', label: 'See staff', about: 'Names, roles and models.' },
  { id: 'chat', kind: 'tick', label: 'Chat with staff', about: 'Waits its turn like a person would; never jumps the queue.' },
  { id: 'staffCreate', kind: 'tick', label: 'Create staff', about: 'Only on models already in the list.' },
  { id: 'staffChange', kind: 'tick', label: 'Change staff', about: 'Name, role and model.' },
  { id: 'download', kind: 'tick', label: 'Download a model', about: 'From Hugging Face only, to the drive TOMLIN would pick. Over 10 GB, TOMLIN asks you each time.' },
  { id: 'modelLoad', kind: 'tick', label: 'Load or free a model', about: 'Never while it is answering.' },
  { id: 'staffDelete', kind: 'ask', label: 'Delete staff', about: 'TOMLIN asks you each time. Their chats are kept.' },
  { id: 'modelDelete', kind: 'ask', label: 'Delete a model', about: 'TOMLIN asks you each time. A linked PC\'s own PIN rules still apply.' },
  { id: 'chatsDelete', kind: 'ask', label: 'Delete chats', about: 'TOMLIN asks you each time.' },
] as const;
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
  expires: string;
  perMinute: number;
  /** When it last made a call that passed its key check. */
  last?: string;
  /** Switched off in the Apps window: refused until it is switched on again. */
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

function cleanKey(raw: unknown): AppKey | null {
  const k = raw as Partial<AppKey> | null;
  if (!k || typeof k !== 'object' || typeof k.id !== 'string' || typeof k.hash !== 'string' || !/^[0-9a-f]{64}$/.test(k.hash)) return null;
  const name = cleanName(k.name);
  const expires = typeof k.expires === 'string' && Number.isFinite(Date.parse(k.expires)) ? k.expires : null;
  if (!name || !expires) return null;
  return { id: k.id.slice(0, 16), name, hash: k.hash, ticks: cleanTicks(k.ticks), pcs: cleanPcs(k.pcs), made: typeof k.made === 'string' ? k.made : expires, expires, perMinute: cleanPerMinute(k.perMinute) ?? DEFAULT_PER_MINUTE, ...(typeof k.last === 'string' ? { last: k.last } : {}), ...(k.paused === true ? { paused: true as const } : {}) };
}

/** A key as the page sees it: never the hash. */
export function publicKey(k: AppKey, now = Date.now()) {
  const { hash: _hash, ...rest } = k;
  return { ...rest, expired: Date.parse(k.expires) <= now };
}

/** Said to an app whose key is switched off. */
export const PAUSED_WORDS = "This app's key is paused in TOMLIN's Apps window.";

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
  async make(o: { name: unknown; ticks: unknown; pcs: unknown; days?: unknown; perMinute?: unknown }, pcOk: (id: string) => boolean, replace = false): Promise<{ key: string; made: AppKey } | { error: string }> {
    const name = cleanName(o.name);
    if (!name) return { error: 'Give the app a name first.' };
    const same = (k: AppKey) => k.name.toLowerCase() === name.toLowerCase();
    const kept = replace ? this.keys.filter(k => !same(k)) : this.keys;
    if (kept.some(same)) return { error: `There is already a key called "${name}". Pick another name, or remove that key first.` };
    if (kept.length >= MAX_KEYS) return { error: `There are ${MAX_KEYS} keys already. Remove one you no longer use first.` };
    const rest = this.fields(o, pcOk, true);
    if ('error' in rest) return rest;
    const key = newKey();
    const made: AppKey = { id: randomBytes(6).toString('hex'), name, hash: hashKey(key), ticks: rest.ticks!, pcs: rest.pcs!, made: new Date(this.now()).toISOString(), expires: new Date(this.now() + rest.days! * 86_400_000).toISOString(), perMinute: rest.perMinute! };
    await this.io.saveKeys([...kept, made]);
    for (const k of this.keys) if (!kept.includes(k)) this.recent.delete(k.id);
    this.keys = [...kept, made];
    return { key, made };
  }

  /** The ticks, PCs, end and call limit as asked; for a change only what was given. */
  private fields(o: { ticks?: unknown; pcs?: unknown; days?: unknown; perMinute?: unknown }, pcOk: (id: string) => boolean, all: boolean): { ticks?: Tick[]; pcs?: string[]; days?: number; perMinute?: number } | { error: string } {
    const out: { ticks?: Tick[]; pcs?: string[]; days?: number; perMinute?: number } = {};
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
    if (all || o.days !== undefined) {
      const days = o.days === undefined ? DEFAULT_DAYS : cleanDays(o.days);
      if (!days) return { error: `A key lasts 1 to ${MAX_DAYS} days.` };
      out.days = days;
    }
    if (all || o.perMinute !== undefined) {
      const per = o.perMinute === undefined ? DEFAULT_PER_MINUTE : cleanPerMinute(o.perMinute);
      if (!per) return { error: `The call limit is 1 to ${MAX_PER_MINUTE} a minute.` };
      out.perMinute = per;
    }
    return out;
  }

  /** Changes a key's ticks, PCs, end (`days` from now) or call limit. Its name and the key itself stay. */
  async change(id: unknown, o: { ticks?: unknown; pcs?: unknown; days?: unknown; perMinute?: unknown }, pcOk: (id: string) => boolean): Promise<{ changed: AppKey } | { error: string; status?: number }> {
    const was = this.get(id);
    if (!was) return { error: 'That key is not there any more.', status: 404 };
    const f = this.fields(o, pcOk, false);
    if ('error' in f) return f;
    const changed: AppKey = { ...was, ...(f.ticks ? { ticks: f.ticks } : {}), ...(f.pcs ? { pcs: f.pcs } : {}), ...(f.days ? { expires: new Date(this.now() + f.days * 86_400_000).toISOString() } : {}), ...(f.perMinute ? { perMinute: f.perMinute } : {}) };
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
  check(authorization: string | undefined): KeyCheck {
    const m = /^Bearer\s+(\S+)$/i.exec((authorization ?? '').trim());
    if (!m) return { ok: false, status: 401, code: 'no_key', app: '', error: 'This call needs an app key: send "Authorization: Bearer tml_..." (make a key in TOMLIN, Tools, Apps).' };
    const wrong: KeyCheck = { ok: false, status: 401, code: 'wrong_key', app: '', error: 'That app key is not one of this PC\'s keys. It may have been removed: make a new one in TOMLIN, Tools, Apps.' };
    if (!KEY_SHAPE.test(m[1])) return wrong;
    const hash = Buffer.from(hashKey(m[1]), 'hex');
    let key: AppKey | undefined;
    for (const k of this.keys) if (timingSafeEqual(hash, Buffer.from(k.hash, 'hex'))) key = k;
    if (!key) return wrong;
    const now = this.now();
    if (Date.parse(key.expires) <= now) return { ok: false, status: 401, code: 'expired_key', app: key.name, error: `The key for "${key.name}" ended on ${key.expires.slice(0, 10)}. Give it more days in TOMLIN, Tools, Apps, or make a new one.` };
    if (key.paused) return { ok: false, status: 403, code: 'paused_key', app: key.name, error: PAUSED_WORDS };
    const times = (this.recent.get(key.id) ?? []).filter(t => now - t < 60_000);
    if (times.length >= key.perMinute) {
      this.recent.set(key.id, times);
      const wait = Math.max(1, Math.ceil((times[0] + 60_000 - now) / 1000));
      return { ok: false, status: 429, code: 'too_many_calls', app: key.name, wait, error: `"${key.name}" may make ${key.perMinute} calls a minute. Wait ${wait} second${wait === 1 ? '' : 's'}, then try again.` };
    }
    times.push(now);
    this.recent.set(key.id, times);
    // "Last used", kept in the keys file: saved at most once a minute for each key, so a busy app writes little.
    const lastAt = key.last ? Date.parse(key.last) : 0;
    key.last = new Date(now).toISOString();
    if (now - lastAt >= 60_000) this.saving = this.saving.then(() => this.io.saveKeys(this.keys)).catch(() => undefined);
    return { ok: true, key };
  }

  /** Notes one call in the log (the last 500 are kept). Never throws. */
  note(call: Omit<AppCall, 'at'>): void {
    const at = new Date(this.now()).toISOString();
    this.calls.push({ at, app: call.app.slice(0, 40), route: call.route.slice(0, 120), status: call.status, ...(call.said ? { said: call.said.replace(/\s+/g, ' ').slice(0, 200) } : {}) });
    if (this.calls.length > LOG_MAX) this.calls.splice(0, this.calls.length - LOG_MAX);
    // One save at a time, each of the list as it is then; a save that fails loses only log lines.
    const calls = [...this.calls];
    this.saving = this.saving.then(() => this.io.saveCalls(calls)).catch(() => undefined);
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
  at: string;
  /** When it turns into a no by itself. */
  until: string;
}
export type AskAnswer = 'allow' | 'refuse' | 'timeout' | 'gone' | 'full';

export class AppAsks {
  private waiting = new Map<string, { ask: AppAsk; done: (a: AskAnswer) => void; timer: ReturnType<typeof setTimeout> }>();
  private ms: number;

  constructor(ms = ASK_MS) {
    this.ms = ms;
  }

  list(): AppAsk[] {
    return [...this.waiting.values()].map(w => w.ask);
  }

  /**
   * Asks on screen and waits: 'allow' or 'refuse' as pressed, 'timeout' when nobody answered in time, 'gone' when the
   * app stopped waiting (`signal`), 'full' when too many questions wait already. Nothing is done until it says 'allow'.
   */
  ask(app: string, what: string, signal?: AbortSignal): Promise<AskAnswer> {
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
      this.waiting.set(id, { ask: { id, app, what, at: new Date(now).toISOString(), until: new Date(now + this.ms).toISOString() }, done: end, timer });
      signal?.addEventListener('abort', gone, { once: true });
    });
  }

  /** The answer pressed on screen; false when that question is not waiting any more. */
  answer(id: unknown, allow: boolean): boolean {
    const w = typeof id === 'string' ? this.waiting.get(id) : undefined;
    if (!w) return false;
    w.done(allow ? 'allow' : 'refuse');
    return true;
  }
}
