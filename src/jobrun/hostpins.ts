// The admin PC's side of its key (src/hostpin.ts HostKey): given to each linked PC once, with that PC's own PIN, and sent
// in place of a PIN while this PC is unlocked, so an unlocked admin PC updates, turns off or deletes models on the PCs
// linked to it with no PIN typed. Since 2.1.31 there is no typed host PIN to set here and no switch to turn the key off;
// a linked PC that holds neither asks its own PIN once, and then takes the key.
import * as hostpin from '../hostpin.ts';
import type { Remote } from '../store.ts';
import { d } from './shared.ts';
import type { Hello } from '../jobrun.ts';
import { hello, helloHooks, lastHello } from './links.ts';
import { wireFor } from './copies.ts';

/** How the key goes to a linked PC: its fresh hello, then the sealed ask (a test puts its own here). */
export const keyWire = {
  hello: (r: Remote, ms: number): Promise<Hello> => hello(r, ms),
  ask: (r: Remote, p: string, b: Record<string, unknown>): Promise<Record<string, unknown>> => wireFor(r).ask(p, b),
};

let keyP: Promise<hostpin.HostKey> | null = null;
/**
 * This PC's admin key (src/hostpin.ts HostKey): used while this PC's app lock is open, so typing the PIN that opens TOMLIN
 * here is the admin step. With no app lock here (2.2.56) the owner chose no PIN, so it is used with none, and then only
 * for what TOMLIN's own page asks (see notFromPage). The old "Manage my linked PCs with no app lock here" tick is not needed.
 */
function hostKey(): Promise<hostpin.HostKey> {
  return (keyP ??= d.store.readJson<unknown>(hostpin.KEY_FILE, null).then(raw => new hostpin.HostKey(raw, f => d.store.writeJson(hostpin.KEY_FILE, f), () => (d.appLockOn() ? !d.appLocked() : true))).catch(e => {
    keyP = null;
    throw e;
  }));
}

/**
 * The bodies of asks that came from a program on this PC rather than TOMLIN's own page (no Origin header: the server
 * refuses any other site's). With no app lock here, the key is never sent for those. A program can fake the header, so
 * this stops scripts and other tools, not a program written to get round it: the app lock is the real guard.
 */
const notPage = new WeakSet<object>();
export const notFromPage = (b: Record<string, unknown>) => void notPage.add(b);

/** The linked PCs this PC is the admin of (a guest link can never take the key). */
async function hostedPcs(): Promise<Remote[]> {
  return (await d.store.settings()).remotes.filter(r => r.role !== 'guest');
}

/**
 * What goes to one linked PC for an update, a turn-off, a delete or a permission change: this PC's key when nothing was
 * typed and that PC holds this key (`keyId`, the id it says it holds), else the PIN typed on this page for that PC
 * (`nodePin`), sent as that PC's own app lock PIN.
 * `r` (2.2.56): a PC that holds no key from this one yet, and takes one with nothing typed (hostpin.FREE_CAN), is given it
 * now, so unlocking this PC is the only PIN typed for it.
 */
export async function pinTyped(b: Record<string, unknown>, keyId = '', r?: Remote): Promise<{ hostPin: string } | { appPin: string }> {
  const typed = typeof b.nodePin === 'string' && b.nodePin ? b.nodePin : '';
  // Made and kept only while this PC is unlocked; with a shut lock nothing is sent.
  if (!typed && !(notPage.has(b) && !d.appLockOn())) {
    const k = await hostKey().catch(() => null);
    const now = k?.peek();
    if (keyId && now && now.id === keyId) return { hostPin: now.secret };
    if (k && r && r.role !== 'guest' && lastHello(r.id)?.can.includes(hostpin.FREE_CAN)) {
      const made = await k.use();
      if (made && (await giveKey(r, '', true).catch(() => false))) return { hostPin: made.secret };
    }
  }
  return { appPin: typed };
}

/**
 * Just linked as that PC's admin, with its setup code: it takes this PC's key now (security audit L-1), since a PC takes
 * one with nothing typed only in the minutes after it is linked. Later, its own PIN is typed once instead. Not for a guest
 * link, and not for a program on this PC with no app lock here (as pinTyped). True when that PC holds the key now.
 */
export async function giveKeyAtLink(r: Remote, b: Record<string, unknown>): Promise<boolean> {
  if (r.role === 'guest' || (notPage.has(b) && !d.appLockOn())) return false;
  keyDue.set(r.id, Date.now() + hostpin.FREE_MINUTES * 60_000);
  return giveDue(r, lastHello(r.id));
}

/**
 * The PCs just linked that have not taken the key yet (their hello timed out, or this PC was locked): by id, until when
 * they take one with nothing typed. Each later hello tries again while that PC still says it takes one (P3-5).
 */
const keyDue = new Map<string, number>();
const giving = new Set<string>();
async function giveDue(r: Remote, h: Hello | null | undefined): Promise<boolean> {
  const until = keyDue.get(r.id);
  if (!until || Date.now() > until) {
    keyDue.delete(r.id);
    return false;
  }
  if (!h?.can.includes(hostpin.FREE_CAN) || giving.has(r.id)) return false;
  giving.add(r.id);
  try {
    const given = await giveKey(r, '', true).catch(() => false);
    if (given) keyDue.delete(r.id);
    return given;
  } finally {
    giving.delete(r.id);
  }
}
/** After each hello: a PC just linked that has not taken the key yet is given it now, while it still takes one free. */
export function keyDueHello(r: Remote, h: Hello): Promise<boolean> | undefined {
  if (keyDue.has(r.id) && !giving.has(r.id) && r.role !== 'guest') return giveDue(r, h);
  return undefined;
}
helloHooks.push((r, h) => void keyDueHello(r, h));

/** This PC's key can be sent now (this PC unlocked, or no app lock with the owner's tick): made first when there is none. */
export async function keyUsable(): Promise<boolean> {
  return !!(await (await hostKey().catch(() => null))?.use());
}

/** A linked PC took what was typed as its own PIN: the one time it is typed, the key goes to it. */
export async function ownPinTaken(sent: { hostPin: string } | { appPin: string }, r?: Remote): Promise<void> {
  // Asked fresh: its owner may have taken the key away since its last hello, and the PIN was typed for that reason.
  if ('appPin' in sent && sent.appPin && r) await giveKey(r, sent.appPin, true).catch(() => undefined);
}

/**
 * Gives one linked PC this PC's key with its own PIN (proved in the same sealed request), unless it holds this one already.
 * It takes the place of a typed host PIN an older version of this PC gave it. True when the PC holds the key now.
 */
export async function giveKey(r: Remote, nodePin: string, fresh = false): Promise<boolean> {
  const k = await (await hostKey()).use();
  if (!k || r.role === 'guest') return false;
  // `fresh`: what that PC holds is asked now, not taken from its last hello (which may be up to 30 s old).
  const h = (fresh ? null : lastHello(r.id)) ?? (await keyWire.hello(r, 5000));
  if (!h.can.includes(hostpin.CAN)) return false;
  if (h.hostKey === k.id) return true;
  await keyWire.ask(r, hostpin.SET_DOOR, { newPin: k.secret, kind: 'password', keyId: k.id, appPin: nodePin });
  void keyWire.hello(r, 3000).catch(() => undefined);
  return true;
}

/** The id of the key that PC holds from this one as it last said ('' when it holds none, or an old typed PIN). */
export const keyIdHeld = (r: Remote): string => lastHello(r.id)?.hostKey ?? '';

/** For the Network page's Admin PC row: the key, and which linked PCs hold it (as each last said). */
export async function hostPinView() {
  const k = await hostKey();
  const pcs = (await hostedPcs()).map(r => {
    const h = lastHello(r.id);
    return { id: r.id, name: r.name, heard: !!h, can: !!h?.can.includes(hostpin.CAN), free: !!h?.can.includes(hostpin.FREE_CAN), keyHeld: !!k.id && h?.hostKey === k.id };
  });
  return { pcs, key: { made: k.made, id: k.id, at: k.at, unlocked: !d.appLocked(), lock: d.appLockOn(), wasOff: k.wasOff, noLock: k.noLock } };
}

/**
 * The Network page's Admin PC actions: view; key-reset (a new key: each PC takes it the next time its own PIN is typed
 * here); key-give (to one PC with that PC's own PIN; otherwise it goes by itself the first time that PIN is typed).
 */
export async function hostPinOn(b: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  if (b.action === 'view') return { status: 200, body: await hostPinView() };
  if (b.action !== 'key-reset' && b.action !== 'key-give' && b.action !== 'no-lock') return { status: 400, body: { error: 'Unknown action.' } };
  const k = await hostKey();
  if (d.appLocked()) return { status: 423, body: { error: 'TOMLIN is locked. Open it with its PIN first: the admin key works only while this PC is unlocked.' } };
  // The owner's tick, from TOMLIN's own page only (a program on this PC cannot turn it on for itself).
  if (b.action === 'no-lock') {
    if (notPage.has(b)) return { status: 403, body: { error: "Only TOMLIN's own page can change this." } };
    await k.setNoLock(b.on === true);
    return { status: 200, body: await hostPinView() };
  }
  if (b.action === 'key-reset') {
    await k.reset();
    return { status: 200, body: await hostPinView() };
  }
  const r = (await hostedPcs()).find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  const nodePin = typeof b.nodePin === 'string' ? b.nodePin : '';
  if (notPage.has(b) && !d.appLockOn()) return { status: 403, body: { error: "Only TOMLIN's own page can give the admin key." } };
  if (!nodePin) return { status: 409, body: { error: `Type the app lock PIN of "${r.name}" (the one that opens TOMLIN there) once, so it takes this PC's admin key.`, needNodePin: true } };
  try {
    if (!(await giveKey(r, nodePin, true))) return { status: 409, body: { error: `"${r.name}" cannot hold an admin key: its TOMLIN is too old for one (update it first), or it is linked as a guest.` } };
    return { status: 200, body: { said: `"${r.name}" holds this PC's admin key now.` } };
  } catch (e) {
    const { status, said, data } = e as { status?: number; said?: string; data?: Record<string, unknown> };
    if (data?.needPin === true) return { status: 403, body: { error: said || (e as Error).message, needNodePin: true } };
    return { status: status === 400 || status === 404 || status === 429 ? status : 409, body: { error: said || (e as Error).message } };
  }
}
