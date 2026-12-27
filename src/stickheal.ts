// Healing a Bootable USB stick minted again: the stick has a new identity (and so a new PC id), but the box it runs on is
// the same. That box is known by the stick's own record on this PC's list (Mint over the old stick keeps the PC it was
// linked as), by its network card (the MAC this PC saved for it, for wake-on-LAN), or by its address (the router gave
// it the same one), and the linked PC saved for it is the one the stick takes over: its name, photo, hires and jobs move
// to the new id, and no second card is left behind. The address alone is taken only when the person picks that PC (two
// sticks can swap addresses). Only a stick minted with this PC's admin key is healed (src/jobrun/linking.ts). Tested in
// test/stickheal.test.ts and test/stickswap.test.ts.
import { cleanMac } from './wake.ts';
import * as adminkey from './adminkey.ts';
import * as usbadmin from './usbadmin.ts';

/**
 * Whether what a PC says of itself (its /worker/whoami) is a stick minted by this admin and still on its list (not
 * marked lost). Proof comes later: linking with the admin key needs the stick's own signature (src/link.ts).
 */
export function ownStick(who: Record<string, unknown>, usb: usbadmin.UsbRecords): boolean {
  if (!usb.key || who.app !== 'smart-manager' || who.usb !== true) return false;
  const tag = adminkey.keyTag(usb.key.pub);
  return !!tag && Array.isArray(who.admin) && who.admin.includes(tag) && !!usbadmin.stickPubOf(usb, adminkey.cleanStickId(who.stick));
}

/**
 * How a stick was shown to be the box of a linked PC: its own record on the stick list names that PC ('record'), its
 * network card is the one saved for that PC ('card'), or only the address it answers at ('address').
 */
export type HealBy = 'record' | 'card' | 'address';

/**
 * What is known of a stick that just answered: its address, its network card (read from the ARP table, or null), the id
 * it is linked as now (Add), the id its whoami says, and the linked PCs its own record on the stick list names (namedBy).
 */
export interface HealAt {
  url: string;
  mac: string | null;
  newId?: string;
  whoId?: string;
  named?: ReadonlySet<string>;
}

/** The linked PCs a stick's own record on this PC's list names: the one it is linked as, and the one it was minted over. */
export function namedBy(usb: Pick<usbadmin.UsbRecords, 'sticks'>, stickId: string): Set<string> {
  return new Set(stickId ? usb.sticks.filter(x => x.id === stickId).flatMap(x => [x.pc, x.was]).filter((x): x is string => !!x) : []);
}

/**
 * The linked PC a stick just found takes over, and how it was shown to be that PC's box, or null. Never when the stick
 * says the id of a PC linked here: that PC moved (the router gave two sticks each other's addresses, and each keeps its
 * own card). Else the PC its own record names; else the one with its network card; last the one saved at its address,
 * and only when no network card says otherwise (both known and not the same: another box). The address alone is weak,
 * so Add takes over by it only when the person picked that PC (src/jobrun/linking.ts).
 */
export function healTarget<T extends { id: string; url: string; mac?: string }>(remotes: readonly T[], at: HealAt, wasStick: (r: T) => boolean = () => true): { card: T; by: HealBy } | null {
  const known = new Set(remotes.map(r => r.id));
  if ((!!at.whoId && known.has(at.whoId)) || (!!at.newId && known.has(at.newId))) return null;
  // Only a linked stick is taken over: one box can also start Windows with its own TOMLIN, at the same address and with
  // the same network card, and that link is another PC's, kept as it is.
  const sticks = remotes.filter(r => r.id !== at.newId && wasStick(r));
  const named = sticks.find(r => !!at.named?.has(r.id));
  if (named) return { card: named, by: 'record' };
  const mac = cleanMac(at.mac);
  const sameCard = mac ? sticks.filter(r => cleanMac(r.mac) === mac) : [];
  const byCard = sameCard.find(r => r.url === at.url) ?? sameCard[0];
  if (byCard) return { card: byCard, by: 'card' };
  const there = sticks.find(r => r.url === at.url);
  const saved = cleanMac(there?.mac);
  return there && !(mac && saved && saved !== mac) ? { card: there, by: 'address' } : null;
}

/** Whether a linked PC is a Bootable USB node: it said so in its hellos (kept with the link), or it was linked from one of this admin's sticks. */
export function wasStick(r: { id: string; usb?: boolean }, usb: Pick<usbadmin.UsbRecords, 'sticks'>): boolean {
  return r.usb === true || usb.sticks.some(x => x.pc === r.id || x.was === r.id);
}

/** A stick record's kind of system: TOMLIN on the PC's own drive, or a live stick; '' when there is no record. */
const kindOf = (s: usbadmin.StickRecord | undefined): string => (s ? (usbadmin.onDrive(s) ? 'drive' : 'live') : '');

/**
 * Whether the stick `stickId` may take over the linked PC `pcId` as its box: not when their records on this PC's list
 * say one is a live stick and the other TOMLIN on the box's own drive. Those are two systems on one box, as Windows and a
 * stick are, and each keeps its own card. True when either has no record (as before).
 */
export function sameKind(usb: Pick<usbadmin.UsbRecords, 'sticks'>, stickId: string, pcId: string): boolean {
  const a = kindOf(stickId ? usb.sticks.find(s => s.id === stickId) : undefined);
  const b = kindOf(usb.sticks.find(s => s.pc === pcId) ?? usb.sticks.find(s => s.was === pcId));
  return !a || !b || a === b;
}

/** A PC's own id as its whoami says it, or '' from an older TOMLIN, which does not say. */
export const whoamiId = (who: Record<string, unknown>): string => (typeof who.id === 'string' && /^[0-9a-f]{8}$/.test(who.id) ? who.id : '');

/**
 * Which of the PCs linked at one address is the system answering there now. One box can start two: Windows with its own
 * TOMLIN and a Bootable USB stick, both given the same address by the router (one network card). By its own id when it
 * says one; a stick with a new id (started again with its links gone, or minted again) is the stick linked there; an
 * older TOMLIN that says no id is the one of its kind (a stick, or not), as before. undefined: another system, not linked
 * from here yet (a TOMLIN with an id no link here has may still be one linked before ids were kept: the scan asks it
 * over that link's keys), or a PC linked here at another address (`knownIds`: the ids of every linked PC), which moved.
 */
export function systemAt<T extends { id: string }>(atUrl: readonly T[], who: Record<string, unknown>, isStick: (r: T) => boolean, knownIds: ReadonlySet<string>): T | undefined {
  const id = whoamiId(who);
  const byId = id ? atUrl.find(r => r.id === id) : undefined;
  if (byId) return byId;
  // A linked PC's own id, with no link at this address: that PC moved here (two sticks the router gave each other's
  // addresses), and the link saved here is another PC's.
  if (id && knownIds.has(id)) return undefined;
  if (who.usb === true) return atUrl.find(isStick);
  return id ? undefined : atUrl.find(r => !isStick(r));
}

/** What Find PCs on my network says on another system at the address of a linked PC (the same box, started the other way). */
export const sharedWords = (name: string) => `Same address as "${name}": this is another system on that PC. Link it too, and each one is used when it is the one running.`;

/** What Find PCs on my network says on a stick that is another linked PC minted again, with how that PC was known. */
export const healWords = (name: string, by: HealBy) =>
  `Minted again on "${name}" (${by === 'record' ? 'the stick list names it' : by === 'card' ? 'the same network card' : 'the same address'}): press Add to put it back as "${name}", with its staff.`;
