// Doors of the network door for the graphics card check and driver fix (src/nvfix.ts): a Linux node only. The check
// is answered on any link that may see this PC's runner (it is what the hello says, read again with the card's
// names); the fix only for the admin PC this PC was set up from (the link made with its admin key).
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { LIVE_MEDIUM } from '../../memmodels.ts';
import { NVFIX_RUN, nvfixSide, readFacts } from '../../nvfix.ts';
import { nvStateNow } from '../../nvstate.ts';
import type { Door } from './door.ts';
import type { NodeSide } from '../node.ts';

/**
 * How this Linux node runs: installed when it was set up from a stick's install key (the voucher), or when there is no
 * live medium (Install onto a drive gives the drive a config of its own with no voucher); else from a stick. The
 * root helper's own test is the same one (tools/usbnode/start.sh: no live medium, the fix is offered).
 */
export const nodeKind = (voucher: unknown, live = existsSync(LIVE_MEDIUM)): 'installed' | 'stick' => (voucher || !live ? 'installed' : 'stick');

let side: ReturnType<typeof nvfixSide> | null = null;
const sideOf = (n: NodeSide) => (side ??= nvfixSide({
  pcName: () => n.shareState.name,
  run: NVFIX_RUN,
  helper: () => existsSync(join(NVFIX_RUN, 'door')),
  admin: key => !!n.usbStick && n.shareState.paired.some(x => x.byKey === true && n.keepOf(x) === key),
  facts: () => {
    const rh = n.runnerHello();
    // A CUDA crash the runner wrote at its last start (the K1200's "unsupported toolchain"), when it then ran elsewhere.
    const crash = rh.last && rh.last.device !== 'cuda' ? rh.last.lines.find(l => /CUDA error|unsupported toolchain|PTX/i.test(l)) ?? '' : '';
    return readFacts({ nv: () => nvStateNow(), cudaWhy: () => rh.why, cudaCrash: () => crash, kind: nodeKind(n.usbStick?.voucher) });
  },
}));

/** /worker/nvfix-check and /worker/nvfix-start. */
export const nvfix: Door = async (c, n) => {
  const { res, p, body, who, guest } = c;
  const { workerJson, keepOf } = n;
  if (process.platform !== 'linux' || !n.usbStick) return workerJson(res, 404, { error: `"${n.shareState.name}" is not a Linux node: update its NVIDIA driver from nvidia.com on that PC itself.` });
  if (guest) return workerJson(res, 403, { error: 'a guest pass does not see this PC\'s graphics card.' });
  const a = await sideOf(n).handle(p, body, { key: keepOf(who) });
  return workerJson(res, a.status, a.json);
};
