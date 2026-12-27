// Bootable USB (Settings), step 3: Mint. Adds TOMLIN to a Debian live stick that Rufus made, from Windows. Everything
// goes on the stick's first part (FAT32, which Windows writes; the persistent part Rufus makes is ext3, which it does
// not):
//   tomlin/tomlin-node.json  the admin's public key, this stick's own id and key pair, and the ticks a node starts with (src/usbnode.ts reads it on the node)
//   tomlin/app/              this TOMLIN (src, public, registry, node_modules without other platforms' parts)
//   tomlin/stick/            start.sh, pick.sh, the service and the startup melody (tools/usbnode/ in this folder)
//   tomlin/hook.sh           the boot hook named on the TOMLIN node entries
//   tomlin/downloads/        Node.js and the llama.cpp builds for Linux (tools/usbnode/pins.json, checked by SHA-256)
//   tomlin/models/           models to start with (optional; under 4 GB each on FAT32)
// and the boot menus get the TOMLIN node entries (the originals kept once as *.tomlin-orig). The node runs
// TOMLIN itself, so a stick PC is an ordinary linked PC.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, createReadStream, createWriteStream, existsSync, lstatSync, readFileSync, renameSync, rmSync, statSync, statfsSync, writeFileSync } from 'node:fs';
import { access, copyFile, cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { INSTALL_LABEL, madeWithPersistence, NO_PARTITION_WORDS, patchGrub, patched, patchSyslinux, patchTimeout, strip, unpatchSyslinux } from './usbmenu.ts';
import { cleanStick, STICK_ALLOW, type StickConfig } from './usbnode.ts';
import type { Allow } from './carry.ts';
import * as adminkey from './adminkey.ts';
import { SKIP as UPDATE_SKIP } from './update.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
/** The app folder (the one holding src/). */
export const APP_DIR = resolve(HERE, '..');
export const USB_DIR = join(APP_DIR, 'tools', 'usbnode');
const FAT32_MAX = 2 ** 32 - 1;
const MB = 2 ** 20;

/** `npm`: an npm package (sharp's Linux build), unpacked into the stick's node_modules rather than copied as a file. */
export interface Pin { file: string; url: string; bytes: number; sha256: string; runner?: string; optional?: boolean; licence?: string; npm?: string }

/** An npm package's .tgz unpacked into `dest` (its "package/" folder laid flat), with Windows' own tar or the system's. */
export async function unpackNpm(tgz: string, dest: string): Promise<void> {
  await mkdir(dest, { recursive: true });
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  await new Promise<void>((ok, fail) => execFile(tar, ['-xzf', tgz, '-C', dest, '--strip-components=1'], { windowsHide: true, timeout: 120_000 }, e => (e ? fail(new Error(`${basename(tgz)} could not be unpacked (${e.message}).`)) : ok())));
}
export interface Pins { parts: Record<string, Pin>; debianIso: Pin }

/** True when something is at `path`; the size of a file there, or -1 (asked without holding up the rest of TOMLIN). */
const there = (path: string) => access(path).then(() => true, () => false);
const sizeAt = (path: string) => stat(path).then(s => s.size, () => -1);

export const readPins = (dir = USB_DIR): Pins => JSON.parse(readFileSync(join(dir, 'pins.json'), 'utf8')) as Pins;

/** The parts a stick takes: Node.js, CPU and Vulkan always; the CUDA build and its runtime only when asked. */
export const wanted = (pins: Pins, cuda: boolean) => Object.entries(pins.parts).filter(([, p]) => cuda || !p.optional).map(([id, p]) => ({ id, ...p }));

export function sha256File(path: string, onBytes?: (n: number) => void): Promise<string> {
  return new Promise((ok, fail) => {
    const h = createHash('sha256');
    createReadStream(path).on('data', d => {
      h.update(d);
      onBytes?.(d.length);
    }).on('end', () => ok(h.digest('hex'))).on('error', fail);
  });
}

/**
 * One pinned file downloaded into `dir`, checked by SHA-256 (a file already there and right is kept). Cut short or
 * wrong, nothing is left under the real name.
 */
export async function fetchPin(p: Pin, dir: string, o: { say?: (l: string) => void; progress?: (got: number, of: number) => void; signal?: AbortSignal; fetcher?: typeof fetch } = {}): Promise<string> {
  const say = o.say ?? (() => undefined);
  await mkdir(dir, { recursive: true });
  const dest = join(dir, p.file);
  if ((await sizeAt(dest)) === p.bytes) {
    if ((await sha256File(dest)) === p.sha256) return dest;
    await rm(dest, { force: true });
  }
  say(`${p.file}: downloading ${(p.bytes / MB).toFixed(0)} MB from ${new URL(p.url).host}...`);
  const res = await (o.fetcher ?? fetch)(p.url, { redirect: 'follow', signal: o.signal });
  if (!res.ok || !res.body) throw new Error(`${p.file}: the download failed (${res.status}).`);
  const part = `${dest}.part`;
  let got = 0;
  try {
    const counted = Readable.fromWeb(res.body as never);
    counted.on('data', (d: Buffer) => {
      got += d.length;
      o.progress?.(got, p.bytes);
    });
    await pipeline(counted, createWriteStream(part));
  } catch (e) {
    await rm(part, { force: true });
    throw new Error(`${p.file}: the download was cut short (${(e as Error).message}). Press it again: it starts afresh.`);
  }
  const sum = await sha256File(part);
  if (sum !== p.sha256) {
    await rm(part, { force: true });
    throw new Error(`${p.file}: the file that arrived is not the pinned one (SHA-256 ${sum.slice(0, 12)}...), so it was deleted.`);
  }
  await rm(dest, { force: true });
  await rename(part, dest);
  say(`${p.file}: done and checked.`);
  return dest;
}

/** Which of the stick's parts are in the cache already (by size; the SHA-256 is checked again at Mint). */
export function partsHere(cache: string, cuda: boolean, pins = readPins()): { file: string; bytes: number; here: boolean; optional: boolean }[] {
  return wanted(pins, cuda).map(p => ({ file: p.file, bytes: p.bytes, optional: p.optional === true, here: existsSync(join(cache, p.file)) && statSync(join(cache, p.file)).size === p.bytes }));
}

/**
 * Copies under a .part name and renames: a copy cut short (the stick pulled) never has the real name, so it is redone.
 * With `onBytes`, copied as a stream that counts what is written, for Mint's progress bar.
 */
async function copyWhole(from: string, to: string, onBytes?: (n: number) => void): Promise<void> {
  const part = `${to}.part`;
  await rm(part, { force: true });
  if (onBytes) {
    const counted = createReadStream(from);
    counted.on('data', d => onBytes(d.length));
    await pipeline(counted, createWriteStream(part));
  } else await copyFile(from, part);
  await rm(to, { force: true });
  await rename(part, to);
}

/** Clears the read-only mark of a file that is there, so a rename may go over it (Windows refuses one over a read-only file). */
function writableSync(file: string): void {
  try {
    const s = lstatSync(file);
    if (s.isFile() && !(s.mode & 0o200)) chmodSync(file, s.mode | 0o200);
  } catch {
    // not there: nothing to clear
  }
}

/**
 * Writes a whole file under a .part name and renames it over the old one: a stick pulled mid-write never leaves a menu
 * cut short, and the old file is never deleted first (pulled between the two, the stick had no menu to boot from).
 */
function writeWhole(to: string, text: string): void {
  const part = `${to}.part`;
  writeFileSync(part, text);
  writableSync(to);
  renameSync(part, to);
}

/** writeWhole, without holding up the rest of TOMLIN while the stick is written. */
async function writeWholeSoon(to: string, text: string): Promise<void> {
  const part = `${to}.part`;
  await writeFile(part, text);
  writableSync(to);
  await rename(part, to);
}

/** The menu files a Debian live stick has that hold a live entry, and which patcher each takes. */
export function menuFiles(root: string): Array<{ path: string; kind: 'grub' | 'syslinux' }> {
  const out: Array<{ path: string; kind: 'grub' | 'syslinux' }> = [];
  for (const p of ['boot/grub/grub.cfg', 'boot/grub/x86_64-efi/grub.cfg', 'boot/grub/loopback.cfg']) {
    const f = join(root, p);
    if (existsSync(f) && /\bboot=live\b/.test(readFileSync(f, 'utf8'))) out.push({ path: f, kind: 'grub' });
  }
  for (const p of ['isolinux/live.cfg', 'isolinux/isolinux.cfg', 'isolinux/menu.cfg', 'syslinux.cfg']) {
    const f = join(root, p);
    if (existsSync(f) && /\bboot=live\b/.test(readFileSync(f, 'utf8'))) {
      out.push({ path: f, kind: 'syslinux' });
      break;
    }
  }
  return out;
}

/** isolinux's top files that may set their own timeout after the live menu is read (not the menu file itself). */
export function timeoutFiles(root: string, menus = menuFiles(root)): string[] {
  return ['isolinux/isolinux.cfg', 'syslinux.cfg', 'isolinux/syslinux.cfg'].map(p => join(root, p)).filter(f => existsSync(f) && !menus.some(m => m.path === f));
}

/** Puts the TOMLIN node entries in the stick's menus (the originals kept once as *.tomlin-orig). Returns the files changed. */
export function patchMenus(root: string, menus = menuFiles(root), install = false): string[] {
  const done: string[] = [];
  const keepOrig = (path: string, text: string) => {
    const orig = `${path}.tomlin-orig`;
    if (!existsSync(orig) && !patched(text)) writeWhole(orig, text);
  };
  for (const m of menus) {
    const text = readFileSync(m.path, 'utf8');
    keepOrig(m.path, text);
    writeWhole(m.path, m.kind === 'grub' ? patchGrub(text, install) : patchSyslinux(text, install));
    done.push(m.path);
  }
  if (menus.some(m => m.kind === 'syslinux')) {
    for (const f of timeoutFiles(root, menus)) {
      const text = readFileSync(f, 'utf8');
      if (!/^\s*timeout\s/im.test(text) && !patched(text)) continue;
      keepOrig(f, text);
      writeWhole(f, patchTimeout(text));
      done.push(f);
    }
  }
  return done;
}

export interface StickLook {
  /** The drive as given (E:\). */
  root: string;
  /** A Debian live stick (live/filesystem.squashfs). */
  live: boolean;
  /** Its menus with a live entry. */
  menus: number;
  free: number | null;
  /** Minted before (tomlin/tomlin-node.json), and with which key's tag. */
  minted: boolean;
  tag: string;
  /** The id this stick was minted with last time ('' when not minted or unreadable): minted again, that key is replaced. */
  stickId: string;
  /** What is wrong, in words ('' when it can be minted). */
  why: string;
}

/** What a drive looks like, for the page's drive list and before Mint. */
export function inspect(root: string): StickLook {
  const live = existsSync(join(root, 'live', 'filesystem.squashfs'));
  const menus = live ? menuFiles(root).length : 0;
  let free: number | null = null;
  try {
    const s = statfsSync(root);
    free = s.bavail * s.bsize;
  } catch {
    // Not read.
  }
  let tag = '';
  let stickId = '';
  const cfgFile = join(root, 'tomlin', 'tomlin-node.json');
  const minted = existsSync(cfgFile);
  if (minted) {
    try {
      const was = cleanStick(JSON.parse(readFileSync(cfgFile, 'utf8')));
      tag = adminkey.keyTag(was?.adminPub ?? '');
      stickId = adminkey.cleanStickId(was?.stick?.id) || '';
    } catch {
      // Unreadable: minted again over it.
    }
  }
  const why = !live ? `${root} is not a Debian live stick (no live\\filesystem.squashfs). Do step 3 in Rufus first, with the Debian ISO.`
    : !menus ? `${root} has no boot menu with a live entry (boot\\grub\\grub.cfg or isolinux).` : '';
  return { root, live, menus, free, minted, tag, stickId, why };
}

/** The drives Windows shows as removable (letters D: to Z:), each looked at. On another system: none. */
export function removableDrives(listRemovable: () => string[]): StickLook[] {
  return listRemovable().map(r => inspect(r));
}

/**
 * The app files a stick carries: what an update carries (src/update.ts PARTS) but the runners and the launchers. Every
 * part of the build id (BUILD_PARTS) goes whole, as an update sends it, so the node's build is this PC's and the admin
 * does not see it as "other files".
 */
export const APP_PARTS = ['src', 'public', 'tools', 'registry', 'node_modules', 'package.json', 'package-lock.json', 'runtimes.json', 'LICENSE', 'THIRD-PARTY.md'];
/**
 * Left off the stick in node_modules: the type check's tools, the Windows builds of the picture tools and ONNX runtime,
 * PDF.js's extras (the Linux ones stay, and sharp's Linux build is added from the parts), and Dawn's Windows build (its
 * Linux x64 build stays: GPU compute through the stick's Vulkan). Elsewhere: what an update
 * leaves off (src/update.ts SKIP).
 */
export const APP_SKIP_MODULES = /node_modules[\\/](typescript|@typescript|@types|undici-types)([\\/]|$)|node_modules[\\/]\.bin([\\/]|$)|@napi-rs[\\/]|pdfjs-dist[\\/](build|web|image_decoders|types|wasm|iccs)[\\/]|pdfjs-dist[\\/]legacy[\\/](web|image_decoders)[\\/]|pdfjs-dist[\\/].*\.map$|pdfjs-dist[\\/]legacy[\\/]build[\\/]pdf\.(sandbox|min|worker\.min)|onnxruntime-node[\\/]bin[\\/]napi-v\d+[\\/](darwin|win32)|@img[\\/]sharp-(?!linux-x64|libvips-linux-x64)|webgpu[\\/]dist[\\/](darwin|linux-arm64|win32)|webgpu[\\/]build[\\/]|@webgpu[\\/]types([\\/]|$)|\.(part|zip)$/i;
/** Whether a path inside the app folder ("\src\x.ts") is left off the stick. */
export const leftOff = (path: string) => (/(^|[\\/])node_modules([\\/]|$)/.test(path) ? APP_SKIP_MODULES.test(path) : UPDATE_SKIP.test(path));

/**
 * The steps to install from an install stick, written on it as tomlin/INSTALL-ON-DEBIAN.txt, shown after Mint and in
 * Help. Linux runs nothing from a stick by itself, and a Debian with no desktop does not even open it (12 Dec 2026: the
 * owner's fresh Debian showed nothing under /media). So the steps make the person root first (sudo -i, or su - on a
 * Debian set up with a root password, which gives its user no sudo), then find the stick by what is on it, read-only,
 * whatever its name (Rufus's names hold spaces) and whether or not a desktop opened it.
 */
export const INSTALL_ROOT_LINE = 'sudo -i';
export const INSTALL_ROOT_LINE_SU = 'su -';
export const INSTALL_LINES = [
  'mkdir -p /mnt/stick',
  // Shortest that still checks for the installer itself (a PC's own drive may hold a folder named tomlin): typed by hand.
  'for p in /dev/sd?[0-9]*; do mount -o ro $p /mnt/stick && [ -f /mnt/stick/tomlin/stick/install.sh ] && break; umount /mnt/stick; done 2>/dev/null',
  'sh /mnt/stick/tomlin/stick/install.sh',
];
export const INSTALL_WORDS = [
  'TOMLIN: install it on a PC that has Debian installed (as a node of your admin PC)',
  '',
  'This adds TOMLIN to a Debian already there and never formats. Installing Debian is yours to do, and it can wipe the',
  'drive it goes on: back up first. To put TOMLIN on an empty drive instead, use Install onto a drive in that PC\'s window',
  'on your main PC, which wipes the drive you pick.',
  '',
  '1. Start the PC from its own drive (its Debian), not from this stick. Then plug this stick in.',
  '2. Log in. On a desktop, open a terminal (Activities, type Terminal).',
  `3. Type ${INSTALL_ROOT_LINE} and press Enter, and give your password. If it says command not found, or that you are`,
  `   not in the sudoers file (Debian was set up with a root password), type ${INSTALL_ROOT_LINE_SU} instead and give the`,
  '   root password.',
  '4. Type these three lines, each followed by Enter. The second finds this stick (read-only), opened or not:',
  ...INSTALL_LINES.map(l => `     ${l}`),
  '5. Wait for "TOMLIN is installed on this PC as a node" (a few minutes). If it says TOMLIN did not start, it shows',
  '   why: send that text to whoever looks after your TOMLIN.',
  '6. On the admin PC: Settings, Add another PC, Find PCs on my network. The PC is listed as waiting: press Approve, then Add.',
  '',
  'Or from the stick itself: start the PC from this stick and pick "Install TOMLIN onto this PC\'s Debian" in its boot menu.',
  'It warns first (type INSTALL), looks at the drives read-only, lists the Debian 12 or 13 ones it can use, and adds',
  'TOMLIN to the one you pick; it never formats. Then take the stick out and restart, and do step 6.',
  '',
  'The stick can be taken out once the installer ends. To take TOMLIN off that PC again, as root:',
  '     sh /opt/tomlin-medium/stick/uninstall.sh',
  '',
].join('\n');

export interface MintOptions {
  /** The admin's PUBLIC key (its private half never goes onto a stick). */
  adminPub: string;
  /** This stick's own identity, made for it alone (src/adminkey.ts newStick). */
  stick: adminkey.StickIdentity;
  /**
   * An install stick (src/installkey.ts): the install key written beside the config, with which the stick vouches for
   * each PC it installs on its own Debian (src/installnode.ts). Unset: a live stick only, as before.
   */
  install?: adminkey.StickIdentity;
  admin: string;
  name?: string;
  allow?: Allow;
  port?: number;
  /** "Melody on startup": a short tune from the PC speaker when TOMLIN is up, a low "uh oh" when it could not start (tools/usbnode/tune.sh). Off unless asked. */
  melody?: boolean;
  version: string;
  cuda?: boolean;
  models?: string[];
  /** Where the Linux downloads are (the page's Get the parts puts them there). */
  cache: string;
  /** The app folder copied (this one unless a test gives another). */
  app?: string;
  /** Skip the SHA-256 check of the downloads (tests). */
  trust?: boolean;
  say?: (line: string) => void;
  /** Each step as it starts: its number, how many steps there are, and its name in plain words (mintSteps). */
  step?: (n: number, of: number, name: string) => void;
  /** Bytes done of the step's bytes, where they are known (checking and copying); a new step starts again from 0. */
  progress?: (got: number, of: number) => void;
  /** How an npm part is unpacked (tests give their own). */
  unpack?: (tgz: string, dest: string) => Promise<void>;
}

/**
 * The error to show when writing failed: when the stick itself is gone (pulled out, or its drive letter dropped), says
 * so; anything else as it was. Files are copied under .part names, so what is on the stick is whole or redone next time.
 */
async function stickGone(root: string, e: unknown): Promise<unknown> {
  if (await there(join(root, 'live', 'filesystem.squashfs'))) return e;
  return new Error(`The stick at ${root} went away while it was being written (${(e as Error)?.message ?? e}). Plug it back in and press Mint again: what was copied whole is kept, the rest is copied again.`);
}

/** The config written on the stick. */
export function stickConfig(o: MintOptions, now = new Date()): StickConfig {
  const c = cleanStick({ v: 2, adminPub: o.adminPub, stick: o.stick, admin: o.admin, name: o.name ?? 'USB node', allow: o.allow ?? STICK_ALLOW, port: o.port ?? 8741, melody: o.melody === true, minted: now.toISOString(), version: o.version });
  if (!c) throw new Error('This PC has no admin key yet: make one first.');
  return c;
}

/** Mint's steps in plain words, in order: the copy of models only when there are models to copy. */
export const mintSteps = (models: boolean): string[] => [
  'Checking the stick and the downloads',
  'Copying TOMLIN onto the stick',
  'Writing this stick\'s identity and start scripts',
  'Copying Node.js and the chat runners onto the stick',
  ...(models ? ['Copying the models onto the stick'] : []),
  'Putting TOMLIN node in the boot menu',
];

/** The files under `dir` that go on the stick (leftOff counts from `app`), each with its size: Mint's bytes to copy. */
async function appFiles(app: string, dir: string): Promise<Map<string, number>> {
  const sizes = new Map<string, number>();
  const s = await stat(dir).catch(() => null);
  if (!s) return sizes;
  if (s.isFile()) return leftOff(dir.slice(app.length)) ? sizes : sizes.set(dir, s.size);
  for (const e of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const path = join(e.parentPath, e.name);
    if (leftOff(path.slice(app.length))) continue;
    const size = await sizeAt(path);
    if (size >= 0) sizes.set(path, size);
  }
  return sizes;
}

/** Mint: writes TOMLIN, the admin's public key and this stick's own identity onto the stick at `root` (a drive letter such as E:\). Returns the lines shown. */
export async function mintStick(root: string, o: MintOptions): Promise<string[]> {
  // Mint puts its models side by side in tomlin/models: two files with one name (vision files often share one, such as
  // mmproj-F16.gguf) would land on one another.
  const sameName = (o.models ?? []).find((m, i, all) => all.findIndex(x => basename(x).toLowerCase() === basename(m).toLowerCase()) !== i);
  if (sameName) throw new Error(`Two of the models are called ${basename(sameName)}: on the stick one would go over the other. Mint without one of them.`);
  const lines: string[] = [];
  const say = (l: string) => {
    lines.push(l);
    o.say?.(l);
  };
  const names = mintSteps((o.models ?? []).length > 0);
  const step = (name: string) => o.step?.(names.indexOf(name) + 1, names.length, name);
  /** Bytes of the step running now: `of` known up front, `got` counted as they go. */
  const bytes = (of: number) => {
    let got = 0;
    o.progress?.(0, of);
    return (n: number) => {
      got = Math.min(of, got + n);
      o.progress?.(got, of);
    };
  };
  step(names[0]!);
  const look = inspect(root);
  if (look.why) throw new Error(look.why);
  const config = stickConfig(o);
  const pins = readPins(join(o.app ?? APP_DIR, 'tools', 'usbnode'));
  const parts = wanted(pins, o.cuda === true);
  const cached = await Promise.all(parts.map(p => there(join(o.cache, p.file))));
  const missing = parts.filter((p, i) => !cached[i]);
  if (missing.length) throw new Error(`Not downloaded yet: ${missing.map(p => p.file).join(', ')}. Press "Get the parts" first.`);
  const modelBytes = new Map<string, number>();
  for (const m of o.models ?? []) {
    if (!/\.gguf$/i.test(m)) throw new Error(`${basename(m)} is not a .gguf model.`);
    modelBytes.set(m, (await stat(m)).size);
    if (modelBytes.get(m)! > FAT32_MAX) throw new Error(`${basename(m)} is over 4 GB, which the stick's FAT32 part cannot hold. Send it to the node once it is linked instead (Models, Send to a PC).`);
  }
  const onStick = async (name: string, folder: string, bytes: number) => (await sizeAt(join(root, 'tomlin', folder, name))) === bytes;
  let need = 400 * MB;
  for (const p of parts) if (!(await onStick(p.file, 'downloads', p.bytes))) need += p.bytes;
  for (const m of o.models ?? []) if (!(await onStick(basename(m), 'models', modelBytes.get(m)!))) need += modelBytes.get(m)!;
  if (look.free !== null && look.free < need) throw new Error(`The stick has ${(look.free / 2 ** 30).toFixed(1)} GB free on its first part; Mint needs ${(need / 2 ** 30).toFixed(1)} GB. In Rufus, make the persistent partition smaller, or leave models off.`);

  if (!o.trust) {
    const sizes = await Promise.all(parts.map(p => sizeAt(join(o.cache, p.file))));
    const checked = bytes(sizes.reduce((s, n) => s + Math.max(0, n), 0));
    for (const p of parts) {
      if ((await sha256File(join(o.cache, p.file), checked)) !== p.sha256) throw new Error(`${p.file} is not the pinned file (SHA-256 differs). Press "Get the parts" again: it is downloaded afresh.`);
    }
    say(`Checked ${parts.length} downloads (SHA-256).`);
  }

  const app = o.app ?? APP_DIR;
  const usb = join(app, 'tools', 'usbnode');
  try {
    const t = join(root, 'tomlin');
    await mkdir(join(t, 'downloads'), { recursive: true });
    await mkdir(join(t, 'models'), { recursive: true });
    // TOMLIN itself, replaced whole each time (under app.part, then renamed: a stick pulled mid-copy keeps the old one).
    step(names[1]!);
    say('Copying TOMLIN onto the stick (a few minutes on a slow stick)...');
    const appPart = join(t, 'app.part');
    const appOld = join(t, 'app.old');
    // A stick pulled between the two renames below the last time: its TOMLIN is put back first.
    if (!(await there(join(t, 'app'))) && (await there(appOld))) await rename(appOld, join(t, 'app'));
    await rm(appPart, { recursive: true, force: true });
    await rm(appOld, { recursive: true, force: true });
    // Sized first, so the bar moves as each file is copied (counted as cp reaches it).
    const sizes = new Map<string, number>();
    for (const p of APP_PARTS) for (const [f, n] of await appFiles(app, join(app, p))) sizes.set(f, n);
    const copied = bytes([...sizes.values()].reduce((s, n) => s + n, 0));
    for (const p of APP_PARTS) {
      const from = join(app, p);
      if (!(await there(from))) continue;
      await cp(from, join(appPart, p), {
        recursive: true,
        filter: src => {
          if (leftOff(src.slice(app.length))) return false;
          const n = sizes.get(src);
          if (n) copied(n);
          return true;
        },
      });
    }
    // sharp's Linux build (the picture tools: without it TOMLIN stops at its start on Linux).
    for (const p of parts.filter(x => x.npm)) await (o.unpack ?? unpackNpm)(join(o.cache, p.file), join(appPart, 'node_modules', ...p.npm!.split('/')));
    // Set aside by a rename and removed after the new one is in: deleting the old one first (slow on FAT32, node_modules)
    // left a stick pulled meanwhile with no TOMLIN on it at all.
    if (await there(join(t, 'app'))) await rename(join(t, 'app'), appOld);
    await rename(appPart, join(t, 'app'));
    await rm(appOld, { recursive: true, force: true });
    step(names[2]!);
    await mkdir(join(t, 'stick'), { recursive: true });
    // The scripts in Linux line ends (a Windows checkout may hold them with CRLF, which sh cannot run).
    for (const f of ['start.sh', 'pick.sh', 'tomlin-node.service', 'install.sh', 'uninstall.sh', 'stickinstall.sh', 'driveinstall.sh', 'tune.sh']) await writeWholeSoon(join(t, 'stick', f), (await readFile(join(usb, f), 'utf8')).replace(/\r\n/g, '\n'));
    await writeWholeSoon(join(t, 'hook.sh'), (await readFile(join(usb, 'hook.sh'), 'utf8')).replace(/\r\n/g, '\n'));
    await writeWholeSoon(join(t, 'tomlin-node.json'), JSON.stringify(o.install ? { ...config, install: o.install } : config, null, 2));
    // An install stick says how to install from it; a live stick minted again over one loses the steps with the key.
    if (o.install) await writeWholeSoon(join(t, 'INSTALL-ON-DEBIAN.txt'), INSTALL_WORDS);
    else await rm(join(t, 'INSTALL-ON-DEBIAN.txt'), { force: true });
    say(`This stick is ${adminkey.showId(config.stick.id)}, for the admin with tag ${adminkey.keyTag(config.adminPub)} only. No admin secret is on it.`);

    // Downloads: copied when missing or a different size; old versions of the same part removed.
    step(names[3]!);
    const files = parts.filter(p => !p.npm);
    const keep = new Set(files.map(p => p.file));
    for (const f of await readdir(join(t, 'downloads'))) if (!keep.has(f)) await rm(join(t, 'downloads', f), { force: true });
    const toCopy: Array<{ file: string; from: string; dest: string; size: number; bytes: number }> = [];
    for (const p of files) {
      const dest = join(t, 'downloads', p.file);
      if ((await sizeAt(dest)) === p.bytes) continue;
      toCopy.push({ file: p.file, from: join(o.cache, p.file), dest, size: Math.max(0, await sizeAt(join(o.cache, p.file))), bytes: p.bytes });
    }
    const sent = bytes(toCopy.reduce((s, c) => s + c.size, 0));
    for (const c of toCopy) {
      say(`Copying ${c.file} (${(c.bytes / MB).toFixed(0)} MB)...`);
      await copyWhole(c.from, c.dest, sent);
    }
    if (o.models?.length) {
      step(names[4]!);
      const models: Array<{ from: string; dest: string; size: number }> = [];
      for (const m of o.models) {
        const dest = join(t, 'models', basename(m));
        const size = (await stat(m)).size;
        if ((await sizeAt(dest)) !== size) models.push({ from: m, dest, size });
      }
      const modelSent = bytes(models.reduce((s, x) => s + x.size, 0));
      for (const m of models) {
        say(`Copying model ${basename(m.from)}...`);
        await copyWhole(m.from, m.dest, modelSent);
      }
      // A file Mint wrote is no longer the model Copy model to USB noted under that name.
      const from = await readFrom(root);
      if (o.models.some(m => from.delete(basename(m).toLowerCase()))) await writeWholeSoon(fromFile(root), JSON.stringify(Object.fromEntries(from), null, 1));
    }
    step(names.at(-1)!);
    for (const f of patchMenus(root, undefined, !!o.install)) say(`Boot menu: ${f.slice(root.length).replace(/^[\\/]/, '')} has the TOMLIN node entry (the default)${o.install ? ` and "${INSTALL_LABEL}"` : ''}.`);
    if (!madeWithPersistence(menuFiles(root).map(m => readFileSync(m.path, 'utf8')))) say(NO_PARTITION_WORDS);
  } catch (e) {
    throw await stickGone(root, e);
  }
  say('Minted. Take the stick out, boot a PC from it (F9, F12 or Esc for its boot menu), then use "Scan the network" under Network, Add another PC.');
  return lines;
}

/**
 * Takes TOMLIN off a stick: the menus as they were, the tomlin folder gone. Only on a Debian live stick that was
 * minted (a wrong drive letter must not delete someone's own folder named tomlin).
 */
export function removeFromStick(root: string): string[] {
  if (!existsSync(join(root, 'live', 'filesystem.squashfs'))) throw new Error(`${root} is not a Debian live stick (no live\\filesystem.squashfs): nothing was removed.`);
  const menus = menuFiles(root);
  const files = [...menus.map(m => m.path), ...timeoutFiles(root, menus)];
  const ours = files.some(f => patched(readFileSync(f, 'utf8'))) || existsSync(join(root, 'tomlin', 'tomlin-node.json'));
  if (!ours) throw new Error(`${root} was not minted (no TOMLIN node entries, no tomlin\\tomlin-node.json): nothing was removed.`);
  const lines: string[] = [];
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    if (!patched(text)) continue;
    const grub = menus.some(m => m.path === f && m.kind === 'grub');
    writeWhole(f, grub ? strip(text) : unpatchSyslinux(text));
    rmSync(`${f}.tomlin-orig`, { force: true });
    lines.push(`Boot menu: ${f.slice(root.length).replace(/^[\\/]/, '')} as it was.`);
  }
  rmSync(join(root, 'tomlin'), { recursive: true, force: true });
  lines.push('The tomlin folder is gone from the stick.');
  return lines;
}

// ---- Copy model to USB: chat models put on a minted stick after Mint (Settings, Bootable USB) ----
// A stick node reads its chat models from tomlin/models on the stick's first part (tools/usbnode/tomlin-node.service
// TOMLIN_MODELS), which is FAT32: no file there can be 4 GB or more. Tested in test/stickmodels.test.ts.

/** Room kept free on the stick's first part beyond the models (its config and logs are written there too). */
export const STICK_SPARE = 256 * MB;

/** A chat model on this PC as the copy sees it: each of its files (a split model has several). */
export interface StickModelIn {
  id: string;
  name: string;
  files: { path: string; bytes: number }[];
  /** A vision (mmproj) file is beside it on this PC. The copy leaves it out, and the row says so. */
  vision?: boolean;
}

/** One row of the window: whether it can go on the stick now, and why not. */
export interface StickModelRow {
  id: string;
  name: string;
  bytes: number;
  /**
   * fits: can be copied; on-stick: there already; too-big: more than the stick's free space; over-4gb: a file FAT32
   * cannot hold; name-taken: a file of it has the name of another model's file on the stick.
   */
  state: 'fits' | 'on-stick' | 'too-big' | 'over-4gb' | 'name-taken';
  /** Bytes still to copy (0 when on the stick). */
  need: number;
  why: string;
  /** Said on the row whatever its state: a vision file here that the copy leaves out (VISION_NOT_COPIED). */
  note?: string;
}

/** The row's line for a model with a vision file on this PC: the stick gets the model only. */
export const VISION_NOT_COPIED = 'Its vision file is not copied: it will not read pictures from the stick.';

const gb = (n: number) => `${(n / 1e9).toFixed(1)} GB`;

/**
 * The models' files already in the stick's tomlin/models: file name (lower case) to size. `from`: for each file Copy
 * model to USB put there, the model it came from (its id), so a file of another model with the same name (vision files
 * often share one, such as mmproj-F16.gguf) is never taken for this model's, nor written over. A file with no such note
 * (minted, or copied by an older TOMLIN) is judged by its size alone, as before.
 */
export type StickFiles = Map<string, number> & { from?: Map<string, string> };

/** The note of which model each file in tomlin/models came from: tomlin/models-from.json, file name (lower case) to id. */
const fromFile = (root: string) => join(root, 'tomlin', 'models-from.json');

async function readFrom(root: string): Promise<Map<string, string>> {
  try {
    const j: unknown = JSON.parse(await readFile(fromFile(root), 'utf8'));
    if (!j || typeof j !== 'object' || Array.isArray(j)) return new Map();
    return new Map(Object.entries(j as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string').map(([k, v]) => [k.toLowerCase(), v]));
  } catch {
    return new Map();
  }
}

export async function stickModelFiles(root: string): Promise<StickFiles> {
  const dir = join(root, 'tomlin', 'models');
  const out: StickFiles = new Map<string, number>();
  for (const f of await readdir(dir).catch(() => [] as string[])) {
    if (!/\.gguf$/i.test(f)) continue;
    const size = await sizeAt(join(dir, f));
    if (size >= 0) out.set(f.toLowerCase(), size);
  }
  out.from = await readFrom(root);
  return out;
}

/** The model a file on the stick came from when it is not this one (null: this one's, or not known). */
const otherOwner = (onStick: StickFiles, m: StickModelIn, f: { path: string }): string | null => {
  const n = basename(f.path).toLowerCase();
  const by = onStick.has(n) ? onStick.from?.get(n) : undefined;
  return by !== undefined && by !== m.id ? by : null;
};
/** A file of the model is on the stick: its name and size, and not noted as another model's. */
const onStickNow = (onStick: StickFiles, m: StickModelIn, f: { path: string; bytes: number }) => onStick.get(basename(f.path).toLowerCase()) === f.bytes && !otherOwner(onStick, m, f);

/** Each model as a row: on the stick already, over FAT32's 4 GB a file, more than the room left, or one that fits. */
export function stickModelRows(models: StickModelIn[], onStick: StickFiles, free: number | null): StickModelRow[] {
  const room = free === null ? null : Math.max(0, free - STICK_SPARE);
  return models.map(m => {
    const bytes = m.files.reduce((s, f) => s + f.bytes, 0);
    const need = m.files.filter(f => !onStickNow(onStick, m, f)).reduce((s, f) => s + f.bytes, 0);
    const row = { id: m.id, name: m.name, bytes, need, ...(m.vision ? { note: VISION_NOT_COPIED } : {}) };
    if (m.files.some(f => f.bytes > FAT32_MAX)) return { ...row, state: 'over-4gb' as const, why: `A file over 4 GB, which the stick's FAT32 part cannot hold. Send it to the node once it is linked instead (Models, Send to a PC).` };
    const taken = m.files.find(f => otherOwner(onStick, m, f));
    if (taken) return { ...row, state: 'name-taken' as const, why: takenWords(basename(taken.path), otherOwner(onStick, m, taken)!) };
    if (!need) return { ...row, state: 'on-stick' as const, why: 'On the stick already.' };
    if (room !== null && need > room) return { ...row, state: 'too-big' as const, why: `Needs ${gb(need)}; the stick has ${gb(room)} free for models.` };
    return { ...row, state: 'fits' as const, why: room === null ? 'The stick\'s free space could not be read.' : '' };
  }).sort((a, b) => FIT_ORDER[a.state] - FIT_ORDER[b.state] || a.name.localeCompare(b.name));
}

/** The rows' order: the ones that fit first (ready to tick), then those on it already, then the ones that cannot go. */
const FIT_ORDER: Record<StickModelRow['state'], number> = { fits: 0, 'on-stick': 1, 'too-big': 2, 'name-taken': 3, 'over-4gb': 4 };

const takenWords = (file: string, by: string) => `${file} on the stick is another model's file of the same name (${by}), and the stick keeps its models side by side. Send this one to the node once it is linked instead (Models, Send to a PC).`;

/**
 * Copies chat models onto a minted stick's tomlin/models, each file under a .part name first (a stick pulled mid-copy
 * leaves no model that looks whole), a file already there at its size skipped. Checked again just before: the stick
 * minted, each file under 4 GB, and room for all of them together.
 */
export async function copyModelsToStick(root: string, models: StickModelIn[], o: { say: (line: string) => void; progress?: (got: number, of: number) => void }): Promise<void> {
  const look = inspect(root);
  if (!look.minted) throw new Error(`${root} has no TOMLIN on it: mint it first.`);
  const rows = stickModelRows(models, await stickModelFiles(root), look.free);
  const bad = rows.find(r => r.state === 'over-4gb' || r.state === 'too-big' || r.state === 'name-taken');
  if (bad) throw new Error(`${bad.name}: ${bad.why}`);
  // Two of the picked models with a file of one name would land on one another.
  const names = new Map<string, string>();
  for (const m of models) for (const f of m.files) {
    const n = basename(f.path).toLowerCase();
    const was = names.get(n);
    if (was !== undefined && was !== m.id) throw new Error(`${models.find(x => x.id === was)?.name ?? was} and ${m.name} both have a file called ${basename(f.path)}, and the stick keeps its models side by side. Copy only one of them.`);
    names.set(n, m.id);
  }
  const need = rows.reduce((s, r) => s + r.need, 0);
  const room = look.free === null ? null : look.free - STICK_SPARE;
  if (room !== null && need > room) throw new Error(`Together they need ${gb(need)}; the stick has ${gb(Math.max(0, room))} free for models. Pick fewer.`);
  const dir = join(root, 'tomlin', 'models');
  await mkdir(dir, { recursive: true });
  const onStick = await stickModelFiles(root);
  const from = onStick.from ?? new Map<string, string>();
  let got = 0;
  try {
    for (const m of models) {
      const todo = m.files.filter(f => !onStickNow(onStick, m, f));
      if (!todo.length) {
        o.say(`${m.name} is on the stick already.`);
        continue;
      }
      o.say(`Copying ${m.name} (${gb(todo.reduce((s, f) => s + f.bytes, 0))})...`);
      for (const f of todo) await copyWhole(f.path, join(dir, basename(f.path)), n => o.progress?.((got += n), need));
      // Which model these files are, for the next copy (written once the model is whole on the stick).
      for (const f of m.files) from.set(basename(f.path).toLowerCase(), m.id);
      await writeWholeSoon(fromFile(root), JSON.stringify(Object.fromEntries(from), null, 1));
    }
  } catch (e) {
    throw await stickGone(root, e);
  }
  o.say('Copied. A PC started from the stick lists them with its models at its next start.');
}
