// Chat models from Hugging Face: search, sizes, the downloads list (one at a time, in order: src/dlqueue.ts); and models
// in another folder.
import { existsSync, readFileSync, renameSync } from 'node:fs';
import { plainFault } from '../plainfault.ts';
import { open, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { totalmem } from 'node:os';
import { FileClash, TEMPLATE_MOST, cursorPlaces, fetchChecked, gitBlobHash, hfFetch, hfHashes, hfUnreached, hfUrl, lookUpHf, searchHf, usualModel, writerOf, type GitFile, type HfLookup, type HfModel } from '../download.ts';
import { rangesOf } from '../dlranges.ts';
import { archsOf, hasVisionFlags, isMoe, ordered, pick } from '../hflist.ts';
import { noRunnerReads } from '../runnerarch.ts';
import { archsHere } from './runnerlatest.ts';
import { capsPass, cleanKinds, drafterPathFor, drafterSaveName, noteSaveName, templateSaveName, visionPathFor, visionSaveName } from '../capabilities.ts';
import { GB, HOME, type Routes, chatModels, hfList, hidden, json, modelsHome } from './core.ts';
import { folderOpener } from './places.ts';
import { folderPicker, fromThisPc } from '../folderpick.ts';
import { searchModels } from '../find.ts';
import { sameDir } from '../models.ts';
import { SPARE, driveOf, drives, freeOn, otherDriveHint } from '../modelhome.ts';
import { approvedHomes, noRoomWords, placeDownload, placedWhy, queuedByDrive } from '../autodrive.ts';
import { readData, updateData, writeAtomic } from '../atomic.ts';
import { createHash, randomBytes } from 'node:crypto';
import * as DQ from '../dlqueue.ts';
import { jobsHere } from '../drivejobs.ts';
import { isNetworkPath, NETWORK_WHY } from '../workspace.ts';
import { cardFit, fitsRoom } from '../calc.ts';
import { cardMem, chatCards, fit, images, loadShapes } from './panes.ts';

// ---- Chat models from Hugging Face (a node chooses and downloads its own; nobody else can) ----

/** A look-up's fault in plain words (a time limit ran out, or Hugging Face's own message). */
const hfSaid = (error: unknown) => ((error as Error).name === 'TimeoutError' ? 'Hugging Face took too long to answer. Check the internet connection, then try again.' : (error as Error).message);

// ---- The downloads list (src/dlqueue.ts), kept in data/download-queue.json ----

const QFILE = join(HOME.data, 'download-queue.json');
let dlList: DQ.DlItem[] | null = null;
/** The one running now, with its Stop and why it was stopped. */
let dlRun: { id: string; ac: AbortController; why: 'stop' | 'cancel' | null } | null = null;
/** Said once while the saved list cannot be read, so the log is not filled each time the list is asked for. */
let dlUnreadSaid = false;
/**
 * The saved downloads list as it is on disk: [] when there is none; null when it is there but cannot be read now (a
 * virus scanner holding it, a permission set wrong for a moment), so it is read again next time and never taken for an
 * empty list. A file that reads but is not a list (a power cut mid-write) is set aside beside itself, never written over.
 */
function readJsonOrSetAside(file: string): unknown[] | null {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    if (!dlUnreadSaid) console.error(`The downloads list could not be read (${(e as Error).message}): it is read again when it is next needed, and nothing is saved over it until then.`);
    dlUnreadSaid = true;
    return null;
  }
  try {
    const v = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    if (Array.isArray(v)) return v;
  } catch {
    // Damaged: set aside below.
  }
  const keptAs = `${file}.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  try {
    renameSync(file, keptAs);
    console.error(`The downloads list could not be read and was set aside as ${keptAs}.`);
  } catch (e) {
    console.error(`The downloads list could not be read, nor set aside (${(e as Error).message}): nothing is saved over it.`);
    return null;
  }
  return [];
}
function dlNow(): DQ.DlItem[] {
  if (!dlList) {
    const read = readJsonOrSetAside(QFILE);
    // Not readable now: shown as empty for this moment only; the next ask reads the file again.
    if (!read) return [];
    dlList = DQ.afterRestart(DQ.cleanList(read));
    dlUnreadSaid = false;
  }
  return dlList;
}
function dlSet(list: DQ.DlItem[]): void {
  // A change made from a list that was never read (the file could not be read yet, so it was shown empty) is refused:
  // saving it would lose what the file holds.
  if (!dlList) throw new Error('The downloads list could not be read just now, so nothing was changed. Try again in a moment.');
  dlList = DQ.trimmed(list);
  void writeAtomic(QFILE, JSON.stringify(dlList, null, 2)).catch(e => console.error(`The downloads list was not saved: ${(e as Error).message}`));
}
const dlItem = (id: string) => dlNow().find(x => x.id === id);

/** Gets being looked up (before they are in the list): each waits for the one before it (getHf). */
let hfStarting = 0;
let hfAdding: Promise<unknown> = Promise.resolve();
/** A chat model is downloading into the models folder now, or waits to (that folder is not changed meanwhile). */
export const hfBusy = () => hfStarting > 0 || dlNow().some(x => (x.state === 'running' || x.state === 'waiting') && x.to === 'models');
/**
 * The download the Models page follows, as it always had it: the one running into the models folder, else the last one
 * that ended there; with how many wait in the list.
 */
const hfView = () => {
  const mine = dlNow().filter(x => x.to === 'models');
  const j = mine.find(x => x.state === 'running') ?? DQ.shown(mine).find(x => x.state !== 'waiting' && x.state !== 'cancelled');
  const waiting = dlNow().filter(x => x.state === 'waiting').length;
  // The ones in line for the models folder: their Download buttons say Pending.
  const pending = mine.filter(x => x.state === 'waiting').map(x => ({ repo: x.repo, name: x.name }));
  if (!j) return waiting ? { repo: '', name: '', state: 'waiting', got: 0, bytes: 0, error: '', waiting, pending } : null;
  // Why it went to another models folder (the models folder's drive had no room), when it did.
  const said = (j as { placed?: string }).placed ?? (j as { said?: string }).said ?? '';
  return { id: j.id, repo: j.repo, name: j.name, state: j.state === 'running' ? 'downloading' : j.state, got: j.got, bytes: j.bytes, error: j.error, waiting, pending, ...(said ? { said } : {}), ...(j.clash ? { clash: j.clash } : {}) };
};
/** This PC's downloads list, as the downloads window shows it. */
export const dlLines = () => DQ.shown(dlNow());

/**
 * Whether a model file this size could run on this PC at all (not "now": other programs and loaded models come and go):
 * RAM less 2 GB for Windows, plus the graphics cards' own memory less 1 GB each. Used to mark sizes in the Models list.
 */
function fitsPc(bytes: number): 'ok' | 'tight' | 'no' {
  return fitsRoom(bytes, totalmem(), chatCards().map(g => g.total ?? 0));
}

/** A repo's files, read from Hugging Face once per half hour (a search asks for up to 30 at a time). */
const hfLooked = new Map<string, { at: number; got: Promise<HfLookup> }>();
export function lookCached(repo: string): Promise<HfLookup> {
  const hit = hfLooked.get(repo);
  if (hit && Date.now() - hit.at < 30 * 60_000) return hit.got;
  const got = lookUpHf(`https://huggingface.co/${repo}`);
  // One older than the half hour is never used again: it goes (each search kept up to 30 repos' file lists for good).
  for (const [k, v] of hfLooked) if (Date.now() - v.at >= 30 * 60_000) hfLooked.delete(k);
  hfLooked.set(repo, { at: Date.now(), got });
  got.catch(() => hfLooked.delete(repo));
  return got;
}

/** What the Models list shows for a repo before anything is pressed: each size with whether it fits, and the usual one. */
async function hfSizes(repo: string) {
  const l = await lookCached(repo);
  const cards = cardMem();
  const models = l.models.map(m => ({ name: m.name, bytes: m.bytes, have: m.files.every(f => chatModels.has(f.path)), fits: fitsPc(m.bytes), fit: fit(m.bytes, 'chat').level, card: cardFit(m.bytes, cards) }));
  const usual = usualModel(l.models);
  return { repo: l.repo, rev: l.rev, licence: l.licence, params: l.params, chat: l.chat, caps: l.caps, usual: usual?.name ?? null, models };
}

/** Runs `f` over `items`, at most `n` at a time. */
async function inTurns<T, R>(items: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await f(items[i]);
    }
  }));
  return out;
}

// ---- Where each downloaded chat model came from (data/model-sources.json), so the speed finder can find the same
// model's other files on Hugging Face (src/server/smaller.ts). Written when a download is whole. ----

/** `via`: 'torrent' for one fetched by qBittorrent (src/server/torrents.ts); none for a Hugging Face download. */
export interface ModelSource { repo: string; rev: string; bytes: number; at: string; via?: 'torrent'; files?: { path: string; sha256: string }[] }
const SOURCES = join(HOME.data, 'model-sources.json');
/** For reading only: {} when it is not there or cannot be read now (a damaged file is set aside, src/atomic.ts readData). */
export async function modelSources(): Promise<Record<string, ModelSource>> {
  return readData<Record<string, ModelSource>>(SOURCES, {}).catch(() => ({}));
}
/**
 * Adds one model's source in the file's own turn from a fresh read: two downloads ending at once both stay, and a read
 * fault (the file held past a wait, no access) saves nothing, where it once wrote this one entry over every model's (S1-42).
 */
export async function keepSource(name: string, s: ModelSource): Promise<void> {
  await updateData<Record<string, ModelSource>>(SOURCES, {}, now => ({ ...now, [name]: s }), 2);
}

/**
 * The SHA-256 of each file of a chat model as Hugging Face gives it, keyed by file name (lower case), for a move's check
 * (src/modelhome.ts copyCheckWhy). Written down when it was downloaded; for one downloaded before that, Hugging Face is
 * asked once at the revision it came from and the answer kept. Empty when not known (not from Hugging Face, or it could
 * not be reached): the move then checks the copy against the bytes read only.
 */
export async function knownHashes(name: string): Promise<Record<string, string>> {
  const sources = await modelSources();
  const key = name.replace(/-\d{5}-of-\d{5}$/i, '');
  const s = sources[name] ?? sources[key];
  if (!s) return {};
  let files = s.files;
  if (!files?.length && s.repo && s.rev) {
    try {
      files = await hfHashes(s.repo, s.rev);
      await keepSource(sources[name] ? name : key, { ...s, files });
    } catch {
      return {};
    }
  }
  const out: Record<string, string> = {};
  for (const f of files ?? []) if (/^[0-9a-f]{64}$/i.test(f.sha256)) out[f.path.split('/').pop()!.toLowerCase()] = f.sha256.toLowerCase();
  return out;
}

/** Where one of a download's files is written: the models folder, or the Model store folder on its drive. */
const dlTarget = (x: DQ.DlItem, f: Pick<DQ.DlFile, 'path' | 'as'>) => {
  const path = f.path;
  // Checked here as well as when looked up and read back: a file is never written outside its folder.
  if (!DQ.safeFilePath(path)) throw new Error(`Hugging Face named a file "${path.slice(0, 120)}", which would be written outside the models folder. Not downloaded.`);
  if (x.to === 'store') return join(DQ.storeRoot(x.drive, existsSync), path);
  // A vision add-on goes under the name of its model (DlFile.as), so the model finds it beside it.
  const name = f.as && DQ.safeSaveName(f.as) ? f.as : basename(path);
  // Placed in another models folder (the models folder's drive had no room): its chat folder, as the models folder keeps.
  return x.home ? join(x.home, 'chat', name) : chatModels.target(name);
};
/**
 * The vision add-on that comes with a model's download (its mmproj in the repo), or null: the repo has none for it, or
 * one is beside the model here already (one size downloaded before, or put there by hand), which is never written over.
 * To the models folder it is kept under its model's name (src/capabilities.ts visionSaveName); the Model store keeps the
 * repo's own path.
 */
function visionToGet(m: HfModel, to: DQ.DlTo, home: string): DQ.DlFile | null {
  const v = m.vision;
  if (!v || !m.files.length) return null;
  if (to === 'store') return { path: v.path, bytes: v.bytes, sha256: v.sha256 };
  const as = visionSaveName(m.files[0].path, v.path);
  if (!as || !DQ.safeSaveName(as)) return null;
  const modelAt = home ? join(home, 'chat', basename(m.files[0].path)) : chatModels.target(m.files[0].path);
  if (visionPathFor(modelAt)) return null;
  return { path: v.path, bytes: v.bytes, sha256: v.sha256, as };
}

/**
 * The MTP drafter that comes with a model's download (the repo's mtp-<model>.gguf: a guesser run beside it, faster
 * answers when the Auto test finds it helps), or null: the repo has none for it, one is beside the model here already
 * (another size of it brought it), or it is not small beside the model (over a quarter of its size: a drafter is a few
 * per cent). Kept under the model's name (src/capabilities.ts drafterSaveName); the Model store keeps the repo's path.
 */
function drafterToGet(m: HfModel, to: DQ.DlTo, home: string): DQ.DlFile | null {
  const d = m.drafter;
  if (!d || !m.files.length || d.bytes > m.bytes / 4) return null;
  if (to === 'store') return { path: d.path, bytes: d.bytes, sha256: d.sha256 };
  const as = drafterSaveName(m.files[0].path, d.path);
  if (!as || !DQ.safeSaveName(as)) return null;
  const modelAt = home ? join(home, 'chat', basename(m.files[0].path)) : chatModels.target(m.files[0].path);
  if (drafterPathFor(modelAt)) return null;
  return { path: d.path, bytes: d.bytes, sha256: d.sha256, as };
}

/**
 * The small files that come with a model's download: the repo's chat template for it, and its licence and README. Each
 * is left out when the repo has none, one is beside the model here already (never written over), or it could not be
 * fetched and checked: the model still downloads, and the reason is logged. Hugging Face keeps such a file in git and
 * lists only git's hash of it, not a SHA-256: so it is fetched here once and held against git's hash, and its SHA-256
 * then goes into the line, which checks it as every file is. To the models folder each is kept under its model's name
 * (src/capabilities.ts templateSaveName, noteSaveName); the Model store keeps the repo's own path.
 */
async function smallFilesToGet(repo: string, rev: string, m: HfModel, to: DQ.DlTo, home: string): Promise<DQ.DlFile[]> {
  if (!m.files.length) return [];
  const modelAt = home ? join(home, 'chat', basename(m.files[0].path)) : chatModels.target(m.files[0].path);
  const wanted: Array<{ f: GitFile; as: string | null; what: string; without: string }> = [
    ...(m.template ? [{ f: m.template, as: templateSaveName(m.files[0].path), what: 'chat template', without: ' The model uses the template inside its file.' }] : []),
    ...(m.licence ? [{ f: m.licence, as: noteSaveName(m.files[0].path, 'licence'), what: 'licence', without: '' }] : []),
    ...(m.readme ? [{ f: m.readme, as: noteSaveName(m.files[0].path, 'readme'), what: 'README', without: '' }] : []),
  ];
  const out: DQ.DlFile[] = [];
  for (const w of wanted) {
    if (to !== 'store' && (!w.as || !DQ.safeSaveName(w.as) || existsSync(join(dirname(modelAt), w.as)))) continue;
    try {
      const r = await hfFetch(hfUrl(repo, rev, w.f.path));
      if (!r.ok) throw new Error(`Hugging Face answered ${r.status}`);
      const b = Buffer.from(await r.arrayBuffer());
      if (b.length !== w.f.bytes || b.length > TEMPLATE_MOST) throw new Error(`it is ${b.length} bytes, not the ${w.f.bytes} listed`);
      if (gitBlobHash(b) !== w.f.oid) throw new Error('its bytes do not match the hash Hugging Face lists for it');
      out.push({ path: w.f.path, bytes: b.length, sha256: createHash('sha256').update(b).digest('hex'), ...(to !== 'store' && w.as ? { as: w.as } : {}) });
    } catch (e) {
      console.log(`${m.name}: its ${w.what} (${w.f.path}) was not added to the download: ${(e as Error).message}.${w.without}`);
    }
  }
  return out;
}

/** The folders this PC keeps models in that the owner chose (src/autodrive.ts), the models folder now first. */
const homesNow = () => approvedHomes(modelsHome.dir(), modelsHome.others(), modelsHome.usual);

/** Told when a chat model has downloaded whole into a models folder (its first file's name): set by src/server/backups.ts. */
export const downloadHooks: { done?: (m: { kind: 'chat'; file: string }) => void } = {};

/** Starts the next one waiting, when none runs; each one that ends starts the next. */
function dlPump(): void {
  const next = DQ.nextUp(dlNow());
  if (!next) return;
  const ac = new AbortController();
  const run = { id: next.id, ac, why: null as 'stop' | 'cancel' | null };
  dlRun = run;
  dlSet(dlNow().map(x => (x.id === next.id ? { ...x, state: 'running' as const, error: '', clash: undefined } : x)));
  void (async () => {
    const x = dlItem(next.id)!;
    let before = 0;
    let state: DQ.DlState = 'done';
    let error = '';
    let clash: DQ.DlClash | undefined;
    let at = '';
    try {
      // Placed in another models folder: it must still be one, and be there (never written into a folder no longer chosen).
      const placedNot = placedWhy(x, { home: modelsHome.dir(), others: modelsHome.others() });
      if (placedNot) throw new Error(placedNot);
      for (const f of x.files) {
        at = f.path;
        await fetchChecked(hfUrl(x.repo, x.rev, f.path), dlTarget(x, f), f.bytes, f.sha256, pr => { x.got = before + pr.got; }, ac.signal);
        before += f.bytes;
        x.got = before;
      }
      if (x.to === 'models') {
        await keepSource(x.name, { repo: x.repo, rev: x.rev, bytes: x.bytes, at: new Date().toISOString(), files: x.files.filter(f => !f.as).map(f => ({ path: f.path, sha256: f.sha256 })) }).catch(e => console.error(`Where ${x.name} came from was not written down: ${(e as Error).message}`));
        chatModels.forget();
        void loadShapes().catch(() => undefined);
      }
    } catch (e) {
      state = ac.signal.aborted ? (run.why === 'cancel' ? 'cancelled' : 'stopped') : 'failed';
      // In plain words: a dropped connection said only its one network word (DL-S12, 5 Dec 2026).
      error = ac.signal.aborted ? '' : plainFault(e);
      // A file of its name already there and not it: the facts stay on the line for Fix now.
      if (!ac.signal.aborted && e instanceof FileClash) {
        error = e.message;
        clash = { kind: e.kind, path: at, have: e.have, want: e.want };
      }
    }
    if (dlRun === run) dlRun = null;
    dlSet(dlNow().map(y => (y.id === x.id ? { ...y, state, error, got: x.got, ended: new Date().toISOString(), ...(clash ? { clash } : {}) } : y)));
    dlPump();
    // A chat model downloaded whole into a models folder: backed up by itself to a backup drive (src/server/backups.ts sets downloadHooks).
    if (state === 'done' && x.to === 'models') {
      // Its first part (a split model's -00001-of-), never a vision projector beside it.
      const ggufs = x.files.filter(f => !f.as && /\.gguf$/i.test(f.path) && !/mmproj/i.test(f.path));
      const file = (ggufs.find(f => /-00001-of-\d{5}\.gguf$/i.test(f.path)) ?? ggufs[0])?.path.split('/').pop() ?? '';
      if (file) {
        try {
          downloadHooks.done?.({ kind: 'chat', file });
        } catch {
          // a backup not started never fails the download
        }
      }
    }
  })();
}

/** Carries on with the list at start: the one that was running when TOMLIN stopped starts again from its .part. */
export function resumeDownloads(): void {
  dlPump();
}

/** Cancel: one waiting is taken out of the list; the one running is stopped and taken out (the next one starts). */
export function cancelDl(id: string): boolean {
  const c = DQ.cancelled(dlNow(), id, new Date().toISOString());
  if (!c.found) return false;
  if (c.stopRunning && dlRun?.id === id) {
    dlRun.why = 'cancel';
    dlRun.ac.abort();
  } else dlSet(c.list);
  return true;
}
/**
 * Downloads whose Remove is deleting their half-downloaded files this moment. Download again waits for it: a line put
 * back in line then was taken out of the list while it ran, so it could not be seen or cancelled, and the next one ran
 * beside it (outside audit D8, 17 Dec 2026).
 */
const dlRemoving = new Set<string>();
const REMOVING = 'That download is being removed just now, so it was not started. Download it again from Models once it has gone from the list.';
/** Download again: a stopped, failed or cancelled one goes back to the end of the line. False while it is being removed. */
export function againDl(id: string): boolean {
  if (dlRemoving.has(id)) return false;
  dlSet(DQ.again(dlNow(), id));
  dlPump();
  return true;
}
export function clearDl(): void {
  dlSet(DQ.cleared(dlNow()));
}
/**
 * Remove: a stopped, failed or cancelled download is taken out of the list and its half-downloaded files are deleted
 * (the .part and its range notes; never a whole model). Cancel keeps them so Download again can carry on; this is how
 * the person gets the room back without waiting for the old parts to be cleared away. It asks for no PIN: only a file
 * that is not yet a model goes, and it can be downloaded again.
 */
/** True when another program holds the file open (a loaded model): Windows then refuses to open it for writing. */
async function heldOpenHere(path: string): Promise<boolean> {
  try {
    await (await open(path, 'r+')).close();
    return false;
  } catch (e) {
    return ['EBUSY', 'EPERM', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '');
  }
}

/**
 * Fix now on a download that failed because a file of its name is already there and is not it (line.clash):
 * - 'look': both files, the one on this PC (its size and date, and the model it belongs to) and the one wanted;
 * - 'delete': that one file goes (never one that changed since, is open in a program, or belongs to a hidden model),
 *   and the download goes back in line, so it carries on from the parts it already has;
 * - 'keep': the download is taken out of the list and the file stays;
 * - 'show': the folder opens in File Explorer on this PC.
 */
export async function clashFix(id: string, act: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const x = dlItem(id);
  if (!x) return { status: 404, json: { error: 'That download is not in the list any more.' } };
  const c = x.clash;
  if (!c || x.state !== 'failed') return { status: 409, json: { error: 'That download has nothing to fix now: it did not stop on a file already there.' } };
  let file: string;
  try {
    file = dlTarget(x, x.files.find(f => f.path === c.path) ?? { path: c.path });
  } catch (e) {
    return { status: 400, json: { error: (e as Error).message } };
  }
  const now = await stat(file).catch(() => null);
  const part = c.path.split('/').pop() ?? c.path;
  // The model the file belongs to, as Models lists it (a later part of a split model is listed by its first part).
  const sp = /^(.*)-(\d{5})-of-(\d{5})\.gguf$/i.exec(part);
  const first = (sp ? `${sp[1]}-00001-of-${sp[3]}.gguf` : part).toLowerCase();
  const owner = chatModels.list().find(m => m.where === 'own' && (m.file.split('/').pop() ?? '').toLowerCase() === first);
  if (act === 'look') {
    return { status: 200, json: { name: x.name, kind: c.kind, file: part, folder: dirname(file), have: now ? { bytes: now.size, at: now.mtime.toISOString(), model: owner?.id ?? null } : null, want: { bytes: c.want, repo: x.repo } } };
  }
  if (act === 'show') {
    if (!(await folderOpener.open(dirname(file)))) return { status: 500, json: { error: `File Explorer could not be opened. The folder is ${dirname(file)}.` } };
    return { status: 200, json: { ok: true } };
  }
  if (act === 'keep') {
    const r = await removeDl(id);
    return r.status === 200 ? { status: 200, json: { ...r.json, said: `${part} is kept. ${x.name} is taken out of the downloads list.` } } : r;
  }
  if (act !== 'delete') return { status: 400, json: { error: 'Choose Delete mine and download, Keep mine or Show in folder.' } };
  if (!now) {
    againDl(id);
    return { status: 200, json: { lines: dlLines(), said: `${part} is not there any more, so ${x.name} is downloading again.` } };
  }
  if (now.size !== c.have) return { status: 409, json: { error: `${part} has changed since the download stopped (it is ${(now.size / GB).toFixed(2)} GB now). Nothing was deleted. Press Download again to look at it afresh.` } };
  if (owner && hidden.has(owner.id)) return { status: 409, json: { error: `${part} belongs to a hidden model, which keeps it from being deleted. Press Unhide on it under Models first.` } };
  if (await heldOpenHere(file)) return { status: 409, json: { error: `${part} is open in a program (a loaded model, or another app). Nothing was deleted. Free the model, then press Delete mine and download again.` } };
  try {
    await rm(file);
  } catch (e) {
    return { status: 500, json: { error: `${part} could not be deleted (${plainFault(e)}). Nothing else was changed.` } };
  }
  chatModels.forget();
  againDl(id);
  return { status: 200, json: { lines: dlLines(), said: `${part} was deleted. ${x.name} is downloading again.` } };
}

export async function removeDl(id: string): Promise<{ status: number; json: Record<string, unknown> }> {
  const r = DQ.removed(dlNow(), id);
  if (r.why === 'gone') return { status: 404, json: { error: 'That download is not in the list any more.' } };
  if (r.why === 'open') return { status: 409, json: { error: 'That download is running or waiting. Press Cancel first, then Remove.' } };
  if (r.why === 'done') return { status: 409, json: { error: 'That download finished: there is no half-downloaded file. To delete the model, use Models.' } };
  const x = r.item!;
  if (dlRemoving.has(id)) return { status: 409, json: { error: `${x.name} is being removed already.` } };
  dlRemoving.add(id);
  try {
    for (const f of r.files) {
      const dest = dlTarget(x, f);
      // Something writes it this moment (a copy from a linked PC, or a download still letting go of it): left alone.
      if (writerOf(dest)) return { status: 409, json: { error: `${x.name} is being written to just now. Try Remove again in a moment.` } };
      try {
        // Windows can hold a file for a moment after its download stopped: tried a few times.
        await rm(`${dest}.part`, { force: true, maxRetries: 5, retryDelay: 100 });
        await rm(rangesOf(dest), { force: true, maxRetries: 5, retryDelay: 100 });
      } catch (e) {
        return { status: 500, json: { error: `The half-downloaded file of ${x.name} could not be deleted (${plainFault(e)}). Close any program that has it open, then press Remove again.` } };
      }
    }
    // The list may have changed while the files went: the line is taken out of the list as it is now, unless it is
    // running or waiting again by then (it is then left in, where it can be seen and cancelled).
    if (DQ.removed(dlNow(), id).why === 'open') return { status: 409, json: { error: `${x.name} is downloading again, so it was left in the list. Press Cancel first, then Remove.` } };
    dlSet(dlNow().filter(y => y.id !== id));
    return { status: 200, json: { lines: dlLines() } };
  } finally {
    dlRemoving.delete(id);
  }
}

/**
 * Adds one chat model to this PC's downloads list (Download on the Models page, a linked main PC's Download to that PC,
 * or the Model store filled from the Network page). It starts at once when nothing else runs, else waits its turn.
 * Refused when it is in the list already, and when its drive has not got room for it and for the ones before it.
 * Adds run one at a time: one asked for while another is looked up (a second or two) waits for it and is then checked
 * against the list as it is, so the same model is never added twice and the room counts the one before it. It was
 * refused before ("A download is being added"), so a linked main PC sending several at once lost all but the first
 * (16 of 19 on 4 Dec 2026).
 */
export function getHf(repo: string, rev: string, name: string, place: { to?: DQ.DlTo; drive?: string; by?: string } = {}): Promise<{ status: number; json: unknown }> {
  hfStarting++;
  const turn = hfAdding.then(() => addHf(repo, rev, name, place)).finally(() => void hfStarting--);
  hfAdding = turn.catch(() => undefined);
  return turn;
}

async function addHf(repo: string, rev: string, name: string, place: { to?: DQ.DlTo; drive?: string; by?: string }): Promise<{ status: number; json: unknown }> {
  const to: DQ.DlTo = place.to === 'store' ? 'store' : 'models';
  const drive = to === 'store' ? String(place.drive ?? '').toUpperCase() : '';
  if (to === 'store' && !(jobsHere()[drive] ?? []).includes('store')) return { status: 400, json: { error: `Drive ${drive || '?'} is not part of Main model storage on this PC. Add it under Network Storage first.` } };
  const already = DQ.sameOpen(dlNow(), { repo, name, to, drive });
  if (already) return { status: 409, json: { error: `${name} is in the downloads list already (${DQ.dlWords(already)}).` } };
  try {
    const found = await lookUpHf(`https://huggingface.co/${repo}/tree/${rev}`);
    const m = found.models.find(x => x.name === name);
    if (!m) return { status: 404, json: { error: 'That model is not at that link any more. Look the link up again.' } };
    // The folder models are kept in is on a drive that is not there now (a USB drive unplugged): said, not tried.
    const gone = to === 'models' ? modelsHome.missing() : '';
    if (gone) return { status: 400, json: { error: `Your models are kept in ${gone}, and that folder is not there now. Plug its drive in, or choose another folder (Models, Import models, Where models are kept), then try again.` } };
    // Short of room: said, never made by deleting anything (backups on the drive stay: the person decides what goes).
    // To the models folder: when its drive has no room and another folder this PC keeps models in has, it goes there
    // whole (every part in one folder), and the words say where and why (src/autodrive.ts).
    let home = '';
    let placed = '';
    if (to === 'models' && m.files.length) {
      const homes = homesNow();
      if (homes.length > 1) {
        const p = await placeDownload({ name: m.name, need: m.bytes, homes, queued: queuedByDrive(dlNow(), modelsHome.dir()), freeBytes: freeOn });
        if ('rooms' in p) {
          const taken = new Set(homes.map(h => driveOf(h)));
          const elsewhere = otherDriveHint(m.bytes, modelsHome.dir(), (await drives().catch(() => [])).filter(x => !taken.has(x.drive)));
          return { status: 507, json: { error: `${noRoomWords(m.name, m.bytes, p.rooms)}${elsewhere}`, room: { name: m.name, bytes: m.bytes, free: p.rooms[0].free } } };
        }
        if (p.said) {
          home = p.dir;
          placed = p.said;
        }
      }
    }
    const free = to === 'store' ? await freeOn(`${drive}\\`) : home ? Infinity : m.files.length ? await freeOn(dirname(chatModels.target(m.files[0].path))) : Infinity;
    const before = DQ.stillToCome(dlNow(), to, drive);
    const files: DQ.DlFile[] = m.files.map(f => ({ path: f.path, bytes: f.bytes, sha256: f.sha256 }));
    const vision = visionToGet(m, to, home);
    if (vision) files.push(vision);
    const drafter = drafterToGet(m, to, home);
    if (drafter) files.push(drafter);
    files.push(...(await smallFilesToGet(found.repo, found.rev, m, to, home)));
    const bytes = files.reduce((t, f) => t + f.bytes, 0);
    // SPARE (2 GB) is left free on the drive after it, as every other writer keeps; the ones before it in line count.
    if (bytes + before + SPARE > free) {
      const ahead = before ? `, and the downloads before it in the list need ${(before / GB).toFixed(1)} GB of that` : '';
      return { status: 507, json: { error: `Not enough free disk space: ${m.name} needs ${(bytes / GB).toFixed(1)} GB${vision ? ' with its vision add-on' : ''}, and ${to === 'store' ? `drive ${drive}` : 'the drive'} has ${(free / GB).toFixed(1)} GB free${ahead}. Free some space (or delete a model you no longer use), then try again.${to === 'models' ? otherDriveHint(bytes, chatModels.own, await drives().catch(() => [])) : ''}`, room: { name: m.name, bytes, free } } };
    }
    const item: DQ.DlItem = { id: `d${Date.now().toString(36)}${randomBytes(3).toString('hex')}`, repo: found.repo, rev: found.rev, name: m.name, bytes, files, to, drive, ...(home ? { home, placed } : {}), state: 'waiting', got: 0, error: '', added: new Date().toISOString(), by: place.by || 'This PC' };
    if (placed) console.log(`Download of ${m.name}: ${placed}`);
    dlSet([...dlNow(), item]);
    dlPump();
    return { status: 200, json: { ...hfView(), id: item.id, place: DQ.placeOf(dlNow(), item.id), ...(placed ? { said: placed } : {}) } };
  } catch (error) {
    return { status: 400, json: { error: hfSaid(error) } };
  }
}

/**
 * A download asked for by a linked main PC (Download, To this PC, on its Models page): a chat model from Hugging Face
 * ({kind: 'chat', repo, rev, name}) or a picture model from TOMLIN's list ({kind: 'image', id}), downloaded here, by
 * this PC. /worker/fetch-start starts it, /worker/fetch-state says how far it is, /worker/fetch-stop stops it. No tick
 * is needed (since 2.0.56); the node's door refuses it while someone there is using that PC (src/jobrun/node.ts).
 */
export async function fetchHere(p: string, b: Record<string, unknown>, by = 'A linked PC'): Promise<{ status: number; json: Record<string, unknown> }> {
  // The downloads list, for the PC that shows every PC's list, with its Cancel, Download again, Remove and Clear.
  if (p === '/worker/dl-queue') return { status: 200, json: { lines: dlLines() } };
  if (p === '/worker/dl-cancel') return cancelDl(String(b.id ?? '')) ? { status: 200, json: { lines: dlLines() } } : { status: 404, json: { error: 'That download is not in the list there any more.' } };
  if (p === '/worker/dl-again') return againDl(String(b.id ?? '')) ? { status: 200, json: { lines: dlLines() } } : { status: 409, json: { error: REMOVING } };
  if (p === '/worker/dl-clear') return clearDl(), { status: 200, json: { lines: dlLines() } };
  if (p === '/worker/dl-remove') return removeDl(String(b.id ?? ''));
  const image = b.kind === 'image';
  const id = String(b.id ?? '');
  const repo = String(b.repo ?? '');
  const name = String(b.name ?? '');
  const to: DQ.DlTo = b.to === 'store' ? 'store' : 'models';
  const drive = to === 'store' ? String(b.drive ?? '').toUpperCase() : '';
  /** This model's line to this place: the one not finished, else the newest. */
  const mine = () => {
    const all = DQ.shown(dlNow()).filter(x => x.repo === repo && x.name === name && x.to === to && x.drive === drive);
    return all.find(x => x.state === 'running' || x.state === 'waiting') ?? all[0];
  };
  const state = (): Record<string, unknown> => {
    if (image) {
      const m = images.registry.get(id);
      if (m && images.registry.installed(m)) return { state: 'done', got: images.registry.bytes(m), bytes: images.registry.bytes(m) };
      const dl = images.registry.download(id);
      if (!dl) return { state: 'none' };
      return { state: dl.error ? (/^Stopped\./.test(dl.error) ? 'stopped' : 'failed') : dl.done ? 'done' : 'downloading', got: dl.got, bytes: dl.bytes, error: dl.error ?? '' };
    }
    const x = mine();
    if (!x) return { state: 'none' };
    // Said as it always was ('downloading', and 'stopped' for one taken out), with 'waiting' for one in line.
    const st = x.state === 'running' ? 'downloading' : x.state === 'cancelled' ? 'stopped' : x.state;
    return { state: st, got: x.got, bytes: x.bytes, error: x.error, id: x.id, place: DQ.placeOf(dlNow(), x.id), ...(x.said ? { said: x.said } : {}) };
  };
  if (p === '/worker/fetch-state') return { status: 200, json: state() };
  if (p === '/worker/fetch-stop') {
    if (image) images.registry.stop(id);
    else {
      const x = mine();
      if (x && (x.state === 'running' || x.state === 'waiting')) cancelDl(x.id);
    }
    return { status: 200, json: state() };
  }
  if (image) {
    try {
      await images.registry.start(id);
      return { status: 200, json: state() };
    } catch (error) {
      return { status: 400, json: { error: (error as Error).message } };
    }
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !name) return { status: 400, json: { error: 'that is not a Hugging Face model this PC can download.' } };
  const r = await getHf(repo, String(b.rev ?? 'main'), name, { to, drive, by });
  return { status: r.status, json: r.status === 200 ? state() : (r.json as Record<string, unknown>) };
}

// ---- Routes ----

/** A look for models on this PC is running (one at a time: it walks the drives). */
let finding = false;

/** GET requests answered here, by path. */
export const hfGet: Routes = {
  '/api/chatmodels/get': async ({ res }) => json(res, 200, hfView()),
  '/api/download-queue': async ({ res }) => json(res, 200, { lines: dlLines() }),
  '/api/hflist': async ({ res }) => json(res, 200, await hfList.status()),
};

/** POST requests answered here, by path (the body is read already). */
export const hfPost: Routes = {
  '/api/models/folder': async ({ res, b }) => {
    // Models stored outside TOMLIN, used where they are (chat models, and picture-model files by name and size); nothing
    // is copied or moved. {dir}: one more folder (added after the others); {remove: dir}: stop using that one;
    // {dir: null}: stop using them all. The answer has every folder (folders) as Model storage and Import models show them.
    const view = (extra: Record<string, unknown> = {}) => json(res, 200, { folders: chatModels.outside(), folder: chatModels.other(), ...extra });
    if (typeof b.remove === 'string' && b.remove.trim()) {
      chatModels.removeOther(b.remove.trim());
      return view();
    }
    if (b.dir === null || b.dir === '') {
      chatModels.setOthers([]);
      return view();
    }
    const dir = String(b.dir).trim().replace(/^"|"$/g, '');
    // A network folder: models are run from it, and another PC could change them there.
    if (isNetworkPath(dir)) return json(res, 400, { error: `For the models, ${NETWORK_WHY}.` });
    // A whole drive (D:\) would be walked file by file on every listing: a folder on it is asked for instead.
    if (/^[a-z]:[\\/]?$/i.test(dir) || /^[\\/]{2}[^\\/]+[\\/][^\\/]+[\\/]?$/.test(dir)) return json(res, 400, { error: `${dir} is a whole drive. Pick the folder on it that holds the models (for example D:\\Models), then try again.` });
    try {
      if (!(await stat(dir)).isDirectory()) throw new Error('not a folder');
    } catch {
      return json(res, 400, { error: `There is no folder at ${dir}. Copy its path from File Explorer's address bar, then try again.` });
    }
    if (sameDir(dir, chatModels.own)) return json(res, 400, { error: `${dir} is TOMLIN's own models folder: its models are listed already.` });
    const had = chatModels.namedAll().some(d => sameDir(d, dir));
    chatModels.addOther(dir);
    const chat = chatModels.outside().find(f => sameDir(f.dir, dir))?.chat ?? 0;
    return view({ chat, said: had ? `${dir} is connected already: ${chat} chat model${chat === 1 ? '' : 's'} there.` : `Using the models in ${dir} where they are: ${chat} chat model${chat === 1 ? '' : 's'} found there.` });
  },
  // Looks for folders of .gguf models on this PC (where LM Studio, Jan and GPT4All keep them, the Hugging Face cache, the
  // user folder's models and Downloads, then each drive for up to 40 s), leaving out TOMLIN's own folder and the ones
  // connected already, each named by where it came from (from). Ollama's models are listed on their own, with no folder
  // to connect: ollama says how many there are.
  '/api/models/find': async ({ res }) => {
    if (finding) return json(res, 409, { error: 'TOMLIN is looking already. Wait for it to finish.' });
    finding = true;
    try {
      const r = await searchModels(chatModels.own, 40);
      const connected = chatModels.namedAll();
      const found = r.folders
        .filter(f => !connected.some(d => sameDir(d, f.dir)) && !chatModels.copies().some(d => sameDir(d, f.dir)))
        .map(f => ({ dir: f.dir, from: f.from, models: f.models.length, bytes: f.models.reduce((n, m) => n + m.bytes, 0) }));
      const ollama = r.ollama ? { dir: r.ollama.dir, models: r.ollama.models.length, bytes: r.ollama.models.reduce((n, m) => n + m.bytes, 0) } : null;
      return json(res, 200, { found, timedOut: r.timedOut, ollama });
    } catch (e) {
      return json(res, 500, { error: `The look for models stopped (${plainFault(e)}).` });
    } finally {
      finding = false;
    }
  },
  // Select folder: Windows' folder picker on this PC's screen; the folder chosen, or cancelled. Only for a page on this PC.
  '/api/models/pick-folder': async ({ req, res }) => {
    if (!fromThisPc(req.socket.remoteAddress)) return json(res, 403, { error: 'Select folder opens a window on the PC TOMLIN runs on, so it works only on that PC. Type the folder path instead.' });
    try {
      const dir = await folderPicker.pick();
      return json(res, 200, dir ? { dir } : { cancelled: true });
    } catch (e) {
      return json(res, 500, { error: (e as Error).message });
    }
  },
  '/api/hflist/scan': async ({ res }) => {
    hfList.scan();
    return json(res, 200, await hfList.status());
  },
  '/api/hflist/stop': async ({ res }) => {
    hfList.stop();
    return json(res, 200, await hfList.status());
  },
  '/api/chatmodels/search': async ({ res, b }) => {
    // {q, terms, moe, caps, order, minB, maxB, minGB, maxGB, card, fitOn, cursor}: one page of GGUF chat models on Hugging Face matching the words
    // ("all": every one) and sizes, each with its file sizes read already (the list shows them before anything is
    // pressed). A repo with no model file TOMLIN can download (none at all, or behind a Hugging Face licence
    // page) is left out, and so is one that is not a chat model (no chat template and no chat task: video, music). Hugging Face is asked for up to 3 lots of 40 until 20 are kept, so the size filters do not
    // leave a page nearly empty; `next` is the cursor for the page after (null on the last).
    // With no list on this PC yet, Hugging Face's own search answers, and it takes one search at a time: ticked terms
    // (abliterated, uncensored) are either-or, so each term is its own search with the words, a share of each lot
    // from each, merged most downloaded first; the cursor is one place per search (false once that one has no more).
    const num = (v: unknown) => (Number(v) > 0 ? Number(v) : null);
    const minB = num(b.minB), maxB = num(b.maxB), minGB = num(b.minGB), maxGB = num(b.maxGB);
    const inGB = (bytes: number) => (!minGB || bytes >= minGB * GB) && (!maxGB || bytes <= maxGB * GB);
    // Fits my card ticked: only a size that sits wholly on this PC's graphics cards (an estimate, src/calc.ts cardFit).
    const card = b.card === true;
    // Fits (a drop-down on the page): 'here' = fits this PC; {ram, vram} = fits a linked PC with that memory (its last
    // report, which the page has); anything else = all sizes.
    const on = b.fitOn as { ram?: unknown; vram?: unknown } | string | undefined;
    const there = on && typeof on === 'object' && Number(on.ram) > 0 ? { ram: Number(on.ram), cards: Number(on.vram) > 0 ? [Number(on.vram)] : [] } : null;
    const fitsOn = (m: { bytes: number; fits: string }) => (on === 'here' ? m.fits !== 'no' : there ? fitsRoom(m.bytes, there.ram, there.cards) !== 'no' : true);
    const sizeOk = (m: { bytes: number; card: string | null; fits: string }) => inGB(m.bytes) && (!card || m.card === 'ok') && fitsOn(m);
    const q = String(b.q ?? '');
    const terms = [...new Set((Array.isArray(b.terms) ? b.terms : []).map(String))].filter(t => t === 'abliterated' || t === 'uncensored');
    // Mixture-of-experts ticked: mixtures of experts only (by name). Order: Size or A to Z on the page (most downloaded when not set).
    const moe = b.moe === true;
    // Reads pictures / Uses tools / General ticked: a repo passes when it is any one of them (read from its task, files and chat template).
    const kinds = cleanKinds(b.caps);
    const order = ['size-asc', 'size-desc', 'name-asc', 'name-desc'].includes(String(b.order)) ? String(b.order) : '';
    const list = await hfList.get();
    if (list) {
      // The file list (shipped, or this PC's own rescan): every match is known at once, so ticked terms are simply either-or.
      // Each page reads the sizes of the next matches until 20 fit (at most 60 read); `next` is where the next page
      // starts in the matches, `total` how many matched the words, ticks and the size in the name.
      // Only pictures ticked, and the list carries the pictures flag: the list itself narrows to them, so a page is not read from 60 other repos to find a few.
      const picked = ordered(pick(list.models, { q, terms, moe, minB, maxB, vision: kinds.length === 1 && kinds[0] === 'images' && hasVisionFlags(list.models) }), order);
      const inB = (n: number | null) => n == null || ((!minB || n >= minB * 0.95e9) && (!maxB || n <= maxB * 1.05e9));
      // Hugging Face turning this PC away for asking too often (429) ends the page at that model, so Next starts there
      // and nothing is skipped without a word.
      let at = Number.isInteger(b.cursor) && Number(b.cursor) >= 0 ? Number(b.cursor) : 0;
      const found: object[] = [];
      let limited = false;
      // Hugging Face not reached at all (no internet, or the site is down): the page stops at that model too, and says
      // so. Left unsaid, every size read failed quietly and the page answered "Nothing on Hugging Face matches".
      let unreached = '';
      for (let read = 0; at < picked.length && found.length < 20 && read < 60 && !limited; ) {
        const lot = picked.slice(at, at + Math.max(6, 20 - found.length));
        const sized = await inTurns(lot, 6, async ([repo, downloads, likes, params, , arch]) => {
          try {
            const s = await hfSizes(repo);
            return { ...s, repo, downloads, likes, gated: false, params: s.params ?? params, arch: arch ?? null, notYet: false };
          } catch (error) {
            if (hfUnreached(error)) unreached = (error as Error).message;
            return /\b429\b/.test((error as Error).message) || hfUnreached(error) ? 'limited' : null;
          }
        });
        const stop = sized.indexOf('limited');
        limited = stop >= 0;
        const kept = limited ? sized.slice(0, stop) : sized;
        for (const x of kept) if (x && x !== 'limited' && x.chat && inB(x.params) && x.models.some(sizeOk) && capsPass(x.caps, kinds)) found.push(x);
        at += kept.length;
        read += kept.length;
      }
      // A kind of model (its GGUF's architecture, from the list) that none of this PC's chat runners reads: the row says
      // "Not compatible yet: needs a newer llama.cpp". Not known (a list scanned before kinds were read): nothing is said.
      if (found.some(x => (x as { arch?: string | null }).arch)) {
        const reads = await archsHere(archsOf(list.models)).catch(() => []);
        for (const x of found as { arch?: string | null; notYet?: boolean }[]) x.notYet = noRunnerReads(x.arch ?? undefined, reads);
      }
      // Nothing read at all: said as a fault, so pressing Search asks again. Some read (looked up earlier): they show, with the fault under them.
      if (unreached && !found.length) return json(res, 502, { error: unreached });
      if (unreached) return json(res, 200, { found, next: at < picked.length ? at : null, total: picked.length, listAt: list.scannedAt, note: `${unreached} Next carries on from here.` });
      const note = limited ? 'Hugging Face is turning this PC away for asking too often just now (429), so this page stops here. Wait a minute, then press Next to carry on from here.' : '';
      return json(res, 200, { found, next: at < picked.length ? at : null, total: picked.length, listAt: list.scannedAt, note });
    }
    // No list on this PC yet: Hugging Face's own search, live.
    const searches = terms.length ? terms.map(t => `${/^all$/i.test(q.trim()) ? '' : q} ${t}`.trim()) : [q];
    let at = cursorPlaces(b.cursor, searches.length);
    try {
      const found: { repo: string; downloads: number }[] = [];
      const seen = new Set<string>();
      let lots = 0;
      do {
        const got = await Promise.all(searches.map((words, i) => (at[i] === false ? null : searchHf(words, { minB, maxB }, at[i] || null, Math.ceil(40 / searches.length)))));
        at = got.map(lot => lot?.next ?? false);
        lots++;
        const fits = got.flatMap(lot => lot?.found ?? []).filter(x => !seen.has(x.repo) && seen.add(x.repo) && !x.gated && (!moe || isMoe(x.repo)) && capsPass(x.caps, kinds) && (!x.params || ((!minB || x.params >= minB * 0.95e9) && (!maxB || x.params <= maxB * 1.05e9))));
        const sized = await inTurns(fits, 6, async x => {
          try {
            return { ...x, ...(await hfSizes(x.repo)) };
          } catch {
            return null;
          }
        });
        for (const x of sized) if (x && x.chat && x.models.some(sizeOk) && capsPass(x.caps, kinds)) found.push(x);
      } while (at.some(c => c !== false) && found.length < 20 && lots < 3);
      // Hugging Face's own search answers most downloaded first: Size and A to Z order each page as it comes.
      found.sort((x, y) => y.downloads - x.downloads);
      return json(res, 200, { found, next: at.some(c => c !== false) ? at : null, pageOrder: !!order });
    } catch (error) {
      return json(res, 502, { error: (error as Error).name === 'TimeoutError' ? 'Hugging Face took too long to answer. Check the internet connection, then search again.' : (error as Error).message });
    }
  },
  '/api/chatmodels/sizes': async ({ res, b }) => {
    // {repos}: the sizes of a few repos (the suggested list), read once per half hour.
    const repos = (Array.isArray(b.repos) ? b.repos : []).map(String).filter(r => /^[\w.-]+\/[\w.-]+$/.test(r)).slice(0, 20);
    const got = await inTurns(repos, 6, async repo => {
      try {
        return await hfSizes(repo);
      } catch (error) {
        return { repo, error: (error as Error).message };
      }
    });
    return json(res, 200, { sizes: got });
  },
  '/api/chatmodels/look': async ({ res, b }) => {
    try {
      const found = await lookUpHf(String(b.link ?? ''));
      return json(res, 200, { ...found, models: found.models.map(m => ({ ...m, have: m.files.every(f => chatModels.has(f.path)), fit: fit(m.bytes, 'chat').level })) });
    } catch (error) {
      return json(res, 400, { error: hfSaid(error) });
    }
  },
  '/api/chatmodels/get': async ({ res, b }) => {
    // {repo, rev, name}: downloads one model's files from that fixed revision, each checked against Hugging Face's SHA-256.
    const r = await getHf(String(b.repo ?? ''), String(b.rev ?? ''), String(b.name ?? ''));
    return json(res, r.status, r.json);
  },
  '/api/chatmodels/stop': async ({ res }) => {
    // Stop on the Models page: the one running into the models folder stops (Download again carries on); the next starts.
    const x = dlNow().find(y => y.state === 'running' && y.to === 'models');
    if (x && dlRun?.id === x.id) {
      dlRun.why = 'stop';
      dlRun.ac.abort();
    }
    return json(res, 200, hfView());
  },
  '/api/download-queue/cancel': async ({ res, b }) => (cancelDl(String(b.id ?? '')) ? json(res, 200, { lines: dlLines() }) : json(res, 404, { error: 'That download is not in the list any more.' })),
  '/api/download-queue/again': async ({ res, b }) => (againDl(String(b.id ?? '')) ? json(res, 200, { lines: dlLines() }) : json(res, 409, { error: REMOVING })),
  '/api/download-queue/clear': async ({ res }) => (clearDl(), json(res, 200, { lines: dlLines() })),
  '/api/download-queue/remove': async ({ res, b }) => { const r = await removeDl(String(b.id ?? '')); json(res, r.status, r.json); },
  // {id, act: look | delete | keep | show}: Fix now on a download stopped by a file of its name already there.
  '/api/download-queue/clash': async ({ res, b }) => { const r = await clashFix(String(b.id ?? ''), String(b.act ?? '')); json(res, r.status, r.json); },
};
