// What TOMLIN keeps between runs, in the data folder: settings (per pane: last model picked, device, CPU cores, idle
// unload) and the chat. Written whole each time, through a temporary file, so a crash never leaves half a file.
import { join } from 'node:path';
import { POLITE, cleanSearch, type SearchSetting, type ToolUse } from './webtools.ts';
import { cleanPermissions, type Permissions } from './permits.ts';
import type { Asked } from './worker.ts';
import type { HeldRunner } from './runtimes.ts';
import { cleanShared, type SharedModel } from './nodestaff.ts';
import { cleanCluster, onlyLinked, type ClusterSet } from './cluster/members.ts';
import { readData, setAside, updateData, writeAtomic } from './atomic.ts';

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
  /** Chat only: load the model early while TOMLIN waits, then warm it (src/preload.ts). Unset counts as on. */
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
  /** RETIRED with "Who does the work" (each job's team took its place): kept in old settings files, read by nothing. */
  jobModels: Record<string, string>;
  /** Worker PCs this one has paired with (the token is this PC's key to that worker). */
  remotes: Remote[];
  /** The cluster entry: a saved set of linked PCs with one on/off switch (src/cluster/members.ts). */
  cluster: ClusterSet;
  /** Retired in 2.0.30 ("Keep loaded" was dropped): kept in the file for older copies, read by nothing. */
  keep: string[];
  /** The chat open now (an id from src/chats.ts); '' = none yet: the first message starts one. */
  chatId: string;
  /** The name the manager answers to, given by him; '' = "TOMLIN". */
  managerName: string;
  /**
   * The host's own chat model (its pencil in the left panel, or what was connected in its chat): opening a hire's chat
   * no longer changes what the host answers on. Settings saved before it start with the chat model picked then.
   */
  hostModel: string;
  /** RETIRED with "Who does the work" (each job's team took its place): kept in old settings files, read by nothing. */
  bigReads: 'biggest' | 'picked';
  /** The chat model Help answers on (src/server/help.ts), picked on the Help page; unset: the recommended one, if here. */
  helpModel?: string;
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
  /**
   * "Don't borrow from it" (Max mode): this PC never borrows that PC's card and RAM, even when its owner ticked "Allow to
   * be used as part of a cluster" there. Off unless ticked: that one tick on the lending PC is the permission. Set here;
   * TOMLIN_MAX, when it names PCs, overrides. (2.0.89 and before saved `borrowMax`, a tick needed as well: now ignored.)
   */
  noBorrow?: boolean;
  /**
   * "Unencrypted cluster link" (Max mode and the cluster): borrow from this PC over a stream that is not sealed after its
   * sealed opening, when that PC's own "Allow unencrypted cluster links" is ticked too (src/jobrun/maxhost.ts). Faster on
   * the network; anything on the home network could read or change it. Off unless ticked here.
   */
  plainLink?: boolean;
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
  /** Stop was pressed part way (in the chat, or the queue's Stop): the words so far are kept. A queued message runs again on Resume. */
  stopped?: boolean;
  /** The documents' pages the model was given for this answer ("manual.pdf page 31"), then the web pages it opened, shown under it. */
  sources?: string;
  /** What save_file saved for this answer ("Saved: rust-releases.md (170 bytes)"), shown under it. */
  filesSaved?: string;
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
  /** The connection to the linked PC writing this answer was lost: it is still owed (src/outbox.ts), with Reconnect. */
  waiting?: { rid: string; pc: string; name: string };
  /** Said under the answer, never sent to a model ("Collected from Worker PC after the connection was lost."). */
  note?: string;
  /** An older message brought back with Find in this chat (src/layers.ts recallLine): his line, sent with his next message. */
  recalled?: boolean;
}

const DEFAULT_PANE: PaneSettings = { model: null, asked: 'auto', threads: 0, idleMinutes: 0 };
/** Up to 2.3.2 every PC saved 10 idle minutes as the default. Since 2.3.3 models stay loaded unless the owner sets
 * minutes, so a 10 nobody chose reads as 0 (never). A value the owner set (idleSet) is kept as it is. */
export function paneOf(saved: Partial<PaneSettings> | undefined): PaneSettings {
  const p = { ...DEFAULT_PANE, ...saved };
  return !p.idleSet && p.idleMinutes === 10 ? { ...p, idleMinutes: 0 } : p;
}

/**
 * A chat file's lines, with any entry that is not a line left out (null, a number, a list, no role, words that are not
 * text): handed to the page, one such entry made every Send in that chat fail with a code error (stress test CHAT-S14,
 * 5 Dec 2026). A line with no time gets an empty one. `dropped`: how many were left out.
 */
export function realLines(raw: unknown): { lines: ChatLine[]; dropped: number } {
  if (!Array.isArray(raw)) return { lines: [], dropped: 0 };
  const lines: ChatLine[] = [];
  for (const l of raw) {
    const ok = !!l && typeof l === 'object' && !Array.isArray(l) && ((l as ChatLine).role === 'user' || (l as ChatLine).role === 'assistant') && typeof (l as ChatLine).content === 'string';
    if (ok) lines.push(typeof (l as ChatLine).at === 'string' ? (l as ChatLine) : { ...(l as ChatLine), at: '' });
  }
  return { lines, dropped: raw.length - lines.length };
}

/** The choices for how often projects are backed up to linked PCs (minutes); anything else is every 10 minutes. */
export const BACKUP_MINUTES = [10, 60, 1440] as const;
/** An hour unless the person chose otherwise: every 10 minutes kept the network and the linked PCs busy (13 Dec 2026). */
export const cleanBackupMinutes = (v: unknown): number => (BACKUP_MINUTES.includes(Number(v) as 10) ? Number(v) : 60);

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

  private async load(): Promise<Settings> {
    const raw = await this.readJson<unknown>('settings.json', {});
    // A file that is not an object (null, a list) holds no settings: it reads as none, so TOMLIN still starts.
    const s = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Partial<Settings>;
    // Fields this version does not know (written by a newer copy) are carried through, so going back never erases them.
    this.cache ??= { ...s, chat: paneOf(s.chat), image: paneOf(s.image), loadSeconds: s.loadSeconds ?? {}, timings: s.timings ?? {}, draftDays: s.draftDays ?? 0, projectBackupMinutes: cleanBackupMinutes(s.projectBackupMinutes), who: s.who && s.who !== 'partner' ? s.who : 'standard', tone: s.tone ?? 'natural', imageAs: s.imageAs ?? '', workspace: s.workspace ?? '', run: s.run ?? {}, foldWait: s.foldWait && typeof s.foldWait === 'object' ? s.foldWait : {}, webSearch: cleanSearch(s.webSearch), permissions: cleanPermissions(s.permissions), jobModels: s.jobModels ?? {}, remotes: (Array.isArray(s.remotes) ? s.remotes : []).filter(r => r && typeof r === 'object').map(({ staff: _retired, ...r }: Remote & { staff?: unknown }) => ({ ...r, ...(Array.isArray(r.models) ? { models: cleanShared(r.models) } : {}) })), cluster: cleanCluster(s.cluster), keep: Array.isArray(s.keep) ? s.keep.filter(x => typeof x === 'string') : [], chatId: typeof s.chatId === 'string' ? s.chatId : '', managerName: typeof s.managerName === 'string' ? s.managerName : '', hostModel: typeof s.hostModel === 'string' ? s.hostModel : s.chat?.model ?? '', bigReads: s.bigReads === 'picked' ? 'picked' : 'biggest' };
    this.cache.cluster = onlyLinked(this.cache.cluster, this.cache.remotes.map(r => r.id));
    POLITE.delay = this.cache.permissions.webDelay;
    return this.cache;
  }

  /** The settings already read (null before the first read), for code that cannot wait. */
  peek(): Settings | null {
    return this.cache;
  }

  /** `run` and `jobModels` are merged key by key; `remotes` is replaced whole. */
  async saveSettings(change: { chat?: Partial<PaneSettings>; image?: Partial<PaneSettings>; loadSeconds?: Record<string, number>; ctxKept?: Record<string, string>; timings?: Settings['timings']; draftDays?: number; projectBackupMinutes?: number; who?: string; tone?: string; imageAs?: string; workspace?: string; run?: Record<string, RunOptions>; foldWait?: Record<string, number>; webSearch?: SearchSetting; permissions?: Permissions; jobModels?: Record<string, string>; remotes?: Remote[]; cluster?: ClusterSet; keep?: string[]; chatId?: string; managerName?: string; hostModel?: string; bigReads?: 'biggest' | 'picked'; helpModel?: string }): Promise<Settings> {
    await this.settings();
    // Read after the wait: another save may have changed it meanwhile, and its change must stay.
    const s = this.cache!;
    this.cache = { ...s, chat: { ...s.chat, ...change.chat }, image: { ...s.image, ...change.image }, loadSeconds: { ...s.loadSeconds, ...change.loadSeconds }, ...(change.ctxKept ? { ctxKept: { ...s.ctxKept, ...change.ctxKept } } : {}), timings: { ...s.timings, ...change.timings }, draftDays: change.draftDays ?? s.draftDays, projectBackupMinutes: change.projectBackupMinutes ?? s.projectBackupMinutes, who: change.who ?? s.who, tone: change.tone ?? s.tone, imageAs: change.imageAs ?? s.imageAs, workspace: change.workspace ?? s.workspace, run: { ...s.run, ...change.run }, foldWait: { ...s.foldWait, ...change.foldWait }, webSearch: change.webSearch ?? s.webSearch, permissions: change.permissions ?? s.permissions, jobModels: { ...s.jobModels, ...change.jobModels }, remotes: change.remotes ?? s.remotes, cluster: onlyLinked(change.cluster ?? s.cluster, (change.remotes ?? s.remotes).map(r => r.id)), keep: change.keep ?? s.keep, chatId: change.chatId ?? s.chatId, managerName: change.managerName ?? s.managerName, hostModel: change.hostModel ?? s.hostModel, bigReads: change.bigReads ?? s.bigReads, ...(change.helpModel !== undefined ? { helpModel: change.helpModel } : {}) };
    POLITE.delay = this.cache.permissions.webDelay;
    const next = this.cache;
    try {
      await this.writeJson('settings.json', next);
    } catch (e) {
      // Not saved (a full disk): the settings go back to what the file holds, unless a later change already replaced them.
      if (this.cache === next) this.cache = s;
      throw e;
    }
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

  /** Clear or Delete: an answer still running in this chat must not write its old lines back. */
  chatEmptied(file: string): void {
    this.chatGens.set(file, this.chatMark(file) + 1);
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
