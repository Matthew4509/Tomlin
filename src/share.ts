// Remote workers: another PC running TOMLIN can lend its connected chat model to this one's jobs.
// The worker side is OFF until its owner turns it on. When on, it listens on the home network for three things only:
// pair (with this PC's setup code, and a 6-digit PIN only if its owner asks for one), whoami (only that this is Smart
// Manager, its name and whether a PIN is asked: so a PC can find it on the home network), hello (what model is loaded, the models its owner lets
// linked PCs use, and the staff it lends), run (one prompt or a chat in, text out; a chat with one of its hires; or a chat on one of those models,
// loaded first when it is not), switch (one of its hires to another of the models it gave them), draw (a prompt and a
// style in, one picture out, on the picture model its owner connected), back (start again after someone at the PC
// pressed "I need to use the pc"). Since F7 every message after pair is sealed (src/link.ts). It never reads or writes the manager's files:
// the manager sends the brief and file text, the worker sends text or a picture back. Since 2.0.32 its owner may also
// let linked PCs copy its shared models, send it models, or keep restore points on it (src/carry.ts): off until ticked. Only private (LAN) addresses are answered,
// wrong PINs are limited, and the worker keeps only a hash of each paired manager's token.
// The plain functions are tested in test/share.test.ts.
import type { Allow } from './carry.ts';
import type { GuestPass, PassAsk, RenewLength } from './guestpass.ts';
import type { Intro, PeerTable } from './peerlink.ts';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';

/** True for this PC and the home network: 127/8, 10/8, 172.16/12, 192.168/16, 169.254/16, ::1, fc00::/7, fe80::/10. */
export function isPrivateAddress(raw: string | undefined): boolean {
  if (!raw) return false;
  const ip = raw.replace(/^::ffff:/i, '');
  if (isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase();
    return v === '::1' || /^f[cd][0-9a-f]{2}:/.test(v) || /^fe[89ab][0-9a-f]:/.test(v);
  }
  return false;
}

/**
 * A PC's name (or a guest's, a model's) as kept and shown (T16): letters and digits of any script with their marks,
 * spaces and _ . ' - (with `parens`, ( ) too), in Unicode's composed form, at most `max` characters. "Büro-PC" and
 * "日本のPC" stay as written; before, every letter outside A-Z was dropped. Never put in an HTTP header as it is.
 * Here because the laptop's camera helper may load only link.ts, share.ts and adminkey.ts.
 */
export function cleanName(v: unknown, max = 40, parens = false): string {
  const kept = String(v ?? '').normalize('NFC').replace(parens ? /[^\p{L}\p{M}\p{N}_ .()'-]/gu : /[^\p{L}\p{M}\p{N}_ .'-]/gu, '').trim();
  return [...kept].slice(0, max).join('');
}

export const newPin = () => String(randomInt(0, 1_000_000)).padStart(6, '0');
export const newToken = () => randomBytes(32).toString('hex');
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const GUARD_MS = 10 * 60_000;
/**
 * Wrong PINs: after 5 in 10 minutes from one address, that address is refused for 10 minutes. After 20 in 10 minutes
 * from all addresses together (one PC that changes its address, or several), every address is refused for 10 minutes
 * after the 20th: `pausedFor`. Addresses with no try in the last 10 minutes are not kept.
 */
export class PinGuard {
  private tries = new Map<string, number[]>();
  private all: number[] = [];
  private now: () => number;
  // Kept in memory only, so timed by a clock that only goes forward, not the PC's clock: one put back never makes a
  // wait longer, nor one put forward a wait shorter.
  constructor(now = () => performance.now()) {
    this.now = now;
  }
  private recent(ip: string): number[] {
    const t = (this.tries.get(ip) ?? []).filter(x => this.now() - x < GUARD_MS);
    if (t.length) this.tries.set(ip, t);
    else this.tries.delete(ip);
    return t;
  }
  /** Addresses kept (each with a wrong try in the last 10 minutes). */
  get size(): number {
    return this.tries.size;
  }
  /** Minutes until any address may try again after 20 wrong tries from all addresses, or 0. */
  pausedFor(): number {
    this.all = this.all.filter(x => this.now() - x < GUARD_MS);
    return this.all.length >= 20 ? Math.ceil((GUARD_MS - (this.now() - this.all[this.all.length - 20])) / 60_000) : 0;
  }
  /** Minutes until this address may try again, or 0. */
  lockedFor(ip: string): number {
    const t = this.recent(ip);
    return t.length >= 5 ? Math.ceil((10 * 60_000 - (this.now() - t[t.length - 5])) / 60_000) : 0;
  }
  wrong(ip: string): void {
    for (const k of [...this.tries.keys()]) if (k !== ip) this.recent(k);
    this.tries.set(ip, [...this.recent(ip), this.now()]);
    this.all.push(this.now());
    this.pausedFor();
  }
  right(ip: string): void {
    this.tries.delete(ip);
  }
  /**
   * The try just counted for `ip` was right: only that one is taken back, from this address and from all of them
   * (guest audit P2-5: a right guest pass cleared this address's wrong setup codes, so wrong ones mixed with right ones
   * were never stopped, and 20 right guest links paused linking for everyone).
   */
  rightOnce(ip: string): void {
    const t = this.tries.get(ip);
    if (t?.length) {
      t.pop();
      if (!t.length) this.tries.delete(ip);
    }
    this.all.pop();
  }
}

/**
 * A worker door reads a sealed request whole before it can tell whether its seal opens, and a link's name (its token's
 * fingerprint) crosses the home network in the clear. So the bytes being read before the seal is checked are held to a
 * budget per link and in all: a request that does not fit is refused at once, and its room is given back when it ends.
 */
export class BodyBudget {
  private used = new Map<string, number>();
  private total = 0;
  private perLink: number;
  private all: number;
  constructor(perLink = 40 << 20, all = 96 << 20) {
    this.perLink = perLink;
    this.all = all;
  }
  /** Room for `bytes` from `link`: a give-back to call once (more calls do nothing), or null when there is none. */
  take(link: string, bytes: number): (() => void) | null {
    const mine = this.used.get(link) ?? 0;
    if (mine + bytes > this.perLink || this.total + bytes > this.all) return null;
    this.used.set(link, mine + bytes);
    this.total += bytes;
    let given = false;
    return () => {
      if (given) return;
      given = true;
      const left = (this.used.get(link) ?? 0) - bytes;
      if (left > 0) this.used.set(link, left);
      else this.used.delete(link);
      this.total -= bytes;
    };
  }
}

type Lookup = (host: string) => Promise<{ address: string }[]>;
const lookupAll: Lookup = host => lookup(host, { all: true });

/**
 * Why a worker address cannot be used, or null. An address given as a number was checked when it was typed
 * (cleanWorkerUrl); a name (desk.local) is looked up every time, and every address it gives must be on the home network,
 * so a name that later points outside it is refused before anything is sent.
 */
export async function homeNetworkWhy(url: string, look: Lookup = lookupAll): Promise<string | null> {
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^\[|\]$/g, '');
  } catch {
    return `${url} is not a PC's address.`;
  }
  if (isIP(host)) return isPrivateAddress(host) ? null : `${host} is not on your home network.`;
  let found: { address: string }[];
  try {
    found = await look(host);
  } catch (e) {
    return `${host} could not be found on your home network (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}). Check the name, or use the address shown on that PC, on This PC.`;
  }
  const outside = found.map(f => f.address).filter(a => !isPrivateAddress(a));
  if (!found.length) return `${host} could not be found on your home network. Use the address shown on that PC, on This PC.`;
  return outside.length ? `${host} points to ${outside.join(', ')}, which is not on your home network, so nothing was sent to it. Use the address shown on that PC, on This PC (for example 192.168.1.20:8741).` : null;
}

/** A worker address as typed ("192.168.1.20", "192.168.1.20:8741", "http://desk.local:8741/") -> "http://host:port", or null. */
export function cleanWorkerUrl(input: unknown, defaultPort = 8741): string | null {
  const raw = String(input ?? '').trim();
  if (!raw || raw.length > 200) return null;
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(raw) ? raw : `http://${raw}`);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' || u.username || u.password || (u.pathname !== '/' && u.pathname !== '')) return null;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  // An address must be on the home network; a name (e.g. desk.local) is allowed, and where it points is checked before each use (homeNetworkWhy).
  if (isIP(host) && !isPrivateAddress(host)) return null;
  if (!isIP(host) && !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(host)) return null;
  const port = u.port ? Number(u.port) : defaultPort;
  return `http://${isIP(host) === 6 ? `[${host}]` : host}:${port}`;
}

/** Name endings a home network's own names use (a router's local names); a public name is not one of them. */
const HOME_NAME_ENDS = ['.local', '.lan', '.home', '.home.arpa', '.internal', '.localdomain'];

/**
 * The worker door answers its whoami only for a Host that is an address (IPv4 or IPv6), localhost, a one-part name (desk)
 * or a home network name (desk.local, desk.lan): a web page that points a public name of its own at this PC (DNS
 * rebinding) sends that name, and is refused (S2). Linked PCs dial by address or by such a name (cleanWorkerUrl).
 */
export function homeHostOk(hostHeader: string | undefined): boolean {
  if (!hostHeader || hostHeader.length > 260 || /[@/?#\\\s]/.test(hostHeader)) return false;
  let host: string;
  try {
    host = new URL(`http://${hostHeader}`).hostname;
  } catch {
    return false;
  }
  host = host.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (isIP(host)) return true;
  if (host === 'localhost' || /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(host)) return true;
  return HOME_NAME_ENDS.some(end => host.endsWith(end) && host.length > end.length);
}

export interface ShareState {
  on: boolean;
  port: number;
  /** The name this PC shows to managers (typed by its owner; never the computer's own name). */
  name: string;
  /** This PC's own id (made once, kept; not secret): a PC that links again finds the same chats with its staff. */
  id: string;
  /**
   * This PC's setup code: a PC that wants to link with this one must type it. A new one is made after every link
   * (audit X4: someone who once saw it on the screen could link later, unseen).
   */
  code: string;
  /** Whether a PIN is asked for as well as the setup code (off by default). */
  pinOn: boolean;
  pin: string;
  paired: { name: string; hash: string; at: string; /** The linking PC's own id (newer copies send it), so linking again replaces its old link. */ from?: string; /** The encrypted link's keys (src/link.ts); a link from before has none and must be made again. */ key?: string; /** Where this link's restore points and update are kept here: made at linking, never said by the linking PC (links made before use `from`). */ keep?: string; /** 'guest': linked with a guest pass (src/guestpass.ts), not the setup code. Absent: a link as it always was. */ role?: 'guest'; /** The guest pass it was made with. */ passId?: string; /** When a guest link ends (its pass's end then); null or absent: no end. */ expires?: string | null; /** Renewed after a request: its own end counts. */ renewed?: boolean; /** Its requests are not taken (Block). */ blocked?: boolean; /** Its pass was removed then: it may collect work for a while. */ endedAt?: string; /** Linked with an admin key this PC was minted with (Bootable USB). */ byKey?: boolean }[];
  /** Guest passes made here (src/guestpass.ts): never their codes, only the keys they are proven with. */
  passes?: GuestPass[];
  /** This PC as a host: the generation of its own passes (src/guestpass.ts nextGen), up at each change. */
  passGen?: number;
  /** This PC as a host: the generation each linked node (by its id) said it holds. */
  passAcks?: Record<string, number>;
  /** This PC as a node: the last generation taken from each host (by its link's keep id). */
  passGens?: Record<string, number>;
  /** This PC's peers (src/peerlink.ts): the PCs its hosts introduced it to. Never in `paired`: a peer is not a linked PC. */
  peers?: PeerTable;
  /** A cluster the PC it works for set for this node to run (src/jobrun/peercluster.ts). */
  nodeCluster?: import('./jobrun/peercluster.ts').NodeCluster;
  /** The last generation of peers taken from each host (by its link's keep id). */
  peerGens?: Record<string, number>;
  /** This PC as a host: the pairs of linked PCs it introduced to each other (src/jobrun/peersync.ts), live ones only. */
  intros?: Intro[];
  /** This PC as a host: the generation of its introductions, up at each change, and the one each linked PC said it holds. */
  introGen?: number;
  introAcks?: Record<string, number>;
  /** This PC as a node: requests from guest links whose pass expired, until answered (src/guestpass.ts PassAsk). */
  passAsks?: PassAsk[];
  /** At once (src/slots.ts): answers one chat model writes together for linked PCs, 1 to 4 (1: one at a time). */
  atOnce?: number;
  /** The node's line (src/nodeline.ts): the host's own links go before guests (on unless unticked). */
  hostFirst?: boolean;
  /** The caps on a guest's answer (tokens) and prompt (characters) here; the defaults unless the owner changed them. */
  guestCaps?: { answer: number; prompt: number };
  /** The length last picked when renewing a guest's link (the next answer offers it first). */
  passLastLength?: RenewLength;
  /** Someone at this PC pressed "I need to use the pc" (F7 E5): when, and the models loaded then (they load again at the restart). */
  away?: { since: string; held: { chat: string[]; image: string | null }; /** Logged out for the hours the main PC agreed to: it starts again by itself then. */ until?: string } | null;
  /** Someone at this PC sent the main PC "I need to use this PC, halt all use for N hours" from the lock screen: the main PC answers it. */
  ask?: PcAsk | null;
  /** Retired: the models once ticked for linked PCs. Kept in old files, never read (every model on a node is lent). */
  models?: string[];
  /** What linked PCs may do here besides using those models (src/carry.ts): copy them, keep restore points, send models. None until ticked. */
  allow?: Allow;
  /**
   * When this PC's owner agreed, here, to Microsoft's shader compiler (d3dcompiler_47.dll) being copied from this PC's
   * Windows folder for GPU compute (src/gpucompiler.ts): an ISO date. None until then; never set from another PC.
   */
  gpuCompilerAgreed?: string;
  /** "CPU threads apps may use" (src/compute.ts cleanThreadsChoice): All but one unless changed, here or under Settings, API. */
  computeThreads?: string;
  /** Max mode: minutes with nobody using this PC before it lends its card memory (src/maxlend.ts; 5 unless changed). */
  lendIdle?: number;
  /** "clock outdate sync [auto]" (src/clocksync.ts): whether a host may set this PC's clock to its own; Auto unless changed. */
  clockSync?: 'auto' | 'ask' | 'warn';
  /** Minutes a model loaded for a linked PC may sit unused while someone uses this PC before it is freed; 0 never (src/nodestaff.ts unusedRule; 10 unless changed). */
  freeUnused?: number;
  /** The last update a linked PC pushed here (src/update.ts): to which version, by whom, when; `pulled`: taken from that PC by someone here. */
  updated?: { version: string; by: string; at: string; pulled?: boolean } | null;
  /**
   * The public key of the admin this PC was minted by (Bootable USB, src/adminkey.ts): only the PC holding its private
   * half links here with no setup code or PIN. Set from the stick's tomlin-node.json at start; one admin per stick.
   */
  adminPub?: string;
  /** This PC runs from a Bootable USB stick (Linux, no disk of its own): the scan and the admin's list say so. */
  usbNode?: boolean;
  /**
   * When this PC's owner, at this PC, refused an app lock for the node and acknowledged the risks: the node then runs
   * with no PIN. A PC linked as admin (with the setup code) still holds the admin key it took with nothing typed
   * (src/hostpin.ts hostPinDoor), and that key opens update, turn off, delete models and permissions here; a guest's
   * link never does. A PIN set later locks the page again, and opening it is what changes the node. Never set from another PC.
   */
  noPin?: string;
  /** The last PC that linked here: shown on the Network page with the new setup code; `dropped`: the oldest link it pushed out (10 at most). */
  lastLinked?: { name: string; at: string; dropped?: string } | null;
}

export const DEFAULT_SHARE: ShareState = { on: false, port: 8741, name: 'Worker PC', id: '', code: '', pinOn: false, pin: '', paired: [], models: [] };

// A setup code: 8 letters and digits with the easily confused ones (0 O 1 I L) left out, shown as ABCD-EFGH.
const CODE_CHARS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export function newCode(): string {
  const c = Array.from({ length: 8 }, () => CODE_CHARS[randomInt(0, CODE_CHARS.length)]).join('');
  return `${c.slice(0, 4)}-${c.slice(4)}`;
}
/** A code as typed ("abcd efgh", "ABCD-EFGH") -> "ABCDEFGH" (letters and digits only, capitals). */
export const cleanCode = (v: unknown) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16);

/** Whether a PC asking to link typed the right setup code (and the PIN, when this PC asks for one). */
export function pairAllowed(state: Pick<ShareState, 'code' | 'pinOn' | 'pin'>, code: unknown, pin: unknown): boolean {
  const want = cleanCode(state.code);
  if (!want || !safeEqual(cleanCode(code), want)) return false;
  if (!state.pinOn) return true;
  return !!state.pin && safeEqual(String(pin ?? '').replace(/\D/g, ''), state.pin);
}

/** Every address on the home network next to this PC's own (the same /24), for "Find PCs on my network". */
export function scanTargets(own: string[]): string[] {
  const out = new Set<string>();
  for (const a of own) {
    const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(a);
    if (!m || !isPrivateAddress(a)) continue;
    for (let i = 1; i < 255; i++) out.add(`${m[1]}.${m[2]}.${m[3]}.${i}`);
  }
  return [...out];
}

/** The paired manager whose token this is, or null. */
export function pairedBy(state: ShareState, token: string | undefined): ShareState['paired'][number] | null {
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  const h = hashToken(token);
  return state.paired.find(p => safeEqual(p.hash, h)) ?? null;
}

/** The paired manager a link fingerprint (the token's hash, F7) names, or null. The sealing proves it is that PC. */
export function pairedByHash(state: ShareState, hash: string | undefined): ShareState['paired'][number] | null {
  if (!hash || !/^[0-9a-f]{64}$/.test(hash)) return null;
  return state.paired.find(p => safeEqual(p.hash, hash)) ?? null;
}

/** Reads a worker's event stream (text, then done or error) and calls onText with the text so far; any other event goes to onEvent. */
export async function readStream(res: Response, onText: (text: string) => void, onEvent?: (event: string, data: Record<string, unknown>) => void, idleMs = 75_000, quietMs = 60_000): Promise<string> {
  if (!res.body) throw new Error('The worker sent nothing back.');
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let text = '';
  // Heartbeat lines keep it from being given up on, but say nothing: every `quietMs` with no real event, 'quiet' is
  // reported (loading the model, reading the prompt, or not answering), so the chat can say so instead of hanging.
  let lastReal = Date.now();
  const nag = setInterval(() => { if (Date.now() - lastReal >= quietMs) onEvent?.('quiet', { seconds: Math.round((Date.now() - lastReal) / 1000) }); }, quietMs);
  try {
  for (;;) {
    // The worker writes a line every 20 s even while it thinks: this long with nothing means it is gone.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const silent = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`The worker went quiet for ${Math.round(idleMs / 1000)} s (it may have been closed, asleep or off the network).`));
        void reader.cancel().catch(() => undefined);
      }, idleMs);
    });
    const { value, done } = await Promise.race([reader.read(), silent]).finally(() => clearTimeout(timer));
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const ev = /^event: (\w+)/m.exec(block)?.[1];
      const data = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? '{}');
      if (ev) lastReal = Date.now();
      if (ev === 'text') onText((text = data.text));
      // A runner fault there (src/faults.ts) rides on the error, for the crash notice; it is checked where it is used.
      else if (ev === 'error' || ev === 'refused') throw Object.assign(new Error(`The worker said: ${data.text}`), data.fault ? { fault: data.fault } : {});
      else if (ev === 'done') {
        onEvent?.('done', data);
        return text;
      }
      else if (ev) onEvent?.(ev, data);
    }
  }
  throw new Error('The worker stopped before it finished (it may have been closed or disconnected).');
  } finally {
    clearInterval(nag);
  }
}

/**
 * Changes `state` and saves it (`save`); a save that throws puts back what it changed (third audit CR07, CR08), each
 * part only while it still holds this change (a later change of the same part stays). The change is in `state` before
 * the save, not after: another save of the same file in the gap (a peer or a guest pass seen, src/jobrun/node.ts
 * saveShare) then writes it too, never the state without it over this one (round 2 F6).
 */
export async function changeSaved<T extends object>(state: T, edit: Partial<T>, save: (next: T) => Promise<unknown>): Promise<void> {
  const keys = Object.keys(edit) as (keyof T)[];
  const before = Object.fromEntries(keys.map(k => [k, state[k]])) as Partial<T>;
  Object.assign(state, edit);
  try {
    await save(state);
  } catch (e) {
    for (const k of keys) if (state[k] === edit[k]) state[k] = before[k] as T[keyof T];
    throw e;
  }
}

// ---- "Send host": someone at a node asks the main PC to log out for a while (the main PC decides) ----

/** The hours a request from the lock screen may ask for. */
export const ASK_HOURS = [1, 2, 4, 8] as const;

export interface PcAsk {
  hours: number;
  /** When it was sent (it names the request: an answer to an older one is refused). */
  at: string;
  answer?: 'yes' | 'no';
  /** The main PC that answered, and when. */
  by?: string;
  answeredAt?: string;
  /**
   * When hosting stops whatever the main PC says (2.4.2: the owner at the PC is never kept waiting): ASK_FORCE_MS after
   * it was sent. `forced`: when it did stop that way (no yes came in time).
   */
  forceAt?: string;
  forced?: string;
}

/** How long the work running has after "Send now" before it is ended: the lock screen counts it down. */
export const ASK_FORCE_MS = 60_000;
/** The last part of that minute: the work running is told to save and stop (as Stop does) this long before the hard stop. */
export const ASK_WRAP_MS = 5_000;

/** A request whose minute has run out and whose work is not ended yet: whatever the host said, it is ended now. */
export const askForceDue = (a: PcAsk | null | undefined, now = Date.now()): boolean =>
  !!a && !a.forced && !!a.forceAt && Date.parse(a.forceAt) <= now;

/** "Extend" on the lock screen: `hours` more, from the end already set (or from now, when that has passed). */
export const extendUntil = (until: string | null | undefined, hours: number, now = Date.now(), since?: string | null): string => {
  const want = Math.max(now, until ? Date.parse(until) || now : now) + hours * 3600_000;
  // Never past 12 hours from when it began (`since`): Extend stops there.
  const start = since ? Date.parse(since) : NaN;
  return new Date(Number.isNaN(start) ? want : Math.min(want, start + AWAY_MOST_MS)).toISOString();
};

/** The longest a halt can run: 12 hours from when it began, however often Extend is pressed or its time is changed. */
export const AWAY_MOST_MS = 12 * 3600_000;

/**
 * Change time (the admin's lockout card): a new end for a lockout, from now up to 12 hours from when it began. The
 * time asked for, checked: an error when it is not a time, is already past, or is past the most a lockout can run.
 */
export const awayEndAsked = (v: unknown, away: { since: string } | null | undefined, now = Date.now()): { until: string } | { error: string } => {
  if (!away) return { error: 'TOMLIN is not locked out there, so there is no time to change.' };
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  if (Number.isNaN(t)) return { error: 'Pick a new end for the lockout.' };
  if (t <= now + 30_000) return { error: 'That time has passed: pick a later one, or press Remove lock.' };
  const most = Date.parse(away.since) + AWAY_MOST_MS;
  // A minute's room, for a page that worked out "until the most" a moment ago.
  if (!Number.isNaN(most) && t > most + 60_000) return { error: `A lockout can last at most 12 hours from when it began, so it can end ${new Date(most).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} at the latest.` };
  return { until: new Date(Number.isNaN(most) ? t : Math.min(t, most)).toISOString() };
};

/** The request as it is sent and shown, word for word. */
export const askText = (hours: number) => `I need to use this PC, halt all use for ${hours} hour${hours === 1 ? '' : 's'}`;

/**
 * A request whose hours have all passed since it was sent: done with, whatever became of it. One that never got an
 * answer or its stop (TOMLIN closed in its minute, or the stop failed) was told again at each start of the main PC, days
 * later; past its hours it is not told, not shown and not kept.
 */
export const askOver = (a: { hours: number; at: string } | null | undefined, now = Date.now()): boolean =>
  !!a && !(Date.parse(a.at) + a.hours * 3600_000 > now);

/** A request still waiting for an answer, as a node's hello tells it; null when none (or when its hours have passed). */
export const askPending = (a: PcAsk | null | undefined, now = Date.now()): { hours: number; at: string } | null => (a && !a.answer && !a.forced && !askOver(a, now) ? { hours: a.hours, at: a.at } : null);

/**
 * When a lockout ends by itself: its end time, or for one with none (from before ends were kept, or "I need to use the
 * pc"), 12 hours from when it began, as far as Extend ever goes. Before, one with no end ran until someone typed the PIN
 * and pressed Start it again: one ran for weeks. An older one set to end later than that (the most was 24 hours) ends
 * 12 hours from when it began too.
 */
export const awayEnds = (a: { since: string; until?: string | null } | null | undefined): number => {
  if (!a) return NaN;
  const most = Date.parse(a.since) + AWAY_MOST_MS;
  const until = a.until ? Date.parse(a.until) : NaN;
  if (Number.isNaN(until)) return most;
  return Number.isNaN(most) ? until : Math.min(until, most);
};

/** One of the hours offered, or null. */
export const cleanAskHours = (v: unknown): number | null => (ASK_HOURS as readonly number[]).includes(Number(v)) ? Number(v) : null;

/** When a "yes" to a request sent ends: the node starts again by itself then. */
export const askUntil = (hours: number, now = Date.now()) => new Date(now + hours * 3600_000).toISOString();
