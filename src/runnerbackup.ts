// Runner backups (29 Dec 2026; src/server/backups.ts runs them): a backup drive with Runners on keeps a copy of this PC's runners (the llama.cpp and
// stable-diffusion builds TOMLIN runs models with: the ones the zip ships and the ones downloaded, such as CUDA) in
// <drive>\TOMLIN\runners\<id>\, each file checked as it is copied (hashed as read, read back), with a list of what is
// there and its SHA-256s in <drive>\TOMLIN\runners\runners.json. A file already there at its size and time is kept; a
// file of that runner no longer here is left on the drive (a backup is never deleted to make room). A file there whole
// is never written over: one that differs here is kept on the drive and said, unless the runner's pinned build changed,
// when the old runner is set aside whole (runners\<id>.<its date>) and the new one copied. One run at a time, never
// while a model backup or a move runs here (one disk read at once). The app itself and data/ are not covered.
import { mkdir, readdir, readFile, rename, stat } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { writeAtomic } from './atomic.ts';
import { notSaved } from './log.ts';
import { type MoveState, SPARE, copyChecked, freeOn, hashFile, idleMove } from './modelhome.ts';

export const RUNNERS_DIR = 'runners';
export const RUNNERS_JSON = 'runners.json';

/** One file of a runner on the drive: its place in the runner's folder, size, SHA-256 and this PC's file time. */
export interface RunnerFile { rel: string; bytes: number; sha256: string; mtime: number }
/**
 * One runner kept on the drive. `shipped`: it comes in every zip (it can be got again with the app). `pin`: the pinned
 * build it was copied from (src/runtimes.ts pinKey; unset in lists made by 2.4.6).
 */
export interface RunnerHeld { id: string; shipped: boolean; at: string; pin?: string; files: RunnerFile[] }
/** <drive>\TOMLIN\runners\runners.json. */
export interface RunnersList { at: string; pc: string; app: string; runners: RunnerHeld[] }

export const runnersDirOf = (drive: string): string => `${drive}\\TOMLIN\\${RUNNERS_DIR}`;

/** A runner id safe as a folder name: letters, digits, '_', '.' and '-', never '.' or '..' alone. Pure. */
export const safeRunnerId = (id: string): boolean => /^[\w.-]+$/.test(id) && !/^\.+$/.test(id);

/** The list read back: only runners and files of the shape written (a damaged file reads as none). Pure. */
export function runnersListFrom(text: string): RunnersList | null {
  try {
    const v = JSON.parse(text) as Partial<RunnersList>;
    if (!v || typeof v !== 'object' || !Array.isArray(v.runners)) return null;
    const runners = v.runners
      .filter((r): r is RunnerHeld => !!r && typeof r.id === 'string' && safeRunnerId(r.id) && Array.isArray(r.files))
      .map(r => ({
        id: r.id,
        shipped: r.shipped === true,
        at: String(r.at ?? ''),
        ...(typeof r.pin === 'string' && r.pin ? { pin: r.pin } : {}),
        files: r.files.filter(f => f && typeof f.rel === 'string' && !f.rel.split('/').some(p => p === '..' || p === '.' || p === '') && typeof f.bytes === 'number' && /^[0-9a-f]{64}$/.test(String(f.sha256))).map(f => ({ rel: f.rel, bytes: f.bytes, sha256: f.sha256, mtime: Number(f.mtime) || 0 })),
      }));
    return { at: String(v.at ?? ''), pc: String(v.pc ?? ''), app: String(v.app ?? ''), runners };
  } catch {
    return null;
  }
}

export async function readRunnersList(drive: string): Promise<RunnersList | null> {
  return readFile(join(runnersDirOf(drive), RUNNERS_JSON), 'utf8').then(runnersListFrom, () => null);
}

/** Every file under `dir`, with its place there (forward slashes), size and time. */
async function filesUnder(dir: string): Promise<{ rel: string; path: string; bytes: number; mtime: number }[]> {
  const out: { rel: string; path: string; bytes: number; mtime: number }[] = [];
  const walk = async (d: string, depth: number): Promise<void> => {
    if (depth > 16) return;
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p, depth + 1);
      else if (e.isFile() && !e.name.endsWith('.part')) {
        const s = await stat(p).catch(() => null);
        if (s) out.push({ rel: relative(dir, p).split(String.fromCharCode(92)).join('/'), path: p, bytes: s.size, mtime: Math.round(s.mtimeMs) });
      }
    }
  };
  await walk(dir, 0);
  return out;
}

/** A runner to back up: its id, its folder here, whether every zip ships it, and its pinned build (pinKey) when known. */
export interface RunnerHere { id: string; dir: string; shipped: boolean; pin?: string }

/**
 * This PC's runners: each pinned build (`ids`) unpacked here, from the home's runtime folder (`kept`) or the app's
 * (`dir`). `pinOf`: the pinned build of an id, so a new version is told from a file changed in place.
 */
export async function runnersHere(ids: string[], kept: string, dir0: string, pinOf?: (id: string) => string): Promise<RunnerHere[]> {
  const out: RunnerHere[] = [];
  for (const id of ids) {
    if (!safeRunnerId(id)) continue;
    for (const [root, shipped] of [[kept, false], [dir0, true]] as const) {
      const dir = join(root, id);
      if ((await stat(dir).then(s => s.isDirectory(), () => false))) {
        const pin = pinOf?.(id) ?? '';
        out.push({ id, dir, shipped: shipped && root !== kept, ...(pin ? { pin } : {}) });
        break;
      }
    }
  }
  return out;
}

/**
 * The files of a runner here against what the drive holds. `copy`: not on the drive yet, or the drive's file gone or at
 * another size than written down (not whole: nothing there to keep). `differ`: listed and whole on the drive, but this
 * PC's file has another size or time: never copied over unproven (backupRunners decides). Pure.
 */
export function runnerToCopy(here: { rel: string; bytes: number; mtime: number }[], held: RunnerHeld | undefined, onDrive: Map<string, number>): { copy: string[]; differ: string[] } {
  const was = new Map((held?.files ?? []).map(f => [f.rel.toLowerCase(), f]));
  const copy: string[] = [];
  const differ: string[] = [];
  for (const f of here) {
    const w = was.get(f.rel.toLowerCase());
    if (!w || onDrive.get(f.rel.toLowerCase()) !== w.bytes) copy.push(f.rel);
    else if (w.bytes !== f.bytes || w.mtime !== f.mtime) differ.push(f.rel);
  }
  return { copy, differ };
}

/** The place an old runner is set aside at (`<id>.<its date>`, then -2, -3 ... when taken). */
async function asideName(base: string, id: string, at: string, taken: Set<string>): Promise<string> {
  const day = /^\d{4}-\d{2}-\d{2}/.exec(at)?.[0] ?? 'old';
  for (let n = 1; n < 100; n++) {
    const name = `${id}.${day}${n === 1 ? '' : `-${n}`}`;
    if (taken.has(name)) continue;
    if (!(await stat(join(base, name)).then(() => true, () => false))) return name;
  }
  throw new Error(`no free name to set the old ${id} aside`);
}

/** What the page shows of the last run, and whether one runs now (`drive`: the drive id it runs on). */
export const runnerJob: { running: boolean; said: string; at: number; now: string; got: number; bytes: number; drive: string } = { running: false, said: '', at: 0, now: '', got: 0, bytes: 0, drive: '' };

/**
 * Backs up this PC's runners to drive `drive` (named `name`): what changed since the last run is copied, checked, and
 * the list written (also when it stops part-way, for what was done). `busy` says why it must wait ('' when it may run).
 * `hash`: a file's SHA-256 (a test gives its own). Never throws: what happened is said.
 */
export async function backupRunners(drive: string, name: string, o: { pc: string; app: string; runners: () => Promise<RunnerHere[]>; busy: () => string; signal?: AbortSignal; id?: string; hash?: (path: string) => Promise<string> }): Promise<string> {
  const { pc, busy, signal } = o;
  const hash = o.hash ?? ((p: string) => hashFile(p, signal));
  if (runnerJob.running) return 'a runner backup runs already';
  const wait = busy();
  if (wait) return wait;
  runnerJob.running = true;
  runnerJob.drive = o.id ?? '';
  const s: MoveState = idleMove();
  const base = runnersDirOf(drive);
  let keep = new Map<string, RunnerHeld>();
  // Something changed in the list since it was read: written in the end, also when the run stops part-way.
  let dirty = false;
  let written = false;
  const save = async (): Promise<number> => {
    const next: RunnersList = { at: new Date().toISOString(), pc, app: o.app, runners: [...keep.values()].sort((a, b) => a.id.localeCompare(b.id)) };
    await mkdir(base, { recursive: true });
    await writeAtomic(join(base, RUNNERS_JSON), `${JSON.stringify(next, null, 1)}\n`);
    written = true;
    return next.runners.length;
  };
  try {
    const list = (await readRunnersList(drive)) ?? { at: '', pc, app: o.app, runners: [] };
    keep = new Map(list.runners.map(r => [r.id, r]));
    let copied = 0;
    let bytes = 0;
    const kept: string[] = [];
    const aside: string[] = [];
    for (const r of await o.runners()) {
      if (signal?.aborted) return 'it was stopped';
      const here = await filesUnder(r.dir);
      let held = keep.get(r.id);
      let onDrive = new Map((await filesUnder(join(base, r.id))).map(f => [f.rel.toLowerCase(), f.bytes]));
      let { copy, differ } = runnerToCopy(here, held, onDrive);
      // A file whose time changed but whose bytes did not (unpacked again): only its time is written down.
      const cur = new Map((held?.files ?? []).map(f => [f.rel.toLowerCase(), f]));
      const left: string[] = [];
      for (const rel of differ) {
        const f = here.find(x => x.rel === rel)!;
        const w = cur.get(rel.toLowerCase())!;
        if (f.bytes === w.bytes && (await hash(f.path).then(x => x.toLowerCase(), () => '')) === w.sha256) {
          cur.set(rel.toLowerCase(), { ...w, mtime: f.mtime });
          dirty = true;
        } else left.push(rel);
      }
      differ = left;
      if (differ.length && held && !!r.pin && held.pin !== r.pin) {
        // Another pinned build (or the list made before builds were written down): a new version. The old runner is set
        // aside whole, never written over, and this one copied in its place.
        const to = await asideName(base, r.id, held.at, new Set(keep.keys()));
        await rename(join(base, r.id), join(base, to));
        keep.set(to, { ...held, id: to });
        aside.push(`${r.id} (the old build is kept as ${to})`);
        held = undefined;
        cur.clear();
        dirty = true;
        onDrive = new Map();
        ({ copy, differ } = runnerToCopy(here, undefined, onDrive));
      }
      for (const rel of differ) {
        // The same build, a file here not the one backed up: the backup is kept unless it is no longer whole itself.
        const w = cur.get(rel.toLowerCase())!;
        const there = (await hash(join(base, r.id, ...rel.split('/'))).then(x => x.toLowerCase(), () => '')) === w.sha256;
        if (there) kept.push(r.id);
        else copy.push(rel);
      }
      const entry = (files: Map<string, RunnerFile>, changed: boolean): RunnerHeld => ({ id: r.id, shipped: r.shipped, at: changed || !held ? new Date().toISOString() : held.at, ...((r.pin ?? held?.pin) ? { pin: r.pin ?? held?.pin } : {}), files: [...files.values()] });
      // Times brought up to date, or its build written down: listed now (a runner new on the drive is listed as copied).
      if (held && (dirty || (!!r.pin && held.pin !== r.pin))) {
        keep.set(r.id, entry(cur, false));
        dirty = true;
      }
      for (const rel of copy) {
        const f = here.find(x => x.rel === rel)!;
        if (busy()) return `it waits: ${busy()}`;
        runnerJob.now = `${r.id}: ${f.rel.split('/').pop()}`;
        const dest = join(base, r.id, ...f.rel.split('/'));
        await mkdir(dirname(dest), { recursive: true });
        const c = await copyChecked({ rel: f.rel, path: f.path, bytes: f.bytes }, dest, s, freeOn, SPARE, signal);
        if (c.why) return `${r.id} was not backed up: ${c.why}`;
        cur.set(f.rel.toLowerCase(), { rel: f.rel, bytes: f.bytes, sha256: c.sha256.toLowerCase(), mtime: f.mtime });
        // Listed as soon as it is copied, so a run stopped part-way still lists what it did.
        keep.set(r.id, entry(cur, true));
        dirty = true;
        copied++;
        bytes += f.bytes;
        runnerJob.got = s.got;
      }
    }
    const n = await save();
    const counts = new Map<string, number>();
    for (const id of kept) counts.set(id, (counts.get(id) ?? 0) + 1);
    const keptWords = [...counts].map(([id, k]) => ` ${id}: ${k} file${k === 1 ? '' : 's'} ${k === 1 ? 'differs' : 'differ'} from ${k === 1 ? 'its' : 'their'} backup; the backup was kept.`).join('');
    const asideWords = aside.length ? ` A new build of ${aside.join(', ')}.` : '';
    return (copied
      ? `Runners backed up on ${name}: ${copied} file${copied === 1 ? '' : 's'} (${Math.max(1, Math.round(bytes / 2 ** 20))} MB) copied and checked; ${n} runner${n === 1 ? '' : 's'} there.`
      : `Runners on ${name} are up to date (${n} runner${n === 1 ? '' : 's'}).`) + asideWords + keptWords;
  } catch (e) {
    return `it stopped: ${((e as Error).message || String(e)).split('\n')[0].slice(0, 200)}`;
  } finally {
    // Stopped part-way (it waits, was stopped, or a copy failed): what was copied so far is listed.
    if (dirty && !written) await save().catch(notSaved('runner backup list', join(runnersDirOf(drive), RUNNERS_JSON)));
    runnerJob.running = false;
    runnerJob.at = Date.now();
    runnerJob.now = '';
  }
}

/** A drive's runners as the page shows them: how many, their size, and when last backed up. */
export async function runnersOn(drive: string): Promise<{ count: number; bytes: number; at: string } | null> {
  const l = await readRunnersList(drive);
  if (!l) return null;
  return { count: l.runners.length, bytes: l.runners.reduce((n, r) => n + r.files.reduce((m, f) => m + f.bytes, 0), 0), at: l.at };
}
