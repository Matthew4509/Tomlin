// The encrypted link between a host and a node (PLAN F7 E1). At linking, each PC makes a fresh X25519 key pair and they
// swap the public halves; both prove they know the node's setup code (and its PIN, when it asks for one) with a key made
// from it, so a device in the middle that does not know the code cannot swap in keys of its own. The code itself never
// crosses the network. From the swap come two keys (one each way); every message after that, the work, the answers and
// the pictures, is sealed with AES-256-GCM, and a message changed on the way, replayed, or sent to another door is
// refused. Built on node:crypto only. Plain functions, tested in test/link.test.ts.
import { createCipheriv, createDecipheriv, createHmac, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, scrypt, timingSafeEqual, type KeyObject } from 'node:crypto';
import { closeSync, openSync, readFileSync, renameSync, writeFileSync, writeSync } from 'node:fs';
import { crc32 } from 'node:zlib';
import { signWith, signedBy } from './adminkey.ts';

/** What a node says in whoami when it speaks this link; an older one says nothing. */
export const LINK_VERSION = 2;
/** A request older or newer than this (the two PCs' clocks) is refused: a copy sent again later is no use. */
export const LINK_WINDOW_MS = 15 * 60_000;

const b64 = (b: Buffer) => b.toString('base64url');
const unb64 = (s: unknown) => (typeof s === 'string' && /^[\w-]*$/.test(s) ? Buffer.from(s, 'base64url') : Buffer.alloc(0));

/** The key both PCs make from the setup code (and the PIN): slow on purpose, so guessing codes from a recording is slow too. */
// "smart-manager ..." in the words below are the link's fixed salts from before the TOMLIN name: changing them would
// stop new copies linking with PCs that run an older one.
export function pairKey(code: string, pin: string): Promise<Buffer> {
  const words = `${String(code).toUpperCase().replace(/[^A-Z0-9]/g, '')}:${String(pin).replace(/\D/g, '')}`;
  return new Promise((resolve, reject) => scrypt(words, 'smart-manager link v2', 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 2 ** 20 }, (e, k) => (e ? reject(e) : resolve(k))));
}

/** A fresh key pair for one linking; the public half as 43 letters. */
export function keyPair(): { pub: string; priv: KeyObject } {
  const { publicKey, privateKey } = generateKeyPairSync('x25519');
  return { pub: String(publicKey.export({ format: 'jwk' }).x), priv: privateKey };
}

function shared(priv: KeyObject, pub: string): Buffer {
  if (!/^[\w-]{43}$/.test(pub)) throw new Error('the other PC sent a key that is not one.');
  return diffieHellman({ privateKey: priv, publicKey: createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: pub }, format: 'jwk' }) });
}

const mac = (key: Buffer, words: string) => b64(createHmac('sha256', key).update(words).digest());
const sameMac = (a: unknown, b: string) => typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** What the host sends to link (everything in it may be read on the way; none of it gives the code away quickly). */
export interface PairAsk {
  v: number;
  pub: string;
  nonce: string;
  from: string;
  name: string;
  /** The host typed a PIN too (the PIN itself is not sent). */
  pinGiven: boolean;
  mac: string;
}

export interface PairAnswer {
  v: number;
  pub: string;
  id: string;
  name: string;
  mac: string;
  /** The link's token, sealed with the new key. */
  box: string;
}

const askWords = (a: Pick<PairAsk, 'pub' | 'nonce' | 'from' | 'name'>) => `smart-manager pair v2|${a.pub}|${a.nonce}|${a.from}|${a.name}`;
const answerWords = (a: PairAsk, n: Pick<PairAnswer, 'pub' | 'id' | 'name'>) => `${askWords(a)}|${n.pub}|${n.id}|${n.name}`;

/** Both keys of a link, 64 bytes: host to node, then node to host. Kept by both PCs. */
function linkKeys(secret: Buffer, key: Buffer, hostPub: string, nodePub: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, key, `smart-manager link v2|${hostPub}|${nodePub}`, 64));
}
export const toNode = (keys: Buffer) => keys.subarray(0, 32);
export const toHost = (keys: Buffer) => keys.subarray(32, 64);

/** The host's first message. Keep `priv` for reading the answer. */
export function hostAsk(key: Buffer, from: string, name: string, pinGiven: boolean): { ask: PairAsk; priv: KeyObject } {
  const { pub, priv } = keyPair();
  const base = { pub, nonce: b64(randomBytes(16)), from, name };
  return { ask: { v: LINK_VERSION, ...base, pinGiven, mac: mac(key, `host|${askWords(base)}`) }, priv };
}

/** The node checks the host's message with the key from its own code. Null: the code (or PIN) was wrong. */
export function nodeAnswer(key: Buffer, raw: Record<string, unknown>, me: { id: string; name: string }, token: string): { answer: PairAnswer; keys: Buffer } | null {
  const ask: PairAsk = { v: Number(raw.v), pub: String(raw.pub ?? ''), nonce: String(raw.nonce ?? ''), from: String(raw.from ?? ''), name: String(raw.name ?? ''), pinGiven: raw.pinGiven === true, mac: String(raw.mac ?? '') };
  if (!sameMac(ask.mac, mac(key, `host|${askWords(ask)}`))) return null;
  const { pub, priv } = keyPair();
  const keys = linkKeys(shared(priv, ask.pub), key, ask.pub, pub);
  const base = { pub, id: me.id, name: me.name };
  return { answer: { v: LINK_VERSION, ...base, mac: mac(key, `node|${answerWords(ask, base)}`), box: seal(toHost(keys), Buffer.from(token), 'pair') }, keys };
}

/** The host checks the node's answer: it must prove the same code. Gives the token and the link's keys. */
export function hostFinish(key: Buffer, ask: PairAsk, priv: KeyObject, raw: Record<string, unknown>): { token: string; keys: Buffer; id: string; name: string } {
  const n = { pub: String(raw.pub ?? ''), id: String(raw.id ?? ''), name: String(raw.name ?? '') };
  if (!sameMac(raw.mac, mac(key, `node|${answerWords(ask, n)}`))) throw new Error('its answer did not prove it knows the setup code, so something on the network may be in the middle. Not linked.');
  const keys = linkKeys(shared(priv, n.pub), key, ask.pub, n.pub);
  const token = open(toHost(keys), String(raw.box ?? ''), 'pair')?.toString() ?? '';
  if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('its answer could not be opened. Not linked.');
  return { token, keys, ...n };
}

// ---- Linking a Bootable USB node to its admin (src/adminkey.ts) ----
// No shared secret: the admin PC signs its request with the admin's private key (which never leaves it) and the node
// signs its answer with its stick's own key. The node checks the admin's signature with the public key on its stick; the
// admin checks the node's with the public key it recorded at Mint. Each side's X25519 half is inside what is signed, so
// nothing in the middle can swap keys; the request carries a time, so a recording is no use after LINK_WINDOW_MS.

export interface AdminAsk extends PairAsk {
  /** When it was made (ISO). */
  at: string;
  /** The admin's signature over the request. */
  adminSig: string;
}

const adminAskWords = (a: Pick<AdminAsk, 'pub' | 'nonce' | 'at' | 'from' | 'name'>) => `tomlin admin pair v1|${a.pub}|${a.nonce}|${a.at}|${a.from}|${a.name}`;
const adminAnswerWords = (a: AdminAsk, n: { pub: string; id: string; name: string; stick: string }) => `${adminAskWords(a)}|${n.pub}|${n.id}|${n.name}|${n.stick}`;
/** The link keys' salt for an admin link: no secret is needed, the signatures prove both ends. */
const adminSalt = (adminPub: string, stick: string) => createHmac('sha256', 'tomlin admin link v1').update(`${adminPub}|${stick}`).digest();

/** The admin PC's request to a stick node. Keep `priv` for reading the answer. */
export function adminHostAsk(admin: { priv: string }, from: string, name: string, now = new Date()): { ask: AdminAsk; priv: KeyObject } {
  const { pub, priv } = keyPair();
  const base = { pub, nonce: b64(randomBytes(16)), at: now.toISOString(), from, name };
  return { ask: { v: LINK_VERSION, ...base, pinGiven: false, mac: '', adminSig: signWith(admin.priv, adminAskWords(base)) }, priv };
}

/** The stick node checks the request against its admin's public key. Null: not signed by its admin, or too old. */
export function adminNodeAnswer(adminPub: string, stick: { id: string; priv: string }, raw: Record<string, unknown>, me: { id: string; name: string }, token: string, now = Date.now()): { answer: PairAnswer & { stick: string; sig: string }; keys: Buffer } | null {
  const ask: AdminAsk = { v: Number(raw.v), pub: String(raw.pub ?? ''), nonce: String(raw.nonce ?? ''), at: String(raw.at ?? ''), from: String(raw.from ?? ''), name: String(raw.name ?? ''), pinGiven: false, mac: '', adminSig: String(raw.adminSig ?? '') };
  if (!signedBy(adminPub, adminAskWords(ask), ask.adminSig)) return null;
  const at = Date.parse(ask.at);
  if (!Number.isFinite(at) || Math.abs(now - at) > LINK_WINDOW_MS) return null;
  const { pub, priv } = keyPair();
  const keys = linkKeys(shared(priv, ask.pub), adminSalt(adminPub, stick.id), ask.pub, pub);
  const base = { pub, id: me.id, name: me.name, stick: stick.id };
  return { answer: { v: LINK_VERSION, ...base, mac: '', sig: signWith(stick.priv, adminAnswerWords(ask, base)), box: seal(toHost(keys), Buffer.from(token), 'pair') }, keys };
}

/**
 * The admin PC checks the answer: it must come from a stick on its list (`stickPub` gives that stick's public key, or ''
 * when it is not on the list or is marked lost), signed by that stick's own key. Gives the token and the link's keys.
 */
export function adminHostFinish(adminPub: string, stickPub: (id: string) => string, ask: AdminAsk, priv: KeyObject, raw: Record<string, unknown>): { token: string; keys: Buffer; id: string; name: string; stick: string } {
  const n = { pub: String(raw.pub ?? ''), id: String(raw.id ?? ''), name: String(raw.name ?? ''), stick: String(raw.stick ?? '') };
  const known = stickPub(n.stick);
  if (!known) throw new Error('it is not a stick on this PC\'s list of minted sticks (or it is marked lost). Not linked.');
  if (!signedBy(known, adminAnswerWords(ask, n), raw.sig)) throw new Error('its answer was not signed by the stick it names, so it may be a copy or something on the network in the middle. Not linked.');
  const keys = linkKeys(shared(priv, n.pub), adminSalt(adminPub, n.stick), ask.pub, n.pub);
  const token = open(toHost(keys), String(raw.box ?? ''), 'pair')?.toString() ?? '';
  if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('its answer could not be opened. Not linked.');
  return { token, keys, ...n };
}

// ---- Sealing ----

/** AES-256-GCM: a fresh 12-byte nonce, the text, the 16-byte check. `aad` ties it to where it belongs. */
export function seal(key: Buffer, plain: Buffer, aad: string): string {
  return b64(sealBytes(key, plain, aad));
}

/** As seal, as bytes: a piece of a file crosses the link this way (no letters, so a third smaller). */
export function sealBytes(key: Buffer, plain: Buffer, aad: string): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([iv, body, c.getAuthTag()]);
}

/** The text, or null when it was changed on the way, sealed with another key, or meant for somewhere else. */
export function open(key: Buffer, box: string, aad: string): Buffer | null {
  return openBytes(key, unb64(box), aad);
}

/** As open, from bytes. */
export function openBytes(key: Buffer, raw: Buffer, aad: string): Buffer | null {
  if (raw.length < 28) return null;
  try {
    const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    d.setAAD(Buffer.from(aad));
    d.setAuthTag(raw.subarray(raw.length - 16));
    return Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]);
  } catch {
    return null;
  }
}

// ---- A piece's own check ----
// 1 Dec 2026: after one refused piece, every piece this PC sent to a linked PC was refused ("could not be opened")
// until TOMLIN restarted here, while chat on the same link worked, and neither PC said why. Each piece now carries its
// sealed body's length and CRC-32 in a small sealed header, so the node can tell a piece cut short, a piece changed
// between the PCs, and a piece that came whole but was sealed wrongly (a fault in the sending TOMLIN) apart.

/** The header that carries a piece's check (a node that does not know it ignores it). */
export const PIECE_SUM = 'x-link-sum';
/** A sealed piece body's length and CRC-32. */
export interface PieceSum {
  len: number;
  crc: number;
}
export const pieceSum = (sealed: Uint8Array): PieceSum => ({ len: sealed.length, crc: crc32(sealed) });
/** The check, sealed with the link's key and tied to the piece's request (so it cannot be moved to another piece). */
export const sealPieceSum = (keys: Buffer, id: string, sum: PieceSum): string => seal(toNode(keys), Buffer.from(JSON.stringify(sum)), `sum|${id}`);
/** The check sent with request `id`, or null when none came (a TOMLIN before it) or it does not open. */
export function openPieceSum(keys: Buffer, box: unknown, id: string): PieceSum | null {
  if (typeof box !== 'string' || !box || box.length > 512) return null;
  const plain = open(toNode(keys), box, `sum|${id}`);
  if (!plain) return null;
  try {
    const x = JSON.parse(plain.toString()) as Record<string, unknown>;
    const len = Number(x.len);
    const crc = Number(x.crc);
    return Number.isSafeInteger(len) && len >= 0 && Number.isSafeInteger(crc) && crc >= 0 ? { len, crc } : null;
  } catch {
    return null;
  }
}
/** Why a piece did not open: 'short' (another length came), 'wire' (the bytes changed between the PCs), 'seal' (they came as sent). */
export type PieceWhy = 'short' | 'wire' | 'seal';
/** Why the piece `raw` did not open, against the check sent with it; `why` is null when no check came (as before). */
export function pieceWhy(raw: Uint8Array, sent: PieceSum | null): { why: PieceWhy | null; got: PieceSum } {
  const got = pieceSum(raw);
  if (!sent) return { why: null, got };
  return { why: got.len !== sent.len ? 'short' : got.crc !== sent.crc ? 'wire' : 'seal', got };
}
/** What the node says of a piece that did not open, by why. */
export function pieceRefusedWords(why: PieceWhy | null): string {
  if (why === 'short') return 'a piece of a file came in at another length than was sent (cut short on the way), so it was refused.';
  if (why === 'wire') return 'a piece of a file was changed on the network between the two PCs (its bytes differ from the ones sent), so it was refused.';
  if (why === 'seal') return 'a piece of a file came in exactly as sent but did not open: the sending PC sealed it wrongly (not the network), so it was refused. That PC\'s memory or processor may be faulty: run a memory test on it.';
  return 'a piece of a file could not be opened (changed on the way), so it was refused.';
}

/** A request's id: its nonce, which the answer is tied to. */
export const requestId = (box: string) => box.slice(0, 16);

/**
 * How far each linked PC's clock is from this one's, in ms, by its address: learned from the Date header of its answers.
 * A request to it is stamped in its own time, so a PC whose clock or time zone is wrong still takes requests (the stamp
 * is only its guard against an old copy sent again, which still holds: it is checked against that PC's own clock).
 */
const clockGap = new Map<string, number>();
const originOf = (url: string): string => {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
};
/** Learns `url`'s clock from an answer's Date header (seconds only, so a gap under 5 seconds is not kept). */
export function noteClock(url: string, date: string | null | undefined, now = Date.now()): void {
  const t = date ? Date.parse(date) : NaN;
  if (!Number.isFinite(t)) return;
  const gap = t - now;
  if (Math.abs(gap) < 5_000) clockGap.delete(originOf(url));
  else clockGap.set(originOf(url), gap);
}
/** How far `url`'s clock is from this PC's (its time less this one's, ms; 0 when within 5 seconds or not known). */
export const clockGapOf = (url: string): number => clockGap.get(originOf(url)) ?? 0;
/** The time now on `url`'s clock, as far as this PC knows it. */
export const nodeNow = (url: string, now = Date.now()): number => now + (clockGap.get(originOf(url)) ?? 0);
/**
 * Asks `url` for its clock with one plain GET (its Date header). For the stream doors: their refusal is written straight
 * on the socket and carries no Date header.
 */
export async function learnClock(url: string, ms = 5000): Promise<void> {
  const res = await fetch(`${originOf(url)}/`, { method: 'GET', signal: AbortSignal.timeout(ms) }).catch(() => null);
  if (!res) return;
  noteClock(url, res.headers.get('date'));
  await res.body?.cancel().catch(() => undefined);
}
/** The node refused a request for its time: learn its clock from that answer and send again. */
export const clockRefused = (error: unknown): boolean => /clocks on the two PCs differ/.test(String(error ?? ''));
/** The node refused a request because it had taken that very one before (openRequest below): the first copy did arrive. */
export const copyRefused = (error: unknown): boolean => /already taken once/.test(String(error ?? ''));

/** The host's request: the door, the time and the body, sealed. */
export function sealRequest(keys: Buffer, path: string, body: unknown, now = Date.now()): { v: number; box: string } {
  return { v: LINK_VERSION, box: seal(toNode(keys), Buffer.from(JSON.stringify({ path, t: now, body: body ?? {} })), 'request') };
}

/**
 * The header a host sends with each sealed request: a second, tiny sealed request for the same door, which the node opens
 * before it sets room aside to read the body. A large body is read whole before its own seal can be checked, so without
 * it anyone who saw a link's fingerprint (it crosses the network in the clear) could hold that link's room and have the
 * real host's requests refused. Each one is taken once, like a request.
 */
export const BODY_PROOF = 'x-link-proof';
const proofDoor = (path: string) => `${path}#body`;
export const bodyProof = (keys: Buffer, path: string, now = Date.now()): string => sealRequest(keys, proofDoor(path), {}, now).box;
/** Whether `proof` (the header as sent) proves the link's keys for `path`: right key, right door, in time, not seen before. */
export function bodyProven(keys: Buffer, proof: unknown, path: string, seen: Seen, now = Date.now()): boolean {
  if (typeof proof !== 'string' || !proof || proof.length > 1024) return false;
  return !('error' in openRequest(keys, { box: proof }, proofDoor(path), seen, now));
}

/**
 * Requests already taken, by id, so the same one sent again is refused. With `keepIn`, also kept on the disk: a request
 * is good for 15 minutes either side, so without it a copy recorded on the network (a turn-off, a model deleted) could
 * be sent again after a restart within that time. Each id is added to the file as it is taken (before the request is
 * acted on); the file is written again whole, through a new file put in its place, at start and when it has grown.
 * Ids older than twice the window are dropped, as they are here.
 */
export class Seen {
  private ids = new Map<string, number>();
  private file: string | null = null;
  private fd: number | null = null;
  private lines = 0;
  /** Told when the file could not be written again (the server logs it; this file loads no log, as the laptop helper has only link.ts, share.ts and adminkey.ts). */
  onSaveFault: (file: string, e: unknown) => void = () => undefined;

  /** Keeps the ids in `file` from now on, and takes back the ones kept there that are still young enough to matter. */
  keepIn(file: string, now = Date.now()): void {
    this.file = file;
    let text = '';
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      // No file yet (or it cannot be read): nothing taken before.
    }
    for (const line of text.split('\n')) {
      const m = /^([\w-]{1,32}) (\d{1,16})$/.exec(line.trim());
      if (m && now - Number(m[2]) <= LINK_WINDOW_MS * 2) this.ids.set(m[1], Math.min(Number(m[2]), now));
    }
    this.writeWhole();
  }

  take(id: string, now = Date.now()): boolean {
    for (const [k, t] of this.ids) if (now - t > LINK_WINDOW_MS * 2) this.ids.delete(k);
    if (this.ids.has(id)) return false;
    this.ids.set(id, now);
    if (this.file) {
      try {
        // Added through the file kept open: opening and closing it for each request cost a scanner's look at each close
        // (about 0.2 s a request on a busy PC). What is written is the system's at once, so a crash of TOMLIN keeps it.
        this.fd ??= openSync(this.file, 'a');
        writeSync(this.fd, `${id} ${now}\n`);
        if (++this.lines > this.ids.size * 2 + 500) this.writeWhole();
      } catch {
        // The disk refused: the id is still held here, as before (the file is opened again at the next one).
        this.close();
      }
    }
    return true;
  }

  /** Lets go of the file kept open (written whole again, or for the tests); the next id opens it again. */
  close(): void {
    if (this.fd === null) return;
    try {
      closeSync(this.fd);
    } catch {
      // Already gone.
    }
    this.fd = null;
  }

  private writeWhole(): void {
    if (!this.file) return;
    this.close();
    try {
      const tmp = `${this.file}.new`;
      writeFileSync(tmp, [...this.ids].map(([k, t]) => `${k} ${t}\n`).join(''));
      renameSync(tmp, this.file);
      this.lines = this.ids.size;
    } catch (e) {
      // Left as it was: it is written whole again when it next grows.
      this.onSaveFault(this.file, e);
    }
  }
}

/** The node opens a request: right key, right door, in time, not seen before. */
export function openRequest(keys: Buffer, raw: Record<string, unknown>, path: string, seen: Seen, now = Date.now()): { body: Record<string, unknown>; id: string } | { error: string } {
  const box = typeof raw.box === 'string' ? raw.box : '';
  const plain = box ? open(toNode(keys), box, 'request') : null;
  if (!plain) return { error: 'a message on the link could not be opened (changed on the way, or from a PC linked before). Link this PC again from the main PC.' };
  let x: { path?: unknown; t?: unknown; body?: unknown };
  try {
    x = JSON.parse(plain.toString());
  } catch {
    return { error: 'a message on the link was not in the expected form.' };
  }
  if (x.path !== path) return { error: 'a message on the link was sent to the wrong door, so it was refused.' };
  const t = Number(x.t);
  if (!Number.isFinite(t) || Math.abs(now - t) > LINK_WINDOW_MS) return { error: 'the clocks on the two PCs differ by more than 15 minutes, or the message is an old copy. Set both clocks to the right time (Windows: Settings > Time > Sync now).' };
  const id = requestId(box);
  if (!seen.take(id, now)) return { error: 'that message was already taken once, so the copy was refused.' };
  return { body: x.body && typeof x.body === 'object' ? (x.body as Record<string, unknown>) : {}, id };
}

/** An answer (JSON) or one event of a stream, tied to its request and its place in the stream. */
export const sealAnswer = (keys: Buffer, id: string, n: number, value: unknown) => seal(toHost(keys), Buffer.from(JSON.stringify(value)), `answer|${id}|${n}`);
export function openAnswer(keys: Buffer, id: string, n: number, box: unknown): unknown {
  const plain = typeof box === 'string' ? open(toHost(keys), box, `answer|${id}|${n}`) : null;
  if (!plain) throw new Error('an answer on the link could not be opened (changed on the way, or out of order), so it was refused.');
  return JSON.parse(plain.toString());
}

/** The largest picture a PC sends back (src/jobrun/pictureback.ts refuses more). */
export const PICTURE_MOST = 20 * 2 ** 20;
/** The largest block of a sealed stream, and of a plain sealed answer: a picture, as letters, sealed, as letters again, and room. */
export const LINK_BLOCK_MOST = Math.ceil(PICTURE_MOST * (4 / 3) * (4 / 3)) + (1 << 20);
/** A plain answer whose body goes quiet this long after it began is given up. */
export const LINK_BODY_QUIET_MS = 60_000;

/** Why a linked PC's answer was not read to its end: too big, or it went quiet. */
export class AnswerCut extends Error {
  readonly why: 'big' | 'quiet';
  constructor(message: string, why: 'big' | 'quiet') {
    super(message);
    this.why = why;
  }
}

/**
 * A linked PC's plain answer read as text, never more than `most` bytes, and given up when nothing comes for
 * `quietMs` (U1: whatever answers at that address could otherwise fill this PC's memory until Stop).
 */
export async function readCapped(res: Response, most = LINK_BLOCK_MOST, quietMs = LINK_BODY_QUIET_MS): Promise<string> {
  return (await readCappedBytes(res, most, quietMs)).toString();
}
/** As readCapped, as bytes (a piece of a clip). */
export async function readCappedBytes(res: Response, most = LINK_BLOCK_MOST, quietMs = LINK_BODY_QUIET_MS): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0);
  const said = Number(res.headers.get('content-length'));
  if (Number.isFinite(said) && said > most) {
    await res.body.cancel().catch(() => undefined);
    throw new AnswerCut('the answer was larger than any it could be, so it was refused.', 'big');
  }
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const quiet = new Promise<'quiet'>(ok => (timer = setTimeout(() => ok('quiet'), quietMs)));
    const got = await Promise.race([reader.read(), quiet]).finally(() => clearTimeout(timer));
    if (got === 'quiet') {
      await reader.cancel().catch(() => undefined);
      throw new AnswerCut('the answer went quiet part way through.', 'quiet');
    }
    if (got.done) break;
    size += got.value.byteLength;
    if (size > most) {
      await reader.cancel().catch(() => undefined);
      throw new AnswerCut('the answer ran on past the largest one it could be, so it was refused.', 'big');
    }
    parts.push(got.value);
  }
  return Buffer.concat(parts);
}

/** One sealed event of a stream, as written on the wire: its name and data are inside the box. */
export const sealedEvent = (keys: Buffer, id: string, n: number, event: string, data: unknown) => `event: e\ndata: ${JSON.stringify({ box: sealAnswer(keys, id, n, { event, data }) })}\n\n`;

/** A stream's bytes as they came on the link (sealed) and once opened (src/delivery.ts). */
export interface StreamBytes {
  wire: number;
  opened: number;
}

/**
 * The host's side of a stream: the sealed events are opened in order and passed on as plain ones, so the readers
 * (share.readStream, the picture reader) stay as they are. Anything that does not open ends the stream with an error.
 * `count`, when given, adds up the bytes as they came and as they were passed on.
 */
export function openStream(keys: Buffer, id: string, body: ReadableStream<Uint8Array>, count?: StreamBytes): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  let buf = '';
  let n = 0;
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, out) {
      if (count) count.wire += chunk.byteLength;
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        // A comment line ("still working") carries nothing: passed on so the reader's clock starts again.
        if (block.startsWith(':')) {
          out.enqueue(enc.encode(`${block}\n\n`));
          continue;
        }
        let ev: { event?: unknown; data?: unknown };
        try {
          const raw = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? '{}') as { box?: unknown };
          ev = openAnswer(keys, id, ++n, raw.box) as typeof ev;
        } catch (e) {
          out.enqueue(enc.encode(`event: error\ndata: ${JSON.stringify({ text: (e as Error).message })}\n\n`));
          return out.terminate();
        }
        const plain = enc.encode(`event: ${String(ev.event).replace(/\W/g, '')}\ndata: ${JSON.stringify(ev.data ?? {})}\n\n`);
        if (count) count.opened += plain.byteLength;
        out.enqueue(plain);
      }
      // One block is at most a sealed picture: what runs on past that without ending a block is refused before it is held (L-01).
      if (buf.length > LINK_BLOCK_MOST) {
        buf = '';
        out.enqueue(enc.encode(`event: error\ndata: ${JSON.stringify({ text: 'an answer on the link ran on past the largest one it could be, so it was refused.' })}\n\n`));
        return out.terminate();
      }
    },
  }));
}

/** Link keys as kept in a settings file, and back (null when missing or not 64 bytes). */
export const keysText = (keys: Buffer) => b64(keys);

/**
 * Linking again from a PC already linked: it proves it holds the old link's keys by sealing the new ask's public key
 * with them. Only then does the new link take over the old one (and its restore points); a PC that only knows the
 * setup code and the old PC's id gets a link of its own, beside it.
 */
export const takeOverProof = (oldKeys: Buffer, pub: string) => seal(toNode(oldKeys), Buffer.from(`take-over|${pub}`), 'take-over');
export function takeOverProven(oldKeys: Buffer, pub: string, proof: unknown): boolean {
  if (typeof proof !== 'string') return false;
  return open(toNode(oldKeys), proof, 'take-over')?.toString() === `take-over|${pub}`;
}
/**
 * The node's half: it took over the old link (it checked the host's proof), and says so sealed with that link's keys,
 * node to host. The host lets a new link take over a card of the same id only with this: ids are not secret (every
 * whoami and hello says them), so a PC that answers with another's id does not push that PC's card off.
 */
export const tookOverProof = (oldKeys: Buffer, pub: string) => seal(toHost(oldKeys), Buffer.from(`took-over|${pub}`), 'took-over');
export function tookOverProven(oldKeys: Buffer | null, pub: string, proof: unknown): boolean {
  if (!oldKeys || typeof proof !== 'string') return false;
  return open(toHost(oldKeys), proof, 'took-over')?.toString() === `took-over|${pub}`;
}
export function keysOf(text: unknown): Buffer | null {
  const k = unb64(text);
  return k.length === 64 ? k : null;
}
