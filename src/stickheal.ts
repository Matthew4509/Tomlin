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
export function healTarget<T extends { id: string; url: string; mac?: string }>(remotes: readonly T[], url: string, mac: string | null, newId?: string): T | undefined {
  const at = remotes.find(r => r.url === url && r.id !== newId);
  if (at) return at;
  const card = cleanMac(mac);
  return card ? remotes.find(r => r.id !== newId && cleanMac(r.mac) === card) : undefined;
}

/** What Find PCs on my network says on a stick that is another linked PC minted again. */
export const healWords = (name: string, byCard: boolean) =>
  `Minted again on "${name}" (${byCard ? 'the same network card' : 'the same address'}): press Add to put it back as "${name}", with its staff.`;
