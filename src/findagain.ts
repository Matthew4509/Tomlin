// Finding a linked PC again after it moved: the router gave it another address, so the saved one answers no more and
// its card said "Off: not answering" for good. "Find it on my network" scans the home network (as Find PCs on my network
// does), puts the TOMLIN PCs found in order, most likely first, and asks each over this PC's own sealed link to it: only
// the same PC holds that link's keys, so only it can answer. The first that does is that PC, and only its address is
// saved; nothing is linked again, so no setup code is needed and its chats, staff and settings stay as they were.
// Wired in src/jobrun/linking.ts (action "find-again"); the plain parts are tested in test/findagain.test.ts.
import { execFile } from 'node:child_process';
import { cleanMac, ipOf } from './wake.ts';

/** A TOMLIN PC that answered the scan: where, and the name it gives itself. */
export interface Found {
  url: string;
  name: string;
}

/** The saved link, as far as finding it goes. */
export interface Was {
  url: string;
  name: string;
  computer?: string;
  mac?: string;
}

/** Addresses asked over the link at most: each is one sealed hello, a few seconds at worst. */
export const MAX_TRIES = 16;

/** The IPv4 address the ARP table (the text of `arp -a`) holds for this network card, or null. */
export function ipForMac(arp: string, mac: string | undefined): string | null {
  const want = cleanMac(mac);
  if (!want) return null;
  for (const line of arp.split(/\r?\n/)) {
    const [a, b] = line.trim().split(/\s+/);
    if (a && /^\d{1,3}(\.\d{1,3}){3}$/.test(a) && cleanMac(b) === want) return a;
  }
  return null;
}

const portOf = (url: string): string => {
  try {
    return new URL(url).port;
  } catch {
    return '';
  }
};
const lastPart = (url: string): number => Number(ipOf(url)?.split('.')[3] ?? NaN);

/**
 * The addresses to ask, most likely first: the one its network card is at now (the ARP table, read after the scan),
 * then a PC giving the same name, then the rest; within each, the same port first, then the nearest address to the old
 * one (a router most often gives the next free one). Its old address is left out (it does not answer), and at most
 * MAX_TRIES are asked. Every one is still proved over the link: the order only makes the right one come sooner.
 */
export function rankFound(was: Was, found: Found[], macIp: string | null): string[] {
  const names = [was.name, was.computer].filter((x): x is string => !!x).map(x => x.trim().toLowerCase());
  const port = portOf(was.url);
  const old = lastPart(was.url);
  const score = (f: Found): number[] => [
    macIp && ipOf(f.url) === macIp ? 0 : 1,
    names.includes(f.name.trim().toLowerCase()) ? 0 : 1,
    portOf(f.url) === port ? 0 : 1,
    Number.isFinite(old) && Number.isFinite(lastPart(f.url)) ? Math.abs(lastPart(f.url) - old) : 999,
    // Two as near: the lower address first, so the order never hangs on which answered the scan first.
    Number.isFinite(lastPart(f.url)) ? lastPart(f.url) : 999,
  ];
  const seen = new Set<string>();
  return found
    .filter(f => f.url !== was.url && !seen.has(f.url) && seen.add(f.url))
    .map(f => ({ url: f.url, s: score(f) }))
    .sort((a, b) => a.s.reduce((n, v, i) => n || v - b.s[i], 0))
    .slice(0, MAX_TRIES)
    .map(x => x.url);
}

const where = (url: string) => url.replace(/^https?:\/\//, '');

/** Said when it was found and its new address saved. */
export function foundWords(name: string, from: string, to: string): string {
  return `Found "${name}" at its new address, ${where(to)} (it was ${where(from)}), and connected to it again. Its chats, staff and settings are as they were. To stop it moving again, give it a fixed address in your router (often called a DHCP reservation).`;
}

/**
 * Said when no PC on the home network proved to be it. `others` are the PCs that answered and are already linked here as
 * another PC (by that link's name and address): they are named, never counted as strangers, so the words never read as if
 * a PC both is and is not the one searched for (three PCs can all be called "Worker PC").
 */
export function notFoundWords(name: string, tomlins: number, others: readonly { name: string; url: string }[] = []): string {
  const strangers = Math.max(0, tomlins - others.length);
  const known = others.map(o => `${where(o.url)} is already linked here as "${o.name}"`);
  const strangerPart = strangers === 0 ? '' : strangers === 1 ? `${known.length ? 'one other' : 'one'} TOMLIN PC answered, but it is not "${name}"` : `${strangers} ${known.length ? 'other ' : ''}TOMLIN PCs answered, but none of them is "${name}"`;
  const parts = [...known, strangerPart].filter(Boolean);
  const said = parts.join('; ');
  const seen = tomlins === 0 ? 'No TOMLIN PC answered on your home network' : `${said.charAt(0).toUpperCase()}${said.slice(1)}`;
  return `${seen}. Check that "${name}" is switched on, awake and plugged into the network, and that TOMLIN is running there, then press Find it on my network again.`;
}

/**
 * Said when the PC was a Bootable USB stick of this admin's that was minted again (a new identity, so the old link was
 * refused) and it was linked again with the admin key: no setup code, and its staff stay on it.
 */
export function repairedWords(name: string): string {
  return `Repaired. "${name}" was started from a stick minted again, so its old link no longer worked; it is linked again with this PC's admin key, with its staff as they were.`;
}

/**
 * Said when the PC is the same Bootable USB stick of this admin's, started again with its links gone (a stick with no
 * persistent partition keeps none over a power-off), and it was linked again with the admin key.
 */
export function restartedWords(name: string): string {
  return `Repaired. "${name}" was started again from its stick and had lost its link to this PC (a stick with no persistent partition keeps no links over a power-off); it is linked again with this PC's admin key, with its staff as they were.`;
}

/** Said when the PC answers but refuses this PC's link, and it is not a stick this PC minted: only linking it again helps. */
export function cannotRepairWords(name: string): string {
  return `"${name}" answers, but it no longer knows this PC, and it was not started from a stick minted by this PC, so it cannot be repaired from here. Link it again: Find PCs on my network, then its setup code.`;
}

/** Find PCs on my network: a linked PC found at a new address (its own id, proved over its link): Repair saves it there. */
export function movedWords(name: string, from: string): string {
  return `This is "${name}", linked at ${where(from)}: the router gave it a new address. Press Repair to connect to it here, with its chats, staff and settings as they were.`;
}

/** Find PCs on my network: a linked PC (its own id says so) whose link no longer works there, at its address or a new one. */
export function relinkWords(name: string, from: string, here: string): string {
  return `This is "${name}"${from !== here ? `, linked at ${where(from)}` : ''}, but it no longer accepts this PC's link (TOMLIN set up again there, or the link removed there). Type its setup code (shown on that PC, on This PC) and press Link again: its chats, staff and settings stay.`;
}

/** Find PCs on my network: a stick of this admin's that no longer accepts its link (started again with its links gone). */
export function stickAgainWords(name: string): string {
  return `This is "${name}", started again from its stick with its links gone. Press Add to link it again with this PC's admin key: no setup code, and its staff stay on it.`;
}

/**
 * Find PCs on my network, and Add: a stick made with this PC's admin key whose own key is not on this PC's list of sticks
 * (taken off the list), or is marked lost there. A stick carries nothing signed by the admin key, so it cannot show it
 * was minted here; no setup code links it either. Minting it again here puts it back on the list, and it links with none.
 */
export function stickGoneWords(lost: boolean): string {
  return lost
    ? 'This stick was made with this PC\'s admin key, but it is marked lost here (Settings, Bootable USB), so it is not linked. To use it again, plug it into this PC and press Mint (Settings, Bootable USB): it then links with no code.'
    : 'This stick was made with this PC\'s admin key, but it is no longer on this PC\'s list of sticks (Settings, Bootable USB), so it cannot link itself, and no setup code links it. Plug it into this PC and press Mint (Settings, Bootable USB): it then links with no code.';
}

/** Find PCs on my network: a TOMLIN too old to make the encrypted link: updating it is the next step. */
export function olderWords(version: string): string {
  return `Runs an older TOMLIN (${version || 'before 2.0.26'}), which cannot make the encrypted link. Update TOMLIN there (copy the newest zip to that PC and run its Install TOMLIN.cmd), then press Find PCs on my network again.`;
}

/** The ARP table as text (`arp -a`), or '' when it cannot be read. */
export function readArp(): Promise<string> {
  return new Promise(resolve => execFile('arp', ['-a'], { windowsHide: true, timeout: 5000 }, (err, out) => resolve(err ? '' : String(out))));
}
