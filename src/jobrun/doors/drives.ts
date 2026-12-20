// Doors of the network door for installing TOMLIN onto one of this PC's drives (src/driveinstall.ts): a Bootable USB
// stick only, for the admin PC it was minted for only (the link made with its admin key). D1 lists the drives; D2 starts
// the install (the word eraseall, the drive's path and serial) and says how far it is.
import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DRIVE_RUN, driveSide } from '../../driveinstall.ts';
import type { Door } from './door.ts';
import type { NodeSide } from '../node.ts';

let side: ReturnType<typeof driveSide> | null = null;
const sideOf = (n: NodeSide) => (side ??= driveSide({
  pcName: () => n.shareState.name,
  run: DRIVE_RUN,
  helper: () => existsSync(join(DRIVE_RUN, 'door')),
  admin: key => !!n.usbStick && n.shareState.paired.some(x => x.byKey === true && n.keepOf(x) === key),
  config: () => n.usbStick,
  // The stick's chat models (its service's TOMLIN_MODELS: tomlin/models on the stick), counted for the opt-in copy.
  stickModels: async () => {
    const dir = process.env.TOMLIN_MODELS ?? '';
    let count = 0;
    let bytes = 0;
    for (const f of dir ? await readdir(dir).catch(() => [] as string[]) : []) {
      if (!/\.gguf$/i.test(f)) continue;
      const s = await stat(join(dir, f)).catch(() => null);
      if (!s?.isFile()) continue;
      count++;
      bytes += s.size;
    }
    return { count, bytes };
  },
}));

/** /worker/drive-list, /worker/drive-install and /worker/drive-state. */
export const driveList: Door = async (c, n) => {
  const { res, p, body, who } = c;
  const { workerJson, keepOf } = n;
  if (!n.usbStick) return workerJson(res, 404, { error: 'only a Bootable USB stick installs TOMLIN onto a drive.' });
  const a = await sideOf(n).handle(p, body, { key: keepOf(who), name: who.name });
  return workerJson(res, a.status, a.json);
};
