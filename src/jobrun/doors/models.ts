// Doors of the network door for this PC's models and where they are kept: downloads and their list, the jobs of its
// drives, where new models go, how a model runs and its context, deleting one, letting go of loaded ones, loading one.
import * as carry from '../../carry.ts';
import { hostLog } from '../../pclog.ts';
import * as runset from '../../runset.ts';
import { driveHereNow } from '../../modelhome.ts';
import { makeTorrentDir } from '../../torrentdirs.ts';
import { cleanJobList, jobRefused, jobsHere, setJobsHere } from '../../drivejobs.ts';
import { deleteFailedIn } from '../../failedcopies.ts';
import { d } from '../shared.ts';
import type { Door } from './door.ts';
import { oneOf, text } from '../../bodyfields.ts';

// Download to this PC, asked by a linked main PC (no tick needed, as for a model it sends), not while someone here
// is using it.
// Its downloads list too (read, Cancel, Download again, Clear): this PC works through it alone, one at a time. While
// someone here uses it, the list is only read (J2-01): Cancel, Clear and Remove change it (Remove deletes a part file).
const AWAY_REFUSED = new Set(['/worker/fetch-start', '/worker/dl-again', '/worker/dl-cancel', '/worker/dl-clear', '/worker/dl-remove']);
export const downloads: Door = async (c, n) => {
  const { res, p, body, who, away } = c;
  const { workerJson } = n;
  if (away && AWAY_REFUSED.has(p)) return workerJson(res, 503, { error: `${n.shareState.name} is being used by its owner for now. Try again later.` });
  const a = await d.fetch(p, body, who.name);
  return workerJson(res, a.status, a.json);
};

// A linked PC gives one of this PC's drives a job (Model store, Backups: src/drivejobs.ts), or takes it away: only a
// drive this PC has, and each job only with this PC owner's tick for it. Taking a job away needs no tick.
export const driveJobs: Door = async (c, n) => {
  const { res, body, who, away } = c;
  const { workerJson, noted } = n;
  // Not while someone here uses this PC (J2-02), as for the other changes to its drives.
  if (away) return workerJson(res, 503, { error: `${n.shareState.name} is being used by its owner for now. Try again later.` });
  const drive = text(body.drive, 200).toUpperCase();
  const jobs = cleanJobList(body.jobs);
  // The drive itself is read when the list as last read does not name it (that list can be old or short while a disk is busy).
  if (!(await driveHereNow(drive))) return workerJson(res, 404, { error: `${n.shareState.name} has no drive ${drive || 'by that name'} now.` });
  const had = jobsHere()[drive] ?? [];
  const why = jobRefused(jobs.filter(j => !had.includes(j)), carry.cleanAllow(n.shareState.allow), n.shareState.name);
  if (why) return workerJson(res, 403, { error: `${why}.` });
  const all = setJobsHere(drive, jobs);
  noted(`${hostLog(who)} set the jobs of drive ${drive}: ${jobs.length ? jobs.map(j => (j === 'store' ? 'Main model storage' : 'Network backups')).join(' and ') : 'none'}.`);
  return workerJson(res, 200, { drive, jobs: all[drive] ?? [] });
};

// A linked admin PC makes a torrents folder on one of this PC's drives (Model storage, Setup Torrent folder): the
// owner's "Accept models from linked PCs" tick, as for the models it will hold. Only a drive letter crosses.
export const torrentFolder: Door = async (c, n) => {
  const { res, body, who, away } = c;
  const { workerJson, noted } = n;
  if (away) return workerJson(res, 503, { error: `${n.shareState.name} is being used by its owner for now. Try again later.` });
  if (!carry.cleanAllow(n.shareState.allow).receive) return workerJson(res, 403, { error: `${carry.receiveRefused(n.shareState.name)}.` });
  const drive = text(body.drive, 200).toUpperCase();
  const on = await driveHereNow(drive);
  if (!on) return workerJson(res, 404, { error: `${n.shareState.name} has no drive ${drive || 'by that name'} now.` });
  const made = makeTorrentDir(drive, on.fs);
  if ('error' in made) return workerJson(res, 409, { error: made.error });
  d.carry.onInstalled();
  noted(`${hostLog(who)} made a torrents folder here: ${made.dir}.`);
  return workerJson(res, 200, { dir: made.dir });
};

// A linked admin PC moves one of this PC's chat models to another of its drives (Model storage): the owner's
// "Accept models from linked PCs" tick, as for choosing where models go. Copied, checked, then removed (src/server/modelhome.ts).
export const modelToDrive: Door = async (c, n) => {
  const { res, body, who, away } = c;
  const { workerJson, noted } = n;
  if (away) return workerJson(res, 503, { error: `${n.shareState.name} is being used by its owner for now. Try again later.` });
  if (!carry.cleanAllow(n.shareState.allow).receive) return workerJson(res, 403, { error: `${carry.receiveRefused(n.shareState.name)}.` });
  if (!d.toDrive) return workerJson(res, 400, { error: `${n.shareState.name} cannot move a model between its drives for another PC.` });
  // keep: a copy between this PC's drives (said as "drive-copy" in the hello): copied and checked, never removed.
  const keep = body.keep === true;
  const a = await d.toDrive({ id: text(body.id, 300), drive: text(body.drive, 200), kind: oneOf(body.kind, ['chat', 'image'] as const, 'chat'), keep });
  if (a.status !== 200) return workerJson(res, a.status, { error: String(a.body.error ?? 'It was refused.') });
  noted(`${hostLog(who)} ${keep ? 'copied' : 'moved'} a model here to ${text(body.drive, 200)}.`);
  // The move's own id: the admin takes only a hello report naming it as this move's.
  return workerJson(res, 200, { said: String(a.body.said ?? ''), ...(typeof a.body.moveId === 'string' ? { moveId: a.body.moveId } : {}) });
};

// A linked admin PC picks which of this PC's drives new models go to (Storage, Keep new models here), so a node with
// no screen is managed from the admin: the owner's "Accept models from linked PCs" tick, as for the copies themselves.
// Only a drive letter crosses; the folder is that drive's TOMLIN\models (or the usual one on its own drive).
export const modelsWhere: Door = async (c, n) => {
  const { res, body, who, away } = c;
  const { workerJson, noted } = n;
  if (away) return workerJson(res, 503, { error: `${n.shareState.name} is being used by its owner for now. Try again later.` });
  if (!carry.cleanAllow(n.shareState.allow).receive) return workerJson(res, 403, { error: `${carry.receiveRefused(n.shareState.name)}.` });
  const drive = text(body.drive, 200).toUpperCase();
  if (!(await driveHereNow(drive))) return workerJson(res, 404, { error: `${n.shareState.name} has no drive ${drive || 'by that name'} now.` });
  if (!d.modelsDrive) return workerJson(res, 400, { error: `${n.shareState.name} cannot change where its models are kept for another PC.` });
  const a = await d.modelsDrive(drive);
  if (a.status !== 200) return workerJson(res, a.status, { error: String(a.body.error ?? 'It was refused.') });
  noted(`${hostLog(who)} chose where new models are kept here: ${String(a.body.dir ?? drive)}.`);
  return workerJson(res, 200, { drive: String(a.body.drive ?? drive), dir: String(a.body.dir ?? ''), said: String(a.body.said ?? '') });
};

// A linked PC sets how one of this PC's models runs (its Guessing model), only with this PC's owner's tick and by
// ids checked against this PC's own models (src/runset.ts); not while someone here is using it.
export const runSet: Door = async (c, n) => {
  const { res, body, who, away } = c;
  const { workerJson, runSetHere } = n;
  if (away) return workerJson(res, 503, { error: `${n.shareState.name} is being used by its owner for now. Try again later.` });
  if (!carry.cleanAllow(n.shareState.allow).tune) return workerJson(res, 403, { error: runset.tuneRefused(n.shareState.name) });
  const a = await runSetHere(body, who.name);
  return workerJson(res, a.status, a.json);
};

// A linked PC deletes a model from this PC's disk: only with the owner's "Accept models from linked PCs" tick (the one
// that lets it send models here), only a model on this PC's own list by id, and the same refusals as its own Delete
// (hidden, loaded, kept by Ollama). Nothing but a kind and an id crosses.
export const modelRemove: Door = async (c, n) => {
  const { res, body, who, away } = c;
  const { workerJson, keepOf, noted, usbAdminCheck } = n;
  if (away) return workerJson(res, 503, { error: `${n.shareState.name} is being used by its owner for now. Try again later.` });
  if (!carry.cleanAllow(n.shareState.allow).receive) return workerJson(res, 403, { error: `${carry.receiveRefused(n.shareState.name)}.` });
  const kind = body.kind === 'image' ? 'image' : 'chat';
  const id = typeof body.id === 'string' ? body.id.slice(0, 300) : '';
  if (!id || !d.removeModel) return workerJson(res, 400, { error: `${n.shareState.name} cannot delete a model for another PC.` });
  // The app lock PIN (or password) of this PC, typed on the linked PC, like an update (audit X2): the tick alone is not
  // enough to delete. A Bootable USB stick has no app lock: there its admin's link (made with the admin key) stands for it.
  const pin = await usbAdminCheck((v, w, h) => d.updatePinCheck(v, w, true, h))(body.appPin, keepOf(who), body.hostPin !== undefined ? { pin: body.hostPin, link: who.hash } : undefined);
  if ('error' in pin) return workerJson(res, pin.status, { error: `"${n.shareState.name}" ${pin.error}.`, needPin: pin.status === 403 });
  // The end of a move: the file names the move copied and checked. Only those go; with any other file of it here, none do.
  const proved = Array.isArray(body.files) ? body.files.slice(0, 64).filter((x): x is string => typeof x === 'string').map(x => x.slice(0, 300)) : undefined;
  const a = await d.removeModel(kind, id, proved);
  if (a.status === 200) noted(`${hostLog(who)} deleted ${id} from this PC.`);
  return workerJson(res, a.status, a.body);
};

// A linked PC deletes a file set aside in this PC's models folder after a send failed its check (<name>.failed,
// src/failedcopies.ts), which is never listed as a model: the same tick and app lock PIN as deleting a model here, and
// only a .failed file of that name directly in the models folder. Nothing but the file name crosses.
export const failedRemove: Door = async (c, n) => {
  const { res, body, who, away } = c;
  const { workerJson, keepOf, noted, usbAdminCheck } = n;
  if (away) return workerJson(res, 503, { error: `${n.shareState.name} is being used by its owner for now. Try again later.` });
  if (!carry.cleanAllow(n.shareState.allow).receive) return workerJson(res, 403, { error: `${carry.receiveRefused(n.shareState.name)}.` });
  const pin = await usbAdminCheck((v, w, h) => d.updatePinCheck(v, w, true, h))(body.appPin, keepOf(who), body.hostPin !== undefined ? { pin: body.hostPin, link: who.hash } : undefined);
  if ('error' in pin) return workerJson(res, pin.status, { error: `"${n.shareState.name}" ${pin.error}.`, needPin: pin.status === 403 });
  const a = await deleteFailedIn(d.carry.chatDir, body.name);
  if (a.status === 200) noted(`"${who.name}" deleted ${text(body.name, 300)}, a copy set aside after a failed check, from this PC.`);
  return workerJson(res, a.status, a.body);
};

// A linked PC asks for a larger context for one of this PC's chat models, for the web (src/webctx.ts): the same owner's
// tick as the run settings, only a size from the list that fits the memory and the model's training, kept as that
// model's context setting (the owner sees it under Models), and the model let go when it is not answering.
export const ctxSet: Door = async (c, n) => {
  const { res, body, who, away } = c;
  const { workerJson, ctxSetHere } = n;
  if (away) return workerJson(res, 503, { error: `${n.shareState.name} is being used by its owner for now. Try again later.` });
  if (!carry.cleanAllow(n.shareState.allow).tune) return workerJson(res, 403, { error: runset.tuneRefused(n.shareState.name) });
  const a = await ctxSetHere(body, who.name);
  return workerJson(res, a.status, a.json);
};

// A linked PC lets go of the models it loaded here, now: the same owner's tick as the run settings.
export const free: Door = async (c, n) => {
  const { res, who, away } = c;
  const { workerJson, freeHere } = n;
  if (away) return workerJson(res, 503, { error: `${n.shareState.name} is being used by its owner for now. Try again later.` });
  if (!carry.cleanAllow(n.shareState.allow).tune) return workerJson(res, 403, { error: runset.tuneRefused(n.shareState.name) });
  const a = await freeHere(who.name);
  return workerJson(res, a.status, a.json);
};

// A linked PC moved its hire off one of this PC's models: let go now when it was loaded only for that PC (no tick
// needed: it touches only what that PC itself had loaded here). Never a guest's.
export const letGo: Door = async (c, n) => {
  const { res, body, who, guest } = c;
  const { workerJson, keepOf, letGoHere } = n;
  if (guest) return workerJson(res, 403, { error: `"${n.shareState.name}" lets go of models only for its host.` });
  const a = await letGoHere(keepOf(who), oneOf(body.kind, ['chat', 'image'] as const, 'chat'), text(body.model, 300));
  return workerJson(res, a.status, a.json);
};

// A linked PC asks for one of this PC's chat models to be loaded now, before any question (a hire just put here).
// A guest's model loads only when it asks something (its pass and the line are checked there).
export const load: Door = async (c, n) => {
  const { res, body, who, guest, away } = c;
  const { workerJson, keepOf, loadHere } = n;
  if (guest) return workerJson(res, 403, { error: `"${n.shareState.name}" loads a model for a guest when it asks a question, not before.` });
  const only = body.only === 'state';
  if (away && !only) return workerJson(res, 503, { error: `${n.shareState.name} is being used by its owner for now. Try again later.` });
  const a = await loadHere(text(body.model, 1000), only, who.name, keepOf(who));
  return workerJson(res, a.status, a.json);
};
