// Updates for Bootable USB sticks (plan step 7, docs/PLAN-2026-11-30-MODELS-ACROSS-NETWORK.md). A stick runs TOMLIN on
// Linux, so it cannot take the Windows copy a linked PC is sent: it takes the stick's own file list instead (what Mint
// puts on a stick: src/usbmint.ts APP_PARTS without what it leaves off). That list is made and signed with the release
// key when a release is packed (tools/pack.ts), and ships in the release as stick-files.json. The admin PC sends its own
// files by that list, and the stick checks the list's signature against the release key it carries before it takes
// anything, then every file against the list. So even the admin PC can send a stick only files TOMLIN's maker signed.
// The new copy goes into the stick's persistent part (TOMLIN_STICK_APPS, set by tools/usbnode/start.sh), never over the
// minted copy, and start.sh falls back to the minted copy when it does not start. Tested in test/stickupdate.test.ts.
import { createHash, createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { createReadStream, existsSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { publicOf, RELEASE_KEY } from './release.ts';
import { cleanManifest, isVersion, type AppFile } from './update.ts';
import { APP_PARTS, leftOff } from './usbmint.ts';

/** The signed list in a release's top folder. */
export const STICK_FILES = 'stick-files.json';
/** The door word in a stick's hello: it runs a start script that can start a copy sent to it (src/update.ts updateWhy). */
export const CAN = 'stick-update';
/** The files a stick copy cannot start without. */
export const STICK_MUST = ['package.json', 'src/server.ts'];
/**
 * Parts a stick keeps from its own copy when the list has none of them: the Linux builds of the picture tools and the
 * ONNX runtime, which a Windows release does not carry (Mint adds them from the pinned downloads).
 */
export const STICK_KEEP_OWN = ['node_modules/@img/sharp-linux-x64', 'node_modules/@img/sharp-libvips-linux-x64', 'node_modules/onnxruntime-node/bin'];

export interface StickList {
  version: string;
  files: AppFile[];
  /** The public half it was signed with (base64 SPKI). */
  key: string;
  signature: string;
}

/** The list as signed: sorted by path, one line each, so one list has one text. */
const listText = (version: string, files: readonly AppFile[]) =>
  `TOMLIN stick files ${version}\n${[...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map(f => `${f.path}\0${f.bytes}\0${f.sha}`).join('\n')}\n`;

export function signStickList(privatePem: string, version: string, files: AppFile[]): StickList {
  const signature = sign(null, Buffer.from(listText(version, files)), createPrivateKey(privatePem)).toString('base64');
  return { version, files, key: publicOf(privatePem), signature };
}

async function sha256(file: string): Promise<string> {
  const h = createHash('sha256');
  for await (const c of createReadStream(file)) h.update(c as Buffer);
  return h.digest('hex');
}

/** Every file a stick copy of the app in `root` holds, as Mint would copy it (forward slashes, sorted). */
export async function stickFiles(root: string): Promise<AppFile[]> {
  const out: AppFile[] = [];
  const add = async (rel: string): Promise<void> => {
    if (leftOff(`/${rel}`)) return;
    const full = join(root, ...rel.split('/'));
    const s = await stat(full).catch(() => null);
    if (!s) return;
    if (s.isDirectory()) {
      for (const n of (await readdir(full)).sort()) await add(`${rel}/${n}`);
      return;
    }
    if (s.isFile()) out.push({ path: rel, bytes: s.size, sha: await sha256(full) });
  };
  for (const p of APP_PARTS) await add(p);
  return out;
}

/**
 * A signed list made safe and checked: the list, or why it is refused. Only a list signed with the release key this
 * TOMLIN carries, for `version` when one is named, whose every path is a plain app path, is taken.
 */
export function checkStickList(raw: unknown, version?: string, key: string = RELEASE_KEY): StickList | string {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (!isVersion(o.version) || typeof o.signature !== 'string' || !Array.isArray(o.files)) return 'the update came without the signed list of a TOMLIN release, so it was refused.';
  if (version !== undefined && o.version !== version) return `the signed list is for TOMLIN ${o.version}, not ${version} as sent, so the update was refused.`;
  if (!o.files.length || o.files.length > 6000) return 'the signed list names no files, or more than an update holds.';
  const files: AppFile[] = [];
  const seen = new Set<string>();
  for (const r of o.files) {
    const x = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
    const path = typeof x.path === 'string' ? x.path : '';
    const ok = path && path.length <= 300 && !path.includes('\\') && !path.startsWith('/') && path.split('/').every(s => s && s !== '.' && s !== '..' && /^[\w@+()[\] .,=~-]+$/.test(s))
      && APP_PARTS.some(p => path === p || path.startsWith(`${p}/`)) && !leftOff(`/${path}`);
    if (!ok || !Number.isSafeInteger(x.bytes) || (x.bytes as number) < 0 || typeof x.sha !== 'string' || !/^[0-9a-f]{64}$/.test(x.sha)) return `the signed list names a file that is not a stick's app file (${path.slice(0, 80)}), so the update was refused.`;
    if (seen.has(path.toLowerCase())) return 'the signed list names a file twice.';
    seen.add(path.toLowerCase());
    files.push({ path, bytes: x.bytes as number, sha: x.sha });
  }
  for (const must of STICK_MUST) if (!seen.has(must)) return `the signed list has no ${must}, so it is not a whole copy.`;
  let good = false;
  try {
    good = verify(null, Buffer.from(listText(o.version, files)), createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }), Buffer.from(o.signature, 'base64'));
  } catch {
    good = false;
  }
  if (!good) return 'the list of files was not signed with the TOMLIN release key, so nothing was taken.';
  return { version: o.version, files, key, signature: o.signature };
}

/**
 * The whole app's file list (deep audit SEC-01): every file of the release zip but STICK_FILES itself, which carries it
 * as `app`, signed with the release key when the release is packed (tools/pack.ts). A PC takes a TOMLIN from a network
 * it is a guest on only by this list, so a guest network can pass on only what TOMLIN's maker released. Since the
 * security audit (L-1, U-1) a push to a Windows node and a pull from one of this owner's own PCs go by it too; a copy
 * with none (run from its source) needs that PC's own PIN (a push) or Install anyway and this PC's PIN (a pull).
 */
export interface AppList {
  version: string;
  files: AppFile[];
  key: string;
  signature: string;
}
/** The word in a hello's `can` (a guest may see it: src/jobrun/node.ts GUEST_CAN): this copy carries a signed app list. */
export const GIVE_SIGNED = 'give-signed';
/** The files a whole copy cannot start without (as src/update.ts cleanManifest asks of a pushed one). */
export const APP_MUST = ['package.json', 'src/server.ts', 'Start TOMLIN.cmd'];
const appText = (version: string, files: readonly AppFile[]) =>
  `TOMLIN app files ${version}\n${[...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map(f => `${f.path}\0${f.bytes}\0${f.sha}`).join('\n')}\n`;

export function signAppList(privatePem: string, version: string, files: AppFile[]): AppList {
  const signature = sign(null, Buffer.from(appText(version, files)), createPrivateKey(privatePem)).toString('base64');
  return { version, files, key: publicOf(privatePem), signature };
}

/**
 * A signed app list made safe and checked: the list, or why it is refused. Only one signed with the release key this
 * TOMLIN carries, for `version` when one is named, naming only plain app paths and a whole copy, is taken.
 */
export function checkAppList(raw: unknown, version?: string, key: string = RELEASE_KEY): AppList | string {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (!isVersion(o.version) || typeof o.signature !== 'string' || !Array.isArray(o.files)) return 'it has no signed list of a TOMLIN release\'s files, so nothing was taken';
  if (version !== undefined && o.version !== version) return `its signed list is for TOMLIN ${o.version}, not ${version} as it said, so nothing was taken`;
  const files = cleanManifest(o.files, APP_MUST);
  if (typeof files === 'string') return `its signed list cannot be used: ${files.replace(/\.$/, '')}`;
  if (files.some(f => f.path === STICK_FILES)) return 'its signed list names the list itself, so nothing was taken';
  let good = false;
  try {
    good = verify(null, Buffer.from(appText(o.version, files)), createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }), Buffer.from(o.signature, 'base64'));
  } catch {
    good = false;
  }
  if (!good) return 'its list of files was not signed with the TOMLIN release key, so nothing was taken';
  return { version: o.version, files, key, signature: o.signature };
}

/** Whether the copy in `root` carries a signed app list in its STICK_FILES (read once: a copy's files do not change). */
const appListSeen = new Map<string, boolean>();
export function hasAppList(root: string): boolean {
  let seen = appListSeen.get(root);
  if (seen === undefined) {
    try {
      seen = typeof checkAppList((JSON.parse(readFileSync(join(root, STICK_FILES), 'utf8')) as { app?: unknown }).app) !== 'string';
    } catch {
      seen = false;
    }
    appListSeen.set(root, seen);
  }
  return seen;
}

/**
 * This PC's own signed list (a release's stick-files.json in `root`), checked against its version and its files, or
 * why it cannot update a stick. A copy run from the source (not a packed release) has none.
 */
export async function ownStickList(root: string, version: string, ownFiles: () => Promise<AppFile[]>): Promise<StickList | string> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(join(root, STICK_FILES), 'utf8'));
  } catch {
    return `this PC's TOMLIN is not a signed release (it has no ${STICK_FILES}), so it cannot update a stick. Install a release here, or mint the stick again (Settings, Bootable USB, Mint)`;
  }
  const list = checkStickList(raw, version);
  if (typeof list === 'string') return `this PC's ${STICK_FILES} cannot be used: ${list.replace(/\.$/, '')}`;
  const own = new Map((await ownFiles()).map(f => [f.path, f.sha]));
  const changed = list.files.find(f => own.get(f.path) !== f.sha);
  if (changed) return `this PC's files are not the release's as signed (${changed.path} differs), so it cannot update a stick. Install the release again here, or mint the stick`;
  return list;
}

/**
 * In a Windows node's hello "can" (security audit L-1): it checks a pushed TOMLIN against the release's signed app list
 * carried with the offer, and takes one with none (a copy run from its source, or changed since its release) only with
 * its own app lock PIN typed for it, never with the admin key alone.
 */
export const SIGNED_PUSH = 'update-signed';

/**
 * This PC's own signed app list (a release's stick-files.json in `root`) and the files to push by it: every file it
 * names, as this PC has them, and stick-files.json itself; or why this copy cannot be pushed as a signed release.
 */
export async function ownAppList(root: string, version: string, ownFiles: () => Promise<AppFile[]>, key: string = RELEASE_KEY): Promise<{ list: AppList; files: AppFile[] } | string> {
  let raw: unknown;
  try {
    raw = (JSON.parse(await readFile(join(root, STICK_FILES), 'utf8')) as { app?: unknown }).app;
  } catch {
    return `it has no ${STICK_FILES}: a copy run from its source, not a release`;
  }
  const list = checkAppList(raw, version, key);
  if (typeof list === 'string') return list.replace(/, so nothing was taken$/, '');
  const own = await ownFiles();
  const mine = new Map(own.map(f => [f.path, f]));
  const changed = list.files.find(f => mine.get(f.path)?.sha !== f.sha || mine.get(f.path)?.bytes !== f.bytes);
  if (changed) return `${changed.path} ${mine.has(changed.path) ? 'differs from' : 'is missing from'} the release's as signed`;
  const lists = mine.get(STICK_FILES);
  return { list, files: [...list.files, ...(lists ? [lists] : [])] };
}

/**
 * Why a pushed offer's files are not the release's as its signed app list names them ('' when they are): `files` the
 * offer's list, `l` the checked signed list (or why it was refused). stick-files.json may come with them as it is.
 */
export function signedOfferWhy(files: readonly AppFile[], l: { files: AppFile[] } | string): string {
  if (typeof l === 'string') return l;
  const named = new Map(l.files.map(f => [f.path, f]));
  const off = files.find(f => f.path !== STICK_FILES && (named.get(f.path)?.sha !== f.sha || named.get(f.path)?.bytes !== f.bytes));
  if (off) return `${off.path} is ${named.has(off.path) ? 'not the file' : 'not a file'} of the release as signed, so nothing was taken`;
  const sent = new Set(files.map(f => f.path));
  const missing = l.files.find(f => !sent.has(f.path));
  if (missing) return `${missing.path} of the signed release is not in it, so nothing was taken`;
  return '';
}

/**
 * Why the stick-files.json a signed push brought (`text`) does not carry the signed app list `sent` the offer's files were
 * checked by ('' when it does), so a node never keeps and passes on a list other than the release's (P3-7). The same
 * signature on the same version is the same list.
 */
export function appFileWhy(sent: unknown, text: string, version: string, key: string = RELEASE_KEY): string {
  const s = checkAppList(sent, version, key);
  if (typeof s === 'string') return s;
  let raw: unknown;
  try {
    raw = (JSON.parse(text) as { app?: unknown }).app;
  } catch {
    return 'cannot be read, so nothing was taken';
  }
  const there = checkAppList(raw, version, key);
  if (typeof there === 'string') return `holds no good signed list (${there})`;
  if (there.signature !== s.signature) return 'carries another signed list than the one its files were checked by, so nothing was taken';
  return '';
}

/** A folder name start.sh may start: "tomlin-<version>", or with " (2)" and so on. */
export const isCopyName = (n: unknown): boolean => typeof n === 'string' && /^tomlin-\d{1,4}(\.\d{1,6}){1,3}( \(\d{1,2}\))?$/.test(n);

/**
 * The copy `name` in `apps` started and opened its link port: start.sh starts it from now on ("good"), it is no longer
 * on trial ("trying"), and the other copies sent here and those set aside are removed (a stick has little room; the
 * minted copy is always there to go back to). The words for the log, or '' when there was nothing to do.
 */
export function confirmCopy(apps: string, name: string): string {
  if (!isCopyName(name) || !existsSync(join(apps, name))) return '';
  writeFileSync(join(apps, 'good.part'), `${name}\n`);
  renameSync(join(apps, 'good.part'), join(apps, 'good'));
  rmSync(join(apps, 'trying'), { force: true });
  // Its starts that never said so are counted by pick.sh: one that did starts the count again.
  rmSync(join(apps, 'good-tries'), { force: true });
  const gone: string[] = [];
  for (const n of readdirSync(apps)) {
    if (n === name || !(isCopyName(n) || n.startsWith('set-aside-'))) continue;
    rmSync(join(apps, n), { recursive: true, force: true });
    gone.push(n);
  }
  return `TOMLIN in ${name} started on this stick: it is the one started from now on${gone.length ? ` (removed: ${gone.join(', ')})` : ''}.`;
}
