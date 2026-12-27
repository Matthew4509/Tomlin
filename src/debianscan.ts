// Bootable USB, "Install TOMLIN onto this PC's Debian" (the install stick's second boot entry, tools/stickinstall.ts):
// which of the PC's drives holds a Debian that TOMLIN can be added to, read-only, and why each other one cannot. Every
// rule here is plain logic over what the drives say (lsblk's list, ext4's state, and the files of a drive mounted
// read-only), so it is tested with fake trees (test/debianscan.test.ts); mounting and the install itself are in the tool.
//
// The install entry never formats: it only adds TOMLIN (/opt/tomlin-medium, /var/lib/tomlin-node and its service)
// to a Debian that is there already (an empty drive is Install onto a drive's, src/driveinstall.ts, which wipes it). So a drive is offered only when all of these hold:
//   - Debian 12 or 13 for amd64 (etc/os-release ID=debian, its version from VERSION_ID or etc/debian_version);
//   - on ext4 (Debian's own choice), not encrypted, its file system clean (shut down properly, journal replayed);
//   - at least about 10 GB free;
//   - not on the stick itself;
//   - no newer TOMLIN installed there already (the same or older is brought up to the stick's, keeping its identity).
import { lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { join, posix } from 'node:path';

export const MIN_FREE = 10 * 1024 ** 3;
export const DEBIAN_MAJORS = [12, 13];

/** One block device as `lsblk -J -b -o NAME,PATH,PKNAME,TYPE,FSTYPE,SIZE,LABEL,UUID,PARTUUID,MOUNTPOINT` lists it (flattened). */
export interface Dev {
  path: string;
  /** The whole disk it is on (/dev/sda for /dev/sda2; itself for a disk or an LVM volume with no parent). */
  disk: string;
  type: string;
  fstype: string;
  size: number;
  label?: string;
  uuid?: string;
  partuuid?: string;
  /** Set only when lsblk was asked for them (src/driveinstall.ts: MODEL,SERIAL,TRAN,RM,HOTPLUG,MOUNTPOINTS). */
  model?: string;
  serial?: string;
  tran?: string;
  rm?: boolean;
  hotplug?: boolean;
  mountpoints?: string[];
}

interface LsblkNode {
  name?: string;
  path?: string;
  pkname?: string | null;
  type?: string;
  fstype?: string | null;
  size?: number | string;
  label?: string | null;
  uuid?: string | null;
  partuuid?: string | null;
  model?: string | null;
  serial?: string | null;
  tran?: string | null;
  rm?: boolean | string | number | null;
  hotplug?: boolean | string | number | null;
  mountpoints?: (string | null)[] | null;
  children?: LsblkNode[];
}

/** lsblk's yes/no columns: true/false from util-linux 2.37 on, "1"/"0" before. */
const yes = (v: unknown) => v === true || v === 1 || v === '1';

/** The columns only the drive list asks for, each set only when lsblk gave it (so other callers' devices stay as they were). */
function extra(n: LsblkNode): Partial<Dev> {
  const o: Partial<Dev> = {};
  if (typeof n.model === 'string' && n.model.trim()) o.model = n.model.trim();
  if (typeof n.serial === 'string' && n.serial.trim()) o.serial = n.serial.trim();
  if (typeof n.tran === 'string' && n.tran.trim()) o.tran = n.tran.trim();
  if (n.rm !== undefined && n.rm !== null) o.rm = yes(n.rm);
  if (n.hotplug !== undefined && n.hotplug !== null) o.hotplug = yes(n.hotplug);
  if (Array.isArray(n.mountpoints)) o.mountpoints = n.mountpoints.filter((m): m is string => typeof m === 'string' && m !== '');
  return o;
}

/** lsblk's JSON (a tree of disks, their parts, and volumes inside those) as one flat list, each with the disk it is on. */
export function flatDevices(json: string): Dev[] {
  const out: Dev[] = [];
  const walk = (n: LsblkNode, disk: string) => {
    const path = n.path ?? (n.name ? `/dev/${n.name}` : '');
    if (!path) return;
    const here = n.type === 'disk' || n.type === 'loop' || !disk ? path : disk;
    out.push({ path, disk: here, type: n.type ?? '', fstype: (n.fstype ?? '').trim(), size: Number(n.size) || 0, label: n.label ?? undefined, uuid: n.uuid ?? undefined, partuuid: n.partuuid ?? undefined, ...extra(n) });
    for (const c of n.children ?? []) walk(c, here);
  };
  let parsed: { blockdevices?: LsblkNode[] };
  try {
    parsed = JSON.parse(json);
  } catch {
    return [];
  }
  for (const n of parsed.blockdevices ?? []) walk(n, '');
  return out;
}

/** etc/os-release's KEY=value lines (quotes taken off). */
export function parseOsRelease(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)=(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1).replace(/\\(["'\\$`])/g, '$1');
    out[m[1]] = v;
  }
  return out;
}

export interface FstabLine {
  spec: string;
  dir: string;
  type: string;
  opts: string[];
}

/** etc/fstab's lines (comments and blank lines left out). */
export function parseFstab(text: string): FstabLine[] {
  const out: FstabLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const [spec, dir, type, opts] = line.split(/\s+/);
    if (!spec || !dir) continue;
    out.push({ spec, dir: dir.replace(/\\040/g, ' '), type: type ?? 'auto', opts: (opts ?? 'defaults').split(',') });
  }
  return out;
}

/** The folders TOMLIN writes to (or runs from) that a Debian may have on a partition of their own: mounted too, for the install. */
export const OWN_PARTS = ['/usr', '/var', '/var/lib', '/opt'];

/** fstab's lines for OWN_PARTS, in mount order (a parent before what is inside it). */
export function extraMounts(fstab: FstabLine[]): FstabLine[] {
  return fstab.filter(l => OWN_PARTS.includes(l.dir.replace(/\/+$/, '')) && !l.opts.includes('noauto') && l.type !== 'swap').sort((a, b) => a.dir.length - b.dir.length);
}

/** Which device an fstab spec names: UUID=, LABEL=, PARTUUID=, /dev/disk/by-*, or a /dev path. */
export function findSpec(spec: string, devs: Dev[]): Dev | null {
  const eq = /^(UUID|LABEL|PARTUUID)=("?)(.*)\2$/.exec(spec);
  const by = /^\/dev\/disk\/by-(uuid|label|partuuid)\/(.+)$/.exec(spec);
  const key = eq ? eq[1].toLowerCase() : by ? by[1] : null;
  const val = eq ? eq[3] : by ? by[2].replace(/\\x20/g, ' ') : null;
  if (key && val !== null) {
    const pick = (d: Dev) => (key === 'uuid' ? d.uuid : key === 'label' ? d.label : d.partuuid);
    return devs.find(d => (pick(d) ?? '').toLowerCase() === val.toLowerCase()) ?? null;
  }
  return devs.find(d => d.path === spec) ?? null;
}

/**
 * A path inside a drive mounted at `root`, its links followed as that Debian would follow them (an absolute link
 * target is read from the drive's own top, never the stick's): Debian's etc/os-release is a link to
 * ../usr/lib/os-release, and its loader under lib64 an absolute link. null when it is not there or the links loop.
 */
export function resolveIn(root: string, path: string): string | null {
  let parts = path.split('/').filter(Boolean);
  let done: string[] = [];
  for (let hops = 0; parts.length; ) {
    const name = parts.shift()!;
    if (name === '.') continue;
    if (name === '..') {
      done.pop();
      continue;
    }
    const here = join(root, ...done, name);
    let st;
    try {
      st = lstatSync(here);
    } catch {
      return null;
    }
    if (!st.isSymbolicLink()) {
      done.push(name);
      continue;
    }
    if (++hops > 40) return null;
    const to = readlinkSync(here).replace(/\\/g, '/');
    if (to.startsWith('/')) done = [];
    parts = [...to.split('/').filter(Boolean), ...parts];
  }
  return join(root, ...done);
}

function readIn(root: string, path: string): string | null {
  const f = resolveIn(root, path);
  if (!f) return null;
  try {
    return readFileSync(f, 'utf8');
  } catch {
    return null;
  }
}

const thereIn = (root: string, path: string) => resolveIn(root, path) !== null;

/** What a drive mounted read-only at `root` says about itself. */
export interface RootFacts {
  os: Record<string, string> | null;
  debianVersion: string | null;
  hostname: string | null;
  amd64: boolean;
  fstab: FstabLine[];
  /** The TOMLIN installed there by an install stick, if any (/opt/tomlin-medium/app/package.json). */
  tomlin: string | null;
}

export function readRoot(root: string): RootFacts {
  const osText = readIn(root, 'etc/os-release') ?? readIn(root, 'usr/lib/os-release');
  let tomlin: string | null = null;
  try {
    const v = JSON.parse(readIn(root, 'opt/tomlin-medium/app/package.json') ?? '').version;
    if (typeof v === 'string') tomlin = v;
  } catch {}
  // amd64: Debian's x86-64 library folder and its loader (either the link Debian keeps in lib64, or the file itself).
  const amd64 = thereIn(root, 'usr/lib/x86_64-linux-gnu') && ['lib64/ld-linux-x86-64.so.2', 'usr/lib64/ld-linux-x86-64.so.2', 'usr/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2'].some(p => lexists(root, p));
  return {
    os: osText === null ? null : parseOsRelease(osText),
    debianVersion: readIn(root, 'etc/debian_version')?.trim() || null,
    hostname: readIn(root, 'etc/hostname')?.trim().split(/\s+/)[0] || null,
    amd64,
    fstab: parseFstab(readIn(root, 'etc/fstab') ?? ''),
    tomlin,
  };
}

/** The path is there as a file, folder or link (a link to a loader is enough: it is not followed out of the drive). */
function lexists(root: string, path: string): boolean {
  const dir = resolveIn(root, posix.dirname(path));
  if (!dir) return false;
  try {
    lstatSync(join(dir, posix.basename(path)));
    return true;
  } catch {
    return false;
  }
}

/** Debian's major version (12, 13, ...) or null: from VERSION_ID, else etc/debian_version ("12.8"; "trixie/sid" is not a release). */
export function debianMajor(f: RootFacts): number | null {
  const id = f.os?.VERSION_ID ?? '';
  const m = /^(\d+)/.exec(id) ?? /^(\d+)\./.exec(f.debianVersion ?? '') ?? /^(\d+)$/.exec(f.debianVersion ?? '');
  return m ? Number(m[1]) : null;
}

/** -1, 0 or 1: dotted versions compared number by number ("2.3.10" is newer than "2.3.9"). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/).map(n => Number.parseInt(n, 10) || 0);
  const pb = b.split(/[.-]/).map(n => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** ext4's own state, from `dumpe2fs -h`: clean only when it says clean and has no journal left to replay. */
export function ext4State(dumpe2fs: string): 'clean' | 'not clean' | 'unknown' {
  const state = /^Filesystem state:\s*(.+)$/m.exec(dumpe2fs)?.[1].trim();
  if (!state) return 'unknown';
  const features = /^Filesystem features:\s*(.+)$/m.exec(dumpe2fs)?.[1] ?? '';
  return state === 'clean' && !/\bneeds_recovery\b/.test(features) ? 'clean' : 'not clean';
}

/** One device as the scan saw it, and whether TOMLIN can go there (`why` says why not). */
export interface Seen {
  dev: Dev;
  /** Set when it was mounted read-only and read (Linux file systems only). */
  facts?: RootFacts;
  /** ext4's state (ext4 only). */
  state?: 'clean' | 'not clean' | 'unknown';
  /** Bytes free for a plain user's files on it, when it was mounted. */
  free?: number;
  ok: boolean;
  why: string;
  /** For the list: "Debian 13 (trixie)" and the PC's name. */
  version?: string;
  name?: string;
}

/** The file systems worth mounting read-only to look for a Debian. */
export const LINUX_FS = ['ext4', 'ext3', 'ext2', 'btrfs', 'xfs'];

/** What the stick says plainly about a device it will not install on, or that it can install on. */
export function judge(dev: Dev, o: { stickDisk: string | null; stickTomlin: string | null; facts?: RootFacts; state?: Seen['state']; free?: number }): Seen {
  const seen: Seen = { dev, facts: o.facts, state: o.state, free: o.free, ok: false, why: '' };
  const no = (why: string) => ({ ...seen, why });
  if (o.stickDisk && dev.disk === o.stickDisk) return no('the stick itself');
  const fs = dev.fstype.toLowerCase();
  if (fs === 'crypto_luks') return no('encrypted (LUKS): the stick cannot see inside. Start that Debian from its drive and use the three lines in INSTALL-ON-DEBIAN.txt on the stick instead.');
  if (fs === 'bitlocker') return no('locked with BitLocker (Windows): not a Debian.');
  if (fs === 'ntfs' || fs === 'ntfs3') return no('Windows (NTFS): not a Debian.');
  if (fs === 'lvm2_member') return no('LVM: the stick does not open LVM volumes. Start that Debian from its drive and use the three lines in INSTALL-ON-DEBIAN.txt on the stick instead.');
  if (!LINUX_FS.includes(fs)) return no(fs ? `${fs}: not a Linux system drive.` : 'no file system on it.');
  const f = o.facts;
  if (!f || !f.os) return no('no Debian on it (no etc/os-release): a data or home drive, or not a system drive.');
  const major = debianMajor(f);
  const pretty = f.os.PRETTY_NAME || `${f.os.NAME ?? 'Linux'} ${f.os.VERSION ?? ''}`.trim();
  seen.version = f.os.ID === 'debian' && major ? `Debian ${major}${f.os.VERSION_CODENAME ? ` (${f.os.VERSION_CODENAME})` : ''}` : pretty;
  seen.name = f.hostname ?? undefined;
  if (f.os.ID !== 'debian') return { ...no(`${pretty}: TOMLIN installs onto Debian only.`), version: seen.version, name: seen.name };
  const keep = (why: string) => ({ ...no(why), version: seen.version, name: seen.name });
  if (!major || !DEBIAN_MAJORS.includes(major)) return keep(`${seen.version}${major ? '' : ` (${f.debianVersion ?? 'no version'})`}: TOMLIN installs onto Debian 12 or 13 only.`);
  if (!f.amd64) return keep('not a 64-bit PC (amd64) Debian.');
  if (fs !== 'ext4') return keep(`on ${fs}: this installer handles ext4 only (Debian's own choice). Start that Debian from its drive and use the three lines in INSTALL-ON-DEBIAN.txt on the stick instead.`);
  if (o.state !== 'clean') return keep(`its file system is ${o.state === 'not clean' ? 'not clean' : 'in an unknown state'} (a power cut, or Windows-style fast start-up, or it is hibernated). Start that Debian once and shut it down properly, then try again.`);
  if (o.free === undefined) return keep('its free space could not be read.');
  if (o.free < MIN_FREE) return keep(`only ${gb(o.free)} free: TOMLIN needs about ${gb(MIN_FREE)} (more for models). Make room on it first.`);
  if (f.tomlin && o.stickTomlin && compareVersions(f.tomlin, o.stickTomlin) > 0) return keep(`a newer TOMLIN (${f.tomlin}) is installed on it already than this stick carries (${o.stickTomlin}). Mint the stick again on the admin PC, or leave it as it is.`);
  return { ...seen, ok: true, why: f.tomlin ? `TOMLIN ${f.tomlin} is there: brought up to ${o.stickTomlin ?? 'the stick\'s'}, keeping this PC's identity.` : '' };
}

export const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

/** When no drive can take TOMLIN: the one plain sentence for it. */
export function noneWhy(seen: Seen[]): string {
  const others = seen.filter(s => s.why !== 'the stick itself');
  const debians = others.filter(s => s.facts?.os?.ID === 'debian');
  if (debians.length) return 'A Debian was found, but TOMLIN cannot be added to it here: see why beside it above.';
  const fs = others.map(s => s.dev.fstype.toLowerCase());
  if (fs.some(f => f === 'crypto_luks' || f === 'lvm2_member')) return 'No Debian the stick can see: a drive is encrypted or uses LVM. Start that Debian from its drive and use the three lines in INSTALL-ON-DEBIAN.txt on the stick instead.';
  const fsys = fs.filter(Boolean);
  if (fsys.length && fsys.every(f => f === 'ntfs' || f === 'ntfs3' || f === 'bitlocker' || f === 'vfat')) return 'Only Windows was found on this PC (NTFS or BitLocker). Install Debian 12 or 13 on it first (from a plain Debian USB: it can wipe the drive it goes on, so back up first), then boot this entry again.';
  return 'No Debian was found on this PC\'s drives. Install Debian 12 or 13 on it first (from a plain Debian USB: it can wipe the drive it goes on, so back up first), then boot this entry again.';
}

/**
 * Said once TOMLIN is on the drive: what the user does next, and plainly what an NVIDIA card needs. The driver is not
 * built here: the installed PC's own start script (tools/usbnode/start.sh) builds it at its first start, for the kernel
 * that Debian runs then, with that kernel's headers from Debian. With Secure Boot on, that unsigned driver would not
 * load, so the start script does not try: the user turns Secure Boot off (TOMLIN asks for no key enrolment).
 * `secureBoot` null: a PC started the old way (BIOS), which has none.
 */
export function afterWords(o: { nvidia: boolean; secureBoot: boolean | null }): string[] {
  const out = [
    'TOMLIN is installed on this PC\'s Debian as a node. What to do now:',
    '1. Take the stick out, then restart. The PC starts from its own drive. (If it starts the stick again, or Windows,',
    '   pick its Debian drive in the PC\'s boot menu at power-on: F9, F12 or Esc on most PCs.)',
    '2. Leave a network cable in for its first start: TOMLIN fetches a few packages from Debian (a minute or two).',
    '3. On the admin PC: Settings, Add another PC, Find PCs on my network. This PC is listed as waiting: press Approve, then Add.',
  ];
  if (o.nvidia && o.secureBoot === true) {
    out.push(
      '',
      'This PC has an NVIDIA card, and Secure Boot is on. The NVIDIA driver TOMLIN builds for this Debian is not signed,',
      'so it would not load. To use the card: at power-on open the PC\'s firmware setup (F10, F2 or Del on most PCs),',
      'turn Secure Boot off (often under Security or Boot), save and restart. TOMLIN then builds the driver at its next',
      'start. Until then TOMLIN runs on the processor; nothing asks you to enrol a key.',
    );
  } else if (o.nvidia) {
    out.push(
      '',
      'This PC has an NVIDIA card. At its first start from its drive TOMLIN builds NVIDIA\'s driver for this Debian\'s own',
      'kernel in the background (10 to 20 minutes, fetching that kernel\'s headers from Debian: keep the cable in). It',
      'runs on the processor meanwhile and restarts by itself to use the card. If the driver cannot be built because this',
      'Debian is out of date, update it (as root: apt update, then apt full-upgrade) and restart: it is tried again for',
      'the new kernel.',
    );
  }
  out.push('', 'To take TOMLIN off that PC again, as root on it: sh /opt/tomlin-medium/stick/uninstall.sh');
  return out;
}

/** One line of the list the user picks from. */
export function listLine(n: number | null, s: Seen): string {
  const head = `${n === null ? '   ' : `${String(n).padStart(2)}.`} ${s.dev.path}  ${gb(s.dev.size)}`;
  const what = [s.version, s.name ? `named ${s.name}` : '', s.free !== undefined ? `${gb(s.free)} free` : ''].filter(Boolean).join(', ');
  return `${head}${what ? `  ${what}` : ''}${s.ok ? (s.why ? `  (${s.why})` : '') : `  - not offered: ${s.why}`}`;
}
