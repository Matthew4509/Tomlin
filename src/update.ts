// Updates pushed to nodes (2.0.33). A host running a newer TOMLIN sends a linked PC its own app files (no data,
// no models: those live in the home folder, which the new version finds by itself) over the encrypted link, in the
// sealed pieces copies use (src/carry.ts). Only the files that differ cross: the node already has the rest in its own
// copy and copies them itself. The node builds the new version in a folder beside its copy (as an unzip by hand would),
// checks every file against the host's list, then ends with RESTART_INTO, which Start TOMLIN.cmd reads as "start the
// copy named in next-copy.txt" in the same window; the old copy stays beside it for going back. Its owner must tick
// "Allow host to update TOMLIN remotely" (code arriving from another PC), only a newer version is taken (or the same
// one with other files: its build id differs), and nothing
// starts while the node works for someone. Plain parts here, tested in test/update.test.ts; the doors are in
// src/jobrun/copies.ts (the host sending) and src/jobrun/node.ts (the node taking it).
// An update can also be pulled (26 Oct): the person at a PC takes a newer TOMLIN from a linked PC whose owner ticked
// "Let linked PCs pull TOMLIN updates from here" (giveSide: its own app files only, read-only). The pulling PC runs the
// same checks as for a push (updateSide's `here`, reached only from itself), without the tick or the PIN a push needs.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { moveSure } from './keep.ts';
import { addPiece, afterStop, freeBytes, partOf, readPiece, roomWhy, sizeOf, SPARE, STICK_SPARE, type Progress, type Wire } from './carry.ts';

/** Exit code Start TOMLIN.cmd reads as "start the copy named in next-copy.txt (in this folder) instead". */
export const RESTART_INTO = 76;
export const NEXT_COPY_FILE = 'next-copy.txt';

// ---- What an app copy is: the same list the release zip is made from (tools/pack.ts) ----

export const PARTS = ['src', 'public', 'tools', 'test', 'registry', 'runtime/node', 'runtime/llama-cpu', 'runtime/llama-cpu2', 'runtime/sd-cpu', 'runtime/llama-vulkan', 'runtime/sd-vulkan', 'node_modules', 'package.json', 'package-lock.json',
  'runtimes.json', 'README.md', 'LICENSE', 'THIRD-PARTY.md', 'Start TOMLIN.cmd', 'Install TOMLIN.cmd', 'Welcome to TOMLIN.html', 'models/helpers/u2netp.onnx', 'stick-files.json'];
/**
 * What a release zip and an update carry: PARTS but the tests (2.2.18). Users do not run them, and every test file was
 * one more for the release scan. `test` stays in PARTS so a PC still takes an update from an older linked PC that
 * sends them (each older copy refuses a copy naming a part it does not know, so the list a PC accepts never shrinks).
 */
export const NOT_SHIPPED = ['test'];
export const SHIPPED_PARTS = PARTS.filter(p => !NOT_SHIPPED.includes(p));
// stick-files.json: the release-signed file list a Bootable USB stick is updated by (src/stickupdate.ts, 2.2.5).
// Other platforms' copies of the ONNX runtime and image library are left out (Windows x64 only).
// Paths are matched with either slash ("\" on Windows, "/" elsewhere).
// PDF.js (documents in a chat) ships only its Node text reader and its font tables: its drawing add-on
// (@napi-rs/canvas), the browser builds and the source maps stay out.
// Dawn (npm "webgpu", GPU compute for apps, src/gpu.ts) ships its Windows x64 and Linux x64 builds only (the Linux one
// for Bootable USB sticks, which are updated from this list): not macOS or ARM, its build scripts or its type file.
// Nor Microsoft's shader compiler in its Windows build (d3dcompiler_47.dll): TOMLIN does not ship Microsoft's file. A PC
// whose owner agreed has it copied from its own Windows folder (src/gpucompiler.ts); being left out here, an update
// neither names nor needs it, and the next GPU job copies it into a new app folder again.
// The tool that makes the public git copy (tools/publish-public.ts) is for the building PC only: the app never runs it.
// Nor the Chat help trial (tools/help-try.ts): a maker's script that asks small models Help's questions; nothing uses it.
// Nor anything in dev/ (T63): the maker's other test and benchmark tools (the retest plan and its one PC's list, the
// slot and speed runs, the shape check, the video engine test and the cluster test). The public
// copy drops dev/ too (tools/publish-public.ts DROP). One rule, so a tool put there never ships by being left off a list.
// Test runners' caches in node_modules (.vitest-cache, .vite, .cache) never ship: they hold the building PC's folder paths.
// The type check's tools (devDependencies: typescript and its program, @types/node and undici-types, the tsc
// shortcuts) stay on the PC that builds; a test holds this to every "dev" package in package-lock.json.
export const SKIP = /node_modules[\\/](typescript|@typescript|@types|undici-types)([\\/]|$)|node_modules[\\/]\.bin[\\/]tsc(\.cmd|\.ps1)?$|@napi-rs[\\/]|pdfjs-dist[\\/](build|web|image_decoders|types|wasm|iccs)[\\/]|pdfjs-dist[\\/]legacy[\\/](web|image_decoders)[\\/]|pdfjs-dist[\\/].*\.map$|pdfjs-dist[\\/]legacy[\\/]build[\\/]pdf\.(sandbox|min|worker\.min)|onnxruntime-node[\\/]bin[\\/]napi-v\d+[\\/](darwin|linux|win32[\\/]arm64)|@img[\\/]sharp-(?!win32-x64|libvips-win32-x64)|^[\\/]?dev([\\/]|$)|tools[\\/]publish-public\.ts$|tools[\\/]help-try\.ts$|node_modules[\\/]\.(vitest-cache|vite|cache)([\\/]|$)|webgpu[\\/]dist[\\/](darwin|linux-arm64|win32-arm64)|webgpu[\\/]dist[\\/]win32-x64[\\/]d3dcompiler_47\.dll$|webgpu[\\/]build[\\/]|@webgpu[\\/]types([\\/]|$)|\.(part|zip)$/i;
/** Folders a node keeps from its old copy when the update has none of them (a host without its own Node.js). */
export const KEEP_OWN_DIRS = ['runtime/node'];

export interface AppFile {
  /** Inside the app folder, with forward slashes. */
  path: string;
  bytes: number;
  /** SHA-256, hex. */
  sha: string;
}

/**
 * Files at the top of the folder that newer copies list in PARTS and older ones do not (each older copy refuses a copy
 * that names one, before anything is kept): left out for such a PC. Its next update from a newer copy brings them.
 * "Welcome to TOMLIN.html": 2.0.50. "stick-files.json": 2.2.5. A folder counts with every file in it: "runtime/llama-cpu2" (the
 * b12977 CPU runner, which reads Qwen 4).
 */
export const NEWER_FILES = ['Welcome to TOMLIN.html', 'stick-files.json', 'runtime/llama-cpu2'];
/** A file an older PC may not know: one of NEWER_FILES, or inside one of its folders. */
export const isNewer = (path: string) => NEWER_FILES.some(n => path === n || path.startsWith(`${n}/`));
export const withoutNewer = (files: AppFile[]) => files.filter(f => !isNewer(f.path));
/** The file name an older PC refused the copy for ("…not named as an app file (<name>)…"), or null. */
const refusedName = (e: unknown) => /not named as an app file \(([^)]+)\)/.exec(String((e as Error)?.message ?? e))?.[1] ?? null;
/** That PC refused the copy for a file newer than it (NEWER_FILES): sent again without them. */
export const refusedNewerFile = (e: unknown) => isNewer(refusedName(e) ?? '');
/**
 * The same copy again for a PC that refused this one for a file newer than it (a PC before 2.0.50), or null when the
 * refusal was for something else or the newer files were already left out.
 */
export function retryFor(sent: AppFile[], e: unknown): AppFile[] | null {
  if (refusedNewerFile(e)) return sent.some(f => isNewer(f.path)) ? withoutNewer(sent) : null;
  return null;
}

/** The launcher in a copy's folder. */
export function launcherIn(root: string): string {
  return join(root, 'Start TOMLIN.cmd');
}

/** Nothing larger is taken as an update (the app is about 300 MB unpacked). */
const MAX_TOTAL = 2 * 2 ** 30;
const MAX_FILES = 6000;

/** Windows device names (con, nul, com1...), with or without an extension: never a file in a copy. */
const DEVICE_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9]) *(\..*)?$/i;

/** A path one PC names to another: inside one of the parts, plain names only, never a way out of the folder. */
export function safeAppPath(p: unknown): string | null {
  if (typeof p !== 'string' || p.length > 300 || p.includes('\\') || p.startsWith('/')) return null;
  const segs = p.split('/');
  if (segs.some(s => !s || s === '.' || s === '..' || !/^[\w@+()[\] .,=~-]+$/.test(s) || /[. ]$/.test(s) || DEVICE_NAME.test(s))) return null;
  if (!PARTS.some(part => p === part || p.startsWith(`${part}/`))) return null;
  if (SKIP.test(p)) return null;
  return p;
}

/**
 * The list a host sent, made safe: every path checked, sizes and hashes in form, no repeats, within the limits.
 * `must`: the files a whole copy has (a Bootable USB stick's copy has no Start TOMLIN.cmd).
 */
export function cleanManifest(raw: unknown, must = ['package.json', 'src/server.ts', 'Start TOMLIN.cmd']): AppFile[] | string {
  if (!Array.isArray(raw) || !raw.length) return 'no files were named.';
  if (raw.length > MAX_FILES) return 'more files were named than an update holds.';
  const out: AppFile[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const r of raw) {
    const x = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
    const path = safeAppPath(x.path);
    const bytes = Number.isSafeInteger(x.bytes) && (x.bytes as number) >= 0 ? (x.bytes as number) : -1;
    const sha = typeof x.sha === 'string' && /^[0-9a-f]{64}$/.test(x.sha) ? x.sha : '';
    if (!path || bytes < 0 || !sha) return `a file in the update was not named as an app file (${String(x.path ?? '').slice(0, 80)}), so the update was refused.`;
    if (seen.has(path.toLowerCase())) return 'a file was named twice.';
    seen.add(path.toLowerCase());
    total += bytes;
    out.push({ path, bytes, sha });
  }
  if (total > MAX_TOTAL) return 'the update is larger than an update can be.';
  for (const m of must) if (!seen.has(m.toLowerCase())) return `the update has no ${m}, so it is not a whole copy.`;
  return out;
}

/** The version a list's package.json says, read by the node from the file once it is here. */
export async function versionIn(dir: string): Promise<string> {
  try {
    return String(JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')).version ?? '');
  } catch {
    return '';
  }
}

/** True when version a ("2.0.33") is later than b. */
export function newer(a: string, b: string): boolean {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] || 0) - (y[i] || 0);
    if (d) return d > 0;
  }
  return false;
}

export const isVersion = (v: unknown): v is string => typeof v === 'string' && /^\d{1,4}(\.\d{1,6}){1,3}$/.test(v);

async function sha256(file: string): Promise<string> {
  const h = createHash('sha256');
  for await (const c of createReadStream(file)) h.update(c as Buffer);
  return h.digest('hex');
}

/**
 * Every app file of the copy in `root`, as the release zip would hold it. Hashes are kept in `cache` by path, size and
 * time changed, so asking again costs only a folder listing.
 */
export async function appFiles(root: string, cache = new Map<string, { key: string; sha: string }>()): Promise<AppFile[]> {
  const out: AppFile[] = [];
  const add = async (rel: string) => {
    if (SKIP.test(rel)) return;
    const full = join(root, ...rel.split('/'));
    let s;
    try {
      s = await stat(full);
    } catch {
      return;
    }
    if (s.isDirectory()) {
      for (const n of (await readdir(full)).sort()) await add(`${rel}/${n}`);
      return;
    }
    if (!s.isFile()) return;
    const key = `${s.size}|${s.mtimeMs}`;
    let sha = cache.get(rel)?.key === key ? cache.get(rel)!.sha : '';
    if (!sha) {
      sha = await sha256(full);
      cache.set(rel, { key, sha });
    }
    out.push({ path: rel, bytes: s.size, sha });
  };
  for (const p of SHIPPED_PARTS) await add(p);
  return out;
}

// ---- What code a copy is: its build id ----
// Twice one version number held two different apps (2.0.44 workers without git), so "up to date" and a linked PC's
// `can` list were believed wrongly. The build id is a short hash of the files that decide what runs, read once at start:
// the code (src, public, tools), the lists in registry, and package.json, package-lock.json and runtimes.json, which pin
// the packages and the model runners. Left out, so reading it stays well under a second: node_modules (thousands of
// files, pinned by package-lock.json), runtime/ (large programs, pinned by runtimes.json; a node keeps its own Node.js),
// models/helpers, the tests and the papers (they change nothing that runs), and the launchers (a PC from before the
// TOMLIN name takes Start TOMLIN.cmd under another name, so its copy would never match).

export const BUILD_PARTS = ['src', 'public', 'tools', 'registry', 'package.json', 'package-lock.json', 'runtimes.json'];
/** A build id as sent between PCs: 16 hex characters. */
export const isBuild = (b: unknown): b is string => typeof b === 'string' && /^[0-9a-f]{16}$/.test(b);
/** The 7 characters shown beside a version ("2.0.48, build 3f9c2a1"); '' when not known. */
export const shortBuild = (b: unknown): string => (isBuild(b) ? b.slice(0, 7) : '');
const inBuild = (path: string) => !SKIP.test(path) && BUILD_PARTS.some(p => path === p || path.startsWith(`${p}/`));

/** The build id of a list of app files (in any order; files outside BUILD_PARTS do not count). '' when none count. */
export function buildIdOf(files: readonly { path: string; sha: string }[]): string {
  const counted = files.filter(f => inBuild(f.path)).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  if (!counted.length) return '';
  const h = createHash('sha256');
  for (const f of counted) h.update(`${f.path}\0${f.sha}\n`);
  return h.digest('hex').slice(0, 16);
}

/**
 * The build id of the copy in `root`, read from its files ('' when it has none of them): the same as buildIdOf its app
 * file list, but the folders are listed and the files read 32 at a time (about 0.15 s for 220 files, against 0.6 to 1 s
 * one by one on a laptop with a virus checker).
 */
export async function buildId(root: string): Promise<string> {
  const paths: string[] = [];
  const walk = async (rel: string): Promise<void> => {
    if (SKIP.test(rel)) return;
    try {
      const items = await readdir(join(root, ...rel.split('/')), { withFileTypes: true });
      await Promise.all(items.map(e => (e.isDirectory() ? walk(`${rel}/${e.name}`) : e.isFile() && !SKIP.test(`${rel}/${e.name}`) ? void paths.push(`${rel}/${e.name}`) : undefined)));
    } catch (e) {
      // A part that is one file (package.json) is not a folder; a part that is not there counts as nothing.
      if ((e as NodeJS.ErrnoException).code === 'ENOTDIR') paths.push(rel);
    }
  };
  await Promise.all(BUILD_PARTS.map(walk));
  const files: { path: string; sha: string }[] = [];
  for (let k = 0; k < paths.length; k += 32) {
    files.push(...(await Promise.all(paths.slice(k, k + 32).map(async path => ({ path, sha: createHash('sha256').update(await readFile(join(root, ...path.split('/')))).digest('hex') })))));
  }
  return buildIdOf(files);
}

/**
 * How a linked PC's copy stands against this one: 'older' (a lower version), 'other' (the same version but other files:
 * both build ids known and different), or null (the same, newer, or not known). A PC that sends no build id (an older
 * TOMLIN) is judged by its version alone, as before.
 */
export function standing(pc: { version: string; build?: string }, mine: string, mineBuild = ''): 'older' | 'other' | null {
  if (!pc.version) return null;
  if (newer(mine, pc.version)) return 'older';
  const same = !newer(pc.version, mine);
  return same && isBuild(pc.build) && isBuild(mineBuild) && pc.build !== mineBuild ? 'other' : null;
}

/** The folder the new version goes in, beside the old copy: "tomlin-<version>", or with " (2)" when that name is taken. */
export async function newFolder(parent: string, version: string): Promise<string> {
  for (let k = 1; k < 50; k++) {
    const dir = join(parent, k === 1 ? `tomlin-${version}` : `tomlin-${version} (${k})`);
    if (!(await sizeOf(join(dir, 'package.json'))) && !(await exists(dir))) return dir;
  }
  throw new Error('there are too many copies of that version beside this one.');
}

async function exists(p: string): Promise<boolean> {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/** Removes every file under `dir` that the list (lower-case paths) does not name. */
async function dropUnlisted(dir: string, rel: string, listed: Set<string>): Promise<void> {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const path = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) await dropUnlisted(join(dir, e.name), path, listed);
    else if (!listed.has(path.toLowerCase())) await rm(join(dir, e.name), { force: true });
  }
}

// ---- The node's side ----

export interface UpdateNodeDeps {
  /** This copy's app folder and version. */
  root: string;
  version: string;
  /** This copy's build id ('' while it is still being read at start). */
  build?: () => string;
  /** Its owner ticked "Allow host to update TOMLIN remotely". */
  allowed: () => boolean;
  pcName: () => string;
  /** Started by Start TOMLIN.cmd, which can start the new copy (a copy started another way cannot restart itself). */
  restarts: boolean;
  /** What this PC is doing for someone now (an answer, a picture, a copy), or null when nothing. */
  busy: () => string | null;
  /** Ends the work this PC runs for linked PCs, as Stop would (asked with `anyway`: Update now anyway). */
  endWork?: () => Promise<void>;
  freeBytes?: (dir: string) => Promise<number>;
  /**
   * The new copy is whole in `dir`: note who updated it (`pulled`: taken from that PC by someone here), point "start with
   * Windows" at it, write next-copy.txt, end.
   */
  done: (dir: string, version: string, by: string, pulled?: boolean) => Promise<void>;
  /**
   * This PC's app lock PIN, typed on the PC sending an update (audit X2): checked, with wrong tries counted per link
   * (`who`) apart from the lock screen's. Unset (tests of the copy itself): no PIN is asked. `host`: the host PIN that
   * link gave this PC (src/hostpin.ts), sent in place of the PC's own.
   */
  pinCheck?: (pin: unknown, who: string, host?: { pin: unknown; link: string | undefined }) => Promise<{ ok: true } | { status: number; error: string }>;
  /** Why this PC takes no update from a linked PC at all, or null. */
  blocked?: () => string | null;
  /**
   * A Bootable USB stick (src/stickupdate.ts): the offer's files are taken only from the release-signed list it carries
   * (`list`: the files, or why it is refused), the new copy goes in `parent` (the stick's persistent part) and not beside
   * this copy, and the parts named in `keepOwn` come from this copy when the list has none of them.
   */
  stick?: { parent: string; list: (b: Record<string, unknown>) => AppFile[] | string; keepOwn: string[] };
  /**
   * A Windows node (security audit L-1): why a pushed offer's files are not the release as its signed app list (`raw`,
   * the offer's `app`) names them, or ''. An offer with no list is taken only with this PC's own app lock PIN typed
   * for it, never with the admin key alone. Unset (tests of the copy itself): not asked.
   */
  appList?: (raw: unknown, version: string, files: AppFile[]) => string;
  /** With appList: why the stick-files.json that came (`text`) does not carry the signed list `sent` it was offered with, or ''. */
  appFile?: (sent: unknown, text: string, version: string) => string;
}

/** What a node says of a pushed TOMLIN that is not a signed release, sent with the admin key only (security audit L-1). */
export const unsignedWords = (pc: string) => `"${pc}" takes a TOMLIN that is not a signed release (a copy run from its source, or one whose files changed since its release) only with its own app lock PIN typed for it, not the admin key: type that PIN to update it (with no app lock there, send it a signed release instead)`;

const no = (status: number, error: string) => ({ status, json: { error } as Record<string, unknown> });

/** Who an update pulled by this PC itself comes from, as `updateSide` keeps it: never a link's key (those are hex). */
const HERE = 'this PC';

/** An update's files while they come in, beside the app's copies. */
const INCOMING = /^\.tomlin-\d+(\.\d+){1,3}-incoming$/;
/** An update left half way stays to be carried on, but not for ever: at start, one untouched this long is removed. */
export const INCOMING_DAYS = 3;

/**
 * Removes the incoming folders in `parent` other than `keep`: all of them (an offer of another version), or only those
 * untouched for `olderMs` (at start, when no update is coming in yet). Never anything but those folders.
 */
export async function sweepIncoming(parent: string, keep: string, olderMs: number, now = Date.now()): Promise<string[]> {
  const gone: string[] = [];
  for (const name of await readdir(parent).catch(() => [] as string[])) {
    const dir = join(parent, name);
    if (!INCOMING.test(name) || dir === keep) continue;
    const st = await stat(dir).catch(() => null);
    if (!st?.isDirectory() || (olderMs > 0 && now - st.mtimeMs < olderMs)) continue;
    await rm(dir, { recursive: true, force: true }).then(() => gone.push(name), () => undefined);
  }
  return gone;
}

/**
 * The doors of a node for updates: /worker/update-offer, -put, -finish, -drop. `here` takes the same steps for an
 * update this PC pulls itself (pullUpdate): the tick and the PIN a push needs are not asked, since the person is at this
 * PC; every check of the files is. The worker door never reaches `here`.
 */
export function updateSide(d: UpdateNodeDeps) {
  const room = d.freeBytes ?? freeBytes;
  const cache = new Map<string, { key: string; sha: string }>();
  /** Where new copies and their incoming folders go: beside this copy, or a stick's persistent part. */
  const parent = d.stick?.parent ?? dirname(d.root);
  /** The update coming in now: one at a time, from one PC. */
  /** `signed`: a stick's release-signed list as it came, kept in the new copy (SIGNED_FILE) for the stick's root to check. */
  let current: { version: string; build: string; files: AppFile[]; staging: string; from: string; fromName: string; at: number; signed?: unknown; /** The signed app list the offer came with (a Windows node: P3-7). */ app?: unknown } | null = null;
  /** The new copy is whole and this one is ending so it starts: said on this PC's own screen until it ends. */
  let starting: { version: string; fromName: string } | null = null;
  // Updates left half way days ago (the sending PC never came back) are cleared once, at start.
  const swept = sweepIncoming(parent, '', INCOMING_DAYS * 24 * 3600_000).catch(() => [] as string[]);

  // The same version is taken too when it is other files (both build ids known and different): the build id says what
  // code each copy is, so one number held by two apps no longer stops the update.
  const why = (version: unknown, build?: unknown, here = false): string | null => {
    const blocked = d.blocked?.();
    if (blocked) return blocked;
    if (!here && !d.allowed()) return `"${d.pcName()}" does not let other PCs update TOMLIN there now (its owner ticks "Allow host to update TOMLIN remotely" on This PC).`;
    if (!d.restarts) return `TOMLIN on "${d.pcName()}" was not started by its installed program or Start TOMLIN.cmd, so it cannot start the new version by itself. Install it there with Install TOMLIN.cmd (or start it with Start TOMLIN.cmd), then update it again.`;
    if (!isVersion(version)) return 'the update did not say its version.';
    if (newer(version, d.version)) return null;
    const own = d.build?.() ?? '';
    if (!d.build || newer(d.version, version) || !isBuild(build)) return `"${d.pcName()}" already runs TOMLIN ${d.version}: only a newer version is taken (or the same one with different files).`;
    if (!isBuild(own)) return `"${d.pcName()}" is still reading its own files after starting, so it cannot yet tell whether they differ. Press Update it again in a minute.`;
    if (own === build) return `"${d.pcName()}" already runs TOMLIN ${d.version} with the same files (build ${shortBuild(own)}): there is nothing to update.`;
    return null;
  };
  const mine = (b: Record<string, unknown>, who: string) => {
    if (!current || current.version !== b.version || current.from !== who) return null;
    current.at = Date.now();
    return current;
  };

  const door = async (p: string, b: Record<string, unknown>, who: { key: string; name: string; link?: string }, piece: Buffer | undefined, here: boolean): Promise<{ status: number; json: Record<string, unknown> }> => {
    // A host PIN sent in place of this PC's own is checked against the one that link gave (never another link's).
    const host = b.hostPin !== undefined ? { pin: b.hostPin, link: who.link } : undefined;
    switch (p) {
      case '/worker/update-pin': {
        // The sending page's quick check, so a wrong PIN is said at once (the offer checks it again). Not answered
        // while updates from other PCs are not allowed here: the door would only serve to try PINs.
        if (!here && !d.allowed()) return no(403, `"${d.pcName()}" does not let other PCs update TOMLIN there now (its owner ticks "Allow host to update TOMLIN remotely" on This PC).`);
        const ok = d.pinCheck ? await d.pinCheck(b.appPin, who.key, host) : { ok: true as const };
        return 'error' in ok ? { status: ok.status, json: { error: `"${d.pcName()}" ${ok.error}.`, needPin: true } } : { status: 200, json: { ok: true } };
      }
      case '/worker/update-offer': {
        const refused = why(b.version, b.build, here);
        if (refused) return no(403, refused);
        if (d.pinCheck && !here) {
          const ok = await d.pinCheck(b.appPin, who.key, host);
          if ('error' in ok) return { status: ok.status, json: { error: `"${d.pcName()}" ${ok.error}.`, needPin: true } };
        }
        if (current && current.from !== who.key && Date.now() - current.at < 10 * 60_000) return no(409, current.from === HERE ? `"${d.pcName()}" is taking an update from "${current.fromName}" now.` : `another PC is updating "${d.pcName()}" now.`);
        const files = d.stick ? d.stick.list(b) : cleanManifest(b.files);
        if (typeof files === 'string') return no(400, files);
        // A Windows node: a release's files only as signed, or this PC's own PIN for anything else (security audit L-1).
        if (d.appList && !d.stick && !here) {
          if (b.app !== undefined) {
            const off = d.appList(b.app, String(b.version), files);
            if (off) return no(400, `"${d.pcName()}" refused the update, as the TOMLIN sent is not the release as signed: ${off}.`);
          } else if (host) return { status: 403, json: { error: `${unsignedWords(d.pcName())}.`, needPin: true } };
        }
        // The build named must be the files listed: else the new copy would be another build than the one sent.
        const build = isBuild(b.build) ? b.build : '';
        if (build && buildIdOf(files) !== build) return no(400, `the list of files is not build ${shortBuild(build)} as sent, so the update was refused. Close TOMLIN on the sending PC, start it again, then update again.`);
        const version = b.version as string;
        const staging = join(parent, `.tomlin-${version}-incoming`);
        // Only this version's half-come files are carried on: any other version's (this run's or an earlier one's) go.
        await swept;
        await mkdir(parent, { recursive: true });
        await sweepIncoming(parent, staging, 0);
        // What this copy has already (the same file, byte for byte) is copied here at the end; only the rest crosses.
        const own = new Map((await appFiles(d.root, cache)).map(f => [f.path, f.sha]));
        const need: number[] = [];
        const at: number[] = [];
        for (const [k, f] of files.entries()) {
          if (own.get(f.path) === f.sha) continue;
          const there = join(staging, ...f.path.split('/'));
          if ((await sizeOf(there)) === f.bytes && (await exists(there))) continue;
          // A part as long as the file was never moved into place (cut off just then, or a scanner held it): it would
          // be carried on from its end, so nothing is sent and the file never comes. Whole, it takes its place; else it
          // is from other files of this version, and starts again.
          const part = partOf(there);
          let got = await sizeOf(part);
          if (got && got >= f.bytes) {
            if (got === f.bytes && (await sha256(part)) === f.sha) {
              await rename(part, there);
              continue;
            }
            await rm(part, { force: true });
            got = 0;
          }
          need.push(k);
          at.push(got);
        }
        const total = files.reduce((n, f) => n + f.bytes, 0);
        // A stick keeps only STICK_SPARE free: its folder is a persistence file of about 4 GB.
        const full = roomWhy(total, await room(parent), `"${d.pcName()}"`, d.stick ? STICK_SPARE : SPARE);
        if (full) return no(507, full);
        current = { version, build, files, staging, from: who.key, fromName: who.name, at: Date.now(), ...(d.stick ? { signed: b.signed } : {}), ...(d.appList && !d.stick && !here && b.app !== undefined ? { app: b.app } : {}) };
        return { status: 200, json: { need, at, bytes: need.reduce((n, k) => n + files[k].bytes, 0) } };
      }
      case '/worker/update-put': {
        const c = mine(b, who.key);
        if (!c) return no(409, 'that update is not the one coming in here now: start it again.');
        if (!here && !d.allowed()) return no(403, why(b.version, c.build)!);
        const f = c.files[Number(b.file)];
        if (!f || !piece) return no(400, 'that piece is not part of the update.');
        const dest = join(c.staging, ...f.path.split('/'));
        const r = await addPiece(partOf(dest), Number(b.from), piece);
        if ('error' in r) return { status: 409, json: r };
        if (r.at > f.bytes) {
          await rm(partOf(dest), { force: true });
          return no(400, 'more came than the file holds, so it was thrown away. Start the update again.');
        }
        if (r.at === f.bytes) {
          if ((await sha256(partOf(dest))) !== f.sha) {
            await rm(partOf(dest), { force: true });
            return no(400, `${f.path} did not arrive as it was sent, so it was thrown away. Start the update again.`);
          }
          await rename(partOf(dest), dest);
        }
        return { status: 200, json: { at: r.at } };
      }
      case '/worker/update-finish': {
        const c = mine(b, who.key);
        if (!c) return no(409, 'that update is not the one coming in here now: start it again.');
        const refused = why(b.version, c.build, here);
        if (refused) return no(403, refused);
        // Update now anyway: the work for linked PCs is ended first, so an answer that never ends cannot hold it.
        const busyAfter = async (): Promise<string | null> => {
          if (b.anyway === true && d.busy() && d.endWork) await d.endWork();
          return d.busy();
        };
        const busy = await busyAfter();
        if (busy) return { status: 200, json: { busy } };
        const own = new Map((await appFiles(d.root, cache)).map(f => [f.path, f]));
        for (const f of c.files) {
          const dest = join(c.staging, ...f.path.split('/'));
          if ((await sizeOf(dest)) === f.bytes && (await exists(dest))) continue;
          await mkdir(dirname(dest), { recursive: true });
          if (own.get(f.path)?.sha === f.sha) await copyFile(join(d.root, ...f.path.split('/')), dest);
          // An empty file never crosses as a piece: it is made here.
          else if (f.bytes === 0) await writeFile(dest, '');
          else return no(409, `${f.path} has not come in yet: start the update again.`);
        }
        // The new copy must be exactly the list: every file, its size, its hash (the copied ones are read again too).
        // Every file is checked in one pass, not stopped at the first bad one: a stale one this copy has as sent is
        // copied in from here, and the rest are thrown away together, so one more try sends them all (outside audit M7, 17 Dec 2026).
        const bad: string[] = [];
        const whole = async (f: AppFile, dest: string) => (await sizeOf(dest)) === f.bytes && (f.bytes === 0 || (await sha256(dest)) === f.sha);
        for (const f of c.files) {
          const dest = join(c.staging, ...f.path.split('/'));
          if (await whole(f, dest)) continue;
          if (own.get(f.path)?.sha === f.sha) {
            await copyFile(join(d.root, ...f.path.split('/')), dest);
            if (await whole(f, dest)) continue;
          }
          // Thrown away, so the next try sends it again (else its size would pass for whole).
          await rm(dest, { force: true });
          bad.push(f.path);
        }
        if (bad.length) return no(409, `${bad[0]}${bad.length > 1 ? ` and ${bad.length - 1} more` : ''} ${bad.length > 1 ? 'are' : 'is'} not as it was sent: start the update again.`);
        // The signed lists file that came with a signed offer must carry the very list the files were checked by (P3-7):
        // else the new copy would pass on a list other PCs read as this release's.
        if (c.app !== undefined && d.appFile && c.files.some(f => f.path === SIGNED_FILE)) {
          const off = d.appFile(c.app, await readFile(join(c.staging, SIGNED_FILE), 'utf8').catch(() => ''), c.version);
          if (off) {
            await rm(join(c.staging, SIGNED_FILE), { force: true });
            return no(400, `"${d.pcName()}" refused the update: the ${SIGNED_FILE} sent ${off}.`);
          }
        }
        // What an earlier try at this version left and this list does not name stays out of the new copy (it would be
        // another build than the one sent).
        await dropUnlisted(c.staging, '', new Set(c.files.map(f => f.path.toLowerCase())));
        const said = await versionIn(c.staging);
        if (said !== c.version) return no(400, `the files that came in say TOMLIN ${said || '(no version)'}, not ${c.version} as sent, so they were not used. The sending PC's folder changed after its TOMLIN started: close TOMLIN there, start it again, then update again.`);
        // Its own Node.js, when the update brings none: the new copy must still start without one installed.
        for (const k of KEEP_OWN_DIRS) {
          if (c.files.some(f => f.path.startsWith(`${k}/`))) continue;
          for (const f of [...own.values()].filter(f => f.path.startsWith(`${k}/`))) {
            const to = join(c.staging, ...f.path.split('/'));
            await mkdir(dirname(to), { recursive: true });
            await copyFile(join(d.root, ...f.path.split('/')), to);
          }
        }
        // A stick's Linux parts that a Windows release does not carry (src/stickupdate.ts STICK_KEEP_OWN), from this copy.
        for (const k of d.stick?.keepOwn ?? []) {
          if (c.files.some(f => f.path === k || f.path.startsWith(`${k}/`))) continue;
          const from = join(d.root, ...k.split('/'));
          if (await exists(from)) await cp(from, join(c.staging, ...k.split('/')), { recursive: true });
        }
        for (const dir of ['models/chat', 'models/image/loras']) await mkdir(join(c.staging, ...dir.split('/')), { recursive: true });
        // A stick's copy keeps the signed list it came by: the stick's start script, as root, runs the start files a copy
        // carries only when they are that list's, as signed (tools/usbnode/handed.ts; unread-areas audit ST1).
        if (d.stick && c.signed !== undefined) await writeFile(join(c.staging, SIGNED_FILE), JSON.stringify(c.signed));
        // Checked again after the long check of every file: something started meanwhile finishes before the restart.
        const busyNow = await busyAfter();
        if (busyNow) return { status: 200, json: { busy: busyNow } };
        const final = await newFolder(parent, c.version);
        // A virus scanner reading the new programs (or a cloud folder syncing) can hold the folder a moment: tried again.
        await moveSure(c.staging, final);
        const version = c.version;
        current = null;
        starting = { version, fromName: who.name };
        try {
          await d.done(final, version, who.name, here);
        } catch (e) {
          starting = null; // nothing is starting: this PC's screen does not go on saying so
          throw e;
        }
        return { status: 200, json: { done: true, folder: basename(final) } };
      }
      case '/worker/update-drop': {
        const c = mine(b, who.key);
        if (c) {
          await rm(c.staging, { recursive: true, force: true });
          current = null;
        }
        return { status: 200, json: { ok: true } };
      }
      default:
        return no(404, 'this PC does not know that door.');
    }
  };
  /**
   * For this PC's own screen ("Keep this window open"): an update coming in now (heard from in the last 2 minutes; a PC
   * that went quiet longer is not updating it any more), or the new version starting.
   */
  const incoming = (now = Date.now()): { version: string; from: string; starting: boolean } | null =>
    starting ? { version: starting.version, from: starting.fromName, starting: true }
      : current && now - current.at < 2 * 60_000 ? { version: current.version, from: current.fromName, starting: false } : null;
  const handle = (p: string, b: Record<string, unknown>, who: { key: string; name: string; link?: string }, piece?: Buffer) => door(p, b, who, piece, false);
  /** An update this PC pulls from the linked PC named `from` (pullUpdate), never asked for over the link. */
  const here = (p: string, b: Record<string, unknown>, from: string, piece?: Buffer) => door(p, b, { key: HERE, name: from }, piece, true);
  return Object.assign(handle, { incoming, swept, here });
}

// ---- The side of a PC that lets linked PCs pull its TOMLIN ----

export const GIVE_TICK = 'Let linked PCs pull TOMLIN updates from here';
export const giveRefused = (name: string) => `"${name}" does not let linked PCs pull TOMLIN updates from it (its owner ticks "${GIVE_TICK}" on This PC)`;

export interface GiveDeps {
  /** This copy's app folder and version, as it started. */
  root: string;
  version: string;
  /** This copy's build id, read at start ('' until then). */
  build: () => string;
  /** Its owner ticked "Let linked PCs pull TOMLIN updates from here". */
  allowed: () => boolean;
  pcName: () => string;
}

/**
 * The doors a linked PC pulls this PC's TOMLIN through: /worker/update-list (its version, build and app files) and
 * /worker/update-get (a piece of one of them). Only the files of the list it gave (the release zip's: PARTS without
 * SKIP), looked up by their exact path, so nothing else (data, models, settings, keys) can be named; nothing is written;
 * only while its folder still holds the copy that runs.
 */
export function giveSide(d: GiveDeps) {
  const cache = new Map<string, { key: string; sha: string }>();
  /** The list given last, which the pieces are asked from. */
  let listed: { version: string; build: string; files: Map<string, AppFile> } | null = null;
  return async function give(p: string, b: Record<string, unknown>): Promise<{ status: number; json: Record<string, unknown> } | { status: 200; piece: Buffer }> {
    const name = d.pcName();
    if (!d.allowed()) return no(403, `${giveRefused(name)}.`);
    switch (p) {
      case '/worker/update-list': {
        const own = d.build();
        if (!isBuild(own)) return no(409, `"${name}" is still reading its own files after starting, so it cannot give them yet. Try again in a minute.`);
        const onDisk = await versionIn(d.root);
        if (onDisk !== d.version) return no(409, `"${name}" runs TOMLIN ${d.version}, but its folder now holds ${onDisk || 'no TOMLIN'}: its owner can close TOMLIN there and start it again, then try again.`);
        const files = (await appFiles(d.root, cache)).map(({ path, bytes, sha }) => ({ path, bytes, sha }));
        if (buildIdOf(files) !== own) return no(409, `"${name}" cannot give its TOMLIN now: its folder changed after TOMLIN started there (its files are no longer build ${shortBuild(own)}, the one that runs). Its owner can close TOMLIN there and start it again, then try again.`);
        listed = { version: d.version, build: own, files: new Map(files.map(f => [f.path, f])) };
        return { status: 200, json: { version: d.version, build: own, files } };
      }
      case '/worker/update-get': {
        const f = listed && typeof b.path === 'string' ? listed.files.get(b.path) : undefined;
        if (!listed || !f) return no(404, `that file is not part of the TOMLIN "${name}" gives.`);
        if (b.version !== listed.version || b.build !== listed.build || listed.build !== d.build()) return no(409, `"${name}" gives another TOMLIN now than the list this PC has: start the update again.`);
        const from = Number(b.from);
        if (!Number.isSafeInteger(from) || from < 0 || from >= f.bytes) return no(400, 'that piece is not part of the file.');
        return { status: 200, piece: await readPiece(join(d.root, ...f.path.split('/')), from) };
      }
      default:
        return no(404, 'this PC does not know that door.');
    }
  };
}

// ---- The host's side ----

/**
 * Why a linked PC cannot be updated from here now ('' when it can; null when it is not behind this PC). Behind: a lower
 * version, or the same version with other files (see standing; a PC that sends no build id goes by its version).
 */
export function updateWhy(pc: { name: string; ok: boolean; version: string; build?: string; away: string | null; can: string[]; restarts: boolean; allowUpdate: boolean; usb?: boolean }, mine: string, mineBuild = ''): string | null {
  if (!pc.ok) return standing(pc, mine, mineBuild) ? `"${pc.name}" is off or not answering now` : null;
  if (!standing(pc, mine, mineBuild)) return null;
  // A Bootable USB stick: its admin key stands for the tick and the PIN, and its start script starts the new copy.
  if (pc.usb) {
    if (!pc.can.includes('stick-update')) return `"${pc.name}" was minted with TOMLIN ${pc.version || 'an older version'}, which takes no update over the network: mint the stick again once with this version (Settings, Bootable USB, Mint). From then on, Update works for it`;
    return pc.away ? `"${pc.name}" is being used by its owner for now` : '';
  }
  if (!pc.can.includes('update')) return `"${pc.name}" runs ${pc.version}, which cannot be updated from another PC: install ${mine} there by hand this once (Install TOMLIN.cmd; from then on it can be updated from here)`;
  if (pc.away) return `"${pc.name}" is being used by its owner for now`;
  if (!pc.restarts) return `TOMLIN on "${pc.name}" was not started by its installed program or Start TOMLIN.cmd, so it cannot start the new version by itself`;
  if (!pc.allowUpdate) return `"${pc.name}" does not let other PCs update TOMLIN there (its owner can tick "Allow host to update TOMLIN remotely" there)`;
  return '';
}

/**
 * Sends this copy to a linked PC: the list, then only the files it does not have, then "finish". While that PC works
 * for someone it is asked again every 10 seconds (up to 15 minutes). Gives the new folder's name there.
 */
export async function pushUpdate(w: Wire, o: { version: string; root: string; files: AppFile[]; /** That PC's app lock PIN (one that asks it: audit X2). */ pin?: string; /** Or the host PIN it holds from this PC (src/hostpin.ts). */ hostPin?: string; progress: (p: Partial<Progress> & { stage?: 'compare' | 'send' | 'start' }) => void; signal: AbortSignal; waiting?: (busy: string) => void; wait?: (ms: number) => Promise<void>; /** Update now anyway: that PC ends its work for linked PCs rather than wait on it. */ anyway?: boolean; /** Where a piece comes from (a pull: the PC it is pulled from); else read from `root`. */ read?: (f: AppFile, at: number) => Promise<Buffer>; /** A stick's release-signed list (src/stickupdate.ts), sent with the offer. */ signed?: unknown; /** This copy's release-signed app list, which a Windows node checks the files by (security audit L-1). */ app?: unknown }): Promise<string> {
  const wait = o.wait ?? (ms => new Promise(r => setTimeout(r, ms)));
  o.progress({ stage: 'compare' });
  // The build id of exactly these files: a node at the same version takes them when its own build differs (an older
  // node ignores it and goes by the version, as before).
  const build = buildIdOf(o.files);
  const offer = await w.ask('/worker/update-offer', { version: o.version, build, files: o.files.map(({ path, bytes, sha }) => ({ path, bytes, sha })), ...(o.pin !== undefined ? { appPin: o.pin } : {}), ...(o.hostPin !== undefined ? { hostPin: o.hostPin } : {}), ...(o.signed !== undefined ? { signed: o.signed } : {}), ...(o.app !== undefined ? { app: o.app } : {}) });
  const need = (Array.isArray(offer.need) ? offer.need : []).map(Number);
  const at0 = (Array.isArray(offer.at) ? offer.at : []).map(Number);
  const bytes = need.reduce((n, k) => n + (o.files[k]?.bytes ?? 0), 0);
  let before = 0;
  o.progress({ stage: 'send', done: 0, bytes });
  const stop = async () => {
    await afterStop(() => w.ask('/worker/update-drop', { version: o.version })).catch(() => undefined);
    throw new Error('Stopped.');
  };
  for (const [j, k] of need.entries()) {
    const f = o.files[k];
    if (!f) throw new Error('that PC asked for a file that is not in the update.');
    for (let at = Math.max(0, Math.min(at0[j] || 0, f.bytes)); at < f.bytes;) {
      if (o.signal.aborted) await stop();
      o.progress({ done: before + at, bytes });
      const r = await w.putPiece('/worker/update-put', { version: o.version, file: k, from: at }, await (o.read ? o.read(f, at) : readPiece(join(o.root, ...f.path.split('/')), at))).catch(async e => {
        // Stop pressed while the piece was on its way ends it at once: the tidy-up still goes.
        if (o.signal.aborted) await stop();
        throw e;
      });
      at = Number(r.at);
      if (!Number.isSafeInteger(at) || at < 0) throw new Error('that PC did not say how much it has.');
    }
    before += f.bytes;
  }
  o.progress({ done: bytes, bytes, stage: 'start' });
  for (let t0 = Date.now(); ;) {
    if (o.signal.aborted) await stop();
    const r = await w.ask('/worker/update-finish', { version: o.version, ...(o.anyway ? { anyway: true } : {}) });
    if (r.done === true) return String(r.folder ?? '');
    if (typeof r.busy !== 'string') throw new Error('that PC did not finish the update.');
    if (Date.now() - t0 > 15 * 60_000) throw new Error(`that PC was still busy after 15 minutes (${r.busy}). Press Update it again later: what came over is kept.`);
    o.waiting?.(r.busy);
    await wait(10_000);
  }
}

// ---- Pulling an update: this PC's side ----

/** updateSide's `here`, bound to the PC pulled from. */
export type Here = (p: string, b: Record<string, unknown>, piece?: Buffer) => Promise<{ status: number; json: Record<string, unknown> }>;

/** The release's file of signed lists (src/stickupdate.ts STICK_FILES), which carries its signed app list as `app`. */
const SIGNED_FILE = 'stick-files.json';
/** What a guest network's TOMLIN that cannot be taken says next: the other way to the same release. */
const SIGNED_ELSE = 'Update from GitHub instead (the signed release from TOMLIN\'s maker).';
/** A reason that PC's TOMLIN is not the release as signed (signedPart): never a fault reaching that PC or reading its file. */
class NotSigned extends Error {}

/**
 * A guest network's TOMLIN cut down to what TOMLIN's maker released (deep audit SEC-01): its SIGNED_FILE, read from that
 * PC and matched with the list it gave, must hold the release key's signed app list for that version, and every file of
 * that list must be that PC's as signed. Gives those files and SIGNED_FILE; anything else that PC has is not taken.
 */
async function signedPart(w: Wire, given: AppFile[], version: string, build: string, check: (raw: unknown, version: string) => { files: AppFile[] } | string, from = 'a network this PC is a guest on'): Promise<AppFile[]> {
  const own = given.find(f => f.path === SIGNED_FILE);
  if (!own) throw new NotSigned(`that PC's TOMLIN is not a signed release (it has no ${SIGNED_FILE}), so nothing was taken from ${from}. ${SIGNED_ELSE}`);
  if (own.bytes > 64 * 2 ** 20) throw new NotSigned(`that PC's ${SIGNED_FILE} is far larger than a release's, so nothing was taken. ${SIGNED_ELSE}`);
  const parts: Buffer[] = [];
  for (let at = 0; at < own.bytes;) {
    const piece = await w.getPiece('/worker/update-get', { version, build, path: own.path, from: at });
    if (!piece.length) throw new Error(`that PC sent an empty piece of its ${SIGNED_FILE}, so nothing was taken. Try again.`);
    parts.push(piece);
    at += piece.length;
  }
  const bytes = Buffer.concat(parts);
  if (bytes.length !== own.bytes || createHash('sha256').update(bytes).digest('hex') !== own.sha) throw new Error(`that PC's ${SIGNED_FILE} is not the one its list names, so nothing was taken. Try again.`);
  let raw: unknown;
  try {
    raw = (JSON.parse(bytes.toString('utf8')) as { app?: unknown }).app;
  } catch {
    raw = undefined;
  }
  const signed = check(raw, version);
  if (typeof signed === 'string') throw new NotSigned(`TOMLIN ${version} on that PC cannot be taken from ${from}: ${signed} (a release from before signed lists, or a copy run from its source, has none). ${SIGNED_ELSE}`);
  const theirs = new Map(given.map(f => [f.path, f]));
  const changed = signed.files.find(f => theirs.get(f.path)?.sha !== f.sha || theirs.get(f.path)?.bytes !== f.bytes);
  if (changed) throw new NotSigned(`that PC's files are not the release's as signed (${changed.path} ${theirs.has(changed.path) ? 'differs' : 'is missing'}), so nothing was taken. ${SIGNED_ELSE}`);
  return [...signed.files, own];
}

/** What a linked PC gives to be pulled: its version, build and list of files, checked to agree. */
async function givenList(w: Wire): Promise<{ version: string; build: string; given: AppFile[] }> {
  const list = await w.ask('/worker/update-list', {});
  const version = list.version;
  if (!isVersion(version)) throw new Error('that PC did not say what version of TOMLIN it gives, so nothing was taken.');
  const build = list.build;
  if (!isBuild(build)) throw new Error('that PC did not say what build its files are, so nothing was taken.');
  const given = cleanManifest(list.files);
  if (typeof given === 'string') throw new Error(given);
  if (buildIdOf(given) !== build) throw new Error(`the list of files that PC sent is not build ${shortBuild(build)} as it said, so nothing was taken. Try again; if it says so again, close TOMLIN there and start it again.`);
  return { version, build, given };
}

/**
 * Why a linked PC's TOMLIN cannot be taken by the release's signed list (checked by `check`), or '' when it can: asked
 * before a pull from one of this owner's own PCs starts, so one whose files differ is offered Install anyway (P3-6). A
 * fault reaching that PC, or a piece of its file that came short or changed, throws (it is no reason to take its files
 * unchecked): only a real difference from the signed list is a reason.
 */
export async function signedPullWhy(w: Wire, check: (raw: unknown, version: string) => { files: AppFile[] } | string): Promise<string> {
  const { version, build, given } = await givenList(w);
  try {
    await signedPart(w, given, version, build, check, 'that PC');
    return '';
  } catch (e) {
    if (!(e instanceof NotSigned)) throw e;
    return e.message.replace(/\.?\s*Update from GitHub instead.*$/, '');
  }
}

/**
 * Takes a linked PC's TOMLIN into this PC: its list (checked as a push's is), then the steps of a push run here (`here`:
 * offer, each missing piece fetched from that PC and put, finish), so this PC builds and checks the new copy itself and
 * starts it as a pushed one. Gives the version, build and new folder.
 */
export async function pullUpdate(w: Wire, here: Here, o: { progress: (p: Partial<Progress> & { stage?: 'compare' | 'send' | 'start' }) => void; signal: AbortSignal; waiting?: (busy: string) => void; wait?: (ms: number) => Promise<void>; /** A network this PC is a guest on (SEC-01), or one of this owner's PCs that carries one (security audit U-1): only the release's signed app list is taken, checked by this. */ signed?: (raw: unknown, version: string) => { files: AppFile[] } | string; /** Where it is taken from, for the words: a guest network unless said. */ from?: string }): Promise<{ version: string; build: string; folder: string }> {
  o.progress({ stage: 'compare' });
  const { version, build, given } = await givenList(w);
  const files = o.signed ? await signedPart(w, given, version, build, o.signed, o.from) : given;
  const local: Wire = {
    async ask(p, b) {
      const a = await here(p, b);
      if (a.status !== 200) throw new Error(String(a.json.error ?? `this PC answered ${a.status}`));
      return a.json;
    },
    async putPiece(p, b, piece) {
      const a = await here(p, b, piece);
      // Out of place (a piece already in): it says where it is, as over the link.
      if (a.status === 409 && typeof a.json.at === 'number') return a.json;
      if (a.status !== 200) throw new Error(String(a.json.error ?? `this PC answered ${a.status}`));
      return a.json;
    },
    async getPiece() {
      throw new Error('a pull takes its pieces from the PC it pulls from.');
    },
  };
  const folder = await pushUpdate(local, { version, root: '', files, progress: o.progress, signal: o.signal, waiting: o.waiting, wait: o.wait, read: (f, at) => w.getPiece('/worker/update-get', { version, build, path: f.path, from: at }) });
  return { version, build, folder };
}

/**
 * Why this PC cannot pull a linked PC's TOMLIN now ('' when it can; null when that PC is not ahead of this one: a higher
 * version, or the same version with other files).
 */
export function pullWhy(pc: { name: string; ok: boolean; version: string; build?: string; away: string | null; can: string[]; allowGive: boolean }, mine: string, mineBuild: string, restartsHere: boolean): string | null {
  const ahead = !!pc.version && !!standing({ version: mine, build: mineBuild }, pc.version, pc.build ?? '');
  if (!pc.ok) return ahead ? `"${pc.name}" is off or not answering now` : null;
  if (!ahead) return null;
  if (!pc.can.includes('give')) return `"${pc.name}" runs TOMLIN ${pc.version} without the way to give updates to other PCs: update this PC from there instead (Update it there, on its Network page)`;
  if (pc.away) return `"${pc.name}" is being used by its owner for now`;
  if (!pc.allowGive) return `"${pc.name}" does not let linked PCs pull TOMLIN updates from it (its owner can tick "${GIVE_TICK}" there)`;
  if (!restartsHere) return 'TOMLIN on this PC was not started by its installed program or Start TOMLIN.cmd, so it cannot start the new version by itself';
  return '';
}

// ---- A TOMLIN zip uploaded on this PC ----

/**
 * Why a TOMLIN zip uploaded under This PC: models and updates (src/server/selfupdate.ts) cannot be this PC's next copy ('' when
 * it can): its package.json, the key files missing from it, its build id; then this copy's version and build.
 */
export function zipWhy(pkg: { name?: unknown; version?: unknown }, missing: string[], build: string, mine: string, mineBuild: string): string {
  if (pkg.name !== 'tomlin' || !isVersion(pkg.version)) return 'That zip is not a TOMLIN release: its package.json is not TOMLIN\'s. Pick the tomlin-<version>.zip file.';
  if (missing.length) return `That zip is not a whole TOMLIN: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} missing from it. Download the zip again, then upload it here.`;
  const version = pkg.version;
  if (newer(mine, version)) return `That zip holds TOMLIN ${version}, older than the ${mine} this PC runs, so it was not used. Only a newer version is taken here (or the same one with other files).`;
  if (!newer(version, mine) && (!isBuild(build) || !isBuild(mineBuild) || build === mineBuild)) return `This PC already runs TOMLIN ${mine}${isBuild(build) && build === mineBuild ? ' with the same files' : ''}: there is nothing to update.`;
  return '';
}
