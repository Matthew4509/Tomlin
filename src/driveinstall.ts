// Install onto a drive (PLAN.md, phases D1 and D2): a Bootable USB stick, started as a node, lists its PC's drives for
// the admin PC it was minted for, and says plainly why each one it will not install onto is refused (D1). Asked with the
// word eraseall for one drive by its path and serial, it lists them again, and only if that drive is still allowed and
// still has that serial does it ask its root helper to wipe it and install onto it (D2, tools/usbnode/driveinstall.sh).
// TOMLIN runs on the stick as a plain user, so the drives are read and written by a root helper that start.sh sets up on
// a live stick only (tools/usbnode/start.sh, "Install onto a drive"): TOMLIN writes "list" or "install" to its ask file,
// the helper writes list.json (lsblk's tree, the stick's own device, UEFI or not, Secure Boot on or off) or does the
// install, and writes its state. The rules are plain logic over those files (test/driveinstall*.test.ts).
//
// The helper's files, all in DRIVE_RUN (/run/tomlin-node/drive, owned by TOMLIN's user):
//   ask        written by TOMLIN: "list" (D1), "install" (D2); the helper takes it away when it starts
//   state      idle | listing | listed | installing | installed | failed
//   said       the helper's last words (empty when it has nothing to say)
//   list.json  {"uefi":true|false,"secureBoot":true|false|null,"stick":"/dev/sdb1","lsblk":{"blockdevices":[...]}}
//   door       made by start.sh once the helper's path unit runs: the stick says DRIVE_CAN in its hello
// For the install (D2; the root script is tools/usbnode/driveinstall.sh):
//   request    written by TOMLIN, one value a line (the 7th: "models" to copy the stick's models too): the word, the drive's path, its serial, its model, who asked, the
//              new system's host name
//   node.json  written by TOMLIN (0600): the drive's own node config, a fresh identity (driveNodeConfig below)
//   drive.json written by TOMLIN: {path, model, serial, size} of the drive being installed onto, for the state and screen
//   step       written by the script: "n N name" (step n of N), left at the step it stopped at when it fails
//   pct        written by the script: how far the step is, 0-100 (the copy says it; other steps do not)
import { readFileSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { newStick } from './adminkey.ts';
import { cleanName } from './share.ts';
import { flatDevices, type Dev } from './debianscan.ts';
import type { StickConfig } from './usbnode.ts';

/** In a stick's hello `can`: its root helper for installing onto a drive is there. */
export const DRIVE_CAN = 'drive-install';
/** The stick's door that lists its drives (admin PC only). */
export const DRIVE_LIST_DOOR = '/worker/drive-list';
/** The stick's door that starts the install onto one of its drives (admin PC only, the word typed). */
export const DRIVE_INSTALL_DOOR = '/worker/drive-install';
/** The stick's door that says how far the install is (admin PC only). */
export const DRIVE_STATE_DOOR = '/worker/drive-state';
/** Every door of this feature on a stick. */
export const DRIVE_DOORS = [DRIVE_LIST_DOOR, DRIVE_INSTALL_DOOR, DRIVE_STATE_DOOR] as const;
/** The word the owner types to wipe the drive, exactly so (lower case), checked on both PCs and again by the root script. */
export const ERASE_WORD = 'eraseall';
/** The install's steps, as tools/usbnode/driveinstall.sh names them in its step file (tests check they match). */
export const DRIVE_STEPS = ['Check the drive', 'Wipe and partition', 'Make file systems', 'Copy the system', 'Set up the system', 'Remove the live parts', 'Boot loader', 'Add TOMLIN', 'Check and finish'] as const;
/** The root helper's folder on a stick. */
export const DRIVE_RUN = '/run/tomlin-node/drive';
/** The columns the helper asks lsblk for (`lsblk -J -b -o ...`). */
export const LSBLK_COLUMNS = 'NAME,PATH,PKNAME,TYPE,FSTYPE,SIZE,LABEL,UUID,MODEL,SERIAL,TRAN,RM,HOTPLUG,MOUNTPOINTS';
/**
 * The smallest drive TOMLIN installs onto: 32 GB as drive makers count (10^9 bytes). A drive sold as 32 GB holds a
 * little more than this (32,017,047,552 bytes by the makers' own rule), so it is taken.
 */
export const MIN_DRIVE = 32 * 10 ** 9;

export type DriveState = 'idle' | 'listing' | 'listed' | 'installing' | 'installed' | 'failed';
const STATES: DriveState[] = ['idle', 'listing', 'listed', 'installing', 'installed', 'failed'];

/** What the helper's list.json says, before it is judged. */
export interface DriveFacts {
  /** The PC was started in UEFI mode (/sys/firmware/efi is there). */
  uefi: boolean;
  /** Secure Boot on (true), off (false), or not known (null: legacy BIOS, or the setting could not be read). */
  secureBoot: boolean | null;
  /** The device the stick's files come from (findmnt /run/live/medium), "" when it could not be read. */
  stick: string;
  /** lsblk's JSON, as text. */
  lsblk: string;
}

/** One part of a drive, as the list shows it. */
export interface DrivePart {
  path: string;
  fstype: string;
  label: string;
  size: number;
}

/** One whole drive, as the list shows it, and whether TOMLIN may install onto it. */
export interface Drive {
  path: string;
  size: number;
  /** "500 GB", as drive makers count. */
  sizeWords: string;
  model: string;
  serial: string;
  /** How it is joined to the PC as lsblk says it: nvme, sata, usb, ... ("" when not said). */
  tran: string;
  /** On USB or marked removable: allowed, but the list says so. */
  usb: boolean;
  parts: DrivePart[];
  /** What is on it, in plain words: "Windows", "Linux", "nothing (no parts)", ... */
  holds: string;
  ok: boolean;
  /** Why it is refused (empty when ok). */
  why: string;
  /** Said beside an allowed drive ("A USB drive."); empty otherwise. */
  note: string;
}

/** What the list door answers, and what the admin PC passes on. */
export interface DriveList {
  uefi: boolean;
  secureBoot: boolean | null;
  /** One reason that refuses every drive (legacy BIOS, the stick not found), or "". */
  why: string;
  drives: Drive[];
  /** The chat models on the stick (tomlin/models): copied to the drive only when the owner ticks it at Install. */
  models?: { count: number; bytes: number };
}

export const LEGACY_WHY = 'This PC started in legacy BIOS mode. TOMLIN installs onto a drive only on a PC started in UEFI mode: set its BIOS to UEFI (CSM or Legacy off), then start it from the stick again.';
export const NO_STICK_WHY = 'The stick could not be found among this PC\'s drives, so none is offered (the wrong one could be wiped). Start the PC from the stick again.';
export const STICK_WHY = 'This is the TOMLIN stick itself.';
export const SERIAL_WHY = 'It does not give a serial number, so the install could not check that it is still the same drive just before wiping it.';
export const USB_NOTE = 'A USB drive.';

/** A drive's size as its maker counts it: "32 GB", "500 GB", "2.0 TB". */
export const driveSize = (bytes: number): string => (bytes >= 10 ** 12 ? `${(bytes / 10 ** 12).toFixed(1)} TB` : `${Math.round(bytes / 10 ** 9)} GB`);

/** Whole disks that are not drives one could install onto: RAM disks, an SD card's boot areas. */
const notADrive = (d: Dev) => /^\/dev\/(zram|ram)\d/.test(d.path) || /^\/dev\/mmcblk\d+(boot\d+|rpmb)$/.test(d.path) || d.size <= 0;

/** What is on a drive, from its parts' file systems (nothing is mounted to look). */
function holdsWords(parts: Dev[]): string {
  if (!parts.length) return 'nothing (no parts)';
  const kinds: string[] = [];
  const add = (k: string) => kinds.includes(k) || kinds.push(k);
  for (const p of parts) {
    const fs = p.fstype.toLowerCase();
    if (fs === 'ntfs' || fs === 'ntfs3' || fs === 'bitlocker') add('Windows');
    else if (['ext4', 'ext3', 'ext2', 'btrfs', 'xfs', 'lvm2_member'].includes(fs)) add('Linux');
    else if (fs === 'crypto_luks') add('an encrypted part');
    else if (fs === 'exfat' || (fs === 'vfat' && p.size > 2 * 1024 ** 3)) add('files (FAT or exFAT)');
    else if (fs === 'iso9660') add('a CD or USB image');
  }
  if (!kinds.length) return parts.every(p => !p.fstype) ? 'parts with nothing readable on them' : 'only small system parts';
  return kinds.length === 1 ? kinds[0] : `${kinds.slice(0, -1).join(', ')} and ${kinds[kinds.length - 1]}`;
}

/** Why a drive whose serial number another drive here also reports is not offered. */
export const sameSerialWhy = (serial: string) => `Another drive here reports the same serial number (${serial}), so TOMLIN cannot be sure which one it would wipe. Unplug the other one, then list the drives again.`;

/**
 * Every whole drive of the PC, judged: ok, or refused with plain words. In order: a PC started in legacy BIOS mode
 * refuses every drive; so does a stick that cannot be found among them; then the stick itself, a drive with anything
 * mounted (swap included), one under 32 GB, one with no serial number. A USB or removable drive is allowed, noted.
 */
export function judgeDrives(f: DriveFacts): DriveList {
  const devs = flatDevices(f.lsblk);
  const stickDisk = f.stick ? devs.find(d => d.path === f.stick)?.disk ?? null : null;
  const all = !f.uefi ? LEGACY_WHY : !stickDisk ? NO_STICK_WHY : '';
  // Drives are told apart by serial number (the door and driveinstall.sh check it again before wiping): two that report
  // the same one (cheap USB bridges can) could be swapped by a replug, so neither is offered.
  const serials = new Map<string, number>();
  for (const d of devs) if (d.type === 'disk' && d.disk === d.path && !notADrive(d) && d.serial) serials.set(d.serial.trim(), (serials.get(d.serial.trim()) ?? 0) + 1);
  const drives: Drive[] = [];
  for (const disk of devs) {
    if (disk.type !== 'disk' || disk.disk !== disk.path || notADrive(disk)) continue;
    const on = devs.filter(d => d.disk === disk.path);
    const parts = on.filter(d => d.type === 'part');
    const mounted = [...new Set(on.flatMap(d => d.mountpoints ?? []))];
    const usb = disk.tran === 'usb' || disk.rm === true;
    let why = all;
    if (!why && disk.path === stickDisk) why = STICK_WHY;
    if (!why && mounted.length) why = `In use now (${mounted.slice(0, 3).join(', ')}${mounted.length > 3 ? ', ...' : ''}): TOMLIN does not wipe a drive that is in use.`;
    if (!why && disk.size < MIN_DRIVE) why = `Only ${driveSize(disk.size)}: TOMLIN needs a drive of ${driveSize(MIN_DRIVE)} or more.`;
    if (!why && !disk.serial) why = SERIAL_WHY;
    if (!why && (serials.get(disk.serial!.trim()) ?? 0) > 1) why = sameSerialWhy(disk.serial!.trim());
    drives.push({
      path: disk.path, size: disk.size, sizeWords: driveSize(disk.size), model: disk.model ?? '', serial: disk.serial ?? '', tran: disk.tran ?? '', usb,
      parts: parts.map(p => ({ path: p.path, fstype: p.fstype, label: p.label ?? '', size: p.size })),
      holds: holdsWords(parts), ok: !why, why, note: !why && usb ? USB_NOTE : '',
    });
  }
  return { uefi: f.uefi, secureBoot: f.secureBoot, why: all, drives };
}

/** The helper's list.json read back; null when it is not what the helper writes. */
export function readFacts(text: string): DriveFacts | null {
  let j: Record<string, unknown>;
  try {
    j = JSON.parse(text);
  } catch {
    return null;
  }
  if (!j || typeof j !== 'object' || typeof j.lsblk !== 'object' || j.lsblk === null) return null;
  return { uefi: j.uefi === true, secureBoot: typeof j.secureBoot === 'boolean' ? j.secureBoot : null, stick: typeof j.stick === 'string' ? j.stick : '', lsblk: JSON.stringify(j.lsblk) };
}

// ---- The stick's side ----

export interface DriveNodeDeps {
  pcName: () => string;
  /** The root helper's folder (DRIVE_RUN on a stick). */
  run: string;
  /** Whether the root helper is there (start.sh made its door at this start). */
  helper: () => boolean;
  /** Only the admin PC's own link (made with the stick's admin key). */
  admin: (key: string) => boolean;
  /** The stick's own node config (the one it started with), for the drive's own: null when it has none. */
  config?: () => StickConfig | null;
  /** The chat models on the stick (tomlin/models), for the opt-in copy to the drive: none when not given. */
  stickModels?: () => Promise<{ count: number; bytes: number }>;
  /** How long to wait for the helper's list, and how often to look (ms). */
  wait?: number;
  every?: number;
  now?: () => Date;
}

type Answer = { status: number; json: Record<string, unknown> };
const no = (status: number, error: string): Answer => ({ status, json: { error } });

/** The drive being installed onto, as drive.json and the state door say it. */
export interface DriveShown {
  path: string;
  model: string;
  serial: string;
  size: number;
}

/** How far an install is, as the state door answers it. */
export interface DriveInstallView {
  state: DriveState;
  said: string;
  /** Step n of `steps` (0 before the script has begun its first). */
  step: number;
  steps: number;
  stepName: string;
  /** The step it stopped at (0 unless it failed during an install). */
  failedStep: number;
  /** How far the step itself is, 0-100 (the copy says it; 0 for the others). */
  part: number;
  drive: DriveShown | null;
}

/** "Step 4 of 9: Copy the system" ("Starting" before the first). */
export const stepWords = (v: Pick<DriveInstallView, 'step' | 'steps' | 'stepName'>): string => (v.step > 0 ? `Step ${v.step} of ${v.steps}: ${v.stepName}` : 'Starting');

/** How far the whole install is, 0 to 1: the steps done, and the part of the one going. */
export const installFraction = (v: Pick<DriveInstallView, 'state' | 'step' | 'steps' | 'part'>): number =>
  v.state === 'installed' ? 1 : v.step > 0 && v.steps > 0 ? Math.min(1, Math.max(0, (v.step - 1 + Math.min(100, Math.max(0, v.part)) / 100) / v.steps)) : 0;

/**
 * The drive's own node config: the stick's, with an identity made now for the drive alone (a fresh key pair and id, as
 * Mint makes for a stick), the stick's name, and no voucher or install key. The admin PC that asked puts its public half
 * on its list of sticks (src/jobrun/drivehost.ts), so the drive links as the stick does, with no code and no approval,
 * and the stick keeps its own identity for the next PC.
 */
export function driveNodeConfig(stick: StickConfig, name: string, now = new Date()): StickConfig {
  const { voucher: _voucher, ...rest } = stick;
  return { ...rest, stick: newStick(), name: cleanName(name) || stick.name, minted: now.toISOString() };
}

/** The host name the drive's Debian is given: "tomlin-" and the first 8 of its node id. */
export const driveHostName = (id: string) => `tomlin-${id.slice(0, 8)}`;

const lineOf = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();

export function driveSide(d: DriveNodeDeps) {
  const read = async (name: string) => (await readFile(join(d.run, name), 'utf8').catch(() => '')).trim();
  const stateNow = async (): Promise<DriveState> => {
    const s = (await read('state')) as DriveState;
    return STATES.includes(s) ? s : 'idle';
  };
  /** One list at a time: a second ask while the helper works waits for the same answer. */
  let going: Promise<Answer> | null = null;
  /** An install being started (between its list and its ask): a second one is refused. */
  let starting = false;

  async function list(): Promise<Answer> {
    await rm(join(d.run, 'list.json'), { force: true });
    // An install's step from before is not this list's.
    await rm(join(d.run, 'step'), { force: true });
    await writeFile(join(d.run, 'state'), 'listing');
    await writeFile(join(d.run, 'said'), '');
    await writeFile(join(d.run, 'ask'), 'list');
    const limit = d.wait ?? 20_000;
    for (const t0 = Date.now(); Date.now() - t0 < limit;) {
      await new Promise(r => setTimeout(r, d.every ?? 250));
      const s = await stateNow();
      if (s === 'listing') continue;
      if (s !== 'listed') return no(502, (await read('said')).replace(/\s+/g, ' ').slice(0, 400) || `"${d.pcName()}" could not read its drives.`);
      const facts = readFacts(await read('list.json'));
      if (!facts) return no(502, `"${d.pcName()}" read its drives, but its list could not be read.`);
      return { status: 200, json: { ...judgeDrives(facts), models: (await d.stickModels?.().catch(() => null)) ?? { count: 0, bytes: 0 } } };
    }
    return no(504, `"${d.pcName()}" did not list its drives within ${Math.round(limit / 1000)} seconds. Try again, or start it from the stick again.`);
  }
  const listOnce = () => (going ??= list().finally(() => {
    going = null;
  }));

  /** The install, asked: the word, then the drives listed again, and that drive still allowed and still the same one. */
  async function install(b: Record<string, unknown>, asker: string): Promise<Answer> {
    if (b.word !== ERASE_WORD) return no(400, `Nothing was done: type ${ERASE_WORD} (in small letters) to install onto a drive.`);
    const path = devPath(b.path);
    const serial = str(b.serial, 80);
    if (!path || !serial) return no(400, 'Nothing was done: which drive (its path and serial number) was not said.');
    const config = d.config?.() ?? null;
    if (!config) return no(409, `"${d.pcName()}" could not read its own node config, so the drive could not be given one. Start it from the stick again.`);
    if (starting || (await stateNow()) === 'installing') return no(409, `"${d.pcName()}" is installing onto a drive now.`);
    starting = true;
    try {
      const listed = await listOnce();
      if (listed.status !== 200) return listed;
      const drive = (listed.json as unknown as DriveList).drives.find(x => x.path === path);
      if (!drive) return no(409, `Nothing was done: ${path} is not among "${d.pcName()}"'s drives now. List them again.`);
      if (!drive.ok) return no(409, `Nothing was done: ${path} cannot be installed onto. ${drive.why}`);
      if (drive.serial !== serial) return no(409, `Nothing was done: the drive at ${path} is not the one chosen (its serial number is ${drive.serial}, not ${serial}). List the drives again.`);
      const node = driveNodeConfig(config, d.pcName(), d.now?.() ?? new Date());
      const shown: DriveShown = { path: drive.path, model: drive.model, serial: drive.serial, size: drive.size };
      await writeFile(join(d.run, 'node.json'), JSON.stringify(node, null, 2), { mode: 0o600 });
      await writeFile(join(d.run, 'drive.json'), JSON.stringify(shown));
      // Line 7: "models" when the owner ticked "Also copy the stick's models to the drive" (never by itself: one install
      // stick for many PCs would put a copy of every model on each of them).
      const models = b.models === true && ((listed.json as unknown as DriveList).models?.count ?? 0) > 0;
      await writeFile(join(d.run, 'request'), [ERASE_WORD, drive.path, drive.serial, lineOf(drive.model), lineOf(asker).slice(0, 120), driveHostName(node.stick.id), models ? 'models' : ''].join('\n') + '\n');
      await writeFile(join(d.run, 'step'), `0 ${DRIVE_STEPS.length} Starting`);
      await writeFile(join(d.run, 'pct'), '0');
      await writeFile(join(d.run, 'said'), '');
      await writeFile(join(d.run, 'state'), 'installing');
      await writeFile(join(d.run, 'ask'), 'install');
      return { status: 200, json: { started: true, drive: { ...shown }, node: { id: node.stick.id, pub: node.stick.pub, name: node.name } } };
    } finally {
      starting = false;
    }
  }

  /** How far the install is: its state files, read. */
  async function view(): Promise<DriveInstallView> {
    const state = await stateNow();
    const [n, of, ...name] = (await read('step')).split(' ');
    const int = (s: string | undefined) => (/^\d{1,3}$/.test(s ?? '') ? Number(s) : 0);
    const step = int(n);
    const steps = int(of) || DRIVE_STEPS.length;
    let drive: DriveShown | null = null;
    try {
      const j = JSON.parse(await read('drive.json')) as Record<string, unknown>;
      const path = devPath(j.path);
      if (path) drive = { path, model: str(j.model, 80), serial: str(j.serial, 80), size: bytes(j.size) };
    } catch {
      // None yet.
    }
    return { state, said: (await read('said')).replace(/\s+/g, ' ').slice(0, 400), step, steps, stepName: lineOf(name.join(' ')).slice(0, 60), failedStep: state === 'failed' ? step : 0, part: Math.min(100, int(await read('pct'))), drive };
  }

  async function handle(p: string, b: Record<string, unknown>, who: { key: string; name?: string }): Promise<Answer> {
    if (!d.admin(who.key)) return no(403, `"${d.pcName()}" lists its drives and installs onto one only for the admin PC it was minted for.`);
    if (!d.helper()) return no(409, `"${d.pcName()}" was minted before TOMLIN could install onto a drive: mint it again (Settings, Bootable USB).`);
    if (p === DRIVE_STATE_DOOR) return { status: 200, json: { ...(await view()) } };
    if (p === DRIVE_INSTALL_DOOR) return install(b, `"${who.name || 'the admin PC'}" (its admin link)`);
    if (p !== DRIVE_LIST_DOOR) return no(404, 'this PC does not know that door.');
    if ((await stateNow()) === 'installing') return no(409, `"${d.pcName()}" is installing onto a drive now.`);
    return listOnce();
  }

  return { handle, view };
}

/** What the stick's own screen says of an install (src/usbscreen.ts): its lines, and green when done or red when stopped. */
export interface DriveScreen {
  lines: string[];
  tone: '' | 'good' | 'bad';
}

/** The install as the stick's screen says it, read from its files now (null when there is none to say). */
export function driveScreen(run = DRIVE_RUN): DriveScreen | null {
  const read = (name: string) => {
    try {
      return readFileSync(join(run, name), 'utf8').trim();
    } catch {
      return '';
    }
  };
  const state = read('state');
  if (state !== 'installing' && state !== 'installed' && state !== 'failed') return null;
  let model = '';
  try {
    model = str((JSON.parse(read('drive.json')) as Record<string, unknown>).model, 60);
  } catch {
    // An install not begun has none.
  }
  const [n, of, ...name] = read('step').split(' ');
  const step = /^\d{1,3}$/.test(n ?? '') ? Number(n) : 0;
  // A list that failed is not an install that stopped: only an install has a step and a drive.
  if (!model && !step) return null;
  const onto = model || 'the drive';
  const at = step > 0 ? `step ${step} of ${/^\d{1,3}$/.test(of ?? '') ? of : DRIVE_STEPS.length}: ${lineOf(name.join(' '))}` : 'starting';
  if (state === 'installing') return { lines: [`Installing onto ${onto}: ${at}`], tone: '' };
  // Two lines, so a long model name never cuts the words off at 78 characters.
  if (state === 'installed') return { lines: [`Installed onto ${onto}.`, 'Take the stick out and restart this PC.'], tone: 'good' };
  const said = read('said').replace(/\s+/g, ' ');
  return { lines: [`Installing onto ${onto} stopped at ${at}.`, ...(said ? [said] : [])], tone: 'bad' };
}

// ---- The admin PC's side ----

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '');
const bytes = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : 0);
const devPath = (v: unknown) => (typeof v === 'string' && /^\/dev\/[A-Za-z0-9/_.:-]{1,60}$/.test(v) && !v.includes('..') ? v : '');

/** A stick's drive list as it came over the link, each field checked again here (never shown as sent). */
export function cleanDriveList(raw: Record<string, unknown>): DriveList {
  const drives: Drive[] = [];
  for (const x of (Array.isArray(raw.drives) ? raw.drives : []).slice(0, 64)) {
    const g = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const path = devPath(g.path);
    if (!path) continue;
    const size = bytes(g.size);
    const why = str(g.why, 400);
    drives.push({
      path, size, sizeWords: driveSize(size), model: str(g.model, 80), serial: str(g.serial, 80), tran: str(g.tran, 20), usb: g.usb === true,
      parts: (Array.isArray(g.parts) ? g.parts : []).slice(0, 64).map(p => (p && typeof p === 'object' ? p : {}) as Record<string, unknown>).filter(p => devPath(p.path)).map(p => ({ path: devPath(p.path), fstype: str(p.fstype, 20), label: str(p.label, 60), size: bytes(p.size) })),
      holds: str(g.holds, 120), ok: g.ok === true && !why, why, note: str(g.note, 120),
    });
  }
  const m = (raw.models && typeof raw.models === 'object' ? raw.models : {}) as Record<string, unknown>;
  const count = Number.isInteger(m.count) && (m.count as number) >= 0 ? Math.min(m.count as number, 10_000) : 0;
  return { uefi: raw.uefi === true, secureBoot: typeof raw.secureBoot === 'boolean' ? raw.secureBoot : null, why: str(raw.why, 400), drives, models: { count, bytes: count ? bytes(m.bytes) : 0 } };
}

/** A stick's install state as it came over the link, each field checked again here. */
export function cleanInstallView(raw: Record<string, unknown>): DriveInstallView {
  const int = (v: unknown, max: number) => (Number.isSafeInteger(v) && (v as number) >= 0 ? Math.min(max, v as number) : 0);
  const state = STATES.includes(raw.state as DriveState) ? (raw.state as DriveState) : 'idle';
  const steps = int(raw.steps, 99) || DRIVE_STEPS.length;
  const step = Math.min(steps, int(raw.step, 99));
  const g = (raw.drive && typeof raw.drive === 'object' ? raw.drive : {}) as Record<string, unknown>;
  const path = devPath(g.path);
  return {
    state, said: str(raw.said, 400), step, steps, stepName: str(raw.stepName, 60), failedStep: state === 'failed' ? Math.min(steps, int(raw.failedStep, 99)) : 0, part: int(raw.part, 100),
    drive: path ? { path, model: str(g.model, 80), serial: str(g.serial, 80), size: bytes(g.size) } : null,
  };
}
