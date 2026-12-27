// Where a hire's model lives on a Bootable USB stick (a hire on a stick that can hold models in a folder in its RAM):
// saved to the stick's own drive, streamed into its RAM when a chat needs it (the default), or streamed into its RAM as
// soon as the stick says hello and loaded there. A node installed onto its own drive has no RAM folder: the choice is
// not offered there, and its models stay on its drive. Pure: the hello hook and the pages use it.
import * as brains from './brains.ts';
import { MEMORY_CAN } from './memmodels.ts';

/** The three choices, in the page's words. */
export const STICK_WORDS = {
  drive: 'Save model to USB drive',
  demand: 'Stream on demand when you start a chat',
  ram: 'Stream model, load to ram when pc is on',
} as const;
export type StickChoice = keyof typeof STICK_WORDS;
export const STICK_CHOICES = Object.keys(STICK_WORDS) as StickChoice[];
/** The one line of help beside the choices. */
export const STICK_HELP = 'This PC is a USB stick: where this hire\'s model lives there.';

/** A hire's choice as saved, cleaned: anything else (none saved, an old file, a hand edit) is the default. */
export const cleanStickModel = (v: unknown): StickChoice => (v === 'drive' || v === 'ram' ? v : 'demand');

/** A stick's hello as these need it (src/jobrun.ts Hello; read with care, an older TOMLIN sends less). */
export interface StickHello {
  usb?: boolean;
  can: string[];
  models: { id: string; name: string; kind?: string; bytes: number; memory?: boolean; loaded?: boolean; busy?: boolean; assigned?: unknown[] }[];
  held?: StickHello['models'];
  memModels?: { total: number; free: number } | null;
  modelsRoom?: { total: number; free: number } | null;
  /** What the stick keeps over a power-off (src/memlog.ts KEPT_AS): 'live', 'file' or 'none'; absent from an older TOMLIN. */
  kept?: 'live' | 'file' | 'none';
  /** It lends its card or RAM to a PC now (Max mode, a cluster): to whom. */
  lentTo?: string | null;
  away?: string | null;
  loading?: unknown;
  line?: { running: number; waiting: number } | null;
}

/** Whether a PC's hello offers the choice: a Bootable USB stick that holds models in RAM (not one installed onto a drive). */
export const offersChoice = (h: Pick<StickHello, 'usb' | 'can'> | null | undefined): boolean => !!h && h.usb === true && Array.isArray(h.can) && h.can.includes(MEMORY_CAN);

/** Every model the stick said it has (one held for a cluster or a Backups only PC is in `held`). */
export const allModels = (h: StickHello): StickHello['models'] => [...(h.models ?? []), ...(h.held ?? [])];

const fileOf = (id: string) => id.replace(/\\/g, '/').split('/').pop()!.toLowerCase();
/** The stick's chat model of that file name (a picture model's file of the same name is not it). */
const chatOn = (h: StickHello, model: string) => allModels(h).find(x => x.kind !== 'image' && fileOf(x.id) === fileOf(model));
const GB = (n: number) => `${(n / 2 ** 30).toFixed(n >= 10 * 2 ** 30 ? 0 : 1)} GB`;
/** Kept free on a stick's own folder after a copy (src/carry.ts STICK_SPARE). */
const STICK_SPARE = 100 * 2 ** 20;

/** Where the stick holds `model` now: 'drive', 'memory' or '' (not there). */
export function heldWhere(h: StickHello, model: string): 'drive' | 'memory' | '' {
  const m = chatOn(h, model);
  return !m ? '' : m.memory === true ? 'memory' : 'drive';
}

/**
 * Why the model cannot be saved to the stick's drive ('' when it can, or it is not known): the stick keeps nothing
 * over a power-off (no persistence), or its drive has no room for it. One there already needs no room.
 */
export function driveWhy(pcName: string, h: StickHello, model: string, bytes: number): string {
  if (h.kept === 'none') return `"${pcName}" keeps nothing over a power-off (it was made without persistence): a model saved to it is held in its RAM and lost when it is turned off`;
  if (heldWhere(h, model) === 'drive') return '';
  const free = h.modelsRoom?.free;
  if (bytes > 0 && typeof free === 'number' && bytes + STICK_SPARE > free) return `"${pcName}" has ${GB(free)} free on its drive, and this model needs ${GB(bytes)}`;
  return '';
}

/** The stick's models in its RAM now, for one line: how many, their size, and the room its RAM folder has. */
export function ramLine(pcName: string, h: StickHello): string {
  const inRam = allModels(h).filter(x => x.memory === true);
  const bytes = inRam.reduce((n, x) => n + (x.bytes > 0 ? x.bytes : 0), 0);
  const room = h.memModels ? ` (${GB(h.memModels.free)} of its ${GB(h.memModels.total)} for models still free)` : '';
  if (!inRam.length) return `No models are kept in the RAM of "${pcName}" now${room}.`;
  return `Models kept in the RAM of "${pcName}" now: ${inRam.length} (${inRam.map(x => x.name).join(', ')}), ${GB(bytes)}${room}.`;
}

/** A hire as these need it. */
export interface StickHire { id: string; name?: string; model?: string | null; fallback?: string | null; stickModel?: unknown }

/** The stick model of a hire on linked PC `pc` ('' when the hire works elsewhere). */
export function stickModelOf(m: StickHire, pc: string): string {
  for (const ref of [m.model, m.fallback]) {
    const b = brains.parseRef(ref ?? '');
    if (b.kind === 'remote' && b.pc === pc && b.model) return b.model;
  }
  return '';
}

/**
 * What a stick that has just said hello is sent, from the hires on it: for a hire set to "Stream model, load to ram"
 * its model when the stick does not have it (into its RAM); for one set to "Save model to USB drive" its model when it
 * is not on the stick's drive (missing, or only in its RAM: copied to the drive once, which gives that RAM back), unless
 * the stick cannot keep it (driveWhy). "Stream on demand" sends nothing here: the chat that needs it does. A PC that
 * does not offer the choice (a node installed onto its own drive) is sent every hire's missing model, as before.
 * `load`: the models of hires set to "load to ram" that the stick holds and has not loaded.
 */
export function aheadPlan(pc: string, pcName: string, h: StickHello, hires: StickHire[], bytesOf: (model: string) => number = () => 0): { send: { model: string; where?: 'memory' | 'drive' }[]; skipped: { model: string; why: string }[]; load: string[] } {
  const send: { model: string; where?: 'memory' | 'drive' }[] = [];
  const skipped: { model: string; why: string }[] = [];
  const load: string[] = [];
  const choice = offersChoice(h);
  const seen = new Set<string>();
  for (const m of hires) {
    const model = stickModelOf(m, pc);
    if (!model || seen.has(fileOf(model))) continue;
    const held = heldWhere(h, model);
    if (!choice) {
      seen.add(fileOf(model));
      if (!held) send.push({ model });
      continue;
    }
    const c = cleanStickModel(m.stickModel);
    if (c === 'demand') continue;
    seen.add(fileOf(model));
    if (c === 'ram') {
      if (!held) send.push({ model, where: 'memory' });
      else if (!chatOn(h, model)?.loaded) load.push(model);
      continue;
    }
    if (held === 'drive') continue;
    const why = driveWhy(pcName, h, model, bytesOf(model));
    if (why) skipped.push({ model, why });
    else send.push({ model, where: 'drive' });
  }
  return { send, skipped, load };
}

/** Why nothing should be loaded on the stick now ('' when it may be): it lends its card or RAM, its owner is at it, or it is busy. */
export function loadWhy(pcName: string, h: StickHello, heldByCluster = false): string {
  if (h.lentTo || heldByCluster) return `"${pcName}" is lending its memory now`;
  if (h.away) return `its owner is using "${pcName}"`;
  if (h.loading) return `"${pcName}" is loading a model now`;
  if ((h.line?.running ?? 0) > 0 || (h.line?.waiting ?? 0) > 0 || allModels(h).some(x => x.busy)) return `"${pcName}" is busy answering`;
  return '';
}

/**
 * The models in the stick's RAM to give back when it starts lending: held in its RAM, not loaded, not busy, not given
 * to anyone there, and used by no hire here set to "Stream model, load to ram". Ids as the stick names them.
 */
export function dropOnLend(pc: string, h: StickHello, hires: StickHire[]): string[] {
  if (!offersChoice(h) || !h.lentTo) return [];
  const keep = new Set(hires.filter(m => cleanStickModel(m.stickModel) === 'ram').map(m => stickModelOf(m, pc)).filter(Boolean).map(fileOf));
  return allModels(h).filter(x => x.kind !== 'image' && x.memory === true && !x.loaded && !x.busy && !(x.assigned?.length) && !keep.has(fileOf(x.id))).map(x => x.id);
}

/** A hire's choice for the pages: null when their model is not on a stick that offers it. */
export function stickView(m: StickHire, pc: string, pcName: string, h: StickHello | null | undefined, bytesHere = 0): { pc: string; pcName: string; model: string; choice: StickChoice; held: 'drive' | 'memory' | ''; driveWhy: string; ram: string } | null {
  if (!pc || !offersChoice(h)) return null;
  const model = stickModelOf(m, pc);
  if (!model) return null;
  const listed = chatOn(h!, model);
  return { pc, pcName, model, choice: cleanStickModel(m.stickModel), held: heldWhere(h!, model), driveWhy: driveWhy(pcName, h!, model, listed?.bytes || bytesHere), ram: ramLine(pcName, h!) };
}
