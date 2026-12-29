// What a chat model can take in or do, for the labels and the filter on the Models page: reads pictures (a vision add-on, or a
// picture-and-text task), has a place for tools in its chat format (the web tools, files and the rest are all tool calls), or
// neither (General). A label is a statement about the file or its Hugging Face entry, never a test: a small model can have the
// tools format and still ignore it. The plain functions are tested in test/capabilities.test.ts.
import { readdirSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { readHeader } from './gguf.ts';

/** What one model can do. */
export interface Caps {
  /** It can read pictures (with its vision add-on): a picture added to a chat is sent to it when the add-on is beside it on this PC. */
  images: boolean;
  /** Its chat format has a place for tools (web search, reading pages, files). */
  tools: boolean;
}

/** The three filter words: General is a model with neither. */
export type CapKind = 'images' | 'tools' | 'general';
export const CAP_KINDS: readonly CapKind[] = ['images', 'tools', 'general'];

/** The kinds ticked, as sent by the page: only known words, each once. */
export function cleanKinds(v: unknown): CapKind[] {
  return Array.isArray(v) ? CAP_KINDS.filter(k => v.includes(k)) : [];
}

/**
 * Whether a model with `caps` passes the kinds ticked: any one ticked kind is enough (none ticked: every model passes).
 * A model whose capabilities are not known yet passes none of the ticked kinds.
 */
export function capsPass(caps: Caps | null | undefined, kinds: readonly CapKind[]): boolean {
  if (!kinds.length) return true;
  if (!caps) return false;
  return kinds.some(k => (k === 'images' ? caps.images : k === 'tools' ? caps.tools : !caps.images && !caps.tools));
}

/**
 * Whether a chat template has a place for tools: it uses the tools list or tool calls (Qwen, Llama 3.1, gpt-oss and Hermes
 * formats), a tool role (the answer of a tool), or one of the special words Mistral and Llama use. A plain format
 * (Llama 2, Gemma 2, Phi 2) has none of these.
 */
export function templateHasTools(template: unknown): boolean {
  if (typeof template !== 'string' || !template) return false;
  return /\btools\b|\btool_calls?\b|\[AVAILABLE_TOOLS\]|<tool_call>|<\|python_tag\|>|\bfunction_call\b|role\s*==\s*['"]tool['"]/i.test(template);
}

/** Whether a chat template takes enable_thinking (Qwen 3's form, also GLM 4.5 and DeepSeek V3.1): it can be told not to reason. */
export const takesThinkSwitch = (template: unknown): boolean => typeof template === 'string' && /\benable_thinking\b/.test(template);

/** Hugging Face's task for a model that takes pictures with text. */
export const VISION_TASK = 'image-text-to-text';

/** Whether a list of file names holds a vision add-on (mmproj). */
export const hasVisionFile = (names: readonly string[]): boolean => names.some(n => /(?:^|\/)[^/]*mmproj[^/]*\.gguf$/i.test(n));

/** A Hugging Face repo's capabilities from its task, its file names and its GGUF header's chat template. */
export function capsFromHf(meta: { pipeline_tag?: unknown; files?: readonly string[]; chat_template?: unknown }): Caps {
  return {
    images: meta.pipeline_tag === VISION_TASK || hasVisionFile(meta.files ?? []),
    tools: templateHasTools(meta.chat_template),
  };
}

// ---- A model file on this PC ----

/** Architectures (the header's general.architecture) of models that take pictures. */
const VISION_ARCH = /vl$|^qwen\d*vl|llava|mllama|pixtral|minicpmv|internvl|smolvlm|idefics|paligemma|glm4v|lfm2vl/i;
/** A model whose own name says it takes pictures ("Qwen2.5-VL-7B", "Llama-3.2-11B-Vision"). */
const VISION_NAME = /(?:^|[-_. ])(?:vl|vision|llava|pixtral|smolvlm|paligemma)(?:[-_. \d]|$)/i;

const quantOf = /[-_.](?:UD[-_])?(?:I?Q\d[\w]*|F16|BF16|F32|MXFP4\w*|NVFP4\w*)$/i;
/** A vision file's name without "mmproj", its ending and its number type: "mmproj-Qwen3.5-9B-F16.gguf" -> "qwen3.5-9b". */
const mmprojCore = (file: string) => file.replace(/\.gguf$/i, '').replace(/mmproj/i, '').replace(quantOf, '').replace(/^[-_.]+|[-_.]+$/g, '').toLowerCase();

/**
 * The file beside a model that is its vision add-on: an mmproj named for it, or one with a general name
 * ("mmproj-F16.gguf") when the folder holds no other model. With several, F16 first, then Q8_0, BF16, the rest, and F32
 * last (the largest). Null when there is none.
 */
export function visionFileOf(modelFile: string, folder: readonly string[]): string | null {
  const mine = basename(modelFile).replace(/\.gguf$/i, '').toLowerCase();
  const projs = folder.filter(n => /mmproj/i.test(n) && /\.gguf$/i.test(n));
  if (!projs.length) return null;
  const models = folder.filter(n => /\.gguf$/i.test(n) && !/mmproj/i.test(n) && !/^mtp[-_]/i.test(n));
  const fits = projs.filter(p => {
    const core = mmprojCore(p);
    return core ? mine.includes(core) || core.includes(mine.replace(quantOf, '')) : models.length <= 1;
  });
  const rank = (n: string) => [/[-_.]F16\.gguf$/i, /[-_.]Q8_0\.gguf$/i, /[-_.]BF16\.gguf$/i, /[-_.]F32\.gguf$/i].findIndex(r => r.test(n));
  const order = (n: string) => (rank(n) === 3 ? 9 : rank(n) < 0 ? 5 : rank(n));
  return fits.sort((a, b) => order(a) - order(b) || a.localeCompare(b))[0] ?? null;
}

/**
 * The vision add-on a repo offers for one of its models, for its download: an mmproj in the model's own folder of the
 * repo, named for it or with a general name ("mmproj-F16.gguf", "mmproj-model-f16.gguf": a repo's general one is for
 * every size it keeps). Null when the folder has none, or only ones named for another model. `modelPath` and `paths`
 * are paths inside the repo.
 */
export function repoVisionFile(modelPath: string, paths: readonly string[]): string | null {
  const dir = (p: string) => p.split('/').slice(0, -1).join('/');
  const projs = paths.filter(p => dir(p) === dir(modelPath) && /mmproj/i.test(basename(p)) && /\.gguf$/i.test(p));
  // "model" in a vision file's name is the repo's general word, not a model's name.
  const general = (p: string) => basename(p).replace(/mmproj[-_.]model(?=[-_.])/i, 'mmproj');
  const names = projs.map(general);
  const pick = visionFileOf(basename(modelPath), [basename(modelPath), ...names]);
  return pick ? projs[names.indexOf(pick)] : null;
}

/**
 * The name a downloaded vision add-on is kept under, beside its model in the models folder: named for the model
 * ("mmproj-GLM-OCR-F16.gguf" for GLM-OCR-Q8_0.gguf), so visionFileOf finds it there among the other models, and two
 * repos' general "mmproj-F16.gguf" never land on one file name. Null when the model's name gives nothing to name it by.
 */
export function visionSaveName(modelPath: string, visionPath: string): string | null {
  // A file named only by its size ("Q4_K_M.gguf", sizes kept in folders of their own) gives no model name.
  const stem = modelStem(modelPath);
  if (!stem) return null;
  const quant = quantOf.exec(basename(visionPath).replace(/\.gguf$/i, ''))?.[0] ?? '';
  return `mmproj-${stem}${quant}.gguf`;
}

/** A model file's name without its parts, its size and .gguf ("GLM-OCR" for GLM-OCR-Q8_0.gguf); '' when only a size is left. */
function modelStem(modelPath: string): string {
  const stem = basename(modelPath).replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/i, '').replace(quantOf, '');
  return /[a-z0-9]/i.test(stem) && `-${stem}`.replace(quantOf, '') ? stem : '';
}

/**
 * The chat template a repo offers beside a model, for its download: a .jinja file (the maker's fix for the template
 * inside the model file, which llama.cpp uses otherwise). In the model's own folder of the repo first, then its top: one
 * named for the model, else "chat_template.jinja", else the only one there. Null when there is none, or several and
 * none of them is plainly this model's.
 */
export function repoTemplateFile(modelPath: string, paths: readonly string[]): string | null {
  const dir = (p: string) => p.split('/').slice(0, -1).join('/');
  const stem = modelStem(modelPath).toLowerCase();
  const pickIn = (d: string): string | null => {
    const here = paths.filter(p => dir(p) === d && /\.jinja$/i.test(p));
    const named = stem ? here.find(p => basename(p).toLowerCase().replace(/\.jinja$/, '').replace(/[-_.]?chat[-_]template$/, '') === stem) : undefined;
    return named ?? here.find(p => basename(p).toLowerCase() === 'chat_template.jinja') ?? (here.length === 1 ? here[0] : null);
  };
  return pickIn(dir(modelPath)) ?? (dir(modelPath) ? pickIn('') : null);
}

/** The name a downloaded chat template is kept under beside its model: "GLM-OCR.chat_template.jinja", for every size of it. */
export function templateSaveName(modelPath: string): string | null {
  const stem = modelStem(modelPath);
  return stem ? `${stem}.chat_template.jinja` : null;
}

/** An MTP drafter's name without "mtp-", its size and .gguf, in lower case: "gemma-4-e4b-it" for mtp-gemma-4-E4B-it-Q8_0.gguf. */
const drafterCore = (file: string) => basename(file).replace(/\.gguf$/i, '').replace(/^mtp[-_]/i, '').replace(quantOf, '').toLowerCase();

/**
 * The MTP drafter a repo offers for a model, for its download (a small guesser that runs beside it, llama.cpp's
 * --spec-type draft-mtp with --model-draft): an mtp-<model>.gguf named for it, in the model's own folder, the repo's top
 * or its MTP folder. Q8_0 first (the makers' advice: smallest, and it pairs with every size), then one with no size in
 * its name (a Q8_0 copy at the top, for llama.cpp's own finding), then F16 and BF16. Null when there is none for it.
 */
export function repoDrafterFile(modelPath: string, paths: readonly string[]): string | null {
  const stem = modelStem(modelPath).toLowerCase();
  if (!stem) return null;
  const dir = (p: string) => p.split('/').slice(0, -1).join('/');
  const near = new Set([dir(modelPath), '', 'MTP', 'mtp']);
  const mine = paths.filter(p => near.has(dir(p)) && /^mtp[-_].+\.gguf$/i.test(basename(p)) && drafterCore(p) === stem);
  const rank = (p: string) => (/[-_.]Q8_0\.gguf$/i.test(p) ? 0 : !quantOf.test(basename(p).replace(/\.gguf$/i, '')) ? 1 : /[-_.]F16\.gguf$/i.test(p) ? 2 : /[-_.]BF16\.gguf$/i.test(p) ? 3 : 4);
  return mine.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))[0] ?? null;
}

/** The name a downloaded MTP drafter is kept under beside its model: "mtp-gemma-4-E4B-it-Q8_0.gguf", for every size of it. */
export function drafterSaveName(modelPath: string, drafterPath: string): string | null {
  const stem = modelStem(modelPath);
  if (!stem) return null;
  const quant = quantOf.exec(basename(drafterPath).replace(/\.gguf$/i, ''))?.[0] ?? '-Q8_0';
  return `mtp-${stem}${quant}.gguf`;
}

/** The MTP drafter beside a model file on this PC (an mtp-<model>…gguf named for it), or null. */
export function drafterPathFor(modelPath: string): string | null {
  const stem = modelStem(modelPath).toLowerCase();
  if (!stem) return null;
  let folder: string[];
  try {
    folder = readdirSync(dirname(modelPath));
  } catch {
    return null;
  }
  const found = folder.filter(n => /^mtp[-_].+\.gguf$/i.test(n) && drafterCore(n) === stem).sort()[0];
  return found ? join(dirname(modelPath), found) : null;
}

/** A repo's licence or README for a model: in its own folder of the repo first, then the top. */
export type NoteKind = 'licence' | 'readme';
const NOTE_NAME: Record<NoteKind, RegExp> = { licence: /^licen[cs]e(?:\.(?:md|txt))?$/i, readme: /^readme\.md$/i };
export function repoNoteFile(modelPath: string, paths: readonly string[], kind: NoteKind): string | null {
  const dir = (p: string) => p.split('/').slice(0, -1).join('/');
  const inDir = (d: string) => paths.find(p => dir(p) === d && NOTE_NAME[kind].test(basename(p))) ?? null;
  return inDir(dir(modelPath)) ?? (dir(modelPath) ? inDir('') : null);
}

/** The name a model's licence or README is kept under beside it: "GLM-OCR.LICENSE.txt", "GLM-OCR.README.md". */
export function noteSaveName(modelPath: string, kind: NoteKind): string | null {
  const stem = modelStem(modelPath);
  return stem ? `${stem}.${kind === 'licence' ? 'LICENSE.txt' : 'README.md'}` : null;
}

/** The chat template downloaded beside a model file on this PC (templateSaveName), or null. */
export function templatePathFor(modelPath: string): string | null {
  const name = templateSaveName(modelPath);
  if (!name) return null;
  const at = join(dirname(modelPath), name);
  try {
    return readdirSync(dirname(modelPath)).includes(name) ? at : null;
  } catch {
    return null;
  }
}

/** The licence or README downloaded beside a model file on this PC (noteSaveName), or null. */
export function notePathFor(modelPath: string, kind: NoteKind): string | null {
  const name = noteSaveName(modelPath, kind);
  if (!name) return null;
  try {
    return readdirSync(dirname(modelPath)).includes(name) ? join(dirname(modelPath), name) : null;
  } catch {
    return null;
  }
}

/**
 * The side files beside a chat model file on this PC that belong to it, found as loading finds them: its vision add-on,
 * chat template, MTP drafter, licence and README. Each once, never the model's own file. Empty when it has none.
 */
export function sideFilesFor(modelPath: string): string[] {
  const all = [visionPathFor(modelPath), templatePathFor(modelPath), drafterPathFor(modelPath), notePathFor(modelPath, 'licence'), notePathFor(modelPath, 'readme')];
  const seen = new Set([basename(modelPath).toLowerCase()]);
  return all.filter((p): p is string => !!p && !seen.has(basename(p).toLowerCase()) && !!seen.add(basename(p).toLowerCase()));
}

/** Whether one of the files beside a model is its vision add-on (visionFileOf finds one). */
export function visionFileFor(modelFile: string, folder: readonly string[]): boolean {
  return visionFileOf(modelFile, folder) !== null;
}

/** The full path of the vision add-on beside a model file on this PC, or null (none, or its folder cannot be read). */
export function visionPathFor(modelPath: string): string | null {
  let folder: string[];
  try {
    folder = readdirSync(dirname(modelPath));
  } catch {
    return null;
  }
  const found = visionFileOf(modelPath, folder);
  return found ? join(dirname(modelPath), found) : null;
}

const switches = new Map<string, Promise<boolean | null>>();

/**
 * Whether a model file's chat template takes enable_thinking (engine.ts takesThinkSwitch), read from its header once per
 * file: the answer asked for after its working is stopped tells it not to reason (2 Dec 2026). Null when it cannot be read.
 */
export async function modelThinkSwitch(path: string): Promise<boolean | null> {
  const s = await stat(path).catch(() => null);
  if (!s) return null;
  const key = `${path}|${s.size}|${s.mtimeMs}`;
  if (!switches.has(key)) switches.set(key, readHeader(path, k => k === 'tokenizer.chat_template').then(h => takesThinkSwitch(h.get('tokenizer.chat_template'))).catch(() => null));
  return switches.get(key)!;
}

const cache = new Map<string, Promise<Caps | null>>();

/** A model file's capabilities, read from its header once per file (by path, size and time). Null when it cannot be read. */
export async function modelCaps(path: string): Promise<Caps | null> {
  const s = await stat(path).catch(() => null);
  if (!s) return null;
  const key = `${path}|${s.size}|${s.mtimeMs}`;
  if (!cache.has(key)) {
    cache.set(key, readHeader(path, k => k === 'general.architecture' || k === 'tokenizer.chat_template').then(async h => {
      const arch = String(h.get('general.architecture') ?? '');
      let folder: string[] = [];
      try {
        folder = await readdir(dirname(path));
      } catch {
        // its folder cannot be read: the header and the name still say
      }
      const images = VISION_ARCH.test(arch) || VISION_NAME.test(basename(path)) || visionFileFor(path, folder);
      return { images, tools: templateHasTools(h.get('tokenizer.chat_template')) };
    }).catch(() => null));
  }
  return cache.get(key)!;
}
