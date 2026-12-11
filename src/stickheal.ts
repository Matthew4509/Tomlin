// Healing a Bootable USB stick minted again: the stick has a new identity (and so a new PC id), but the box it runs on is
// the same. That box is known by its address (the router gave it the same one) or by its network card (the MAC this
// PC saved for it, for wake-on-LAN), and the linked PC saved for it is the one the stick takes over: its name, photo,
// hires and jobs move to the new id, and no second card is left behind. Only a stick minted with this PC's admin key is
// healed (src/jobrun/linking.ts). Tested in test/stickheal.test.ts.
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
 * The linked PC a stick just found at `url` with network card `mac` takes over, or undefined: the one saved at that
 * address, else the one with that network card (another linked PC is never named by a card it does not have).
 */
export function healTarget<T extends { id: string; url: string; mac?: string }>(remotes: readonly T[], url: string, mac: string | null, newId?: string, wasStick: (r: T) => boolean = () => true): T | undefined {
  // Only a linked stick is taken over: one box can also start Windows with its own TOMLIN, at the same address and with
  // the same network card, and that link is another PC's, kept as it is.
  remotes = remotes.filter(wasStick);
  const at = remotes.find(r => r.url === url && r.id !== newId);
  if (at) return at;
  const card = cleanMac(mac);
  return card ? remotes.find(r => r.id !== newId && cleanMac(r.mac) === card) : undefined;
}

/** Whether a linked PC is a Bootable USB node: it said so in its hellos (kept with the link), or it was linked from one of this admin's sticks. */
export function wasStick(r: { id: string; usb?: boolean }, usb: Pick<usbadmin.UsbRecords, 'sticks'>): boolean {
  return r.usb === true || usb.sticks.some(x => x.pc === r.id || x.was === r.id);
}

/** A PC's own id as its whoami says it, or '' from an older TOMLIN, which does not say. */
export const whoamiId = (who: Record<string, unknown>): string => (typeof who.id === 'string' && /^[0-9a-f]{8}$/.test(who.id) ? who.id : '');

/**
 * Which of the PCs linked at one address is the system answering there now. One box can start two: Windows with its own
 * TOMLIN and a Bootable USB stick, both given the same address by the router (one network card). By its own id when it
 * says one; a stick with a new id (started again with its links gone, or minted again) is the stick linked there; an
 * older TOMLIN that says no id is the one of its kind (a stick, or not), as before. undefined: another system, not linked
 * from here yet (a TOMLIN with an id no link here has may still be one linked before ids were kept: the scan asks it
 * over that link's keys).
 */
export function systemAt<T extends { id: string }>(atUrl: readonly T[], who: Record<string, unknown>, isStick: (r: T) => boolean): T | undefined {
  const id = whoamiId(who);
  const byId = id ? atUrl.find(r => r.id === id) : undefined;
  if (byId) return byId;
  if (who.usb === true) return atUrl.find(isStick);
  return id ? undefined : atUrl.find(r => !isStick(r));
}

/** What Find PCs on my network says on another system at the address of a linked PC (the same box, started the other way). */
export const sharedWords = (name: string) => `Same address as "${name}": this is another system on that PC. Link it too, and each one is used when it is the one running.`;

/** What Find PCs on my network says on a stick that is another linked PC minted again. */
export const healWords = (name: string, byCard: boolean) =>
  `Minted again on "${name}" (${byCard ? 'the same network card' : 'the same address'}): press Add to put it back as "${name}", with its staff.`;
