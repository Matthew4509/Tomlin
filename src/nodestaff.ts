// What a node and a linked PC tell each other. A node lends nothing but its models: its owner ticks the ones linked PCs
// may use, and a linked PC hires its OWN staff on them (who they are, their notebooks and chats stay on that PC). Staff
// hired on a node and lent out (before 2.0.31) are retired: an old chat with one is kept to read, and says so. The
// plain parts, tested in test/nodestaff.test.ts.
import { isSeed } from './drawrefs.ts';

const PC_ID = /^[0-9a-f]{8}$/;

/** The "who" of an old chat with a hire who lived on a linked PC (retired in 2.0.31): "node:<PC id>:<hire id>". */
export function parseNodeWho(who: unknown): { pc: string; id: string } | null {
  const m = typeof who === 'string' ? /^node:([0-9a-f]{8}):([a-z0-9][a-z0-9-]{0,39})$/.exec(who) : null;
  return m ? { pc: m[1], id: m[2] } : null;
}

/** Said when an old chat with a hire who lived on a linked PC is used: what changed and the way on. */
export const RETIRED_NODE_HIRE = 'Linked PCs no longer lend their own staff: a node now only lets other PCs use its models. This chat is kept to read. To carry on, hire someone here on one of its models (Hire staff: pick that PC, then the model).';

const text = (v: unknown, n: number) => String(v ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);

// ---- Models a node lets linked PCs use ----
// Its owner ticks them on This PC ("Models other PCs may use"): chat models and picture models. A linked PC
// then hires its OWN staff on them; the node only loads the model and answers (or draws). Nothing is shared until a
// model is ticked.

/** One of a node's models that linked PCs may use, as its hello tells them. */
export interface SharedModel {
  id: string;
  name: string;
  /** A chat model (answers) or a picture model (draws). An older node sends chat models only. */
  kind: 'chat' | 'image';
  bytes: number;
  /** The context it is started with there (how much one answer can read). */
  ctx: number;
  /** Loaded there now (answers at once); else it loads when asked. */
  loaded: boolean;
  /** Answering (or drawing) something there now: a linked PC waits for it. */
  busy: boolean;
  /** Hidden by that PC's owner (Models on this PC, Hide): still usable, left out of the pick lists until "Show hidden". */
  hidden?: boolean;
  /** A split model with parts that are not beside its first part there: it cannot be loaded. An older node never says. */
  incomplete?: true;
  /** When it last answered or drew there (ms); absent when that PC has no record (or runs an older TOMLIN). */
  usedAt?: number;
  /** A chat model: its Guessing model there ('' = none), and the ones that PC could use (src/runset.ts). An older node sends neither. */
  draft?: string;
  guessers?: string[];
  /** A chat model: how it keeps its context there (cache type, and in RAM rather than on the card). An older node sends neither. */
  cache?: 'f16' | 'q8_0' | 'q4_0';
  kvRam?: boolean;
  /** A chat model: how fast it reads a prompt there (tokens a second, as last measured there), the longest context it was trained for, and the runner it is held to ('' = Auto). An older node sends none. */
  read?: number;
  trained?: number;
  runner?: string;
  /** A chat model: set there to load even if it does not seem to fit (src/store.ts RunOptions.force). Absent: off, or an older node. */
  force?: true;
  /** The hires on that PC who work on it, and as what (first choice, backup), so a linked PC's delete can say so. An older node sends none. */
  assigned?: { name: string; as: string[]; spare: boolean }[];
  /** Held in that PC's memory, not on its drive (src/memmodels.ts): gone at power-off. */
  memory?: true;
}

/** What a node tells linked PCs: every model on it (nothing to tick), chat models first, each list in its own order. */
export function sharedList(o: { models: { id: string; name: string; bytes: number; kind?: 'chat' | 'image'; memory?: boolean; incomplete?: string }[]; ctxOf: (id: string) => number; loaded: (id: string) => boolean; busy: (id: string) => boolean; hidden?: (id: string) => boolean; usedAt?: (id: string) => number | null; assigned?: (id: string) => { name: string; as: string[]; spare: boolean }[]; runOf?: (id: string) => { draft: string; guessers: string[]; cache?: 'f16' | 'q8_0' | 'q4_0'; kvRam?: boolean; read?: number; trained?: number; runner?: string; force?: boolean } }): SharedModel[] {
  const kindOf = (m: { kind?: 'chat' | 'image' }) => m.kind ?? 'chat';
  return [...o.models.filter(m => kindOf(m) === 'chat'), ...o.models.filter(m => kindOf(m) === 'image')].map(m => {
    const loaded = o.loaded(m.id);
    const kind = kindOf(m);
    const run = kind === 'chat' ? o.runOf?.(m.id) : undefined;
    const assigned = o.assigned?.(m.id) ?? [];
    return { id: m.id, name: m.name, kind, bytes: m.bytes, ctx: kind === 'image' ? 0 : o.ctxOf(m.id), loaded, busy: loaded && o.busy(m.id), ...(o.hidden?.(m.id) ? { hidden: true } : {}), ...(m.incomplete ? { incomplete: true as const } : {}), ...(o.usedAt?.(m.id) ? { usedAt: o.usedAt(m.id)! } : {}), ...(run ? { draft: run.draft, guessers: run.guessers, ...(run.cache ? { cache: run.cache, kvRam: run.kvRam === true } : {}), ...(run.read && run.read > 0 ? { read: Math.round(run.read * 10) / 10 } : {}), ...(run.trained && run.trained > 0 ? { trained: Math.round(run.trained) } : {}), ...(run.runner ? { runner: run.runner } : {}), ...(run.force ? { force: true as const } : {}) } : {}), ...(o.assigned ? { assigned } : {}), ...(m.memory ? { memory: true as const } : {}) };
  });
}

/** A model id as a node sent it: a short string with no control characters, else ''. */
const modelId = (v: unknown) => (typeof v === 'string' && v.length <= 300 && !/[\u0000-\u001f\u007f]/.test(v) ? v : '');

/** The hires a node says work on a model: at most 20, names capped, only the known ways of working on it. */
function cleanAssigned(raw: unknown[]): { name: string; as: string[]; spare: boolean }[] {
  const ways = ['first choice', 'backup', 'on it now'];
  return raw.slice(0, 20).map(r => (r && typeof r === 'object' ? r : {}) as Record<string, unknown>)
    .map(x => ({ name: text(x.name, 40), as: (Array.isArray(x.as) ? x.as : []).filter((a): a is string => typeof a === 'string' && ways.includes(a)), spare: x.spare === true }))
    .filter(x => x.name && x.as.length);
}

/**
 * The most models a node's hello is read for. It was 40: a node lists its chat models smallest first, so on a PC with
 * more than 40 the biggest ones (a 155 GB model just moved to another of its drives) were dropped here without a word,
 * and were then on none of its drives, in no list and in no picker on this PC.
 */
export const SHARED_MOST = 2000;

/** What a node sent as its shared models, made safe to keep and show: at most SHARED_MOST, names capped, numbers only. */
export function cleanShared(raw: unknown): SharedModel[] {
  if (!Array.isArray(raw)) return [];
  const out: SharedModel[] = [];
  const seen = new Set<string>();
  for (const r of raw.slice(0, SHARED_MOST)) {
    const x = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
    const id = modelId(x.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0);
    const kind = x.kind === 'image' ? 'image' : 'chat';
    const run = kind === 'chat' && Array.isArray(x.guessers) ? { draft: modelId(x.draft), guessers: x.guessers.map(modelId).filter(Boolean).slice(0, 40) } : {};
    const keeps = kind === 'chat' && (x.cache === 'f16' || x.cache === 'q8_0' || x.cache === 'q4_0') ? { cache: x.cache as 'f16' | 'q8_0' | 'q4_0', kvRam: x.kvRam === true } : {};
    out.push({ id, name: text(x.name, 80) || id, kind, bytes: n(x.bytes), ctx: kind === 'image' ? 0 : n(x.ctx) || 8192, loaded: x.loaded === true, busy: x.busy === true, ...(x.hidden === true ? { hidden: true } : {}), ...(x.incomplete === true ? { incomplete: true as const } : {}), ...(n(x.usedAt) ? { usedAt: n(x.usedAt) } : {}), ...run, ...keeps, ...(kind === 'chat' && Number(x.read) > 0 && Number(x.read) < 1e6 ? { read: Math.round(Number(x.read) * 10) / 10 } : {}), ...(kind === 'chat' && n(x.trained) ? { trained: n(x.trained) } : {}), ...(kind === 'chat' && typeof x.runner === 'string' && /^[a-z0-9-]{1,40}$/.test(x.runner) ? { runner: x.runner } : {}), ...(kind === 'chat' && x.force === true ? { force: true as const } : {}), ...(Array.isArray(x.assigned) ? { assigned: cleanAssigned(x.assigned) } : {}), ...(x.memory === true ? { memory: true as const } : {}) });
  }
  return out;
}

/**
 * Whether a linked PC may run a model here: still on this PC (every model on a node is lent), not while this PC lends
 * its card memory for Max mode (`lentTo`: to whom), and not answering something else. Null when it may; else the
 * refusal (said on that PC), whether it is only busy (that PC waits and asks again; so while it lends), and `lent` while it lends (MX1: a
 * model loaded or answering on a card an rpc-server holds fails out of memory, or ends the borrower's answer).
 */
export function modelRefusal(id: string, o: { onPc: (id: string) => string | null; busy: boolean; pcName: string; lentTo?: string | null }): { error: string; busy?: true; lent?: true } | null {
  const name = o.onPc(id);
  if (!name) return { error: `that model is not on "${o.pcName}" any more.` };
  // Said as busy too, so an asking PC (an older one waits only on `busy`) and its queue wait for the loan to end. The
  // word "busy" is in the words: a 2.3.33-2.3.40 queue puts an item back only for words it knows, and "busy" is one.
  if (o.lentTo) return { error: `"${o.pcName}" is busy lending its card memory to "${o.lentTo}" now (Max mode), so it runs none of its own models until that loan ends.`, busy: true, lent: true };
  if (o.busy) return { error: `${name} is answering something else on "${o.pcName}" now.`, busy: true };
  return null;
}

/** A chat model loaded on a node for a linked PC stays this long unused, so a reply minutes later does not reload it. */
export const CHAT_DROP_MS = 10 * 60_000;

/**
 * What becomes of a chat model a node loaded for linked PCs, at each look: kept, gone (unloaded), theirs (someone at
 * this PC answers on it), dropped (unused too long), or waiting. One the speed finder is testing is kept even while it is
 * unloaded between tries: the finder loads it again at the end, and it must still drop after (2 Nov: a node kept three
 * models loaded, 14 to 15 GB, long after the tests).
 */
export function chatVerdict(o: { state: string; lending: boolean; busyHere: boolean; testing: boolean; idleMs: number; dropMs?: number }): 'keep' | 'gone' | 'theirs' | 'drop' | 'wait' {
  if (o.testing) return 'keep';
  if (o.state !== 'connected' && o.state !== 'loading') return 'gone';
  if (o.lending || o.state === 'loading') return 'keep';
  if (o.busyHere) return 'theirs';
  return o.idleMs > (o.dropMs ?? CHAT_DROP_MS) ? 'drop' : 'wait';
}

/** "Free a model loaded for another PC" choices, in minutes while someone uses this PC; 0 is never. */
export const FREE_UNUSED_CHOICES = [0, 10, 30, 60] as const;
export const DEFAULT_FREE_UNUSED = 10;
export const cleanFreeUnused = (v: unknown): number => ((FREE_UNUSED_CHOICES as readonly number[]).includes(Number(v)) && v !== null && v !== '' ? Number(v) : DEFAULT_FREE_UNUSED);
/** Free memory below this (or under 8% of the total) while someone uses the PC: a model nobody uses goes sooner. */
export const LOW_FREE_BYTES = 2 * 2 ** 30;
/** Unused this long while memory is low and someone uses the PC. */
export const LOW_MEMORY_DROP_MS = 2 * 60_000;

/**
 * When a model loaded for linked PCs is let go for being unused: null = never, else after `ms` with `why` for the log.
 * Never on a USB node (a dedicated worker: it keeps one model at a time, and the next load unloads the idle one first,
 * src/loadrules.ts makeWay, L7) or when the owner chose Never; never while nobody is using the PC (Windows locked,
 * or no key press or mouse move for `idleMinutes`, src/maxlend.ts nobodyThere). With someone there: after the owner's
 * minutes, or after two minutes when free memory is low. No reading of who is there: as someone using it.
 */
export function unusedRule(o: { stick: boolean; freeUnused: number; nobodyThere: boolean | null; freeBytes: number; totalBytes: number }): { ms: number; why: string } | null {
  if (o.stick || o.freeUnused === 0 || o.nobodyThere === true) return null;
  if (o.freeBytes < Math.max(LOW_FREE_BYTES, o.totalBytes * 0.08)) return { ms: Math.min(LOW_MEMORY_DROP_MS, o.freeUnused * 60_000), why: 'free memory was low' };
  return { ms: o.freeUnused * 60_000, why: `someone is using this PC and it was unused for ${o.freeUnused} minutes` };
}

/**
 * The same for the picture model loaded for linked PCs. While it draws for one it is kept, even when it is started
 * again part-way (moved to the CPU, or with its weights in RAM): it stays theirs, and drops after.
 */
export function pictureVerdict(o: { id: string; model: string | null; state: string; drawing: boolean; busyHere: boolean; idleMs: number; dropMs: number }): 'keep' | 'gone' | 'theirs' | 'drop' | 'wait' {
  if (o.drawing) return 'keep';
  // Another model loaded: gone. The same model only between runners (a Cancel restarts it, a move to the CPU reloads
  // it): still theirs for a while, or the next "Free its memory" from that PC is refused as this PC's owner's own.
  if (o.model !== o.id) return 'gone';
  if (o.state !== 'connected' && o.state !== 'loading') return o.idleMs > o.dropMs ? 'gone' : 'wait';
  if (o.state === 'loading') return 'keep';
  if (o.busyHere) return 'theirs';
  return o.idleMs > o.dropMs ? 'drop' : 'wait';
}

/** Whether a picture model fits on the card beside what other models hold there now. No card known: yes. */
export function pictureRoom(o: { cardTotal: number | null; heldByOthers: number; need: number }): boolean {
  return o.cardTotal === null || o.cardTotal - o.heldByOthers >= o.need;
}

/** A linked PC's stream cut part-way, in plain words: "terminated" and "fetch failed" are fetch's own. Other words pass through. */
export function cutWords(pcName: string, message: string): string {
  return /^(terminated|fetch failed|other side closed|socket hang up)$/i.test(message.trim()) || /ECONNRESET|UND_ERR_SOCKET/.test(message)
    ? `"${pcName}" stopped sending part-way: the link closed (it may have restarted, slept or lost the network). Try again.`
    : message;
}

/** The chat models a node loaded for linked PCs: the PCs using each (names, links) and when one last did. */
export type LoadedFor = Map<string, { by: Set<string>; links: Set<string>; at: number }>;

/**
 * The chat models that make way, oldest first, when a model the link `link` asked for (`keep`) does not fit: every one
 * loaded only for that link and not answering (`idle`). Never one its owner loaded, nor one another link uses too (P1-4,
 * 3 Nov: one was unloaded, then Gemma 4 was refused with three test models idle). Gone by the link's own id, never its
 * name: a guest picks its own name, and could take another PC's.
 */
export function makeWayOrder(loaded: LoadedFor, link: string, keep: string, idle: (id: string) => boolean): string[] {
  return [...loaded].filter(([id, v]) => id !== keep && v.links.size === 1 && v.links.has(link) && idle(id)).sort((a, b) => a[1].at - b[1].at).map(([id]) => id);
}

/** An answer for a linked PC: every chat model loaded for it stays. */
export function keepAll(loaded: LoadedFor, link: string, now: number): void {
  for (const v of loaded.values()) if (v.links.has(link)) v.at = now;
}

/**
 * A chat open on a linked PC (its meters every few seconds): only the model that chat uses stays, so the other models
 * loaded for that PC still drop after 10 minutes. No model named: none is kept.
 */
export function keepChat(loaded: LoadedFor, link: string, model: string, now: number): void {
  const v = model ? loaded.get(model) : undefined;
  if (v?.links.has(link)) v.at = now;
}

/** After a run for a linked PC: an answer keeps every model loaded for it; a refused or failed run keeps none. */
export function afterRun(loaded: LoadedFor, link: string, answered: boolean, now: number): void {
  if (answered) keepAll(loaded, link, now);
}

/** The model a chat's meters name to a linked PC: the hire's brain when it is one of that PC's models, else ''. */
export function statsModel(ref: string | null | undefined, pc: string): string {
  const m = /^remote:([0-9a-f]{8}):(.+)$/.exec(ref ?? '');
  return m && m[1] === pc ? m[2] : '';
}

/** What a linked PC has loaded now, by name: its chat models and its picture model (none: [] and null). */
export interface LoadedThere {
  chat: string[];
  image: string | null;
}

/** What a node tells with its meters as loaded: the loaded models of its shared list, chat ones and the picture one. */
export function loadedOf(models: SharedModel[]): LoadedThere {
  return { chat: models.filter(m => m.loaded && m.kind === 'chat').map(m => m.name), image: models.find(m => m.loaded && m.kind === 'image')?.name ?? null };
}

/** What a node sent as loaded, made safe: at most 8 chat names, capped; null when it sent nothing of the kind. */
export function cleanLoaded(x: unknown): LoadedThere | null {
  const o = x && typeof x === 'object' ? (x as Record<string, unknown>) : null;
  if (!o || !Array.isArray(o.chat)) return null;
  const chat = [...new Set(o.chat.map(v => text(v, 120)).filter(Boolean))].slice(0, 8);
  return { chat, image: text(o.image, 120) || null };
}

/** A hello this old (or older) is not trusted for what is loaded there now. */
export const LOADED_HELLO_MS = 90_000;

/**
 * What is loaded on a linked PC, from what that PC itself said: its meters' answer first (fresh every few
 * seconds); else a hello under 90 s old (its loaded models, its chat and picture model); else null: not known, never a
 * guess from the hire's choice.
 */
export function loadedThere(statsRaw: unknown, hello: { at: number; model?: string | null; image?: { name: string | null } | null; models?: SharedModel[] } | null | undefined, now: number): LoadedThere | null {
  const sent = cleanLoaded(statsRaw && typeof statsRaw === 'object' ? (statsRaw as Record<string, unknown>).loaded : null);
  if (sent) return sent;
  if (!hello || !(now - hello.at < LOADED_HELLO_MS)) return null;
  const said = loadedOf(cleanShared(hello.models ?? []));
  const chat = [...new Set([...(hello.model ? [text(hello.model, 120)] : []), ...said.chat])].filter(Boolean);
  return { chat, image: (hello.image?.name ? text(hello.image.name, 120) : '') || said.image };
}

/** Initials for a card or row. */
export const initialsOf = (name: string) => name.split(/\s+/).map(w => w[0] ?? '').join('').slice(0, 2).toUpperCase() || '?';

export const isPcId = (v: unknown): v is string => typeof v === 'string' && PC_ID.test(v);

/** A PC's meters at one moment: CPU and graphics chip busy (0-100, null when unknown), RAM and the chip's memory in bytes. */
export interface NodeStats {
  at: number;
  cpu: number;
  ram: { used: number; total: number };
  gpu: { name: string; busy: number | null; used: number; total: number | null; shared: boolean } | null;
}

/** What a paired PC sent as its meters, kept only as numbers and a short name (it is shown on this PC's page). */
export function cleanStats(x: unknown): NodeStats | null {
  const o = x && typeof x === 'object' ? (x as Record<string, unknown>) : null;
  const num = (v: unknown, max = Number.MAX_SAFE_INTEGER) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(v, max) : null);
  if (!o || num(o.cpu, 100) === null) return null;
  const ram = (o.ram && typeof o.ram === 'object' ? o.ram : {}) as Record<string, unknown>;
  const g = (o.gpu && typeof o.gpu === 'object' ? o.gpu : null) as Record<string, unknown> | null;
  return {
    at: num(o.at) ?? Date.now(),
    cpu: Math.round(num(o.cpu, 100)!),
    ram: { used: num(ram.used) ?? 0, total: num(ram.total) ?? 0 },
    gpu: g ? { name: String(g.name ?? '').replace(/[^\w .()+×-]/g, '').slice(0, 60), busy: num(g.busy, 100), used: num(g.used) ?? 0, total: num(g.total), shared: g.shared === true } : null,
  };
}

/**
 * Draft, Mid or High, the seed and the words to leave out, as a picture asked of a linked PC gives them: what is not
 * good is left to that PC. The words to leave out go with the PC's own for the style (src/images.ts adds them first).
 */
export function drawChoices(b: Record<string, unknown>): { quality?: string; seed?: number; negative?: string } {
  const negative = typeof b.negative === 'string' ? b.negative.replace(/\s+/g, ' ').trim().slice(0, 1000) : '';
  return {
    ...(b.quality === 'draft' || b.quality === 'mid' || b.quality === 'high' ? { quality: b.quality } : {}),
    // Every seed the Images window takes (src/drawrefs.ts SEED_MOST), so the one asked is the one drawn there.
    ...(isSeed(b.seed) ? { seed: b.seed } : {}),
    ...(negative ? { negative } : {}),
  };
}
