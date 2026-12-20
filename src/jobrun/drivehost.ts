// The admin PC's side of "Install onto a drive" (src/driveinstall.ts): a linked Bootable USB stick's drives, asked
// over the link made with its admin key (POST /api/network/drive-list { pc }), and the install onto one of them
// (POST /api/network/drive-install { pc, path, serial, word }), followed in this PC's transfers list. D3 shows both in
// that PC's window.
import * as adminkey from '../adminkey.ts';
import { cleanDriveList, cleanInstallView, DRIVE_CAN, DRIVE_INSTALL_DOOR, DRIVE_LIST_DOOR, DRIVE_STATE_DOOR, ERASE_WORD, installFraction, stepWords, type DriveInstallView } from '../driveinstall.ts';
import type { Hello } from '../jobrun.ts';
import { log } from '../log.ts';
import * as usbadmin from '../usbadmin.ts';
import type { Remote } from '../store.ts';
import type * as carry from '../carry.ts';
import { hello } from './links.ts';
import { transfers, wireFor } from './copies.ts';
import { d } from './shared.ts';

type Reply = { status: number; body: Record<string, unknown> };

/** The linked stick `b.pc`, reached and able to install onto a drive; or what to answer. */
async function stickOf(b: Record<string, unknown>): Promise<{ r: Remote } | Reply> {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  let h: Hello;
  try {
    h = await hello(r, 5000);
  } catch (e) {
    return { status: 502, body: { error: `"${r.name}" could not be reached (${(e as Error).message}).` } };
  }
  if (h.usb !== true) return { status: 409, body: { error: `"${r.name}" is not started from a TOMLIN USB stick: only a stick installs TOMLIN onto a drive.` } };
  if (!h.can.includes(DRIVE_CAN)) return { status: 409, body: { error: `"${r.name}" was minted before TOMLIN could install onto a drive. Mint it again (Settings, Bootable USB).` } };
  return { r };
}

/** A refusal from the stick, as this PC answers it. */
function refused(e: unknown): Reply {
  const { status, said } = e as { status?: number; said?: string };
  return { status: status === 400 || status === 403 || status === 404 || status === 504 ? status : 409, body: { error: said || (e as Error).message } };
}

/** { pc }: that stick's drives, each ok or refused with its reason. */
export async function driveListOn(b: Record<string, unknown>): Promise<Reply> {
  const s = await stickOf(b);
  if (!('r' in s)) return s;
  const { r } = s;
  try {
    const a = await wireFor(r).ask(DRIVE_LIST_DOOR, {});
    return { status: 200, body: { pc: r.id, pcName: r.name, ...cleanDriveList(a) } };
  } catch (e) {
    return refused(e);
  }
}

/** What following an install needs (the real ones below; tests give their own). */
export interface FollowDeps {
  state: () => Promise<Record<string, unknown>>;
  progress: (p: Partial<Pick<carry.Transfer, 'done' | 'bytes' | 'step'>>) => void;
  signal: AbortSignal;
  pcName: string;
  every?: number;
  /** The longest an install may take (90 minutes). */
  limit?: number;
  /** How long the stick may not answer before it is given up on (3 minutes: the copy keeps its disk busy). */
  quiet?: number;
  /** How long the helper may take to begin its first step (60 seconds). */
  begin?: number;
}

/** Follows the stick's install every 2 s to its end: "Installed", or the step it stopped at and why. */
export async function followInstall(f: FollowDeps): Promise<string> {
  const every = f.every ?? 2000;
  const t0 = Date.now();
  let heard = Date.now();
  let last: DriveInstallView | null = null;
  while (Date.now() - t0 < (f.limit ?? 90 * 60_000)) {
    if (f.signal.aborted) throw new Error('Stopped.');
    await new Promise(r => setTimeout(r, every));
    let v: DriveInstallView;
    try {
      v = cleanInstallView(await f.state());
      heard = Date.now();
    } catch (e) {
      if (Date.now() - heard > (f.quiet ?? 3 * 60_000)) throw new Error(`"${f.pcName}" stopped answering during the install (${(e as Error).message}). Look at its own screen: the install may still be going on there.`);
      continue;
    }
    last = v;
    f.progress({ done: installFraction(v), bytes: 1, step: stepWords(v) });
    if (v.state === 'installed') return 'Installed';
    if (v.state === 'failed') throw new Error(v.failedStep ? `It stopped at step ${v.failedStep} of ${v.steps}: ${v.stepName}. ${v.said}`.trim() : v.said || `"${f.pcName}" could not start the install.`);
    if (v.state !== 'installing') throw new Error(`"${f.pcName}" is not installing onto a drive (it says ${v.state}): it may have been started again.`);
    if (v.step === 0 && Date.now() - t0 > (f.begin ?? 60_000)) throw new Error(`"${f.pcName}" did not begin the install within a minute: its root helper may not be running. Start it from the stick again and try once more.`);
  }
  throw new Error(`The install on "${f.pcName}" took more than 90 minutes${last ? ` (last at ${stepWords(last).toLowerCase()})` : ''}. Look at its own screen.`);
}

/**
 * { pc, path, serial, word, models? }: installs TOMLIN onto that drive of that stick's PC, wiping it. Only with the word typed
 * as ERASE_WORD (checked here, by the stick's door, and by its root script). Logged here: which PC, the drive, its
 * model and serial, and that the word was typed. The drive's own identity is put on this PC's list of sticks, so it
 * links as a stick does (no code). Followed as a transfer ('drive-install') to its end.
 */
export async function driveInstallOn(b: Record<string, unknown>): Promise<Reply> {
  if (b.word !== ERASE_WORD) return { status: 400, body: { error: `Nothing was done: type ${ERASE_WORD} (in small letters) to install onto that drive.` } };
  const path = typeof b.path === 'string' ? b.path : '';
  const serial = typeof b.serial === 'string' ? b.serial : '';
  if (!/^\/dev\/[A-Za-z0-9/_.:-]{1,60}$/.test(path) || path.includes('..') || !serial || serial.length > 80) return { status: 400, body: { error: 'Nothing was done: which drive (its path and serial number) was not said.' } };
  const s = await stickOf(b);
  if (!('r' in s)) return s;
  const { r } = s;
  const busy = transfers.view().find(x => x.pc === r.id && x.state === 'working');
  if (busy) return { status: 409, body: { error: `"${r.name}" is busy with "${busy.what}" now. Wait for it, or stop it, then try again.` } };
  let w: carry.Wire;
  let a: Record<string, unknown>;
  try {
    w = wireFor(r);
    a = await w.ask(DRIVE_INSTALL_DOOR, { path, serial, word: ERASE_WORD, ...(b.models === true ? { models: true } : {}) });
  } catch (e) {
    const no = refused(e);
    log.warn('drive', `Install onto a drive of "${r.name}" (${path}, serial ${serial}) was asked from this PC with ${ERASE_WORD} typed, and refused there: ${String(no.body.error)}`);
    return no;
  }
  const g = (a.drive && typeof a.drive === 'object' ? a.drive : {}) as Record<string, unknown>;
  const model = typeof g.model === 'string' && g.model ? g.model.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 80) : 'the drive';
  log.info('drive', `Install onto a drive asked from this PC for "${r.name}": ${path}, ${model}, serial ${serial}; ${ERASE_WORD} was typed. That drive is being wiped.${b.models === true ? ' The stick\'s models are copied to it too (ticked).' : ''}`);
  // The drive's own identity, made on the stick: on this PC's list, so it links as a stick does.
  const n = (a.node && typeof a.node === 'object' ? a.node : {}) as Record<string, unknown>;
  const id = adminkey.cleanStickId(n.id);
  const pub = adminkey.cleanPub(n.pub);
  if (id && pub) {
    const usb = usbadmin.cleanRecords(await d.store.readJson<unknown>(usbadmin.FILE, {}).catch(() => ({})));
    if (!usb.sticks.some(x => x.id === id)) {
      const name = String(n.name ?? r.name).replace(/[^\w .'-]/g, '').slice(0, 40) || r.name;
      await d.store.writeJson(usbadmin.FILE, { ...usb, sticks: [...usb.sticks, { id, pub, at: new Date().toISOString(), drive: 'drive', name }] });
    }
  } else log.warn('drive', `"${r.name}" did not say the drive's own identity: the drive will need linking with its setup code.`);
  const t = transfers.start({ kind: 'drive-install', what: `Install onto ${model}`, pc: r.id, pcName: r.name }, (progress, signal) =>
    followInstall({ state: () => w.ask(DRIVE_STATE_DOOR, {}), progress, signal, pcName: r.name }));
  if ('error' in t) return { status: 409, body: { error: `${t.error} The install has begun on "${r.name}" all the same: its own screen says how far it is.` } };
  return { status: 200, body: { started: true, id: t.id, transfer: t } };
}
