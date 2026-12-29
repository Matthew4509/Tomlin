// The app lock: an optional PIN or password for the whole of TOMLIN (A1). Off until one is set (data/app-lock.json, a salted
// scrypt hash, src/lock.ts). While it is locked the SERVER refuses every /api call and the
// /v1 door, so another tab, browser or program on this PC cannot read the chats either; only the page's own files and
// the lock's own door answer. Open is a random token in a cookie, one per browser, kept only in this process's memory:
// a restart of TOMLIN, or a browser closed and opened again, starts locked. A lock, not a safe: the files on
// disk are not encrypted, and deleting data/app-lock.json while TOMLIN is closed takes the PIN away.
// Linked PCs talk to the worker door (src/jobrun/node.ts, its own port and tokens), which this lock does not touch.
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { LockKind } from './lock.ts';

export const APP_COOKIE = 'sm_app';
export const APP_LOCK_FILE = 'app-lock.json';
/** Lock by itself after this many minutes with nothing done in the page; 0 = never. */
export const APP_IDLE_CHOICES = [0, 5, 10, 15, 30, 60] as const;
export const DEFAULT_APP_IDLE = 0;

export interface AppLockFile {
  /** A PIN (a number pad) or a password (a text box), chosen by the person (A1). A file from before A1 has none: a PIN. */
  kind?: LockKind;
  salt: string;
  hash: string;
  /** scrypt's N the hash was made with (src/lock.ts PIN_COST); a file from before 2.0.56 has none. */
  cost?: number;
  idleMinutes: number;
}

export const cleanAppIdle = (v: unknown): number => (APP_IDLE_CHOICES as readonly number[]).includes(Number(v)) ? Number(v) : DEFAULT_APP_IDLE;

/** The named cookie's value in a request's Cookie header, if any. */
export function cookieValue(header: string | undefined, name: string): string | null {
  for (const part of (header ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=') || null;
  }
  return null;
}

/**
 * What may pass while the app is locked (or for a browser that has not opened it):
 * - 'open': the page's own files (no chats in them) and the lock's own door;
 * - 'door': the /v1 door and the app API (/app/) for programs on this PC, which pass only while some browser has the app open;
 * - 'shut': everything else.
 */
export function gateOf(path: string): 'open' | 'door' | 'shut' {
  if (path === '/api/applock') return 'open';
  // The live preview's frame sends no cookie (it has no origin of its own): its key, given out behind the lock, is its pass.
  if (path.startsWith('/preview/')) return 'open';
  if (path === '/v1' || path.startsWith('/v1/')) return 'door';
  // The app API (src/server/apps.ts): each call carries its own key, and like /v1 it answers only while a browser has TOMLIN open.
  if (path === '/app' || path.startsWith('/app/')) return 'door';
  if (path === '/api' || path.startsWith('/api/')) return 'shut';
  // The page's files, and its helpers in /lib/ (plain scripts, no chats in them): the lock screen draws with lib/el.js,
  // so with /lib/ shut it showed no number pad and no recovery link (2.2.30, when el moved there).
  return path === '/' || /^\/(lib\/)?[\w.-]+$/.test(path) ? 'open' : 'shut';
}

/**
 * The lock door's actions (src/server/locks.ts appLockAction), in two tables (T10). These answer while TOMLIN is locked
 * (or for a browser that has not opened it): help for a new password, the first lock, "Send host", unlocking, a
 * recovery code, and locking. 'set' must answer before any lock exists.
 */
export const LOCKED_OK_ACTIONS = ['generate', 'strength', 'set', 'ask', 'extend', 'unlock', 'recover', 'lock'] as const;
/** These need the app open in this browser: a locked one is answered 423. */
export const OPEN_ONLY_ACTIONS = ['touch', 'idle', 'codes-new', 'change', 'off'] as const;

/**
 * A browser call to the API (/api, /v1, /app, the Bridge's API) sent by another site or another port on this PC (S1): a
 * browser names who asks in Sec-Fetch-Site, also on a plain GET such as an <img> that sends no Origin. TOMLIN's own
 * page says same-origin, an address typed or a link from outside a browser says none; a program sends none at all (and
 * an older browser neither), so those pass as before. The preview's frame (/preview/, no origin of its own) and the
 * page's files are not API paths: a link from anywhere still opens the app.
 */
export function otherSiteAsks(path: string, site: string | string[] | undefined, bridgeApi = '/bridge/api/'): boolean {
  if (site === undefined) return false;
  const api = path === '/api' || path.startsWith('/api/') || path === '/v1' || path.startsWith('/v1/') || path === '/app' || path.startsWith('/app/') || path.startsWith(bridgeApi);
  return api && site !== 'same-origin' && site !== 'none';
}

export class AppLock {
  private tokens = new Set<string>();
  private lastActive = 0;
  private now: () => number;
  idleMinutes = DEFAULT_APP_IDLE;
  /** How many times it has locked (Lock now, the idle lock, a new PIN): what was given out behind it is made again (T20). */
  locks = 0;

  // A clock that only goes forward (the time since TOMLIN started), not the PC's clock: a PC clock put back (by hand, or
  // by Windows setting it right) never keeps the app open longer than the idle minutes.
  constructor(now = () => performance.now()) {
    this.now = now;
  }

  /** Opens it for one browser; the token goes in that browser's cookie. */
  open(): string {
    this.idleCheck();
    const token = randomBytes(24).toString('hex');
    this.tokens.add(token);
    this.lastActive = this.now();
    return token;
  }

  /** Locks every browser when nothing has been done for longer than the setting. */
  private idleCheck(): void {
    if (this.idleMinutes > 0 && this.tokens.size && this.now() - this.lastActive > this.idleMinutes * 60_000) this.close();
  }

  /** Some browser has it open. */
  isOpen(): boolean {
    this.idleCheck();
    return this.tokens.size > 0;
  }

  /** True for a token of an open browser. Only `touch` (something done in the page) starts the idle clock again. */
  check(token: string | null, touch = false): boolean {
    if (!token || !this.isOpen()) return false;
    const a = Buffer.from(token);
    let ok = false;
    for (const t of this.tokens) {
      const b = Buffer.from(t);
      if (a.length === b.length && timingSafeEqual(a, b)) ok = true;
    }
    if (ok && touch) this.lastActive = this.now();
    return ok;
  }

  /** Locks every browser at once (the padlock, a PIN turned off or changed). */
  close(): void {
    this.tokens.clear();
    this.locks++;
  }

  /** Seconds until it locks by itself (0 when it never does or is locked). */
  secondsLeft(): number {
    if (!this.idleMinutes || !this.isOpen()) return 0;
    return Math.max(0, Math.round((this.lastActive + this.idleMinutes * 60_000 - this.now()) / 1000));
  }
}

/**
 * The browser that is answered now: TOMLIN's own page on this PC, opened with the app lock (its cookie's token). Whoever
 * opened it is taken as this PC's admin until the app locks again (Lock now, the idle lock, a new PIN, a restart), so a
 * change made from it that asked the app lock PIN again goes through without it. Only the page's own /api calls take a
 * seat (src/server.ts): linked PCs, guest passes and the worker door never do, and keep their own PINs and keys.
 * The token is checked again when it is used, so a page locked since has no seat; and only while its answer is still
 * being made, so a door started from that answer (a server listening from inside it) never inherits it.
 */
export class PageSeat {
  private seats = new AsyncLocalStorage<{ token: string | null; done: () => boolean }>();

  /** Runs one request's answer with an empty seat. */
  run<T>(fn: () => T): T {
    return this.seats.run({ token: null, done: () => true }, fn);
  }

  /** The request being answered is the page, with this token; `done` says its answer has been sent. */
  take(token: string | null, done: () => boolean): void {
    const s = this.seats.getStore();
    if (s) Object.assign(s, { token, done });
  }

  /** The page answered now is open in `lock` (not locked since it was opened) and its answer is not sent yet. */
  open(lock: AppLock): boolean {
    const s = this.seats.getStore();
    return !!s?.token && !s.done() && lock.check(s.token);
  }
}
