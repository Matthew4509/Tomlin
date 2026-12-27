// Installed nodes (PLAN-INSTALLED-NODE.md, phase 1): who may join, as plain parts (tested in test/installkey.test.ts).
//
// - The admin PC mints an INSTALL STICK: an identity of its own (src/adminkey.ts newStick) on the admin's list, until the
//   admin deactivates it. Its private key is on the stick only; the admin keeps its public key.
// - A PC with Debian installed runs the stick's installer. The PC makes its OWN key pair, and the stick signs it: a
//   voucher ("installed by stick X, this key, this name, at this time"). The voucher is all the stick gives the PC.
// - The PC shows its voucher to the admin. The admin checks the stick is on its list and not deactivated, and that the
//   signature is right, then puts the PC on its waiting list. Nothing more happens until the owner APPROVES that PC, one
//   at a time, on the admin PC.
// - Approved, the PC is on the admin's list by its own key: from then on it links by proving that key (it signs what the
//   admin sends), with no stick and no voucher. Deactivating the stick stops new PCs from it; the PCs already approved
//   are not touched (each can be removed on its own).
// - A copied voucher is of no use: linking needs the PC's private key, which never leaves that PC.
import { cleanPub, cleanStickId, newStick, signedBy, signWith, type StickIdentity } from './adminkey.ts';
import { cleanName as anyName } from './share.ts';

/** An install stick as the admin keeps it. */
export interface InstallStick {
  id: string;
  pub: string;
  /** What the owner calls it ("Install stick 1"). */
  label: string;
  made: string;
  /** Deactivated by the owner: no new PC from it is listed. */
  off?: string;
}

/** What an installed PC shows the admin: its own public key, signed by the stick that installed it. */
export interface Voucher {
  stick: string;
  /** The PC's own identity: its id (as a stick's, src/adminkey.ts) and public key. */
  id: string;
  pc: string;
  name: string;
  at: string;
  sig: string;
}

/** A PC waiting for the owner's yes. */
export interface Waiting {
  id: string;
  pc: string;
  stick: string;
  name: string;
  /** Where it was seen (its address on the home network), for the owner to tell PCs apart. */
  where: string;
  seen: string;
}

/** A PC the owner approved: on the list by its own key. */
export interface Approved {
  id: string;
  pc: string;
  stick: string;
  name: string;
  approved: string;
}

export interface InstallState {
  sticks: InstallStick[];
  waiting: Waiting[];
  approved: Approved[];
}

/**
 * Whether Mint may make an install stick. Off until an install on a real Debian PC has been tested: the tick is shown
 * greyed with NOT_READY_WORDS, and a mint asking for one is refused.
 */
export const INSTALL_STICKS_READY = true;
export const NOT_READY_WORDS = 'not available yet: installing on a Debian PC is still being tested';

export const NO_INSTALLS: InstallState = { sticks: [], waiting: [], approved: [] };

/** At most this many PCs wait at once; the oldest goes first. */
export const WAITING_MAX = 50;
/** A PC not seen again for this long leaves the waiting list (it can show its voucher again). */
export const WAITING_DAYS = 14;

/** The words a voucher signs: fixed, so nothing in it can be read two ways. */
export const voucherWords = (v: Omit<Voucher, 'sig'>) => `tomlin install v1|${v.stick}|${v.id}|${v.pc}|${v.name}|${v.at}`;

/** A PC name as kept: printable, 1 to 40 characters. */
export const cleanName = (x: unknown): string => (typeof x === 'string' ? anyName(x) : '');

/** The stick signs the PC's identity (run by the installer on the stick, with the stick's private key). */
export function makeVoucher(stick: { id: string; priv: string }, pc: { id: string; pub: string }, name: string, at = new Date().toISOString()): Voucher {
  const v = { stick: stick.id, id: pc.id, pc: pc.pub, name: cleanName(name) || 'Installed PC', at };
  return { ...v, sig: signWith(stick.priv, voucherWords(v)) };
}

/** A voucher as received, made safe; null when it is not one. */
export function cleanVoucher(x: unknown): Voucher | null {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const v = { stick: cleanStickId(o.stick), id: cleanStickId(o.id), pc: cleanPub(o.pc), name: cleanName(o.name), at: typeof o.at === 'string' && !Number.isNaN(Date.parse(o.at)) ? o.at : '' };
  return v.stick && v.id && v.pc && v.name && v.at && typeof o.sig === 'string' ? { ...v, sig: o.sig } : null;
}

/** Why the admin will not list this PC ('' when it goes on the waiting list, or is approved already). */
export function voucherWhy(s: InstallState, raw: unknown): string {
  const v = cleanVoucher(raw);
  if (!v) return 'it did not send an install voucher';
  const stick = s.sticks.find(k => k.id === v.stick);
  if (!stick) return 'it was installed by a stick this PC did not make';
  if (!signedBy(stick.pub, voucherWords(v), v.sig)) return 'its voucher is not signed by that stick';
  // Approved already: it links by its own key, whatever became of the stick since.
  if (s.approved.some(a => a.pc === v.pc)) return '';
  if (stick.off) return `it was installed by "${stick.label}", which was deactivated on ${stick.off.slice(0, 10)}`;
  return '';
}

/** `s` with a PC that showed a good voucher at `where`: waiting (seen again: its time renewed), or as it was. */
export function seen(s: InstallState, raw: unknown, where: string, now = new Date()): InstallState {
  if (voucherWhy(s, raw)) return s;
  const v = cleanVoucher(raw)!;
  if (s.approved.some(a => a.pc === v.pc)) return s;
  const fresh = (w: Waiting) => now.getTime() - Date.parse(w.seen) <= WAITING_DAYS * 864e5;
  const others = s.waiting.filter(w => w.pc !== v.pc && fresh(w));
  const w: Waiting = { id: v.id, pc: v.pc, stick: v.stick, name: v.name, where: where.slice(0, 60), seen: now.toISOString() };
  return { ...s, waiting: [...others, w].slice(-WAITING_MAX) };
}

/** The owner's yes for ONE waiting PC (by its key): it moves to the approved list. */
export function approve(s: InstallState, pc: string, now = new Date()): InstallState | { error: string } {
  const w = s.waiting.find(x => x.pc === pc);
  if (!w) return { error: 'that PC is not waiting any more: it may have been approved or turned away already' };
  const stick = s.sticks.find(k => k.id === w.stick);
  if (!stick || stick.off) return { error: 'the stick that installed it was deactivated since, so it cannot be approved' };
  return { ...s, waiting: s.waiting.filter(x => x.pc !== pc), approved: [...s.approved, { id: w.id, pc, stick: w.stick, name: w.name, approved: now.toISOString() }] };
}

/** The owner's no: off the waiting list (it may show its voucher again later, and wait again). */
export const turnAway = (s: InstallState, pc: string): InstallState => ({ ...s, waiting: s.waiting.filter(x => x.pc !== pc) });

/** An approved PC removed: it must be installed again (or its voucher shown and approved again) to come back. */
export const removePc = (s: InstallState, pc: string): InstallState => ({ ...s, approved: s.approved.filter(x => x.pc !== pc) });

/** A stick deactivated: no new PC from it; the PCs waiting from it go, the approved ones stay. */
export function deactivate(s: InstallState, stick: string, now = new Date()): InstallState {
  return { ...s, sticks: s.sticks.map(k => (k.id === stick && !k.off ? { ...k, off: now.toISOString() } : k)), waiting: s.waiting.filter(w => w.stick !== stick) };
}

/** The words an approved PC signs to link: the admin's fresh challenge, so a recorded answer cannot be sent again. */
export const proofWords = (challenge: string, pc: string) => `tomlin installed pc v1|${challenge}|${pc}`;

/** Whether `pc` is approved and proved its key by signing `challenge`. */
export function provedPc(s: InstallState, pc: string, challenge: string, sig: unknown): boolean {
  return /^[\w-]{32,}$/.test(challenge) && s.approved.some(a => a.pc === pc) && signedBy(pc, proofWords(challenge, pc), sig);
}

/** Kept state made safe: anything that does not read as one is dropped. */
export function cleanInstalls(x: unknown): InstallState {
  const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
  const arr = (v: unknown) => (Array.isArray(v) ? v : []) as Record<string, unknown>[];
  const date = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : '');
  return {
    sticks: arr(o.sticks).map(k => ({ id: cleanStickId(k.id), pub: cleanPub(k.pub), label: cleanName(k.label) || 'Install stick', made: date(k.made), ...(date(k.off) ? { off: date(k.off) } : {}) })).filter(k => k.id && k.pub && k.made),
    waiting: arr(o.waiting).map(w => ({ id: cleanStickId(w.id), pc: cleanPub(w.pc), stick: cleanStickId(w.stick), name: cleanName(w.name), where: String(w.where ?? '').slice(0, 60), seen: date(w.seen) })).filter(w => w.id && w.pc && w.stick && w.name && w.seen).slice(-WAITING_MAX),
    approved: arr(o.approved).map(a => ({ id: cleanStickId(a.id), pc: cleanPub(a.pc), stick: cleanStickId(a.stick), name: cleanName(a.name), approved: date(a.approved) })).filter(a => a.id && a.pc && a.stick && a.name && a.approved),
  };
}

/**
 * What the installer writes on the PC (as a stick's tomlin-node.json, src/usbnode.ts, so the node runs as a stick node
 * does): an identity made here for this PC alone, the admin's public key, and the stick's voucher for that identity.
 * The install stick's private key signs and stays on the stick.
 */
export function installedIdentity(stick: { id: string; priv: string }, adminPub: string, pcName: string, now = new Date()): { stick: StickIdentity; voucher: Voucher; adminPub: string } {
  const me = newStick();
  return { stick: me, voucher: makeVoucher(stick, me, pcName, now.toISOString()), adminPub };
}

/** The admin's record for an approved PC: on its list as a stick is (src/usbadmin.ts), linked by its own key. */
export const approvedRecord = (a: Approved) => ({ id: a.id, pub: a.pc, at: a.approved, drive: 'installed', name: a.name });

/** Where the admin keeps its install sticks, waiting PCs and approved PCs (beside usb.json). */
export const INSTALLS_FILE = 'installs.json';

/** A new install stick: its record for the admin's list, and the identity to write onto the stick (its private key stays there). */
export function newInstallStick(label: string, now = new Date()): { record: InstallStick; identity: StickIdentity } {
  const identity = newStick();
  return { record: { id: identity.id, pub: identity.pub, label: cleanName(label) || 'Install stick', made: now.toISOString() }, identity };
}
