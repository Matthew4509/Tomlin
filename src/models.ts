// The chat models TOMLIN can use: its own models/ folder, plus one other folder named in models-folder.txt (LM Studio's,
// for example; the files stay where they are). A model's id is its path inside its folder; one from the other folder
// starts "*/" (a character no Windows file name can hold, so the two can never be confused).
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { writeAtomicSync } from './atomic.ts';
import { listModels, listModelsAsync, splitPart, type ModelFile } from './llama.ts';
import { listOllama, listOllamaAsync, ollamaDir, type OllamaModel } from './ollama.ts';
import { uncheckedTorrentFiles } from './torrentdirs.ts';
import { checkingFiles } from './checking.ts';
import { sourceOf, type FoundFrom } from './find.ts';
import { CopyProof } from './copyproof.ts';

const OTHER = '*/';
/** A walk of the models folders the caller waited this long for is said in the log (the disk was slow to answer). */
export const SLOW_WALK_MS = 1000;
// Ollama's models are named by Ollama (qwen3:4b); "ollama:" cannot start a path in either folder.
const OLLAMA = 'ollama:';

export interface ModelEntry {
  id: string;
  /** Path inside its folder. */
  file: string;
  bytes: number;
  where: 'own' | 'other' | 'ollama';
  /** A split model: how many parts it has, and the parts not there (it cannot be loaded while any is missing). */
  parts?: number;
  missing?: number[];
  /** Held in this PC's memory folder (src/memmodels.ts): gone at power-off. */
  memory?: true;
  /** An other folder's model: the folder it was found in. */
  folder?: string;
}

/** sameFiles' rule as one key: the same file name (letter case aside) and the same size. */
const copyKey = (file: string, bytes: number): string => `${basename(file).toLowerCase()}|${bytes}`;

/** The same folder, written two ways (letter case, a closing slash). */
export const sameDir = (a: string, b: string): boolean => resolve(a).toLowerCase() === resolve(b).toLowerCase();

/** The folders in models-folder.txt (one a line, quotes taken off), each once. */
export function linesOf(text: string | undefined): string[] {
  const out: string[] = [];
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const dir = line.trim().replace(/^"|"$/g, '');
    if (dir && !out.some(d => sameDir(d, dir))) out.push(dir);
  }
  return out;
}

/** A split model with a part missing, in plain words: what is missing and that it cannot be loaded. */
export function incompleteWords(name: string, m: { parts?: number; missing?: number[] }): string {
  const miss = m.missing ?? [];
  if (!miss.length) return '';
  const which = miss.length === 1 ? `part ${miss[0]}` : `parts ${miss.slice(0, -1).join(', ')} and ${miss[miss.length - 1]}`;
  return `${name} is not complete: ${which} of ${m.parts ?? '?'} ${miss.length === 1 ? 'is' : 'are'} missing, so it cannot be loaded. Download it again, or copy the missing ${miss.length === 1 ? 'part' : 'parts'} into the same folder.`;
}

/**
 * The same model file found twice (in TOMLIN's own folder and the other folder, say): the same file name and size.
 * For each such group, the id kept on show (`keep` picks it: the first of the group it likes, else the own folder's)
 * and every id in the group. A model found once is not in the answer. Ollama's models have names of their own and are
 * never matched.
 */
export function sameFiles(list: ModelEntry[], keep: (ids: string[]) => string | undefined = () => undefined): Map<string, { keep: string; ids: string[] }> {
  const groups = new Map<string, ModelEntry[]>();
  for (const m of list) {
    if (m.where === 'ollama') continue;
    const key = `${basename(m.file).toLowerCase()}|${m.bytes}`;
    groups.set(key, [...(groups.get(key) ?? []), m]);
  }
  const out = new Map<string, { keep: string; ids: string[] }>();
  const rank = (m: ModelEntry) => (m.where === 'own' ? 0 : 1);
  for (const g of groups.values()) {
    if (g.length < 2) continue;
    const ids = [...g].sort((a, b) => rank(a) - rank(b)).map(m => m.id);
    const kept = keep(ids) ?? ids[0];
    for (const id of ids) out.set(id, { keep: kept, ids });
  }
  return out;
}

/**
 * Where the copies of a model found twice are, for its row ('' for a model found once): "2 copies: in TOMLIN's models
 * folder and in D:\LLM. Delete removes the one in TOMLIN's models folder." (`kept`: the id the row's buttons act on).
 */
export function copiesWords(ids: string[], kept: string, other: string | null): string {
  if (ids.length < 2) return '';
  const where = (id: string) => (id.startsWith('*/') ? (other ? `in ${other}` : 'in the other models folder') : "in TOMLIN's models folder");
  const places = [...new Set(ids.map(where))];
  return `${ids.length} copies: ${places.slice(0, -1).join(', ')}${places.length > 1 ? ' and ' : ''}${places[places.length - 1]}. Delete removes the one ${where(kept)}.`;
}

/**
 * A list with the same model file found twice shown once (sameFiles' rule: the same name and size; Ollama's models,
 * named by Ollama, are never matched). The first of each group stays, so TOMLIN's own folder comes first when listed first.
 */
export function oncePerFile<T extends { id: string; name: string; bytes: number }>(list: T[]): T[] {
  const seen = new Set<string>();
  return list.filter(m => {
    if (m.id.startsWith(OLLAMA)) return true;
    const key = `${m.name.toLowerCase()}|${m.bytes}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Whether model `id` gets its own row in a list: a model found once always does; of the same file found twice, the one
 * `mine` names (a hire's own model, so their choice shows as theirs), else the one sameFiles kept.
 */
export function onShow(id: string, twins: Map<string, { keep: string; ids: string[] }>, mine: (string | null | undefined)[] = []): boolean {
  const t = twins.get(id);
  if (!t) return true;
  const theirs = t.ids.find(x => mine.includes(x));
  return (theirs ?? t.keep) === id;
}

export class Models {
  /** Where this copy's own chat models are kept, and where a download goes (setOwn: Where models are kept). */
  own: string;
  private settingFile: string;
  private envOther: string | undefined;
  /** models/chat folders of other copies of TOMLIN beside this one: their files count as this copy's own. */
  copies: () => string[] = () => [];
  /** A folder in RAM that models streamed here are kept in (src/memmodels.ts); null: none. Its files count as this copy's own. */
  memory: string | null = null;
  /**
   * Files never listed (lower case, whole paths): a torrent's files not yet checked against their SHA-256
   * (src/torrentdirs.ts), and files copied here from another PC whose check has not passed yet (src/checking.ts).
   */
  unchecked: () => Set<string> = () => {
    const copying = checkingFiles();
    if (!copying.size) return uncheckedTorrentFiles();
    return new Set([...uncheckedTorrentFiles(), ...copying]);
  };
  /**
   * How long a listing is reused, in ms (0: every call walks the folders). The server keeps it a moment, so a big or
   * slow "other folder" (a network drive) is walked once a few seconds, not on every status and search call.
   */
  cacheMs = 0;
  private listed: { at: number; list: ModelEntry[]; dirs: Map<string, string>; alts: Map<string, string[]> } | null = null;
  /** The last walk's whole copies of each file (see alts below), kept also when listings are not (cacheMs 0). */
  private lastAlts = new Map<string, string[]>();
  /**
   * How fast the drive a folder is on loads models: higher is faster, 0 when not known (set by the server from the
   * drive kinds and measured load speeds, src/modelhome.ts driveRank). With nothing known, loadPath gives path().
   */
  speedOf: (dir: string) => number = () => 0;
  /**
   * Whether another copy is byte for byte the listed one (src/copyproof.ts): a load uses a faster copy only once it is
   * proved so (R1). The server keeps its sums on disk and has proofs wait while a model loads.
   */
  proof = new CopyProof();
  /** A walk in the background (one at a time), and which forget() it started after: one from before is thrown away. */
  private walking: Promise<void> | null = null;
  private forgotten = 0;

  /** The next listing walks the folders again (a download finished, the other folder changed). */
  forget(): void {
    this.listed = null;
    this.forgotten++;
  }

  /** `envOther`: a folder given by TOMLIN_MODELS; models-folder.txt, when there is one, wins (the page can change it). */
  /**
   * `ollama`: Ollama's models folder; by default found on its own (TOMLIN_OLLAMA moves it, for tests), and looked for
   * again now and then, so Ollama installed while TOMLIN runs is seen without a restart.
   */
  constructor(own: string, settingFile: string, envOther?: string, ollama?: string | null) {
    this.own = own;
    this.ollamaAuto = ollama === undefined && !process.env.TOMLIN_OLLAMA;
    this.ollamaSet = ollama !== undefined ? ollama : process.env.TOMLIN_OLLAMA ?? ollamaDir();
    this.ollamaAt = Date.now();
    this.settingFile = settingFile;
    this.envOther = envOther;
  }

  private ollamaSet: string | null;
  private ollamaAuto: boolean;
  private ollamaAt: number;

  /** Ollama's models folder now (null: none). Found on its own: looked for again at most every 30 s. */
  get ollama(): string | null {
    if (this.ollamaAuto && Date.now() - this.ollamaAt >= 30_000) {
      this.ollamaAt = Date.now();
      this.ollamaSet = ollamaDir();
    }
    return this.ollamaSet;
  }

  /** Keeps this copy's own chat models in `dir` from now on (the folder used before is given as one of `copies`). */
  setOwn(dir: string): void {
    this.own = dir;
    this.forget();
  }

  /**
   * The folders the setting names, there or not, in the order connected ([]: none). models-folder.txt holds one a line;
   * a file from before 2.3.9 holds one, so it reads as the first. Each folder once (letter case aside).
   */
  namedAll(): string[] {
    let text: string | undefined;
    try {
      text = readFileSync(this.settingFile, 'utf8');
    } catch {
      text = this.envOther;
    }
    return linesOf(text);
  }

  /** namedAll(), read without holding up the rest of TOMLIN (the background walk). */
  private async namedAllAsync(): Promise<string[]> {
    let text: string | undefined;
    try {
      text = await readFile(this.settingFile, 'utf8');
    } catch {
      text = this.envOther;
    }
    return linesOf(text);
  }

  /**
   * The first other folder that is set but not there now (its drive is unplugged or came back under another letter,
   * or the folder was moved): the page says so, where an empty list would give no reason. Else null.
   */
  otherMissing(): string | null {
    return this.othersMissing()[0] ?? null;
  }

  /** Every other folder that is set but not there now. */
  othersMissing(): string[] {
    return this.namedAll().filter(dir => {
      try {
        return !statSync(dir).isDirectory();
      } catch {
        return true;
      }
    });
  }

  /** The other folders that are there now, in the order connected (TOMLIN's own folder is never one of them). */
  others(): string[] {
    const own = resolve(this.own).toLowerCase();
    return this.namedAll().filter(dir => {
      try {
        return statSync(dir).isDirectory() && resolve(dir).toLowerCase() !== own;
      } catch {
        return false;
      }
    });
  }

  /** The first other folder, when there is one and it is a folder (others()[0]). */
  other(): string | null {
    return this.others()[0] ?? null;
  }

  /** others(), asked without holding up the rest of TOMLIN (the background walk). */
  private async othersAsync(): Promise<string[]> {
    const own = resolve(this.own).toLowerCase();
    const out: string[] = [];
    for (const dir of await this.namedAllAsync()) {
      if (resolve(dir).toLowerCase() === own) continue;
      if (await stat(dir).then(s => s.isDirectory(), () => false)) out.push(dir);
    }
    return out;
  }

  /**
   * Each other folder as the page shows it: the folder, whether it is there now, how many chat models it gave, and where
   * it came from when its path says (LM Studio, the Hugging Face cache; null for any other folder).
   */
  outside(): { dir: string; missing: boolean; chat: number; from: FoundFrom | null }[] {
    const gone = this.othersMissing();
    const list = this.list();
    return this.namedAll().map(dir => ({ dir, missing: gone.includes(dir), chat: list.filter(m => m.where === 'other' && m.folder !== undefined && sameDir(m.folder, dir)).length, from: sourceOf(dir) }));
  }

  /** Adds `dir` to the other folders (at the end; nothing changes when it is one already). */
  addOther(dir: string): void {
    const all = this.namedAll();
    if (all.some(d => sameDir(d, dir))) return;
    this.setOthers([...all, dir]);
  }

  /** Stops using `dir` as an other folder (the files stay where they are). */
  removeOther(dir: string): void {
    this.setOthers(this.namedAll().filter(d => !sameDir(d, dir)));
  }

  /** The other folders, all at once ([]: none). */
  setOthers(dirs: string[]): void {
    this.forget();
    if (!dirs.length) {
      rmSync(this.settingFile, { force: true });
      this.envOther = undefined;
      return;
    }
    // Whole or not at all: a full disk never leaves the setting empty (the other folders would be lost without a word).
    writeAtomicSync(this.settingFile, dirs.map(d => `${d}\r\n`).join(''));
  }

  /** Uses `dir` as the only other folder (written to models-folder.txt), or none. */
  setOther(dir: string | null): void {
    this.forget();
    if (dir === null) {
      rmSync(this.settingFile, { force: true });
      this.envOther = undefined;
      return;
    }
    // Whole or not at all: a full disk never leaves the setting empty (the other folder would be lost without a word).
    writeAtomicSync(this.settingFile, `${dir}\r\n`);
  }

  /**
   * The models, as last walked. Once kept (cacheMs), a listing older than that is given as it is and walked again in the
   * background (listModelsAsync), so no call waits on the disk: walked here every 2 seconds, a PC loading 144 GB from the
   * same disk answered nobody for 40 minutes (3 Dec 2026). Only the first listing, and the one after forget() (a model
   * came, went or moved: the caller wants it seen at once), is walked while the caller waits.
   */
  list(): ModelEntry[] {
    if (this.cacheMs > 0 && this.listed) {
      if (Date.now() - this.listed.at >= this.cacheMs) this.walkLater();
      return [...this.listed.list];
    }
    const t0 = Date.now();
    const dirs = new Map<string, string>();
    const alts = new Map<string, string[]>();
    const all = this.walk(listModels, this.others(), () => (this.ollama ? listOllama(this.ollama) : []), dirs, alts);
    const took = Date.now() - t0;
    if (took >= SLOW_WALK_MS) this.slow?.(took);
    this.lastAlts = alts;
    if (this.cacheMs > 0) this.listed = { at: Date.now(), list: all, dirs, alts };
    return [...all];
  }

  /** Told when a walk the caller waited on took SLOW_WALK_MS or more (for the log). */
  slow?: (ms: number) => void;

  /** Walks the folders again in the background; a forget() meanwhile wins (its own walk is newer). */
  private walkLater(): void {
    if (this.walking) return;
    const since = this.forgotten;
    this.walking = (async () => {
      // Every disk read here is awaited: the settings file, the other folders, the folders, and Ollama's index.
      const other = await this.othersAsync();
      const found = new Map<string, ModelFile[]>();
      for (const dir of this.folders(other)) found.set(dir, await listModelsAsync(dir));
      const ollama = this.ollama ? await listOllamaAsync(this.ollama) : [];
      const dirs = new Map<string, string>();
      const alts = new Map<string, string[]>();
      const all = this.walk(dir => found.get(dir) ?? [], other, () => ollama, dirs, alts);
      if (since === this.forgotten) (this.listed = { at: Date.now(), list: all, dirs, alts }), (this.lastAlts = alts);
    })()
      .catch(() => undefined)
      .finally(() => {
        this.walking = null;
      });
  }

  /** Every folder a walk reads (`others`: the other folders, as others() gives them). */
  private folders(others: string[]): string[] {
    return [this.own, ...this.copies(), ...(this.memory ? [this.memory] : []), ...others];
  }

  /** `dirs`: filled with the folder each of this copy's own models was found in (its id -> the folder). */
  /**
   * `alts`: filled with every whole copy of each model file found in the drive folders (TOMLIN's own, older copies' and
   * the other folders, never the memory folder), by sameFiles' rule (file name and size): the key -> each full path.
   */
  private walk(readAll: (dir: string) => ModelFile[], others: string[], ollamaModels: () => OllamaModel[], dirs = new Map<string, string>(), alts = new Map<string, string[]>()): ModelEntry[] {
    const no = this.unchecked();
    // A split model is held back while ANY of its parts waits for its check, not only its first one (a first part can
    // be whole from an earlier send while a later part has just come).
    const readOnce = no.size ? (d: string) => readAll(d).filter(m => !partPaths(m.file, m.parts).some(f => no.has(resolve(d, ...f.split('/')).toLowerCase()))) : readAll;
    const read = (d: string) => {
      const got = readOnce(d);
      // A split model with a part missing is no copy to load from.
      if (d !== this.memory) for (const m of got) if (!m.missing?.length) alts.set(copyKey(m.file, m.bytes), [...(alts.get(copyKey(m.file, m.bytes)) ?? []), resolve(d, ...m.file.split('/'))]);
      return got;
    };
    // A split model's part count and missing parts go with it (src/llama.ts listModels).
    const split = (m: { parts?: number; missing?: number[] }) => ({ ...(m.parts ? { parts: m.parts } : {}), ...(m.missing?.length ? { missing: m.missing } : {}) });
    const own: ModelEntry[] = read(this.own).map(m => (dirs.set(m.file, this.own), { id: m.file, file: m.file, bytes: m.bytes, where: 'own' as const, ...split(m) }));
    // An older copy's models keep the same id, so a hire given one before the new version still finds it.
    for (const dir of this.copies()) {
      for (const m of read(dir)) if (!own.some(o => o.id === m.file)) (dirs.set(m.file, dir), own.push({ id: m.file, file: m.file, bytes: m.bytes, where: 'own' as const, ...split(m) }));
    }
    // A model streamed into memory: listed with the others, marked. One also on a drive is the drive's.
    if (this.memory) for (const m of read(this.memory)) if (!own.some(o => o.id === m.file)) (dirs.set(m.file, this.memory), own.push({ id: m.file, file: m.file, bytes: m.bytes, where: 'own' as const, ...split(m), memory: true as const }));
    // The other folders, in the order connected: a file found in two of them is listed once, from the first. Its id
    // stays OTHER + its file, so a hire given a model from the one other folder of before 2.3.9 still finds it.
    const other: ModelEntry[] = [];
    for (const dir of others) {
      for (const m of read(dir)) {
        if (other.some(o => o.id === OTHER + m.file)) continue;
        dirs.set(OTHER + m.file, dir);
        other.push({ id: OTHER + m.file, file: m.file, bytes: m.bytes, where: 'other' as const, folder: dir, ...split(m) });
      }
    }
    const ollama = ollamaModels().map(m => ({ id: OLLAMA + m.name, file: m.name, bytes: m.bytes, where: 'ollama' as const }));
    return [...own, ...other, ...ollama].sort((a, b) => a.bytes - b.bytes);
  }

  /**
   * A model's full path from its id, only when listing found it (so a name can never reach outside its folder). Looked up
   * in the listing (kept a moment, cacheMs), not by walking the folder again for each model: 100 models in a folder of
   * 5,000 files took 41 s, every one of them on the server's thread.
   */
  path(id: string): string | null {
    if (id.startsWith(OLLAMA)) {
      return this.ollama ? listOllama(this.ollama).find(m => m.name === id.slice(OLLAMA.length))?.blob ?? null : null;
    }
    const m = this.list().find(x => x.id === id);
    if (!m) return null;
    if (id.startsWith(OTHER)) {
      const dir = m.folder ?? this.listed?.dirs.get(id) ?? this.others().find(d => existsSync(join(d, ...m.file.split('/'))));
      return dir ? join(dir, ...m.file.split('/')) : null;
    }
    // Kept listing: the folder the walk found it in, with no look at the disk (each look waited behind a big load's
    // reads from the same disk, on TOMLIN's thread, for every model in every linked PC's hello).
    const found = this.listed?.dirs.get(id);
    if (found) return join(found, ...m.file.split('/'));
    return [this.own, ...this.copies(), ...(this.memory ? [this.memory] : [])].map(dir => join(dir, ...m.file.split('/'))).find(p => existsSync(p)) ?? null;
  }

  /**
   * The copy a model is LOADED from: of every whole copy of the same file (name and size) in the drive folders, the one
   * on the fastest drive (speedOf); path()'s own copy when no other is faster, or nothing is known of the drives. Only
   * loading uses it: a move, delete or backup acts on path()'s copy, so it never takes a file from another program's
   * folder. Chosen from the last listing (made when models come, go or move), so a load costs no walk: one look at the
   * disk checks the pick is still there, and a copy gone since (deleted outside TOMLIN) gives the next fastest.
   * A faster copy is used only once it is proved byte for byte the listed copy, every part (R1: one of the same name and
   * size was loaded unchecked, so an older version or a copy with flipped bits loaded silently). One not proved yet is
   * read in the background, and the listed copy loads meanwhile; one proved different is never used.
   */
  loadPath(id: string): string | null {
    const base = this.path(id);
    if (!base || id.startsWith(OLLAMA)) return base;
    const m = this.list().find(x => x.id === id);
    if (!m) return base;
    const alts = (this.listed?.alts ?? this.lastAlts).get(copyKey(m.file, m.bytes)) ?? [];
    const rank = (p: string) => {
      try {
        return this.speedOf(p);
      } catch {
        return 0;
      }
    };
    const own = rank(base);
    // Faster than path()'s own copy, fastest first (a tie keeps the order found); path()'s copy stays the last word.
    const faster = [...new Set(alts.map(p => resolve(p)))].filter(p => p.toLowerCase() !== resolve(base).toLowerCase()).map(p => ({ p, r: rank(p) })).filter(x => x.r > own).sort((a, b) => b.r - a.r);
    const parts = partPaths(basename(m.file), m.parts);
    const inDir = (first: string) => parts.map(n => join(dirname(first), n));
    for (const { p } of faster) {
      if (!existsSync(p)) continue;
      const said = this.proof.said(inDir(base), inDir(p));
      if (said === true) return p;
      if (said === undefined) this.proof.later(inDir(base), inDir(p));
    }
    return base;
  }

  /**
   * Every whole copy of a model's (first) file in the drive folders, by sameFiles' rule, from the last listing: path()'s
   * own copy first, then the others as found. For Model storage, which shows the model on each drive that holds it.
   * No look at the disk; [] for an Ollama model or one not listed.
   */
  copiesOf(id: string): string[] {
    const base = this.path(id);
    if (!base || id.startsWith(OLLAMA)) return [];
    const m = this.list().find(x => x.id === id);
    const alts = m ? (this.listed?.alts ?? this.lastAlts).get(copyKey(m.file, m.bytes)) ?? [] : [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const p of [base, ...alts].map(x => resolve(x))) {
      if (seen.has(p.toLowerCase())) continue;
      seen.add(p.toLowerCase());
      out.push(p);
    }
    return out;
  }

  /** True when a file of this name is already in either folder (so a pinned model is "installed"). */
  has(fileName: string): boolean {
    const name = basename(fileName).toLowerCase();
    // A split model is listed by its first part: a later part is here when that model is, with that part not missing.
    const sp = splitPart(name);
    const first = sp ? `${sp.base}-00001-of-${String(sp.of).padStart(5, '0')}.gguf` : name;
    return this.list().some(m => m.where !== 'ollama' && basename(m.file).toLowerCase() === first && !(sp && m.missing?.includes(sp.part)));
  }

  /** Where a new download goes. */
  target(fileName: string): string {
    return join(this.own, basename(fileName));
  }
}

/** Every part's file of a model listed by its first part (`file`, "Big-00001-of-00003.gguf"; `parts`, its count); one file when it is not split. */
export function partPaths(file: string, parts?: number): string[] {
  const m = /^(.*)-00001-of-(\d{5})\.gguf$/i.exec(file);
  if (!m || !parts || parts < 2) return [file];
  return Array.from({ length: parts }, (_, i) => `${m[1]}-${String(i + 1).padStart(5, '0')}-of-${m[2]}.gguf`);
}
