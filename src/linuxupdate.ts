// Linux (Debian) updates for Bootable USB sticks, through the admin PC (1 Dec 2026). A stick never reaches the internet
// for them: the admin PC downloads Debian's package lists and packages once, keeps them in its backup folder for every
// stick, and sends them over the sealed link. Nothing happens until the owner presses Check, then Install.
//   1. Check: the host sends Debian's lists (each suite's InRelease, signed by Debian, and its Packages.xz) into the
//      stick's local copy; the stick's root helper (tools/usbnode/start.sh) reads them with apt, checking Debian's
//      signature itself, and writes the plan: each newer package's file, size and SHA-256. The kernel and NVIDIA's driver
//      are held (the kernel starts from the stick; a new one comes with a new Mint).
//   2. Install: the host downloads the plan's files once (checked by SHA-256, kept for the next stick), sends them, and
//      the root helper installs them with apt, which checks each against Debian's signed lists again.
// TOMLIN on the stick runs as a plain user: it only writes files into the local copy and asks the root helper for
// "plan" or "install"; apt (root) trusts nothing but Debian's key. Only over the link made with the stick's admin key.
// Plain parts, the node's doors and the host's push are here; tested in test/linuxupdate.test.ts.
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { sha256 } from './download.ts';
import { addPiece, afterStop, finish, freeBytes, partOf, readPiece, roomWhy, sizeOf, type NodeAnswer, type Progress, type Wire } from './carry.ts';

/** In a stick's hello `can`: its root helper for Linux updates is there (minted with 2.2.17 or later). */
export const LINUX_CAN = 'linux-update';
/** The doors on a stick. */
export const LINUX_DOORS = ['/worker/linux-state', '/worker/linux-put', '/worker/linux-plan', '/worker/linux-install', '/worker/linux-drop'] as const;

/** Where Debian keeps each part, by the folder name the stick's local copy uses for it. */
export const UPSTREAM: Record<Base, string> = {
  debian: 'https://deb.debian.org/debian',
  'debian-security': 'https://security.debian.org/debian-security',
};
export type Base = 'debian' | 'debian-security';
export const COMPONENTS = ['main', 'contrib', 'non-free', 'non-free-firmware'] as const;

/** A Debian codename as /etc/os-release says it (trixie); anything else is refused. */
export const cleanCodename = (v: unknown): string => (typeof v === 'string' && /^[a-z]{3,20}$/.test(v) ? v : '');

/** The suites a stick on `codename` takes, with the part each is in. */
export const suitesOf = (codename: string): { base: Base; suite: string }[] => [
  { base: 'debian', suite: codename },
  { base: 'debian', suite: `${codename}-updates` },
  { base: 'debian-security', suite: `${codename}-security` },
];

/** The list files sent at Check, relative to the local copy ("debian/dists/trixie/InRelease"). */
export function indexFiles(codename: string): string[] {
  return suitesOf(codename).flatMap(s => [`${s.base}/dists/${s.suite}/InRelease`, ...COMPONENTS.map(c => `${s.base}/dists/${s.suite}/${c}/binary-amd64/Packages.xz`)]);
}

/**
 * A file of a plan or a list, relative to the local copy: one of Debian's pool files or one of the lists above. Null for
 * anything else (no "..", no other folder, nothing a plain user could use to write outside the copy).
 */
export function safePath(p: unknown): string | null {
  if (typeof p !== 'string' || p.length > 300 || p.includes('..') || p.includes('\\') || p.includes('//')) return null;
  return /^(debian|debian-security)\/(pool\/[A-Za-z0-9._+~/-]+\.deb|dists\/[a-z-]+\/(InRelease|(main|contrib|non-free|non-free-firmware)\/binary-amd64\/Packages\.xz))$/.test(p) ? p : null;
}

/** One file of a plan: where it goes in the local copy, its size and SHA-256 from Debian's signed list. */
export interface PlanFile { path: string; bytes: number; sha256: string; name: string }

/**
 * The root helper's plan file: one line per package, "Filename Size SHA256 package=version", Filename as Debian's list
 * gives it ("pool/main/o/openssl/…" for the main archive, "pool/updates/main/…" for the security one).
 */
export function readPlan(text: string): PlanFile[] {
  const out: PlanFile[] = [];
  for (const line of text.split(/\r?\n/)) {
    const [file, size, sum, name] = line.trim().split(/\s+/);
    if (!file || !/^pool\//.test(file)) continue;
    const path = safePath(`${file.startsWith('pool/updates/') ? 'debian-security' : 'debian'}/${file}`);
    const bytes = Number(size);
    if (!path || !Number.isSafeInteger(bytes) || bytes <= 0 || !/^[0-9a-f]{64}$/.test(sum ?? '')) continue;
    if (!out.some(f => f.path === path)) out.push({ path, bytes, sha256: sum, name: String(name ?? '').replace(/[^\w.+~:=-]/g, '').slice(0, 120) });
    if (out.length >= 2000) break;
  }
  return out;
}

const GB = (n: number) => (n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(1)} GB` : `${Math.max(1, Math.round(n / 2 ** 20))} MB`);
export const planWords = (pc: string, plan: PlanFile[]): string =>
  plan.length ? `${plan.length} Linux update${plan.length === 1 ? '' : 's'} wait${plan.length === 1 ? 's' : ''} for "${pc}" (${GB(plan.reduce((n, f) => n + f.bytes, 0))}). The kernel and NVIDIA's driver are held.` : `Linux is up to date on "${pc}".`;

// ---- The stick's side ----

export type LinuxState = 'idle' | 'planning' | 'planned' | 'installing' | 'installed' | 'failed';
const STATES: LinuxState[] = ['idle', 'planning', 'planned', 'installing', 'installed', 'failed'];

export interface LinuxNodeDeps {
  pcName: () => string;
  /** The local copy (owned by TOMLIN's user): $STATE/linux-mirror on a stick. */
  mirror: string;
  /** The root helper's folder in /run: `ask` is written here, `state`, `said`, `plan` and `codename` are read from it. */
  run: string;
  /** Whether the root helper is there (start.sh made it at this start). */
  helper: () => boolean;
  /** Only the admin PC's own link (made with the stick's admin key). */
  admin: (who: string) => boolean;
  freeBytes?: (dir: string) => Promise<number>;
}

const no = (status: number, error: string): NodeAnswer => ({ status, json: { error } });
const int = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? (v as number) : -1);

export function linuxSide(d: LinuxNodeDeps) {
  const room = d.freeBytes ?? freeBytes;
  const read = async (name: string) => (await readFile(join(d.run, name), 'utf8').catch(() => '')).trim();

  async function view(): Promise<{ can: boolean; codename: string; state: LinuxState; said: string; plan: PlanFile[] }> {
    const s = (await read('state')) as LinuxState;
    const state = STATES.includes(s) ? s : 'idle';
    return { can: d.helper(), codename: cleanCodename(await read('codename')), state, said: (await read('said')).replace(/\s+/g, ' ').slice(0, 400), plan: state === 'planned' || state === 'installing' ? readPlan(await read('plan')) : [] };
  }

  /** Asks the root helper for one of its two jobs; it starts within a second (a systemd path unit). */
  async function ask(job: 'plan' | 'install', state: LinuxState): Promise<void> {
    await writeFile(join(d.run, 'state'), state);
    await writeFile(join(d.run, 'said'), '');
    await writeFile(join(d.run, 'ask'), job);
  }

  async function handle(p: string, b: Record<string, unknown>, who: { key: string }, piece?: Buffer): Promise<NodeAnswer> {
    if (!d.admin(who.key)) return no(403, `"${d.pcName()}" takes Linux updates only from the admin PC it was minted for.`);
    if (!d.helper()) return no(409, `"${d.pcName()}" was minted before TOMLIN could update its Linux: mint it again (Settings, Bootable USB).`);
    const v = await view();
    switch (p) {
      case '/worker/linux-state':
        return { status: 200, json: { ...v } };
      case '/worker/linux-put': {
        const path = safePath(b.path);
        const bytes = int(b.bytes);
        if (!path || bytes <= 0 || !piece) return no(400, 'that file is not one of Debian\'s lists or packages.');
        // A package only while a plan names it, with the size and SHA-256 the plan says; a list only before a plan is made.
        let want = typeof b.sha256 === 'string' ? b.sha256 : '';
        if (path.includes('/pool/')) {
          const f = v.plan.find(x => x.path === path);
          if (!f || f.bytes !== bytes) return no(409, 'that package is not in the plan here: press Check again.');
          want = f.sha256;
        } else if (v.state === 'planning' || v.state === 'installing') return no(409, `"${d.pcName()}" is busy with its Linux updates now.`);
        const dest = join(d.mirror, path);
        if (int(b.from) === 0) {
          const why = roomWhy(bytes, await room(d.mirror), `"${d.pcName()}"`, 512 * 2 ** 20);
          if (why) return no(507, why);
        }
        if ((await sizeOf(dest)) === bytes && int(b.from) === 0) {
          // Already here: done only when its SHA-256 is the one expected; a damaged copy is sent again.
          if (!want || (await sha256(dest)) === want) return { status: 200, json: { at: bytes, done: true } };
          await rm(dest, { force: true });
        }
        const r = await addPiece(partOf(dest), int(b.from), piece);
        if ('error' in r) return { status: 409, json: r };
        if (r.at > bytes) {
          await rm(partOf(dest), { force: true });
          return no(400, 'more came than the file holds, so it was thrown away. Send it again.');
        }
        const done = r.at === bytes && (await finish(partOf(dest), dest, bytes));
        if (done && want && (await sha256(dest)) !== want) {
          await rm(dest, { force: true });
          return no(409, 'that file changed on the way (its SHA-256 did not match), so it was thrown away. Send it again.');
        }
        return { status: 200, json: { at: r.at, done } };
      }
      case '/worker/linux-plan': {
        if (v.state === 'planning' || v.state === 'installing') return no(409, `"${d.pcName()}" is busy with its Linux updates now.`);
        await ask('plan', 'planning');
        return { status: 200, json: { state: 'planning' } };
      }
      case '/worker/linux-install': {
        if (v.state !== 'planned') return no(409, 'press Check first: there is no plan here to install.');
        const missing = [];
        for (const f of v.plan) if ((await sizeOf(join(d.mirror, f.path))) !== f.bytes) missing.push(f.name || f.path);
        if (missing.length) return no(409, `${missing.length} of the plan's packages are not here yet: send them first.`);
        await ask('install', 'installing');
        return { status: 200, json: { state: 'installing' } };
      }
      case '/worker/linux-drop':
        // A send that was stopped: the packages sent so far go; Debian's lists stay for the next Check.
        await rm(join(d.mirror, 'debian', 'pool'), { recursive: true, force: true });
        await rm(join(d.mirror, 'debian-security', 'pool'), { recursive: true, force: true });
        return { status: 200, json: { ok: true } };
      default:
        return no(404, 'this PC does not know that door.');
    }
  }

  return { handle, view };
}

// ---- The admin PC's side ----

/**
 * Debian's file at `path` (relative, as safePath gives it) into the cache, once: a pool file with the right size and
 * SHA-256 is used as it is (another stick's download); a list is downloaded again when older than `listAge` ms.
 * Downloads of the same file at the same time are shared. Gives the file's place in the cache.
 */
const downloading = new Map<string, Promise<string>>();
export async function fetchToCache(cache: string, path: string, o: { sha256?: string; bytes?: number; listAge?: number; fetcher?: typeof fetch; signal?: AbortSignal } = {}): Promise<string> {
  const safe = safePath(path);
  if (!safe) throw new Error(`not a file of Debian's: ${path}`);
  const dest = join(cache, safe);
  const isList = safe.includes('/dists/');
  if (!isList && o.bytes && (await sizeOf(dest)) === o.bytes && (!o.sha256 || (await sha256(dest)) === o.sha256)) return dest;
  if (isList) {
    const { stat } = await import('node:fs/promises');
    const at = await stat(dest).then(s => s.mtimeMs, () => 0);
    const age = o.listAge ?? 3600_000;
    if (at && age > 0 && Date.now() - at < age) return dest;
  }
  const going = downloading.get(dest);
  if (going) return going;
  const job = (async () => {
    const base = safe.startsWith('debian-security/') ? 'debian-security' : 'debian';
    const url = `${UPSTREAM[base]}/${safe.slice(base.length + 1)}`;
    const res = await (o.fetcher ?? fetch)(url, { signal: o.signal ?? AbortSignal.timeout(30 * 60_000) });
    if (!res.ok || !res.body) throw new Error(`Debian answered ${res.status} for ${safe}.`);
    await mkdir(dirname(dest), { recursive: true });
    const part = `${dest}.part`;
    const h = createHash('sha256');
    await pipeline(Readable.fromWeb(res.body as never), async function* (src) {
      for await (const chunk of src) {
        h.update(chunk as Buffer);
        yield chunk;
      }
    }, createWriteStream(part));
    const got = h.digest('hex');
    if (o.sha256 && got !== o.sha256) {
      await rm(part, { force: true });
      throw new Error(`${safe} came from Debian with another SHA-256 than its signed list says, so it was not kept.`);
    }
    await rename(part, dest);
    return dest;
  })().finally(() => downloading.delete(dest));
  downloading.set(dest, job);
  return job;
}

/** Sends one file from the cache to a stick's local copy, carrying on from what it has. */
export async function pushFile(w: Wire, file: string, path: string, bytes: number, sum: string, signal: AbortSignal, step?: (done: number) => void): Promise<void> {
  let at = 0;
  // A stick that answers the same place three times in a row is not taking the file: stopped, not sent for ever.
  let still = 0;
  for (;;) {
    if (signal.aborted) {
      await afterStop(() => w.ask('/worker/linux-drop', {})).catch(() => undefined);
      throw new Error('Stopped.');
    }
    const from = at;
    const r = await w.putPiece('/worker/linux-put', { path, bytes, sha256: sum, from }, await readPiece(file, at));
    at = int(r.at);
    step?.(Math.max(0, at));
    if (r.done === true || at >= bytes) return;
    if (at < 0) throw new Error('that PC did not say how much it has.');
    still = at === from ? still + 1 : 0;
    if (still >= 3) throw new Error(`that PC did not take any more of ${path} (it stayed at byte ${at}).`);
  }
}

/** A plan as a stick's linux-state says it, each file checked again here (never trusted as sent). */
export function cleanPlan(raw: unknown): PlanFile[] {
  return readPlan((Array.isArray(raw) ? raw : []).slice(0, 2000).map(x => {
    const f = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    return `${String(f.path ?? '').replace(/^debian(-security)?\//, '')} ${Number(f.bytes)} ${String(f.sha256 ?? '')} ${String(f.name ?? '')}`;
  }).join('\n'));
}

/** Waits while the stick's root helper works ('planning' or 'installing'); gives what it said at the end. */
export async function follow(w: Wire, signal: AbortSignal, every = 2000, limit = 45 * 60_000): Promise<{ state: LinuxState; said: string; plan: PlanFile[] }> {
  for (const t0 = Date.now(); Date.now() - t0 < limit;) {
    if (signal.aborted) throw new Error('Stopped.');
    await new Promise(r => setTimeout(r, every));
    const s = await w.ask('/worker/linux-state', {});
    const state = String(s.state) as LinuxState;
    if (state !== 'planning' && state !== 'installing') return { state, said: String(s.said ?? '').slice(0, 400), plan: cleanPlan(s.plan) };
  }
  throw new Error('that PC took more than 45 minutes over its Linux updates. Look at it there.');
}

/** The sizes and SHA-256 of the lists just downloaded, for sending them. */
export async function listFacts(cache: string, codename: string): Promise<{ path: string; file: string; bytes: number; sha256: string }[]> {
  const out = [];
  for (const path of indexFiles(codename)) {
    const file = join(cache, path);
    out.push({ path, file, bytes: await sizeOf(file), sha256: await sha256(file) });
  }
  return out;
}

/** Progress for a transfer: the bytes of the step it is on. */
export type LinuxProgress = Progress;
