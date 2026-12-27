// The admin PC's side of the network clock (src/clocksync.ts, K1-K2): after each hello, a linked PC whose clock is more
// than 2 minutes out and whose owner left "clock outdate sync [auto]" on Auto is set to this PC's time (tried again no
// sooner than CLOCK_RETRY_MS when it could not be); Ask first is set from its card's button (POST /api/network/clock-set).
import * as link from '../link.ts';
import * as clock from '../clocksync.ts';
import { log } from '../log.ts';
import { pcLog } from '../pclog.ts';
import type { Remote } from '../store.ts';
import type { Hello } from '../jobrun.ts';
import { helloHooks } from './links.ts';
import { wireFor } from './copies.ts';
import { d } from './shared.ts';

const going = new Set<string>();

/** Sends this PC's time to `r` now. `asked`: its card's button (Ask first). Never throws. */
export async function setClockOn(r: Remote, asked: boolean): Promise<{ status: number; body: Record<string, unknown> }> {
  const gap = link.clockGapOf(r.url);
  if (going.has(r.id)) return { status: 409, body: { error: `"${r.name}"'s clock is being set now.` } };
  going.add(r.id);
  try {
    const a = await wireFor(r).ask(clock.CLOCK_DOOR, { time: new Date().toISOString(), ...(asked ? { asked: true } : {}) });
    const said = String(a.said ?? `"${r.name}"'s clock is set to this PC's time.`);
    if (a.set === true) {
      log.info('clock', `${pcLog(r)}: its clock was ${clock.gapWords(gap, 'this PC')}: ${asked ? 'set from its card' : 'set by itself ("clock outdate sync [auto]" is on Auto there)'} to this PC's time.`);
      // Its next answer teaches the new gap: asked now, so the card shows it at once.
      void link.learnClock(r.url).catch(() => undefined);
    }
    clock.clockTries.set(r.id, { at: Date.now(), ok: true, said });
    return { status: 200, body: { said } };
  } catch (e) {
    const { status, said } = e as { status?: number; said?: string };
    const words = said || (e as Error).message;
    clock.clockTries.set(r.id, { at: Date.now(), ok: false, said: words });
    log.warn('clock', `${pcLog(r)}: its clock (${clock.gapWords(gap, 'this PC')}) was not set: ${words}`);
    return { status: status && status >= 400 && status < 600 ? status : 409, body: { error: words } };
  } finally {
    going.delete(r.id);
  }
}

/** After a hello: Auto and able, more than 2 minutes out, not tried lately: set now. */
export function onClockHello(r: Remote, h: Pick<Hello, 'clock'>, now = Date.now()): boolean {
  const gap = link.clockGapOf(r.url);
  if (!clock.clockOff(gap)) {
    clock.clockTries.delete(r.id);
    return false;
  }
  if (r.role === 'guest' || !h.clock || h.clock.mode !== 'auto' || !h.clock.can) return false;
  const last = clock.clockTries.get(r.id);
  if (last && now - last.at < clock.CLOCK_RETRY_MS) return false;
  // Marked before it is sent: a hello a moment later never sends a second one.
  clock.clockTries.set(r.id, { at: now, ok: true, said: '' });
  void setClockOn(r, false);
  return true;
}

/** POST /api/network/clock-set { pc }: the card's button (Ask first, or again after Auto could not). */
export async function clockSetOn(b: Record<string, unknown>) {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more. Open Network to link it again.' } };
  if (r.role === 'guest') return { status: 403, body: { error: `This PC is a guest on "${r.name}": it cannot set that PC's clock.` } };
  return setClockOn(r, true);
}

let started = false;
/** Watches every hello (once). */
export function startClockHost(): void {
  if (started) return;
  started = true;
  helloHooks.push((r, h) => void onClockHello(r, h));
}
