// Model storage (Settings): every PC on a row, each drive a box with its free space and the models on it. This PC's
// models are placed by their files' drive; a linked PC's by the drive its hello says for each ("modelDrives", 2.2.66
// on; an older TOMLIN's models are shown under its models drive, marked as not known for sure). The page moves and
// copies with the doors that exist (send, move, copy, a direct copy between two linked PCs, this PC's Move to a drive);
// a drop on a drive that is not where that PC keeps new models first makes it so (/api/storage/models-drive here,
// /api/network/models-where there).
import { assignedTo } from '../assigned.ts';
import { type MapBackup, type MapLock, backingUp, hooks as backupHooks, lockWhy } from '../backuphooks.ts';
import { driveHereNow, driveOf, driveSpeed, type DriveKind, type DriveSpeed } from '../modelhome.ts';
import { heldRefresh, inTorrents, makeTorrentDir, torrentDrives } from '../torrentdirs.ts';
import { copyFrom, moveTo, removeModelOn, sendTo, transfers, wireFor } from './copies.ts';
import { modelsWhereOn } from './storage.ts';
import { peerHooks } from './node.ts';
import { drivesHere } from './storage.ts';
import { d } from './shared.ts';
import { lastHello, missedLast } from './links.ts';
import type { DriveMove } from '../jobrun.ts';
import { storageView } from './storage.ts';
import { log, notSaved } from '../log.ts';
import { pcLogId } from '../pclog.ts';

/**
 * `copy`: another whole copy of the same file on this drive (the same name and size), beside the one TOMLIN lists, moves,
 * deletes and backs up, which is on drive `of`. Shown so each drive's box says what it holds; a load may use it (the
 * fastest copy is loaded, src/models.ts loadPath), but nothing on the page acts on it.
 */
export interface MapModel { kind: 'chat' | 'image'; id: string; name: string; bytes: number; guess?: boolean; seeding?: boolean; out?: { move: boolean; to: string; done: number | null; queued?: number }; use?: ModelUse; copy?: true; of?: string;
  /** A split model with a part missing on that drive: it cannot be loaded, moved or copied (K4). */ incomplete?: true;
  /** A backup on that drive (its backup drive's list names it): copied, never deleted or moved off. */ locked?: MapLock }
/**
 * Who a model is for, for Model storage's dots: `loaded` (in that PC's memory now: its files are in use, red), and the
 * hires it is given to (yellow when not loaded). `id`: one of this PC's hires (their chat can be opened, their model
 * changed); none: a hire of that linked PC's own.
 */
export interface ModelUse { loaded?: true; busy?: true; hires: { id?: string; name: string; as: string[] }[] }
/** A model on its way to a drive (started from Model storage): shown greyed with how far it is, its room held. */
export interface MapPending { id: string; kind: 'chat' | 'image'; key: string; name: string; bytes: number; done: number | null; failed: string; via: string; queued?: number; retry?: boolean; /** No word from the PC it goes to for a while: said, while it is still counted as running there. */ quiet?: string }
export interface MapDrive { drive: string; label: string; total: number; free: number; home: boolean; /** How fast it is, and its measured load speed (bytes a second), when known. */ speed?: DriveSpeed; read?: number; torrents?: boolean; models: MapModel[]; pending?: MapPending[]; reserved?: number; /** A backup drive: the backups on it (marked "backup", never loaded from). */ backups?: MapBackup[]; backupDrive?: { id: string; name: string }; /** Files a send set aside in that PC's models folder on this drive after they failed its check (<name>.failed): never a model, deleted from here. */ failed?: { name: string; bytes: number }[] }
export interface MapPc { id: string; name: string; here: boolean; ok: boolean; why: string; drives: MapDrive[]; elsewhere: MapModel[]; torrentWhy: string; busy?: number; batch?: { n: number; of: number }; lastMove?: string }

/** The drive each model's first file is on, keyed "chat:<id>" / "image:<id>" (a model with no file here is left out). */
export function drivesOfModels(models: { kind: string; id: string }[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of models) {
    if (m.kind !== 'chat' && m.kind !== 'image') continue;
    const f = pathsOf(m)?.[0];
    const drive = f ? driveOf(f) : '';
    if (/^[A-Za-z]:$/.test(drive)) out[`${m.kind}:${m.id}`] = drive.toUpperCase();
  }
  return out;
}

/**
 * The other drives that hold a whole copy of each chat model's first file too, keyed as drivesOfModels (a model on one
 * drive only is left out): from the last listing of the models folders, no look at the disk. A server without
 * chatCopies gives none, and each model is shown on its one drive as before.
 */
export function copyDrivesOfModels(models: { kind: string; id: string }[], main: Record<string, string> = drivesOfModels(models)): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!d.carry.chatCopies) return out;
  for (const m of models) {
    if (m.kind !== 'chat') continue;
    const key = `chat:${m.id}`;
    const first = (main[key] ?? '').toUpperCase();
    const others = [...new Set(d.carry.chatCopies(m.id).map(p => driveOf(p).toUpperCase()).filter(x => /^[A-Z]:$/.test(x) && x !== first))];
    if (others.length) out[key] = others;
  }
  return out;
}

/** The models kept for seeding (a file in a torrents folder), keyed "chat:<id>" / "image:<id>". */
export function seedingOf(models: { kind: string; id: string }[]): string[] {
  return models.filter(m => (m.kind === 'image' || m.kind === 'chat' ? pathsOf(m) : null)?.some(f => inTorrents(f))).map(m => `${m.kind}:${m.id}`);
}

/**
 * A model's file paths for the hello: a chat model's as last listed, never read from the disk on TOMLIN's thread (a
 * folder read and a size per part, for every model, waited behind a big load from the same disk); a picture model's as
 * its registry keeps them. A server without chatPaths reads the folder as before.
 */
function pathsOf(m: { kind: string; id: string }): string[] | null {
  if (m.kind === 'image') return d.carry.pictureFiles(m.id)?.map(f => f.path) ?? null;
  return d.carry.chatPaths ? d.carry.chatPaths(m.id) : d.carry.chatFiles(m.id)?.map(f => f.path) ?? null;
}

/** Marks each drive that has a torrents folder, and each model kept for seeding. */
function withTorrents(p: Pick<MapPc, 'drives' | 'elsewhere'>, drives: string[], seeding: string[]): Pick<MapPc, 'drives' | 'elsewhere'> {
  // Said of the listed copy only: another copy of the file on another drive is not the torrent's.
  const seed = (m: MapModel): MapModel => (!m.copy && seeding.includes(`${m.kind}:${m.id}`) ? { ...m, seeding: true } : m);
  return { drives: p.drives.map(x => ({ ...x, torrents: drives.includes(x.drive.toUpperCase()), models: x.models.map(seed) })), elsewhere: p.elsewhere.map(seed) };
}

/**
 * Puts each model in its drive's box; a drive not in the PC's list (unplugged, or a Linux path) goes in `elsewhere`.
 * `also`: the other drives that hold a whole copy of a model too (copyDrivesOfModels, or a linked PC's hello): the model
 * is shown in each of their boxes as well, marked `copy` (the copy TOMLIN acts on stays the one in `where`).
 */
export function placeModels(drives: { drive: string; label: string; total: number; free: number; kind?: DriveKind | 'nvme'; read?: number }[], home: string, models: MapModel[], where: Record<string, string>, sure: boolean, also: Record<string, string[]> = {}): Pick<MapPc, 'drives' | 'elsewhere'> {
  const boxes: MapDrive[] = drives.map(x => {
    // NVMe, SSD, hard disk or very slow (src/modelhome.ts driveSpeed); a PC before 2.3.2 says neither, and gets no word.
    const speed = driveSpeed(x.kind, x.read);
    return { drive: x.drive, label: x.label, total: x.total, free: x.free, home: x.drive.toUpperCase() === home.toUpperCase(), models: [], ...(speed ? { speed } : {}), ...(x.read ? { read: x.read } : {}) };
  });
  const elsewhere: MapModel[] = [];
  for (const m of models) {
    const said = where[`${m.kind}:${m.id}`];
    const drive = said ?? (sure ? '' : home);
    const box = boxes.find(b => b.drive.toUpperCase() === drive.toUpperCase());
    if (box) box.models.push(said ? m : { ...m, guess: true });
    else elsewhere.push(m);
    // Its other copies: only beside a drive that is known for sure, each drive's box once.
    if (!said) continue;
    for (const x of also[`${m.kind}:${m.id}`] ?? []) {
      const other = boxes.find(b => b.drive.toUpperCase() === x.toUpperCase());
      if (!other || other === box || other.models.some(y => y.kind === m.kind && y.id === m.id)) continue;
      // What is under way for the listed copy (a move, a copy out) is not this copy's.
      const { out: _out, ...rest } = m;
      other.models.push({ ...rest, copy: true, of: said.toUpperCase() });
    }
  }
  for (const b of boxes) b.models.sort((a, z) => a.name.localeCompare(z.name));
  return { drives: boxes, elsewhere };
}

// ---- Copies and moves on their way (started from Model storage) ----

/**
 * Each copy or move started from Model storage, until its model shows on the drive it was sent to (or it fails, or 12
 * hours pass). `via`: 'transfer' (this PC's own copy, send or move: `ref` is its transfer), 'peer' (a direct copy between
 * two linked PCs: `from` is the source), 'move' (between two drives of one PC: no progress is told, only that it runs).
 */
interface Going { id: string; lane: string; pc: string; drive: string; fromDrive: string; move: boolean; kind: 'chat' | 'image'; key: string; name: string; bytes: number; via: 'transfer' | 'peer' | 'move'; ref: string; from: string; at: number; failedAt?: number; failed?: string; model: string; removing?: boolean; removed?: boolean; proved?: string[]; op?: QueueOp; seenAt?: number; before?: string; fresh?: boolean; logged?: boolean; heardAt?: number; doneAt?: number; quiet?: string; lastDone?: number }
const going: Going[] = [];
let goingN = 0;
const GOING_MS = 12 * 3600_000;
/** A move between two linked PCs with no word that its copy came in checked: held this long, then said, never deleted. */
const UNCONFIRMED_MS = 10 * 60_000;
/** A move between one PC's drives that its PC no longer reports moving (it restarted): shown failed this long after it was last seen moving, or after it started. */
const LOST_MOVE_MS = 10 * 60_000;

/** The same model on two PCs: its kind and file name (as the page's keyOf). */
export const keyOfModel = (kind: string, id: string) => `${kind}:${String(id).replace(/\\/g, '/').split('/').pop()!.toLowerCase()}`;

/**
 * Whether one started takes the model away from where it was: a move, not a copy. One between one PC's drives goes the
 * 'move' way whether it moves or copies; a copy there says so (move: false, or keep: true, as the PC was asked), so it
 * is shown and logged as a copy, not "moving to" (L5).
 */
export const movesOf = (via: 'transfer' | 'peer' | 'move', b: { move?: unknown; keep?: unknown }): boolean => b.keep !== true && (b.move === true || (via === 'move' && b.move !== false));

/** POST /api/storage/going { pc, drive, kind, model, name, bytes, via, ref?, from?, move?, keep? }: the page started one. */
export function goingAdd(b: Record<string, unknown>, refused = '') {
  const via = b.via === 'peer' || b.via === 'move' ? b.via : 'transfer';
  const kind = b.kind === 'image' ? 'image' : 'chat';
  const bytes = Number(b.bytes);
  const g: Going = { id: `g${Date.now().toString(36)}${++goingN}`, lane: laneOf(via, String(b.pc ?? ''), String(b.from ?? '')), pc: String(b.pc ?? '').slice(0, 80), drive: String(b.drive ?? '').toUpperCase().slice(0, 2), fromDrive: String(b.fromDrive ?? '').toUpperCase().slice(0, 2), move: movesOf(via, b), kind, key: keyOfModel(kind, String(b.model ?? '')), name: String(b.name ?? '').slice(0, 200), bytes: Number.isFinite(bytes) && bytes > 0 ? bytes : 0, via, ref: String(b.ref ?? '').slice(0, 80), from: String(b.from ?? '').slice(0, 80), at: Date.now(), model: String(b.model ?? '').slice(0, 300) };
  if (!/^[A-Z]:$/.test(g.drive) || !g.pc) return { status: 400, body: { error: 'Which PC and drive?' } };
  // A move between drives with no id to go by: the report its PC gave before it started is the move before it.
  if (via === 'move') {
    const dm = driveMoveOf(g.pc);
    if (dm && dm.state !== 'moving') g.before = reportKey(dm);
  }
  // `refused`: a queued one that did not start (pump): shown failed with why, and logged as refused, never as started (MS-04).
  if (refused) Object.assign(g, { failedAt: Date.now(), failed: refused });
  going.push(g);
  if (going.length > 200) going.splice(0, going.length - 200);
  // Said in this PC's log as well, so a move started here can be followed afterwards (only the PCs it ran on said it).
  const where = (id: string) => (id === 'here' ? 'this PC' : pcLogId(id, `linked PC ${id}`));
  const what = `${g.move ? 'Move' : 'Copy'} of ${g.name || g.model}`;
  const route = `${g.from ? `from ${where(g.from)}${g.fromDrive ? ` ${g.fromDrive}` : ''} ` : ''}to ${where(g.pc)} ${g.drive}`;
  if (refused) log.warn('storage', `${what} ${route} did not start: ${refused}`);
  else log.info('storage', `${what} started: ${route}.`);
  // A move between PCs ends with a delete that runs from goingNow: the turn runs until it is done (J2-30).
  pumpOn();
  return { status: 200, body: { id: g.id } };
}

/** How far each one is (null: not told), and why it failed; the ones that have arrived, failed long ago or are too old go. */
async function goingNow(pcs: MapPc[]): Promise<{ to: Map<string, MapPending[]>; from: Map<string, NonNullable<MapModel['out']>> }> {
  const now = Date.now();
  const ts = transfers.view();
  const out = new Map<string, MapPending[]>();
  const from = new Map<string, NonNullable<MapModel['out']>>();
  // A direct copy between two linked PCs is asked how it stands, all at once (each ask may wait 20 s for a PC that went
  // off, and the page waited for them one after another, MS-03). One that failed is not asked again, and one to a PC
  // that missed its last hello is taken as no word without asking.
  const asks = new Map<Going, Promise<{ status: number; body: unknown } | null>>();
  for (const g of going) {
    if (g.via !== 'peer' || g.failedAt) continue;
    asks.set(g, missedLast(g.pc) ? Promise.resolve(null) : peerHooks.copy({ from: g.from, to: g.pc, action: 'state', copy: g.ref }).catch(() => null));
  }
  for (let i = going.length - 1; i >= 0; i--) {
    const g = going[i];
    const pc = pcs.find(p => p.id === g.pc);
    const there = pc?.drives.find(x => x.drive.toUpperCase() === g.drive)?.models.some(m => keyOfModel(m.kind, m.id) === g.key) ?? false;
    let done: number | null = null;
    // Arrived and nothing says it still runs: done (a move between drives tells no progress; a transfer can be gone after a restart).
    let state = there ? 'done' : 'working';
    let moved = false;
    let checked = false;
    let hashed = false;
    let said = '';
    if (g.via === 'transfer') {
      const t = ts.find(x => x.id === g.ref);
      if (t) ({ state, said } = t), (done = t.bytes > 0 ? Math.round((t.done / t.bytes) * g.bytes) : 0);
      // A transfer that ended well is finished even when the model is not on that drive: that PC had it already on
      // another drive (checked byte for byte, nothing sent). Held as "working" until it showed on the drive, it stopped
      // the queue behind it for hours (19 Dec 2026).
      if (t && state === 'done' && !there) moved = true;
    } else if (g.via === 'peer') {
      // null: no answer (not asked again once failed, or that PC is not answering now).
      const r = g.failedAt ? null : await (asks.get(g) ?? Promise.resolve(null));
      const pc = r?.status === 200 ? (r.body as { peerCopy?: { transfer?: { done?: number; bytes?: number; state?: string; said?: string; copy?: string } | null; checked?: { copy?: string; files?: unknown; hashed?: unknown } | null; kept?: { copy?: string; risk?: unknown } | null } } | undefined)?.peerCopy : undefined;
      const t = pc?.transfer;
      // Only an answer for this very copy counts (an older PC answers with its latest copy, whichever it was).
      const mine = !!t && (!t.copy || t.copy === g.ref);
      if (t && mine) {
        state = String(t.state ?? 'working');
        said = String(t.said ?? '');
        done = t.bytes ? Math.round(((t.done ?? 0) / t.bytes) * g.bytes) : 0;
        g.lastDone = done;
      }
      // No answer: how far it was when last heard.
      if (!pc && g.lastDone !== undefined) done = g.lastDone;
      checked = !!g.ref && pc?.checked?.copy === g.ref;
      // L6: the PC it went to held each file's whole SHA-256 against the first PC's download record (and the published
      // files) before it said checked. An older TOMLIN there does not: its word alone deletes nothing.
      hashed = checked && pc?.checked?.hashed === true;
      const kept = !!g.ref && pc?.kept?.copy === g.ref ? String(pc.kept.risk ?? '').slice(0, 300) : '';
      // The files that copy proved, by name: the first PC deletes only those (an older PC there does not say them).
      if (checked && Array.isArray(pc?.checked?.files)) g.proved = (pc.checked.files as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, 64);
      const toName = pcs.find(p => p.id === g.pc)?.name ?? 'the PC it went to';
      const fromName = pcs.find(p => p.id === g.from)?.name ?? 'the first PC';
      // Word of this copy: it runs there, or came in. The quiet time counts from the last such word, not from the start,
      // and a word clears what a quiet spell said (MS-02: one missed answer after 10 minutes failed a running move for good).
      if (mine || checked || kept) g.heardAt = now;
      delete g.quiet;
      if (!pc && !g.failedAt && now - (g.heardAt ?? g.at) > UNCONFIRMED_MS) {
        // No answer is not a failure: it may still run there. Said on its row, its lane and room still held (a second
        // copy to that PC no longer starts beside it), and Stop still works. Nothing is deleted on no word.
        g.quiet = `No word from ${toName} for ${Math.floor((now - (g.heardAt ?? g.at)) / 60_000)} minutes${g.move ? `: nothing was deleted from ${fromName}` : ''}. It may still be copying there; this clears when ${toName} answers.`;
      }
      if (g.move) {
        if (kept && !g.failedAt) {
          Object.assign(g, { failedAt: now, failed: `copied, and it matched the file on ${fromName} range by range, but it was not deleted from ${fromName}: ${kept}. Check both before you delete either.` });
          log.warn('storage', `Move of ${g.name || g.model}: kept on ${pcLogId(g.from, fromName)}: ${kept}`);
        } else if (checked && !hashed && !g.failedAt) {
          Object.assign(g, { failedAt: now, failed: `copied and checked range by range, but ${toName} runs an older TOMLIN that does not hold the copy against the SHA-256 written down at download, so nothing was deleted from ${fromName}. Update TOMLIN on ${toName}, or delete the first copy by hand once you have checked it.` });
        }
        // A move deletes from the first PC: it is done only when the PC it went to says this copy came in checked.
        if (checked && hashed) state = 'done';
        else if (state === 'done' || (state === 'working' && !mine)) {
          // Listed there, said done, or not known there: held, and after a while said, never taken as done.
          if (state === 'done') g.doneAt ??= now;
          if (pc && !g.failedAt) {
            if (state === 'done' && now - g.doneAt! > UNCONFIRMED_MS) Object.assign(g, { failedAt: now, failed: `copied, but ${toName} has not said it came in whole and checked, so nothing was deleted from ${fromName}. Check it there, then delete the first copy by hand.` });
            else if (state !== 'done' && now - (g.heardAt ?? g.at) > UNCONFIRMED_MS) Object.assign(g, { failedAt: now, failed: `${toName} answers but no longer knows this copy (it may have restarted part way), so nothing was deleted from ${fromName}. Retry carries on from what came in there.` });
          }
          state = 'working';
        }
      }
    }
    if (g.via === 'move') {
      // A move between one PC's drives runs there: how far it is, and what stayed and why, come in its hello. A report
      // naming this move's id counts at once; one with no id (an older TOMLIN) after 30 seconds, as before.
      const dm = moveReport(g);
      const sure = !!dm?.id && dm.id === g.ref;
      if (dm?.state === 'moving') {
        state = 'working';
        done = dm.bytes ? Math.round((dm.got / dm.bytes) * g.bytes) : 0;
        g.seenAt = now;
      } else if (dm && dm.state === 'done' && !dm.skipped.length && (sure || now - g.at > 30_000)) {
        // Every file moved: done, even before that PC's list shows it on the new drive (its next hello does).
        state = 'done';
        moved = true;
      } else if (dm && !there && (sure || now - g.at > 30_000)) {
        state = 'failed';
        said = dm.skipped.length ? dm.skipped.map(x => `${x.name}: ${x.why}`).join('; ') : dm.said;
      } else if (!there && now - (g.seenAt ?? g.at) > LOST_MOVE_MS) {
        // Its PC says no move of it runs (it restarted, or moved something else since): not left "working" for hours.
        state = 'failed';
        said = lostMoveSaid(g, pc?.name);
      }
    }
    // A move between two linked PCs: copied straight across and checked there, then deleted from the PC it came from.
    // Held on show (still "working") until that delete has answered.
    if (g.via === 'peer' && g.move && checked && hashed && state === 'done' && !g.removed && !g.failedAt) {
      if (!g.removing) {
        g.removing = true;
        const fromName = pcs.find(p => p.id === g.from)?.name ?? 'the first PC';
        void removeModelOn({ pc: g.from, kind: g.kind, id: g.model, ...(g.proved ? { files: g.proved } : {}) }).then(r => {
          if (r.status === 200) {
            g.removed = true;
            log.info('storage', `Move of ${g.name || g.model}: deleted from ${pcLogId(g.from, fromName)} once the copy on ${pcLogId(g.pc, pcs.find(p => p.id === g.pc)?.name ?? 'the other PC')} ${g.drive} was checked.`);
          } else Object.assign(g, { failedAt: Date.now(), failed: `copied and checked, but not deleted from ${fromName}: ${String((r.body as { error?: unknown }).error ?? 'it was refused')} Select it there and press Delete.` });
        }, e => Object.assign(g, { failedAt: Date.now(), failed: `copied and checked, but not deleted from ${fromName}: ${(e as Error).message}` }));
      }
      state = 'working';
      done = g.bytes;
    }
    if ((state === 'failed' || state === 'stopped') && !g.failedAt) {
      Object.assign(g, { failedAt: now, failed: said || (state === 'stopped' ? 'Stopped.' : 'It failed.') });
      log.warn('storage', `${g.move ? 'Move' : 'Copy'} of ${g.name || g.model} to ${g.drive}: ${g.failed}`);
    }
    // Finished and checked: said once in the log, as the start and a failure are (outside audit G6, 17 Dec 2026).
    if (!g.failedAt && !g.logged && (there || moved) && state !== 'working') {
      g.logged = true;
      log.info('storage', there || g.via !== 'transfer'
        ? `${g.move ? 'Move' : 'Copy'} of ${g.name || g.model} to ${pcLogId(g.pc, pc?.name ?? 'its PC')} ${g.drive} done and checked.`
        : `${g.move ? 'Move' : 'Copy'} of ${g.name || g.model} to ${pcLogId(g.pc, pc?.name ?? 'its PC')} ${g.drive}: ${said || 'done'}`);
    }
    // Still no word after 12 hours: shown failed with what it said, not taken off unseen.
    if (g.quiet && !g.failedAt && now - g.at > GOING_MS) {
      Object.assign(g, { failedAt: now, failed: g.quiet.replace(/ It may still be copying there;.*$/, ' Look on both PCs before you delete either copy.') });
      delete g.quiet;
      log.warn('storage', `${g.move ? 'Move' : 'Copy'} of ${g.name || g.model} to ${g.drive}: ${g.failed}`);
    }
    // A failed one stays on show, with its reason, until Retry or Cancel (or 12 hours): it went after 2 minutes, unseen.
    if (g.failedAt ? now - g.failedAt > GOING_MS : ((there || moved) && state !== 'working') || now - g.at > GOING_MS) {
      going.splice(i, 1);
      continue;
    }
    const k = `${g.pc}|${g.drive}`;
    // The copy it comes from: greyed there when it is a move (it goes from there once checked), marked when a copy.
    if (!g.failed && g.from) from.set(`${g.from}|${g.fromDrive}|${g.key}`, { move: g.move, to: g.from === g.pc ? g.drive : `${pc?.name ?? 'another PC'} ${g.drive}`, done: done === null ? null : Math.floor((done / Math.max(1, g.bytes)) * 100) });
    out.set(k, [...(out.get(k) ?? []), { id: g.id, kind: g.kind, key: g.key, name: g.name, bytes: g.bytes, done, failed: g.failed ?? '', via: g.via, ...(g.failed && g.op ? { retry: true } : {}), ...(g.quiet && !g.failed ? { quiet: g.quiet } : {}) }]);
  }
  return { to: out, from };
}

/** A PC's move between its own drives, now or last (this PC's own, or a linked PC's as its hello said). */
const driveMoveOf = (pc: string): DriveMove | null => (pc === 'here' ? d.driveMove?.() ?? null : lastHello(pc)?.driveMove ?? null);

/** A drive move's report as a whole: the same report again is the same move's. */
const reportKey = (dm: DriveMove) => JSON.stringify(dm);

/**
 * This move's report in its PC's hello: null when that PC reports none, or another move's. When both name a move id,
 * only the same id counts; without one, the report already there when this move started counts only once it changes.
 */
function moveReport(g: Going): DriveMove | null {
  const dm = driveMoveOf(g.pc);
  if (!dm) return null;
  if (dm.id && g.ref) return dm.id === g.ref && dm.to.toUpperCase().startsWith(g.drive) ? dm : null;
  if (g.before && !g.fresh) {
    if (reportKey(dm) === g.before) return null;
    g.fresh = true;
  }
  return dm.to.toUpperCase().startsWith(g.drive) ? dm : null;
}

/** Why a move between one PC's drives that its PC no longer reports is shown failed. */
const lostMoveSaid = (g: Going, pcName: string | undefined) =>
  `${pcName || 'That PC'} is no longer moving ${g.name || 'it'} (it may have restarted). Nothing was deleted there that was not copied and checked: look on both drives, then move it again if it is still where it was.`;

/** GET /api/storage/map. */
export async function modelMap(): Promise<{ pcs: MapPc[] }> {
  const pcs = await placedMap();
  await readQueue();
  // The queue is moved on behind: starting a move on another PC can take a while, and the page must not wait for it.
  void pump(pcs).catch(() => undefined);
  const { to: on, from } = await goingNow(pcs);
  // The ones still waiting their turn: shown on the drive they go to ("next", "queued"), their room held there too.
  const place = new Map<string, number>();
  for (const q of queue) {
    const n = (place.get(q.lane) ?? 0) + 1;
    place.set(q.lane, n);
    const k = `${q.pc}|${q.drive}`;
    on.set(k, [...(on.get(k) ?? []), { id: q.id, kind: q.kind, key: keyOfModel(q.kind, q.model), name: q.name, bytes: q.bytes, done: null, failed: '', via: q.op === 'drive' || q.op === 'driveCopy' ? 'move' : 'transfer', queued: n }]);
    const fk = `${q.fromPc}|${q.fromDrive}|${keyOfModel(q.kind, q.model)}`;
    if (!from.has(fk)) from.set(fk, { move: q.op === 'drive' || q.op === 'move' || q.op === 'copyMove' || q.op === 'peerMove', to: q.fromPc === q.pc ? q.drive : `${pcs.find(p => p.id === q.pc)?.name ?? 'another PC'} ${q.drive}`, done: null, queued: n });
  }
  for (const p of pcs) {
    let busy = 0;
    for (const x of p.drives) {
      for (const m of x.models) {
        const o = from.get(`${p.id}|${x.drive.toUpperCase()}|${keyOfModel(m.kind, m.id)}`);
        if (o) m.out = o;
      }
      const g = on.get(`${p.id}|${x.drive.toUpperCase()}`) ?? [];
      if (!g.length) continue;
      x.pending = g;
      // The room the ones still coming will take (what has arrived is in the free space already).
      x.reserved = g.filter(y => !y.failed).reduce((n, y) => n + Math.max(0, y.bytes - (y.done ?? 0)), 0);
      busy += g.filter(y => !y.failed && !y.queued).length;
    }
    if (busy) p.busy = busy;
    // "File transfer 2 of 7": how many were dropped for this PC since it was last idle, and which one runs now.
    const left = p.drives.reduce((n, x) => n + (x.pending ?? []).filter(y => !y.failed).length, 0);
    if (!left) batchOf.delete(p.id);
    else {
      const of = Math.max(batchOf.get(p.id) ?? 0, left);
      batchOf.set(p.id, of);
      p.batch = { n: Math.min(of, of - left + 1), of };
    }
    // The last move between its drives, when something stayed where it was: said with the reason.
    const dm = driveMoveOf(p.id);
    if (dm && dm.state !== 'moving' && dm.skipped.length) p.lastMove = `Last move between its drives: ${dm.said}`;
  }
  // The backups on each backup drive, from the drives' lists (src/server/backups.ts).
  await backupHooks.mapMarks?.(pcs).catch(() => undefined);
  return { pcs };
}

/** This PC's hires on any of `refs` (a model id here, or remote:<pc>:<id>), each once, with their ids. */
function mineOn(refs: string[]): ModelUse['hires'] {
  const out: ModelUse['hires'] = [];
  for (const h of d.staff.list()) {
    const as = [...new Set(refs.flatMap(ref => assignedTo([h], ref).flatMap(a => a.as)))];
    if (as.length) out.push({ id: h.id, name: h.name, as });
  }
  return out;
}

/** A model's use, or undefined when it is not loaded and no hire has it. Pure. */
export function useOf(o: { loaded: boolean; busy?: boolean; mine: ModelUse['hires']; theirs?: { name: string; as: string[] }[] }): ModelUse | undefined {
  const hires = [...o.mine, ...(o.theirs ?? []).map(t => ({ name: t.name, as: t.as }))];
  if (!o.loaded && !hires.length) return undefined;
  return { ...(o.loaded ? { loaded: true as const } : {}), ...(o.loaded && o.busy ? { busy: true as const } : {}), hires };
}

const inMemory = (state: string | undefined) => state === 'connected' || state === 'loading';

async function placedMap(): Promise<MapPc[]> {
  const { pcs } = await storageView();
  const out: MapPc[] = [];
  for (const p of pcs) {
    if (p.here) {
      // What qBittorrent's torrents hold, read again (at most every 20 s): those are marked seeding, never moved.
      await heldRefresh();
      const models: MapModel[] = [
        ...d.chatList().filter(m => !m.id.startsWith('ollama:')).map(m => ({ kind: 'chat' as const, id: m.id, name: m.name, bytes: m.bytes, ...(m.incomplete ? { incomplete: true as const } : {}) })),
        ...d.pictureModels().filter(m => m.installed).map(m => ({ kind: 'image' as const, id: m.id, name: m.name.replace(/\s*\(.*\)$/, ''), bytes: m.bytes ?? 0 })),
      ].map(m => {
        const loaded = m.kind === 'image' ? d.imagePane.view.model === m.id && inMemory(d.imagePane.view.state) : inMemory(d.runnerFor(m.id)?.view.state);
        const use = useOf({ loaded, mine: mineOn([m.id]) });
        return use ? { ...m, use } : m;
      });
      const main = drivesOfModels(models);
      out.push({ id: 'here', name: p.name, here: true, ok: true, why: '', torrentWhy: '', ...withTorrents(placeModels(p.drives, p.modelsDrive, models, main, true, copyDrivesOfModels(models, main)), torrentDrives(p.drives), seedingOf(models)) });
      continue;
    }
    const h = lastHello(p.id);
    const models: MapModel[] = (h?.models ?? []).filter(m => m.kind === 'chat' || m.kind === 'image').map(m => {
      // Loaded there (as its hello said), this PC's hires on it, and that PC's own (an older TOMLIN does not say them).
      const use = useOf({ loaded: m.loaded === true, busy: m.busy === true, mine: mineOn([`remote:${p.id}:${m.id}`, ...(m.loaded ? [`remote:${p.id}`] : [])]), theirs: m.assigned });
      return { kind: m.kind === 'image' ? 'image' as const : 'chat' as const, id: m.id, name: m.name, bytes: m.bytes ?? 0, ...(use ? { use } : {}), ...(m.incomplete ? { incomplete: true as const } : {}) };
    });
    const where = h?.modelDrives ?? {};
    const torrentWhy = !p.ok ? 'Not answering now' : !h?.can.includes('torrent-folder') ? 'Runs an older TOMLIN: update it to make a torrents folder from here' : p.modelsWhy;
    const placed = withTorrents(placeModels(p.drives, p.modelsDrive, models, where, Object.keys(where).length > 0, h?.modelCopyDrives ?? {}), h?.torrentDrives ?? [], h?.seeding ?? []);
    withFailed(placed.drives, p.modelsDrive, h?.failed ?? []);
    out.push({ id: p.id, name: p.name, here: false, ok: p.ok, why: p.ok ? p.modelsWhy : 'Not answering now', torrentWhy, ...placed });
  }
  return out;
}

/**
 * A linked PC's files set aside after a failed check (its hello's `failed`), put on the drive its models folder is on,
 * or its first drive when that one is not listed (a Linux node has no drive letters). Changes `drives`; none: nothing.
 */
export function withFailed(drives: MapDrive[], modelsDrive: string, failed: { name: string; bytes: number }[]): void {
  if (!failed.length || !drives.length) return;
  const x = drives.find(y => y.drive.toUpperCase() === (modelsDrive || '').toUpperCase()) ?? drives[0];
  x.failed = failed.map(f => ({ name: f.name, bytes: f.bytes }));
}

/** POST /api/storage/models-drive { drive }: new models on this PC go to that drive's TOMLIN\models from now on. */
export async function modelsDriveHere(b: Record<string, unknown>) {
  const drive = String(b.drive ?? '').toUpperCase();
  if (!/^[A-Z]:$/.test(drive)) return { status: 400, body: { error: 'Choose a drive first.' } };
  if (!d.modelsDrive) return { status: 409, body: { error: 'This PC cannot change where its models are kept from here.' } };
  return d.modelsDrive(drive);
}

/** POST /api/storage/torrent-folder { pc: 'here' | a linked PC's id, drive }: makes <drive>\TOMLIN\torrents there. */
export async function torrentFolderOn(b: Record<string, unknown>) {
  const drive = String(b.drive ?? '').toUpperCase();
  if (!/^[A-Z]:$/.test(drive)) return { status: 400, body: { error: 'Choose a drive first.' } };
  if (b.pc === 'here' || !b.pc) {
    const on = (await drivesHere()).find(x => x.drive.toUpperCase() === drive) ?? (await driveHereNow(drive));
    if (!on) return { status: 404, body: { error: `This PC has no drive ${drive} now.` } };
    const made = makeTorrentDir(drive, on.fs);
    if ('error' in made) return { status: 409, body: { error: made.error } };
    d.carry.onInstalled();
    return { status: 200, body: { dir: made.dir, said: `Made ${made.dir}. Save torrents there in qBittorrent.` } };
  }
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  if (r.role === 'guest') return { status: 403, body: { error: "You are a guest on that PC: its drives are its owner's." } };
  try {
    const a = await wireFor(r).ask('/worker/torrent-folder', { drive });
    return { status: 200, body: { dir: String(a.dir ?? ''), said: `Made ${String(a.dir || `${drive}\\TOMLIN\\torrents`)} on "${r.name}". Save torrents there in qBittorrent on that PC.` } };
  } catch (e) {
    const { status, said } = e as { status?: number; said?: string };
    return { status: status === 403 || status === 404 ? status : 409, body: { error: said ?? (e as Error).message } };
  }
}

/** POST /api/storage/move-on { pc, id, drive }: a linked PC moves one of its chat models to another of its drives. */
export async function moveOnPc(b: Record<string, unknown>) {
  const r = (await d.store.settings()).remotes.find(x => x.id === b.pc);
  if (!r) return { status: 404, body: { error: 'That PC is not linked to this one any more.' } };
  if (r.role === 'guest') return { status: 403, body: { error: "You are a guest on that PC: its drives are its owner's." } };
  if (!lastHello(r.id)?.can.includes('model-to-drive')) return { status: 409, body: { error: `"${r.name}" runs an older TOMLIN: update it to 2.2.68 or later to move its models between its drives from here.` } };
  // A copy is asked only of a PC that says it copies (drive-copy): an older one would take it for a move and remove the model.
  const keep = b.keep === true;
  if (keep && !lastHello(r.id)?.can.includes('drive-copy')) return { status: 409, body: { error: `"${r.name}" runs an older TOMLIN: update it to 2.3.22 or later to copy its models between its drives from here (nothing was copied or moved).` } };
  try {
    const a = await wireFor(r).ask('/worker/model-to-drive', { id: String(b.id ?? ''), drive: String(b.drive ?? ''), kind: b.kind === 'image' ? 'image' : 'chat', ...(keep ? { keep: true } : {}) });
    return { status: 200, body: { said: `${r.name}: ${String(a.said || (keep ? 'copying it.' : 'moving it.'))}`.replace(/\bthis PC\b/g, `"${r.name}"`), ...(typeof a.moveId === 'string' ? { moveId: a.moveId.slice(0, 80) } : {}) } };
  } catch (e) {
    const { status, said } = e as { status?: number; said?: string };
    return { status: status === 403 || status === 404 || status === 400 ? status : 409, body: { error: said ?? (e as Error).message } };
  }
}

// ---- The queue: several models dropped at once (or one dropped while another runs) wait their turn ----

/** What a queued one does: a move between one PC's drives, a send or move from this PC, a copy (or move) to this PC, a direct copy between two linked PCs. */
type QueueOp = 'drive' | 'driveCopy' | 'send' | 'move' | 'copy' | 'copyMove' | 'peer' | 'peerMove';
interface Queued { id: string; lane: string; op: QueueOp; pc: string; drive: string; fromPc: string; fromDrive: string; kind: 'chat' | 'image'; model: string; name: string; bytes: number; at: number }
const queue: Queued[] = [];
/** How many were dropped for each PC since it was last idle (for "File transfer 2 of 7"). */
const batchOf = new Map<string, number>();
let queueN = 0;
/** The queue is kept on disk, so a restart of this PC (an update) carries on with what was still waiting. */
const QUEUE_FILE = 'storage-queue.json';
/**
 * The most the queue holds, the same when it is filled and when it is read back after a restart: it was read back with
 * only its first 100, and the next save dropped the rest without a word (outside audit M4, 17 Dec 2026).
 */
const QUEUE_MAX = 1000;
const saveQueue = () => void d.store.writeJson(QUEUE_FILE, queue).catch(notSaved('transfer', QUEUE_FILE));
/** The kept queue's one read: every caller waits for it (J2-31), never seeing the queue empty while it is read. */
let queueRead: Promise<void> | null = null;
function readQueue(): Promise<void> {
  queueRead ??= (async () => {
    const kept = await d.store.readJson<unknown>(QUEUE_FILE, []).catch(() => []);
    if (!Array.isArray(kept)) return;
    for (const x of kept.slice(0, QUEUE_MAX) as Queued[]) if (x && typeof x.id === 'string' && typeof x.model === 'string' && typeof x.lane === 'string') queue.push(x);
    pumpOn();
  })();
  return queueRead;
}
let pumping = false;
let pumpTimer: ReturnType<typeof setInterval> | null = null;

/** Where it runs, one at a time: a move between drives on that PC; a copy through this PC here; a direct copy on the PC it goes to. */
function laneOf(via: string, pc: string, from: string): string {
  return via === 'move' ? `pc:${from || pc}` : via === 'peer' ? `pc:${pc}` : 'here';
}
const viaOf = (op: QueueOp) => (op === 'drive' || op === 'driveCopy' ? 'move' : op === 'peer' || op === 'peerMove' ? 'peer' : 'transfer');

/** Puts one on the queue (its lane: where it runs). */
function enqueue(x: Omit<Queued, 'id' | 'lane' | 'at'>): void {
  queue.push({ id: `q${Date.now().toString(36)}${++queueN}`, lane: laneOf(viaOf(x.op), x.pc, x.fromPc), ...x, at: Date.now() });
  batchOf.set(x.pc, (batchOf.get(x.pc) ?? 0) + 1);
}
/**
 * A move between two linked PCs not finished yet: its last part, the delete from the PC it came from, runs from goingNow,
 * so it is looked at every 5 seconds even with the page closed and the queue empty (it was left with both copies until
 * the map was opened again).
 */
const peerMovesLeft = () => going.some(g => g.via === 'peer' && g.move && !g.removed && !g.failedAt);
/** The 5-second turn: while anything waits on the queue, or a move between PCs is still to finish. */
const pumpOn = () => {
  if ((queue.length || peerMovesLeft()) && !pumpTimer) {
    pumpTimer = setInterval(() => void placedMap().then(pump).catch(() => undefined), 5000);
    // Never what keeps TOMLIN running by itself (its server does that).
    pumpTimer.unref?.();
  }
};
/** For tests: whether the 5-second turn is on. */
export const pumpTicking = () => pumpTimer !== null;

/** POST /api/storage/queue { items: [{ op, pc, drive, fromPc, fromDrive, kind, model, name, bytes }] }, { drop: id } (off the
 *  queue), { stop: id } (a running one), { retry: id } (a failed one back on the queue) or { dismiss: id } (a failed one off the page). */
export async function queueAsk(b: Record<string, unknown>) {
  // What was waiting before a restart first: a new drop must not write over it.
  await readQueue();
  if (typeof b.drop === 'string') {
    const i = queue.findIndex(q => q.id === b.drop);
    if (i >= 0) queue.splice(i, 1), saveQueue();
    return { status: 200, body: { said: i >= 0 ? 'Taken off the queue.' : 'It had started already, or was done.' } };
  }
  if (typeof b.stop === 'string') {
    // A copy that runs (or looks stuck: its PC went quiet): stopped where it runs if that PC answers, and shown failed
    // here at once, with Retry and Cancel, so the drive is not held by it.
    const g = going.find(x => x.id === b.stop && !x.failedAt);
    if (!g) return { status: 200, body: { said: 'It is not running now.' } };
    if (g.via === 'move') {
      if (moveReport(g)?.state === 'moving') return { status: 409, body: { error: 'A move between two drives of one PC cannot be stopped part-way: it finishes, or fails, by itself.' } };
      // Its PC no longer reports it moving: nothing runs there to stop, so it is only taken off "working" here.
      Object.assign(g, { failedAt: Date.now(), failed: lostMoveSaid(g, g.pc === 'here' ? 'This PC' : (await d.store.settings().catch(() => null))?.remotes.find(r => r.id === g.pc)?.name) });
      return { status: 200, body: { said: `${g.name || 'It'} is stopped here: its PC is not moving it now.` } };
    }
    if (g.via === 'transfer') transfers.stop(g.ref);
    else await peerHooks.copy({ from: g.from, to: g.pc, action: 'stop' }).catch(() => null);
    Object.assign(g, { failedAt: Date.now(), failed: 'Stopped. What came in stays as a part file: Retry carries on from it.' });
    return { status: 200, body: { said: `${g.name || 'It'} is stopped.` } };
  }
  if (typeof b.retry === 'string' || typeof b.dismiss === 'string') {
    const i = going.findIndex(g => g.id === (b.retry ?? b.dismiss) && g.failedAt);
    if (i < 0) return { status: 200, body: { said: 'That one is no longer on show.' } };
    const [g] = going.splice(i, 1);
    if (typeof b.dismiss === 'string') return { status: 200, body: { said: `${g.name || 'It'} is off the list.` } };
    if (!g.op) return { status: 409, body: { error: 'That one was not started from the queue: drag it again.' } };
    enqueue({ op: g.op, pc: g.pc, drive: g.drive, fromPc: g.from, fromDrive: g.fromDrive, kind: g.kind, model: g.model, name: g.name, bytes: g.bytes });
    saveQueue();
    pumpOn();
    return { status: 200, body: { said: `${g.name || 'It'} is queued again: it starts when nothing else runs there.` } };
  }
  const items = Array.isArray(b.items) ? b.items.slice(0, 100) : [];
  const ops: QueueOp[] = ['drive', 'driveCopy', 'send', 'move', 'copy', 'copyMove', 'peer', 'peerMove'];
  let n = 0;
  let full = 0;
  const busy: string[] = [];
  for (const x of items as Record<string, unknown>[]) {
    if (queue.length >= QUEUE_MAX) {
      full++;
      continue;
    }
    const op = ops.find(o => o === x?.op);
    const drive = String(x?.drive ?? '').toUpperCase();
    const bytes = Number(x?.bytes);
    if (!op || !/^[A-Z]:$/.test(drive) || typeof x.model !== 'string' || !x.model) continue;
    const pc = String(x.pc ?? '').slice(0, 80);
    const fromPc = String(x.fromPc ?? '').slice(0, 80);
    // One model is never moved two ways at once: a drive move removed its files under a send, and a send's end removed
    // the listed copy while another stayed (MS-06). Two copies of it may run; a move waits until nothing else has it.
    const taken = takenBy(fromPc, keyOfModel(x.kind === 'image' ? 'image' : 'chat', x.model), op, pc, drive);
    if (taken) {
      busy.push(taken);
      continue;
    }
    enqueue({ op, pc, drive, fromPc, fromDrive: String(x.fromDrive ?? '').toUpperCase().slice(0, 2), kind: x.kind === 'image' ? 'image' : 'chat', model: x.model.slice(0, 300), name: String(x.name ?? x.model).slice(0, 200), bytes: Number.isFinite(bytes) && bytes > 0 ? bytes : 0 });
    n++;
  }
  saveQueue();
  pumpOn();
  const more = full ? ` ${full} more ${full === 1 ? 'was' : 'were'} not queued: the queue holds ${QUEUE_MAX} at most. Drop ${full === 1 ? 'it' : 'them'} again once some are done.` : '';
  const held = busy.length ? ` Not queued: ${busy.join('; ')}. Drop ${busy.length === 1 ? 'it' : 'them'} again once that is done.` : '';
  if (!n && busy.length) return { status: 200, body: { queued: 0, said: `Nothing was queued: ${busy.join('; ')}. Drop ${busy.length === 1 ? 'it' : 'them'} again once that is done.` } };
  return { status: 200, body: { queued: n, said: `${n === 1 ? 'Queued: it starts when nothing else runs there.' : `${n} queued: each starts when the one before it is done.`}${more}${held}` } };
}

/** Whether a queued one takes the model away from where it is. */
const removes = (op: QueueOp) => op === 'drive' || op === 'move' || op === 'copyMove' || op === 'peerMove';

/**
 * Why model `key` on PC `fromPc` cannot be queued for `op` to `pc` `drive` now ('' when it can): it is queued or under
 * way already, and one of the two moves it away, or both go to the same drive.
 */
function takenBy(fromPc: string, key: string, op: QueueOp, pc: string, drive: string): string {
  const q = queue.find(y => y.fromPc === fromPc && keyOfModel(y.kind, y.model) === key && (removes(y.op) || removes(op) || (y.pc === pc && y.drive === drive)));
  if (q) return `${q.name} is queued already ${removes(q.op) ? 'to be moved' : 'to be copied'}`;
  const g = going.find(y => !y.failedAt && y.from === fromPc && y.key === key && (y.move || removes(op) || (y.pc === pc && y.drive === drive)));
  // One gone quiet (no word from the PC it goes to) holds the model until it is heard from, fails at 12 hours, or is
  // stopped: said, so a refused move is not left waiting half a day unexplained.
  if (g) return `${g.name || g.model} is being ${g.move ? 'moved' : 'copied'} from there now${g.quiet ? ' (no word from the PC it goes to: press Stop on that copy to free it)' : ''}`;
  return '';
}

/** Starts the next one in each lane that has nothing running (a failed start is shown failed, and the next goes). */
async function pump(pcs: MapPc[]): Promise<void> {
  if (pumping) return;
  if (!queue.length) {
    // Nothing waits, but a move between PCs may still have its delete to do: moved on, and the turn kept until it is done.
    if (peerMovesLeft()) {
      pumping = true;
      try {
        await goingNow(pcs);
      } finally {
        pumping = false;
      }
    }
    if (!queue.length && !peerMovesLeft() && pumpTimer) clearInterval(pumpTimer), (pumpTimer = null);
    return;
  }
  pumping = true;
  try {
    await goingNow(pcs);
    for (const lane of [...new Set(queue.map(q => q.lane))]) {
      if (going.some(g => g.lane === lane && !g.failedAt)) continue;
      const q = queue.find(x => x.lane === lane)!;
      queue.splice(queue.indexOf(q), 1);
      saveQueue();
      const r = await startQueued(q, pcs).catch(e => ({ status: 409, body: { error: (e as Error).message } as Record<string, unknown> }));
      // That PC is busy with a move of its own: back to the front, tried again next time.
      if (r.status !== 200 && /being moved now/i.test(String(r.body.error ?? ''))) {
        queue.unshift(q);
        saveQueue();
        continue;
      }
      const body = r.body as { transfer?: { id?: string }; peerCopy?: { transfer?: { id?: string; copy?: string } }; moveId?: string; error?: unknown };
      const added = goingAdd({ pc: q.pc, drive: q.drive, kind: q.kind, model: q.model, name: q.name, bytes: q.bytes, via: viaOf(q.op), from: q.fromPc, fromDrive: q.fromDrive, move: q.op !== 'send' && q.op !== 'copy' && q.op !== 'peer' && q.op !== 'driveCopy', ...(q.op === 'driveCopy' ? { keep: true } : {}), ref: body.moveId ?? body.transfer?.id ?? body.peerCopy?.transfer?.copy ?? body.peerCopy?.transfer?.id ?? '' }, r.status !== 200 ? String(body.error ?? 'It was refused.') : '');
      // What it was, so a failed one can be put back on the queue as it was (Retry).
      const g = going.find(x => x.id === (added.body as { id?: string }).id);
      if (g) g.op = q.op;
    }
  } finally {
    pumping = false;
  }
}

/** Starts one queued model: where it goes is made that PC's models drive first when it is not (a move between drives does that itself). */
async function startQueued(q: Queued, pcs: MapPc[]): Promise<{ status: number; body: Record<string, unknown> }> {
  // A move of one of this PC's models waits for nothing: refused, with why, while that model is being backed up.
  if (q.fromPc === 'here' && q.op !== 'send') {
    const locked = lockWhy({ doing: 'move', model: { kind: q.kind, id: q.model, name: q.name }, backup: backingUp() });
    if (locked) return { status: 409, body: { error: locked } };
  }
  if (q.op === 'drive') return q.pc === 'here' ? (d.toDrive ? d.toDrive({ id: q.model, drive: q.drive, kind: q.kind }) : { status: 409, body: { error: 'This PC cannot move its models between drives.' } }) : moveOnPc({ pc: q.pc, id: q.model, drive: q.drive, kind: q.kind });
  // A copy between two drives of one PC: the same, kept where it was too.
  if (q.op === 'driveCopy') return q.pc === 'here' ? (d.toDrive ? d.toDrive({ id: q.model, drive: q.drive, kind: q.kind, keep: true }) : { status: 409, body: { error: 'This PC cannot copy its models between drives.' } }) : moveOnPc({ pc: q.pc, id: q.model, drive: q.drive, kind: q.kind, keep: true });
  const dst = pcs.find(p => p.id === q.pc);
  if (dst && !dst.drives.find(x => x.drive.toUpperCase() === q.drive)?.home) {
    const set = q.pc === 'here' ? await modelsDriveHere({ drive: q.drive }) : await modelsWhereOn({ pc: q.pc, drive: q.drive });
    if (set.status !== 200) return set as { status: number; body: Record<string, unknown> };
  }
  if (q.op === 'send') return sendTo({ pc: q.pc, kind: q.kind, model: q.model });
  if (q.op === 'move') return moveTo({ pc: q.pc, kind: q.kind, model: q.model });
  if (q.op === 'copy' || q.op === 'copyMove') return copyFrom({ pc: q.fromPc, kind: q.kind, model: q.model, ...(q.op === 'copyMove' ? { thenRemove: true } : {}) });
  return peerHooks.copy({ from: q.fromPc, to: q.pc, kind: q.kind, model: q.model });
}
