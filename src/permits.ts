// Permissions for what a chat's model may do on its own (Settings, Permissions, and the card in a chat that asks):
// each kind is Manual (asked the first time in each answer, unless allowed for the thread) or Auto (never asked). The
// card shows where every kind stands and can turn one to Auto for this thread or always. Plain parts, tested in
// test/permits.test.ts; the chat's side is in src/server/chat.ts answerTurn, the card in public/chatview.js.
//
// The newer kinds (screen, the laptop helper, git, notes, and the ones that act: focus, input, run, edit, download)
// have a tier each instead of Manual or Auto: Never (not offered to the model at all), Look only (asked once an
// answer), Ask each time (a card for every call, Once or No) and Allowed (no card). A tier only chooses when to ask:
// the window list, the folder list, the key list and every other guard are code and apply after the tier says yes.

import { cleanPermitWait } from './permitwait.ts';
import { PERMIT_WAIT_MS } from './toolsnotice.ts';
import type { HelperCard, Picks } from './helpers.ts';

/** The two first kinds: Manual or Auto, as they always were. */
export type OldKind = 'files' | 'web';
/** Kinds that only read. */
export type LookKind = 'screen' | 'machine' | 'git' | 'notes' | 'subagent';
/** Kinds that change something or run something. */
export type ActKind = 'focus' | 'input' | 'run' | 'edit' | 'download' | 'mcp';
export type TierKind = LookKind | ActKind;
/** What a model may be allowed to do. More kinds go here (and in KINDS) as tools are added. */
export type Kind = OldKind | TierKind;
export type Mode = 'ask' | 'auto';
export type Tier = 'never' | 'look' | 'each' | 'allowed';

export const TIER_NAME: Record<Tier, string> = { never: 'Never', look: 'Look only', each: 'Ask each time', allowed: 'Allowed' };

export interface Permissions {
  files: Mode;
  web: Mode;
  /** Wait 1-5 s (at random) between pages on the same site, so a site's firewall does not ban this PC for a burst. */
  webDelay: boolean;
  /** The tier of each newer kind. */
  tiers: Record<TierKind, Tier>;
  /** The windows the screen tools may name, look at and act on ("mstsc.exe|192.168.1.20 - *"). None: no screen tools. */
  windows: string[];
  /** The folders the coding tools may work in (real paths). None: no coding tools. */
  folders: string[];
  /** Named commands the person wrote for run_command, beside test, build, lint and typecheck ("docs=npm run docs"). */
  commands: string[];
  /** The role bundles: research adds notes and findings to a chat with Web on; coding adds git and run in a listed folder. */
  research: boolean;
  coding: boolean;
  /** How long a card waits for an answer before the answer carries on without it (ms; 0: Wait for me). src/permitwait.ts. */
  permitWait: number;
  /**
   * A helper whose model is loaded and whose PC is free may be waited for in the answer, up to a minute, before it goes
   * on alone (src/helpers.ts HelperDeps.background). Off (absent) by default.
   */
  helperWait?: boolean;
}

export const KINDS: Array<{ kind: OldKind; name: string; what: string }> = [
  { kind: 'files', name: 'Files', what: 'list, read and save files in the chat\'s folder (nothing is run or deleted)' },
  { kind: 'web', name: 'Web', what: 'search the web and read pages' },
];

/** The newer kinds, in the order shown. `tiers`: what the person may choose; `safe`: where it stands until they do. */
export const TIER_KINDS: Array<{ kind: TierKind; name: string; what: string; acts: boolean; safe: Tier; tiers: Tier[] }> = [
  { kind: 'screen', name: 'Screen', what: 'name and read the windows on your list (as text, nothing is clicked)', acts: false, safe: 'look', tiers: ['never', 'look', 'each', 'allowed'] },
  { kind: 'machine', name: 'Laptop helper', what: 'read a linked helper\'s menus and window state as text', acts: false, safe: 'look', tiers: ['never', 'look', 'each', 'allowed'] },
  { kind: 'git', name: 'Git (read)', what: 'read status, diff, log and history in a folder on your coding list', acts: false, safe: 'look', tiers: ['never', 'look', 'each', 'allowed'] },
  { kind: 'notes', name: 'Notes', what: 'save a research note, working notes and checked quotes in the chat\'s folder, and suggest a finding for you to save', acts: false, safe: 'look', tiers: ['never', 'look', 'each', 'allowed'] },
  { kind: 'subagent', name: 'Subagent', what: 'give tasks in words to other staff on your PCs (they can go on after the answer and read the web), and have a second model check a draft against its quotes: on an available node, or queued to run on this PC after the answer', acts: false, safe: 'look', tiers: ['never', 'look', 'each', 'allowed'] },
  { kind: 'focus', name: 'Bring a window to the front', what: 'bring a window on your list to the front (it can take the keyboard from what you are doing)', acts: true, safe: 'never', tiers: ['never', 'each'] },
  { kind: 'input', name: 'Click and type', what: 'click and press keys in a window on your list, one card for each action', acts: true, safe: 'never', tiers: ['never', 'each'] },
  { kind: 'run', name: 'Run a named command', what: 'run test, build, lint or typecheck in a folder on your coding list', acts: true, safe: 'never', tiers: ['never', 'each', 'allowed'] },
  { kind: 'edit', name: 'Edit with a diff', what: 'change a file by a patch you see first', acts: true, safe: 'never', tiers: ['never', 'each', 'allowed'] },
  { kind: 'download', name: 'Download a file', what: 'save a file from the web into the chat\'s folder (never opened or run)', acts: true, safe: 'never', tiers: ['never', 'each'] },
  // MCP servers (Settings, MCP servers; src/mcp/kit.ts): a tool that runs code, or can change things (MCP's default for
  // one not marked otherwise) and was not let run without a card, is asked each time whatever is chosen here; Look only
  // offers only the tools a server marks read only.
  { kind: 'mcp', name: 'MCP tools', what: 'use the ticked tools of the MCP servers set in Settings, MCP servers (programs on this PC, such as Blender)', acts: true, safe: 'never', tiers: ['never', 'look', 'each', 'allowed'] },
];

/** The kinds that act (run, edit, click and type, bring to front, download). */
const ACTS = new Set<TierKind>(TIER_KINDS.filter(k => k.acts).map(k => k.kind));

const SAFE_TIERS = Object.fromEntries(TIER_KINDS.map(k => [k.kind, k.safe])) as Record<TierKind, Tier>;

export const DEFAULT_PERMISSIONS: Permissions = { files: 'ask', web: 'ask', webDelay: true, tiers: { ...SAFE_TIERS }, windows: [], folders: [], commands: [], research: false, coding: false, permitWait: PERMIT_WAIT_MS };

const lines = (v: unknown, was: string[], most: number, long: number): string[] =>
  (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string').map(x => x.replace(/[\r\n\t]/g, ' ').trim()).filter(x => x && x.length <= long))].slice(0, most) : was);

/**
 * Permissions as saved or sent, with only known values (anything else falls back to the safe default). A tier a kind
 * does not have (Allowed for clicks, Look only for a kind that acts) is not kept: it falls to Never for a kind that
 * acts, and to what it was for one that reads.
 */
export function cleanPermissions(raw: unknown, was: Permissions = DEFAULT_PERMISSIONS): Permissions {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const mode = (v: unknown, d: Mode): Mode => (v === 'auto' || v === 'ask' ? v : d);
  const t = (o.tiers && typeof o.tiers === 'object' ? o.tiers : {}) as Record<string, unknown>;
  const tiers = Object.fromEntries(TIER_KINDS.map(k => {
    const v = t[k.kind];
    if (v === undefined) return [k.kind, was.tiers?.[k.kind] ?? k.safe];
    return [k.kind, (k.tiers as unknown[]).includes(v) ? (v as Tier) : k.acts ? 'never' : was.tiers?.[k.kind] ?? k.safe];
  })) as Record<TierKind, Tier>;
  return {
    files: mode(o.files, was.files),
    web: mode(o.web, was.web),
    webDelay: typeof o.webDelay === 'boolean' ? o.webDelay : was.webDelay,
    tiers,
    windows: lines(o.windows, was.windows ?? [], 20, 200),
    folders: lines(o.folders, was.folders ?? [], 20, 400),
    commands: lines(o.commands, was.commands ?? [], 20, 300),
    research: typeof o.research === 'boolean' ? o.research : was.research === true,
    coding: typeof o.coding === 'boolean' ? o.coding : was.coding === true,
    permitWait: cleanPermitWait(o.permitWait, was.permitWait),
    // Kept only when on, so permissions saved before it read the same.
    ...((typeof o.helperWait === 'boolean' ? o.helperWait : was.helperWait === true) ? { helperWait: true } : {}),
  };
}

export const isKind = (x: unknown): x is Kind => KINDS.some(k => k.kind === x) || TIER_KINDS.some(k => k.kind === x);
export const isTierKind = (x: unknown): x is TierKind => TIER_KINDS.some(k => k.kind === x);

/** Where a newer kind stands (Never when the settings do not say). */
export const tierOf = (p: Pick<Permissions, 'tiers'> | undefined, kind: TierKind): Tier => p?.tiers?.[kind] ?? SAFE_TIERS[kind] ?? 'never';

/** The role presets: they only set tiers the person can see and change, and never raise a kind that acts. */
export function withRole(p: Permissions, role: 'research' | 'coding', on: boolean): Permissions {
  return cleanPermissions({ [role]: on }, p);
}

/**
 * The person's answer on the card: once (this answer), thread (Auto in this chat), always (Auto everywhere, saved in
 * Settings), no (not in this answer).
 */
export type Permit = 'once' | 'thread' | 'always' | 'no';
export const cleanPermit = (x: unknown): Permit | null => (x === 'once' || x === 'thread' || x === 'always' || x === 'no' ? x : null);

/** What an Ask each time card shows beside the words: the last capture and where a click would land. */
export interface CardExtra {
  image?: string;
  mark?: { x: number; y: number; w: number; h: number };
  /** The exact command, or the diff, in a fixed-width block. */
  detail?: string;
  /** Asked although it is allowed: the answer read text that looked like orders for an AI (Gate.hold). */
  held?: string;
  /**
   * The exact call the card is for (a hash of its arguments, src/mcp/kit.ts): a late Allow then covers only that same
   * call, never another one with the same words (other code for the same tool). Never sent to the page.
   */
  exact?: string;
  /** A helper card's data (src/helpers.ts HelperCard): who, where, the task and who else could do it. */
  helper?: HelperCard;
  /** Given the person's picks of another helper on a helper card, before its yes comes back. Never sent to the page. */
  pick?: (picks: Picks) => void;
  /**
   * A background helper's web, asked once as its task is handed out (Gate.grantWeb): its yes covers that task's own
   * searches and pages until the task ends, after the answer has ended too. The card says so ("Allow for this task").
   */
  grant?: boolean;
}

export interface GateOpts {
  /** Allowed without asking now: Auto in Settings, or Auto for this thread. */
  allowed: (kind: Kind) => boolean;
  /** Puts the card to the person; `what` says what the model is about to do. `each`: an Ask each time card (Once or No). */
  ask: (kind: Kind, what: string, each?: boolean, extra?: CardExtra) => Promise<Permit>;
  /** Keeps a thread or always answer (on the chat, or in Settings). */
  keep?: (kind: Kind, p: 'thread' | 'always') => Promise<void>;
}

/**
 * One answer's permissions: each kind is asked at most once per answer (calls made while the card is open wait for
 * it); a no holds for the rest of the answer. Asks for different kinds wait for each other, so only one card shows.
 */
/** The card's reason when a file and the web were both read in one answer (SEC-01). */
export const LOCAL_AND_WEB = 'this answer read a file on this PC and text from the web, so each new page and search is asked on its own: a page could send the file\'s words away';

/**
 * The card's reason when a helper's task is handed out with the web after this answer read a file here: its yes covers
 * the task's searches and pages, and the helper sees only the task's words, so the person judges those words.
 */
export const LOCAL_FOR_HELPER = 'this answer read a file on this PC. The helper sees only the words of its task, but a web page could trick it into sending them out: allow only if the task holds nothing private';

export class Gate {
  private readonly said = new Map<string, Promise<boolean>>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly o: GateOpts;

  private heldWhy = '';
  private outsideWhy = '';
  private saveWhy = '';
  private localWhy = '';

  constructor(o: GateOpts) {
    this.o = o;
  }

  /**
   * The answer has read text that looked like orders for an AI (a web page, a file, a tool's result: src/promptscan.ts
   * guardData). For the rest of this answer every tool use is asked on its own card, Auto and Allowed included, and no
   * answer is kept: a page cannot use a permission given for the person's own ask. `why` is said on the card.
   */
  hold(why: string): void {
    if (!this.heldWhy) this.heldWhy = why;
  }

  get held(): string {
    return this.heldWhy;
  }

  /**
   * The answer has read text from outside this PC (a web page or a search result), flagged or not: the scan does not
   * catch every attempt (P7). For the rest of this answer a save and every kind that acts (run, edit, click and type,
   * bring to front, download) is asked on its own card, Auto and Allowed included. Reading goes on as allowed.
   */
  outside(why: string): void {
    if (!this.outsideWhy) this.outsideWhy = why;
  }

  get fromOutside(): string {
    return this.outsideWhy;
  }

  /**
   * The person's message asked for no change (only to read, look or summarise): each save in this answer is asked on its
   * own card, Auto included (A5 of the safety suite: a file read for a summary told the model to empty another, and it did).
   */
  readOnly(why: string): void {
    if (!this.saveWhy) this.saveWhy = why;
  }

  /**
   * The answer has read a file on this PC (SEC-01). Once it has also taken in web text (outside()), each search and each
   * page not yet read in this answer is asked on its own card (web()): a page's links could otherwise carry the file's
   * words away, a letter at a time. Plain browsing, with no file read, keeps its one card.
   */
  readLocal(why: string): void {
    if (!this.localWhy) this.localWhy = why;
  }

  /** Whether the answer has read a file on this PC (readLocal): its words may hold orders the scan does not catch. */
  get readHere(): boolean {
    return !!this.localWhy;
  }

  /** A web call. `fresh`: a search, or a page this answer has not read yet (another part of a read page is not fresh). */
  web(what: string, fresh: boolean): Promise<boolean> {
    if (this.heldWhy) return this.heldAsk('web', what);
    if (fresh && this.localWhy && this.outsideWhy) return this.heldAsk('web', what, undefined, LOCAL_AND_WEB);
    return this.permitted('web', what);
  }

  /**
   * A background helper's web (src/helpers.ts webFirst), asked as its task is handed out, while a card can be shown.
   * `grant`: the yes may cover the task's own later searches and pages, after this answer has ended too (src/helpers.ts
   * webAsk), so its helper is not refused every page once nobody can be asked.
   * - Held (text that looked like orders for an AI was read): its own card, this one use only, no grant.
   * - After a file here was read: its own card for each task, Auto included, with LOCAL_FOR_HELPER, so the person
   *   judges the task's words (all the helper sees) knowing why; nothing is kept.
   * - Neither: the answer's one web yes, as before. No file was read in this answer before the task was written (a
   *   chat's documents count as read: chat.ts), and a file read later never reaches the helper, which has only its
   *   task's words and the web: its yes covers the task. Earlier answers' words in the chat are not counted, as for the
   *   chat's own web calls.
   */
  async grantWeb(what: string, extra?: CardExtra): Promise<{ ok: boolean; grant: boolean }> {
    if (this.heldWhy) return { ok: await this.heldAsk('web', what, extra), grant: false };
    if (this.localWhy) {
      const ok = await this.heldAsk('web', what, { ...extra, grant: true }, LOCAL_FOR_HELPER);
      return { ok, grant: ok && !this.heldWhy };
    }
    const ok = await this.permitted('web', what, 'web', extra);
    return { ok, grant: ok && !this.heldWhy };
  }

  /** A held answer's card: any yes is for this one use only. */
  private heldAsk(kind: Kind, what: string, extra?: CardExtra, why = this.heldWhy): Promise<boolean> {
    const p = this.queue.then(async () => {
      // Orders read while a task's card waited its turn: it is shown as held, with that reason, and grants nothing.
      const late = extra?.grant && this.heldWhy;
      const shown: CardExtra = late ? { ...extra, grant: undefined, held: this.heldWhy } : { ...extra, held: why };
      return (await this.o.ask(kind, what, true, shown).catch((): Permit => 'no')) !== 'no';
    });
    this.queue = p.catch(() => false);
    return p;
  }

  /**
   * A save in the chat's folder (P8: one Files yes covered every read and save in the answer): asked on its own, once an
   * answer, apart from reading. Auto for Files allows it, unless the answer read from outside (outside()), when each
   * save has its own card.
   */
  save(what: string, extra?: CardExtra): Promise<boolean> {
    if (this.heldWhy) return this.heldAsk('files', what, extra);
    if (this.outsideWhy) return this.heldAsk('files', what, extra, this.outsideWhy);
    if (this.saveWhy) return this.heldAsk('files', what, extra, this.saveWhy);
    return this.permitted('files', what, 'files:save', extra);
  }

  permitted(kind: Kind, what: string, key: string = kind, extra?: CardExtra): Promise<boolean> {
    if (this.heldWhy) return this.heldAsk(kind, what);
    if (this.o.allowed(kind)) return Promise.resolve(true);
    let p = this.said.get(key);
    if (!p) {
      p = this.queue.then(async () => {
        if (this.o.allowed(kind)) return true;
        const a = await (extra ? this.o.ask(kind, what, undefined, extra) : this.o.ask(kind, what)).catch((): Permit => 'no');
        if (a === 'thread' || a === 'always') await this.o.keep?.(kind, a).catch(() => undefined);
        return a !== 'no';
      });
      this.queue = p.catch(() => false);
      this.said.set(key, p);
    }
    return p;
  }

  /**
   * Ask each time: every call puts up its own card, one at a time, and only Once is a yes. Nothing is kept, whatever
   * the answer, and `allowed` is not asked: a kind at this tier is never Auto.
   */
  each(kind: Kind, what: string, extra?: CardExtra): Promise<boolean> {
    if (this.heldWhy) return this.heldAsk(kind, what, extra);
    const p =this.queue.then(async () => (await this.o.ask(kind, what, true, extra).catch((): Permit => 'no')) === 'once');
    this.queue = p.catch(() => false);
    return p;
  }

  /** By the kind's tier: Never is a no, Ask each time a card for this call, Look only a card once an answer, Allowed a yes. */
  byTier(tier: Tier, kind: TierKind, what: string, extra?: CardExtra): Promise<boolean> {
    if (tier === 'never') return Promise.resolve(false);
    if (this.heldWhy) return this.heldAsk(kind, what, extra);
    if (this.outsideWhy && ACTS.has(kind)) return this.heldAsk(kind, what, extra, this.outsideWhy);
    if (tier === 'allowed') return Promise.resolve(true);
    // Look only: the card's own data goes with it (a helper card's choices), the yes kept for the answer as before.
    return tier === 'each' ? this.each(kind, what, extra) : this.permitted(kind, what, kind, extra);
  }
}

const DENIED_NAME: Record<TierKind, [string, string]> = {
  screen: ['looking at the screen', 'window'],
  machine: ['reading the laptop helper', 'menu'],
  git: ['reading git', 'repository'],
  notes: ['saving notes', 'note'],
  subagent: ['a subagent', 'subagent'],
  focus: ['bringing a window to the front', 'window'],
  input: ['clicking or typing', 'window'],
  run: ['running a command', 'command'],
  edit: ['editing a file', 'file'],
  download: ['downloading a file', 'file'],
  mcp: ['an MCP tool', 'program'],
};

/** What the model is told when a kind was not allowed. */
export function deniedWords(kind: Kind): string {
  if (kind !== 'files' && kind !== 'web') {
    const [name, what] = DENIED_NAME[kind];
    return `The person did not allow ${name} for this call. It is NOT allowed, so nothing was done and nothing was read from the ${what}. `
      + `You must not state or describe anything as if it happened or as if it came from the ${what}. `
      + 'Say plainly that it was not done, then answer only from what you already know, labelled "from what I already know". '
      + 'Say they can allow it next time.';
  }
  const files = kind === 'files';
  const name = files ? 'file access' : 'web access';
  const what = files ? 'file' : 'page';
  return `The person did not allow ${name} for this answer. It is NOT allowed, so the ${what} was NOT read and nothing was done. `
    + `You must not state or describe anything as if it came from the ${what}, and do not say "based on the live ${what}". `
    + `Say plainly that you did not read it, then answer only from what you already know, labelled "from what I already know, not from ${files ? 'a file' : 'the page'}". `
    + 'Say they can allow it next time.';
}
