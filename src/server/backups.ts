// Backup drives on this PC (src/backups.ts): which drives are backup drives, what each holds, plugged in or last seen,
// this PC's models that can be backed up, and the backups themselves (one at a time, followed in GET /api/backups).
// Linked PCs (phase 3): their backup drives come in their hello (`backupDrives`); a backup to one is asked of that PC
// (the backup doors, src/jobrun/doors/backups.ts). A model is copied from the PC that holds it straight to the PC with
// the drive (pickSource): that PC's own copy, else this PC's (sent from here), else a linked PC's (pulled there over a
// direct link). Each copy is checked there: between PCs the range check of a model copy, then its SHA-256 against
// Hugging Face's when known.
// Phase 4: Auto backups (one switch and cap per drive, filled in order behind, on a timer and when a drive comes back),
// the backups marked on Model storage's map, Move anyway / Copy instead of a backup copy (`restore`), deleting a
// backup (`forget`), and the lock between a Move
// and a backup of the same model (src/backuphooks.ts).
// Backups are never deleted to make room for a model: a full drive is said, and the person decides what goes.
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { hostname } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { assignedTo } from '../assigned.ts';
import { hooks, lockWhy, lockedWhy, setBackingUp } from '../backuphooks.ts';
import { type AutoModel, asLastSeen, autoLeft, autoPlan, listBytes, backupDeleteText, backupMoveText, noBackupLine, onceKey, onlyCopyText } from '../backups.ts';
import { type BackupDrive, type BackupEntry, type DriveList, type BackupFile, type BackupModel, BackupStore, type HelloBackupDrive, backupModel, backupWire, backupsDirOf, backupsText, chatNameOf, countOnce, fitOf, groupQuants, clashWhy, helloEntry, keepList, linkedBackupWhy, occupiedWhy, listDamaged, listToWrite, listTurn, locate, mendList, mendsLists, dropFound, driveSig, foundOf, Refusals, stuckWhy, recordEntry, takenFilesOf, takenOf, useFiles, fileInUse, mergeModels, missingOn, modelOf, newDriveId, pickSource, readDriveList, readKeptLists, roomOf, safeRel, type SeenDrive, sourceText, volumeSerials, writeBackupsText, writeDriveList } from '../backups.ts';
import { insideOf, moveOldBackups, placeOn, sameDiskWhy, samePlaceKey, scanWords, type HistoryHow, historyFrom, historyLine, withHistory } from '../backups.ts';
import { type TouchedFile, dropSums, mapKeyOfBackup, mapKeyOfModel, renamedOf, touchedOn, withChanged } from '../backups.ts';
import { backupRunners, runnerJob, runnersHere, runnersOn } from '../runnerbackup.ts';
import { pinKey } from '../runtimes.ts';
import * as carry from '../carry.ts';
import { gbText } from '../bytes.ts';
import { missingParts, modelParts, partsWords } from '../carry.ts';
import { sideFilesFor } from '../capabilities.ts';
import { type MoveState, SPARE, copyChecked, driveOf, drives, drivesKnown, forgetDrives, freeOn, hashFile, idleMove, kindOfDrive, modelFiles } from '../modelhome.ts';
import { type DiskId, diskIds, diskIdsKnown } from '../diskid.ts';
import { quantOf } from '../quantfit.ts';
import { wireFor } from '../jobrun/copies.ts';
import { lastHello, remoteStatus } from '../jobrun/links.ts';
import { copyLink } from '../jobrun/peersync.ts';
import { d } from '../jobrun/shared.ts';
import { HOME, type Routes, VERSION, chatModels, json, lastUsed, modelsHome, runtimes } from './core.ts';
import { downloadHooks, knownHashes, modelSources } from './hf.ts';
import { images } from './panes.ts';
import { jobRoutes } from './jobs.ts';
import { chooseModelsDrive, moveNow, pickUpDriveFolders } from './modelhome.ts';
import { diskSumRange } from '../diskread.ts';
import { log, notSaved } from '../log.ts';
import { readData, updateData } from '../atomic.ts';
import { int, oneOf, text } from '../bodyfields.ts';

const store = new BackupStore(join(HOME.data, 'backup-drives.json'));
/** Backups refused for what is on a drive, passed over by Auto backups until the drive changes. */
const refusals = new Refusals();
const LISTS = join(HOME.data, 'backup-lists.json');
/** The last 100 backups made on this PC's drives (src/backups.ts HistoryLine). */
const HISTORY = join(HOME.data, 'backup-history.json');
/** This PC's own backups waiting (and the one running), so a restart (an update) carries on with them (29 Dec 2026). */
const QUEUE = join(HOME.data, 'backup-queue.json');
const pcName = (): string => {
  try {
    return String(jobRoutes.nodeView().name || '').trim() || hostname().slice(0, 40);
  } catch {
    return hostname().slice(0, 40);
  }
};

/** Drives whose old backups folder could not be moved, said once in the log each time TOMLIN runs. */
const oldSaid = new Set<string>();

/**
 * The volume serials as last read: asking Windows starts PowerShell (a second or more, ten under load), so a reading
 * up to 2 minutes old does unless a drive letter is new to it or `fresh` (Look again, a drive plugged in). One reading
 * at a time: callers meanwhile share it.
 */
let serialsKept: { at: number; serials: Record<string, string> } | null = null;
let serialsReading: Promise<Record<string, string>> | null = null;
async function serialsNow(letters: string[], fresh: boolean): Promise<Record<string, string>> {
  const k = serialsKept;
  if (!fresh && k && Date.now() - k.at < 120_000 && letters.every(l => l in k.serials)) return k.serials;
  return (serialsReading ??= volumeSerials().then(serials => {
    serialsKept = { at: Date.now(), serials };
    return serials;
  }, () => ({} as Record<string, string>)).finally(() => {
    serialsReading = null;
  }));
}

/** The drives plugged in now, each with its serial and the id in its backups.json. */
async function seenNow(fresh = false): Promise<{ seen: (SeenDrive & { diskModel: string })[]; all: Awaited<ReturnType<typeof drives>> }> {
  if (fresh) forgetDrives();
  // Asked beside the drives when none are kept (or fresh), else after them, once their letters are known.
  const first = fresh || !serialsKept ? serialsNow([], true) : null;
  const all = await drives().catch(() => []);
  const serials = await (first ?? serialsNow(all.map(x => x.drive), false));
  // Backups made before 2.4.3 (in TOMLIN\backups) go into the drive's models folder first, so its list is read there.
  for (const x of all) {
    const said = await moveOldBackups(x.drive).catch((e: Error) => `the backups made before 2.4.3 could not all be moved (${(e.message || '').split('\n')[0].slice(0, 160)})`);
    if (said && !oldSaid.has(x.drive)) {
      oldSaid.add(x.drive);
      log.warn('backups', `${x.drive}: ${said}.`);
    }
  }
  // Each drive's physical disk too (src/diskid.ts, as last read: never waits while a model loads).
  const disks = await diskIds().catch(() => ({} as Record<string, DiskId>));
  const seen = await Promise.all(all.map(async x => ({ drive: x.drive, serial: serials[x.drive] ?? '', id: (await readDriveList(x.drive))?.id ?? null, disk: disks[x.drive]?.serial ?? '', diskModel: disks[x.drive]?.model ?? '' })));
  return { seen, all };
}

/** Each kept drive with where it is now (its letter, or null): its letter and last seen brought up to date. */
async function placed(fresh = false) {
  const kept = await store.read();
  const { seen, all } = await seenNow(fresh);
  let changed = false;
  const now = new Date().toISOString();
  const out = kept.map(k => {
    const at = locate(k, seen);
    if (at) {
      const serial = seen.find(s => s.drive === at)?.serial ?? '';
      // A drive made before its disk was kept (before c342ce44): its disk is kept now, found by its id file.
      const s = seen.find(v => v.drive === at);
      // Only from the drive whose volume serial matches too: never a clone's disk, kept for good.
      if (!k.disk?.serial && s?.disk && s.id === k.id && !!k.serial && s.serial === k.serial) {
        k.disk = { model: s.diskModel, serial: s.disk };
        changed = true;
      }
      if (k.letter !== at || k.lastSeen.slice(0, 10) !== now.slice(0, 10) || (serial && k.serial !== serial)) changed = true;
      k.letter = at;
      k.lastSeen = now;
      if (serial) k.serial = serial;
    }
    return { k, at, drive: at ? all.find(x => x.drive === at) ?? null : null };
  });
  if (changed) await store.write(kept);
  return { out, all, seen };
}

/** One chat model of this PC with its files (all its parts), as a backup takes it. Null when it is not TOMLIN's own. */
async function chatModel(id: string, from?: string): Promise<BackupModel | string | null> {
  const m = chatModels.list().find(x => x.id === id);
  // `from`: another whole copy of it on this PC to back up from (one not on the backup drive's own disk).
  const path = m && m.where === 'own' ? from ?? chatModels.path(id) : null;
  if (!m || !path) return null;
  const names = await readdir(dirname(path)).catch(() => [] as string[]);
  const name = basename(m.file).replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/i, '');
  // A split model with a part missing is not backed up as part 1 alone: why is said instead.
  const missing = missingParts(basename(path), names);
  if (missing.length) return `it is missing ${partsWords(missing)} here, so it was not backed up: only a whole model can be. Download it again, or find its other parts`;
  // Its side files beside it (vision add-on, chat template, MTP drafter, licence, README) go with it, so a restore loads.
  const files = modelFiles([...modelParts(basename(path), names).map(n => join(dirname(path), n)), ...sideFilesFor(path)], ['chat', ...m.file.split('/').slice(0, -1)].join('/'));
  const sums = await knownHashes(basename(m.file).replace(/\.gguf$/i, '')).catch(() => ({} as Record<string, string>));
  const sources = await modelSources().catch(() => ({} as Awaited<ReturnType<typeof modelSources>>));
  const src = sources[basename(m.file).replace(/\.gguf$/i, '')] ?? sources[name];
  return { name, kind: 'chat', id, source: sourceText(src), files: files.map(f => ({ ...f, ...(sums[basename(f.path).toLowerCase()] ? { sha256: sums[basename(f.path).toLowerCase()] } : {}) })) };
}

/** One picture model of this PC with its files (the registry's SHA-256 for each). */
function pictureModel(id: string): BackupModel | null {
  const m = images.registry.get(id);
  if (!m || m.kind !== 'image' || !images.registry.installed(m)) return null;
  const dir = images.registry.dir;
  const repo = m.files.find(f => f.repo)?.repo;
  return {
    name: m.name.replace(/\s*\(.*\)$/, ''),
    kind: 'image',
    id,
    source: sourceText(repo ? { repo, rev: m.files.find(f => f.repo)?.rev } : undefined),
    files: m.files.map(f => ({ path: images.registry.filePath(m, f, false), rel: relative(dir, images.registry.ownPath(m, f)).split(String.fromCharCode(92)).join('/'), bytes: f.bytes, ...(f.sha256 ? { sha256: f.sha256 } : {}) })),
  };
}

/** This PC's models that can be backed up: name, quant, model it is a quant of, size, and the hires that use it. */
function modelsHere() {
  let hires: Parameters<typeof assignedTo>[0] = [];
  try {
    hires = d.staff.list();
  } catch {
    // staff not ready yet: no names
  }
  const staffOn = (id: string) => {
    try {
      return assignedTo(hires, id).map(a => a.name);
    } catch {
      return [];
    }
  };
  const chat = chatModels.list().filter(m => m.where === 'own').map(m => {
    const name = basename(m.file).replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/i, '');
    return { kind: 'chat' as const, id: m.id, name, quant: quantOf(name), bytes: m.bytes, staff: staffOn(m.id), usedAt: lastUsed.get(m.id) };
  });
  const pics = images.registry.models.filter(m => m.kind === 'image' && images.registry.installed(m)).map(m => ({ kind: 'image' as const, id: m.id, name: m.name.replace(/\s*\(.*\)$/, ''), quant: m.quant || '', bytes: images.registry.bytes(m), staff: [] as string[], usedAt: lastUsed.get(m.id) }));
  return [...chat, ...pics];
}

/** Where one of this PC's models can be got again, in words (as a backup's line says it). */
function sourceHere(m: { kind: 'chat' | 'image'; id: string; name: string }, sources: Awaited<ReturnType<typeof modelSources>>): string {
  if (m.kind === 'image') return pictureModel(m.id)?.source ?? sourceText(undefined);
  const file = chatModels.list().find(x => x.id === m.id)?.file ?? m.name;
  return sourceText(sources[basename(file).replace(/\.gguf$/i, '')] ?? sources[m.name]);
}

/**
 * Every file a backup drive plugged in here lists (its place, samePlaceKey) and that drive's name: locked, so it can be
 * copied but not deleted or moved off (src/backuphooks.ts lockedWhy). Brought up to date whenever the drives are read.
 */
let locks = new Map<string, string>();
/** `gen`: listsGen when the lists it is made from began to be read. */
function setLocks(list: { plugged: boolean; letter: string; name: string; list: BackupEntry[] }[], gen: number): void {
  // A read begun before a later one that has set the locks already is older news: not kept.
  if (gen < locksGen) return;
  const next = new Map<string, string>();
  for (const x of list) {
    if (!x.plugged) continue;
    for (const e of x.list) for (const f of e.files ?? []) next.set(samePlaceKey(join(backupsDirOf(x.letter), ...f.rel.split('/'))), `${x.name} (${x.letter})`);
  }
  locks = next;
  locksAt = Date.now();
  locksGen = gen;
}
let locksAt = 0;
let locksReading: Promise<void> | null = null;
/** Counts this PC's own changes to a drive's list (listsChanged); locksGen: the count the locks were read at. */
let listsGen = 0;
let locksGen = 0;
/** This PC changed a drive's list (a backup recorded, deleted, renamed, mended): the next delete or move reads again. */
function listsChanged(): void {
  listsGen++;
}
// A delete or a move checks the drives as they are now: read again when the last read is over 15 s old, or older than
// this PC's last change to a list (lockedNow).
hooks.freshLocks = async () => {
  if (locksGen === listsGen && Date.now() - locksAt < 15_000) return;
  const want = listsGen;
  locksReading ??= drivesView().then(() => undefined, () => undefined).finally(() => { locksReading = null; });
  await locksReading;
  // That read began before this PC's last change to a list: read once more.
  if (locksGen < want) await drivesView().catch(() => undefined);
};
hooks.lockedBy = paths => {
  for (const p of paths) {
    const n = locks.get(samePlaceKey(p));
    if (n) return n;
  }
  return '';
};

/** Every whole copy of one of this PC's own models here (each copy's first file), the one TOMLIN loads first. */
function copiesHere(kind: 'chat' | 'image', id: string): string[] {
  if (kind === 'image') return pathsHere(kind, id).slice(0, 1);
  const p = chatModels.path(id);
  return [...new Set([...(p ? [p] : []), ...chatModels.copiesOf(id)])];
}

/**
 * The copy of one of this PC's models a backup to drive `letter` is made from, and where it is against that drive: one
 * in its models folder already ('in', listed in place) first, else one on another disk (''), else one elsewhere on the
 * drive's own disk ('disk', skipped). Null when the model is not here.
 */
function placeFor(kind: 'chat' | 'image', id: string, letter: string, serials: Record<string, string>): { path: string; where: '' | 'in' | 'disk' } | null {
  const all = copiesHere(kind, id).map(path => ({ path, where: placeOn(path, letter, serials) }));
  return all.find(c => c.where === 'in') ?? all.find(c => c.where === '') ?? all[0] ?? null;
}

/** Where one of this PC's own models is (its files' full paths), or [] when it is not here. */
function pathsHere(kind: 'chat' | 'image', id: string): string[] {
  if (kind === 'image') return pictureModel(id)?.files.map(f => f.path) ?? [];
  const p = chatModels.path(id);
  return p ? [p] : [];
}

/** The places (rel, lower case) of this PC's own models inside drive `at`'s models folder: ordinary models, never "found". */
function ownRelsIn(at: string): Set<string> {
  const dir = backupsDirOf(at);
  const out = new Set<string>();
  const add = (p: string) => {
    if (insideOf(dir, p)) out.add(relative(dir, p).split(String.fromCharCode(92)).join('/').toLowerCase());
  };
  for (const m of chatModels.list().filter(x => x.where === 'own')) {
    const p = chatModels.path(m.id);
    for (const c of [...(p ? [p] : []), ...chatModels.copiesOf(m.id)]) {
      add(c);
      // A split model's other parts sit beside its first.
      for (const n of carry.partPaths(basename(c))) add(join(dirname(c), n));
    }
  }
  for (const m of images.registry.models) if (m.kind === 'image' && images.registry.installed(m)) for (const f of pictureModel(m.id)?.files ?? []) add(f.path);
  return out;
}

/** Each drive letter's disk serial ('' when Windows did not say), as last read: never waits on Windows. */
async function diskSerials(): Promise<Record<string, string>> {
  const ids = await diskIds().catch(() => ({} as Record<string, DiskId>));
  return Object.fromEntries(Object.entries(ids).map(([l, v]) => [l, v.serial ?? '']));
}

// ---- Files on a backup drive written to since their backup was made: hashed once each, in the background ----

/** By file (its place, size and time): 'ok' (its SHA-256 matches), 'bad' (it does not) or 'checking'. */
const sumChecks = new Map<string, 'ok' | 'bad' | 'checking'>();
const sumQueue: { key: string; path: string; sha: string }[] = [];
let sumRunning = false;
const sumKey = (t: TouchedFile) => `${samePlaceKey(t.path)}|${t.bytes}|${t.mtime}`;

/** Whether the background hashing waits now: a model backup, a move or a runner copy runs. */
const sumsWait = (): boolean => job.running || job.queue.length > 0 || !!movingNow() || runnerJob.running;

/**
 * Hashes what waits, one file at a time (a hard disk read twice at once is slower for both), and never while another
 * disk job runs here: it waits for that, then goes on.
 */
async function runSums(): Promise<void> {
  if (sumRunning) return;
  sumRunning = true;
  try {
    for (let j = sumQueue.shift(); j; j = sumQueue.shift()) {
      while (sumsWait()) await new Promise(r => setTimeout(r, 5000));
      // Dropped meanwhile (no longer listed, or written to again): not read.
      if (!sumChecks.has(j.key)) continue;
      const got = await hashFile(j.path).then(x => x.toLowerCase(), () => '');
      if (!sumChecks.has(j.key)) continue;
      // Not read (held, or gone meanwhile): forgotten, so the next look tries again.
      if (!got) sumChecks.delete(j.key);
      else sumChecks.set(j.key, got === j.sha ? 'ok' : 'bad');
      helloAt = 0;
    }
  } finally {
    sumRunning = false;
  }
}

/**
 * The touched files on a drive (touchedOn), read once a look: those whose SHA-256 no longer matches (`bad`) and those
 * being hashed (`checking`); each one not yet checked is put in the queue. What is remembered of the drive's other files
 * (no longer listed, or written to again since) is dropped, so the map holds only what is on the drives now.
 */
async function touchedNow(at: string, l: DriveList): Promise<{ bad: TouchedFile[]; checking: { name: string; file: string }[] }> {
  const bad: TouchedFile[] = [];
  const checking: { name: string; file: string }[] = [];
  const now = new Set<string>();
  for (const t of await touchedOn(at, l)) {
    const key = sumKey(t);
    now.add(key);
    if (!sumChecks.has(key)) {
      sumChecks.set(key, 'checking');
      sumQueue.push({ key, path: t.path, sha: t.sha256 });
      void runSums();
    }
    const s = sumChecks.get(key)!;
    if (s === 'bad') bad.push(t);
    if (s === 'checking') checking.push({ name: t.name, file: t.file });
  }
  dropSums(sumChecks, sumQueue, backupsDirOf(at), now);
  return { bad, checking };
}

/** What the last runner backup on each drive said, by drive id (each drive's window shows its own: runRunners). */
const runnersSaid = new Map<string, string>();

/** This PC's backup drives as the page shows them (plugged in or as last seen), with what each holds. */
async function drivesView(fresh = false) {
  const gen = listsGen;
  const { out, all } = await placed(fresh);
  const keptLists = await readKeptLists(LISTS);
  // Each drive read side by side: a slow hard disk does not hold up a fast one.
  const drivesOut = await Promise.all(out.map(o => driveRow(o, keptLists)));
  setLocks(drivesOut, gen);
  // A drive with Auto on that has come back (or was just switched on): a round soon.
  const plugged = new Set(drivesOut.filter(x => x.plugged && x.auto).map(x => `here|${x.id}`));
  autoPlugged('here', plugged);
  return { drivesOut, out, all };
}

/** One of this PC's backup drives as the page shows it, read now (its list, and its files checked by size). */
async function driveRow({ k, at, drive }: Awaited<ReturnType<typeof placed>>['out'][number], keptLists: Awaited<ReturnType<typeof readKeptLists>>) {
  const l = at ? await readDriveList(at) : null;
  const foundHere = foundOf(l ?? (at ? null : keptLists[k.id] ? { id: k.id, name: k.name, list: [], other: keptLists[k.id].other } : null));
  // Kept only from a list read whole (a damaged one reads as none), with the lines this TOMLIN cannot read.
  if (l && drive) await keepList(LISTS, k.id, { list: l.list, ...(l.other ? { other: l.other } : {}), total: drive.total, free: drive.free }).catch(() => undefined);
  // Not plugged in: what it held when last seen.
  const was = at ? undefined : keptLists[k.id];
  const list = l?.list ?? was?.list ?? [];
  const touched = at && l ? await touchedNow(at, l) : { bad: [], checking: [] };
  return {
    id: k.id,
    name: k.name,
    serial: k.serial,
    // The disk it was made on, and its kind now (NVMe SSD, SSD, hard disk) while plugged in.
    disk: k.disk ?? null,
    kind: at ? kindOfDrive(at) ?? null : null,
    letter: k.letter,
    plugged: !!at,
    lastSeen: k.lastSeen,
    auto: k.auto,
    cap: k.cap,
    // New downloads backed up to it by themselves (on unless turned off).
    downloads: k.downloads !== false,
    // This PC's runners kept on it too (on unless turned off), and what it holds of them.
    runners: k.runners !== false,
    runnersHeld: at ? await runnersOn(at) : null,
    // What the last runner backup to this drive said ('' for none since TOMLIN started).
    runnersSaid: runnersSaid.get(k.id) ?? '',
    total: drive?.total ?? was?.total ?? null,
    free: drive?.free ?? was?.free ?? null,
    room: drive ? roomOf(drive.free) : null,
    // used: the backup room taken (copied models and found files; one listed in place was there before it was a
    // backup); held: every listed model whole, in place or copied, as the drive card shows it.
    ...listBytes(list, foundHere),
    count: list.length,
    list,
    // Files its list names that are not there whole now (checked by size when it is read), and those written to since
    // the backup was made whose SHA-256 no longer matches (`changed`, hashed once in the background: sumCheck).
    missing: at && l ? withChanged(await missingOn(at, l), touched.bad) : [],
    // Files written to since the backup was made, being hashed now.
    checking: touched.checking,
    said: at ? '' : `not plugged in, last seen ${k.lastSeen.slice(0, 10) || 'never'}`,
    // Its list there but not read: the page offers "Mend the list".
    damaged: !!at && !l && (await listDamaged(at)),
    found: foundHere,
  };
}

/**
 * GET /api/backups?drive=<id>: one of this PC's backup drives read now, for the page to fill in its row while the
 * others are still being read. Null when no such drive is kept here. The locks and Auto backups follow the whole view.
 */
async function oneDriveView(id: string) {
  const { out } = await placed();
  const o = out.find(x => x.k.id === id);
  return o ? driveRow(o, await readKeptLists(LISTS)) : null;
}

/**
 * This PC's backup drives at once (GET /api/backups?quick=1), with nothing on them read and Windows not asked: each as
 * last read, with its letter's size and free space as Windows last said, marked `reading` (src/backups.ts asLastSeen).
 */
async function quickDrives() {
  const [kept, keptLists] = await Promise.all([store.read(), readKeptLists(LISTS).catch(() => ({} as Awaited<ReturnType<typeof readKeptLists>>))]);
  const known = drivesKnown();
  return kept.map(k => {
    const now = known.find(x => x.drive === k.letter) ?? null;
    const row = asLastSeen(k, keptLists[k.id], now, known.length > 0);
    return { ...row, kind: row.plugged ? kindOfDrive(k.letter) ?? null : null, runnersSaid: runnersSaid.get(k.id) ?? '' };
  });
}

// ---- This PC's backup drives in its hello (for a linked admin PC) ----

let helloAt = 0;
let helloDrivesNow: HelloBackupDrive[] = [];
let helloReading: Promise<void> | null = null;

/** The copy now or last, for the drive it goes to (absent: none since this PC started, or another drive's). */
function copyFor(driveId: string): HelloBackupDrive['copy'] | undefined {
  const waiting = job.queue.filter(q => q.driveId === driveId && !q.to).map(q => q.name);
  const mine = job.now ? job.now.driveId === driveId && !job.now.to : job.state.state !== 'idle' && job.lastDrive === driveId;
  if (!mine && !waiting.length) return undefined;
  const s = job.state;
  return { state: mine ? s.state : 'idle', now: mine ? s.now : '', got: mine ? s.got : 0, bytes: mine ? s.bytes : 0, waiting, said: mine ? s.said : '' };
}

async function readHello(): Promise<void> {
  const { drivesOut } = await drivesView();
  helloDrivesNow = drivesOut.map(x => ({
    id: x.id, name: x.name, serial: x.serial, ...(x.disk ? { disk: x.disk } : {}), letter: x.letter, plugged: x.plugged, lastSeen: x.lastSeen, total: x.total, free: x.free,
    auto: x.auto, cap: x.cap, list: x.list.map(helloEntry), missing: x.missing, ...(x.damaged ? { damaged: true } : {}), ...(x.found.length ? { found: x.found } : {}), ...(copyFor(x.id) ? { copy: copyFor(x.id) } : {}),
  }));
  helloAt = Date.now();
}

/**
 * This PC's backup drives for its hello: as last read (at most 30 s old; read again behind while copying, as the
 * progress moves), never held up for long (the hello has 3 s, and asking Windows for serials takes about one).
 */
export async function helloDrives(): Promise<HelloBackupDrive[]> {
  const stale = Date.now() - helloAt > (job.running ? 2000 : 30_000);
  if (stale && !helloReading) helloReading = readHello().catch(() => undefined).finally(() => { helloReading = null; });
  if (!helloAt && helloReading) await helloReading;
  // The progress of the copy running, always as it is now.
  return helloDrivesNow.map(x => {
    const { copy: _was, ...rest } = x;
    const c = copyFor(x.id);
    return c ? { ...rest, copy: c } : rest;
  });
}

/** Read again now (after a change asked by a linked PC): the answer carries it, so that PC's page shows it at once. */
async function helloFresh(): Promise<HelloBackupDrive[]> {
  helloAt = 0;
  await readHello().catch(() => undefined);
  return helloDrives();
}

// ---- Linked PCs' backup drives (their hello), and every PC's models ----

/** A linked PC's drives as its last answer to a change said them (newer than its last hello), for a minute. */
const linkedFresh = new Map<string, { at: number; drives: HelloBackupDrive[] }>();

/** The linked PCs (not those this PC is a guest on), each with its backup drives, its other drives, and why not when backups cannot be made there. */
async function linkedView() {
  const status = await remoteStatus({ known: true }).catch(() => [] as Awaited<ReturnType<typeof remoteStatus>>);
  const labels = (await d.store.settings()).remotes;
  const out = status.filter(r => r.role !== 'guest').map(r => {
    const h = lastHello(r.id);
    const ok = r.ok === true;
    const fresh = linkedFresh.get(r.id);
    const said = h?.backupDrives;
    const drives = fresh && Date.now() - fresh.at < 60_000 ? fresh.drives : said ?? [];
    const why = linkedBackupWhy({ name: labels.find(x => x.id === r.id)?.name ?? r.name, ok, can: h?.can, backupDrives: said, allow: h?.allow });
    const letters = new Set(drives.filter(x => x.plugged).map(x => x.letter));
    // An older TOMLIN there answers "Mend the list" with 400: the page does not offer it on its drives.
    const mends = mendsLists(h?.version);
    return {
      id: r.id,
      name: r.name,
      ok,
      why,
      drives: drives.map(x => ({ ...x, room: x.plugged && x.free !== null ? roomOf(x.free) : null, ...listBytes(x.list, x.found ?? []), count: x.list.length, said: x.plugged ? '' : `not plugged in, last seen ${x.lastSeen.slice(0, 10) || 'never'}`, pc: r.id, mend: mends })),
      // Its kind and disk as its hello says them (an older TOMLIN there sends neither).
      canAdd: (h?.drives ?? []).filter(x => !letters.has(x.drive)).map(x => ({ drive: x.drive, label: x.label, total: x.total, free: x.free, room: roomOf(x.free), kind: (x as { kind?: string }).kind ?? null, disk: (x as { disk?: DiskId }).disk ?? null })),
      // A USB node runs from its stick: the PC's own drives are not open to it (src/carry.ts).
      usb: h?.usb === true,
      models: (h?.models ?? []).filter(m => (m.kind === 'chat' && /\.gguf$/i.test(m.id) && !m.id.startsWith('ollama:')) || m.kind === 'image').map(m => ({ kind: m.kind, id: m.id, name: m.kind === 'chat' ? chatNameOf(m.id) : m.name.replace(/\s*\(.*\)$/, ''), bytes: m.bytes ?? 0, staff: (m.assigned ?? []).map(a => a.name), usedAt: typeof (m as { usedAt?: unknown }).usedAt === 'number' ? (m as { usedAt: number }).usedAt : null })),
      allow: h?.allow ?? null,
    };
  });
  autoPlugged('linked', new Set(out.filter(p => !p.why).flatMap(p => p.drives.filter(x => x.plugged && x.auto).map(x => `${p.id}|${x.id}`))));
  return out;
}

/** Why a backup cannot be copied from linked PC `pc` now ('' when it can): it answers and lets its models be copied. */
function copyFromWhy(linked: Awaited<ReturnType<typeof linkedView>>, pc: string): string {
  const p = linked.find(x => x.id === pc);
  if (!p) return 'not linked';
  if (!p.ok) return `"${p.name}" is not answering now`;
  if (p.allow && p.allow.pull === false) return `"${p.name}" does not let other PCs copy its models (its owner ticks "Sharing of models" there)`;
  return '';
}

/** Every PC's models as one list (the same file on several PCs once), each with where it is and the hires on it. */
async function allModels(linked: Awaited<ReturnType<typeof linkedView>>) {
  const here = modelsHere();
  const sources = await modelSources().catch(() => ({} as Awaited<ReturnType<typeof modelSources>>));
  const merged = mergeModels([{ pc: 'here', models: here }, ...linked.map(p => ({ pc: p.id, models: p.models }))]);
  return merged.map(m => {
    const mine = m.copies.find(c => c.pc === 'here');
    const h = mine ? here.find(x => x.kind === m.kind && x.id === mine.id) : undefined;
    const staff = [...new Set([...(h?.staff ?? []), ...linked.flatMap(p => p.models.filter(x => m.copies.some(c => c.pc === p.id && c.id === x.id && x.kind === m.kind)).flatMap(x => x.staff))])];
    const first = m.copies[0];
    const used = [h?.usedAt ?? null, ...linked.flatMap(p => p.models.filter(x => m.copies.some(c => c.pc === p.id && c.id === x.id && x.kind === m.kind)).map(x => x.usedAt))].filter((x): x is number => typeof x === 'number');
    return {
      kind: m.kind,
      // This PC's id when it has a copy (as before), else "remote:<pc>:<id>".
      id: mine ? mine.id : `remote:${first.pc}:${first.id}`,
      name: m.name,
      quant: h?.quant ?? quantOf(m.name),
      bytes: m.bytes,
      staff,
      source: mine ? sourceHere({ kind: m.kind, id: mine.id, name: m.name }, sources) : `not known here (on "${linked.find(p => p.id === first.pc)?.name ?? 'a linked PC'}")`,
      copies: m.copies,
      usedAt: used.length ? Math.max(...used) : null,
    };
  });
}

/**
 * What GET /api/backups answers. `quick`: answered at once for the page to draw (?quick=1): this PC's backup drives as
 * last read (`reading` on each; the page asks for each with ?drive=<id>), its drives and disks as Windows last said
 * them, the linked PCs from their last hellos. Nothing on a drive is read and no PowerShell is started for it.
 */
async function view(fresh = false, quick = false) {
  const [{ drivesOut, all, out }, ids] = quick
    ? await quickDrives().then(q => [{ drivesOut: q, all: drivesKnown(), out: q.filter(x => x.plugged).map(x => ({ at: x.letter })) }, diskIdsKnown()] as const)
    : await Promise.all([drivesView(fresh), diskIds(fresh).catch(() => ({} as Record<string, DiskId>))]);
  const linked = await linkedView();
  const models = await allModels(linked);
  return {
    pc: pcName(),
    ...(quick ? { quick: true } : {}),
    drives: drivesOut,
    // This PC's drives that can be made backup drives (not FAT: a model is bigger than 4 GB).
    // Each with its kind (NVMe SSD, SSD, hard disk) and the physical disk under it (src/diskid.ts), so the right one is picked.
    canAdd: all.filter(x => !/^fat(32|16|12)?$/i.test(x.fs) && !out.some(o => o.at === x.drive)).map(x => ({ drive: x.drive, label: x.label, fs: x.fs, total: x.total, free: x.free, room: roomOf(x.free), removable: x.removable, kind: kindOfDrive(x.drive) ?? null, disk: ids[x.drive] ?? null })),
    // Linked PCs: their backup drives (from their hello), their drives, and why not when an older TOMLIN or off.
    linked: linked.map(({ models: _m, allow: _a, ...p }) => p),
    models,
    groups: groupQuants(models).map(g => ({ model: g.model, quants: g.quants.map(q => q.name) })),
    // The one running: its drive (`drive`) and, when it is sent to a linked PC's drive, that PC (`pc`).
    // The runner backup: whether one runs, the file it is on, and what the last one said.
    runners: { running: runnerJob.running, now: runnerJob.now, said: runnerJob.said, at: runnerJob.at, drive: runnerJob.drive },
    copy: { ...job.state, drive: job.now?.driveId ?? '', pc: job.now?.to ?? '', queue: job.queue.map(q => ({ drive: q.driveId, name: q.name, pc: q.to ?? '' })) },
    // Auto backups: what the last round could not fit, as one line that opens the list (none while no drive has Auto on).
    auto: autoView([...drivesOut, ...linked.flatMap(p => p.drives)].some(x => x.auto)),
    // The last 100 backups made on this PC's drives, newest first: the page shows them 10 at a time.
    history: historyFrom(await readData<unknown[]>(HISTORY, []).catch(() => [])),
  };
}

// ---- The copy queue: one backup at a time ----

/**
 * One backup waiting: model `id` of kind `kind` to backup drive `driveId`. With `from`, the drive is this PC's and the
 * model is copied from a linked PC: `link` (this PC pulls it over its link) or `peer` (this PC is a linked PC itself,
 * and pulls it straight from a PC its host introduced). With `to`, the drive is on linked PC `to` and the model is this
 * PC's: sent there. `sums`: Hugging Face's SHA-256 by file name, when known.
 */
interface Waiting {
  driveId: string;
  kind: 'chat' | 'image';
  id: string;
  name: string;
  bytes?: number;
  from?: { how: 'link'; pc: string; name: string } | { how: 'peer'; pc: string; name: string; wire: () => carry.Wire | string };
  to?: string;
  sums?: Record<string, string>;
  source?: string;
  /** A backup copied out of drive `driveId` (named `name`) into the models folder on drive `to` of this PC; `move`: the backup goes. */
  restore?: { to: string; move: boolean };
  /** Put on the queue by Auto backups. */
  auto?: boolean;
  /** How it was started, for the history (src/backups.ts HistoryLine). */
  how?: HistoryHow;
  /** What the drive it goes to is now (its list and the files at the model's places): a refusal holds while it stays so. */
  check?: () => Promise<string>;
}
const job: { state: MoveState; queue: Waiting[]; ac: AbortController | null; running: boolean; now: Waiting | null; lastDrive: string; done: { name: string; drive: string; why: string }[] } = { state: idleMove(), queue: [], ac: null, running: false, now: null, lastDrive: '', done: [] };

/** One waiting backup as kept in data/backup-queue.json: this PC's own model to this PC's drive only (no pull, send or restore). */
interface KeptWaiting { driveId: string; kind: 'chat' | 'image'; id: string; name: string; bytes?: number; how?: HistoryHow; auto?: boolean }
const keptOfWaiting = (w: Waiting): KeptWaiting | null =>
  w.from || w.to || w.restore ? null : { driveId: w.driveId, kind: w.kind, id: w.id, name: w.name, ...(w.bytes ? { bytes: w.bytes } : {}), ...(w.how ? { how: w.how } : {}), ...(w.auto ? { auto: true } : {}) };

/** Writes what waits now (the one running first), so a restart picks it up; never throws (a failed write is logged). */
function keepQueue(): void {
  const running = job.now && job.state.state === 'moving' ? [job.now] : [];
  const kept = [...running, ...job.queue].map(keptOfWaiting).filter((x): x is KeptWaiting => !!x);
  void updateData<KeptWaiting[]>(QUEUE, [], () => kept).catch(notSaved('backup queue', QUEUE));
}

/** After a restart: the backups that were waiting (or running) go back on the queue, for drives still known here. */
async function resumeQueue(): Promise<void> {
  const was = await readData<unknown[]>(QUEUE, []).catch(() => [] as unknown[]);
  const known = new Set((await store.read().catch(() => [] as BackupDrive[])).map(k => k.id));
  const back = (Array.isArray(was) ? was : []).filter((x): x is KeptWaiting => !!x && typeof x === 'object' && typeof (x as KeptWaiting).driveId === 'string' && typeof (x as KeptWaiting).id === 'string' && ((x as KeptWaiting).kind === 'chat' || (x as KeptWaiting).kind === 'image') && known.has((x as KeptWaiting).driveId));
  const add = back.filter(x => !job.queue.some(q => q.driveId === x.driveId && q.kind === x.kind && q.id === x.id) && !(job.now?.driveId === x.driveId && job.now.kind === x.kind && job.now.id === x.id));
  if (!add.length) return;
  job.queue.push(...add.map(x => ({ driveId: x.driveId, kind: x.kind, id: x.id, name: String(x.name ?? x.id), ...(x.bytes ? { bytes: x.bytes } : {}), ...(x.how ? { how: x.how } : {}), ...(x.auto ? { auto: true } : {}) })));
  log.info('backup', `${add.length} backup${add.length === 1 ? '' : 's'} that waited before TOMLIN started again carry on.`);
  keepQueue();
  void pump();
}

async function pump(): Promise<void> {
  if (job.running) return;
  job.running = true;
  try {
    while (job.queue.length) {
      // A runner copy running: it stops between files once it sees this queue (runnersBusy), so it is waited for here,
      // never run beside it (one disk job at a time).
      while (runnerJob.running) await new Promise(r => setTimeout(r, 1000));
      if (!job.queue.length) break;
      const w = job.queue.shift()!;
      job.ac = new AbortController();
      job.now = w;
      job.state.state = 'moving';
      keepQueue();
      job.lastDrive = w.to ? '' : w.driveId;
      const s = job.state;
      Object.assign(s, { state: 'moving', to: '', got: 0, bytes: 0, moved: 0, now: w.name, skipped: [], said: '' });
      const why = await (w.restore ? restoreOne(w, s, job.ac.signal) : w.to ? pushOne(w, s, job.ac.signal) : w.from ? heldPull(w, s, job.ac.signal) : backupOne(w, s, job.ac.signal)).catch(e => `it stopped: ${((e as Error).message || String(e)).split('\n')[0].slice(0, 200)}`).finally(() => setBackingUp(null));
      // A refusal trying again cannot help is remembered until the drive changes (Auto passes it over); one done is forgotten.
      if (!w.restore && why && stuckWhy(why) && w.check) await refusals.remember(w.driveId, w, why, w.check);
      else if (!w.restore && !why) refusals.forget(w.driveId, w);
      if (why) s.skipped.push({ name: w.name, why });
      else s.moved = 1;
      job.done = [...job.done.slice(-19), { name: w.name, drive: s.to, why }];
      s.state = job.ac.signal.aborted ? 'stopped' : 'done';
      s.now = '';
      s.said = w.restore
        ? why ? `${w.name} was not copied off the backup drive: ${why}.` : w.restore.move ? `${w.name} was moved off the backup drive to ${s.to}. It is an ordinary copy now, and that backup is gone.` : `${w.name} was copied from the backup drive to ${s.to}. The backup stays.`
        : why ? `${w.name} was not backed up: ${why}.` : `${w.name} is backed up on ${s.to}.`;
      // What the hello says changes: read again for the next one (a linked admin PC follows it there).
      helloAt = 0;
      keepQueue();
    }
  } finally {
    job.running = false;
    job.ac = null;
    job.now = null;
    // The runners waited for it (or stopped for it): backed up now, as the drive's window says.
    runnersSoon(10_000);
  }
}

/** The drive `driveId` of this PC, plugged in now: its letter and record, or why not. */
async function driveNow(driveId: string): Promise<{ at: string; k: BackupDrive } | string> {
  const { out } = await placed(true);
  const p = out.find(o => o.k.id === driveId);
  if (!p) return 'that backup drive was removed';
  if (!p.at) return `${p.k.name} is not plugged in`;
  return { at: p.at, k: p.k };
}

/**
 * A backup made: written in the drive's list and its text file. Returns why not ('' when written): a list not read is
 * never written, and the line of a different model of this name is never taken (`clash`: the copy is not this drive's).
 */
async function record(at: string, k: BackupDrive, entry: BackupEntry, how: HistoryHow = 'hand', grow = false): Promise<{ why: string; clash: boolean }> {
  const r = await recordEntry(at, k, entry, pcName(), { grow });
  if (!r.why) {
    // The history: the last 100 backups made on this PC's drives, newest first (the Backups page shows them).
    await updateData<unknown[]>(HISTORY, [], now => withHistory(historyFrom(now), historyLine(entry, k.name, at, how))).catch(notSaved('backups', 'the backup history'));
    listsChanged();
    forgetDrives();
    // The backup is a model in the drive's models folder: that folder is read as one, and its files are locked.
    chatModels.forget();
    void pickUpDriveFolders().catch(() => undefined);
    void drivesView().catch(() => undefined);
  }
  return r;
}

/** One backup of this PC's own model to this PC's drive. Returns why not, or ''. */
async function backupOne(w: Waiting, s: MoveState, signal: AbortSignal): Promise<string> {
  const locked = lockWhy({ doing: 'backup', model: w, moving: movingNow() });
  if (locked) return locked.replace(/\.$/, '');
  const p = await driveNow(w.driveId);
  if (typeof p === 'string') return p;
  // The copy it is made from: one in the drive's models folder is listed where it is (backupModel); else one on another
  // disk; only with every copy elsewhere on the drive's own disk is it skipped.
  const best = placeFor(w.kind, w.id, p.at, await diskSerials());
  const m = w.kind === 'image' ? pictureModel(w.id) : await chatModel(w.id, best?.path);
  if (!m) return 'it is not on this PC any more';
  if (typeof m === 'string') return m;
  if (best?.where === 'disk') return sameDiskWhy(m.name, dirname(best.path), p.at);
  s.to = `${p.k.name} (${p.at})`;
  setBackingUp({ kind: w.kind, id: w.id, name: w.name, to: s.to });
  s.bytes = m.files.reduce((n, f) => n + f.bytes, 0);
  w.check = () => driveSig(p.at, m.files.map(f => f.rel));
  // Its files are held until it is listed: a delete of another backup that shares one leaves it (B5).
  const done = useFiles(p.at, m.files.map(f => f.rel));
  try {
    const r = await backupModel(m, p.at, { pc: pcName(), state: s, signal });
    if (!r.entry) return r.why;
    // This PC's own model: a line made before its side files went with it is made whole (grow).
    return (await record(p.at, p.k, r.entry, w.how, true)).why;
  } finally {
    done();
  }
}

/** Where each file of a model copied from another PC goes inside a backups folder (rel), or why it cannot. */
function relsFor(kind: 'chat' | 'image', id: string, name: string, files: { name: string; bytes: number }[]): string[] | string {
  if (kind === 'image') {
    // A picture model's files are placed by this PC's own registry, as a picture model copied here is.
    const m = images.registry.get(id);
    if (!m || m.kind !== 'image') return 'this PC does not know that picture model: update TOMLIN here first';
    if (m.files.length !== files.length || m.files.some((f, k) => f.bytes !== files[k].bytes)) return 'the other PC has another version of that picture model: update TOMLIN on both PCs';
    return m.files.map(f => relative(images.registry.dir, images.registry.ownPath(m, f)).split(String.fromCharCode(92)).join('/'));
  }
  const out: string[] = [];
  for (const f of files) {
    const file = carry.safeModelFile(f.name);
    const rel = file ? safeRel(`chat/${modelOf(name).replace(/[^\w .()+,'[\]-]/g, '-').replace(/[. ]+$/, '') || 'model'}/${file}`) : null;
    if (!rel) return 'the other PC named a file that is not a model file, so nothing was copied';
    out.push(rel);
  }
  return out;
}

/**
 * Hashes each file of a copy and checks it against Hugging Face's SHA-256 when known: the files' records, or why not.
 * `from`: the PC the copy came from, in words (the copy was checked part by part against its file, so a file that does
 * not match is damaged there too).
 */
async function hashed(files: { rel: string; path: string; bytes: number }[], sums: Record<string, string>, s: MoveState, signal: AbortSignal | undefined, from: string): Promise<{ files: BackupFile[]; hf: boolean } | string> {
  const out: BackupFile[] = [];
  let hf = files.length > 0;
  for (const f of files) {
    const name = f.rel.split('/').pop()!;
    s.now = `${name} (checking the copy)`;
    const sha = await hashFile(f.path, signal);
    const want = String(sums[name.toLowerCase()] ?? '').toLowerCase();
    if (/^[0-9a-f]{64}$/.test(want) && want !== sha) return `${name} does not match its SHA-256 from Hugging Face. It is the same as the file on ${from} it was copied from (checked part by part), so that file is damaged: delete it there and download it again`;
    if (!/^[0-9a-f]{64}$/.test(want)) hf = false;
    out.push({ rel: f.rel, bytes: f.bytes, sha256: sha });
  }
  return { files: out, hf };
}

/** Hugging Face's SHA-256 this PC knows for a chat model's files, by file name in lower case (none: {}). */
export async function sumsHere(kind: 'chat' | 'image', name: string, id: string): Promise<Record<string, string>> {
  if (kind === 'image') return Object.fromEntries((images.registry.get(id)?.files ?? []).filter(f => f.sha256).map(f => [basename(images.registry.ownPath(images.registry.get(id)!, f)).toLowerCase(), String(f.sha256)]));
  return knownHashes(name).catch(() => ({} as Record<string, string>));
}

/**
 * What this PC wrote down of a model when it was downloaded: Hugging Face's SHA-256 of each file (by file name in lower
 * case) and the repo it came from (chat models; '' when not known). For a move's last check and its words (src/jobrun/copies.ts).
 */
export async function recordedHere(kind: 'chat' | 'image', name: string, id: string): Promise<{ repo: string; sums: Record<string, string> }> {
  const sums = await sumsHere(kind, name, id);
  if (kind !== 'chat') return { repo: '', sums };
  const sources = await modelSources().catch(() => ({} as Awaited<ReturnType<typeof modelSources>>));
  const s = sources[name] ?? sources[name.replace(/-\d{5}-of-\d{5}$/i, '')];
  return { repo: typeof s?.repo === 'string' ? s.repo : '', sums };
}

/**
 * One backup to this PC's drive of a model on another PC: pulled into the drive's backups folder (a .part beside each
 * file until it is whole, carried on from there next time), then checked against the file it came from (both PCs hash
 * the same ranges), then its SHA-256 against Hugging Face's when known. A copy that fails is deleted. Returns why not, or ''.
 */
/** pullOne with its files held from when their places are known until it is listed (B5). */
async function heldPull(w: Waiting, s: MoveState, signal: AbortSignal): Promise<string> {
  const hold = { end: () => {} };
  try {
    return await pullOne(w, s, signal, hold);
  } finally {
    hold.end();
  }
}

/** What a failed backup check's closer look found (carry.diffWords), said after its words (which end without a full stop). */
const diffTail = (d: carry.RangeDiff | null, pc: string) => (d ? `. ${carry.diffWords(d, pc).replace(/\.$/, '')}` : '');

async function pullOne(w: Waiting, s: MoveState, signal: AbortSignal, hold: { end: () => void }): Promise<string> {
  const from = w.from!;
  const p = await driveNow(w.driveId);
  if (typeof p === 'string') return p;
  s.to = `${p.k.name} (${p.at})`;
  let wire: carry.Wire;
  if (from.how === 'link') {
    const r = (await d.store.settings()).remotes.find(x => x.id === from.pc);
    if (!r) return 'the PC it was on is not linked to this one any more';
    wire = wireFor(r);
  } else {
    const got = from.wire();
    if (typeof got === 'string') return got;
    wire = got;
  }
  const dir = backupsDirOf(p.at);
  let rels: string[] = [];
  const sums = { ...(await sumsHere(w.kind, w.name, w.id)), ...(w.sums ?? {}) };
  // Refused before anything is written: the drive's list not read, or a different model of this name on the drive.
  let refused = '';
  const dest = async (files: { name: string; bytes: number }[]): Promise<string[] | string> => {
    const r = relsFor(w.kind, w.id, w.name, files);
    if (typeof r === 'string') return r;
    rels = r;
    hold.end();
    hold.end = useFiles(p.at, r);
    w.check = () => driveSig(p.at, r);
    const paths = r.map(rel => join(dir, ...rel.split('/')));
    const l = await listToWrite(p.at);
    s.now = `${w.name} (checking what the drive holds)`;
    refused = l.why || (await clashWhy(p.at, l.list?.list ?? [], { kind: w.kind, name: w.name, files: files.map((f, k) => ({ rel: r[k], bytes: f.bytes, sha256: sums[f.name.toLowerCase()] })) }, { hash: x => hashFile(x, signal), taken: takenFilesOf(l.list), pre: true }));
    if (refused) return refused;
    const need = (await Promise.all(files.map(async (f, k) => ((await carry.sizeOf(paths[k])) === f.bytes ? 0 : f.bytes - Math.max(0, await carry.sizeOf(carry.partOf(paths[k]))))))).reduce((n, x) => n + x, 0);
    const room = roomOf(await freeOn(dir).catch(() => 0));
    if (need > room) return `there is not enough room on ${p.k.name} (it needs ${gbText(need)}, and there is room for ${gbText(room)}: 5 GB is kept free for the system)`;
    for (const x of paths) await mkdir(join(x, '..'), { recursive: true });
    // The check of the drive is over: the copy says its own words (the page shows the share done beside them).
    s.now = `${w.name} (copying)`;
    return paths;
  };
  const progress = (g: carry.Progress) => {
    s.got = g.done;
    s.bytes = g.bytes;
  };
  const got = await carry.pull(wire, { kind: w.kind, model: w.id, dest, progress, signal }).catch(e => {
    if (refused) return null;
    throw e;
  });
  if (!got) return refused;
  s.now = `${w.name} (checking the copy against ${from.name})`;
  // A range that still differs is looked at closer (carry.narrowDiff): what it shows is said last.
  let diff: carry.RangeDiff | null = null;
  const why = await carry.verifyPulled(wire, { kind: w.kind, model: w.id, paths: got.files, wrote: got.wrote, progress, signal, onDiff: x => void (diff = x) });
  if (why) {
    // Files that were on the drive before this copy are never deleted nor written over: trying again cannot help.
    const before = got.files.filter(f => !got.wrote.includes(f)).map(f => relative(dir, f).split(String.fromCharCode(92)).join('/'));
    const found = diffTail(diff, from.name);
    const all = await carry.dropPulled(got);
    if (all) return `the copy from "${from.name}" did not check out (${why}); it was deleted, so back it up again${found}`;
    return `the copy from "${from.name}" did not check out (${why})${got.wrote.length ? '; what this copy wrote was deleted' : ''}: ${occupiedWhy(before, `"${from.name}"`)}${found}`;
  }
  const files = got.files.map((path, k) => ({ rel: rels[k], path, bytes: 0 }));
  for (const f of files) f.bytes = await carry.sizeOf(f.path);
  const h = await hashed(files, sums, s, signal, `"${from.name}"`);
  if (typeof h === 'string') {
    // Deleted: what this copy wrote, and what no backup on the drive lists (a file another backup lists is never deleted).
    const l = await listToWrite(p.at);
    const listed = l.why ? null : listedBy(l.list?.list ?? [], p.at, undefined, takenOf(l.list));
    let left = false;
    for (const f of files) {
      if (got.wrote.includes(f.path) || (listed && !listed.has(f.path.toLowerCase()))) await rm(f.path, { force: true }).catch(() => undefined);
      else left = true;
    }
    return left ? `${h}. The file already on this drive was left as it is (a backup lists it)` : h;
  }
  // Not written in the list (held or damaged): the copy stays on the drive, and the next try carries on from it. The
  // line of a different model of this name: what this copy wrote is deleted, that model's backup left as it is.
  const done = await record(p.at, p.k, {
    name: w.name, kind: w.kind, quant: quantOf(w.name), bytes: files.reduce((n, f) => n + f.bytes, 0), files: h.files, hf: h.hf,
    source: w.source || 'none (only copy)', rel: rels[0]?.split('/').slice(0, -1).join('/') || w.kind, from: from.name, at: new Date().toISOString(), ...(w.kind === 'image' ? { model: w.id } : {}),
  }, w.how);
  if (done.clash) await carry.dropPulled(got);
  return done.why;
}

/**
 * One of this PC's models backed up to a drive on linked PC `w.to`: sent into its backups folder there, checked there
 * against this PC's file (both hash the same ranges), then hashed there and checked against Hugging Face's SHA-256
 * when known. Returns why not, or ''.
 */
async function pushOne(w: Waiting, s: MoveState, signal: AbortSignal): Promise<string> {
  const r = (await d.store.settings()).remotes.find(x => x.id === w.to);
  if (!r) return 'that PC is not linked to this one any more';
  const drive = (lastHello(r.id)?.backupDrives ?? []).find(x => x.id === w.driveId);
  s.to = `${drive?.name ?? 'its backup drive'} on "${r.name}"`;
  const locked = lockWhy({ doing: 'backup', model: w, moving: movingNow() });
  if (locked) return locked.replace(/\.$/, '');
  const m = w.kind === 'image' ? pictureModel(w.id) : await chatModel(w.id);
  if (!m) return 'it is not on this PC any more';
  if (typeof m === 'string') return m;
  setBackingUp({ kind: w.kind, id: w.id, name: w.name, to: s.to });
  const base = wireFor(r);
  // That drive as its PC last said it (its list and found files): a refusal holds while it stays so.
  w.check = async () => JSON.stringify((({ list, found }) => [list, found])((lastHello(r.id)?.backupDrives ?? []).find(x => x.id === w.driveId) ?? { list: null, found: null }));
  const sums = Object.fromEntries(m.files.filter(f => f.sha256).map(f => [f.rel.split('/').pop()!.toLowerCase(), String(f.sha256).toLowerCase()]));
  const wire = backupWire(base, { drive: w.driveId, rels: m.files.map(f => f.rel), sums });
  const files = m.files.map(f => ({ name: f.rel.split('/').pop()!, path: f.path, bytes: f.bytes }));
  const progress = (g: carry.Progress) => {
    s.got = g.done;
    s.bytes = g.bytes;
  };
  s.bytes = files.reduce((n, f) => n + f.bytes, 0);
  // Refused there before anything was written (its list not read, or a different model of this name on its drive): said as it is.
  let sent = true;
  s.now = `${m.name} (copying)`;
  const refused = await carry.push(wire, { kind: w.kind, model: w.id, name: m.name, files, progress, signal }).then(x => ((sent = x), ''), (e: { data?: { clash?: unknown }; said?: string }) => {
    if (e?.data?.clash === true && e.said) return `"${r.name}" says: ${e.said.replace(/\.$/, '')}`;
    throw e;
  });
  if (refused) return refused;
  s.now = `${m.name} (checking the copy on "${r.name}")`;
  let diff: carry.RangeDiff | null = null;
  const why = await carry.verifySent(wire, { kind: w.kind, model: w.id, name: m.name, files, progress, signal, onDiff: x => void (diff = x) });
  if (why) {
    await base.ask('/worker/backups-push', { op: 'drop', drive: w.driveId, rels: m.files.map(f => f.rel), files: files.map(f => ({ name: f.name, bytes: f.bytes })), whole: true }).catch(() => undefined);
    const found = diffTail(diff, r.name);
    // Nothing sent (every file was there whole already): those files are not this model's, and are left as they are.
    if (!sent) return `the copy on "${r.name}" did not check out (${why}): ${occupiedWhy(m.files.map(f => f.rel), 'this PC')}${found}`;
    return `the copy on "${r.name}" did not check out (${why}); what this send wrote there was deleted, and any file that was there before it was left as it is${found}`;
  }
  const ask = { op: 'done', drive: w.driveId, rels: m.files.map(f => f.rel), files: files.map(f => ({ name: f.name, bytes: f.bytes })), entry: { name: m.name, kind: m.kind, source: m.source, from: pcName(), model: m.id }, sums };
  // Hashing a large model there takes minutes: it is asked to start, then followed.
  let a = await base.ask('/worker/backups-push', ask);
  while (a.checking === true) {
    if (signal.aborted) return 'it was stopped';
    s.got = Number(a.got) || s.got;
    await new Promise(done => setTimeout(done, 3000));
    a = await base.ask('/worker/backups-push', { ...ask, op: 'state' });
  }
  if (a.why) return String(a.why);
  if (Array.isArray(a.drives)) linkedFresh.set(r.id, { at: Date.now(), drives: a.drives as HelloBackupDrive[] });
  return '';
}

// ---- Phase 4: the lock with Move, a backup copied out or deleted, Auto backups, room, and the map's marks ----

/** The move between this PC's drives running now, in words ('' when none). */
function movingNow(): string {
  const m = moveNow();
  return m?.state === 'moving' ? m.now || 'a model' : '';
}

/** The path of `rel` inside folder `dir`, or null when it is not a safe path there or would land outside it. */
function within(dir: string, rel: unknown): string | null {
  const r = safeRel(rel);
  if (!r) return null;
  const path = resolve(dir, ...r.split('/'));
  const up = relative(resolve(dir), path);
  return up && !up.startsWith('..') && !isAbsolute(up) ? path : null;
}

/** The files the backups on drive `at` list (paths in lower case), leaving out backup `but` (its kind and name). */
function listedBy(list: BackupEntry[], at: string, but?: { kind: string; name: string }, taken: string[] = []): Set<string> {
  const dir = backupsDirOf(at);
  const out = new Set<string>();
  // The files of lines this TOMLIN cannot read count as listed.
  for (const rel of taken) {
    const path = within(dir, rel);
    if (path) out.add(path.toLowerCase());
  }
  for (const x of list) {
    if (but && x.kind === but.kind && x.name.toLowerCase() === but.name.toLowerCase()) continue;
    for (const f of x.files ?? []) {
      const path = within(dir, f.rel);
      if (path) out.add(path.toLowerCase());
    }
  }
  return out;
}

/**
 * A backup taken off its drive: its files deleted there (never one another backup on the drive lists too, never one
 * outside the drive's backups folder), its line out of the drive's list and text file. Returns why not ('' when done):
 * a list not read deletes nothing, as the files other backups share could not be told.
 */
function dropEntry(at: string, k: BackupDrive, e: BackupEntry): Promise<string> {
  return listTurn(at, () => dropNow(at, k, e));
}

async function dropNow(at: string, k: BackupDrive, e: BackupEntry): Promise<string> {
  const r = await listToWrite(at);
  if (r.why) return r.why;
  const l = r.list ?? { id: k.id, name: k.name, list: [] as BackupEntry[] };
  const others = listedBy(l.list, at, e, takenOf(l));
  // A file another backup shares or one being made uses stays, as that backup lists it. One that could not be deleted
  // (held open by another program) keeps the line (S1-37), so the backup is still listed and can be deleted again,
  // never a line gone with its file left on the drive unnamed.
  const stayed: string[] = [];
  // A model listed in place was never copied: only its line goes, and it stays there as an ordinary model.
  for (const f of e.inPlace ? [] : e.files ?? []) {
    const path = within(backupsDirOf(at), f.rel);
    if (path && !others.has(path.toLowerCase()) && !fileInUse(path) && !(await rm(path, { force: true }).then(() => true, () => false))) stayed.push(f.rel.split('/').pop()!);
  }
  if (stayed.length) return `${stayed.length === 1 ? `${stayed[0]} is` : `${stayed.length} of its files (${stayed.slice(0, 3).join(', ')}${stayed.length > 3 ? ', ...' : ''}) are`} held open by another program, so the backup is still listed: close it, then delete the backup again`;
  const next = { ...l, id: k.id, name: k.name, list: l.list.filter(x => !(x.kind === e.kind && x.name.toLowerCase() === e.name.toLowerCase())) };
  await writeDriveList(at, next);
  await writeBackupsText(at, backupsText({ name: k.name, pc: pcName(), drive: at, list: next.list, at: new Date() }));
  listsChanged();
  forgetDrives();
  chatModels.forget();
  void drivesView().catch(() => undefined);
  helloAt = 0;
  return '';
}

/**
 * A backup copied out (Copy instead) or moved off its drive (Move anyway) into the models folder on drive `to` of this
 * PC, as an ordinary copy: that drive's TOMLIN\models becomes where models are kept first (as a Move does), then each
 * file is copied, read back and checked against the SHA-256 the backup was checked against (a file already there at
 * that size is kept only when its SHA-256 matches, else copied over). Move anyway then deletes the backup, only once
 * every file there is checked good. Returns why not, or ''.
 */
async function restoreOne(w: Waiting, s: MoveState, signal: AbortSignal): Promise<string> {
  const r = w.restore!;
  const moving = movingNow();
  if (moving) return `models are being moved on this PC now (${moving}): try again when that is done`;
  const p = await driveNow(w.driveId);
  if (typeof p === 'string') return p;
  const e = ((await readDriveList(p.at))?.list ?? []).find(x => x.kind === w.kind && x.name.toLowerCase() === w.name.toLowerCase());
  if (!e) return 'that backup is not on the drive any more';
  if (driveOf(modelsHome.dir()).toUpperCase() !== r.to) {
    const set = await chooseModelsDrive(r.to);
    if (set.status !== 200) return String(set.body.error ?? `${r.to} cannot hold models`).replace(/\.$/, '');
  }
  const home = modelsHome.dir();
  const from = backupsDirOf(p.at);
  const files = (e.files ?? []).map(f => ({ f, dest: within(home, f.rel), path: within(from, f.rel) }));
  if (files.some(x => !x.dest || !x.path)) return 'the backup names a file outside its folder, so nothing was copied';
  s.to = r.to;
  s.bytes = e.bytes;
  for (const { f, dest, path } of files as { f: BackupFile; dest: string; path: string }[]) {
    if (signal.aborted) return 'it was stopped';
    s.now = f.rel.split('/').pop()!;
    const sha = /^[0-9a-f]{64}$/i.test(f.sha256) ? f.sha256.toLowerCase() : '';
    if ((await carry.sizeOf(dest)) === f.bytes && sha) {
      s.now = `${s.now} (checking the file there)`;
      const same = (await hashFile(dest, signal)) === sha;
      s.now = f.rel.split('/').pop()!;
      if (same) {
        s.got += f.bytes;
        continue;
      }
    }
    s.now = `${f.rel.split('/').pop()!} (copying)`;
    await mkdir(dirname(dest), { recursive: true });
    const c = await copyChecked({ rel: f.rel, path, bytes: f.bytes, ...(sha ? { sha256: sha } : {}) }, dest, s, freeOn, SPARE, signal);
    if (c.why) return c.why;
  }
  chatModels.forget();
  forgetDrives();
  if (r.move) {
    const why = await dropEntry(p.at, p.k, e);
    if (why) return `the copy on ${r.to} is made and checked, but the backup was left on the drive: ${why}`;
  }
  return '';
}

/** Auto backups: the last round's models with no backup that did not fit, and when it ran. */
const auto: { left: AutoModel[]; at: number; said: string; running: boolean; soon: ReturnType<typeof setTimeout> | null; due: number; seen: Record<string, Set<string>> } = { left: [], at: 0, said: '', running: false, soon: null, due: 0, seen: {} };

/** A round of Auto backups in `ms` (one waiting is enough; a sooner one takes the place of a later one). */
function autoSoon(ms = 5000): void {
  if (auto.soon && auto.due <= Date.now() + ms) return;
  if (auto.soon) clearTimeout(auto.soon);
  auto.due = Date.now() + ms;
  auto.soon = setTimeout(() => {
    auto.soon = null;
    void autoRound().catch(() => undefined);
  }, ms);
  auto.soon.unref?.();
}

/** A drive with Auto on that is plugged in now and was not when last looked (`group`: this PC's, or linked PCs'): a round soon. */
function autoPlugged(group: string, now: Set<string>): void {
  const was = auto.seen[group];
  auto.seen[group] = now;
  if ([...now].some(k => !was?.has(k))) autoSoon();
}

/** What the page shows of Auto backups. */
function autoView(on: boolean) {
  if (!on) return { on: false, line: '', left: [], at: auto.at, said: '' };
  return { on: true, line: noBackupLine(auto.left), left: auto.left.map(m => ({ kind: m.kind, name: m.name, bytes: m.bytes, source: m.source })), at: auto.at, said: auto.said };
}

type PlanModel = AutoModel & { copiesAt: Awaited<ReturnType<typeof allModels>>[number]['copies'] };
const planModels = (models: Awaited<ReturnType<typeof allModels>>): PlanModel[] => models.map(m => ({ kind: m.kind, id: m.id, name: m.name, bytes: m.bytes, staff: m.staff, source: m.source, copies: m.copies.length, usedAt: m.usedAt, copiesAt: m.copies }));

/** The models with a real backup (a copy on a backup drive): one listed in place is locked but has no second copy. */
const backedUpSet = (drives: { list: unknown[] }[], am: PlanModel[] = []): Set<string> => {
  const keys = new Set(drives.flatMap(x => (x.list as { name: string; bytes: number; inPlace?: true }[]).filter(e => !e.inPlace).map(e => onceKey(e))));
  // A backup is a real one only while an ordinary copy of the model is left somewhere: one whose every copy is here and
  // locked on backup drives (its original deleted, or moved onto the backup drive) is backed up again elsewhere.
  for (const m of am) {
    const k = onceKey(m);
    if (!keys.has(k) || !m.copiesAt.length || m.copiesAt.some(c => c.pc !== 'here')) continue;
    const paths = m.copiesAt.flatMap(c => copiesHere(m.kind, c.id));
    if (paths.length && paths.every(p => lockedWhy([p]))) keys.delete(k);
  }
  return keys;
};

/**
 * What one backup drive (`x`, on PC `pc`: 'here' or a linked PC's id) is given, as Auto backups and the scan on adding
 * a drive both work it out. A model refused on it for what is on it is held, with its reason, until the drive changes.
 * On this PC's own drive, a model in its models folder is listed in place (no room, no copy) and one elsewhere on its
 * disk is left out (a copy there would not be a backup). The rest not backed up anywhere yet (`taken`) and not on it
 * are fitted into its room and cap in Auto's order (autoPlan): `pick` fits, `left` does not. `elsewhere`: how many are
 * backed up on another drive already.
 */
async function planDrive(x: { id: string; letter: string; list: { name: string; bytes: number; files?: BackupFile[] }[]; missing?: { name: string; files: string[]; differ?: string[] }[]; room: number; cap: number; used: number }, pc: string, am: PlanModel[], linked: Awaited<ReturnType<typeof linkedView>>, taken: Set<string>, serials: Record<string, string>) {
  const can: PlanModel[] = [];
  const held: string[] = [];
  for (const m of am) {
    if (!pickSource(m.copiesAt, pc, q => copyFromWhy(linked, q))) continue;
    const why = await refusals.still(x.id, m);
    if (why) held.push(`${m.name} (${why})`);
    else can.push(m);
  }
  const own = new Set(x.list.map(e => onceKey(e)));
  const inPlace: PlanModel[] = [];
  const paths = new Map<PlanModel, string>();
  const sameDisk: { name: string; where: string }[] = [];
  // This PC's chat model backed up here already, whose line names none of some side files beside it here (made before
  // they went with it): backed up again, which adds them to its line (checked by SHA-256, copied only when not there).
  const sides: PlanModel[] = [];
  const rest = can.filter(m => {
    if (own.has(onceKey(m))) {
      const mine = pc === 'here' && m.kind === 'chat' ? m.copiesAt.find(q => q.pc === 'here') : undefined;
      const e = mine ? x.list.find(v => onceKey(v) === onceKey(m)) : undefined;
      if (mine && e && sidesMissing(mine.id, e).length) sides.push(m);
      return false;
    }
    const mine = pc === 'here' ? m.copiesAt.find(q => q.pc === 'here') : undefined;
    const best = mine ? placeFor(m.kind, mine.id, x.letter, serials) : null;
    const path = best?.path;
    const where = best?.where ?? '';
    if (where === 'in') {
      inPlace.push(m);
      if (path) paths.set(m, path);
    }
    if (where === 'disk') sameDisk.push({ name: m.name, where: dirname(path!) });
    return !where;
  });
  // A file in the drive's models folder at the size of a backup's missing file may be that file renamed: never locked
  // in place as a model of its own (Auto and New downloads alike); the scan offers to put its name back (act 'rename').
  const renamed = renamedOf(inPlace, x.list, x.missing ?? []).map(r => ({ m: r.m, of: r.of.name, path: paths.get(r.m) ?? '' }));
  const placed = inPlace.filter(m => !renamed.some(r => r.m === m));
  const elsewhere = rest.filter(m => taken.has(onceKey(m))).length;
  const plan = autoPlan({ models: rest, backedUp: new Set([...taken, ...own]), room: x.room, cap: x.cap, used: x.used });
  return { held, inPlace: placed, renamed, sameDisk, pick: plan.pick, left: plan.left, elsewhere, sides };
}

/** The places of a chat model's side files here (sideFilesFor) that a line of it does not name; none for a line with no files. */
function sidesMissing(id: string, e: { files?: BackupFile[] }): string[] {
  const m = chatModels.list().find(x => x.id === id);
  const path = m && m.where === 'own' ? chatModels.path(id) : null;
  if (!m || !path || !e.files?.length) return [];
  const dir = ['chat', ...m.file.split('/').slice(0, -1)].join('/');
  const named = new Set(e.files.map(f => f.rel.toLowerCase()));
  return sideFilesFor(path).map(p => `${dir}/${basename(p)}`).filter(r => !named.has(r.toLowerCase()));
}

/**
 * One round of Auto backups: each backup drive with Auto on and plugged in (this PC's, then linked PCs' through their
 * doors) is given what fits, in order (autoPlan); a model taken by one drive is not given to the next. One at a time:
 * nothing starts while a backup or a move runs here, nor for a linked drive copying already. What fits nowhere is kept
 * for the warning line.
 */
async function autoRound(): Promise<void> {
  if (auto.running || job.running || job.queue.length || movingNow()) return;
  auto.running = true;
  try {
    const { drivesOut } = await drivesView();
    const linked = await linkedView();
    const on = [...drivesOut.filter(x => x.auto).map(x => ({ pc: 'here', x })), ...linked.filter(p => !p.why).flatMap(p => p.drives.filter(x => x.auto).map(x => ({ pc: p.id, x })))];
    if (!on.length) {
      auto.left = [];
      auto.said = '';
      return;
    }
    const am = planModels(await allModels(linked));
    const taken = backedUpSet([...drivesOut, ...linked.flatMap(p => p.drives)], am);
    const serials = await diskSerials();
    const said: string[] = [];
    for (const { pc, x } of on) {
      if (!x.plugged || x.room === null) continue;
      const c = (x as { copy?: HelloBackupDrive['copy'] }).copy;
      if (pc !== 'here' && c && (c.state === 'moving' || c.waiting.length)) continue;
      const { held, inPlace, sameDisk, pick, sides } = await planDrive({ ...x, room: x.room }, pc, am, linked, taken, serials);
      if (held.length) said.push(`${x.name}: not tried again until the drive changes: ${held.join('; ')}.`);
      if (sameDisk.length) said.push(`${x.name}: ${sameDisk.length} model${sameDisk.length === 1 ? ' is' : 's are'} elsewhere on its own disk, so ${sameDisk.length === 1 ? 'it was' : 'they were'} not copied there (a copy on the same disk is not a backup).`);
      const plan = { pick };
      if (!plan.pick.length && !inPlace.length && !sides.length) continue;
      for (const m of plan.pick) taken.add(onceKey(m));
      const r = await copyAsk({ drive: x.id, ...(pc === 'here' ? {} : { pc }), auto: true, models: [...inPlace, ...sides, ...plan.pick].map(m => ({ kind: m.kind, id: m.id })) });
      if (r.status !== 200) said.push(`${x.name}: ${String(r.body.error ?? 'it was refused')}`);
    }
    // A model refused on a drive is said with its reason, and still counted as left unless it went to another drive.
    auto.left = autoLeft(am, taken);
    auto.said = said.join(' ');
  } finally {
    auto.running = false;
    auto.at = Date.now();
  }
}

/**
 * A model that has just finished downloading on this PC (`find` gives its id once the model lists read it again),
 * backed up by itself: to the first backup drive here with New downloads on, plugged in, that takes it (planDrive, as
 * Auto backups work it out: not one backed up already, never onto its own disk, within the room and cap). A model that
 * landed in a backup drive's models folder is listed there in place (locked), and the next drive is tried for a real
 * copy. Said in the log either way, never to a person waiting.
 */
async function backUpNew(kind: 'chat' | 'image', find: () => string | null, name: string): Promise<void> {
  // The model lists are read again first, so the new model is in them.
  await new Promise(r => setTimeout(r, 5000));
  chatModels.forget();
  const id = find();
  if (!id) return;
  const { drivesOut } = await drivesView();
  const on = drivesOut.filter(x => x.plugged && x.room !== null && x.downloads);
  if (!on.length) return;
  const linked = await linkedView();
  const am = planModels(await allModels(linked)).filter(m => m.kind === kind && m.copiesAt.some(c => c.pc === 'here' && c.id === id));
  if (!am.length) return;
  const taken = backedUpSet([...drivesOut, ...linked.flatMap(p => p.drives)], am);
  if (taken.has(onceKey(am[0]))) return;
  const serials = await diskSerials();
  const not: string[] = [];
  for (const x of on) {
    const r = await planDrive({ ...x, room: x.room! }, 'here', am, linked, taken, serials);
    const go = [...r.inPlace, ...r.pick];
    if (!go.length) {
      not.push(`${x.name} (${r.held.length ? r.held.join('; ') : r.sameDisk.length ? 'it is on that drive\'s own disk' : r.left.length ? 'not enough room' : 'nothing to do'})`);
      continue;
    }
    const q = await copyAsk({ drive: x.id, auto: true, via: 'download', models: go.map(m => ({ kind: m.kind, id: m.id })) });
    if (q.status !== 200) {
      not.push(`${x.name} (${String(q.body.error ?? 'it was refused')})`);
      continue;
    }
    if (r.pick.length) {
      log.info('backups', `${name} finished downloading and is being backed up to ${x.name} (${x.letter}).`);
      return;
    }
    not.push(`${x.name} (in its models folder already: locked there, no second copy)`);
  }
  if (not.length) log.info('backups', `${name} finished downloading and has no backup yet: ${not.join('; ')}.`);
}

downloadHooks.done = ({ file }) => {
  const find = () => chatModels.list().find(m => m.where === 'own' && basename(m.file).toLowerCase() === file.toLowerCase())?.id ?? null;
  void backUpNew('chat', find, file.replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/i, '')).catch(() => undefined);
};
images.registry.onDone = id => void backUpNew('image', () => id, images.registry.get(id)?.name ?? id).catch(() => undefined);

// ---- Runners (src/server/runnerbackup.ts): kept on each backup drive here with Runners on ----

/** Why a runner backup waits now ('' when it may run): one disk read at a time. */
const runnersBusy = (): string => (job.running || job.queue.length ? 'a model backup runs' : movingNow() ? `models are being moved (${movingNow()})` : '');

async function runRunners(at: string, name: string, id: string): Promise<void> {
  // Each runner with its pinned build, so a new version is set aside on the drive, never written over.
  const said = await backupRunners(at, name, { pc: pcName(), app: VERSION, id, runners: () => runnersHere(Object.keys(runtimes.pins), runtimes.kept, runtimes.dir, x => pinKey(runtimes.pins[x])), busy: runnersBusy });
  if (said) {
    runnerJob.said = said;
    runnersSaid.set(id, said);
  }
  helloAt = 0;
}

/** Each plugged-in backup drive here with Runners on, one after another. */
async function runnersRound(): Promise<void> {
  if (runnerJob.running || runnersBusy()) return;
  const { drivesOut } = await drivesView();
  for (const x of drivesOut.filter(v => v.plugged && v.runners)) {
    const p = await driveNow(x.id);
    if (typeof p !== 'string') await runRunners(p.at, x.name, x.id);
  }
}
let runnersTimer: ReturnType<typeof setTimeout> | null = null;
function runnersSoon(ms: number): void {
  if (runnersTimer) clearTimeout(runnersTimer);
  runnersTimer = setTimeout(() => void runnersRound().catch(() => undefined), ms);
  runnersTimer.unref?.();
}
// Every 30 minutes (only what changed is copied: a round with nothing new reads sizes and times only), and two
// minutes after TOMLIN starts.
setInterval(() => void runnersRound().catch(() => undefined), 30 * 60_000).unref?.();
runnersSoon(120_000);

// Every 10 minutes behind, and a minute after TOMLIN starts (a drive coming back calls a round sooner).
setInterval(() => void autoRound().catch(() => undefined), 10 * 60_000).unref?.();
// The backups that waited before a restart carry on, a minute and a half after TOMLIN starts (after the drives are read).
setTimeout(() => void resumeQueue().catch(e => log.warn('backup', `The waiting backups could not be read again: ${(e as Error).message}`)), 90_000).unref?.();
autoSoon(60_000);
// The locks are known soon after TOMLIN starts, before anyone deletes a model.
setTimeout(() => void drivesView().catch(() => undefined), 5000).unref?.();

/** The backups on each PC's drives, marked on Model storage's map (this PC's from its own lists, a linked PC's from its hello). */
async function mapMarks(pcs: Parameters<NonNullable<typeof hooks.mapMarks>>[0]): Promise<void> {
  const own = await helloDrives().catch(() => [] as HelloBackupDrive[]);
  const of = (p: { id: string; here: boolean }): HelloBackupDrive[] => {
    if (p.here) return own;
    const fresh = linkedFresh.get(p.id);
    return fresh && Date.now() - fresh.at < 60_000 ? fresh.drives : lastHello(p.id)?.backupDrives ?? [];
  };
  const all = pcs.flatMap(p => of(p).map(x => ({ p, x })));
  const count = new Map<string, number>();
  for (const { x } of all) for (const e of x.list) count.set(onceKey(e), (count.get(onceKey(e)) ?? 0) + 1);
  for (const { p, x } of all) {
    if (!x.plugged) continue;
    const box = p.drives.find(b => b.drive.toUpperCase() === x.letter.toUpperCase());
    if (!box) continue;
    box.backupDrive = { id: x.id, name: x.name };
    // A backup is a model in the drive's models folder: the model there is marked locked, and a backup chip is shown
    // only for one the map does not list as a model there (that PC's TOMLIN older, or its folder not read yet). Matched
    // by the whole place inside the drive's models folder, so a model of the same file name elsewhere there is not
    // marked locked (mapKeyOfBackup).
    const inBox = new Map((box.models ?? []).map(m => [mapKeyOfModel(m.kind, m.id), m]));
    box.backups = x.list.map(e => {
      const others = Math.max(0, (count.get(onceKey(e)) ?? 1) - 1);
      const where = { name: e.name, pc: p.name, drive: x.letter, others };
      return { b: { kind: e.kind, id: e.kind === 'image' ? e.model || e.name : e.file || `${e.name}.gguf`, name: e.name, bytes: e.bytes, driveId: x.id, driveName: x.name, others, moveAsk: backupMoveText(where), delAsk: backupDeleteText(where), onlyCopy: onlyCopyText(where) }, key: mapKeyOfBackup(e) };
    }).filter(({ b, key }) => {
      const m = inBox.get(key);
      if (!m) return true;
      m.locked = { driveId: x.id, driveName: x.name, delAsk: b.delAsk, onlyCopy: b.onlyCopy };
      return false;
    }).map(({ b }) => b).sort((a, b) => a.name.localeCompare(b.name));
  }
}

hooks.mapMarks = mapMarks;

// ---- Drive changes ----

async function driveChange(b: Record<string, unknown>, full = true): Promise<{ status: number; body: Record<string, unknown> }> {
  const viewIf = async () => (full ? await view() : {});
  const kept = await store.read();
  const act = String(b.do ?? '');
  const name = String(b.name ?? '').trim().slice(0, 60);
  if (act === 'add') {
    const letter = String(b.drive ?? '').toUpperCase();
    if (!/^[A-Z]:$/.test(letter)) return { status: 400, body: { error: 'Choose a drive first.' } };
    const { out, all, seen } = await placed(true);
    const x = all.find(v => v.drive === letter);
    if (!x) return { status: 404, body: { error: `${letter} is not plugged in.` } };
    if (/^fat(32|16|12)?$/i.test(x.fs)) return { status: 400, body: { error: `${letter} is formatted as ${x.fs}, which cannot hold a file bigger than 4 GB, and most models are bigger. Use a drive formatted as exFAT or NTFS.` } };
    if (out.some(o => o.at === letter)) return { status: 409, body: { error: `${letter} is a backup drive already.` } };
    // A drive made a backup drive on this or another PC before keeps its id and what it holds (its list not read: not added).
    const added = await listTurn(letter, async (): Promise<{ status: number; body: Record<string, unknown> } | { k: BackupDrive; onDisk: DriveList | null }> => {
      const r = await listToWrite(letter);
      if (r.why) return { status: 409, body: { error: `${letter} was not made a backup drive: ${r.why}.` } };
      const onDisk = r.list;
      const disk = (await diskIds(true).catch(() => ({} as Record<string, DiskId>)))[letter];
      const k: BackupDrive = { id: onDisk?.id ?? newDriveId(), name: name || onDisk?.name || x.label || `Backup ${letter}`, serial: seen.find(v => v.drive === letter)?.serial ?? '', letter, lastSeen: new Date().toISOString(), added: new Date().toISOString(), auto: false, cap: 0, ...(disk && (disk.model || disk.serial) ? { disk: { model: disk.model, serial: disk.serial } } : {}) };
      try {
        await writeDriveList(letter, { id: k.id, name: k.name, list: onDisk?.list ?? [], ...(onDisk?.other ? { other: onDisk.other } : {}) });
        await writeBackupsText(letter, backupsText({ name: k.name, pc: pcName(), drive: letter, list: onDisk?.list ?? [], at: new Date() }));
      } catch (e) {
        return { status: 400, body: { error: `TOMLIN cannot write on ${letter} (${((e as Error).message || '').split('\n')[0].slice(0, 160)}). Check it is plugged in and not read-only, then try again.` } };
      }
      return { k, onDisk };
    });
    if ('status' in added) return added;
    const { k, onDisk } = added;
    // Read again after the drive's own list was written (S1-34): a drive added or changed meanwhile is kept.
    await store.write([...(await store.read()).filter(v => v.id !== k.id), k]);
    return { status: 200, body: { ...(await viewIf()), said: `${letter} is a backup drive now, named ${k.name}.${onDisk?.list.length ? ` It holds ${onDisk.list.length} backup${onDisk.list.length === 1 ? '' : 's'} already.` : ''}` } };
  }
  const k = kept.find(v => v.id === String(b.id ?? ''));
  if (!k) return { status: 404, body: { error: 'That backup drive is not known here.' } };
  if (act === 'name') {
    if (!name) return { status: 400, body: { error: 'Type a name for the drive.' } };
    k.name = name;
    await store.write(kept);
    const at = locate(k, (await seenNow()).seen);
    if (at) {
      // Its list not read: named here only, the drive left as it is.
      const why = await listTurn(at, async () => {
        const r = await listToWrite(at);
        if (r.why) return r.why;
        const l = r.list ?? { id: k.id, name, list: [] };
        await writeDriveList(at, { ...l, name }).catch(notSaved('backups', 'the drive\'s backup list'));
        await writeBackupsText(at, backupsText({ name, pc: pcName(), drive: at, list: l.list, at: new Date() })).catch(notSaved('backups', 'the backups text'));
        return '';
      });
      if (why) return { status: 200, body: { ...(await viewIf()), said: `Named ${name} here. The name written on the drive was not changed: ${why}.` } };
    }
    return { status: 200, body: { ...(await viewIf()), said: `Named ${name}.` } };
  }
  if (act === 'auto') {
    if (typeof b.auto === 'boolean') k.auto = b.auto;
    if (typeof b.downloads === 'boolean') k.downloads = b.downloads;
    if (typeof b.runners === 'boolean') k.runners = b.runners;
    if (b.cap !== undefined) k.cap = Number(b.cap) > 0 ? Math.floor(Number(b.cap)) : 0;
    await store.write(kept);
    if (k.auto) autoSoon(3000);
    if (b.runners === true) runnersSoon(3000);
    return { status: 200, body: await viewIf() };
  }
  if (act === 'remove') {
    if (job.queue.some(q => q.driveId === k.id) || (job.running && job.state.to.startsWith(`${k.name} (`))) return { status: 409, body: { error: `A backup to ${k.name} is waiting or running. Wait for it, then remove the drive.` } };
    await store.write(kept.filter(v => v.id !== k.id));
    // The backups on it stay there (and its backups.json): made a backup drive again, it is known with what it holds.
    return { status: 200, body: { ...(await viewIf()), said: `${k.name} is no longer a backup drive here. The backups on it were left there.` } };
  }
  if (act === 'forget-found') {
    const p = await driveNow(k.id);
    if (typeof p === 'string') return { status: 409, body: { error: `${p.charAt(0).toUpperCase()}${p.slice(1)}.` } };
    const r = await dropFound(p.at, p.k, String(b.rel ?? '').slice(0, 600), pcName());
    listsChanged();
    forgetDrives();
    helloAt = 0;
    return r.ok ? { status: 200, body: { ...(await viewIf()), said: r.said } } : { status: 409, body: { error: r.said } };
  }
  if (act === 'runners') {
    // Back up runners now: started here, followed in GET /api/backups `runners`.
    if (runnerJob.running) return { status: 409, body: { error: 'A runner backup runs already.' } };
    const p = await driveNow(k.id);
    if (typeof p === 'string') return { status: 409, body: { error: `${p.charAt(0).toUpperCase()}${p.slice(1)}.` } };
    const wait = runnersBusy();
    // A model backup ending starts a runner round (pump); a move does not, and the round every 30 minutes takes them.
    if (wait) return { status: 409, body: { error: `Not now: ${wait}. The runners are backed up by themselves ${job.running || job.queue.length ? 'once it is done' : 'within 30 minutes of it ending'}.` } };
    void runRunners(p.at, k.name, k.id);
    return { status: 200, body: { ...(await viewIf()), said: `Backing up this PC's runners on ${k.name}…` } };
  }
  if (act === 'rename') {
    // Put its name back: a file in the drive's models folder (`rel`) that the scan found at the size of backup `of`'s
    // missing file is given that file's name again, only when its SHA-256 is the one written down. Nothing else moves.
    const p = await driveNow(k.id);
    if (typeof p === 'string') return { status: 409, body: { error: `${p.charAt(0).toUpperCase()}${p.slice(1)}.` } };
    const busy = () => job.running || job.queue.length > 0 || !!movingNow() || runnerJob.running;
    if (busy()) return { status: 409, body: { error: 'A backup or a move runs now. Wait for it, then try again.' } };
    const dir = backupsDirOf(p.at);
    const from = within(dir, b.rel);
    const l = await readDriveList(p.at);
    const e = l?.list.find(x => x.name === String(b.of ?? ''));
    const f = e?.files?.length === 1 ? e.files[0] : null;
    const to = f ? within(dir, f.rel) : null;
    if (!from || !e || !f || !to) return { status: 409, body: { error: 'That file or that backup is not on the drive any more. Scan again.' } };
    if (samePlaceKey(from) === samePlaceKey(to)) return { status: 409, body: { error: `${basename(to)} has its name already. Scan again.` } };
    // A file another backup lists (or one this TOMLIN cannot read names), or one a backup being made uses, is that
    // backup's: never taken away from it.
    const fromKey = from.toLowerCase();
    if (listedBy(l!.list, p.at, undefined, takenOf(l)).has(fromKey) || fileInUse(from)) return { status: 409, body: { error: `${basename(from)} is listed by another backup on the drive, or in use, so nothing was renamed.` } };
    const there = () => stat(to).then(() => true, () => false);
    if (await there()) return { status: 409, body: { error: `A file named ${basename(to)} is there already, so nothing was renamed. Scan again.` } };
    const size = await stat(from).then(s => s.size, () => -1);
    const sha = /^[0-9a-f]{64}$/i.test(f.sha256 ?? '') ? f.sha256.toLowerCase() : '';
    if (size !== f.bytes || !sha) return { status: 409, body: { error: `${basename(from)} is not at the size written down for ${e.name}, or no SHA-256 was written down for it, so nothing was renamed.` } };
    const got = (await hashFile(from).catch(() => '')).toLowerCase();
    if (got !== sha) return { status: 409, body: { error: `${basename(from)} is not ${e.name}'s file (its SHA-256 is not the one written down), so nothing was renamed.` } };
    // The hash takes minutes on a big model: what may have started or changed meanwhile is looked at again.
    if (busy()) return { status: 409, body: { error: 'A backup or a move started while its SHA-256 was read. Wait for it, then try again.' } };
    if (await there()) return { status: 409, body: { error: `A file named ${basename(to)} came there while its SHA-256 was read, so nothing was renamed. Scan again.` } };
    const now = await readDriveList(p.at);
    if (!now || listedBy(now.list, p.at, undefined, takenOf(now)).has(fromKey) || fileInUse(from)) return { status: 409, body: { error: `${basename(from)} is listed by a backup on the drive now, or in use, so nothing was renamed.` } };
    try {
      await mkdir(dirname(to), { recursive: true });
      await rename(from, to);
    } catch (err) {
      return { status: 409, body: { error: `${basename(from)} could not be renamed (${((err as Error).message || '').split('\n')[0].slice(0, 160)}).` } };
    }
    chatModels.forget();
    listsChanged();
    forgetDrives();
    helloAt = 0;
    return { status: 200, body: { ...(await viewIf()), said: `${basename(from)} was ${e.name}'s missing file (its SHA-256 matched): its name is ${basename(to)} again, and the backup is whole.` } };
  }
  if (act === 'scan') {
    // Scan for models: what a backup to this drive would do now (planDrive, as Auto works it out), nothing started.
    const p = await driveNow(k.id);
    if (typeof p === 'string') return { status: 409, body: { error: `${p.charAt(0).toUpperCase()}${p.slice(1)}.` } };
    const { drivesOut } = await drivesView();
    const x = drivesOut.find(v => v.id === k.id);
    if (!x || x.room === null) return { status: 409, body: { error: `${k.name} is not plugged in.` } };
    const linked = await linkedView();
    const am = planModels(await allModels(linked));
    const r = await planDrive({ ...x, room: x.room }, 'here', am, linked, backedUpSet([...drivesOut, ...linked.flatMap(v => v.drives)], am), await diskSerials());
    const shown = (m: AutoModel) => ({ kind: m.kind, id: m.id, name: m.name, bytes: m.bytes });
    const bytes = r.pick.reduce((n, m) => n + m.bytes, 0);
    const found = r.pick.length + r.inPlace.length + r.sides.length;
    const renamed = r.renamed.filter(v => v.path).map(v => ({ ...shown(v.m), of: v.of, rel: relative(backupsDirOf(p.at), v.path).split(String.fromCharCode(92)).join('/') }));
    const scan = { drive: k.id, name: k.name, letter: p.at, copy: r.pick.map(shown), inPlace: r.inPlace.map(shown), sides: r.sides.map(shown), renamed, sameDisk: r.sameDisk, left: r.left.map(shown), held: r.held, elsewhere: r.elsewhere, bytes, room: x.room };
    const said = scanWords({ name: k.name, letter: p.at, found, copy: r.pick.length, bytes, inPlace: r.inPlace.length, sides: r.sides.length, renamed: renamed.length, sameDisk: r.sameDisk.length, left: r.left.length, elsewhere: r.elsewhere });
    return { status: 200, body: { scan, said } };
  }
  if (act === 'mend') {
    const p = await driveNow(k.id);
    if (typeof p === 'string') return { status: 409, body: { error: `${p.charAt(0).toUpperCase()}${p.slice(1)}.` } };
    const mine = ownRelsIn(p.at);
    const r = await mendList(p.at, p.k, (await readKeptLists(LISTS))[k.id], pcName(), new Date(), rel => mine.has(rel.toLowerCase()));
    listsChanged();
    forgetDrives();
    helloAt = 0;
    return r.ok ? { status: 200, body: { ...(await viewIf()), said: r.said } } : { status: 409, body: { error: r.said } };
  }
  if (act === 'forget' || act === 'restore') {
    const p = await driveNow(k.id);
    if (typeof p === 'string') return { status: 409, body: { error: `${p.charAt(0).toUpperCase()}${p.slice(1)}.` } };
    const kind = b.kind === 'image' ? 'image' : 'chat';
    const want = String(b.backup ?? '').toLowerCase();
    const e = ((await readDriveList(p.at))?.list ?? []).find(x => x.kind === kind && x.name.toLowerCase() === want);
    if (!e) return { status: 404, body: { error: `That backup is not on ${k.name} any more.` } };
    const busy = [job.now, ...job.queue].some(q => q && q.driveId === k.id && !q.to && q.name.toLowerCase() === want);
    if (busy) return { status: 409, body: { error: `${e.name} is being backed up to ${k.name} now (or waits to be). Wait for that, or stop it, then try again.` } };
    if (act === 'forget') {
      const why = await dropEntry(p.at, p.k, e);
      if (why) return { status: 409, body: { error: `The backup of ${e.name} was not deleted: ${why}.` } };
      if (e.inPlace) return { status: 200, body: { ...(await viewIf()), said: `${e.name} is no longer listed as a backup on ${k.name} (${p.at}). It was never copied there, so it stays as an ordinary model and is not locked.` } };
      return { status: 200, body: { ...(await viewIf()), said: `The backup of ${e.name} was deleted from ${k.name} (${p.at}).` } };
    }
    const to = String(b.to ?? '').toUpperCase();
    if (!/^[A-Z]:$/.test(to)) return { status: 400, body: { error: 'Choose a drive first.' } };
    if (to === p.at.toUpperCase()) return { status: 400, body: { error: `${e.name} is on ${to} already, as a backup.` } };
    const moving = movingNow();
    if (moving) return { status: 409, body: { error: `Models are being moved on this PC now (${moving}). Try again when that is done.` } };
    const move = b.move === true;
    if (move && e.inPlace) return { status: 409, body: { error: `${e.name} is the model itself, listed in place on ${k.name}, so it is not moved off. Copy it instead.` } };
    job.queue.push({ driveId: k.id, kind, id: e.model ?? e.name, name: e.name, bytes: e.bytes, restore: { to, move } });
    void pump();
    helloAt = 0;
    return { status: 200, body: { ...(await viewIf()), said: `${e.name} is being ${move ? 'moved' : 'copied'} from ${k.name} (${p.at}) to ${to}, as an ordinary copy. Follow it on the Backups tab.` } };
  }
  return { status: 400, body: { error: 'Say add, name, auto, remove, mend, forget-found, forget or restore.' } };
}

/** The text of one backup drive's file, or all of them one after another. */
async function textOf(id: string): Promise<{ status: number; text: string; file: string }> {
  const { out } = await placed();
  const pick = id && id !== 'all' ? out.filter(o => o.k.id === id) : out;
  if (!pick.length) return { status: 404, text: 'No backup drive.', file: '' };
  const parts: string[] = [];
  for (const o of pick) {
    if (!o.at) {
      const was = (await readKeptLists(LISTS))[o.k.id];
      const seen = `Not plugged in, last seen ${o.k.lastSeen.slice(0, 10) || 'never'} (as ${o.k.letter}).\r\n`;
      parts.push(was ? `${seen}${backupsText({ name: o.k.name, pc: pcName(), drive: o.k.letter, list: was.list, at: new Date(o.k.lastSeen) })}` : `TOMLIN backups on ${o.k.name}\r\n${seen}`);
      continue;
    }
    const l = await readDriveList(o.at);
    parts.push(backupsText({ name: o.k.name, pc: pcName(), drive: o.at, list: l?.list ?? [], at: new Date() }));
  }
  const file = pick.length === 1 ? `TOMLIN-backups-${pick[0].k.name.replace(/[^\w.-]+/g, '-')}.txt` : 'TOMLIN-backups-all.txt';
  return { status: 200, text: parts.join('\r\n'), file };
}

/** Puts this PC's own models on the queue for its drive `driveId`; refused with the fit words when they do not fit. */
async function queueOwn(driveId: string, models: unknown, auto = false, via?: HistoryHow): Promise<{ status: number; body: Record<string, unknown> }> {
  const k = (await store.read()).find(v => v.id === driveId);
  if (!k) return { status: 404, body: { error: 'That backup drive is not known here.' } };
  const want = Array.isArray(models) ? models.filter((m: unknown): m is Record<string, unknown> => !!m && typeof m === 'object').slice(0, 500) : [];
  const here = modelsHere();
  const picked = want.map(m => here.find(h => h.kind === (m.kind === 'image' ? 'image' : 'chat') && h.id === String(m.id ?? ''))).filter((m): m is (typeof here)[number] => !!m);
  if (!picked.length) return { status: 400, body: { error: 'Tick the models to back up first.' } };
  return queueFor(k, picked.map(m => ({ driveId: k.id, kind: m.kind, id: m.id, name: m.name, bytes: m.bytes })), auto, via);
}

/** Puts backups to this PC's drive `k` on the queue, when they fit (counting what waits for it already). */
async function queueFor(k: BackupDrive, all: Waiting[], auto = false, via?: HistoryHow): Promise<{ status: number; body: Record<string, unknown> }> {
  // Asked by Auto backups: one refused for what is on the drive is passed over until it changes. Asked by hand: tried again.
  const held: string[] = [];
  const items: Waiting[] = [];
  for (const m of all) {
    const why = auto ? await refusals.still(k.id, m) : '';
    if (!auto) refusals.forget(k.id, m);
    if (why) held.push(`${m.name} (${why})`);
    else items.push(m);
  }
  if (!items.length && held.length) return { status: 409, body: { error: `Not tried again until ${k.name} changes: ${held.join('; ')}.` } };
  const { out } = await placed(true);
  const o = out.find(x => x.k.id === k.id);
  if (!o?.at || !o.drive) return { status: 409, body: { error: `${k.name} is not plugged in.` } };
  const have = ((await readDriveList(o.at))?.list ?? []).map(e => ({ name: e.name, bytes: e.bytes }));
  const waiting = job.queue.filter(q => q.driveId === k.id && !q.to).map(q => ({ name: q.name, bytes: q.bytes ?? 0 }));
  // This PC's own models on the drive's disk already: in its models folder they are listed in place and take no room;
  // elsewhere on that disk they are left out, as a copy there would not be a backup.
  const serials = await diskSerials();
  const whereOf = (m: Waiting) => (m.from ? '' : placeFor(m.kind, m.id, o.at!, serials)?.where ?? '');
  const skipped = items.filter(m => whereOf(m) === 'disk');
  const go = items.filter(m => whereOf(m) !== 'disk');
  const sameDisk = skipped.length ? ` ${skipped.map(m => m.name).join(', ')} ${skipped.length === 1 ? 'is' : 'are'} elsewhere on the same disk as ${o.at}, so a copy there would not be a backup: skipped.` : '';
  if (!go.length) return { status: 409, body: { error: sameDisk.trim() } };
  const fit = fitOf([...waiting, ...go.map(m => ({ name: m.name, bytes: whereOf(m) === 'in' ? 0 : m.bytes ?? 0 }))], roomOf(o.drive.free), have);
  if (!fit.fits) return { status: 409, body: { error: fit.why } };
  const add = countOnce(go.map(m => ({ ...m, bytes: m.bytes ?? 0, how: via ?? (auto ? 'auto' as const : 'hand' as const) }))).items.filter(m => !job.queue.some(q => q.driveId === k.id && q.kind === m.kind && q.id === m.id));
  job.queue.push(...add);
  keepQueue();
  void pump();
  helloAt = 0;
  return { status: 200, body: { said: `${add.length} model${add.length === 1 ? '' : 's'} waiting to be backed up on ${k.name} (${o.at}).${sameDisk}` } };
}

/** A linked PC that backups can be made on from here, with its wire; or the refusal. */
async function linkedPc(id: string): Promise<{ r: Awaited<ReturnType<typeof d.store.settings>>['remotes'][number] } | { status: number; body: Record<string, unknown> }> {
  const r = (await d.store.settings()).remotes.find(x => x.id === id);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  if (r.role === 'guest') return { status: 403, body: { error: "You are a guest on that PC: its drives are its owner's." } };
  const h = lastHello(r.id);
  const why = linkedBackupWhy({ name: r.name, ok: !!h, can: h?.can, backupDrives: h?.backupDrives, allow: h?.allow });
  if (why) return { status: 409, body: { error: why } };
  return { r };
}

/** Asks linked PC `id` at a backup door; its drives as it answers are kept for the page. */
async function askLinked(id: string, door: string, body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const got = await linkedPc(id);
  if ('status' in got) return got;
  try {
    const a = await wireFor(got.r).ask(door, body);
    if (Array.isArray(a.drives)) linkedFresh.set(got.r.id, { at: Date.now(), drives: a.drives as HelloBackupDrive[] });
    return { status: 200, body: { ...a, said: String(a.said ?? '').replace(/\bthis PC\b/g, `"${got.r.name}"`) } };
  } catch (e) {
    const { status, said } = e as { status?: number; said?: string };
    return { status: status === 403 || status === 404 || status === 400 ? status : 409, body: { error: said ? `"${got.r.name}": ${said}` : (e as Error).message } };
  }
}

/**
 * POST /api/backups/copy { drive, pc?, models: [{ kind, id }] }: each model backed up from the copy pickSource picks.
 * To this PC's drive: from here, or pulled from a linked PC. To a linked PC's drive (`pc`): that PC backs up its own
 * copy, or this PC sends its copy, or that PC pulls it straight from another linked PC.
 */
async function copyAsk(b: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const to = typeof b.pc === 'string' && b.pc && b.pc !== 'here' ? b.pc : 'here';
  const driveId = String(b.drive ?? '');
  const auto = b.auto === true;
  // Started by a new download or by Scan for models: said so in the history.
  const via: HistoryHow | undefined = b.via === 'download' || b.via === 'scan' ? b.via : undefined;
  const linked = await linkedView();
  const models = await allModels(linked);
  const want = (Array.isArray(b.models) ? b.models.slice(0, 500) : []) as Record<string, unknown>[];
  const picked = want.map(m => models.find(x => x.kind === (m?.kind === 'image' ? 'image' : 'chat') && x.id === String(m?.id ?? ''))).filter((m): m is (typeof models)[number] => !!m);
  if (!picked.length) return { status: 400, body: { error: 'Tick the models to back up first.' } };
  const nameOf = (pc: string) => linked.find(p => p.id === pc)?.name ?? 'a linked PC';
  const plan = picked.map(m => ({ m, src: pickSource(m.copies, to, pc => copyFromWhy(linked, pc)) }));
  const none = plan.filter(x => !x.src);
  const moving = movingNow();
  const fromHere = plan.find(x => x.src?.pc === 'here');
  if (moving && fromHere) return { status: 409, body: { error: lockWhy({ doing: 'backup', model: fromHere.m, moving }) } };
  if (none.length) return { status: 409, body: { error: `${none.map(x => x.m.name).join(', ')} cannot be copied now: ${[...new Set(none.flatMap(x => x.m.copies.map(c => copyFromWhy(linked, c.pc))).filter(Boolean))].join('; ') || 'no PC with it answers'}.` } };
  if (to === 'here') {
    const k = (await store.read()).find(v => v.id === driveId);
    if (!k) return { status: 404, body: { error: 'That backup drive is not known here.' } };
    const items: Waiting[] = plan.map(({ m, src }) => (src!.pc === 'here'
      ? { driveId, kind: m.kind, id: src!.id, name: m.name, bytes: m.bytes }
      : { driveId, kind: m.kind, id: src!.id, name: m.name, bytes: m.bytes, from: { how: 'link' as const, pc: src!.pc, name: nameOf(src!.pc) }, source: m.source.startsWith('not known') ? '' : m.source }));
    const r = await queueFor(k, items, auto, via);
    return r.status === 200 ? { status: 200, body: { ...(await view()), said: r.body.said } } : r;
  }
  // A drive on a linked PC: room as its hello says it, less what waits for it here and there.
  const p = linked.find(x => x.id === to);
  const drive = p?.drives.find(x => x.id === driveId);
  if (!p || !drive) return { status: 404, body: { error: 'That backup drive is not known on that PC (as far as this PC last heard).' } };
  if (p.why) return { status: 409, body: { error: p.why } };
  if (!drive.plugged || drive.room === null) return { status: 409, body: { error: `${drive.name} is not plugged in on "${p.name}".` } };
  const queued = [...job.queue.filter(q => q.to === to && q.driveId === driveId).map(q => ({ name: q.name, bytes: q.bytes ?? 0 })), ...(drive.copy?.waiting ?? []).map(name => ({ name, bytes: models.find(x => x.name === name)?.bytes ?? 0 }))];
  const fit = fitOf([...queued, ...picked.map(m => ({ name: m.name, bytes: m.bytes }))], drive.room, drive.list.map(e => ({ name: e.name, bytes: e.bytes })));
  if (!fit.fits) return { status: 409, body: { error: fit.why } };
  const said: string[] = [];
  // Its own copies: that PC backs them up itself, in one ask.
  const own = plan.filter(x => x.src!.pc === to);
  if (own.length) {
    const a = await askLinked(to, '/worker/backups-copy', { drive: driveId, ...(auto ? { auto } : {}), ...(via ? { via } : {}), models: own.map(x => ({ kind: x.m.kind, id: x.src!.id })) });
    if (a.status !== 200) return a;
    said.push(String(a.body.said ?? ''));
  }
  // This PC's copies: sent from here, one at a time on this PC's queue.
  const mine: typeof plan = [];
  for (const x of plan.filter(v => v.src!.pc === 'here' && !job.queue.some(q => q.to === to && q.driveId === driveId && q.id === v.src!.id))) {
    if (!auto) refusals.forget(driveId, x.m);
    else if (await refusals.still(driveId, x.m)) continue;
    mine.push(x);
  }
  if (mine.length) {
    job.queue.push(...mine.map(x => ({ driveId, kind: x.m.kind, id: x.src!.id, name: x.m.name, bytes: x.m.bytes, to })));
    void pump();
    said.push(`${mine.length} model${mine.length === 1 ? '' : 's'} waiting to be sent from this PC to ${drive.name} on "${p.name}".`);
  }
  // Another linked PC's copies: that PC copies each straight from it (a direct link for copying is made first when the pair has none).
  for (const x of plan.filter(v => v.src!.pc !== to && v.src!.pc !== 'here')) {
    const made = await copyLink(to, x.src!.pc);
    if (made) return made;
    const sums = await sumsHere(x.m.kind, x.m.name, x.src!.id);
    const a = await askLinked(to, '/worker/backups-copy', { drive: driveId, ...(auto ? { auto } : {}), ...(via ? { via } : {}), from: x.src!.pc, fromName: nameOf(x.src!.pc), kind: x.m.kind, model: x.src!.id, name: x.m.name, bytes: x.m.bytes, sums, source: x.m.source.startsWith('not known') ? '' : x.m.source });
    if (a.status !== 200) return a;
    said.push(String(a.body.said ?? ''));
  }
  return { status: 200, body: { ...(await view()), said: said.filter(Boolean).join(' ') } };
}

// ---- The backup doors on this PC, for a linked admin PC (src/jobrun/doors/backups.ts) ----

/** A model sent here into a backup drive's folder: its files there, checked; or why it cannot come. */
async function pushFiles(b: Record<string, unknown>): Promise<{ at: string; k: BackupDrive; files: { rel: string; name: string; path: string; bytes: number }[] } | string> {
  const p = await driveNow(text(b.drive, 200));
  if (typeof p === 'string') return p.replace(/^that backup drive was removed$/, 'that drive is not a backup drive here');
  const raw = Array.isArray(b.files) ? b.files.slice(0, 64) : [];
  const rels = Array.isArray(b.rels) ? b.rels.slice(0, 64) : [];
  if (!raw.length || raw.length !== rels.length) return 'no files were named';
  const files: { rel: string; name: string; path: string; bytes: number }[] = [];
  for (const [k, f] of (raw as Record<string, unknown>[]).entries()) {
    const rel = safeRel(rels[k]);
    const name = text(f?.name, 1000);
    const bytes = int(f?.bytes);
    if (!rel || rel.split('/').pop() !== name || !Number.isSafeInteger(bytes) || bytes <= 0 || (b.kind !== 'image' && !carry.safeModelFile(name))) return 'a file of that model was not named as a model file, so it was refused';
    files.push({ rel, name, path: join(backupsDirOf(p.at), ...rel.split('/')), bytes });
  }
  return { at: p.at, k: p.k, files };
}

/** The hash checks of models sent here, running or done, by drive and model name (followed by the PC that sent it). */
const checks = new Map<string, { checking: boolean; got: number; why: string; at: number }>();
/** Files being written by a send now, by whom, so two PCs never write one file together. */
const writing = new Map<string, { by: string; at: number }>();
/**
 * Files a send made whole here (by path: which PC, when): the only files a send that fails or is stopped may delete,
 * and only that PC's send. A file already whole on the drive before the send is never written by it, so never in here.
 */
const madeWhole = new Map<string, { by: string; at: number }>();

/**
 * Deletes the files of a send that failed: only those the send made whole, and never one a backup on the drive lists
 * (the drive's list not read: none, as what it lists could not be told).
 */
async function dropSent(got: { at: string; k: BackupDrive; files: { path: string }[] }, by: string, but?: { kind: string; name: string }): Promise<void> {
  const r = await listToWrite(got.at);
  if (r.why) return;
  const listed = listedBy(r.list?.list ?? [], got.at, but, takenOf(r.list));
  for (const x of got.files) {
    if (madeWhole.get(x.path)?.by !== by || listed.has(x.path.toLowerCase())) continue;
    madeWhole.delete(x.path);
    await rm(x.path, { force: true }).catch(() => undefined);
  }
}

async function pushDoor(b: Record<string, unknown>, who: { key: string; name: string }, piece?: Buffer): Promise<{ status: number; body: Record<string, unknown> }> {
  const op = String(b.op ?? (piece ? 'put' : ''));
  const got = await pushFiles(b);
  if (typeof got === 'string') return { status: 403, body: { error: `${got}.` } };
  const f = got.files[int(b.file)];
  if (op === 'offer') {
    // Refused before anything is written: the drive's list not read, or a different model of this name on the drive.
    const l = await listToWrite(got.at);
    const name = String(b.name ?? '').replace(/[^\w .()+,'[\]-]/g, '').slice(0, 200);
    // The sender's SHA-256s, when it sends them (an older TOMLIN does not): a same-size file of another model is refused now, not after it all came.
    const sums = Object.fromEntries(Object.entries((b.sums && typeof b.sums === 'object' ? b.sums : {}) as Record<string, unknown>).filter(([n, v]) => typeof v === 'string' && /^[0-9a-f]{64}$/i.test(v) && n.length < 300).map(([n, v]) => [n.toLowerCase(), String(v).toLowerCase()]));
    const clash = l.why || (await clashWhy(got.at, l.list?.list ?? [], { kind: b.kind === 'image' ? 'image' : 'chat', name, files: got.files.map(x => ({ rel: x.rel, bytes: x.bytes, sha256: sums[x.name.toLowerCase()] })) }, { taken: takenFilesOf(l.list), pre: true }));
    if (clash) return { status: 409, body: { error: `${clash}.`, clash: true } };
    const at = await Promise.all(got.files.map(async x => ((await carry.sizeOf(x.path)) === x.bytes ? x.bytes : Math.max(0, await carry.sizeOf(carry.partOf(x.path))))));
    const need = got.files.reduce((n, x, k) => n + x.bytes - Math.min(at[k], x.bytes), 0);
    const room = roomOf(await freeOn(backupsDirOf(got.at)).catch(() => 0));
    if (need > room) return { status: 507, body: { error: `there is not enough room on ${got.k.name} (it needs ${gbText(need)}, and there is room for ${gbText(room)}: 5 GB is kept free for the system).` } };
    for (const x of got.files) await mkdir(join(x.path, '..'), { recursive: true });
    return { status: 200, body: { have: at.every((n, k) => n === got.files[k].bytes), at } };
  }
  if (op === 'put') {
    if (!f || !piece) return { status: 400, body: { error: 'that piece is not part of the model.' } };
    if ((await carry.sizeOf(f.path)) === f.bytes) return { status: 409, body: { error: `${f.name} is already whole on ${got.k.name}.`, at: f.bytes } };
    // Another file at its place (another backup's, made since the offer, or a put with no offer): never written over,
    // as the offer would have refused it. Only a place with no file there yet takes pieces.
    if (await stat(f.path).then(() => true, () => false)) return { status: 409, body: { error: `${occupiedWhy([f.rel], 'the PC sending it')}.`, clash: true } };
    const w = writing.get(f.path);
    if (w && w.by !== who.key && Date.now() - w.at < 120_000) return { status: 409, body: { error: `another PC is sending that model to ${got.k.name} now.` } };
    writing.set(f.path, { by: who.key, at: Date.now() });
    const r = await carry.addPiece(carry.partOf(f.path), int(b.from), piece);
    if ('error' in r) return { status: 409, body: r };
    if (r.at > f.bytes) {
      await rm(carry.partOf(f.path), { force: true });
      return { status: 400, body: { error: 'more came than the file holds, so it was thrown away. Send it again.' } };
    }
    const done = r.at === f.bytes && (await carry.finish(carry.partOf(f.path), f.path, f.bytes));
    if (done) {
      writing.delete(f.path);
      for (const [k, v] of madeWhole) if (Date.now() - v.at > 86_400_000) madeWhole.delete(k);
      madeWhole.set(f.path, { by: who.key, at: Date.now() });
    }
    return { status: 200, body: { at: r.at, done } };
  }
  if (op === 'sum') {
    const from = int(b.from);
    const len = int(b.length);
    if (!f || !Number.isSafeInteger(from) || !Number.isSafeInteger(len) || from < 0 || len <= 0 || len > carry.SUM_RANGE || from + len > f.bytes) return { status: 400, body: { error: 'that range is not part of the model.' } };
    const have = await carry.sizeOf(f.path);
    if (have !== f.bytes) return { status: 404, body: { error: `${f.name} is not whole on ${got.k.name} (${have} of ${f.bytes} bytes).` } };
    // A range that failed the sender's check, narrowed down (carry.narrowDiff): its pieces' fingerprints, or a small range's bytes.
    const extra = await carry.sumDoorExtra(f.path, b, from, len);
    if (typeof extra === 'string') return { status: 400, body: { error: extra } };
    if (extra) return { status: 200, body: { ...extra, bytes: have } };
    // Read back from the drive itself where this system allows, not from the memory kept of a file just written.
    const s = await diskSumRange(f.path, from, len);
    return { status: 200, body: { sha256: s.sha256, bytes: have, disk: s.disk } };
  }
  if (op === 'drop') {
    // A send that was stopped: its unfinished parts go. One that did not check out (`whole`): the files it made whole
    // go too (never one that was whole here before it, nor one a backup on the drive lists).
    const mine = got.files.filter(x => {
      const w = writing.get(x.path);
      return !(w && w.by !== who.key);
    });
    for (const x of mine) {
      writing.delete(x.path);
      await rm(carry.partOf(x.path), { force: true }).catch(() => undefined);
    }
    if (b.whole === true) await dropSent({ ...got, files: mine }, who.key);
    return { status: 200, body: { ok: true } };
  }
  if (op === 'done' || op === 'state') {
    const e = (b.entry && typeof b.entry === 'object' ? b.entry : {}) as Record<string, unknown>;
    const name = String(e.name ?? '').replace(/[^\w .()+,'[\]-]/g, '').slice(0, 200);
    const key = `${got.k.id}|${name.toLowerCase()}`;
    const c = checks.get(key);
    if (op === 'state' || c?.checking) return c ? { status: 200, body: c.checking ? { checking: true, got: c.got } : c.why ? { why: c.why } : { said: `${name} is backed up on ${got.k.name}.`, drives: await helloDrives() } } : { status: 404, body: { error: 'no check of that model runs here.' } };
    for (const x of got.files) if ((await carry.sizeOf(x.path)) !== x.bytes) return { status: 409, body: { error: `${x.name} is not whole on ${got.k.name}: send it again.` } };
    const sums = Object.fromEntries(Object.entries((b.sums && typeof b.sums === 'object' ? b.sums : {}) as Record<string, unknown>).filter(([n, v]) => typeof v === 'string' && /^[0-9a-f]{64}$/i.test(v) && n.length < 300).map(([n, v]) => [n.toLowerCase(), String(v).toLowerCase()]));
    const now = { checking: true, got: 0, why: '', at: Date.now() };
    checks.set(key, now);
    const s = idleMove();
    const held = useFiles(got.at, got.files.map(x => x.rel));
    void (async () => {
      const h = await hashed(got.files, sums, s, undefined, `"${who.name}"`);
      if (typeof h === 'string') {
        await dropSent(got, who.key, { kind: b.kind === 'image' ? 'image' : 'chat', name });
        now.why = h;
        return;
      }
      // Not written in the list (held or damaged): the copy stays, and the next send carries on from it. The line of a
      // different model of this name: what this send made whole is deleted, that model's backup left as it is.
      const done = await record(got.at, got.k, {
        name, kind: b.kind === 'image' ? 'image' : 'chat', quant: quantOf(name), bytes: got.files.reduce((n, x) => n + x.bytes, 0), files: h.files, hf: h.hf,
        source: String(e.source ?? '').slice(0, 300) || 'none (only copy)', rel: got.files[0].rel.split('/').slice(0, -1).join('/'), from: String(e.from ?? who.name).slice(0, 60), at: new Date().toISOString(),
        ...(/^[\w./:@+-]{1,200}$/.test(String(e.model ?? '')) ? { model: String(e.model) } : {}),
      }, 'sent');
      // The files this send made whole go, even when that line names them: they are not its model's.
      if (done.clash) await dropSent(got, who.key, { kind: b.kind === 'image' ? 'image' : 'chat', name });
      for (const x of got.files) if (madeWhole.get(x.path)?.by === who.key) madeWhole.delete(x.path);
      now.why = done.why;
      helloAt = 0;
    })().catch(x => { now.why = `it could not be checked here (${((x as Error).message || '').split('\n')[0].slice(0, 160)})`; }).finally(() => {
      held();
      now.checking = false;
      for (const [k, v] of checks) if (!v.checking && Date.now() - v.at > 3600_000) checks.delete(k);
    });
    return { status: 200, body: { checking: true, got: 0 } };
  }
  return { status: 400, body: { error: 'that backup order is not one this PC knows.' } };
}

/** A linked admin PC at a backup door of this PC (src/jobrun/doors/backups.ts: its tick and role checked there). */
export async function backupsDoor(p: string, b: Record<string, unknown>, who: { key: string; name: string }, o: { piece?: Buffer; peer?: () => carry.Wire | string }): Promise<{ status: number; body: Record<string, unknown> }> {
  if (p === '/worker/backups-text') {
    const t = await textOf(text(b.drive ?? 'all', 200));
    return t.status === 200 ? { status: 200, body: { text: t.text, file: t.file } } : { status: t.status, body: { error: t.text } };
  }
  if (p === '/worker/backups-push' || p === '/worker/backups-put') return pushDoor(b, who, o.piece);
  if (p === '/worker/backups-stop') {
    job.queue.length = 0;
    job.ac?.abort();
    return { status: 200, body: { said: 'Stopped.', drives: await helloFresh() } };
  }
  if (p === '/worker/backups-drive') {
    const r = await driveChange(b, false);
    if (r.status !== 200) return r;
    return { status: 200, body: { said: String(r.body.said ?? ''), drives: await helloFresh(), ...(r.body.said ? { noted: `changed a backup drive here: ${String(r.body.said)}` } : {}) } };
  }
  if (p === '/worker/backups-copy') {
    const driveId = text(b.drive, 200);
    let r: { status: number; body: Record<string, unknown> };
    if (o.peer) {
      const k = (await store.read()).find(v => v.id === driveId);
      if (!k) return { status: 404, body: { error: 'That backup drive is not known here.' } };
      const kind = oneOf(b.kind, ['chat', 'image'] as const, 'chat');
      const model = typeof b.model === 'string' ? b.model.slice(0, 300) : '';
      const name = String(b.name ?? '').replace(/[^\w .()+,'[\]-]/g, '').slice(0, 200);
      const bytes = int(b.bytes);
      if (!model || !name || !Number.isSafeInteger(bytes) || bytes <= 0) return { status: 400, body: { error: 'no model was named.' } };
      const sums = Object.fromEntries(Object.entries((b.sums && typeof b.sums === 'object' ? b.sums : {}) as Record<string, unknown>).filter(([, v]) => typeof v === 'string' && /^[0-9a-f]{64}$/i.test(v)).map(([n, v]) => [n.toLowerCase(), String(v).toLowerCase()]));
      const fromName = text(b.fromName ?? 'another PC', 60);
      r = await queueFor(k, [{ driveId, kind, id: model, name, bytes, from: { how: 'peer', pc: text(b.from, 100), name: fromName, wire: o.peer }, sums, source: text(b.source, 300) }], b.auto === true, b.via === 'download' || b.via === 'scan' ? b.via : undefined);
    } else r = await queueOwn(driveId, b.models, b.auto === true, b.via === 'download' || b.via === 'scan' ? b.via : undefined);
    if (r.status !== 200) return r;
    return { status: 200, body: { said: String(r.body.said ?? ''), drives: await helloFresh(), noted: `asked for a backup here: ${String(r.body.said ?? '')}` } };
  }
  return { status: 404, body: { error: 'Not found.' } };
}

/**
 * The two jobs on this PC's own drives that are not copies between PCs, for the top bar's activity chip and the Network
 * activity window (dlchip.js): a move between this PC's drives, and a model backed up to one of its backup drives. Read
 * from memory only, no drive is read, so the page can ask every few seconds. null for each that is not running.
 */
export async function activityHere() {
  const m = moveNow();
  const s = job.state;
  const to = job.now && !job.now.to ? (await store.read().catch(() => [])).find(v => v.id === job.now?.driveId)?.name ?? '' : '';
  return {
    move: m?.state === 'moving' ? { now: m.now, got: m.got, bytes: m.bytes, to: m.to } : null,
    backup: s.state === 'moving' && job.now && !job.now.to ? { now: s.now || job.now.name, got: s.got, bytes: s.bytes, to, waiting: job.queue.filter(q => !q.to).length } : null,
  };
}

export const backupsGet: Routes = {
  '/api/activity/here': async ({ res }) => json(res, 200, await activityHere()),
  // ?fresh=1: the drives read afresh (one plugged in since).
  // ?quick=1: at once, each backup drive as last read and marked `reading`; ?drive=<id>: that one drive read now.
  '/api/backups': async ({ res, url }) => {
    const one = url.searchParams.get('drive');
    if (one !== null) return json(res, 200, { drive: await oneDriveView(one) });
    return json(res, 200, await view(url.searchParams.get('fresh') === '1', url.searchParams.get('quick') === '1'));
  },
  // ?drive=<id> or all [&pc=<a linked PC's id>]; the browser saves it (it asks where). "all" takes every PC's backup drives.
  '/api/backups/text': async ({ res, url }) => {
    const drive = String(url.searchParams.get('drive') ?? 'all');
    const pc = String(url.searchParams.get('pc') ?? '');
    let t: { status: number; text: string; file: string };
    if (pc && pc !== 'here') {
      const a = await askLinked(pc, '/worker/backups-text', { drive });
      t = a.status === 200 ? { status: 200, text: String(a.body.text ?? ''), file: String(a.body.file ?? 'TOMLIN-backups.txt').replace(/[^\w.-]+/g, '-') } : { status: a.status, text: String(a.body.error ?? 'The file was not made.'), file: '' };
    } else {
      t = await textOf(drive);
      if (drive === 'all') {
        // Each linked PC with backup drives adds its own (one that cannot be asked now says so).
        const parts = t.status === 200 ? [t.text] : [];
        for (const p of (await linkedView()).filter(x => x.drives.length)) {
          const a = await askLinked(p.id, '/worker/backups-text', { drive: 'all' });
          parts.push(a.status === 200 ? String(a.body.text ?? '') : `TOMLIN backups on "${p.name}"\r\nNot read now: ${String(a.body.error ?? 'it did not answer')}\r\n`);
        }
        t = parts.length ? { status: 200, text: parts.join('\r\n'), file: 'TOMLIN-backups-all.txt' } : t;
      }
    }
    res.writeHead(t.status, { 'content-type': 'text/plain; charset=utf-8', ...(t.file ? { 'content-disposition': `attachment; filename="${t.file}"` } : {}), 'x-content-type-options': 'nosniff' });
    res.end(t.text);
  },
};

export const backupsPost: Routes = {
  // {do: 'add', drive: 'F:', name?} | {do: 'name', id, name} | {do: 'auto', id, auto?, cap?} | {do: 'remove', id}; pc: a linked PC's (asked there).
  '/api/backups/drive': async ({ res, b }) => {
    if (typeof b.pc === 'string' && b.pc && b.pc !== 'here') {
      const a = await askLinked(b.pc, '/worker/backups-drive', b);
      return json(res, a.status, a.status === 200 ? { ...(await view()), said: a.body.said } : a.body);
    }
    const r = await driveChange(b);
    return json(res, r.status, r.body);
  },
  // {drive: <id>, pc?, models: [{kind, id}]}: queued, one backup at a time; followed in GET /api/backups `copy` (and a linked PC's drive's `copy`).
  '/api/backups/copy': async ({ res, b }) => {
    const r = await copyAsk(b);
    return json(res, r.status, r.body);
  },
  // {pc?}: this PC's queue emptied and the one running stopped; or a linked PC's.
  '/api/backups/stop': async ({ res, b }) => {
    if (typeof b.pc === 'string' && b.pc && b.pc !== 'here') {
      const a = await askLinked(b.pc, '/worker/backups-stop', {});
      return json(res, a.status, a.status === 200 ? await view() : a.body);
    }
    job.queue.length = 0;
    job.ac?.abort();
    // Stopped: nothing carries on after a restart either.
    void updateData<unknown[]>(QUEUE, [], () => []).catch(notSaved('backup queue', QUEUE));
    return json(res, 200, await view());
  },
};
