// The phone's side of TOMLIN's remote door (src/remotedoor.ts, PLAN-TAILSCALE.md phases 3 and 4). Every ask is a POST
// of a JSON object to <address>/remote/<door>; the answer is JSON, or for chat one JSON object per line as it comes.
// Nothing here imports React Native: the app hands in a transport built on XMLHttpRequest (src/xhr.ts, the only way
// React Native can read a reply while it streams), and the tests hand in one built on fetch, so this file runs under
// plain Node too. Only erasable TypeScript, so Node can run it as it is.

/** The door shuts an opened app after this long with nothing asked; the phone locks itself at the same time. */
export const IDLE_MS = 15 * 60_000;
/** A line of the chat stream longer than this is junk, not an answer (the door's own model reader cuts at the same size). */
export const LINE_MOST = 1 << 20;
/** A typed message longer than this is refused by the door; the app says so before sending. */
export const MESSAGE_MOST = 100_000;

/** How an ask is sent: the app's XMLHttpRequest or the tests' fetch. */
export interface TransportAsk {
  url: string;
  body: string;
  /** Called with each new piece of the reply's text as it arrives (chat only). */
  onText?: (piece: string) => void;
  signal?: AbortSignal;
  /** Give up after this long with no answer at all (0 or missing: never, as for a chat that streams). */
  timeoutMs?: number;
}
export interface TransportReply {
  status: number;
  /** The whole reply's text. */
  text: string;
}
export type Transport = (ask: TransportAsk) => Promise<TransportReply>;

/**
 * Why an ask failed, in words that can be shown as they are. The door's own words (a wrong PIN with the tries left, the
 * pause) come through unchanged; the codes the app acts on:
 * - pin: type the PIN again (wrong PIN, or the session ended: idle, locked, the PIN changed at the home PC)
 * - paused: five wrong tries; allowed again only at the home PC
 * - nopin: the home PC has no PIN or password set for remote use
 * - address: what was typed is not an address the app can use
 * - network: the home PC could not be reached (Tailscale off on the phone or the PC, no signal, TOMLIN shut)
 * - notdoor: something answered, but not TOMLIN's remote door
 * - gone: that chat is not there any more
 * - busy: the chat is being answered already, or the home PC is answering two remote chats
 * - refused: the door turned the ask down (an empty or too long message)
 * - stopped: the person pressed Stop, or left the screen (or it was asked on a session since replaced by a new PIN)
 * - fault: the home PC had a fault
 */
export type DoorCode = 'pin' | 'paused' | 'nopin' | 'address' | 'network' | 'notdoor' | 'gone' | 'busy' | 'refused' | 'stopped' | 'fault';

export class DoorError extends Error {
  readonly code: DoorCode;
  /** The HTTP status, or 0 when nothing answered. */
  readonly status: number;
  constructor(message: string, code: DoorCode, status = 0) {
    super(message);
    this.name = 'DoorError';
    this.code = code;
    this.status = status;
  }
}

/**
 * The home PC's address as typed or scanned, cleaned to https://host[:port] (any path, query or trailing slash
 * dropped). It must be https: Tailscale gives a real certificate for the ts.net address. A bare host is taken as
 * https only when it is a ts.net name; anything else must be typed with https:// in front, so nothing is guessed.
 */
export function cleanAddress(typed: unknown): { address: string } | { error: string } {
  let text = typeof typed === 'string' ? typed.trim() : '';
  if (!text) return { error: 'Type the home PC\'s address, or scan the code TOMLIN shows.' };
  if (/^http:\/\//i.test(text)) return { error: 'The address must start with https://, not http://.' };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    const host = text.split(/[/?#]/)[0].replace(/:\d+$/, '').toLowerCase();
    if (!host.endsWith('.ts.net')) return { error: 'Type the whole address with https:// in front, as TOMLIN shows it.' };
    text = `https://${text}`;
  }
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return { error: 'That is not an address.' };
  }
  if (u.protocol !== 'https:') return { error: 'The address must start with https://.' };
  if (u.username || u.password) return { error: 'The address must not carry a name or password.' };
  if (!u.hostname) return { error: 'That address has no PC name in it.' };
  return { address: `https://${u.host.toLowerCase()}` };
}

/**
 * Cuts a stream of text into whole lines: a piece can end part way through a line, and the rest comes in the next
 * piece. Blank lines are skipped. A line longer than LINE_MOST is dropped whole, however the stream is cut: one that
 * came in one piece, and one that grew past it with no end, whose rest up to its newline is skipped (third audit UI12).
 */
export class LineSplitter {
  private buf = '';
  /** Part of a line already dropped as too long: the rest of it, up to its newline, is skipped too. */
  private skipping = false;
  /** Takes the next piece; gives the lines it finished. */
  push(piece: string): string[] {
    this.buf += piece;
    const out: string[] = [];
    let cut: number;
    while ((cut = this.buf.indexOf('\n')) >= 0) {
      const raw = this.buf.slice(0, cut);
      this.buf = this.buf.slice(cut + 1);
      if (this.skipping) {
        this.skipping = false;
        continue;
      }
      if (raw.length > LINE_MOST) continue;
      const line = raw.replace(/\r$/, '').trim();
      if (line) out.push(line);
    }
    if (this.buf.length > LINE_MOST) {
      this.buf = '';
      this.skipping = true;
    }
    return out;
  }
  /** The stream ended: gives the last line when it had no newline after it. */
  end(): string[] {
    const line = this.skipping ? '' : this.buf.trim();
    this.buf = '';
    this.skipping = false;
    return line ? [line] : [];
  }
}

/**
 * The opened app's session, held in memory only (never on disk). It counts as idle once nothing has been asked for
 * IDLE_MS, as the door does; a clock that went backwards counts as idle too, so a changed clock never keeps it open.
 */
export class SessionHolder {
  private session = '';
  private lastAt = 0;
  private now: () => number;
  constructor(now: () => number = Date.now) {
    this.now = now;
  }
  set(session: string): void {
    this.session = session;
    this.lastAt = this.now();
  }
  clear(): void {
    this.session = '';
    this.lastAt = 0;
  }
  /** Something was asked: the idle clock starts again. */
  touch(): void {
    if (this.session) this.lastAt = this.now();
  }
  idle(): boolean {
    if (!this.session) return true;
    const gone = this.now() - this.lastAt;
    return gone < 0 || gone >= IDLE_MS;
  }
  /** The session, or '' when there is none or it went idle (and is dropped). */
  current(): string {
    if (this.session && this.idle()) this.clear();
    return this.session;
  }
}

export type Guard = 'pin' | 'password' | 'none';
export interface Hello { name: string; version: string; doors: string[]; guard: Guard }
export interface Status { name: string; version: string; locked: boolean; models: { id: string; kind: 'chat' | 'image' }[] }
export interface ChatSummary { id: string; title: string; updated: string; messages: number; preview: string }
export interface Line { role: 'user' | 'assistant'; content: string; at: string; stopped?: boolean; failed?: boolean; picture?: boolean }
export interface OpenChat { chat: { id: string; title: string; updated: string; messages: number }; lines: Line[] }
export type ChatEvent =
  | { event: 'start'; id: string; chat: string }
  | { event: 'text'; text: string }
  | { event: 'end'; stopped?: boolean }
  | { event: 'error'; message: string };
export interface ChatEnd {
  /** The chat the message went into (a new one when none was named). */
  chat: string;
  /** All the answer's text that came. */
  text: string;
  stopped: boolean;
  /** The home PC's words when the model failed (the line is kept in the chat, marked failed). */
  error: string;
}

const NET_WORDS = 'The home PC did not answer. Check that Tailscale is on, on this phone and on the PC, and that TOMLIN is running there.';
const ASK_MS = 20_000;

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** A reply that is not 200 (or not JSON) as a DoorError, with the door's own words when it gave some. */
function errorOf(status: number, text: string): DoorError {
  let b: Record<string, unknown> = {};
  try {
    const v = JSON.parse(text) as unknown;
    if (isObject(v)) b = v;
  } catch {
    // Not JSON: not the door's own answer.
  }
  const said = typeof b.error === 'string' ? b.error.replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  if (status === 401 && (b.code === 'pin' || b.code === 'paused' || b.code === 'nopin')) return new DoorError(said || 'Type the PIN again.', b.code, status);
  if (!said) return new DoorError(`Something answered at that address, but not TOMLIN's remote door (${status}). Check the address, and that the Tailscale tab is on in TOMLIN.`, 'notdoor', status);
  if (status === 404) return new DoorError(said, 'gone', status);
  if (status === 409 || status === 429) return new DoorError(said, 'busy', status);
  if (status >= 500) return new DoorError(said, 'fault', status);
  return new DoorError(said, 'refused', status);
}

/** The remote door of one home PC. */
export class DoorClient {
  readonly address: string;
  readonly session: SessionHolder;
  private send: Transport;

  /** The address must already be clean (cleanAddress); the tests give an http://127.0.0.1 one. */
  constructor(address: string, transport: Transport, session = new SessionHolder()) {
    this.address = address.replace(/\/+$/, '');
    this.send = transport;
    this.session = session;
  }

  private async post(door: string, body: Record<string, unknown>, extra: { onText?: (p: string) => void; signal?: AbortSignal } = {}): Promise<TransportReply> {
    try {
      return await this.send({ url: `${this.address}/remote/${door}`, body: JSON.stringify(body), timeoutMs: extra.onText ? 0 : ASK_MS, ...extra });
    } catch (e) {
      // Only the caller's own signal means Stop; a transport that gave up waiting is the network.
      if (extra.signal?.aborted) throw new DoorError('Stopped.', 'stopped');
      throw new DoorError(NET_WORDS, 'network');
    }
  }

  /** A door that needs the opened app: refused here when the session went idle, and dropped when the door says it ended. */
  private async withSession(door: string, body: Record<string, unknown> = {}, extra: { onText?: (p: string) => void; signal?: AbortSignal } = {}): Promise<TransportReply> {
    const session = this.session.current();
    if (!session) throw new DoorError('Type the PIN to open the home PC again.', 'pin', 401);
    this.session.touch();
    const r = await this.post(door, { ...body, session }, extra);
    if (r.status === 401) {
      // A late answer to an old session (Lock, then the PIN typed again while this was on its way) leaves the new
      // session alone, and does not send the person back to the PIN (outside audit I5, 17 Dec 2026).
      const now = this.session.current();
      if (now && now !== session) throw new DoorError('That was asked before the home PC was opened again. Ask again.', 'stopped', 401);
      this.session.clear();
    }
    return r;
  }

  private static json<T>(r: TransportReply): T {
    if (r.status !== 200) throw errorOf(r.status, r.text);
    try {
      const v = JSON.parse(r.text) as unknown;
      if (isObject(v)) return v as T;
    } catch {
      // Falls through to the words below.
    }
    throw new DoorError('Something answered at that address, but not TOMLIN\'s remote door. Check the address.', 'notdoor', r.status);
  }

  /** Is TOMLIN's remote door there, and what does it ask for (a PIN, a password or nothing set)? */
  async hello(): Promise<Hello> {
    const h = DoorClient.json<Hello>(await this.post('hello', {}));
    if (!Array.isArray(h.doors) || !h.doors.includes('chat') || typeof h.name !== 'string') throw new DoorError('Something answered at that address, but not TOMLIN\'s remote door. Check the address.', 'notdoor', 200);
    return h;
  }

  /** Opens the home PC with the PIN or password; the session is kept in memory only. */
  async unlock(pin: string): Promise<void> {
    const u = DoorClient.json<{ session?: unknown }>(await this.post('unlock', { pin }));
    if (typeof u.session !== 'string' || !u.session) throw new DoorError('The home PC gave no answer the app understands.', 'notdoor', 200);
    this.session.set(u.session);
  }

  /** Closes the opened app here and at the home PC (a chat being answered ends with it). Never fails. */
  async lock(): Promise<void> {
    const session = this.session.current();
    this.session.clear();
    if (!session) return;
    await this.post('lock', { session }).catch(() => undefined);
  }

  async status(): Promise<Status> {
    return DoorClient.json<Status>(await this.withSession('status'));
  }

  async chats(): Promise<ChatSummary[]> {
    const b = DoorClient.json<{ chats?: unknown }>(await this.withSession('chats'));
    return Array.isArray(b.chats) ? b.chats as ChatSummary[] : [];
  }

  async open(chat: string): Promise<OpenChat> {
    const b = DoorClient.json<OpenChat>(await this.withSession('open', { chat }));
    return { chat: b.chat, lines: Array.isArray(b.lines) ? b.lines : [] };
  }

  /** Stops a chat being answered (the id from its start event). True when it was this app's and still running. */
  async stop(id: string): Promise<boolean> {
    const b = DoorClient.json<{ stopped?: unknown }>(await this.withSession('stop', { id }));
    return b.stopped === true;
  }

  /**
   * Sends a message into a chat (or a new chat when none is named) and hands each event to onEvent as it comes.
   * Gives how it ended. Errors before the answer starts (a gone chat, busy, a bad message) are thrown as DoorErrors;
   * a model that failed part way is not thrown: it ends with its words in `error`, as the home PC saved it.
   */
  async chat(ask: { chat?: string; message: string; model?: string }, onEvent: (e: ChatEvent) => void = () => {}, signal?: AbortSignal): Promise<ChatEnd> {
    const message = ask.message.trim();
    if (!message) throw new DoorError('Type a message first.', 'refused');
    if (message.length > MESSAGE_MOST) throw new DoorError('That message is too long.', 'refused');
    const end: ChatEnd = { chat: ask.chat ?? '', text: '', stopped: false, error: '' };
    let started = false;
    let ended = false;
    const lines = new LineSplitter();
    const take = (line: string) => {
      let v: unknown;
      try {
        v = JSON.parse(line);
      } catch {
        return;
      }
      if (!isObject(v) || typeof v.event !== 'string') return;
      const e = v as ChatEvent;
      if (e.event === 'start' && typeof e.chat === 'string') {
        started = true;
        end.chat = e.chat;
      }
      else if (e.event === 'text' && typeof e.text === 'string') end.text += e.text;
      else if (e.event === 'end') {
        ended = true;
        end.stopped = e.stopped === true;
      } else if (e.event === 'error') {
        ended = true;
        end.error = typeof e.message === 'string' ? e.message : 'The home PC\'s model did not answer.';
      } else return;
      onEvent(e);
    };
    const body: Record<string, unknown> = { message };
    if (ask.chat) body.chat = ask.chat;
    if (ask.model) body.model = ask.model;
    let r: TransportReply;
    try {
      r = await this.withSession('chat', body, { onText: piece => { for (const l of lines.push(piece)) take(l); }, signal });
    } catch (e) {
      // Left part way (Stop pressed with the stream cut, or the screen closed): what came is kept.
      if (e instanceof DoorError && e.code === 'stopped' && end.chat) {
        end.stopped = true;
        return end;
      }
      // The network dropped once the answer had started: the home PC took the message and keeps what came, so that is
      // given back as a cut-off answer, not thrown as "nothing was answered" (outside audit I20, 17 Dec 2026).
      if (e instanceof DoorError && e.code === 'network' && started) {
        end.error = 'The connection dropped part way. What came is kept in the chat on the home PC.';
        return end;
      }
      throw e;
    }
    if (r.status !== 200) throw errorOf(r.status, r.text);
    for (const l of lines.end()) take(l);
    // The stream was cut before its end line: the home PC went, or the network dropped.
    if (!ended) {
      if (signal?.aborted) end.stopped = true;
      // A new chat whose start never came: its id is not known here, so sending again would make a second chat. The
      // home PC may have it (it keeps the message before it answers): it is in Recent chats if so (third audit UI11).
      else if (!ask.chat && !end.chat) end.error = 'The reply could not be read: the connection dropped as it began. Your message may be in a new chat on the home PC: look in Recent chats before sending it again.';
      else end.error = 'The answer was cut off part way. What came is kept in the chat on the home PC.';
    }
    return end;
  }
}

/** A transport on fetch: for the tests (and anywhere fetch can stream a reply's body). */
export function fetchTransport(f: typeof fetch = fetch): Transport {
  return async ask => {
    const ac = new AbortController();
    const stopAll = () => ac.abort();
    ask.signal?.addEventListener('abort', stopAll);
    const timer = ask.timeoutMs ? setTimeout(stopAll, ask.timeoutMs) : null;
    try {
      const res = await f(ask.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: ask.body, signal: ac.signal });
      let text = '';
      if (res.body) {
        const dec = new TextDecoder();
        const reader = res.body.getReader();
        for (let x = await reader.read(); !x.done; x = await reader.read()) {
          const piece = dec.decode(x.value, { stream: true });
          text += piece;
          if (piece) ask.onText?.(piece);
        }
        const last = dec.decode();
        if (last) {
          text += last;
          ask.onText?.(last);
        }
      }
      return { status: res.status, text };
    } finally {
      if (timer) clearTimeout(timer);
      ask.signal?.removeEventListener('abort', stopAll);
    }
  };
}
