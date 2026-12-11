// The remote link to TOMLIN OS (docs/SPEC-2026-11-29-REMOTE-TOMLINOS-LINK.md): this PC dials out to the person's own
// TOMLIN OS, which keeps sealed requests from their browser until this PC collects them, and this PC's sealed answers
// until the browser does. Nothing calls in. Linking starts from two 16-character codes, one made by TOMLIN OS and one
// made here, each typed into the other app; both ends prove they know both and swap fresh P-256 keys, and the lasting
// keys come from that swap, never from the codes.
// Only WebCrypto calls are used, so the browser end can make the very same bytes. Plain functions, tested in
// test/remotelink.test.ts; the part that asks and answers is src/server/remote.ts.
import { webcrypto } from 'node:crypto';

const subtle = webcrypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();

export const REMOTE_VERSION = 1;
/** A request further than this from this PC's clock is refused: a copy sent again later is no use. */
export const REMOTE_WINDOW_MS = 15 * 60_000;
/** The most letters a request's box may have, and an answer's (the spec's limits). */
export const REQUEST_BOX_MOST = 262_144;
export const ANSWER_BOX_MOST = 87_400;

export const b64url = (b: Uint8Array): string => Buffer.from(b).toString('base64url');
export const unb64url = (s: unknown): Uint8Array => (typeof s === 'string' && /^[\w-]*$/.test(s) ? new Uint8Array(Buffer.from(s, 'base64url')) : new Uint8Array());

// ---- The code ----

/** The letters and digits a code is made of: the easily confused ones (0 O 1 I L) are left out. */
export const REMOTE_CODE_CHARS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

/** A code as typed ("abcd efgh ...", "ABCD-EFGH-...") as its 16 letters and digits, or null when it is not one. */
export function cleanRemoteCode(v: unknown): string | null {
  const c = String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return c.length === 16 ? c : null;
}

/** A code as shown: XXXX-XXXX-XXXX-XXXX. */
export const shownRemoteCode = (code: string): string => code.replace(/(.{4})(?=.)/g, '$1-');

/** A new code (TOMLIN OS makes the real ones; this is for the tests and for trying both ends on one PC). */
export function newRemoteCode(): string {
  // 2^32 is not a multiple of 31, so a number from the uneven top is drawn again.
  const top = Math.floor(2 ** 32 / REMOTE_CODE_CHARS.length) * REMOTE_CODE_CHARS.length;
  let out = '';
  while (out.length < 16) {
    for (const x of webcrypto.getRandomValues(new Uint32Array(16))) if (x < top && out.length < 16) out += REMOTE_CODE_CHARS[x % REMOTE_CODE_CHARS.length];
  }
  return out;
}

// ---- What both ends make from the code ----

async function hmac(key: Uint8Array, words: string): Promise<Uint8Array> {
  const k = await subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await subtle.sign('HMAC', k, enc.encode(words)));
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

export interface CodeKeys {
  root: Uint8Array;
  pairId: string;
  macKey: Uint8Array;
}

/** The two codes as one: TOMLIN OS's first, then this PC's (both cleaned, 32 characters). */
export const joinRemoteCodes = (webCode: string, homeCode: string): string => `${webCode}${homeCode}`;

/** `root`, `pairId` and `macKey` from the two codes joined (joinRemoteCodes). */
export async function codeKeys(code: string): Promise<CodeKeys> {
  const k = await subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveBits']);
  const root = new Uint8Array(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('tomlin remote v1'), iterations: 100_000 }, k, 256));
  return { root, pairId: b64url(await hmac(root, 'pair id')).slice(0, 22), macKey: await hmac(root, 'pair mac') };
}

// ---- Linking ----

export interface RemoteAsk {
  v: number;
  pub: string;
  nonce: string;
  name: string;
  mac: string;
}

export interface RemoteAnswer {
  v: number;
  pub: string;
  id: string;
  name: string;
  tokenHash: string;
  mac: string;
}

/** Both keys of a link and this PC's pass to its mailbox. */
export interface RemoteKeys {
  toHome: Uint8Array;
  toWeb: Uint8Array;
  token: string;
  tokenHash: string;
}

/** A name as either end may show it: 1 to 60 characters, no bar (it would break the signed words), no control characters. */
// Trimmed again after the cut: a space that lands at the 60th character would make a name its own check refuses.
// Half a letter (a lone surrogate, left by the cut or there already) is taken out: JSON writes it as \udXXX, which
// TOMLIN OS's PHP refuses, so the linking and every poll would be turned away.
const LONE_HALF = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;
export const cleanRemoteName = (v: unknown): string =>
  String(v ?? '').replace(LONE_HALF, ' ').replace(/[|\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60).replace(LONE_HALF, '').trim();

/**
 * Words that came from TOMLIN OS (or anything on the way), made fit to show: one line, with no characters that hide or
 * reorder text (zero-width, right-to-left marks and overrides), and no longer than `most`.
 */
export const plainRemoteWords = (v: unknown, most = 200): string =>
  String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, most);

const isName = (v: unknown): v is string => typeof v === 'string' && v.length >= 1 && v.length <= 60 && cleanRemoteName(v) === v;
const isPub = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{87}$/.test(v);
const isId = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{8,40}$/.test(v);

const askWords = (a: Pick<RemoteAsk, 'pub' | 'nonce' | 'name'>) => `tomlin remote pair v1|${a.pub}|${a.nonce}|${a.name}`;
const answerWords = (ask: RemoteAsk, a: Pick<RemoteAnswer, 'pub' | 'id' | 'name' | 'tokenHash'>) => `home|${askWords(ask)}|${a.pub}|${a.id}|${a.name}|${a.tokenHash}`;

const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;

async function newPair(): Promise<{ pub: string; priv: webcrypto.CryptoKey }> {
  const pair = await subtle.generateKey(ECDH, true, ['deriveBits']);
  return { pub: b64url(new Uint8Array(await subtle.exportKey('raw', pair.publicKey))), priv: pair.privateKey };
}

async function linkKeys(priv: webcrypto.CryptoKey, otherPub: string, root: Uint8Array, webPub: string, homePub: string): Promise<RemoteKeys> {
  const other = await subtle.importKey('raw', unb64url(otherPub), ECDH, false, []);
  const secret = await subtle.deriveBits({ name: 'ECDH', public: other }, priv, 256);
  const base = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  const okm = new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: root, info: enc.encode(`tomlin remote link v1|${webPub}|${homePub}`) }, base, 768));
  const token = b64url(okm.subarray(64, 96));
  const tokenHash = Buffer.from(await subtle.digest('SHA-256', enc.encode(token))).toString('hex');
  return { toHome: okm.slice(0, 32), toWeb: okm.slice(32, 64), token, tokenHash };
}

/** The browser's first message (TOMLIN OS's part; here for the tests). Keep `priv` for reading the answer. */
export async function webAsk(c: CodeKeys, name: string): Promise<{ ask: RemoteAsk; priv: webcrypto.CryptoKey }> {
  const { pub, priv } = await newPair();
  const base = { pub, nonce: b64url(webcrypto.getRandomValues(new Uint8Array(16))), name: cleanRemoteName(name) };
  return { ask: { v: REMOTE_VERSION, ...base, mac: b64url(await hmac(c.macKey, `web|${askWords(base)}`)) }, priv };
}

/** The ask as it came, when every part of it is the right shape; else null. */
export function readAsk(raw: unknown): RemoteAsk | null {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null;
  if (!r || r.v !== REMOTE_VERSION || !isPub(r.pub) || typeof r.nonce !== 'string' || !/^[\w-]{22}$/.test(r.nonce) || !isName(r.name) || typeof r.mac !== 'string') return null;
  return { v: REMOTE_VERSION, pub: r.pub, nonce: r.nonce, name: r.name, mac: r.mac };
}

/**
 * This PC's answer to the browser's ask. Null: the ask does not prove the code typed here (a wrong code, or something
 * in the middle), so nothing is sent. Gives the answer to send and the link's keys to keep.
 */
export async function homeAnswer(c: CodeKeys, ask: RemoteAsk, me: { id: string; name: string }): Promise<{ answer: RemoteAnswer; keys: RemoteKeys } | null> {
  if (!same(unb64url(ask.mac), await hmac(c.macKey, `web|${askWords(ask)}`))) return null;
  if (!isId(me.id) || !isName(me.name)) throw new Error('This PC\'s name or id cannot be sent as it is.');
  const { pub, priv } = await newPair();
  const keys = await linkKeys(priv, ask.pub, c.root, ask.pub, pub);
  const base = { pub, id: me.id, name: me.name, tokenHash: keys.tokenHash };
  return { answer: { v: REMOTE_VERSION, ...base, mac: b64url(await hmac(c.macKey, answerWords(ask, base))) }, keys };
}

/** The browser checks this PC's answer (TOMLIN OS's part; here for the tests). Throws when it does not prove the code. */
export async function webFinish(c: CodeKeys, ask: RemoteAsk, priv: webcrypto.CryptoKey, raw: unknown): Promise<{ keys: RemoteKeys; id: string; name: string }> {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  if (!isPub(r.pub) || !isId(r.id) || !isName(r.name) || typeof r.tokenHash !== 'string' || !/^[0-9a-f]{64}$/.test(r.tokenHash)) throw new Error('The home PC\'s answer is not the right shape.');
  const a = { pub: r.pub, id: r.id, name: r.name, tokenHash: r.tokenHash };
  if (!same(unb64url(r.mac), await hmac(c.macKey, answerWords(ask, a)))) throw new Error('The home PC\'s answer did not prove it knows the code.');
  const keys = await linkKeys(priv, a.pub, c.root, ask.pub, a.pub);
  if (keys.tokenHash !== a.tokenHash) throw new Error('The home PC\'s answer names a pass that is not this link\'s.');
  return { keys, id: a.id, name: a.name };
}

// ---- Sealing ----

/** AES-256-GCM: a fresh 12-byte nonce, the sealed text, the 16-byte check. `aad` ties it to where it belongs. */
export async function sealBox(key: Uint8Array, plain: string, aad: string): Promise<string> {
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const k = await subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
  const body = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, k, enc.encode(plain)));
  const out = new Uint8Array(12 + body.length);
  out.set(iv);
  out.set(body, 12);
  return b64url(out);
}

/** The text, or null when it was changed on the way, sealed with another key, or meant for somewhere else. */
export async function openBox(key: Uint8Array, box: unknown, aad: string): Promise<string | null> {
  const raw = unb64url(box);
  if (raw.length < 28) return null;
  try {
    const k = await subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']);
    return dec.decode(await subtle.decrypt({ name: 'AES-GCM', iv: raw.subarray(0, 12), additionalData: enc.encode(aad) }, k, raw.subarray(12)));
  } catch {
    return null;
  }
}

/** A request's id: the first 16 letters of its box (its nonce), which its answers are tied to. */
export const requestIdOf = (box: string): string => box.slice(0, 16);

/** A request as the browser seals it (TOMLIN OS's part; here for the tests). */
export async function sealRequest(keys: Pick<RemoteKeys, 'toHome'>, door: string, body: unknown, now = Date.now()): Promise<{ id: string; box: string }> {
  const box = await sealBox(keys.toHome, JSON.stringify({ door, at: now, body }), 'request');
  return { id: requestIdOf(box), box };
}

/** The request ids seen within the window, so a copy sent again is refused. */
export class SeenRequests {
  private at = new Map<string, number>();

  /** True the first time an id is given; false for one seen already. */
  take(id: string, now = Date.now()): boolean {
    for (const [k, t] of this.at) if (now - t > 2 * REMOTE_WINDOW_MS) this.at.delete(k);
    if (this.at.has(id)) return false;
    this.at.set(id, now);
    return true;
  }
}

export interface RemoteRequest {
  id: string;
  door: string;
  body: Record<string, unknown>;
}

/** A request opened and checked: sealed with this link's key, in time, and not seen before. */
export async function openRequest(keys: Pick<RemoteKeys, 'toHome'>, raw: unknown, seen: SeenRequests, now = Date.now()): Promise<RemoteRequest | { id: string | null; error: string }> {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const box = typeof r.box === 'string' && r.box.length <= REQUEST_BOX_MOST ? r.box : '';
  const id = box.length >= 16 ? requestIdOf(box) : null;
  // The id the server gives must be the box's own, or an answer could be filed under another request.
  if (!id || r.id !== id) return { id: null, error: 'A request arrived that is not the right shape.' };
  const text = await openBox(keys.toHome, box, 'request');
  if (text === null) return { id: null, error: 'A request arrived that was not sealed with this link\'s key.' };
  // Seen before anything else is judged: a copy of a request, old or new, is dropped, never answered a second time.
  if (!seen.take(id, now)) return { id: null, error: 'A request arrived twice; the copy was dropped.' };
  let inner: Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
    inner = v as Record<string, unknown>;
  } catch {
    return { id, error: 'That request could not be read.' };
  }
  const at = typeof inner.at === 'number' && Number.isFinite(inner.at) ? inner.at : NaN;
  if (!(Math.abs(now - at) <= REMOTE_WINDOW_MS)) return { id, error: 'The clocks on this device and the home PC differ by more than 15 minutes, so the request was refused. Set the clock on both.' };
  const door = typeof inner.door === 'string' ? inner.door : '';
  const body = inner.body && typeof inner.body === 'object' && !Array.isArray(inner.body) ? (inner.body as Record<string, unknown>) : {};
  return { id, door, body };
}

/** One part of an answer, sealed for the browser and tied to its request and its place in the answer. */
export const sealAnswerPart = (keys: Pick<RemoteKeys, 'toWeb'>, id: string, n: number, event: string, data: unknown): Promise<string> =>
  sealBox(keys.toWeb, JSON.stringify({ event, data }), `answer|${id}|${n}`);

/** An answer part as the browser opens it (TOMLIN OS's part; here for the tests). */
export async function openAnswerPart(keys: Pick<RemoteKeys, 'toWeb'>, id: string, n: number, box: unknown): Promise<{ event: string; data: Record<string, unknown> } | null> {
  const text = await openBox(keys.toWeb, box, `answer|${id}|${n}`);
  if (text === null) return null;
  try {
    const v = JSON.parse(text) as { event?: unknown; data?: unknown };
    return typeof v.event === 'string' ? { event: v.event, data: (v.data && typeof v.data === 'object' ? v.data : {}) as Record<string, unknown> } : null;
  } catch {
    return null;
  }
}

// ---- The address typed ----

/**
 * A host name that can only be inside a home network (or this computer): private and link-local IPv4 and IPv6, other
 * loopback addresses, and names that only a home network knows (one word, .local, .lan, .home.arpa, .internal).
 * TOMLIN OS is on web hosting; an address like these is a mistake, or something on the home network posing as it.
 */
export function inHomeNetwork(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(h);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  if (h.includes(':')) {
    // An IPv4 address written as IPv6 (::ffff:192.168.1.2, which URL writes as ::ffff:c0a8:102) is judged as IPv4.
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(h);
    if (mapped) {
      const n = (parseInt(mapped[1], 16) << 16) | parseInt(mapped[2], 16);
      return inHomeNetwork([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'));
    }
    return h === '::' || h === '::1' || /^f[cd][0-9a-f]{0,2}:/.test(h) || /^fe[89ab][0-9a-f]?:/.test(h);
  }
  return !h.includes('.') || /\.(local|lan|home|home\.arpa|internal|localdomain)$/.test(h);
}

/**
 * The TOMLIN OS address as typed, as the address its door is under (ending in /), or the words why it cannot be used.
 * https only; plain http is taken for this computer alone (localhost, 127.0.0.1), for trying both ends on one PC.
 */
export function cleanRemoteAddress(v: unknown): { address: string } | { error: string } {
  let text = String(v ?? '').trim();
  if (!text) return { error: 'Type the address you open TOMLIN OS at, such as https://example.com' };
  if (text.length > 300) return { error: 'That address is too long.' };
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  const u = URL.parse(text);
  if (!u || !u.hostname) return { error: 'That address cannot be read. It looks like https://example.com' };
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return { error: 'The address must start with https:// so nothing on the way can read or change what is sent.' };
  if (u.username || u.password) return { error: 'Leave the name and password out of the address.' };
  if (!local && inHomeNetwork(u.hostname)) return { error: 'That address is inside a home network. Type the address TOMLIN OS is on out on the web, such as https://example.com (only this computer\'s own localhost is taken, for trying both apps on one PC).' };
  // The page's own file name (index.html) and anything after ? or # are not part of where the door is. A folder with a
  // dot in its name (/tomlin.os) is a folder, kept.
  const path = u.pathname.replace(/\/[^/]*\.(?:html?|php|aspx?|jsp|cgi)$/i, '/').replace(/\/+$/, '');
  return { address: `${u.origin}${path}/` };
}

/** The door's full address for one op. */
export const remoteDoor = (address: string, op: string): string => `${address}api/tomlin.php?op=${op}`;

// ---- What is kept (data/remote-link.json) ----

export interface RemoteLink {
  address: string;
  /** The TOMLIN OS account's name, as its ask gave it. */
  webName: string;
  toHome: string;
  toWeb: string;
  token: string;
  made: string;
}

export interface RemoteState {
  version: 1;
  /** Allow remote connections. Off: nothing is asked of TOMLIN OS; the link is kept. */
  on: boolean;
  /** This PC's id for remote links: made once, random, and says nothing about the PC. */
  id: string;
  link: RemoteLink | null;
  /** What is asked for each time the TOMLIN OS app is opened: a PIN, a password, or neither (the owner's choice here). */
  guard: RemoteGuard;
  /** The PIN's or password's scrypt hash, never the thing itself; null when neither is asked. */
  pin: { salt: string; hash: string } | null;
  /** Wrong PINs in a row. At REMOTE_PIN_TRIES remote use is paused (`pinLocked`) until it is allowed again at this PC. */
  pinFails: number;
  pinLocked: boolean;
  /**
   * Requests that changed this file (a wrong try counted), by id, with when they were taken: TOMLIN OS can hand out a
   * copy after TOMLIN restarts, and a copy must not be counted again. Only the last REMOTE_WINDOW_MS's are worth keeping
   * (an older copy is refused for its time anyway).
   */
  seen: { id: string; at: number }[];
}

/** The most request ids kept in the file (each wrong try writes one; five pause remote use). */
export const SEEN_KEPT_MOST = 50;

/** Wrong PINs in a row before remote use is paused. */
export const REMOTE_PIN_TRIES = 5;

export type RemoteGuard = 'pin' | 'password' | 'none';
export const cleanRemoteGuard = (v: unknown): RemoteGuard | null => (v === 'pin' || v === 'password' || v === 'none' ? v : null);

/**
 * The PIN or password as typed, or the words why it cannot be used. A PIN is 6 to 12 digits; a password is 8 to 64
 * characters. Neither asked: nothing is kept (null).
 */
export function cleanRemoteSecret(guard: RemoteGuard, v: unknown): { secret: string | null } | { error: string } {
  if (guard === 'none') return { secret: null };
  const text = typeof v === 'string' ? v.normalize('NFKC') : '';
  const same = /^(.)\1*$/.test(text);
  if (guard === 'pin') {
    if (!/^\d{6,12}$/.test(text)) return { error: 'A PIN is 6 to 12 digits.' };
    if (same || '01234567890123456789'.includes(text) || '98765432109876543210'.includes(text)) return { error: 'That PIN is too easy to guess. Choose another.' };
    return { secret: text };
  }
  if (text.length < 8) return { error: 'A password is at least 8 characters.' };
  if (text.length > 64) return { error: 'That password is too long (64 characters at most).' };
  if (same) return { error: 'That password is too easy to guess. Choose another.' };
  return { secret: text };
}

export const newRemoteId = (): string => b64url(webcrypto.getRandomValues(new Uint8Array(12)));

/** The file as read back: anything that does not fit is dropped (a link missing a part is no link). */
export function cleanRemoteState(raw: unknown): RemoteState {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const l = r.link && typeof r.link === 'object' ? (r.link as Record<string, unknown>) : null;
  const addr = l ? cleanRemoteAddress(l.address) : null;
  const key = (v: unknown) => (unb64url(v).length === 32 ? (v as string) : null);
  const link = l && addr && 'address' in addr && key(l.toHome) && key(l.toWeb) && key(l.token) && typeof l.made === 'string'
    ? { address: addr.address, webName: cleanRemoteName(l.webName) || 'TOMLIN OS', toHome: l.toHome as string, toWeb: l.toWeb as string, token: l.token as string, made: l.made }
    : null;
  const p = r.pin && typeof r.pin === 'object' ? (r.pin as Record<string, unknown>) : null;
  const hash = p && unb64url(p.salt).length === 16 && unb64url(p.hash).length === 32 ? { salt: p.salt as string, hash: p.hash as string } : null;
  // A file with no choice written (or a PIN chosen and its hash gone) asks for a PIN: such a link is no link, below.
  const guard = cleanRemoteGuard(r.guard) ?? 'pin';
  const pinFails = typeof r.pinFails === 'number' && Number.isInteger(r.pinFails) && r.pinFails > 0 ? Math.min(r.pinFails, REMOTE_PIN_TRIES) : 0;
  // A link that asks for a PIN or password but has none kept could be used with nothing asked: it is no link.
  const kept = guard === 'none' || hash ? link : null;
  return {
    version: 1, on: r.on === true, id: isId(r.id) ? r.id : newRemoteId(), link: kept, guard, pin: guard !== 'none' ? hash : null,
    pinFails: guard === 'none' ? 0 : pinFails, pinLocked: guard !== 'none' && (r.pinLocked === true || pinFails >= REMOTE_PIN_TRIES),
    seen: (Array.isArray(r.seen) ? r.seen : []).flatMap(x => {
      const e = x && typeof x === 'object' ? (x as Record<string, unknown>) : {};
      return typeof e.id === 'string' && /^[\w-]{16}$/.test(e.id) && typeof e.at === 'number' && Number.isFinite(e.at) ? [{ id: e.id, at: e.at }] : [];
    }).slice(-SEEN_KEPT_MOST),
  };
}

export const keysOfLink = (l: RemoteLink): RemoteKeys => ({ toHome: unb64url(l.toHome), toWeb: unb64url(l.toWeb), token: l.token, tokenHash: '' });

// ---- The chat door's body ----

export interface ChatAsk {
  model?: string;
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[];
  max_tokens?: number;
}

/** Only what the spec lets through: roles and text, a model's name, a token count. Nothing else is passed on. */
export function cleanChatAsk(b: Record<string, unknown>): ChatAsk | { error: string } {
  if (!Array.isArray(b.messages) || !b.messages.length) return { error: 'There is no message to answer.' };
  if (b.messages.length > 200) return { error: 'That chat is too long to send (over 200 messages).' };
  const messages: ChatAsk['messages'] = [];
  let total = 0;
  for (const m of b.messages) {
    const x = m && typeof m === 'object' ? (m as Record<string, unknown>) : {};
    if ((x.role !== 'system' && x.role !== 'user' && x.role !== 'assistant') || typeof x.content !== 'string') return { error: 'A message in that chat is not text.' };
    total += x.content.length;
    messages.push({ role: x.role, content: x.content });
  }
  if (total > 200_000) return { error: 'That chat is too long to send (over 200,000 characters).' };
  const out: ChatAsk = { messages };
  if (typeof b.model === 'string' && b.model.length <= 200) out.model = b.model;
  if (typeof b.max_tokens === 'number' && Number.isInteger(b.max_tokens) && b.max_tokens > 0 && b.max_tokens <= 32_768) out.max_tokens = b.max_tokens;
  return out;
}
