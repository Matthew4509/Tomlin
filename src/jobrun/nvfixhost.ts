// The admin PC's side of the graphics card check and driver fix (src/nvfix.ts): POST /api/network/gpu-check { pc }
// asks a linked Linux node what its NVIDIA card is doing and why; POST /api/network/gpu-fix { pc, agree: true } has its
// root helper put NVIDIA's driver in (the warning ticked on the page first). The node is then followed by checking again:
// it stops TOMLIN while the driver changes, so "not reachable" is expected for a while (public/gpufix.js says so).
import { NVFIX_CAN, NVFIX_CHECK_DOOR, NVFIX_START_DOOR } from '../nvfix.ts';
import type { Hello } from '../jobrun.ts';
import { log } from '../log.ts';
import { pcLog } from '../pclog.ts';
import { hello } from './links.ts';
import { wireFor } from './copies.ts';
import { d } from './shared.ts';

type Reply = { status: number; body: Record<string, unknown> };

const refused = (e: unknown): Reply => {
  const { status, said } = e as { status?: number; said?: string };
  return { status: status === 400 || status === 403 || status === 404 ? status : 409, body: { error: said || (e as Error).message } };
};

async function nodeOf(b: Record<string, unknown>): Promise<{ r: NonNullable<Awaited<ReturnType<typeof d.store.settings>>['remotes'][number]>; h: Hello } | Reply> {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  try {
    return { r, h: await hello(r, 5000) };
  } catch (e) {
    return { status: 502, body: { error: `"${r.name}" could not be reached (${(e as Error).message}).`, unreachable: true } };
  }
}

/** { pc }: that PC's card, driver and CUDA, what they mean, and the fix when one helps there. */
export async function gpuCheckOn(b: Record<string, unknown>): Promise<Reply> {
  const n = await nodeOf(b);
  if (!('r' in n)) return n;
  if (n.h.usb !== true) return { status: 409, body: { error: `"${n.r.name}" runs Windows: its NVIDIA driver is updated on that PC itself (NVIDIA's app, or nvidia.com).`, windows: true } };
  try {
    const a = await wireFor(n.r).ask(NVFIX_CHECK_DOOR, {});
    return { status: 200, body: { pc: n.r.id, pcName: n.r.name, canFix: n.h.can.includes(NVFIX_CAN), ...a } };
  } catch (e) {
    return refused(e);
  }
}

/** { pc, agree: true }: NVIDIA's driver put in on that PC by its root helper. */
export async function gpuFixOn(b: Record<string, unknown>): Promise<Reply> {
  if (b.agree !== true) return { status: 400, body: { error: 'Tick the warning first: the fix downloads from NVIDIA and changes that PC\'s driver as root.' } };
  const n = await nodeOf(b);
  if (!('r' in n)) return n;
  if (!n.h.can.includes(NVFIX_CAN)) return { status: 409, body: { error: `"${n.r.name}" cannot change its driver from here: it needs Debian installed on its drive and TOMLIN 2.3.28 or later there.` } };
  try {
    const a = await wireFor(n.r).ask(NVFIX_START_DOOR, { agree: true });
    log.info('network', `${pcLog(n.r)}: NVIDIA driver fix started, asked from this PC.`);
    return { status: 200, body: { pc: n.r.id, pcName: n.r.name, ...a } };
  } catch (e) {
    return refused(e);
  }
}
