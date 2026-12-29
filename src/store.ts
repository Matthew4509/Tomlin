// What TOMLIN keeps between runs, in the data folder: settings (per pane: last model picked, device, CPU cores, idle
// unload) and the chat. Written whole each time, through a temporary file, so a crash never leaves half a file.
import { join } from 'node:path';
import { POLITE, cleanSearch, type SearchSetting, type ToolUse } from './webtools.ts';
import type { WorkRecord } from './lastwork.ts';
import { cleanPermissions, type Permissions } from './permits.ts';
import type { Asked } from './worker.ts';
import type { HeldRunner } from './runtimes.ts';
import { cleanShared, type SharedModel } from './nodestaff.ts';
import { cleanCluster, onlyLinked, plainFromOld, type ClusterSet } from './cluster/members.ts';
import { damaged, markMended, readData, setAside, updateData, writeAtomic } from './atomic.ts';
import { notSaved } from './log.ts';

export interface PaneSettings {
  /** The model last picked (only shown as the choice; nothing loads until Connect). */
  model: string | null;
  asked: Asked;
  /** CPU cores (threads) the runner may use; 0 = all physical cores. */
  threads: number;
  /** Unload after this many idle minutes; 0 = never (the default: the model stays loaded). */
  idleMinutes: number;
  /** Set once the owner has chosen the idle minutes. Without it, a saved 10 is the old default and reads as 0 (paneOf). */
  idleSet?: true;
  /** Chat only: load the model early while TOMLIN waits, then warm it (src/preload.ts). Unset: on on Linux (a stick, a Debian install), off on Windows (src/preload.ts preloadOn). */
  preload?: boolean;
}

export interface Settings {
  chat: PaneSettings;
  image: PaneSettings;
  /** Seconds the last load of each model took, for the progress bar's estimate. */
  loadSeconds: Record<string, number>;
  /** Per chat model, the asked:got of a smaller context the person kept (src/ctxgot.ts): not said again for it. */
  ctxKept?: Record<string, string>;
  /** Measured picture speed per model, device and decoder: seconds a step, seconds to decode one picture. */
  timings: Record<string, { perStep: number; decode: number }>;
  /** Drafts older than this many days are cleared away; 0 = keep them forever (the default: the person decides). */
  draftDays: number;
  /** How often the projects are backed up to the linked PCs that keep them, in minutes: 10, 60 or 1440 (only what changed is sent). */
  projectBackupMinutes: number;
  /** Who TOMLIN is in chat (an id from persona.ts) and the tone for pieces of writing; both saved. */
  who: string;
  tone: string;
  /** The picture specialist (a hire with an image role) pictures are drawn as; '' = none. */
  imageAs: string;
  /** The folder Files and the blog writer work in; '' = the default one in the data folder. */
  workspace: string;
  /** How each chat model is started (by model id): context size, cache type, mixture-of-experts weights in RAM. */
  run: Record<string, RunOptions>;
  /** Minutes a fold may spend reading, by chat model id (src/layers.ts; unset: 4). Not a run setting: no reload. */
  foldWait?: Record<string, number>;
  /** The search engine of a chat with Web on (src/webtools.ts), and its key or address. Unset: DuckDuckGo. */
  webSearch?: SearchSetting;
  /** What a chat's model may do without asking: Manual or Auto per kind, and the wait between pages (src/permits.ts). */
  permissions: Permissions;
  /** Worker PCs this one has paired with (the token is this PC's key to that worker). */
  remotes: Remote[];
  /** The cluster entry: a saved set of linked PCs with one on/off switch (src/cluster/members.ts). */
  cluster: ClusterSet;
  /** The chat open now (an id from src/chats.ts); '' = none yet: the first message starts one. */
  chatId: string;
  /** The name the manager answers to, given by him; '' = "TOMLIN". */
  managerName: string;
  /**
   * The host's own chat model (its pencil in the left panel, or what was connected in its chat): opening a hire's chat
   * no longer changes what the host answers on. Settings saved before it start with the chat model picked then.
   */
  hostModel: string;
  // Retired and no longer read (T25): jobModels and bigReads ("Who does the work"), keep ("Keep loaded", 2.0.30). An
  // older file's values are carried through untouched, as any field this version does not know.
  /** The chat model Help answers on (src/server/help.ts), picked on the Help page; unset: the recommended one, if here. */
  helpModel?: string;
  /**
   * Max mode's link choice, made on the card that opens when Max mode is switched on in a chat box: true "Start Max mode
   * not encrypted", false (the default) "Start Max mode encrypted". The last choice is offered first next time; it applies
   * to every lending PC of a load, all or nothing (src/jobrun/maxhost.ts plainWanted). A saved cluster's own switch decides
   * for the cluster instead.
   */
  maxPlain?: boolean;
}

export interface RunOptions {
  ctx: number;
  cache: 'f16' | 'q8_0' | 'q4_0';
  /** The context cache in RAM, not on the card (--no-kv-offload): the card keeps its room for the weights. */
  kvRam?: true;
  /**
   * How the weights are read. llama.cpp's own way maps the file and leaves parts of some models on the disk until a
   * word first needs them (its lazy mode): Qwen 4 on Worker PC wrote words it had written before at 20-26 t/s and new
   * ones at 10-14, and with lazy mode off a chat wrote 19-20 (6 Dec 2026). Unset: lazy mode is turned off when the PC
   * has RAM to spare for the whole file (src/runset.ts lazyOffFor), else left to llama.cpp. `load: 'resident'`: lazy
   * mode off whatever the RAM (-lzm off). `load: 'whole'`: that, and the file read into RAM at the start, not mapped
   * (-lm none). `load: 'lazy'`: llama.cpp's own way whatever the RAM (lazy mode left on), for a PC short of RAM or to compare.
   */
  load?: 'whole' | 'resident' | 'lazy';
  /**
   * "Load even if it does not seem to fit": the model is loaded although it needs more memory than is free here. The
   * runner maps the file, so what RAM cannot hold is read from the disk as an answer needs it: it runs, slowly, where
   * the size check would refuse it (src/runners.ts place). Unset: off.
   */
  force?: true;
  /** Where the weights go on a graphics device (src/llama.ts ChatRun). Settings saved before kept cpuMoe: true = 'ram'. */
  place: 'auto' | 'card' | 'ram' | 'layers';
  /** With place 'layers': the experts of the first N layers in RAM, the rest on the card. */
  moeCpu?: number;
  /** MB llama.cpp's own fit leaves free on the card (unset: its 1024). */
  fitMargin?: 256 | 512;
  /** Flash attention (unset: llama.cpp's own choice, or on with a smaller cache). */
  fa?: 'on' | 'off';
  /** Threads for this model (unset: the PC's chat threads). */
  threads?: number;
  /** The batch buffers (-b and -ub) for this model, as the tuner found fastest (src/speedrecords.ts); unset: the runner's own. */
  batch?: number;
  /**
   * A guess without a second model: copy-ahead ('ngram') from the words already in the chat, or the model's own built-in
   * guesser ('mtp'), kept only for a file that has one (the runner refuses to start a file without it).
   */
  spec?: 'ngram' | 'mtp';
  /** A guessing model (another chat model's id on this PC) started beside it; none: ''. */
  draft?: string;
  /** The guessing model in RAM, not on the card. */
  draftOn?: 'ram';
  /** The guessing model's own smaller context cache. */
  draftCache?: 'q8_0';
  /** The most words a guess makes at once (--spec-draft-n-max), for a guessing model or the built-in one; unset: llama.cpp's 3. */
  draftMax?: number;
  /**
   * The card runner it starts on, on a PC with more than one (unset: Auto, the CUDA build that suits the card first):
   * 'cuda' is the CUDA 12.4 build, 'cuda13' the CUDA 13.4 one, or any pinned chat card runner by its id ('llama-cuda2').
   * Not installed there, or not usable there: Auto.
   */
  runner?: HeldRunner;
  /**
   * After a crash of this model's runner here, move it to the next runner that can run it, without asking each time
   * (src/faults.ts fallbackPick). Only set by a yes in the crash notice; unset: the notice asks.
   */
  fallback?: true;
  /**
   * The graphics cards it runs on, as every runner names them (src/devices.ts: "CUDA0", "Vulkan1"); unset: Auto, every
   * card. A card none of the runner's names match is not used; none left: Auto.
   */
  cards?: string[];
  /** The card its guessing model runs on (the same kind of names); unset: on the model's own cards. */
  draftCard?: string[];
  /** Where a setup the speed finder chose came from (src/speedfinder.ts). */
  found?: RunFound;
}

export interface RunFound {
  at: string;
  build: string;
  runner: string;
  card: string;
  /** How many cards it ran on (0: the CPU). Not kept by setups saved before: src/cardpin.ts then goes by `card` alone. */
  cards?: number;
  write: number;
  read: number;
}

export interface Remote {
  id: string;
  name: string;
  url: string;
  token: string;
  /** The encrypted link's keys (src/link.ts, F7 E1); a PC linked before has none and must be linked again. */
  key?: string;
  /** The models that PC lets linked PCs use, as it last said (kept so a hire on one keeps its model's name while it is off). */
  models?: SharedModel[];
  /** "Backups only": a PC kept for backups (a storage box). No hire, chat, job or picture is sent to it, no model is
   * copied to it, and it is first in line for project backups. Set here, on this PC; that PC is not told. */
  backupsOnly?: boolean;
  /** That PC's network card address, learned while it was awake and kept so it can be woken (wake-on-LAN) when it sleeps. */
  mac?: string;
  /** The computer's own name (Windows'), as it said in its hello: tells apart two PCs that both call themselves "Worker PC". */
  computer?: string;
  /** A Bootable USB node, as its hellos say: one box can also start Windows with its own TOMLIN at the same address, and that is another link. */
  usb?: boolean;
  /** How it started, as its hellos say (src/pclog.ts): 'stick', 'debian', 'windows', 'linux' or 'mac'; unset: an older TOMLIN that did not say. Kept so the log names its mode while it is off. */
  boot?: import('./pclog.ts').BootMode;
  /**
   * "Don't borrow from it" (Max mode): this PC never borrows that PC's card and RAM, even when its owner ticked "Allow to
   * be used as part of a cluster" there. Off unless ticked: that one tick on the lending PC is the permission. Set here;
   * TOMLIN_MAX, when it names PCs, overrides. (2.0.89 and before saved `borrowMax`, a tick needed as well: now ignored.)
   */
  noBorrow?: boolean;
  /** 'guest': this PC is linked there with a guest pass (that PC said so in its hello). Absent: as its admin. */
  role?: 'guest';
  /** When the guest pass there ends, as that PC said (null: no end). */
  expires?: string | null;
  /** The guest pass there ended (expired: this PC may ask its host for more) or was removed; what that PC said of a request. */
  passEnd?: { state: 'expired' | 'removed'; at: string; canAsk?: boolean; ask?: { state: string; at: string; reason: string } | null } | null;
  /** A request to the host typed here while that PC did not answer: sent when it does. */
  askOut?: { text: string; at: string } | null;
  /** When that PC last answered (ISO), saved at most once an hour: Manage's scan results list one not seen for a week. */
  seenAt?: string;
}

export const DEFAULT_RUN: RunOptions = { ctx: 8192, cache: 'f16', place: 'auto' };

export interface ChatLine {
  role: 'user' | 'assistant';
  content: string;
  at: string;
  /** Speed of the answer, shown under it. */
  perSecond?: number;
  /** The runner's timings for this answer, every round summed (src/speedline.ts), shown under it with live stats on. */
  rounds?: { rounds: number; readTokens: number; readSeconds: number; cached: number; writeTokens: number; writeSeconds: number };
  /** Seconds to the first word (a model on this PC says; 0 or absent when unknown) and to the whole answer. */
  firstWord?: number;
  seconds?: number;
  /** How a linked PC's answer, or a Max answer, reached this PC (src/delivery.ts): text events, the largest and 95% gaps, bytes sealed and opened. */
  delivery?: { firstWord: number; events: number; longestGap: number; p95Gap: number; bytes: number; opened?: number };
  /** Where the answer (or picture) was made: "on laptop 9B", "on this PC 1.7B". */
  ran?: string;
  /** A message that broke the fixed limits (lines from before 2.0.44): kept on screen, never sent to the model. */
  refused?: boolean;
  /** The fault that ended a turn before any answer was written ("... needs about 23.5 GB"): kept on screen after a reload, never sent to a model. */
  failed?: boolean;
  /** A picture drawn in the chat: the gallery file (under /api/images/file/), the prompt it came from and its alt text. */
  picture?: { output: string; prompt: string; alt?: string };
  /** A picture he sent with this message for the model to look at (src/askpics.ts): its file in data/chatpics/<chat>/. */
  attached?: { file: string };
  /** A clip a Videographer made (src/clips.ts): its file on the Videos shelf (under /api/clips/file/) and how it was asked. */
  clip?: { id: string; file: string; mime: string; prompt: string; seconds: number; width: number; height: number; start?: { name: string; copied?: boolean } };
  /** The answer reached its length limit before it was finished: the page offers Continue. */
  cut?: boolean;
  /** An answer that used MCP tools stopped at this many rounds of tool calls, the limit, before it finished: the page offers Carry on. */
  outOfRounds?: number;
  /** Why those rounds ended (src/rounds.ts RoundsEnd): no progress, the same calls again, the time or the rounds ceiling. Unset: the rounds given. */
  outWhy?: 'ceiling' | 'time' | 'stall' | 'loop';
  /** Stop was pressed part way (in the chat, or the queue's Stop): the words so far are kept. A queued message runs again on Resume. */
  stopped?: boolean;
  /** The documents' pages the model was given for this answer ("manual.pdf page 31"), then the web pages it opened, shown under it. */
  sources?: string;
  /** What save_file saved for this answer ("Saved: rust-releases.md (170 bytes)"), shown under it. */
  filesSaved?: string;
  /**
   * The person asked for a change and this answer saved nothing: it said it had, or its card ran out. A short follow-up
   * then ("where is the file?") asks for that change (src/filetools.ts owedChange). Shown only, never sent to a model.
   */
  owesSave?: true;
  /** The project folder's save point this answer made (src/savepoints.ts): What changed under it shows its files. */
  savePoint?: string;
  /** A message sent here with "Send to…": where it came from ("Sam's chat"), shown under it, never sent to a model. */
  from?: string;
  /** A message the queue sent: its queue item's id, so a run again finds this item's own line, not one with the same words. */
  queued?: string;
  /** An answer handed on with "Send to…": to whom ("Dana · blog photos"), shown under it, never sent to a model. */
  sent?: string[];
  /** What the model worked out before this answer (Think), folded above it; never sent to a model again. */
  thought?: { text: string; seconds: number };
  /** Words the model wrote before its tool calls, folded above the answer ("Before it checked"). Shown only, never sent to a model. */
  drafts?: string[];
  /** What it searched for and read on the web for this answer (Web), shown under it; never sent to a model again. */
  tools?: ToolUse[];
  /**
   * The MCP calls this answer made, their arguments and the start of what came back (capped: src/lastwork.ts). Sent to
   * the model with the next message only, after this answer's words and fenced as data; never shown.
   */
  work?: WorkRecord;
  /** The connection to the linked PC writing this answer was lost: it is still owed (src/outbox.ts), with Reconnect. */
  waiting?: { rid: string; pc: string; name: string };
  /**
   * The request id of an owed answer put into this line (src/outbox.ts settle): a second collection of it (owed.json
   * still named it) finds it in already, and puts in no second copy (third audit CR01).
   */
  collected?: string;
  /** Said under the answer, never sent to a model ("Collected from Worker PC after the connection was lost."). */
  note?: string;
  /** An older message brought back with Find in this chat (src/layers.ts recallLine): his line, sent with his next message. */
  recalled?: boolean;
  /**
   * A helper's line (src/helpers.ts helperChatLine), put in the chat by TOMLIN when a helper that worked on alone ended:
   * its answer, or why none came. Sent to the lead as the helper's words, marked as data (`sent`: that text, made once),
   * never as the lead's own answer.
   */
  helper?: { run: string; staff: string; pc: string; model: string; title: string; state: 'done' | 'failed' | 'stopped' | 'lost'; sent?: string; held?: string; outside?: boolean };
}

const DEFAULT_PANE: PaneSettings = { model: null, asked: 'auto', threads: 0, idleMinutes: 0 };
/** Up to 2.3.2 every PC saved 10 idle minutes as the default. Since 2.3.3 models stay loaded unless the owner sets
 * minutes, so a 10 nobody chose reads as 0 (never). A value the owner set (idleSet) is kept as it is. */
export function paneOf(saved: Partial<PaneSettings> | undefined): PaneSettings {
  const p = { ...DEFAULT_PANE, ...saved };
  return !p.idleSet && p.idleMinutes === 10 ? { ...p, idleMinutes: 0 } : p;
}

/** The saved linked PCs that are objects (anything else in the list is left out). */
const oldRemotes = (raw: unknown): Remote[] => (Array.isArray(raw) ? raw : []).filter(r => r && typeof r === 'object');

/**
 * The cluster as saved, with the old per-PC "Unencrypted cluster link" ticks (2.3.45 and before) read once: Not encrypted
 * only when every member had the tick (src/cluster/members.ts plainFromOld). The ticks are dropped from the linked PCs as
 * they are read, so the next save writes them no more and this reads nothing the time after.
 */
export function clusterFromOld(s: Partial<Settings>): ClusterSet {
  const c = cleanCluster(s.cluster);
  const list = oldRemotes(s.remotes) as (Remote & { plainLink?: unknown })[];
  if (!list.some(r => 'plainLink' in r)) return c;
  return plainFromOld(c, list.filter(r => r.plainLink === true).map(r => r.id));
}

/**
 * A chat file's lines, with any entry that is not a line left out (null, a number, a list, no role, words that are not
 * text): handed to the page, one such entry made every Send in that chat fail with a code error (stress test CHAT-S14,
 * 5 Dec 2026). A line with no time gets an empty one. `dropped`: how many were left out or mended (see below).
 */
export function realLines(raw: unknown): { lines: ChatLine[]; dropped: number } {
  if (!Array.isArray(raw)) return { lines: [], dropped: 0 };
  const lines: ChatLine[] = [];
  let mended = 0;
  for (const l of raw) {
    const c = l as ChatLine;
    const ok = !!l && typeof l === 'object' && !Array.isArray(l) && (c.role === 'user' || c.role === 'assistant') && typeof c.content === 'string';
    if (!ok) continue;
    // A picture or saved-files note not in the shape it is written in (one threw on every send of its chat) is dropped; the message stays.
    const badPicture = c.picture != null && (typeof c.picture !== 'object' || typeof c.picture.prompt !== 'string');
    const badSaved = c.filesSaved != null && typeof c.filesSaved !== 'string';
    const line = typeof c.at === 'string' && !badPicture && !badSaved ? c : { ...c, at: typeof c.at === 'string' ? c.at : '' };
    if (badPicture) delete line.picture;
    if (badSaved) delete line.filesSaved;
    if (badPicture || badSaved) mended++;
    lines.push(line);
  }
  return { lines, dropped: raw.length - lines.length + mended };
}

/** The choices for how often projects are backed up to linked PCs (minutes); anything else is every 10 minutes. */
/** 0: off, the default (not everyone wants their projects on another PC); else every 10 minutes, hour or day. */
export const BACKUP_MINUTES = [0, 10, 60, 1440] as const;
export const cleanBackupMinutes = (v: unknown): number => (BACKUP_MINUTES.includes(Number(v) as 10) ? Number(v) : 0);

/** A change to the settings: any field, a pane in part. */
export type SettingsChange = { [K in keyof Settings]?: K extends 'chat' | 'image' ? Partial<PaneSettings> : Settings[K] };
/**
 * How a save changes one field (T24): 'merge' adds the keys given to the ones kept (a pane, a per-model map; a field not
 * there and not given stays not there), 'replace' takes what is given unless it is undefined or null, 'set' takes it
 * unless undefined. A function decides by itself (`old` the field before, `given` the change's, `s` and `change` whole).
 */
type Save = 'merge' | 'replace' | 'set' | ((old: unknown, given: unknown, s: Settings, change: SettingsChange) => unknown);
interface Field {
  /** How the field is read from the file (`s`, any shape); none: carried as the file has it. */
  load?: (s: Partial<Settings>) => unknown;
  save: Save;
}
function merged(save: Save, old: unknown, given: unknown, s: Settings, change: SettingsChange): unknown {
  if (typeof save === 'function') return save(old, given, s, change);
  if (save === 'replace') return given ?? old;
  if (save === 'set') return given !== undefined ? given : old;
  return old === undefined && given === undefined ? undefined : { ...(old as object), ...(given as object) };
}
/**
 * Every setting's rule, in one place (T24): how a file's value is read, and how a save changes it. A test holds every
 * field of Settings to a row, so a new setting is never saved as nothing. Anything not here (written by a newer copy,
 * or retired) is carried through as the file has it.
 */
const FIELDS: { [K in keyof Settings]-?: Field } = {
  chat: { load: s => paneOf(s.chat), save: 'merge' },
  image: { load: s => paneOf(s.image), save: 'merge' },
  loadSeconds: { load: s => s.loadSeconds ?? {}, save: 'merge' },
  ctxKept: { save: 'merge' },
  timings: { load: s => s.timings ?? {}, save: 'merge' },
  draftDays: { load: s => s.draftDays ?? 0, save: 'replace' },
  projectBackupMinutes: { load: s => cleanBackupMinutes(s.projectBackupMinutes), save: 'replace' },
  // A file naming the character taken out of the app reads as Standard.
  who: { load: s => (s.who && s.who !== 'partner' ? s.who : 'standard'), save: 'replace' },
  tone: { load: s => s.tone ?? 'natural', save: 'replace' },
  imageAs: { load: s => s.imageAs ?? '', save: 'replace' },
  workspace: { load: s => s.workspace ?? '', save: 'replace' },
  run: { load: s => s.run ?? {}, save: 'merge' },
  foldWait: { load: s => (s.foldWait && typeof s.foldWait === 'object' ? s.foldWait : {}), save: 'merge' },
  webSearch: { load: s => cleanSearch(s.webSearch), save: 'replace' },
  permissions: { load: s => cleanPermissions(s.permissions), save: 'replace' },
  // Each linked PC without the fields older copies kept on it (its staff, its plain-link switch: now the cluster's).
  remotes: { load: s => oldRemotes(s.remotes).map(({ staff: _retired, plainLink: _old, ...r }: Remote & { staff?: unknown; plainLink?: unknown }) => ({ ...r, ...(Array.isArray(r.models) ? { models: cleanShared(r.models) } : {}) })), save: 'replace' },
  // The cluster names linked PCs only: worked out again from the remotes at every save (and after a load, in load).
  cluster: { load: s => clusterFromOld(s), save: (old, given, s, change) => onlyLinked((given ?? old) as ClusterSet, (change.remotes ?? s.remotes).map(r => r.id)) },
  chatId: { load: s => (typeof s.chatId === 'string' ? s.chatId : ''), save: 'replace' },
  managerName: { load: s => (typeof s.managerName === 'string' ? s.managerName : ''), save: 'replace' },
  // Settings saved before the host had its own model start with the chat model picked then.
  hostModel: { load: s => (typeof s.hostModel === 'string' ? s.hostModel : s.chat?.model ?? ''), save: 'replace' },
  helpModel: { save: 'set' },
  maxPlain: { load: s => s.maxPlain === true, save: (old, given) => (given !== undefined ? given === true : old) },
};
/** The settings' field names, as the table holds them (for the test that every field has a row). */
export const SETTINGS_FIELDS = Object.keys(FIELDS) as (keyof Settings)[];

export class Store {
  readonly dir: string;
  private cache: Settings | null = null;
  /** The first read, shared by every caller that asks before it finishes. */
  private loading: Promise<Settings> | null = null;
  /** Told after every chat file is written (src/chats.ts keeps each chat's title, count and time from it). */
  onChatSaved: ((file: string, lines: ChatLine[]) => Promise<void>) | null = null;

  constructor(dir: string) {
    this.dir = dir;
  }

  /** `fallback` only when the file is not there; a damaged one is set aside and reported (src/atomic.ts readData). */
  readJson<T>(name: string, fallback: T, o: { leave?: boolean; kind?: 'list' | 'object' } = {}): Promise<T> {
    return readData(join(this.dir, name), fallback, o);
  }

  /** Reads, changes and saves one JSON file in one turn (src/atomic.ts updateData): a change made meanwhile is kept. */
  updateJson<T>(name: string, fallback: T, change: (now: T) => T | undefined | Promise<T | undefined>): Promise<T> {
    return updateData(join(this.dir, name), fallback, change);
  }

  async writeJson(name: string, value: unknown): Promise<void> {
    await writeAtomic(join(this.dir, name), JSON.stringify(value, null, 1));
  }

  settings(): Promise<Settings> {
    if (this.cache) return Promise.resolve(this.cache);
    // A read that failed (the file held by another program for a moment) is tried again at the next ask, never kept.
    return (this.loading ??= this.load().catch(e => {
      this.loading = null;
      throw e;
    }));
  }

  /** The copy of the last settings read whole (stable review D1): a damaged settings.json takes it back, linked PCs included. */
  private settingsCopy(): string {
    return join(this.dir, 'settings.json.bak');
  }

  /** Writes the copy; never throws (the settings themselves are already saved). */
  private async keepSettingsCopy(value: unknown): Promise<void> {
    await writeAtomic(this.settingsCopy(), JSON.stringify(value, null, 1)).catch(e => console.error(`The copy of the settings could not be saved: ${(e as Error).message}`));
  }

  private async load(): Promise<Settings> {
    const file = join(this.dir, 'settings.json');
    let raw = await this.readJson<unknown>('settings.json', {});
    const whole = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).length > 0;
    if (whole(raw)) {
      // Kept once a start, from a file read whole.
      await this.keepSettingsCopy(raw);
    } else if (damaged().some(d => d.file === file && !d.mended)) {
      // The file was set aside as damaged: the last copy read whole takes its place, so linked PCs and their keys, the
      // permissions and every other setting are not all reset (stable review D1).
      const copy = await readData<unknown>(this.settingsCopy(), null, { leave: true }).catch(() => null);
      if (whole(copy)) {
        raw = copy;
        await writeAtomic(file, JSON.stringify(copy, null, 1)).catch(notSaved('settings', file));
        markMended(file);
        console.error('settings.json could not be read: the copy kept at the last start took its place.');
      }
    }
    // A file that is not an object (null, a list) holds no settings: it reads as none, so TOMLIN still starts.
    const s = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Partial<Settings>;
    // Fields this version does not know (written by a newer copy, or retired here) are carried through, so going back
    // never erases them.
    if (!this.cache) {
      const read: Record<string, unknown> = { ...s };
      for (const [k, f] of Object.entries(FIELDS) as [keyof Settings, Field][]) if (f.load) read[k] = f.load(s);
      this.cache = read as unknown as Settings;
    }
    this.cache.cluster = onlyLinked(this.cache.cluster, this.cache.remotes.map(r => r.id));
    POLITE.delay = this.cache.permissions.webDelay;
    return this.cache;
  }

  /** The settings already read (null before the first read), for code that cannot wait. */
  peek(): Settings | null {
    return this.cache;
  }

  /** Each field changed by its row in FIELDS: the panes and the per-model maps are merged key by key; `remotes` is replaced whole. */
  async saveSettings(change: SettingsChange): Promise<Settings> {
    await this.settings();
    // Read after the wait: another save may have changed it meanwhile, and its change must stay.
    const s = this.cache!;
    const out: Record<string, unknown> = { ...s };
    for (const [k, f] of Object.entries(FIELDS) as [keyof Settings, Field][]) {
      const v = merged(f.save, s[k], change[k], s, change);
      if (v !== undefined) out[k] = v;
    }
    this.cache = out as unknown as Settings;
    POLITE.delay = this.cache.permissions.webDelay;
    const next = this.cache;
    try {
      await this.writeJson('settings.json', next);
    } catch (e) {
      // Not saved (a full disk): the settings go back to what the file holds, unless a later change already replaced them.
      if (this.cache === next) this.cache = s;
      throw e;
    }
    // The linked PCs and the permissions are the settings hardest to make again: the copy follows their changes at once.
    if (change.remotes || change.permissions) await this.keepSettingsCopy(next);
    return next;
  }

  /** Each character keeps its own conversation, so Standard answers are never read by the optional character and the other way round. */
  async chat(file = 'chat.json'): Promise<ChatLine[]> {
    return realLines(await this.readJson<unknown>(file, [])).lines;
  }

  async saveChat(lines: ChatLine[], file = 'chat.json'): Promise<void> {
    await this.writeJson(file, lines);
    await this.onChatSaved?.(file, lines);
  }

  /** How many times each chat file was emptied or deleted (Clear, Delete) since the start. */
  private chatGens = new Map<string, number>();

  /** A mark taken when an answer starts: `changeChat(file, fn, mark)` saves nothing once the chat was cleared since. */
  chatMark(file: string): number {
    return this.chatGens.get(file) ?? 0;
  }

  /** Chat files deleted since the start: no change, marked or not, writes one back. */
  private goneChats = new Set<string>();

  /** Clear or Delete: an answer still running in this chat must not write its old lines back. `gone`: deleted, so nothing writes it again. */
  chatEmptied(file: string, gone = false): void {
    this.chatGens.set(file, this.chatMark(file) + 1);
    if (gone) this.goneChats.add(file);
  }

  /** A chat made with a file deleted before (its id chosen by the caller): written as any other again. */
  chatMade(file: string): void {
    this.goneChats.delete(file);
  }

  /**
   * Reads, changes and saves a chat in one turn, so lines added meanwhile (another answer, a picture) are kept.
   * `change` gives back the new lines, or undefined to save nothing. With `mark` (from chatMark when the answer
   * started), nothing is saved once the chat was cleared or deleted since. Returns the lines saved, or null.
   */
  async changeChat(file: string, change: (lines: ChatLine[]) => ChatLine[] | undefined, mark?: number): Promise<ChatLine[] | null> {
    let saved: ChatLine[] | null = null;
    await updateData<unknown>(join(this.dir, file), [], async raw => {
      if (mark !== undefined && mark !== this.chatMark(file)) return undefined;
      if (this.goneChats.has(file)) return undefined;
      const { lines, dropped } = realLines(raw);
      const next = change(lines);
      // Entries that are not lines are left out of what is saved; the file as it was is kept aside first.
      if (next && dropped) await setAside(join(this.dir, file)).catch(() => undefined);
      if (next) saved = next;
      return next;
    });
    if (saved) await this.onChatSaved?.(file, saved);
    return saved;
  }
}
