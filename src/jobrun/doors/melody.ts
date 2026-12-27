// The door for "Melody on startup" switched from the admin PC (src/melodyswitch.ts): a Bootable USB stick only, for the
// admin PC it was minted for only. Also what the stick's hello says of its melody (melodyHere).
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { KEPT_AS } from '../../memlog.ts';
import { MELODY_FILE, melodyNow, melodySide, overrideOf, writeSwitch, type MelodyHello } from '../../melodyswitch.ts';
import { d } from '../shared.ts';
import type { Door } from './door.ts';
import type { NodeSide } from '../node.ts';

/** The stick's persistent part (the service's TOMLIN_STATE): root's. */
const stateDir = () => process.env.TOMLIN_STATE || '/var/lib/tomlin-node';
/** The switch's file, in TOMLIN's home there (the plain user's), where start.sh reads it (MELODY_SET). */
export const melodyFile = () => join(stateDir(), 'home', MELODY_FILE);
/** The start files a sent copy of TOMLIN carries, prepared by the minted start script for this start (tools/usbnode/start.sh HANDED). */
const HANDED_START = '/run/tomlin-node/start-files/start.sh';
/** The minted start script on the stick (tools/usbnode/tomlin-node.service runs it). */
const mintedStart = () => join(process.env.TOMLIN_MEDIUM || '/run/live/medium/tomlin', 'stick', 'start.sh');

/** The start script of the copy of TOMLIN that last started well ("good", tools/usbnode/pick.sh), read as start.sh reads it. */
async function goodStart(read: (f: string) => Promise<string | null>): Promise<string | null> {
  const g = (await read(join(stateDir(), 'apps', 'good')))?.split(/\r?\n/)[0]?.trim() ?? '';
  if (!/^tomlin-[0-9][\w.-]*$/.test(g) || g.includes('..')) return null;
  return read(join(stateDir(), 'apps', g, 'tools', 'usbnode', 'start.sh'));
}

/**
 * What this stick says of its melody (null: not a stick). The start script that runs at the next start is the one the
 * copy of TOMLIN that last started well carries (the minted script hands over to it at every start, so an update brings
 * the switch with no remint), else the one handed over this start, else the minted one: that one must read the switch.
 */
export async function melodyHere(n: NodeSide): Promise<MelodyHello | null> {
  if (!n.usbStick) return null;
  const read = (f: string) => readFile(f, 'utf8').catch(() => null);
  const [override, good, handed, kept, minted] = await Promise.all([read(melodyFile()), goodStart(read), read(HANDED_START), read(KEPT_AS), read(mintedStart())]);
  const startSh = good ?? handed ?? minted;
  return melodyNow({ minted: n.usbStick.melody === true, override: overrideOf(override), startSh, kept: String(kept ?? '').trim(), tune: !!minted?.includes('tune.sh') });
}

let side: ReturnType<typeof melodySide> | null = null;
const sideOf = (n: NodeSide) => (side ??= melodySide({
  stick: () => !!n.usbStick,
  pcName: () => n.shareState.name,
  admin: key => !!n.usbStick && n.shareState.paired.some(x => x.byKey === true && n.keepOf(x) === key),
  pinCheck: n.usbAdminCheck((pin, who, host) => d.updatePinCheck(pin, who, 'perms', host)),
  now: async () => (await melodyHere(n)) ?? { on: false, can: false },
  write: on => writeSwitch(melodyFile(), on),
  noted: n.noted,
}));

/** /worker/melody-set { on }. */
export const melodySet: Door = async (c, n) => {
  const { res, body, who } = c;
  const a = await sideOf(n)(body, { key: n.keepOf(who), name: who.name, link: who.hash });
  return n.workerJson(res, a.status, a.json);
};
