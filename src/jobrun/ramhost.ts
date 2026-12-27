// The admin PC's side of the RAM test (src/ramtest.ts): POST /api/network/ram-test { pc, action: 'state' | 'start' |
// 'stop', gb?, passes? } asks a linked Linux node to test part of its free memory, says how it goes, and what its kernel
// reported about memory errors (src/ramwatch.ts). A test started here is followed from here until it ends, window open
// or not, and its result goes in this PC's log with the PC's name, once. Not on Windows.
import type { Hello } from '../jobrun.ts';
import { log } from '../log.ts';
import { pcLog } from '../pclog.ts';
import { RAM_CAN, RAM_TEST_DOOR, resultWords, type RamTestView } from '../ramtest.ts';
import { hello } from './links.ts';
import { wireFor } from './copies.ts';
import { d } from './shared.ts';

type Reply = { status: number; body: Record<string, unknown> };
type Remote = NonNullable<Awaited<ReturnType<typeof d.store.settings>>['remotes'][number]>;

/** How often a test started here is asked about, and for how long at most. */
export const FOLLOW_EVERY_MS = 15_000;
export const FOLLOW_MOST_MS = 6 * 3600_000;

/** The last test result and kernel warning logged for each PC, so each is logged once. */
const logged = new Map<string, { run: number; watch: string }>();
/** The PCs followed now. */
const following = new Set<string>();

/** Why that PC cannot run the test (Windows, an older TOMLIN), or null when it can. */
export function ramWhy(name: string, h: Pick<Hello, 'can'> & { usb?: boolean }): { error: string; windows?: true } | null {
  if (h.usb !== true) return { error: `"${name}" runs Windows: TOMLIN's RAM test is not on Windows. Windows Memory Diagnostic (mdsched) tests its memory there.`, windows: true };
  if (!h.can.includes(RAM_CAN)) return { error: `"${name}" runs a TOMLIN that cannot test its memory yet: update it there first.` };
  return null;
}

/** A test that has ended, and the kernel's warning, logged here with the PC as the log names it (src/pclog.ts pcLog), each once. */
export function noteRam(pcId: string, logName: string, a: { test?: RamTestView; watch?: string; watchWarn?: boolean }, say = log): void {
  const was = logged.get(pcId) ?? { run: 0, watch: '' };
  const t = a.test;
  if (t && t.run > 0 && t.state !== 'running' && t.state !== 'idle' && t.run !== was.run) {
    const text = `${logName}: ${resultWords(t)}`;
    if (t.errors > 0 || t.state === 'failed') say.warn('network', text);
    else say.info('network', text);
    was.run = t.run;
  }
  if (a.watchWarn && a.watch && a.watch !== was.watch) {
    say.warn('network', `${logName}: ${a.watch}`);
    was.watch = a.watch;
  }
  logged.set(pcId, was);
}

const refused = (e: unknown): Reply => {
  const { status, said } = e as { status?: number; said?: string };
  return { status: status === 400 || status === 403 || status === 404 ? status : 409, body: { error: said || (e as Error).message } };
};

/** A test started here, asked about until it ends (or that PC is gone too long); its result is logged once. */
function follow(r: Remote, run: number): void {
  if (following.has(r.id)) return;
  following.add(r.id);
  const t0 = Date.now();
  let lastSeen = Date.now();
  const tick = async (): Promise<void> => {
    try {
      const a = (await wireFor(r).ask(RAM_TEST_DOOR, { action: 'state' })) as { test?: RamTestView; watch?: string; watchWarn?: boolean };
      lastSeen = Date.now();
      noteRam(r.id, pcLog(r), a);
      if (!a.test || a.test.run !== run || a.test.state !== 'running') return void following.delete(r.id);
    } catch {
      if (Date.now() - lastSeen > 10 * 60_000) {
        log.warn('network', `${pcLog(r)}: RAM test no longer followed from here: that PC has not answered for 10 minutes (restarted or off?).`);
        return void following.delete(r.id);
      }
    }
    if (Date.now() - t0 > FOLLOW_MOST_MS) return void following.delete(r.id);
    setTimeout(() => void tick(), FOLLOW_EVERY_MS).unref();
  };
  setTimeout(() => void tick(), FOLLOW_EVERY_MS).unref();
}

/** { pc, action, gb?, passes? }: that PC's RAM test, as asked. */
export async function ramTestOn(b: Record<string, unknown>): Promise<Reply> {
  const action = b.action === 'start' || b.action === 'stop' ? b.action : 'state';
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  let h: Hello;
  try {
    h = await hello(r, 5000);
  } catch (e) {
    return { status: 502, body: { error: `"${r.name}" could not be reached (${(e as Error).message}).`, unreachable: true } };
  }
  const why = ramWhy(r.name, h);
  if (why) return { status: 409, body: why };
  const ask: Record<string, unknown> = { action };
  if (action === 'start') {
    if (typeof b.gb === 'number' && Number.isFinite(b.gb) && b.gb > 0) ask.gb = b.gb;
    if (typeof b.passes === 'number' && Number.isFinite(b.passes)) ask.passes = b.passes;
  }
  try {
    const a = (await wireFor(r).ask(RAM_TEST_DOOR, ask)) as { test?: RamTestView; watch?: string; watchWarn?: boolean };
    if (action === 'start' && a.test) {
      log.info('network', `${pcLog(r)}: RAM test started, asked from this PC.`);
      follow(r, a.test.run);
    } else if (action === 'stop') log.info('network', `${pcLog(r)}: RAM test stopped from this PC.`);
    else noteRam(r.id, pcLog(r), a);
    return { status: 200, body: { pc: r.id, pcName: r.name, ...a } };
  } catch (e) {
    return refused(e);
  }
}
