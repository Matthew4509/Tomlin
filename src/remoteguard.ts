// The guard both ways in from outside use (the TOMLIN OS link in src/remoterun.ts, and the remote door in
// src/remotedoor.ts that Tailscale reaches): the PIN or password, kept only as a slow scrypt hash; five wrong tries in a
// row pause remote use until it is allowed again at this PC; and the opened apps (sessions), each shut after 15 idle
// minutes on a clock that only goes forward. One PIN for both, kept in data/remote-link.json with its count of wrong
// tries, so a wrong try on either counts toward the same five.
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { type RemoteState, REMOTE_PIN_TRIES, REMOTE_WINDOW_MS, SEEN_KEPT_MOST } from './remotelink.ts';

/** An opened app is shut again after this long with nothing asked. */
export const REMOTE_SESSION_IDLE_MS = 15 * 60_000;
/** At most this many opened apps at once, for each way in: the oldest gives way to the newest. */
export const SESSIONS_MOST = 5;

/** A clock that only goes forward (the PC's clock can be put back): how long an opened app has been idle is counted by it. */
export const mono = (): number => performance.now();

/** Slow on purpose: a copy of the file must not give the PIN up quickly. */
export const pinHash = (pin: string, salt: Buffer): Promise<Buffer> =>
  new Promise((ok, no) => scrypt(pin, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 2 ** 20 }, (e, k) => (e ? no(e) : ok(k))));

export async function newPin(pin: string): Promise<{ salt: string; hash: string }> {
  const salt = randomBytes(16);
  return { salt: salt.toString('base64url'), hash: (await pinHash(pin, salt)).toString('base64url') };
}

/** The opened apps of one way in: each by its random name, with when it last asked. Never kept on disk. */
export class RemoteSessions {
  private open = new Map<string, number>();

  /** A new opened app (the PIN was typed right). */
  add(): string {
    const now = mono();
    for (const [k, at] of this.open) if (now - at > REMOTE_SESSION_IDLE_MS) this.open.delete(k);
    while (this.open.size >= SESSIONS_MOST) this.open.delete(this.open.keys().next().value!);
    const session = randomBytes(16).toString('base64url');
    this.open.set(session, now);
    return session;
  }

  /** True when `session` is open and has asked something in the last 15 minutes; its clock starts again. Shut otherwise. */
  touch(session: unknown): boolean {
    const name = typeof session === 'string' ? session : '';
    const at = this.open.get(name);
    if (at === undefined || mono() - at > REMOTE_SESSION_IDLE_MS) {
      this.open.delete(name);
      return false;
    }
    // Taken out and put back, so it moves to the end: add() then ends the one idle longest, not the oldest made.
    this.open.delete(name);
    this.open.set(name, mono());
    return true;
  }

  close(session: string): void {
    this.open.delete(session);
  }

  clear(): void {
    this.open.clear();
  }

  get size(): number {
    return this.open.size;
  }
}

/** What the guard needs from whoever keeps data/remote-link.json (src/remoterun.ts). */
export interface GuardKeeper {
  load(): Promise<RemoteState>;
  /** A change that shuts something (a wrong try counted, a pause): held at once, written when it can be. */
  keep(next: RemoteState): Promise<void>;
  /** A change that opens something (the count back to 0): written first. */
  save(next: RemoteState): Promise<void>;
  /** One change at a time. */
  one<T>(work: () => Promise<T>): Promise<T>;
  /** Five wrong tries: every opened app, of every way in, is shut. */
  shutAll(): void;
  fault?(where: string, error: unknown): void;
}

export type Unlocked = { session: string; idleMinutes: number };
export type Refused = { error: string; code: string };

/**
 * The PIN checked here, on the home PC: right opens an app in `sessions`; five wrong in a row pauses remote use.
 * `id`: the request's id, kept with a wrong try's count so a copy handed out after TOMLIN restarts is not counted again
 * (the TOMLIN OS link; the door has none). `noneOpens`: whether "neither asked" opens with nothing typed (the TOMLIN OS
 * link, the owner's choice); the door always needs a PIN or password.
 */
export function unlockGuard(k: GuardKeeper, sessions: RemoteSessions, typed: unknown, opts: { id?: string; noneOpens: boolean }): Promise<Unlocked | Refused> {
  return k.one(async () => {
    const s = await k.load();
    const what = s.guard === 'password' ? 'password' : 'PIN';
    const paused = { error: `Too many wrong tries at the ${what}. Remote use is paused until it is allowed again at the home PC.`, code: 'paused' };
    if (!opts.noneOpens && (s.guard === 'none' || !s.pin) && !s.pinLocked) {
      return { error: 'No PIN or password is set at the home PC, so it cannot be opened from here. Set one there first.', code: 'nopin' };
    }
    // Neither asked (the owner's choice at this PC): the app opens with nothing typed.
    const right = s.guard === 'none' ? true : s.pinLocked || !s.pin ? null
      : timingSafeEqual(await pinHash(typeof typed === 'string' ? typed.normalize('NFKC').slice(0, 64) : '', Buffer.from(s.pin.salt, 'base64url')), Buffer.from(s.pin.hash, 'base64url'));
    if (right === null) return paused;
    if (!right) {
      const pinFails = s.pinFails + 1;
      const pinLocked = pinFails >= REMOTE_PIN_TRIES;
      // Counted here first: a file that cannot be written just now (held by another program, a full disk) never
      // gives a free guess. The save is tried again until it is written.
      const now = Date.now();
      const seen = opts.id
        ? [...s.seen.filter(x => Math.abs(now - x.at) <= 2 * REMOTE_WINDOW_MS && x.id !== opts.id), { id: opts.id, at: now }].slice(-SEEN_KEPT_MOST)
        : s.seen;
      await k.keep({ ...s, pinFails, pinLocked, seen }).catch(e => k.fault?.('remote link file', e));
      if (pinLocked) {
        k.shutAll();
        return paused;
      }
      const left = REMOTE_PIN_TRIES - pinFails;
      return { error: `That ${what} is not right. ${left} ${left === 1 ? 'try' : 'tries'} left.`, code: 'pin' };
    }
    if (s.pinFails) await k.save({ ...s, pinFails: 0 });
    return { session: sessions.add(), idleMinutes: REMOTE_SESSION_IDLE_MS / 60_000 };
  });
}
