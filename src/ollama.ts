// Models already installed by Ollama (what Open WebUI usually runs on), used where they are. Ollama keeps each model
// as a GGUF file named by its SHA-256 (models/blobs/sha256-...), with no .gguf ending, and an index of names in
// models/manifests/<registry>/<namespace>/<model>/<tag>. llama.cpp reads those blobs as they are (it never looks at a
// file's ending), so nothing is copied, linked or renamed. Only the model layer is used: a vision projector Ollama keeps
// as a layer of its own (mediaType ...image.projector) is not paired, as TOMLIN pairs only an mmproj file beside a model.
import { closeSync, existsSync, openSync, readSync, readdirSync, readFileSync, statSync, type Stats } from 'node:fs';
import { open, readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * Where Ollama keeps its models, in the order looked at: OLLAMA_MODELS alone when set (Ollama's own setting), else the
 * user's .ollama folder and, on Linux, the folder of the service Ollama's installer sets up.
 */
export function ollamaPlaces(env: NodeJS.ProcessEnv = process.env, home = homedir(), platform: NodeJS.Platform = process.platform): string[] {
  if (env.OLLAMA_MODELS) return [env.OLLAMA_MODELS];
  return [join(home, '.ollama', 'models'), ...(platform === 'linux' ? ['/usr/share/ollama/.ollama/models'] : [])];
}

/** Ollama's models folder: the first of ollamaPlaces with an index of names. Null when there is none. */
export function ollamaDir(env: NodeJS.ProcessEnv = process.env, home = homedir(), platform: NodeJS.Platform = process.platform): string | null {
  return ollamaPlaces(env, home, platform).find(dir => existsSync(join(dir, 'manifests'))) ?? null;
}

export interface OllamaModel {
  /** As Ollama names it: qwen3:4b, or host/namespace/model:tag for one not from Ollama's own library. */
  name: string;
  blob: string;
  bytes: number;
}

/** Each blob's answer to "is this a GGUF file?", by path, size and change time, so listings open each blob once. */
const magicSeen = new Map<string, boolean>();
const magicKey = (blob: string, st: Stats) => `${blob}|${st.size}|${st.mtimeMs}`;
const isMagic = (b: Buffer, n: number) => n === 4 && b.toString('latin1', 0, 4) === 'GGUF';

/** Whether a blob starts with GGUF's mark ("GGUF"): any other layer, or a file that is not a model, is not listed. */
function ggufSync(blob: string, st: Stats): boolean {
  const key = magicKey(blob, st);
  const seen = magicSeen.get(key);
  if (seen !== undefined) return seen;
  let ok = false;
  try {
    const fd = openSync(blob, 'r');
    try {
      const b = Buffer.alloc(4);
      ok = isMagic(b, readSync(fd, b, 0, 4, 0));
    } finally {
      closeSync(fd);
    }
  } catch {
    ok = false;
  }
  magicSeen.set(key, ok);
  return ok;
}

/** ggufSync, read without holding up the rest of TOMLIN. */
async function ggufAsync(blob: string, st: Stats): Promise<boolean> {
  const key = magicKey(blob, st);
  const seen = magicSeen.get(key);
  if (seen !== undefined) return seen;
  let ok = false;
  try {
    const fh = await open(blob, 'r');
    try {
      const b = Buffer.alloc(4);
      ok = isMagic(b, (await fh.read(b, 0, 4, 0)).bytesRead);
    } finally {
      await fh.close();
    }
  } catch {
    ok = false;
  }
  magicSeen.set(key, ok);
  return ok;
}

/** A manifest's model file (its blob path) and the name Ollama shows; null for one with no model layer TOMLIN can name. */
function entryOf(dir: string, text: string, host: string, ns: string, model: string, tag: string): { name: string; blob: string } | null {
  const manifest = JSON.parse(text) as { layers?: Array<{ mediaType?: string; digest?: string }> };
  const layer = manifest.layers?.find(l => l.mediaType === 'application/vnd.ollama.image.model');
  if (!layer?.digest || !/^sha256:[a-f0-9]{64}$/.test(layer.digest)) return null;
  const blob = join(dir, 'blobs', layer.digest.replace(':', '-'));
  const name = host === 'registry.ollama.ai' && ns === 'library' ? `${model}:${tag}` : `${host}/${ns}/${model}:${tag}`;
  return { name, blob };
}

/** Every model in Ollama's index whose model file is there and is a GGUF file. Vision add-ons and broken entries are left out. */
export function listOllama(dir: string): OllamaModel[] {
  const out: OllamaModel[] = [];
  const kids = (d: string) => {
    try {
      return readdirSync(d);
    } catch {
      return [];
    }
  };
  const root = join(dir, 'manifests');
  for (const host of kids(root)) {
    for (const ns of kids(join(root, host))) {
      for (const model of kids(join(root, host, ns))) {
        for (const tag of kids(join(root, host, ns, model))) {
          try {
            const e = entryOf(dir, readFileSync(join(root, host, ns, model, tag), 'utf8'), host, ns, model, tag);
            if (!e) continue;
            const st = statSync(e.blob);
            if (!st.isFile() || !ggufSync(e.blob, st)) continue;
            out.push({ ...e, bytes: st.size });
          } catch {
            // not a manifest, or its model file is missing
          }
        }
      }
    }
  }
  return out;
}

/** listOllama, read without holding up the rest of TOMLIN (the background walk of the models folders). */
export async function listOllamaAsync(dir: string): Promise<OllamaModel[]> {
  const out: OllamaModel[] = [];
  const kids = (d: string) => readdir(d).catch(() => [] as string[]);
  const root = join(dir, 'manifests');
  for (const host of await kids(root)) {
    for (const ns of await kids(join(root, host))) {
      for (const model of await kids(join(root, host, ns))) {
        for (const tag of await kids(join(root, host, ns, model))) {
          try {
            const e = entryOf(dir, await readFile(join(root, host, ns, model, tag), 'utf8'), host, ns, model, tag);
            if (!e) continue;
            const st = await stat(e.blob);
            if (!st.isFile() || !(await ggufAsync(e.blob, st))) continue;
            out.push({ ...e, bytes: st.size });
          } catch {
            // not a manifest, or its model file is missing
          }
        }
      }
    }
  }
  return out;
}
