// The remote link to TOMLIN OS at work (docs/SPEC-2026-11-29-REMOTE-TOMLINOS-LINK.md): links with a code, asks TOMLIN
// OS for sealed requests, answers them, and says how it is going. Everything it reaches is handed in (the file it
// keeps, the way out to TOMLIN OS, this TOMLIN's own /v1 door), so it runs in the tests with none of the app started.
// The sealing and the code are in src/remotelink.ts; src/server/remote.ts joins this to the app.
import { randomBytes } from 'node:crypto';
import { readCapped } from './link.ts';
import {
  type RemoteLink, type RemoteState, REMOTE_VERSION, ANSWER_BOX_MOST, SeenRequests, type RemoteGuard, cleanChatAsk, cleanRemoteGuard, cleanRemoteSecret, cleanRemoteAddress, cleanRemoteCode, joinRemoteCodes, newRemoteCode, shownRemoteCode, cleanRemoteName, cleanRemoteState,
  plainRemoteWords, REMOTE_CODE_CHARS,
  codeKeys, homeAnswer, keysOfLink, openRequest, readAsk, remoteDoor, sealAnswerPart,
} from './remotelink.ts';
import { type GuardKeeper, type Refused, RemoteSessions, type Unlocked, newPin, unlockGuard } from './remoteguard.ts';

export { REMOTE_SESSION_IDLE_MS } from './remoteguard.ts';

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
  /** A PIN or password is kept (one for both tabs): the Tailscale tab's door needs one. */
  pinSet: boolean;
  /** This PC's code for linking (typed into TOMLIN OS), shown while switched on and not linked; null otherwise. */
  homeCode: { code: string; expires: string } | null;
  /** When TOMLIN OS last answered a poll. */
  lastOk: string | null;
  /** The newest requests answered: what was asked and whether it went well. Never what was said. */
  recent: { at: string; door: string; ok: boolean }[];
  /** While TOMLIN OS cannot be reached: what to look at, for the cause it failed with. Empty otherwise. */
  advice: string;
  /** The last Test connection, until the next one, a link made or a link removed. */
  check: RemoteCheck | null;
}

/** What Test connection found: whether TOMLIN OS answered, in plain words, and what to look at when it did not. */
export interface RemoteCheck {
  ok: boolean;
  said: string;
  advice: string;
  at: string;
}

/** A failure to reach TOMLIN OS that knows what to advise (a status, or a page that is not TOMLIN OS). */
class Trouble extends Error {
  advice: string;
  constructor(words: string, advice: string) {
    super(words);
    this.advice = advice;
  }
}

/** What to look at, for each way TOMLIN OS can fail to answer. */
const ADVICE = {
  time: 'Check this PC is on the internet. If TOMLIN OS opens in a browser here but slowly, its hosting is busy: this PC keeps trying by itself.',
  name: 'Check the address is spelt as you open TOMLIN OS in a browser, and that this PC is on the internet.',
  refused: 'Nothing is taking connections there. Check the address, and any port number in it, and that the hosting is running.',
  route: 'This PC could not get through. Check its internet connection, and any firewall or security program that may be blocking TOMLIN.',
  cert: 'Open the address in a browser on this PC. If the browser warns about the site, its certificate needs renewing (the hosting can do that). A wrong clock on this PC also causes this.',
  redirect: 'Type the address as the browser shows it once TOMLIN OS has opened, with or without www as it shows, starting https://.',
  wall: 'A sign-in or a protected folder is in front of TOMLIN OS. Its api folder must be open to the web: TOMLIN OS has its own sign-in.',
  door: 'Check it is the address you open TOMLIN OS at, not a page inside it, and that TOMLIN OS there is a version that can link to TOMLIN, with \'allow_remote\' => true in its config.php.',
  server: 'TOMLIN OS\'s server had a fault. Open TOMLIN OS in a browser: if it opens, wait a few minutes. The hosting\'s error log says more.',
  notOs: 'Something answered that is not TOMLIN OS, such as a parked domain or a hosting notice. Check the address, and that TOMLIN OS is installed there.',
  wait: 'TOMLIN OS asked this PC to wait (too many tries). This PC tries again by itself.',
  account: 'The TOMLIN OS account this link belongs to is switched off there. Ask whoever runs that TOMLIN OS to switch it on again: the link is kept, and this PC carries on by itself once it is.',
  other: 'Open the address in a browser on this PC. If TOMLIN OS opens there, press Test connection again.',
};

/** The advice for a failure thrown while asking TOMLIN OS. */
const adviceOf = (e: unknown): string => {
  if (e instanceof Trouble) return e.advice;
  const err = e as { name?: string; message?: string; cause?: { code?: string } };
  const code = err?.cause?.code ?? '';
  if (err?.name === 'TimeoutError' || code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'UND_ERR_HEADERS_TIMEOUT') return ADVICE.time;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return ADVICE.name;
  if (code === 'ECONNREFUSED') return ADVICE.refused;
  if (/^(ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENETDOWN|EPIPE|UND_ERR_SOCKET)$/.test(code)) return ADVICE.route;
  if (/CERT|SSL|TLS/i.test(code)) return ADVICE.cert;
  if (/redirect/i.test(err?.message ?? '')) return ADVICE.redirect;
  return ADVICE.other;
};

/** The failure for an answer that is not what TOMLIN OS says (a status of its own, or a host's page). */
const troubleOf = (status: number, body: Record<string, unknown>): Trouble => {
  const said = typeof body.error === 'string' ? plainRemoteWords(body.error) : '';
  const fromOs = said !== '';
  if (status === 429) return new Trouble('it asked this PC to wait', ADVICE.wait);
  // TOMLIN OS's own 403 with a time to wait: the account the link belongs to is switched off (its keys are kept). Its
  // 403 with no wait is allow_remote off, which the door's advice covers.
  if (status === 403 && fromOs && typeof body.next === 'number') return new Trouble(said, ADVICE.account);
  if (status >= 500) return new Trouble(said || `its server had a fault (${status})`, ADVICE.server);
  if ((status === 401 || status === 403) && !fromOs) return new Trouble(`a sign-in or protected folder answered (${status})`, ADVICE.wall);
  if (status === 404 && !fromOs) return new Trouble('there is no TOMLIN OS door at that address (404)', ADVICE.door);
  if (status === 200) return new Trouble('what answered at that address is not TOMLIN OS', ADVICE.notOs);
  return new Trouble(said || `it answered ${status}`, fromOs ? ADVICE.door : ADVICE.notOs);
};

/** The doors this TOMLIN answers (the spec's version 1). */
export const REMOTE_DOORS = ['hello', 'unlock', 'lock', 'status', 'chat', 'stop'] as const;
/** How long this PC's code for linking lasts. */
export const HOME_CODE_MS = 10 * 60_000;

/** Remote chats answered at once. */
export const REMOTE_CHATS_MOST = 2;
/** Requests answered at once (one whole poll's worth); more than this in hand are dropped. */
export const REMOTE_BUSY_MOST = 20;
/** Said to a request refused because that many are being answered already. */
export const REMOTE_BUSY_SAID = 'The home PC is busy with other requests. Try again in a moment.';
/** A piece of a chat answer is sent no more often than this, and no longer than this (it must fit an answer box). */
const TEXT_EVERY_MS = 400;
const TEXT_MOST = 8000;
const RECENT_MOST = 30;
/** Of those, at most this many are requests that did not fit, so junk never pushes what was really asked off the list. */
const RECENT_REFUSED_MOST = 5;
/** Said when data/remote-link.json was written by a newer TOMLIN: it is left as it is, keys and all. */
export const REMOTE_FOREIGN = 'This PC\'s remote link file was made by a newer version of TOMLIN, so this version leaves it as it is. Update TOMLIN to use the link.';

const wordsOf = (e: unknown): string => {
  const err = e as { name?: string; message?: string; cause?: { code?: string; message?: string } };
  if (err?.name === 'TimeoutError') return 'it did not answer in time';
  const code = err?.cause?.code ?? '';
  if (code === 'ENOTFOUND') return 'no site was found at that address';
  if (code === 'ECONNREFUSED') return 'nothing answered at that address';
  if (/CERT|SSL|TLS/i.test(code)) return 'its security certificate could not be checked';
  if (/redirect/i.test(err?.message ?? '')) return 'it sent this PC on to another address, which is not followed';
  return plainRemoteWords(err?.cause?.message ?? err?.message ?? String(e));
};

export class RemoteRunner {
  private deps: RemoteDeps;
  private state: RemoteState | null = null;
  private phase: RemotePhase = 'off';
  private trouble = '';
  private troubleAdvice = '';
  private check: RemoteCheck | null = null;
  /** Test connection waiting on the next poll's outcome. */
  private pollWaiters: ((ok: boolean) => void)[] = [];
  private testing = false;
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
  /** The apps opened through TOMLIN OS (a PIN was typed right). Never kept on disk. */
  private sessions = new RemoteSessions();
  /** Told when every opened app is shut (the PIN changed, or paused): the remote door shuts its own too. */
  private shutHooks: (() => void)[] = [];
  /** This PC's code for linking: in memory only, one use, 10 minutes. */
  private home: { code: string; expires: number } | null = null;
  /** The file is of a shape this version does not know (a newer TOMLIN wrote it): it is never written over. */
  private foreign = false;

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
    const version = (raw as { version?: unknown } | null)?.version;
    // A newer TOMLIN's file (put back from a backup, or this version installed over a newer one) is read as no link and
    // never written: its keys stay for the version that knows them.
    this.foreign = !!raw && typeof raw === 'object' && version !== undefined && version !== 1;
    if (this.foreign) this.note = REMOTE_FOREIGN;
    const state = cleanRemoteState(this.foreign ? {} : raw);
    if (this.foreign) state.on = false;
    this.state = state;
    // The requests that changed the file before TOMLIN last stopped: a copy of one handed out now is dropped.
    for (const x of state.seen) this.seen.take(x.id, x.at);
    // The file was held at the app's start and can be read now: asking carries on with nothing pressed.
    if (this.late) {
      this.late = false;
      this.kick();
    }
    // A first run makes this PC's id; it is kept so TOMLIN OS knows the PC again.
    if (!this.foreign && (raw as { id?: unknown } | null)?.id !== state.id) await this.keep(state);
    return state;
  }

  /** A change that opens something (on, a new link, a pause ended): written first, and held here only once it is. */
  private async save(next: RemoteState): Promise<void> {
    if (this.foreign) throw new RemoteSaid(REMOTE_FOREIGN);
    await this.deps.write(next);
    this.guardMoved(next);
    this.state = next;
    this.unsaved = false;
  }

  /**
   * A change that shuts something (off, a wrong try counted, a pause, the link removed): it holds here at once, whatever
   * the file says. A save that fails (the file held by another program, a full disk) is tried again until it is written.
   */
  private async keep(next: RemoteState): Promise<void> {
    if (this.foreign) throw new RemoteSaid(REMOTE_FOREIGN);
    this.guardMoved(next);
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

  /** The PIN or password changed, or went with the link: what the remote door opened with it is shut. */
  private guardMoved(next: RemoteState): void {
    const was = this.state;
    if (was && (was.guard !== next.guard || was.pin?.hash !== next.pin?.hash)) for (const f of this.shutHooks) f();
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

  /** Every opened app is shut, and the chats they were running end; the remote door shuts its own too. */
  private shut(): void {
    this.sessions.clear();
    for (const c of this.chats.values()) c.ac.abort();
    for (const f of this.shutHooks) f();
  }

  /** The guard's hold on the file, as src/remoteguard.ts uses it. */
  private get keeper(): GuardKeeper {
    return {
      load: () => this.load(),
      keep: next => this.keep(next),
      save: next => this.save(next),
      one: work => this.one(work),
      shutAll: () => this.shut(),
      fault: (where, error) => this.deps.fault?.(where, error),
    };
  }

  // ---- The guard, shared with the remote door (src/remotedoor.ts): one PIN, one count of wrong tries ----

  /** The PIN typed at the remote door: right opens an app in the door's own `sessions`. */
  unlockDoor(sessions: RemoteSessions, typed: unknown): Promise<Unlocked | Refused> {
    return unlockGuard(this.keeper, sessions, typed, { noneOpens: false });
  }

  /** What opening asks for now: a PIN, a password, or (for the TOMLIN OS link only) neither. */
  async guardNow(): Promise<RemoteGuard> {
    return (await this.load()).guard;
  }

  /** `f` is called whenever every opened app is shut (the PIN changed, or five wrong tries). */
  onShut(f: () => void): void {
    this.shutHooks.push(f);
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
    const advice = phase === 'trouble' ? this.troubleAdvice : '';
    return {
      on: s.on, phase, said, note: this.note, guard: s.guard, pinLocked: s.pinLocked, pinSet: !!s.pin,
      homeCode: s.on && !s.link ? (h => ({ code: shownRemoteCode(h.code), expires: new Date(h.expires).toISOString() }))(this.homeCode()) : null, name: this.deps.name(), lastOk: this.lastOk, recent: this.recent,
      link: s.link ? { address: s.link.address, webName: s.link.webName, made: s.link.made } : null, advice, check: this.check,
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
          if (e instanceof RemoteSaid) throw e;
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
      // No code has 0, 1, O, I or L (they are easy to mix up): one typed with any of them is a typing slip, and nothing
      // is asked of TOMLIN OS with it.
      if (c && [...c].some(x => !REMOTE_CODE_CHARS.includes(x))) throw new RemoteSaid('That code has a 0, 1, O, I or L in it, and no code does. Check it against the one TOMLIN OS shows (it has letters like Q and digits like 2 to 9).');
      if (!c) throw new RemoteSaid('The code from TOMLIN OS is 16 letters and digits. It shows it as XXXX-XXXX-XXXX-XXXX.');
      if (!this.home || Date.now() >= this.home.expires) throw new RemoteSaid('This PC\'s code has run out. A new one is shown: type it into TOMLIN OS, then link again.');
      const keys = await codeKeys(joinRemoteCodes(c, this.home.code));
      const asked = await this.call(a.address, 'pair-ask', { v: REMOTE_VERSION, pairId: keys.pairId }, 15_000).catch(e => {
        throw new RemoteSaid(`TOMLIN OS at ${a.address} could not be reached: ${wordsOf(e)}. ${adviceOf(e)}`);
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
      if (sent.status !== 200) throw new RemoteSaid(`TOMLIN OS did not take this PC's answer (${typeof sent.body.error === 'string' ? plainRemoteWords(sent.body.error) || sent.status : sent.status}). Start again with new codes.`);
      const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64url');
      const link: RemoteLink = { address: a.address, webName: ask.name, toHome: b64(made.keys.toHome), toWeb: b64(made.keys.toWeb), token: made.keys.token, made: new Date().toISOString() };
      await this.save({ ...s, link, guard: g, pin: p.secret === null ? null : await newPin(p.secret), pinFails: 0, pinLocked: false });
      this.sessions.clear();
      this.note = '';
      this.check = null;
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

  /**
   * Removes the link: TOMLIN OS is told (if it can be reached), and the keys are deleted either way. The PIN or password
   * stays: it is the Tailscale tab's too (one PIN for both), and so does a pause from wrong tries.
   */
  remove(): Promise<RemoteView> {
    return this.one(async () => {
      const s = await this.load();
      if (s.link) {
        const { address, token } = s.link;
        this.halt();
        // The keys go first, from here and from the file, so a slow TOMLIN OS (or TOMLIN closed while it is waited
        // for) never leaves the link in place, and nothing still being answered is sent.
        let unsaved = false;
        await this.keep({ ...s, link: null }).catch(e => {
          unsaved = true;
          this.deps.fault?.('remote link file', e);
        });
        this.note = 'The link was removed here.';
        this.check = null;
        await this.call(address, 'bye', { v: REMOTE_VERSION, token }, 8000).catch(() => undefined);
        if (unsaved && this.unsaved) throw new RemoteSaid('The link is removed, but that could not be saved yet. TOMLIN keeps trying. Until it is saved, closing TOMLIN would leave its keys in the file.');
      }
      return this.view();
    });
  }

  /**
   * Test connection. Linked: TOMLIN OS is asked at once (the next poll, not a request of its own), and how that went is
   * said. Not linked yet: `address` is asked whether TOMLIN OS answers there, with a pair id no code makes; nothing is
   * linked or kept. Either way, what failed comes with what to look at.
   */
  async test(address: unknown): Promise<RemoteView> {
    if (this.testing) throw new RemoteSaid('A test is running already.');
    this.testing = true;
    try {
      const s = await this.load();
      if (!s.on) throw new RemoteSaid('Switch "Allow remote connections" on first: while it is off, nothing is asked of TOMLIN OS.');
      const check = s.link ? await this.testLink() : await this.testAddress(address);
      this.check = { ...check, at: new Date().toISOString() };
      return await this.view();
    } finally {
      this.testing = false;
    }
  }

  private async testLink(): Promise<Omit<RemoteCheck, 'at'>> {
    const heard = new Promise<boolean | null>(done => {
      const t = setTimeout(() => {
        this.pollWaiters = this.pollWaiters.filter(w => w !== mine);
        done(null);
      }, 45 * this.second);
      t.unref?.();
      const mine = (ok: boolean) => {
        clearTimeout(t);
        done(ok);
      };
      this.pollWaiters.push(mine);
    });
    // Between polls it asks now; part way through one, that poll's outcome is the test's.
    if (this.phase === 'off' || this.phase === 'unlinked') this.kick();
    else this.wake?.();
    const ok = await heard;
    if (ok === null) return { ok: false, said: 'TOMLIN OS did not answer within 45 seconds.', advice: ADVICE.time };
    if (!ok && this.phase === 'off') return { ok: false, said: 'Remote connections were switched off, or the link was removed, during the test.', advice: '' };
    if (!ok) return { ok: false, said: `TOMLIN OS could not be reached: ${this.trouble}.`, advice: this.troubleAdvice };
    if (this.phase === 'waiting') return { ok: true, said: 'TOMLIN OS answered, but has not confirmed the link yet. Keep its window open until it says it is linked.', advice: '' };
    return { ok: true, said: 'TOMLIN OS answered. The link works.', advice: '' };
  }

  private async testAddress(address: unknown): Promise<Omit<RemoteCheck, 'at'>> {
    const a = cleanRemoteAddress(address);
    if ('error' in a) throw new RemoteSaid(a.error);
    // A pair id that no two codes make: TOMLIN OS answers it with its own 404, which proves its door is there.
    const pairId = randomBytes(16).toString('base64url').slice(0, 22);
    try {
      const r = await this.call(a.address, 'pair-ask', { v: REMOTE_VERSION, pairId }, 15_000, 64 << 10);
      const fromOs = typeof r.body.error === 'string';
      if ((r.status === 404 && fromOs) || (r.status === 200 && r.body.ask)) return { ok: true, said: `TOMLIN OS answered at ${a.address}. You can link.`, advice: '' };
      if (r.status === 429) return { ok: false, said: 'TOMLIN OS answered, but asks this network to wait: too many tries.', advice: 'Wait 10 minutes, then link.' };
      if (r.status === 400 && fromOs) return { ok: false, said: 'TOMLIN OS answered, but did not take this PC\'s question.', advice: 'One of the two apps may need an update: both must speak version 1 of the link.' };
      const t = troubleOf(r.status, r.body);
      return { ok: false, said: `TOMLIN OS could not be reached at ${a.address}: ${t.message}.`, advice: t.advice };
    } catch (e) {
      return { ok: false, said: `TOMLIN OS could not be reached at ${a.address}: ${wordsOf(e)}.`, advice: adviceOf(e) };
    }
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
    for (const done of this.pollWaiters.splice(0)) done(false);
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
            if (s.link?.token === link.token) await this.keep({ ...s, link: null }).catch(e => this.deps.fault?.('remote link file', e));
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
          throw troubleOf(r.status, r.body);
        } else {
          // A 200 that is not TOMLIN OS's answer (a parked domain's page, a host's notice) is not a connection.
          if (!Array.isArray(r.body.requests)) throw troubleOf(200, r.body);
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
              // Told so, not left waiting until the page gives up.
              if (opened.id) void this.send(link, opened.id, 0, 'error', { message: REMOTE_BUSY_SAID }, true).catch(() => undefined);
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
        this.trouble = e instanceof Trouble ? e.message : wordsOf(e);
        this.troubleAdvice = adviceOf(e);
        // 5, 10, 20, 40, then every 60 seconds.
        wait = Math.min(60, 5 * 2 ** Math.min(fails - 1, 4));
      }
      // A Test connection waiting on this poll hears how it went.
      for (const done of this.pollWaiters.splice(0)) done(this.phase === 'connected' || this.phase === 'waiting');
      await this.sleep(wait);
    }
  }

  // ---- Answering ----

  private noted(door: string, ok: boolean): void {
    const next = [{ at: new Date().toISOString(), door: door.replace(/[^\w-]/g, '').slice(0, 20) || '?', ok }, ...this.recent];
    // Requests that did not fit keep only their newest few lines, so a flood of junk shows, but never hides what was asked.
    let refused = 0;
    this.recent = next.filter(x => x.door !== 'refused' || ++refused <= RECENT_REFUSED_MOST).slice(0, RECENT_MOST);
  }

  /** One part of an answer, sealed and handed to TOMLIN OS (tried three times). False: it could not be handed over. */
  private async send(link: RemoteLink, id: string, n: number, event: string, data: unknown, done: boolean): Promise<boolean> {
    return (await this.sendPart(link, id, n, event, data, done)) === 'sent';
  }

  /**
   * As send, saying how it went: 'refused' is TOMLIN OS's own 400 (the part was not kept, so its number is free for
   * the next), 'lost' is anything else (it may have arrived, with only the reply lost).
   */
  private async sendPart(link: RemoteLink, id: string, n: number, event: string, data: unknown, done: boolean): Promise<'sent' | 'refused' | 'lost'> {
    // Switched off, or the link removed, while this was being answered: nothing more goes out.
    if (!this.live(link)) return 'lost';
    const box = await sealAnswerPart(keysOfLink(link), id, n, event, data);
    if (box.length > ANSWER_BOX_MOST) throw new Error('an answer part was too large to send');
    for (let i = 0; i < 3; i++) {
      if (!this.live(link)) return 'lost';
      const r = await this.call(link.address, 'answer', { v: REMOTE_VERSION, token: link.token, id, n, box, done }, 20_000).catch(() => null);
      if (r?.status === 200) return 'sent';
      // The link has gone, or the part does not fit: asking again changes nothing.
      if (r?.status === 400) return 'refused';
      if (r?.status === 401) return 'lost';
      await this.sleep(1 + i);
    }
    return 'lost';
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
        const u = await this.unlock(r.body.pin, r.id);
        return 'session' in u ? await result(u) : await fail(u.error, u.code);
      }
      // Every other door is for an opened app only: the PIN typed right, and something asked in the last 15 minutes.
      const session = typeof r.body.session === 'string' ? r.body.session : '';
      if (!this.sessions.touch(session)) return await fail('Open the home PC first.', 'pin');
      if (r.door === 'lock') {
        this.sessions.close(session);
        // The app is closed: a chat it was running ends with it.
        for (const c of this.chats.values()) {
          if (c.session !== session) continue;
          c.stopped = true;
          c.ac.abort();
        }
        return await result({ locked: true });
      }
      if (r.door === 'status') return await result(await homeStatus(this.deps));
      if (r.door === 'stop') {
        // Only a chat this opened app asked for (as the remote door's own Stop).
        const found = this.chats.get(typeof r.body.id === 'string' ? r.body.id : '');
        const chat = found && found.session === session ? found : null;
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

  /** The PIN checked here, on the home PC (src/remoteguard.ts): right opens the app; five wrong in a row pauses remote use. */
  private unlock(typed: unknown, id: string): Promise<Unlocked | Refused> {
    return unlockGuard(this.keeper, this.sessions, typed, { id, noneOpens: true });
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
          // TOMLIN OS has stopped taking the answer (the link went, or it is unreachable): the model is stopped too. A
          // part it refused was not kept: the part that ends the answer takes its number, or the browser (which shows
          // parts only in order) would wait for it and never see the end.
          const how = await this.sendPart(link, id, n++, 'text', { text }, false);
          if (how === 'refused') n--;
          if (how !== 'sent') {
            pending = '';
            mine.ac.abort();
          }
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

/** The home PC's name, version, whether TOMLIN is locked there, and the models loaded: the status door, for both ways in. */
export async function homeStatus(deps: Pick<RemoteDeps, 'local' | 'name' | 'version'>): Promise<{ name: string; version: string; locked: boolean; models: { id: string; kind: string }[] }> {
  const res = await deps.local('/v1/models', { signal: AbortSignal.timeout(10_000) });
  const base = { name: deps.name(), version: deps.version };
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
