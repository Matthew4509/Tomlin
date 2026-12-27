// The remote door (PLAN-TAILSCALE.md, phase 1): a second port, 127.0.0.1:8743, open only while the Tailscale tab is
// switched on. Tailscale Serve passes the person's private ts.net address to it, so everything that arrives here is
// remote by definition: no header is trusted to tell local from remote. Only eight doors answer, all POST with JSON:
// hello and unlock with no session; lock, status, chat, stop, chats and open with one. The PIN, its five tries and the
// pause are the TOMLIN OS link's own (src/remoteguard.ts, one PIN for both). Everything it reaches is handed in, so it
// runs in the tests with none of the app started; src/server/remote.ts joins it to the app.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import type { Socket } from 'node:net';
import { cleanChatAsk, cleanRemoteName, type RemoteGuard } from './remotelink.ts';
import { RemoteSessions, type Refused, type Unlocked } from './remoteguard.ts';
import { REMOTE_CHATS_MOST, homeStatus } from './remoterun.ts';
import type { ChatInfo } from './chats.ts';
import type { ChatLine } from './store.ts';

/** 8740 is this PC's own TOMLIN, 8741 the cluster link, 8742 taken too. */
export const REMOTE_DOOR_PORT = 8743;
/** The only doors that answer here. */
export const DOOR_DOORS = ['hello', 'unlock', 'lock', 'status', 'chat', 'stop', 'chats', 'open'] as const;
type Door = (typeof DOOR_DOORS)[number];
/** The most a request's body can be. */
const BODY_MOST = 256 << 10;
/** The most a message from the phone can be. */
export const DOOR_MESSAGE_MOST = 100_000;
/** Recent chats lists this many; open gives a chat's newest this many lines. */
export const DOOR_CHATS_MOST = 30;
export const DOOR_LINES_MOST = 200;
/** Only chats with TOMLIN itself: a hire's chat keeps its own person, and a linked PC's hire lives on that PC. */
const PHONE_WHO = 'manager';

export interface DoorDeps {
  /** The shared guard (src/remoterun.ts RemoteRunner). */
  guard: {
    unlockDoor(sessions: RemoteSessions, typed: unknown): Promise<Unlocked | Refused>;
    guardNow(): Promise<RemoteGuard>;
    onShut(f: () => void): void;
  };
  /** The chat store: the list, one chat, a new one, its lines, and changing its lines in one turn. */
  chats: {
    list(): Promise<ChatInfo[]>;
    get(id: unknown): Promise<ChatInfo | null>;
    create(who: string): Promise<ChatInfo>;
    lines(id: string): Promise<ChatLine[]>;
    change(id: string, f: (lines: ChatLine[]) => ChatLine[] | undefined): Promise<unknown>;
  };
  /** This TOMLIN's own door (http://127.0.0.1:<port><path>), as any program on this PC uses it. */
  local(path: string, init?: RequestInit): Promise<Response>;
  name(): string;
  version: string;
  fault?(where: string, error: unknown): void;
}

export interface DoorView {
  /** Listening on the port now. */
  open: boolean;
  port: number;
  /** Why it could not open (the port taken), until it opens. */
  error: string;
  /** Who last opened it, as Tailscale named them (shown only: never used to let anyone in). */
  lastWho: string;
  lastAt: string | null;
}

const HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };

function send(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return void res.end();
  res.writeHead(status, HEADERS);
  res.end(JSON.stringify(body));
}

/** The body, read up to BODY_MOST; null when it is larger. */
function readBody(req: IncomingMessage): Promise<string | null> {
  return new Promise((done, fail) => {
    const parts: Buffer[] = [];
    let size = 0;
    req.on('data', (b: Buffer) => {
      size += b.length;
      if (size > BODY_MOST) {
        req.removeAllListeners('data');
        req.resume();
        return done(null);
      }
      parts.push(b);
    });
    req.on('end', () => done(Buffer.concat(parts).toString('utf8')));
    req.on('error', fail);
  });
}

/** The chat's lines a model is sent: text only, nothing refused or failed, the newest that fit the chat door's limits. */
export function historyOf(lines: ChatLine[], message: string): { role: 'user' | 'assistant'; content: string }[] {
  const out = lines.filter(l => !l.refused && !l.failed && typeof l.content === 'string' && l.content.trim() && !l.picture && !l.clip).map(l => ({ role: l.role, content: l.content }));
  out.push({ role: 'user', content: message });
  let total = out.reduce((n, m) => n + m.content.length, 0);
  while (out.length > 1 && (out.length > 200 || total > 200_000)) total -= out.shift()!.content.length;
  // A model is never handed an answer with no question before it.
  while (out.length > 1 && out[0].role === 'assistant') out.shift();
  return out;
}

export class RemoteDoor {
  private deps: DoorDeps;
  private sessions = new RemoteSessions();
  private server: Server | null = null;
  private sockets = new Set<Socket>();
  private port = REMOTE_DOOR_PORT;
  private error = '';
  private lastWho = '';
  private lastAt: string | null = null;
  /** The chats being answered here, by the id given at their start. */
  private runs = new Map<string, { ac: AbortController; stopped: boolean; session: string; chat: string }>();

  constructor(deps: DoorDeps) {
    this.deps = deps;
    // The PIN changed, or five wrong tries (here or through TOMLIN OS): every app opened here is shut too.
    deps.guard.onShut(() => this.shutAll());
  }

  view(): DoorView {
    return { open: !!this.server?.listening, port: this.port, error: this.error, lastWho: this.lastWho, lastAt: this.lastAt };
  }

  /** Opens the door on 127.0.0.1 (only: never another address). Gives the port it listens on (the tests ask for 0). */
  async open(port = REMOTE_DOOR_PORT): Promise<number> {
    if (this.server?.listening) return this.port;
    const server = createServer((req, res) => void this.take(req, res).catch(e => {
      this.deps.fault?.('remote door', e);
      send(res, 500, { error: 'Something went wrong on the home PC. The details are in its log.' });
    }));
    server.headersTimeout = 10_000;
    server.requestTimeout = 30_000;
    server.on('connection', s => {
      this.sockets.add(s);
      s.on('close', () => this.sockets.delete(s));
    });
    try {
      await new Promise<void>((ok, no) => {
        server.once('error', no);
        server.listen(port, '127.0.0.1', () => ok());
      });
    } catch (e) {
      const code = (e as { code?: string }).code;
      this.error = code === 'EADDRINUSE' ? `Another program is using port ${port}, so the remote door cannot open.` : 'The remote door could not open. The details are in the log.';
      if (code !== 'EADDRINUSE') this.deps.fault?.('remote door', e);
      throw e;
    }
    this.server = server;
    this.error = '';
    this.port = (server.address() as { port: number }).port;
    return this.port;
  }

  /** Shuts the door: every opened app, every chat being answered and every connection end now. */
  async close(): Promise<void> {
    this.shutAll();
    const server = this.server;
    this.server = null;
    if (!server) return;
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
    await new Promise<void>(done => server.close(() => done()));
  }

  shutAll(): void {
    this.sessions.clear();
    for (const r of this.runs.values()) r.ac.abort();
  }

  private async take(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const door = /^\/remote\/([a-z]+)$/.exec((req.url ?? '').split('?')[0])?.[1] as Door | undefined;
    if (!door || !DOOR_DOORS.includes(door)) return send(res, 404, { error: 'There is nothing here.' });
    if (req.method !== 'POST') return send(res, 405, { error: 'Ask with POST.' });
    // A web page in a browser always says where it is from: nothing a browser sends is answered (no page on this PC,
    // or one that has taken over a name, can use the door).
    if (req.headers.origin !== undefined) return send(res, 403, { error: 'Not from a web page.' });
    if (!/^application\/json\b/i.test(req.headers['content-type'] ?? '')) return send(res, 415, { error: 'Send JSON.' });
    const text = await readBody(req);
    if (text === null) return send(res, 413, { error: 'That is too large.' });
    let b: Record<string, unknown>;
    try {
      const v = JSON.parse(text) as unknown;
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
      b = v as Record<string, unknown>;
    } catch {
      return send(res, 400, { error: 'That is not JSON.' });
    }

    if (door === 'hello') return send(res, 200, { name: this.deps.name(), version: this.deps.version, doors: DOOR_DOORS, guard: await this.deps.guard.guardNow() });
    if (door === 'unlock') {
      const u = await this.deps.guard.unlockDoor(this.sessions, b.pin);
      if ('error' in u) return send(res, 401, u);
      // Shown only (who opened it last), never used to let anyone in.
      const who = req.headers['tailscale-user-login'];
      this.lastWho = cleanRemoteName(Array.isArray(who) ? who[0] : who);
      this.lastAt = new Date().toISOString();
      return send(res, 200, u);
    }
    // Every other door is for an opened app only: the PIN typed right, and something asked in the last 15 minutes.
    const session = typeof b.session === 'string' ? b.session : '';
    if (!this.sessions.touch(session)) return send(res, 401, { error: 'Open the home PC first.', code: 'pin' });
    if (door === 'lock') {
      this.sessions.close(session);
      // The app is closed: a chat it was running ends with it.
      for (const r of this.runs.values()) {
        if (r.session !== session) continue;
        r.stopped = true;
        r.ac.abort();
      }
      return send(res, 200, { locked: true });
    }
    if (door === 'status') return send(res, 200, await homeStatus(this.deps));
    if (door === 'stop') {
      const run = this.runs.get(typeof b.id === 'string' ? b.id : '');
      const mine = run && run.session === session ? run : null;
      if (mine) {
        mine.stopped = true;
        mine.ac.abort();
      }
      return send(res, 200, { stopped: !!mine });
    }
    if (door === 'chats') {
      const list = (await this.deps.chats.list()).filter(c => c.who === PHONE_WHO).slice(0, DOOR_CHATS_MOST);
      return send(res, 200, { chats: list.map(c => ({ id: c.id, title: c.title, updated: c.updated, messages: c.messages, preview: c.preview ?? '' })) });
    }
    if (door === 'open') {
      const c = await this.phoneChat(b.chat);
      if (!c) return send(res, 404, { error: 'That chat is not there any more.' });
      const lines = (await this.deps.chats.lines(c.id)).slice(-DOOR_LINES_MOST);
      return send(res, 200, {
        chat: { id: c.id, title: c.title, updated: c.updated, messages: c.messages },
        lines: lines.map(l => ({ role: l.role, content: l.content, at: l.at, ...(l.stopped ? { stopped: true } : {}), ...(l.failed ? { failed: true } : {}), ...(l.picture ? { picture: true } : {}) })),
      });
    }
    return this.chat(req, res, b, session);
  }

  /** One of TOMLIN's own chats (with TOMLIN itself), or null: a hire's chat, a made-up id or a deleted chat is none. */
  private async phoneChat(id: unknown): Promise<ChatInfo | null> {
    const c = typeof id === 'string' && /^[a-f0-9]{12}$/.test(id) ? await this.deps.chats.get(id) : null;
    return c && c.who === PHONE_WHO ? c : null;
  }

  /**
   * A message from the phone, answered by a model loaded here through this TOMLIN's own /v1 door and saved in the chat
   * like any other: into the chat named ({chat}), or a new chat with TOMLIN. Sent back as it comes, one JSON line each:
   * {event: 'start', id, chat}, then {event: 'text', text} pieces, then {event: 'end'} or {event: 'error', message}.
   */
  private async chat(req: IncomingMessage, res: ServerResponse, b: Record<string, unknown>, session: string): Promise<void> {
    const message = typeof b.message === 'string' ? b.message.normalize('NFC').trim() : '';
    if (!message) return send(res, 400, { error: 'Type a message first.' });
    if (message.length > DOOR_MESSAGE_MOST) return send(res, 400, { error: 'That message is too long.' });
    let chat: ChatInfo | null;
    if (b.chat === undefined || b.chat === null || b.chat === '') chat = null;
    else if (!(chat = await this.phoneChat(b.chat))) return send(res, 404, { error: 'That chat is not there any more.' });
    if (chat && [...this.runs.values()].some(r => r.chat === chat!.id)) return send(res, 409, { error: 'That chat is being answered already. Wait for it, or press Stop.' });
    if (this.runs.size >= REMOTE_CHATS_MOST) return send(res, 429, { error: 'The home PC is answering two remote chats already. Try again when one ends.' });
    // The place is taken before anything else is waited for, so two sends at once cannot both pass the checks above
    // (outside audit I17, 17 Dec 2026): one answer at a time in a chat, and two remote chats at most.
    const id = randomBytes(9).toString('base64url');
    const mine = { ac: new AbortController(), stopped: false, session, chat: chat?.id ?? '' };
    this.runs.set(id, mine);
    try {
      const ask = cleanChatAsk({ ...b, messages: historyOf(chat ? await this.deps.chats.lines(chat.id) : [], message) });
      if ('error' in ask) return send(res, 400, { error: ask.error });
      chat ??= await this.deps.chats.create(PHONE_WHO);
      mine.chat = chat.id;
      const chatId = chat.id;
      const asked: ChatLine = { role: 'user', content: message, at: new Date().toISOString() };
      await this.deps.chats.change(chatId, lines => [...lines, asked]);
      res.writeHead(200, { ...HEADERS, 'content-type': 'application/x-ndjson; charset=utf-8' });
      const line = (x: unknown) => res.write(`${JSON.stringify(x)}\n`);
      // The phone went (the app closed, the network dropped): the model stops too.
      res.on('close', () => {
        if (!res.writableFinished) mine.ac.abort();
      });
      // It may have gone while the chat was read and written above, before the listener was there.
      if (res.destroyed || res.socket?.destroyed) mine.ac.abort();
      line({ event: 'start', id, chat: chatId });
      let answer = '';
      let fault = '';
      try {
        const r = await this.deps.local('/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...ask, stream: true }), signal: mine.ac.signal });
        if (!r.ok || !r.body) {
          const e = (await r.json().catch(() => null)) as { error?: { message?: unknown } | string } | null;
          const said = typeof e?.error === 'string' ? e.error : typeof e?.error?.message === 'string' ? e.error.message : '';
          fault = r.status === 423 ? 'TOMLIN is locked on the home PC. Open it there with its PIN first.'
            : r.status === 409 ? 'No model is loaded on the home PC. Connect one in TOMLIN there first: nothing loads by itself.'
            : said.slice(0, 300) || `The home PC's model did not answer (${r.status}).`;
        } else {
          const dec = new TextDecoder();
          let buf = '';
          for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
            buf += dec.decode(chunk, { stream: true });
            let cut: number;
            let piece = '';
            while ((cut = buf.indexOf('\n')) >= 0) {
              const l = buf.slice(0, cut).trim();
              buf = buf.slice(cut + 1);
              if (!l.startsWith('data:') || l.slice(5).trim() === '[DONE]') continue;
              try {
                const p = (JSON.parse(l.slice(5).trim()) as { choices?: { delta?: { content?: unknown } }[] }).choices?.[0]?.delta?.content;
                if (typeof p === 'string') piece += p;
              } catch {
                // A line that is not JSON says nothing.
              }
            }
            // A line that never ends would grow for ever: it is not an answer.
            if (buf.length > 1 << 20) buf = '';
            if (piece) {
              answer += piece;
              line({ event: 'text', text: piece });
            }
          }
        }
      } catch (e) {
        if (!mine.ac.signal.aborted) {
          this.deps.fault?.('remote door chat', e);
          fault = 'The home PC\'s model stopped answering part way through.';
        }
      }
      const stopped = mine.ac.signal.aborted;
      // Saved like any answer: what came, marked stopped when it was (or when the model failed part way, outside audit
      // I19, 17 Dec 2026); a fault with nothing written is kept on screen.
      const at = new Date().toISOString();
      const said: ChatLine | null = answer ? { role: 'assistant', content: answer, at, ...(stopped || fault ? { stopped: true } : {}) }
        : fault ? { role: 'assistant', content: fault, at, failed: true } : null;
      // The chat was cleared (or deleted) on the PC while this was answered: the message is gone from it, so the answer
      // is not written into it either (outside audit I18, 17 Dec 2026).
      let kept = true;
      if (said) {
        await this.deps.chats.change(chatId, lines => {
          kept = lines.some(l => l.role === 'user' && l.at === asked.at && l.content === asked.content);
          return kept ? [...lines, said] : undefined;
        });
      }
      if (!kept) line({ event: 'error', message: 'This chat was emptied (or deleted) on the home PC while the answer was being written, so the answer was not kept.' });
      else if (fault) line({ event: 'error', message: fault });
      else line({ event: 'end', ...(stopped ? { stopped: true } : {}) });
      res.end();
    } finally {
      this.runs.delete(id);
    }
  }
}
