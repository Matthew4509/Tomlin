// The remote link to TOMLIN OS at work (docs/SPEC-2026-11-29-REMOTE-TOMLINOS-LINK.md): links with a code, asks TOMLIN
// OS for sealed requests, answers them, and says how it is going. Everything it reaches is handed in (the file it
// keeps, the way out to TOMLIN OS, this TOMLIN's own /v1 door), so it runs in the tests with none of the app started.
// The sealing and the code are in src/remotelink.ts; src/server/remote.ts joins this to the app.
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { readCapped } from './link.ts';
import {
  type RemoteLink, type RemoteState, REMOTE_VERSION, ANSWER_BOX_MOST, REMOTE_PIN_TRIES, SeenRequests, type RemoteGuard, cleanChatAsk, cleanRemoteGuard, cleanRemoteSecret, cleanRemoteAddress, cleanRemoteCode, joinRemoteCodes, newRemoteCode, shownRemoteCode, cleanRemoteName, cleanRemoteState,
  codeKeys, homeAnswer, keysOfLink, openRequest, readAsk, remoteDoor, sealAnswerPart,
} from './remotelink.ts';

export interface RemoteDeps {
  /** data/remote-link.json as it was read (anything), and writing it. */
  read(): Promise<unknown>;
  write(state: RemoteState): Promise<void>;
  /** The way out to TOMLIN OS. */
  fetch(url: string, init: RequestInit): Promise<Response>;
  /** This TOMLIN's own door (http://127.0.0.1:<port><path>), as any program on this PC uses it. */
  local(path: string, init?: RequestInit): Promise<Response>;
  /** This PC's name as TOMLIN OS shows it. */
  name(): string;
  version: string;
  /** How long a "second" of waiting is, in ms (1000; the tests use less). */
  secondMs?: number;
  /** Faults worth keeping (the log). */
  fault?(where: string, error: unknown): void;
}

/** A problem the person can put right (a wrong code, an address that cannot be read): said as it is, not a fault. */
export class RemoteSaid extends Error {}

export type RemotePhase = 'off' | 'unlinked' | 'starting' | 'waiting' | 'connected' | 'trouble';

export interface RemoteView {
  on: boolean;
  phase: RemotePhase;
  /** One plain line on how it is going. */
  said: string;
  /** A line kept from the last thing that ended a link ("TOMLIN OS removed this link"), until the next link. */
  note: string;
  name: string;
  link: { address: string; webName: string; made: string } | null;
  /** What TOMLIN OS must send each time its app is opened: a PIN, a password, or neither. */
  guard: RemoteGuard;
  /** Too many wrong PINs came from TOMLIN OS: remote use is paused until it is allowed again here. */
  pinLocked: boolean;
  /** This PC's code for linking (typed into TOMLIN OS), shown while switched on and not linked; null otherwise. */
  homeCode: { code: string; expires: string } | null;
  /** When TOMLIN OS last answered a poll. */
  lastOk: string | null;
  /** The newest requests answered: what was asked and whether it went well. Never what was said. */
  recent: { at: string; door: string; ok: boolean }[];
}

/** The doors this TOMLIN answers (the spec's version 1). */
export const REMOTE_DOORS = ['hello', 'unlock', 'lock', 'status', 'chat', 'stop'] as const;
/** An opened app is shut again after this long with nothing asked, and at most this many are open at once. */
export const REMOTE_SESSION_IDLE_MS = 15 * 60_000;
const SESSIONS_MOST = 5;
/** How long this PC's code for linking lasts. */
export const HOME_CODE_MS = 10 * 60_000;

/** Slow on purpose: a copy of the file must not give the PIN up quickly. */
const pinHash = (pin: string, salt: Buffer): Promise<Buffer> =>
  new Promise((ok, no) => scrypt(pin, salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 2 ** 20 }, (e, k) => (e ? no(e) : ok(k))));
async function newPin(pin: string): Promise<{ salt: string; hash: string }> {
  const salt = randomBytes(16);
  return { salt: salt.toString('base64url'), hash: (await pinHash(pin, salt)).toString('base64url') };
}
/** Remote chats answered at once. */
export const REMOTE_CHATS_MOST = 2;
/** Requests answered at once (one whole poll's worth); more than this in hand are dropped. */
export const REMOTE_BUSY_MOST = 20;
/** A piece of a chat answer is sent no more often than this, and no longer than this (it must fit an answer box). */
const TEXT_EVERY_MS = 400;
const TEXT_MOST = 8000;
const RECENT_MOST = 30;

const wordsOf = (e: unknown): string => {
  const err = e as { name?: string; message?: string; cause?: { code?: string; message?: string } };
  if (err?.name === 'TimeoutError') return 'it did not answer in time';
  const code = err?.cause?.code ?? '';
  if (code === 'ENOTFOUND') return 'no site was found at that address';
  if (code === 'ECONNREFUSED') return 'nothing answered at that address';
  if (/CERT|SSL|TLS/i.test(code)) return 'its security certificate could not be checked';
  if (/redirect/i.test(err?.message ?? '')) return 'it sent this PC on to another address, which is not followed';
  return err?.cause?.message ?? err?.message ?? String(e);
};

export class RemoteRunner {
  private deps: RemoteDeps;
  private state: RemoteState | null = null;
  private phase: RemotePhase = 'off';
  private trouble = '';
  private note = '';
  private lastOk: string | null = null;
  private recent: RemoteView['recent'] = [];
  private seen = new SeenRequests();
  /** The loop that is asking: a new one (or none) makes the old one stop at its next step. */
  private gen = 0;
  private wake: (() => void) | null = null;
  /** The remote chats being answered, each with the opened app (session) that asked for it. */
  private chats = new Map<string, { ac: AbortController; stopped: boolean; session: string }>();
  /** What is held here is ahead of the file (a save failed): it is tried again until it is written. */
  private unsaved = false;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** The file could not be read at the app's start: asking begins as soon as it can be. */
  private late = false;
  private startTimer: ReturnType<typeof setTimeout> | null = null;
  private loading: Promise<RemoteState> | null = null;
  /** Requests being answered now (each may be waiting on TOMLIN OS to take its answer). */
  private busy = 0;
  /** The opened apps (a PIN was typed right): each by its random name, with when it last asked. Never kept on disk. */
  private sessions = new Map<string, number>();
  /** This PC's code for linking: in memory only, one use, 10 minutes. */
  private home: { code: string; expires: number } | null = null;

  /** This PC's code as it stands: a new one when there is none or it has run out. */
  private homeCode(): { code: string; expires: number } {
    if (!this.home || Date.now() >= this.home.expires) this.home = { code: newRemoteCode(), expires: Date.now() + HOME_CODE_MS };
    return this.home;
  }
  /** One change at a time (on, link, remove), so two presses never write over each other. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(deps: RemoteDeps) {
    this.deps = deps;
  }

  private get second(): number {
    return this.deps.secondMs ?? 1000;
  }

  private load(): Promise<RemoteState> {
    if (this.state) return Promise.resolve(this.state);
    // One read at a time, so two askers never each take a copy of the file.
    this.loading ??= this.readFile().finally(() => (this.loading = null));
    return this.loading;
  }

  private async readFile(): Promise<RemoteState> {
    const raw = await this.deps.read();
    const state = cleanRemoteState(raw);
    this.state = state;
    // The file was held at the app's start and can be read now: asking carries on with nothing pressed.
    if (this.late) {
      this.late = false;
      this.kick();
    }
    // A first run makes this PC's id; it is kept so TOMLIN OS knows the PC again.
    if ((raw as { id?: unknown } | null)?.id !== state.id) await this.keep(state);
    return state;
  }

  /** A change that opens something (on, a new link, a pause ended): written first, and held here only once it is. */
  private async save(next: RemoteState): Promise<void> {
    await this.deps.write(next);
    this.state = next;
    this.unsaved = false;
  }

  /**
   * A change that shuts something (off, a wrong try counted, a pause, the link removed): it holds here at once, whatever
   * the file says. A save that fails (the file held by another program, a full disk) is tried again until it is written.
   */
  private async keep(next: RemoteState): Promise<void> {
    this.state = next;
    try {
      await this.deps.write(next);
      this.unsaved = false;
    } catch (e) {
      this.unsaved = true;
      this.saveLater();
      throw e;
    }
  }

  private saveLater(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.one(async () => {
        if (this.unsaved && this.state) await this.keep(this.state);
      }).catch(() => undefined);
    }, 5 * this.second);
    this.saveTimer.unref?.();
  }

  private startLater(): void {
    if (this.startTimer) return;
    this.startTimer = setTimeout(() => {
      this.startTimer = null;
      if (this.late) void this.load().catch(() => this.startLater());
    }, 5 * this.second);
    this.startTimer.unref?.();
  }

  /** Every opened app is shut, and the chats they were running end. */
  private shut(): void {
    this.sessions.clear();
    for (const c of this.chats.values()) c.ac.abort();
  }

  /** The link an answer is for is still this PC's link, and remote connections are on. */
  private live(link: RemoteLink): boolean {
    return !!this.state?.on && this.state.link?.token === link.token;
  }

  private one<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** At the app's start: carries on asking if it was on and linked. */
  async start(): Promise<void> {
    try {
      await this.load();
    } catch (e) {
      // The file is held by another program just now: it is read again every few seconds, and asking begins then.
      // (Read but not written, a first run's id: asking begins now, and the save is tried again.)
      if (this.state) this.kick();
      else {
        this.late = true;
        this.startLater();
      }
      throw e;
    }
    this.kick();
  }

  /** At the app's end, and in the tests. */
  stop(): void {
    this.halt();
    this.late = false;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    if (this.startTimer) clearTimeout(this.startTimer);
    this.saveTimer = this.startTimer = null;
  }

  async view(): Promise<RemoteView> {
    const s = await this.load();
    const phase: RemotePhase = !s.on ? 'off' : !s.link ? 'unlinked' : this.phase === 'off' || this.phase === 'unlinked' ? 'starting' : this.phase;
    const said = phase === 'off' ? 'Off. Nothing is asked of TOMLIN OS, and nothing outside your home network can reach this PC.'
      : phase === 'unlinked' ? 'Not linked to a TOMLIN OS yet.'
      : phase === 'starting' ? 'Asking TOMLIN OS.'
      : phase === 'waiting' ? 'Waiting for TOMLIN OS to confirm the link. Keep its window open.'
      : phase === 'connected' ? 'Connected.'
      : `TOMLIN OS could not be reached: ${this.trouble}. Trying again.`;
    return {
      on: s.on, phase, said, note: this.note, guard: s.guard, pinLocked: s.pinLocked,
      homeCode: s.on && !s.link ? (h => ({ code: shownRemoteCode(h.code), expires: new Date(h.expires).toISOString() }))(this.homeCode()) : null, name: this.deps.name(), lastOk: this.lastOk, recent: this.recent,
      link: s.link ? { address: s.link.address, webName: s.link.webName, made: s.link.made } : null,
    };
  }

  /** Allow remote connections, on or off. Off stops asking at once and ends the remote chats; the link is kept. */
  setOn(on: boolean): Promise<RemoteView> {
    // Off holds from this moment: before anything queued ahead of it, and whether or not the file can be read or written.
    if (!on) this.halt();
    return this.one(async () => {
      if (!on) this.halt();
      const s = await this.load();
      if (on) {
        if (!s.on) await this.save({ ...s, on });
        this.kick();
      } else if (s.on) {
        await this.keep({ ...s, on }).catch(e => {
          this.deps.fault?.('remote link file', e);
          throw new RemoteSaid('Remote connections are off now, but that could not be saved yet. TOMLIN keeps trying. Until it is saved, closing TOMLIN would switch them on again at its next start.');
        });
      }
      return this.view();
    });
  }

  /** A new code for this PC, at once (the one shown is no use any more). */
  newHomeCode(): Promise<RemoteView> {
    return this.one(async () => {
      this.home = null;
      return this.view();
    });
  }

  /**
   * Links to the TOMLIN OS at `address`. Two codes are needed: the one TOMLIN OS shows, typed here, and this PC's own,
   * typed there. `guard` and `secret`: what TOMLIN OS must send each time its app is opened.
   */
  link(address: unknown, code: unknown, guard: unknown, secret: unknown): Promise<RemoteView> {
    return this.one(async () => {
      const s = await this.load();
      const g = cleanRemoteGuard(guard);
      if (!g) throw new RemoteSaid('Choose what remote connection requires: a PIN, a password, or neither.');
      const p = cleanRemoteSecret(g, secret);
      if ('error' in p) throw new RemoteSaid(p.error);
      if (!s.on) throw new RemoteSaid('Switch "Allow remote connections" on first.');
      if (s.link) throw new RemoteSaid('This PC is linked to a TOMLIN OS already. Remove that link first.');
      const a = cleanRemoteAddress(address);
      if ('error' in a) throw new RemoteSaid(a.error);
      const c = cleanRemoteCode(code);
      if (!c) throw new RemoteSaid('The code from TOMLIN OS is 16 letters and digits. It shows it as XXXX-XXXX-XXXX-XXXX.');
      if (!this.home || Date.now() >= this.home.expires) throw new RemoteSaid('This PC\'s code has run out. A new one is shown: type it into TOMLIN OS, then link again.');
      const keys = await codeKeys(joinRemoteCodes(c, this.home.code));
      const asked = await this.call(a.address, 'pair-ask', { v: REMOTE_VERSION, pairId: keys.pairId }, 15_000).catch(e => {
        throw new RemoteSaid(`TOMLIN OS at ${a.address} could not be reached: ${wordsOf(e)}.`);
      });
      if (asked.status === 404) throw new RemoteSaid('TOMLIN OS has no link waiting for these two codes. Check that this PC\'s code is typed into TOMLIN OS and its code is typed here. Codes last 10 minutes and work once.');
      if (asked.status === 429) throw new RemoteSaid('Too many tries. Wait a few minutes, then start again with new codes.');
      // TOMLIN OS found the pair: whatever happens next, this PC's code has been used and is not shown again.
      if (asked.status === 200) this.home = null;
      const ask = asked.status === 200 ? readAsk(asked.body.ask) : null;
      if (!ask) throw new RemoteSaid(`That address did not answer as a TOMLIN OS that can link (${asked.status}). Check the address; TOMLIN OS may need an update.`);
      const made = await homeAnswer(keys, ask, { id: s.id, name: this.deps.name() });
      if (!made) throw new RemoteSaid('What came back did not prove it knows both codes, so something may be in the middle. Not linked, and nothing was sent.');
      const sent = await this.call(a.address, 'pair-answer', { v: REMOTE_VERSION, pairId: keys.pairId, answer: made.answer }, 15_000).catch(e => {
        throw new RemoteSaid(`TOMLIN OS stopped answering part way through: ${wordsOf(e)}. Start again with new codes.`);
      });
      if (sent.status !== 200) throw new RemoteSaid(`TOMLIN OS did not take this PC's answer (${typeof sent.body.error === 'string' ? sent.body.error.slice(0, 200) : sent.status}). Start again with new codes.`);
      const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64url');
      const link: RemoteLink = { address: a.address, webName: ask.name, toHome: b64(made.keys.toHome), toWeb: b64(made.keys.toWeb), token: made.keys.token, made: new Date().toISOString() };
      await this.save({ ...s, link, guard: g, pin: p.secret === null ? null : await newPin(p.secret), pinFails: 0, pinLocked: false });
      this.sessions.clear();
      this.note = '';
      this.kick();
      return this.view();
    });
  }

  /**
   * What remote connection requires, changed at this PC: a PIN, a password, or neither. Every opened app is shut, and a
   * pause from wrong tries ends.
   */
  setGuard(guard: unknown, secret: unknown): Promise<RemoteView> {
    return this.one(async () => {
      const s = await this.load();
      if (!s.link) throw new RemoteSaid('There is no link to change that for.');
      const g = cleanRemoteGuard(guard);
      if (!g) throw new RemoteSaid('Choose what remote connection requires: a PIN, a password, or neither.');
      const p = cleanRemoteSecret(g, secret);
      if ('error' in p) throw new RemoteSaid(p.error);
      await this.save({ ...s, guard: g, pin: p.secret === null ? null : await newPin(p.secret), pinFails: 0, pinLocked: false });
      // What opened the apps is no longer what is asked: they are shut, and the chats they were running end.
      this.shut();
      return this.view();
    });
  }

  /** Allows remote use again after too many wrong PINs, with the PIN as it is. */
  allowAgain(): Promise<RemoteView> {
    return this.one(async () => {
      const s = await this.load();
      if (s.pinLocked || s.pinFails) await this.save({ ...s, pinFails: 0, pinLocked: false });
      return this.view();
    });
  }

  /** Removes the link: TOMLIN OS is told (if it can be reached), and the keys are deleted either way. */
  remove(): Promise<RemoteView> {
    return this.one(async () => {
      const s = await this.load();
      if (s.link) {
        const { address, token } = s.link;
        this.halt();
        // The keys go first, from here and from the file, so a slow TOMLIN OS (or TOMLIN closed while it is waited
        // for) never leaves the link in place, and nothing still being answered is sent.
        let unsaved = false;
        await this.keep({ ...s, link: null, pin: null, pinFails: 0, pinLocked: false }).catch(e => {
          unsaved = true;
          this.deps.fault?.('remote link file', e);
        });
        this.note = 'The link was removed here.';
        await this.call(address, 'bye', { v: REMOTE_VERSION, token }, 8000).catch(() => undefined);
        if (unsaved && this.unsaved) throw new RemoteSaid('The link is removed, but that could not be saved yet. TOMLIN keeps trying. Until it is saved, closing TOMLIN would leave its keys in the file.');
      }
      return this.view();
    });
  }

  // ---- Asking TOMLIN OS ----

  private async call(address: string, op: string, body: unknown, ms: number, most = 1 << 20): Promise<{ status: number; body: Record<string, unknown> }> {
    const res = await this.deps.fetch(remoteDoor(address, op), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(ms),
    });
    const text = await readCapped(res, most, 30_000);
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not JSON (a host's own error page): the status alone says what happened.
    }
    return { status: res.status, body: parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {} };
  }

  private halt(): void {
    this.gen++;
    this.phase = 'off';
    for (const c of this.chats.values()) c.ac.abort();
    this.sessions.clear();
    this.wake?.();
  }

  private kick(): void {
    const s = this.state;
    if (!s?.on || !s.link) return;
    const gen = ++this.gen;
    this.phase = 'starting';
    this.wake?.();
    void this.loop(gen).catch(e => this.deps.fault?.('remote link', e));
  }

  private sleep(seconds: number): Promise<void> {
    return new Promise(done => {
      const t = setTimeout(() => {
        this.wake = null;
        done();
      }, seconds * this.second);
      t.unref?.();
      this.wake = () => {
        clearTimeout(t);
        this.wake = null;
        done();
      };
    });
  }

  private async loop(gen: number): Promise<void> {
    let fails = 0;
    while (gen === this.gen) {
      const link = this.state?.link;
      if (!this.state?.on || !link) return;
      let wait = 1;
      const next = (v: unknown, least: number) => Math.min(60, Math.max(least, typeof v === 'number' && Number.isFinite(v) ? v : least));
      try {
        // Up to 20 requests of the largest size, with room to spare.
        const asked = Date.now();
        const r = await this.call(link.address, 'poll', { v: REMOTE_VERSION, token: link.token, name: this.deps.name(), version: this.deps.version, wait: 20 }, 40_000, 6 << 20);
        if (gen !== this.gen) return;
        // TOMLIN OS's own refusal says why in JSON; a 401 that is a web host's page (a protected folder, a sign-in wall) is
        // not one, and must not cost the link: that is trouble, tried again.
        if (r.status === 401 && typeof r.body.error === 'string') {
          // Removed in TOMLIN OS: the keys are no use any more.
          await this.one(async () => {
            const s = await this.load();
            if (s.link?.token === link.token) await this.keep({ ...s, link: null, pin: null, pinFails: 0, pinLocked: false }).catch(e => this.deps.fault?.('remote link file', e));
          });
          this.note = 'TOMLIN OS removed this link.';
          this.halt();
          return;
        }
        if (r.status === 409) {
          this.phase = 'waiting';
          wait = next(r.body.next, 2);
        } else if (r.status === 429) {
          wait = next(r.body.next, 30);
        } else if (r.status !== 200) {
          throw new Error(typeof r.body.error === 'string' ? r.body.error.slice(0, 200) : `it answered ${r.status}`);
        } else {
          // A 200 that is not TOMLIN OS's answer (a parked domain's page, a host's notice) is not a connection.
          if (!Array.isArray(r.body.requests)) throw new Error('what answered at that address is not TOMLIN OS');
          fails = 0;
          this.phase = 'connected';
          this.lastOk = new Date().toISOString();
          // Each request is opened here, in turn, so the loop knows whether the poll brought real work (below) and a
          // copy is seen as one. Only so many are answered at once: the rest of a flood is dropped, not queued.
          let good = false;
          for (const q of r.body.requests.slice(0, 20)) {
            const opened = await openRequest(keysOfLink(link), q, this.seen);
            if (!('error' in opened)) good = true;
            if (this.busy >= REMOTE_BUSY_MOST) {
              this.noted('refused', false);
              continue;
            }
            this.busy++;
            void this.handle(link, opened).catch(e => this.deps.fault?.('remote request', e)).finally(() => this.busy--);
          }
          if (gen !== this.gen) return;
          // `next` 0: ask again at once, which is what follows a poll the server held or one that brought work. A poll
          // that came straight back with nothing still waits a second, so a server that never holds is not asked in a
          // tight loop. No `next` given: a second.
          // Work is a request that opened with this link's key, in time and not a copy: junk and copies do not count,
          // so a server handing those out with `next` 0 is still asked only once a second.
          wait = typeof r.body.next === 'number' ? next(r.body.next, 0) : 1;
          if (wait < 1 && !good && Date.now() - asked < 1000) wait = 1;
        }
      } catch (e) {
        if (gen !== this.gen) return;
        fails++;
        this.phase = 'trouble';
        this.trouble = wordsOf(e);
        // 5, 10, 20, 40, then every 60 seconds.
        wait = Math.min(60, 5 * 2 ** Math.min(fails - 1, 4));
      }
      await this.sleep(wait);
    }
  }

  // ---- Answering ----

  private noted(door: string, ok: boolean): void {
    this.recent = [{ at: new Date().toISOString(), door: door.replace(/[^\w-]/g, '').slice(0, 20) || '?', ok }, ...this.recent].slice(0, RECENT_MOST);
  }

  /** One part of an answer, sealed and handed to TOMLIN OS (tried three times). False: it could not be handed over. */
  private async send(link: RemoteLink, id: string, n: number, event: string, data: unknown, done: boolean): Promise<boolean> {
    // Switched off, or the link removed, while this was being answered: nothing more goes out.
    if (!this.live(link)) return false;
    const box = await sealAnswerPart(keysOfLink(link), id, n, event, data);
    if (box.length > ANSWER_BOX_MOST) throw new Error('an answer part was too large to send');
    for (let i = 0; i < 3; i++) {
      if (!this.live(link)) return false;
      const r = await this.call(link.address, 'answer', { v: REMOTE_VERSION, token: link.token, id, n, box, done }, 20_000).catch(() => null);
      if (r?.status === 200) return true;
      // The link has gone, or the part does not fit: asking again changes nothing.
      if (r && (r.status === 401 || r.status === 400)) return false;
      await this.sleep(1 + i);
    }
    return false;
  }

  private async handle(link: RemoteLink, r: Awaited<ReturnType<typeof openRequest>>): Promise<void> {
    if ('error' in r) {
      this.noted('refused', false);
      if (r.id) await this.send(link, r.id, 0, 'error', { message: r.error }, true);
      return;
    }
    const fail = async (message: string, code?: string) => {
      this.noted(r.door, false);
      await this.send(link, r.id, 0, 'error', code ? { message, code } : { message }, true);
    };
    const result = async (data: unknown) => {
      this.noted(r.door, true);
      await this.send(link, r.id, 0, 'result', data, true);
    };
    try {
      if (r.door === 'hello') return await result({ name: this.deps.name(), version: this.deps.version, doors: REMOTE_DOORS, guard: (await this.load()).guard });
      if (r.door === 'unlock') {
        const u = await this.unlock(r.body.pin);
        return 'session' in u ? await result(u) : await fail(u.error, u.code);
      }
      // Every other door is for an opened app only: the PIN typed right, and something asked in the last 15 minutes.
      const session = typeof r.body.session === 'string' ? r.body.session : '';
      const at = this.sessions.get(session);
      if (at === undefined || Date.now() - at > REMOTE_SESSION_IDLE_MS) {
        this.sessions.delete(session);
        return await fail('Open the home PC first.', 'pin');
      }
      this.sessions.set(session, Date.now());
      if (r.door === 'lock') {
        this.sessions.delete(session);
        // The app is closed: a chat it was running ends with it.
        for (const c of this.chats.values()) {
          if (c.session !== session) continue;
          c.stopped = true;
          c.ac.abort();
        }
        return await result({ locked: true });
      }
      if (r.door === 'status') return await result(await this.status());
      if (r.door === 'stop') {
        const chat = this.chats.get(typeof r.body.id === 'string' ? r.body.id : '');
        if (chat) {
          chat.stopped = true;
          chat.ac.abort();
        }
        return await result({ stopped: !!chat });
      }
      if (r.door === 'chat') return await this.chat(link, r.id, r.body, session);
      await fail('This TOMLIN cannot do that yet.');
    } catch (e) {
      this.deps.fault?.(`remote ${r.door}`, e);
      await fail('Something went wrong on the home PC. The details are in its log.').catch(() => undefined);
    }
  }

  /** The PIN checked here, on the home PC: right opens the app; five wrong in a row pauses remote use. */
  private unlock(typed: unknown): Promise<{ session: string; idleMinutes: number } | { error: string; code: string }> {
    return this.one(async () => {
      const s = await this.load();
      const what = s.guard === 'password' ? 'password' : 'PIN';
      const paused = { error: `Too many wrong tries at the ${what}. Remote use is paused until it is allowed again at the home PC.`, code: 'paused' };
      // Neither asked (the owner's choice at this PC): the app opens with nothing typed.
      const right = s.guard === 'none' ? true : s.pinLocked || !s.pin ? null
        : timingSafeEqual(await pinHash(typeof typed === 'string' ? typed.normalize('NFKC').slice(0, 64) : '', Buffer.from(s.pin.salt, 'base64url')), Buffer.from(s.pin.hash, 'base64url'));
      if (right === null) return paused;
      if (!right) {
        const pinFails = s.pinFails + 1;
        const pinLocked = pinFails >= REMOTE_PIN_TRIES;
        // Counted here first: a file that cannot be written just now (held by another program, a full disk) never
        // gives a free guess. The save is tried again until it is written.
        await this.keep({ ...s, pinFails, pinLocked }).catch(e => this.deps.fault?.('remote link file', e));
        if (pinLocked) {
          this.shut();
          return paused;
        }
        const left = REMOTE_PIN_TRIES - pinFails;
        return { error: `That ${what} is not right. ${left} ${left === 1 ? 'try' : 'tries'} left.`, code: 'pin' };
      }
      if (s.pinFails) await this.save({ ...s, pinFails: 0 });
      const now = Date.now();
      for (const [k, at] of this.sessions) if (now - at > REMOTE_SESSION_IDLE_MS) this.sessions.delete(k);
      // The oldest opened app gives way to the newest.
      while (this.sessions.size >= SESSIONS_MOST) this.sessions.delete(this.sessions.keys().next().value!);
      const session = randomBytes(16).toString('base64url');
      this.sessions.set(session, now);
      return { session, idleMinutes: REMOTE_SESSION_IDLE_MS / 60_000 };
    });
  }

  private async status(): Promise<{ name: string; version: string; locked: boolean; models: { id: string; kind: string }[] }> {
    const res = await this.deps.local('/v1/models', { signal: AbortSignal.timeout(10_000) });
    const base = { name: this.deps.name(), version: this.deps.version };
    if (res.status === 423) {
      await res.body?.cancel().catch(() => undefined);
      return { ...base, locked: true, models: [] };
    }
    const b = (await res.json().catch(() => null)) as { data?: unknown } | null;
    const models = (Array.isArray(b?.data) ? b.data : []).slice(0, 20).flatMap(m => {
      const x = m as { id?: unknown; kind?: unknown } | null;
      return typeof x?.id === 'string' ? [{ id: x.id.slice(0, 200), kind: x.kind === 'image' ? 'image' : 'chat' }] : [];
    });
    return { ...base, locked: false, models };
  }

  /** A chat answered by a model loaded here, through this TOMLIN's own /v1 door, sent on in pieces as it comes. */
  private async chat(link: RemoteLink, id: string, body: Record<string, unknown>, session: string): Promise<void> {
    const ask = cleanChatAsk(body);
    let n = 0;
    const end = async (ok: boolean, event: string, data: unknown) => {
      this.noted('chat', ok);
      await this.send(link, id, n++, event, data, true);
    };
    if ('error' in ask) return end(false, 'error', { message: ask.error });
    if (this.chats.size >= REMOTE_CHATS_MOST) return end(false, 'error', { message: 'The home PC is answering two remote chats already. Try again when one ends.' });
    const mine = { ac: new AbortController(), stopped: false, session };
    this.chats.set(id, mine);
    try {
      const res = await this.deps.local('/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...ask, stream: true }), signal: mine.ac.signal });
      if (!res.ok || !res.body) {
        const b = (await res.json().catch(() => null)) as { error?: { message?: unknown } | string; locked?: unknown } | null;
        const said = typeof b?.error === 'string' ? b.error : typeof b?.error?.message === 'string' ? b.error.message : '';
        return await end(false, 'error', {
          message: res.status === 423 ? 'TOMLIN is locked on the home PC. Open it there with its PIN first.'
            : res.status === 409 ? 'No model is loaded on the home PC. Connect one in TOMLIN there first: nothing loads by itself.'
            : said.slice(0, 300) || `The home PC's model did not answer (${res.status}).`,
        });
      }
      const dec = new TextDecoder();
      let buf = '';
      let pending = '';
      // The first piece goes at once, so the person sees the answer has started.
      let last = 0;
      const flush = async () => {
        while (pending) {
          const text = pending.slice(0, TEXT_MOST);
          pending = pending.slice(TEXT_MOST);
          last = Date.now();
          // TOMLIN OS has stopped taking the answer (the link went, or it is unreachable): the model is stopped too.
          if (!(await this.send(link, id, n++, 'text', { text }, false))) mine.ac.abort();
        }
      };
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buf += dec.decode(chunk, { stream: true });
        let cut: number;
        while ((cut = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, cut).trim();
          buf = buf.slice(cut + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') continue;
          try {
            const piece = (JSON.parse(data) as { choices?: { delta?: { content?: unknown } }[] }).choices?.[0]?.delta?.content;
            if (typeof piece === 'string') pending += piece;
          } catch {
            // A line that is not JSON says nothing.
          }
        }
        // A line that never ends would grow for ever: it is not an answer.
        if (buf.length > 1 << 20) buf = '';
        if (pending && (Date.now() - last >= TEXT_EVERY_MS || pending.length >= TEXT_MOST)) await flush();
      }
      await flush();
      await end(true, 'end', {});
    } catch (e) {
      if (mine.ac.signal.aborted) await end(mine.stopped, 'end', { stopped: true }).catch(() => undefined);
      else {
        this.deps.fault?.('remote chat', e);
        await end(false, 'error', { message: 'The home PC\'s model stopped answering part way through.' }).catch(() => undefined);
      }
    } finally {
      this.chats.delete(id);
    }
  }
}

/** This PC's name for TOMLIN OS: the name it has on the home network, else "Home PC". */
export const remoteNameOf = (...names: (string | undefined)[]): string => names.map(cleanRemoteName).find(n => n && n !== 'Worker PC') ?? 'Home PC';
