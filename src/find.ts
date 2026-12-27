// Finds models already on this PC: where model apps keep them (LM Studio, also a moved LM Studio folder; Jan; GPT4All;
// the Hugging Face cache; Ollama), then the drives, for a limited time. Used by Look for models on this PC.
// Each folder found is named by where it came from. Ollama's models need no folder connected: TOMLIN lists them by
// their Ollama names on its own (src/ollama.ts), so the look only says they are there.
import { access, readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { listModelsAsync } from './llama.ts';
import { listOllamaAsync, ollamaDir, ollamaPlaces } from './ollama.ts';

/** Whether a folder or drive is there, asked without holding the app up (an empty card reader or a lost network drive can take seconds to answer). */
const there = (p: string): Promise<boolean> => access(p).then(() => true, () => false);

/** Where a folder of models came from, as the pages name it. */
export type FoundFrom = 'LM Studio' | 'Jan' | 'GPT4All' | 'Hugging Face' | 'Ollama' | 'your models folder' | 'Downloads' | 'a drive';

/**
 * The Hugging Face cache (models downloaded by Hugging Face's own tools), as they find it: HF_HUB_CACHE, else
 * HF_HOME's hub folder, else the hub folder in the user's cache folder (XDG_CACHE_HOME when set, else .cache).
 */
export function hfHubDir(env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const hub = env.HF_HUB_CACHE || env.HUGGINGFACE_HUB_CACHE;
  if (hub) return hub;
  if (env.HF_HOME) return join(env.HF_HOME, 'hub');
  return join(env.XDG_CACHE_HOME || join(home, '.cache'), 'huggingface', 'hub');
}

/** Where model apps keep their files by default, each with the app's name, plus LM Studio's own setting if its folder was moved. */
export async function knownSources(home = homedir(), env: NodeJS.ProcessEnv = process.env): Promise<Array<{ dir: string; from: FoundFrom }>> {
  const app = env.APPDATA ?? join(home, 'AppData', 'Roaming');
  const local = env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');
  const places: Array<{ dir: string; from: FoundFrom }> = [
    { dir: join(home, '.lmstudio', 'models'), from: 'LM Studio' },
    { dir: join(home, '.cache', 'lm-studio', 'models'), from: 'LM Studio' },
    { dir: join(app, 'Jan', 'data', 'models'), from: 'Jan' },
    { dir: join(local, 'nomic.ai', 'GPT4All'), from: 'GPT4All' },
    { dir: join(home, 'models'), from: 'your models folder' },
    { dir: join(home, 'Downloads'), from: 'Downloads' },
  ];
  for (const f of [join(home, '.lmstudio', 'settings.json'), join(home, '.cache', 'lm-studio', 'settings.json')]) {
    try {
      const text = await readFile(f, 'utf8');
      for (const [, v] of text.matchAll(/"[^"]*(?:[Ff]older|[Dd]ir|[Pp]ath)[^"]*"\s*:\s*"([^"]+)"/g)) places.push({ dir: JSON.parse(`"${v}"`), from: 'LM Studio' });
    } catch {
      // no LM Studio, or no setting
    }
  }
  return places;
}

/** Where model apps keep their files by default, plus LM Studio's own setting if its folder was moved. */
export async function knownPlaces(): Promise<string[]> {
  return (await knownSources()).map(p => p.dir);
}

/** `inner` is `outer` or inside it (letter case and the kind of slash aside). */
const within = (inner: string, outer: string): boolean => {
  const a = resolve(inner).toLowerCase().replace(/\\/g, '/');
  const b = resolve(outer).toLowerCase().replace(/\\/g, '/').replace(/\/$/, '');
  return a === b || a.startsWith(`${b}/`);
};

/**
 * Where a folder of models came from, from its path alone (for a folder in use already): the Hugging Face cache, Ollama's
 * folder, or LM Studio's, Jan's or GPT4All's. Null for any other folder.
 */
export function sourceOf(dir: string, env: NodeJS.ProcessEnv = process.env, home = homedir()): FoundFrom | null {
  const p = dir.replace(/\\/g, '/');
  if (within(dir, hfHubDir(env, home)) || /\/huggingface\/hub(\/|$)/i.test(p) || /(^|\/)models--[^/]+--[^/]+(\/|$)/.test(p)) return 'Hugging Face';
  if (ollamaPlaces(env, home).some(o => within(dir, o)) || /\/\.ollama(\/|$)/i.test(p)) return 'Ollama';
  if (/\/(\.lmstudio|lm-studio)(\/|$)/i.test(p)) return 'LM Studio';
  if (/\/Jan\/data(\/|$)/i.test(p)) return 'Jan';
  if (/\/GPT4All(\/|$)/i.test(p)) return 'GPT4All';
  return null;
}

const SKIP = /^(windows|program files|program files \(x86\)|programdata|\$recycle\.bin|system volume information|node_modules|\.git|appdata|recovery|perflogs|msocache)$/i;

/** Folders under `dir` (to `depth` levels) that hold a .gguf, until `until`. */
async function scan(dir: string, depth: number, until: number, hits: Set<string>): Promise<void> {
  if (Date.now() > until) return;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.isFile() && /\.gguf$/i.test(e.name)) {
      hits.add(dir);
      continue;
    }
    if (!e.isDirectory() || depth <= 0 || SKIP.test(e.name) || (e.name.startsWith('.') && e.name !== '.lmstudio' && e.name !== '.cache')) continue;
    await scan(join(dir, e.name), depth - 1, until, hits);
  }
}

/** The folder to name for a model found in `dir`: a "models" folder up to 3 levels up (LM Studio keeps publisher/model/file.gguf), else `dir`. */
function rootOf(dir: string): string {
  let d = dir;
  for (let i = 0; i <= 3; i++) {
    if (/^models$/i.test(basename(d)) || basename(d) === 'GPT4All') return d;
    const up = dirname(d);
    if (up === d) break;
    d = up;
  }
  return dir;
}

async function drives(): Promise<string[]> {
  if (process.platform !== 'win32') return [homedir()];
  const all = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(l => `${l}:\\`);
  const found = await Promise.all(all.map(there));
  return all.filter((_, i) => found[i]);
}

export interface FoundFolder {
  dir: string;
  /** Where it came from: the app that keeps models there, or "a drive" for one the drive search found. */
  from: FoundFrom;
  models: Array<{ file: string; bytes: number }>;
}

/** Ollama's models, found: used by TOMLIN on their own, so there is no folder to connect. */
export interface FoundOllama {
  dir: string;
  models: Array<{ name: string; bytes: number }>;
}

/** Where searchModels looks (for tests: made-up folders, so no real drive is walked). Each left out: this PC's own. */
export interface SearchPlaces {
  places?: Array<{ dir: string; from: FoundFrom }>;
  drives?: string[];
  hub?: string;
  ollama?: string | null;
}

/**
 * Folders on this PC holding .gguf models, other than `ownDir`, each once and named by where it came from; and Ollama's
 * models, when it has any. `timedOut`: the drive search stopped early.
 */
export async function searchModels(ownDir: string, seconds = 60, at: SearchPlaces = {}): Promise<{ folders: FoundFolder[]; timedOut: boolean; ollama: FoundOllama | null }> {
  const hub = at.hub ?? hfHubDir();
  const out: FoundFolder[] = [];
  // The Hugging Face cache, as one folder: its repos' newest revisions are read (src/llama.ts listModels).
  if (await there(hub)) {
    const models = await listModelsAsync(hub);
    if (models.length) out.push({ dir: hub, from: 'Hugging Face', models });
  }
  const hits = new Map<string, FoundFrom>();
  const found = async (dir: string, depth: number, until: number, from: FoundFrom) => {
    const got = new Set<string>();
    await scan(dir, depth, until, got);
    for (const d of got) if (!hits.has(d)) hits.set(d, from);
  };
  for (const p of at.places ?? (await knownSources())) if (await there(p.dir)) await found(p.dir, 4, Date.now() + 15_000, p.from);
  const until = Date.now() + seconds * 1000;
  for (const d of at.drives ?? (await drives())) await found(d, 5, until, 'a drive');
  // A root's name: the app it was found under, else what its path says, else "a drive".
  const roots = new Map<string, FoundFrom>();
  for (const [d, from] of hits) {
    if (within(d, hub)) continue;
    const r = rootOf(d);
    if (!roots.has(r)) roots.set(r, from === 'a drive' ? sourceOf(r) ?? from : from);
  }
  const sorted = [...roots.keys()].sort((a, b) => a.length - b.length);
  const inside = (r: string, o: string) => r.toLowerCase().startsWith(o.toLowerCase().replace(/[\\/]$/, '') + (r.includes('\\') ? '\\' : '/'));
  const wanted = sorted
    .filter((r, i) => !sorted.slice(0, i).some(o => inside(r, o)))
    .filter(r => resolve(r).toLowerCase() !== resolve(ownDir).toLowerCase());
  out.push(...(await Promise.all(wanted.map(async r => ({ dir: r, from: roots.get(r)!, models: await listModelsAsync(r) })))).filter(f => f.models.length));
  const folders = out.filter(f => resolve(f.dir).toLowerCase() !== resolve(ownDir).toLowerCase());
  const odir = at.ollama === undefined ? ollamaDir() : at.ollama;
  const omodels = odir ? (await listOllamaAsync(odir)).map(m => ({ name: m.name, bytes: m.bytes })) : [];
  return { folders, timedOut: Date.now() > until, ollama: odir && omodels.length ? { dir: odir, models: omodels } : null };
}
