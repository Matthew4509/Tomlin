// The admin PC's side of "Melody on startup" on a linked Bootable USB stick (src/melodyswitch.ts): POST
// /api/network/melody-set { pc, on, nodePin? } asks that stick over its link, its PIN typed on the page as for Shut down
// (never kept here). The stick keeps the switch and plays, or not, from its next start.
import type { Hello } from '../jobrun.ts';
import { log } from '../log.ts';
import { MELODY_CAN, MELODY_DOOR, REMINT } from '../melodyswitch.ts';
import { wireFor } from './copies.ts';
import { keyIdHeld, ownPinTaken, pinTyped } from './hostpins.ts';
import { hello } from './links.ts';
import { d } from './shared.ts';

type Reply = { status: number; body: Record<string, unknown> };

export async function melodySetOn(b: Record<string, unknown>): Promise<Reply> {
  if (typeof b.on !== 'boolean') return { status: 400, body: { error: 'Say on or off.' } };
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more. Open Network to link it again.' } };
  let h: Hello;
  try {
    h = await hello(r, 5000);
  } catch (e) {
    return { status: 502, body: { error: `"${r.name}" could not be reached (${(e as Error).message}).` } };
  }
  if (h.usb !== true) return { status: 409, body: { error: `"${r.name}" is not started from a TOMLIN USB stick: Melody on startup is a stick's only.` } };
  if (!h.melody) return { status: 409, body: { error: `"${r.name}" runs a TOMLIN that cannot switch its melody from here, or this PC is not the admin PC it was minted for. Update it first.` } };
  if (!h.can.includes(MELODY_CAN)) return { status: 409, body: { error: `"${r.name}": ${h.melody.why ?? REMINT}.` } };
  try {
    const sent = await pinTyped(b, keyIdHeld(r), r);
    const a = await wireFor(r).ask(MELODY_DOOR, { ...sent, on: b.on });
    await ownPinTaken(sent, r);
    log.info('usb', `"${r.name}": Melody on startup turned ${b.on ? 'on' : 'off'} from here, from its next start.`);
    return { status: 200, body: { said: String(a.said ?? `Melody on startup is ${b.on ? 'on' : 'off'} for "${r.name}". Takes effect at its next start.`), on: a.on === true } };
  } catch (e) {
    const { status, said, data } = e as { status?: number; said?: string; data?: Record<string, unknown> };
    // Its app lock PIN is asked on the page and checked there (a wrong one is counted there, per link).
    if (data?.needPin === true) return { status: 403, body: { error: said || (e as Error).message, needNodePin: true } };
    if (said && status) return { status: status === 400 || status === 403 || status === 404 ? status : 409, body: { error: said } };
    return { status: 409, body: { error: (e as Error).message } };
  }
}
