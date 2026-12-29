// Where models are kept (src/modelhome.ts): the folder downloads go to, chosen on any drive; the models on this PC by
// drive; and moving the models already here into the chosen folder, leaving a loaded one where it is.
import { randomBytes } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { totalmem } from 'node:os';
import { backingUp, lockWhy, lockedNow, lockedWhy } from '../backuphooks.ts';
import { runnerJob } from '../runnerbackup.ts';

/** A move waits while this PC's runners are copied to a backup drive: one disk job at a time (29 Dec 2026). */
const runnerCopyWhy = (): string => (runnerJob.running ? "This PC's runners are being copied to a backup drive now. Wait a few minutes for it to finish, then move the models." : '');
import { driveAdvice } from '../driveadvice.ts';
import { type DiskId, diskIds, diskWords, readMark, swapLine, volWords, writeMark } from '../diskid.ts';
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { modelParts, partPaths } from '../carry.ts';
import { type MoveFile, ModelsHome, SPARE, byDrive, clearMoveLeftovers, driveModelFolders, driveModelsDir, driveKinds, driveOf, drives, drivesKnown, filesToMove, forgetDrives, freeOn, heldByPart, idleMove, kindsKnown, modelFiles, moveFiles, moveModels, oneOnDisk, otherDriveHint, ssdTarget, wholeDrive, type MoveState } from '../modelhome.ts';
import { isNetworkPath, NETWORK_WHY, overlaps } from '../workspace.ts';
import { HOME, ROOT, type Routes, chatModels, json, modelsHome } from './core.ts';
import { foundFirst } from './disk.ts';
import { hfBusy, knownHashes } from './hf.ts';
import { images, loadShapes, runOn, runners } from './panes.ts';
import { drivesHere } from '../jobrun/storage.ts';
import { heldRefresh, seedingWhy } from '../torrentdirs.ts';

const loaded = (state: string | undefined) => state === 'connected' || state === 'loading';

/** Why nothing can be downloaded or moved in now: the chosen folder's drive is not there. '' when it is. */
export function noHomeWhy(home: ModelsHome = modelsHome): string {
  const gone = home.missing();
  return gone ? `Your models are kept in ${gone}, and that folder is not there now. Plug its drive in, or choose another folder (Models, Import models, Where models are kept), then try again.` : '';
}

/** The chosen folder put to use by everything that downloads, lists and lends models. */
function apply(): void {
  const dir = modelsHome.dir();
  chatModels.setOwn(join(dir, 'chat'));
  images.registry.dir = dir;
}

// A full drive names another drive that has room, and a missing models folder is said before a download starts.
images.registry.elsewhere = async need => otherDriveHint(need, modelsHome.dir(), await drives());
images.registry.noHome = () => noHomeWhy();
// This PC's drives and whether each is a hard disk or an SSD (the HDD mark on a model's row): asked now, as Windows is slow to say.
void driveKinds().catch(() => undefined);
void drives().catch(() => undefined);

/**
 * Each drive's own TOMLIN\models folder that holds models is read where it is, as a folder used before, when
 * models-home.txt does not name it: after TOMLIN is set up again on a new C: (that file was on the old one), or with a
 * drive brought from another PC. Not a folder connected as another program's. At the start and on Look again.
 */
export async function pickUpDriveFolders(): Promise<string[]> {
  // A test copy never takes this PC's real drives' models (src/installer.ts tells a test copy the same way).
  if (process.env.TOMLIN_DATA || process.env.NODE_TEST_CONTEXT || process.env.TOMLIN_TEST_START) return [];
  const letters = (await drives().catch(() => [])).map(d => d.drive);
  const outside = chatModels.namedAll().map(o => resolve(o).toLowerCase());
  const found = (await driveModelFolders(letters)).filter(d => !outside.includes(resolve(d).toLowerCase()));
  const added = modelsHome.adopt(found);
  if (added.length) {
    chatModels.forget();
    void loadShapes().catch(() => undefined);
  }
  return added;
}
void pickUpDriveFolders().catch(() => undefined);

/**
 * Every file a loaded model is using now (lower case, full paths): never moved. `listed` reads a folder's names; a route
 * gives it the names read already (inUseRead), so it does not wait on the disk.
 */
export function inUseNow(listed: (dir: string) => string[] = dir => readdirSync(dir)): Set<string> {
  const out = new Set<string>();
  const add = (p: string | null | undefined) => {
    if (p) out.add(resolve(p).toLowerCase());
  };
  for (const p of runners) {
    const v = p.view;
    if (!v.model || !loaded(v.state)) continue;
    const path = chatModels.path(v.model);
    if (path) {
      add(path);
      let names: string[] = [];
      try {
        names = listed(dirname(path));
      } catch {
        // its folder cannot be read: the file itself is still kept
      }
      // The parts of a model in parts, and a vision add-on beside it, stay with it.
      for (const n of modelParts(basename(path), names)) add(join(dirname(path), n));
      for (const n of names) if (/mmproj/i.test(n)) add(join(dirname(path), n));
    }
    const draft = runOn(p).draft;
    if (draft) add(chatModels.path(draft));
  }
  const iv = images.pane.view;
  if (iv.model && loaded(iv.state)) {
    const m = images.registry.get(iv.model);
    for (const f of m?.files ?? []) add(images.registry.filePath(m!, f));
  }
  return out;
}

/** inUseNow with the folders it reads read first, off the thread. */
const inUseRead = (): Promise<Set<string>> => foundFirst(listed => inUseNow(listed), dir => readdir(dir), [] as string[]);

const downloading =() => hfBusy() || images.registry.allDownloads().some(d => !d.done && !d.error);

let move: { state: MoveState; ac: AbortController; id: string } | null = null;
let moveN = 0;
/** A new move's own id: its start answer and every hello after it name it, so a report is never taken for another move's. */
const newMoveId = () => `m${Date.now().toString(36)}${++moveN}`;
/** The move between this PC's drives now or last (null: none since TOMLIN started), with its id: told in the hello, for Model storage. */
export const moveNow = (): (MoveState & { id: string }) | null => (move ? { ...move.state, id: move.id } : null);
/** A Move to SSD between its first check and its start (it reads the drives and tests the folder meanwhile). */
let ssdStarting = false;
const moving = () => move?.state.state === 'moving' || ssdStarting;
/**
 * At the start: the copies a move cut off by a crash left on the new drive are cleared (each file is still where it was,
 * as a move removes it only after all of its model is in place). Every move waits for this first.
 */
const cleared = clearMoveLeftovers([modelsHome.dir(), ...modelsHome.others()]).catch(() => [] as string[]);

/** Why a model in parts is not moved: a part of it is missing ('' when every part is there). Said before anything is copied. */
async function notWholeWhy(path: string, name: string): Promise<string> {
  const want = partPaths(path);
  if (want.length < 2) return '';
  const names = new Set((await readdir(dirname(path)).catch(() => [] as string[])).map(n => n.toLowerCase()));
  const missing = want.flatMap((p, k) => (names.has(basename(p).toLowerCase()) ? [] : [k + 1]));
  if (!missing.length) return '';
  return `${name} is not complete: part${missing.length === 1 ? '' : 's'} ${missing.join(', ')} of ${want.length} ${missing.length === 1 ? 'is' : 'are'} missing, so nothing was moved. Download it again, or delete it.`;
}

/** The models on this PC with the full path of each (a chat model in parts counts once, by its first part). */
function modelsHere(): { name: string; path: string; bytes: number }[] {
  const out: { name: string; path: string; bytes: number }[] = [];
  let ollamaAt: string | null | undefined;
  for (const m of chatModels.list()) {
    // Ollama keeps all its models in one place: looked up once.
    if (m.where === 'ollama' && ollamaAt === undefined) ollamaAt = chatModels.path(m.id);
    const path = m.where === 'ollama' ? ollamaAt : chatModels.path(m.id);
    if (path) out.push({ name: basename(m.file).replace(/\.gguf$/i, ''), path, bytes: m.bytes });
  }
  for (const m of images.registry.models) {
    if (m.kind !== 'image' || !images.registry.installed(m)) continue;
    out.push({ name: m.name, path: images.registry.filePath(m, m.files[0]), bytes: images.registry.bytes(m) });
  }
  return out;
}

/** What the page shows under "Where models are kept". */
/** data/models-drive.json: the disk under the models folder when it was marked (src/diskid.ts). */
const MARK = join(HOME.data, 'models-drive.json');

/**
 * The disk under the models folder, and the line said when it is not the disk marked for that folder ('' when it is).
 * The first time, and after another folder is chosen, the disk there now is marked: nothing is said then. Windows only.
 */
async function driveMark(dir: string, drive: string, mark = true): Promise<{ disk: DiskId | null; swapped: string }> {
  if (process.platform !== 'win32' || modelsHome.missing()) return { disk: null, swapped: '' };
  const now = (await diskIds().catch(() => ({} as Record<string, DiskId>)))[drive.toUpperCase()] ?? null;
  if (!now || (!now.serial && !now.part && !now.vol)) return { disk: now, swapped: '' };
  const was = await readMark(MARK);
  if (!was || was.dir.toLowerCase() !== dir.toLowerCase()) {
    if (mark) await writeMark(MARK, { dir, id: now, at: new Date().toISOString() }).catch(() => undefined);
    return { disk: now, swapped: '' };
  }
  return { disk: now, swapped: swapLine(was, now) };
}

async function view() {
  // The drives as last read, read again behind, as the Storage page does: the page asks often, and each reading
  // started a PowerShell (about a second). Look again, a folder chosen or a move done reads them afresh first.
  const all = await drivesHere();
  const dir = modelsHome.dir();
  const missing = modelsHome.missing();
  const waiting = filesToMove(modelsHome.movable(), undefined, dir);
  const free = missing ? null : await freeOn(dir).then(n => (Number.isFinite(n) ? n : null));
  const drive = driveOf(dir);
  const { disk, swapped } = await driveMark(dir, drive);
  return {
    dir,
    // The physical disk the models are on ("WDC WD40EFZZ-68CPAN0, hard disk on SATA, serial WD-…"), and the line said
    // when it is not the one it was (Model storage offers This is the right drive).
    disk: diskWords(disk),
    vol: volWords(disk),
    swapped,
    usual: modelsHome.usual,
    isUsual: modelsHome.chosen() === null,
    missing,
    free,
    drive,
    // Twice this PC's RAM free on the drive is suggested, less than its RAM warned about (src/driveadvice.ts); nothing is stopped.
    advice: missing ? '' : driveAdvice(totalmem(), free, drive, all.find(x => x.drive.toLowerCase() === drive.toLowerCase())?.total ?? null),
    // The models still in a folder used before, which Move brings into the chosen one.
    toMove: { files: waiting.length, bytes: waiting.reduce((n, f) => n + f.bytes, 0), from: modelsHome.movable().filter(d => filesToMove([d], undefined, dir).length) },
    byDrive: byDrive(modelsHere(), all),
    drives: all,
    move: move?.state ?? idleMove(),
  };
}

/**
 * Keep models in `dir` from now on (null or '': the usual folder again): downloads and copies from linked PCs go there,
 * the models already here stay where they are and are still used, until Move. Asked by this PC's page, and by a linked
 * admin PC for a headless node (src/jobrun/node.ts /worker/models-where, which sends only a drive letter: that drive's TOMLIN\models folder).
 */
// `ownMove`: asked by a move to another drive that holds the move lock itself (toDrive), so that lock is not a refusal.
export async function chooseModelsHome(want: unknown, ownMove = false): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!ownMove && moving()) return { status: 409, body: { error: 'Models are being moved now. Wait for that to finish, or stop it, then try again.' } };
  if (downloading()) return { status: 409, body: { error: 'A model is downloading now. Wait for it, or stop it, then choose the folder.' } };
  if (want === null || want === '') {
    modelsHome.set(null);
    apply();
    return { status: 200, body: { ...(await view()), said: `Models are kept in the usual folder again: ${modelsHome.usual}.` } };
  }
  const dir = String(want).trim().replace(/^"|"$/g, '');
  // A network folder: models are run from it, and another PC could change them there.
  if (isNetworkPath(dir)) return { status: 400, body: { error: `For the models, ${NETWORK_WHY}.` } };
  if (wholeDrive(dir)) return { status: 400, body: { error: `${dir} is a whole drive. Name a folder on it for the models (for example ${driveModelsDir(dir.replace(/[\\/]+$/, ''))}), then try again.` } };
  if (!isAbsolute(dir)) return { status: 400, body: { error: 'Type the whole path of the folder, starting with its drive (for example D:\\TOMLIN\\models).' } };
  // The app folder is replaced by an update, and the data folder is backed up whole: models go in neither.
  if (overlaps(dir, [ROOT, HOME.data, HOME.backups])) return { status: 400, body: { error: 'Models cannot be kept inside TOMLIN\'s own program, data or backups folder (or in a folder that holds one of them). Pick another folder.' } };
  // A backup drive's backups folder (src/backups.ts) is never read as models: a backup is not loaded from.
  if (/[\\/]TOMLIN[\\/]backups(?:[\\/]|$)/i.test(dir) || /[\\/]TOMLIN[\\/]?$/i.test(dir)) return { status: 400, body: { error: `${dir} is (or holds) a backup drive's backups folder. Pick another folder for the models, for example ${driveModelsDir(driveOf(dir))}.` } };
  if (chatModels.namedAll().some(o => resolve(o).toLowerCase() === resolve(dir).toLowerCase())) return { status: 400, body: { error: `${dir} is already connected as another program's models folder (Connect). Pick a folder of TOMLIN's own, for example ${driveModelsDir(driveOf(dir))}.` } };
  // Inside the chat/ (image/, ...) folder of a models folder read now: a Move from that one would walk into what it
  // moved and put each model a level deeper at every press (outside audit D02 / FL-04). Beside it or above it is fine.
  const held = heldByPart(dir, [modelsHome.dir(), ...modelsHome.others()]);
  if (held) return { status: 400, body: { error: `${dir} is inside the ${held.part} folder of ${held.root}, a models folder TOMLIN reads now, so each Move would put the models a folder deeper. Pick a folder outside it: one beside that models folder, or a folder above it (not the top of a drive), is fine.` } };
  forgetDrives();
  const on = (await drives()).find(d => d.drive === driveOf(dir));
  if (on && /^fat(32|16|12)?$/i.test(on.fs)) return { status: 400, body: { error: `${on.drive} is formatted as ${on.fs}, which cannot hold a file bigger than 4 GB, and most models are bigger. Use a drive formatted as exFAT or NTFS (a USB drive can be formatted again in File Explorer; that erases it).` } };
  try {
    await mkdir(dir, { recursive: true });
    await writeProbe(dir);
  } catch (e) {
    return { status: 400, body: { error: `TOMLIN cannot write in ${dir} (${((e as Error).message || '').split('\n')[0].slice(0, 160)}). Check the drive is plugged in and not read-only, then try again.` } };
  }
  modelsHome.set(dir);
  apply();
  const v = await view();
  return { status: 200, body: { ...v, said: `Models are kept in ${dir} from now on: new downloads and copies from linked PCs go there.${v.toMove.files ? ' The models already on this PC stay where they are and are still used; press Move to bring them here.' : ''}` } };
}

/**
 * Checks TOMLIN can write in a folder: a probe file under a new random name, made only if no file has that name ('wx'),
 * then removed. A fixed name deleted a file of that name already there (outside audit V1, 17 Dec 2026).
 */
async function writeProbe(dir: string): Promise<void> {
  const probe = join(dir, `.tomlin-write-test-${randomBytes(4).toString('hex')}.tmp`);
  await writeFile(probe, 'x', { flag: 'wx' });
  await rm(probe, { force: true });
}

/**
 * A linked admin PC picks one of this PC's drives for new models: its TOMLIN\models folder, or the usual folder when
 * the usual folder is on that drive. Only a drive letter crosses, so no other folder can be named from another PC.
 */
export async function chooseModelsDrive(drive: string, ownMove = false): Promise<{ status: number; body: Record<string, unknown> }> {
  const usual = driveOf(modelsHome.usual) === drive;
  return chooseModelsHome(usual ? null : driveModelsDir(drive), ownMove);
}

/** GET requests answered here, by path. */
export const modelHomeGet: Routes = {
  '/api/models/where': async ({ res }) => json(res, 200, await view()),
};

/** POST requests answered here, by path (the body is read already). */
export const modelHomePost: Routes = {
  // {dir}: keep models in that folder from now on (downloads go there; the models already here stay where they are
  // and are still used, until Move). {dir: null}: the usual folder again.
  '/api/models/where': async ({ res, b }) => {
    const a = await chooseModelsHome(b.dir);
    return json(res, a.status, a.body);
  },
  // Moves the models still in a folder used before into the chosen one. A loaded model is left where it is and named.
  '/api/models/move': async ({ res }) => {
    if (moving()) return json(res, 200, await view());
    if (downloading()) return json(res, 409, { error: 'A model is downloading now. Wait for it, or stop it, then move the models.' });
    if (runnerCopyWhy()) return json(res, 409, { error: runnerCopyWhy() });
    const gone = noHomeWhy();
    if (gone) return json(res, 400, { error: gone });
    const from = modelsHome.movable();
    const job = { state: idleMove(), ac: new AbortController(), id: newMoveId() };
    job.state.state = 'moving';
    job.state.to = modelsHome.dir();
    move = job;
    void (async () => {
      try {
        await cleared;
        // A backup on a backup drive (its list names it) stays where it is, as a loaded model does (the drives read first).
        await lockedNow([]);
        await moveModels(from, modelsHome.dir(), { state: job.state, signal: job.ac.signal, inUse: p => inUseNow().has(resolve(p).toLowerCase()) || !!lockedWhy([p]) });
      } catch (e) {
        job.state.state = 'failed';
        job.state.said = `The move stopped: ${((e as Error).message || String(e)).split('\n')[0].slice(0, 200)}. What was moved so far is in the new folder, and the rest is where it was.`;
      }
      // A folder used before that is empty now is not read again, nor one that is the new folder under another name (a
      // junction or link: Move leaves its files alone, outside audit M2, 17 Dec 2026). One that still holds links (Move
      // leaves them and what they lead to where they are) is still read, so the models there stay listed, and it is said.
      const links: string[] = [];
      for (const d of from) {
        const left: string[] = [];
        const files = filesToMove([d], left, job.state.to).length;
        links.push(...left);
        if (d !== modelsHome.usual && ((!files && !left.length) || (await oneOnDisk(d, job.state.to)))) modelsHome.forget(d);
      }
      if (links.length && job.state.state !== 'failed') job.state.said = `${job.state.said} ${links.length === 1 ? '1 link or junction' : `${links.length} links or junctions`} in the old folder (to another folder) ${links.length === 1 ? 'was' : 'were'} left where ${links.length === 1 ? 'it is' : 'they are'}, with what ${links.length === 1 ? 'it leads' : 'they lead'} to: ${links.slice(0, 3).join(', ')}${links.length > 3 ? '…' : ''}.`.trim();
      forgetDrives();
      chatModels.forget();
      void loadShapes().catch(() => undefined);
    })();
    return json(res, 200, await view());
  },
  // {id}: one chat model on a hard disk moved to an SSD of this PC (the PC window's "Move to SSD"), with the move above:
  // copied, checked by size, and only then removed. Into the chosen models folder when that is on an SSD with room;
  // else into TOMLIN\models on the SSD with the most room, which becomes where models are kept (the folder used
  // until now is still read). The page follows it in /api/models/where's `move`.
  '/api/models/to-ssd': async ({ res, b }) => {
    if (moving()) return json(res, 409, { error: 'Models are being moved now. Wait for that to finish, then try again.' });
    // Held from here until the move is set (or refused): a second click or tab meanwhile is told to wait, never started
    // beside it (two moves wrote the same copy).
    ssdStarting = true;
    try {
      return await toSsd(res, b);
    } finally {
      ssdStarting = false;
    }
  },
  // The Storage page's Look again: this PC's drives read afresh (a drive plugged in since), then the same view.
  '/api/storage/drives': async ({ res }) => {
    forgetDrives();
    await drives().catch(() => []);
    const added = await pickUpDriveFolders().catch(() => [] as string[]);
    return json(res, 200, { ...(await view()), ...(added.length ? { said: `Models found and now used where they are: ${added.join(', ')}.` } : {}) });
  },
  '/api/models/to-drive': async ({ res, b }) => {
    const r = await moveToDrive(b);
    return json(res, r.status, r.body);
  },
  // This is the right drive: the disk under the models folder now is marked as the one, and the line about it goes.
  '/api/models/drive-ok': async ({ res }) => {
    const dir = modelsHome.dir();
    const now = (await diskIds(true).catch(() => ({} as Record<string, DiskId>)))[driveOf(dir).toUpperCase()];
    if (!now) return json(res, 409, { error: 'Windows did not say which disk that drive is just now. Try again in a moment.' });
    await writeMark(MARK, { dir, id: now, at: new Date().toISOString() });
    return json(res, 200, { ...(await view()), said: `${driveOf(dir)} is marked as the drive your models are on: ${diskWords(now) || 'its disk'}.` });
  },
  '/api/models/move/stop': async ({ res }) => {
    if (moving()) move?.ac.abort();
    return json(res, 200, await view());
  },
};

/** Move to SSD after its first check (the route above holds the door while this runs). */
async function toSsd(res: Parameters<Routes[string]>[0]['res'], b: Record<string, unknown>) {
  {
    if (downloading()) return json(res, 409, { error: 'A model is downloading now. Wait for it, or stop it, then move this one.' });
    const id = typeof b.id === 'string' ? b.id : '';
    const m = chatModels.list().find(x => x.id === id);
    const path = m ? chatModels.path(id) : null;
    if (!m || !path) return json(res, 404, { error: 'That model is not on this PC any more.' });
    const name = basename(m.file).replace(/\.gguf$/i, '');
    if (m.where !== 'own') return json(res, 400, { error: `${name} is kept in another program's folder, so TOMLIN does not move it: that program would lose it. Move it in that program, or copy it into TOMLIN's models folder.` });
    const locked = lockWhy({ doing: 'move', model: { kind: 'chat', id, name }, backup: backingUp() }) || runnerCopyWhy();
    if (locked) return json(res, 409, { error: locked });
    await heldRefresh();
    if (seedingWhy(name, [path])) return json(res, 409, { error: seedingWhy(name, [path]) });
    if (await lockedNow([path])) return json(res, 409, { error: lockedWhy([path]) });
    if ((await inUseRead()).has(resolve(path).toLowerCase())) return json(res, 409, { error: `${name} is loaded now: press Drop in the top bar first, then Move to SSD.` });
    const notWhole = await notWholeWhy(path, name);
    if (notWhole) return json(res, 409, { error: notWhole });
    // Free space now, not as last read (an action waits for the whole reading, unlike the list).
    forgetDrives();
    await Promise.all([drives(), driveKinds()]);
    const t = ssdTarget(path, m.bytes, modelsHome.dir(), drivesKnown(), kindsKnown());
    if (!t) return json(res, 409, { error: kindsKnown()[driveOf(path)] === 'hdd' ? `No SSD of this PC has room for ${name} now (it needs its size and ${SPARE / 2 ** 30} GB to spare). Free up space on one, then try again.` : `${name} is not on a hard disk.` });
    if (t.newHome) {
      try {
        await mkdir(t.dir, { recursive: true });
        await writeProbe(t.dir);
      } catch (e) {
        return json(res, 400, { error: `TOMLIN cannot write in ${t.dir} (${((e as Error).message || '').split('\n')[0].slice(0, 160)}), so nothing was moved.` });
      }
      modelsHome.set(t.dir);
      apply();
    }
    return json(res, 200, await startOne(m, path, name, `Moving ${name} to ${t.drive} (an SSD). It stays where it is until the copy there is checked.${t.newHome ? ` Models are kept in ${t.dir} from now on: new downloads go there too, and the folder used until now is still read.` : ''}`));
  }
}

/**
 * Moves one chat model of this PC (all its parts) into the chosen models folder: every part copied and checked, then
 * all put in place, then removed (moveFiles). Its parts were found whole first (notWholeWhy).
 */
async function startOne(m: { file: string }, path: string, name: string, said: string, keep = false) {
  {
    // The model's files (all its parts), at the same place inside the new folder's chat/.
    const files = modelFiles(partPaths(path), ['chat', ...m.file.split('/').slice(0, -1)].join('/'));
    // Each file's SHA-256 from Hugging Face, when known: the copy is checked against it as well as against the bytes read.
    const sums = await knownHashes(name);
    return startFiles(files.map(f => ({ ...f, ...(sums[f.rel.split('/').pop()!.toLowerCase()] ? { sha256: sums[f.rel.split('/').pop()!.toLowerCase()] } : {}) })), name, said, keep);
  }
}

/**
 * Moves `files` into the chosen models folder behind (copied, checked, then removed), as the move between drives.
 * `keep`: a copy (Model storage's Copy): copied, checked and put in place, never removed from where they were.
 */
function startFiles(files: MoveFile[], name: string, said: string, keep = false) {
  {
    const job = { state: idleMove(), ac: new AbortController(), id: newMoveId() };
    job.state.state = 'moving';
    job.state.to = modelsHome.dir();
    move = job;
    void (async () => {
      try {
        await cleared;
        // One model: all of its files move, or none (a part that fails leaves every part where it was).
        await moveFiles(files, modelsHome.dir(), { whole: name, state: job.state, signal: job.ac.signal, inUse: p => inUseNow().has(resolve(p).toLowerCase()), keep });
      } catch (e) {
        job.state.state = 'failed';
        job.state.said = `The ${keep ? 'copy' : 'move'} stopped: ${((e as Error).message || String(e)).split('\n')[0].slice(0, 200)}. ${name} is still where it was.`;
      }
      forgetDrives();
      chatModels.forget();
      void loadShapes().catch(() => undefined);
    })();
    return { move: job.state, said, moveId: job.id };
  }
}

/**
 * Model storage's Move of one chat model to another drive of this PC: that drive's TOMLIN\models becomes where models
 * are kept (the folder used until now is still read), then the model moves there as Move to SSD does.
 */
async function toDrive(b: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const wrap = (status: number, body: Record<string, unknown>) => ({ status, body });
  // Copy (Model storage's Copy between two drives of one PC): the same checks and copy, and the model stays where it was.
  const keep = b.keep === true;
  if (downloading()) return wrap(409, { error: `A model is downloading now. Wait for it, or stop it, then ${keep ? 'copy' : 'move'} this one.` });
  const id = typeof b.id === 'string' ? b.id : '';
  const drive = String(b.drive ?? '').toUpperCase();
  if (!/^[A-Z]:$/.test(drive)) return wrap(400, { error: 'Choose a drive first.' });
  if (b.kind === 'image' || b.kind === 'video') return pictureToDrive(id, drive, keep);
  const m = chatModels.list().find(x => x.id === id);
  const path = m ? chatModels.path(id) : null;
  if (!m || !path) return wrap(404, { error: 'That model is not on this PC any more.' });
  const name = basename(m.file).replace(/\.gguf$/i, '');
  if (m.where !== 'own' && !keep) return wrap(400, { error: `${name} is kept in another program's folder, so TOMLIN does not move it: that program would lose it.` });
  await heldRefresh();
  if (!keep && seedingWhy(name, [path])) return wrap(409, { error: seedingWhy(name, [path]) });
  if (!keep && (await lockedNow([path]))) return wrap(409, { error: lockedWhy([path]) });
  if (driveOf(path).toUpperCase() === drive) return wrap(400, { error: `${name} is on ${drive} already.` });
  if (!keep && (await inUseRead()).has(resolve(path).toLowerCase())) return wrap(409, { error: `${name} is loaded now: press Drop in the top bar first, then move it.` });
  const notWhole = await notWholeWhy(path, name);
  if (notWhole) return wrap(409, { error: notWhole });
  forgetDrives();
  const free = (await drives()).find(x => x.drive.toUpperCase() === drive)?.free ?? null;
  if (free !== null && free < m.bytes + SPARE) return wrap(409, { error: `${drive} has ${Math.floor(free / 2 ** 30)} GB free: ${name} needs ${Math.ceil(m.bytes / 2 ** 30)} GB and ${SPARE / 2 ** 30} GB to spare.` });
  if (driveOf(modelsHome.dir()).toUpperCase() !== drive) {
    // This move holds the lock (moveToDrive): choosing the folder is part of it, not a second move.
    const set = await chooseModelsDrive(drive, true);
    if (set.status !== 200) return set;
  }
  return wrap(200, await startOne(m, path, name, keep
    ? `Copying ${name} to ${drive}, checked once it is there. It stays where it is too. New models on this PC go to ${modelsHome.dir()} from now on.`
    : `Moving ${name} to ${drive}. It stays where it is until the copy there is checked. New models on this PC go to ${modelsHome.dir()} from now on.`, keep));
}

/** toDrive, one at a time (and not beside another move): for this PC's page and for a linked admin PC (Model storage). */
export async function moveToDrive(b: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  if (moving() || ssdStarting) return { status: 409, body: { error: 'Models are being moved now. Wait for that to finish, then try again.' } };
  const id = typeof b.id === 'string' ? b.id : '';
  const kind = b.kind === 'image' || b.kind === 'video' ? 'image' : 'chat';
  const locked = lockWhy({ doing: 'move', model: { kind, id, name: backingUp()?.name ?? id }, backup: backingUp() }) || runnerCopyWhy();
  if (locked) return { status: 409, body: { error: locked } };
  ssdStarting = true;
  try {
    return await toDrive(b);
  } finally {
    ssdStarting = false;
  }
}

/**
 * Model storage's Move of one picture (or video) model to another drive of this PC: each of its files not on that drive
 * yet goes to the same place in that drive's TOMLIN\models (image/, image/loras/, video/), copied, checked, then removed.
 * A file it shares with another model (a small decoder) moves too: the other model finds it in the new folder.
 */
async function pictureToDrive(id: string, drive: string, keep = false): Promise<{ status: number; body: Record<string, unknown> }> {
  const wrap = (status: number, body: Record<string, unknown>) => ({ status, body });
  const m = images.registry.get(id);
  if (!m || (m.kind !== 'image' && m.kind !== 'video') || !images.registry.installed(m)) return wrap(404, { error: 'That picture model is not on this PC any more.' });
  const name = m.name.replace(/\s*\(.*\)$/, '');
  if (!keep && images.pane.view.model === id && (images.pane.view.state === 'connected' || images.pane.view.state === 'loading')) return wrap(409, { error: `${name} is loaded now: press Drop in the top bar first, then move it.` });
  const dir = images.registry.dir;
  const files: MoveFile[] = m.files.map(f => ({ path: images.registry.filePath(m, f, false), rel: relative(dir, images.registry.ownPath(m, f)).split(String.fromCharCode(92)).join('/'), bytes: f.bytes, ...(f.sha256 ? { sha256: f.sha256 } : {}) }))
    .filter(f => driveOf(f.path).toUpperCase() !== drive);
  if (!files.length) return wrap(400, { error: `${name} is on ${drive} already.` });
  await heldRefresh();
  const seeding = keep ? '' : seedingWhy(name, files.map(f => f.path)) || (await lockedNow(files.map(f => f.path)));
  if (seeding) return wrap(409, { error: seeding });
  const need = files.reduce((n, f) => n + f.bytes, 0);
  forgetDrives();
  const free = (await drives()).find(x => x.drive.toUpperCase() === drive)?.free ?? null;
  if (free !== null && free < need + SPARE) return wrap(409, { error: `${drive} has ${Math.floor(free / 2 ** 30)} GB free: ${name} needs ${Math.ceil(need / 2 ** 30)} GB and ${SPARE / 2 ** 30} GB to spare.` });
  if (driveOf(modelsHome.dir()).toUpperCase() !== drive) {
    // This move holds the lock (moveToDrive): choosing the folder is part of it, not a second move.
    const set = await chooseModelsDrive(drive, true);
    if (set.status !== 200) return set;
  }
  return wrap(200, startFiles(files, name, keep
    ? `Copying ${name} to ${drive}, every file checked once it is there. It stays where it is too. New models on this PC go to ${modelsHome.dir()} from now on.`
    : `Moving ${name} to ${drive}. Every file stays where it is until all of its copies there are checked. New models on this PC go to ${modelsHome.dir()} from now on.`, keep));
}
