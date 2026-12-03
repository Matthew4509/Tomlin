// Installed nodes, phase 2's first part: on a PC with Debian installed, the installer (tools/installnode.ts, run from
// the install stick) writes the PC's own tomlin-node.json. An install stick is a Bootable USB stick minted with an
// install key beside its usual config (src/usbmint.ts `install`): booted, it is a live node as before; plugged into an
// installed Debian, it installs. The PC gets an identity made there for it alone, the admin's public key and ticks
// from the stick, and the stick's voucher for its identity (src/installkey.ts). It is then a node as a stick node is
// (src/usbnode.ts reads the file), shown to the admin as waiting until the owner approves it.
import { cleanIdentity, type StickIdentity } from './adminkey.ts';
import { cleanName, installedIdentity } from './installkey.ts';
import { cleanStick, type StickConfig } from './usbnode.ts';

/** The install key on an install stick's tomlin-node.json, or null (a plain Bootable USB stick). */
export function installKeyOf(raw: unknown): StickIdentity | null {
  return cleanIdentity((raw as { install?: unknown } | null)?.install);
}

/**
 * The installed PC's tomlin-node.json, from its install stick's (`raw`), or why not. `pcName`: what the PC is called
 * (its hostname, by default). The stick's own identity and install key are never copied: the PC gets its own.
 */
export function installedConfig(raw: unknown, pcName: string, now = new Date()): StickConfig | { error: string } {
  const stick = cleanStick(raw);
  if (!stick) return { error: 'the stick has no TOMLIN node config (tomlin/tomlin-node.json): mint it again on the admin PC' };
  const key = installKeyOf(raw);
  if (!key) return { error: 'this stick was minted as a live stick, not an install stick: mint it again with Install ticked' };
  const name = cleanName(pcName) || 'Installed PC';
  const made = installedIdentity(key, stick.adminPub, name, now);
  return { ...stick, stick: made.stick, name, minted: now.toISOString(), voucher: made.voucher };
}
