// The chat runner: llama.cpp's own server (llama-server), one model per process, started by Connect and ended by
// Disconnect (src/pane.ts). It listens on 127.0.0.1 only, on a free port, and is never reached from outside this PC.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { RUNNER_FILE_HELP, RUNNER_FILE_LINE, VCRT_HELP, vcrtFault } from './vcrt.ts';
import { idsFor } from './devices.ts';
import { timeUpWords } from './loadlimit.ts';

/** llama-server could not read the chat template inside the model file. */
export const TEMPLATE_FAULT = /FilterExpression|chat template is not supported|failed to apply template|Unable to generate parser|unknown test|unknown filter/i;

/**
 * Runners last started with --no-jinja (the start again after a TEMPLATE_FAULT, chatArgs plainTemplates), keyed by the
 * runner. llama-server refuses `tools` without --jinja, and a template's own tool words are never used, so such a
 * runner is offered no tools: the answer says why (tool calling audit T8).
 */
const plainStarts = new WeakMap<object, boolean>();
/** Noted at each start of a chat runner: true when it is started with llama.cpp's own chat formats (--no-jinja). */
export const notePlainStart = (runner: object, plain: boolean): void => void plainStarts.set(runner, plain);
/** Whether this runner was last started without the model's own chat template. */
export const startedPlain = (runner: object | null | undefined): boolean => !!runner && plainStarts.get(runner) === true;
/** Said under the answer when tools were asked for on such a runner. */
export const plainNoToolsWords = (name: string): string => `${name} was started without its own chat template (llama.cpp could not read it), so it cannot call tools and answered from what it knows.`;

/**
 * The runner would not open the model's vision add-on (an mmproj made for another model, or one this build cannot read).
 * llama-server says "failed to load multimodal model" when its vision part (mtmd, clip) fails to start: the model is then
 * started again without it (src/server/panes.ts), so a bad add-on never stops the model itself from loading.
 */
export const VISION_FAULT = /failed to load multimodal model|mtmd_init_from_file: (?:error|fail)|clip_init: failed|unknown projector type/i;

/** The runner's last lines say a PC lending its card (Max mode's RPC) went away. */
export const maxFault = (tail: string) => /\brpc\b|ggml_backend_rpc|failed to connect to/i.test(tail);
/** A loaded model stopped because a PC lending its card for it took it back. */
export const MAX_STOPPED = 'The model stopped: a PC lending its card for Max mode took it back (someone started using that PC, or it left the network). Press Connect to load it again on the PCs that lend now.';

/**
 * The runner does not know how the file's numbers are packed (its quant type). llama.cpp b11284 says, for a type id it
 * has no entry for: "tensor 'x' has invalid ggml type 45. should be in [0, 43)", then "failed to read tensor info"
 * (checked 20 Nov 2026 with a made-up file). A type it lists but no longer runs (Q4_0_4_4 and the like) has a block size
 * of 0: "not a multiple of block size". A quant made by another llama.cpp fork (TQ3_0) is one of these, not a damaged file.
 */
export const UNKNOWN_TYPE = /invalid ggml type|not a multiple of block size|type \S+ is no longer supported|unknown (tensor|ggml) type/i;
const UNKNOWN_ARCH = /unknown (model )?architecture|unsupported model|unknown pre-tokenizer/i;
/**
 * The model file is not there (its drive unplugged, or the file moved or deleted between the list and the start).
 * llama.cpp b11284 says "gguf_init_from_file: failed to open GGUF file '<path>' (No such file or directory)" (checked
 * 21 Nov 2026 with the shipped CPU runner): no other runner would find it either.
 */
const MISSING = /failed to open GGUF file/i;
const DAMAGED = /invalid magic|failed to read|unexpectedly reached end of file|corrupt|not within the file bounds/i;

/** The quant type a file's name ends with ("Model-TQ3_0.gguf" -> "TQ3_0"), or ''. */
export function quantOfName(name: string): string {
  const m = /[-_.]((?:UD-)?(?:I?Q\d\w*|TQ\d\w*|F16|BF16|F32|MXFP4\w*))(?:\.gguf)?$/i.exec(name.split(/[\\/]/).pop() ?? '');
  return m ? m[1] : '';
}

/**
 * A fault of the file itself (not there, its kind, its packing, its bytes, or the chat format written inside it): no
 * other runner on this PC would read it either, so a start on CUDA that ends with one is not tried again on Vulkan and
 * then the CPU (src/pane.ts). A chat format fault is one only after the start with llama.cpp's plain formats failed the
 * same way (the pane's second try on that device): the format is read the same on every device.
 */
export function fileFault(tail: string): boolean {
  return !vcrtFault(tail) && !timeUpWords(tail) && !tail.includes(RUNNER_FILE_LINE) && (MISSING.test(tail) || UNKNOWN_TYPE.test(tail) || UNKNOWN_ARCH.test(tail) || DAMAGED.test(tail) || TEMPLATE_FAULT.test(tail));
}

/**
 * The model file's bytes are incomplete or damaged (often a download that stopped part-way), as whyItFailed says it:
 * not the runner's fault, and no runner would read it. An unknown packing, an unknown kind or a missing file is not this.
 */
export function fileDamaged(tail: string): boolean {
  const s = String(tail ?? '');
  return !vcrtFault(s) && !timeUpWords(s) && !s.includes(RUNNER_FILE_LINE) && !MISSING.test(s) && !UNKNOWN_TYPE.test(s) && !UNKNOWN_ARCH.test(s) && !TEMPLATE_FAULT.test(s) && DAMAGED.test(s);
}

/** The runner said the model is a kind newer than it can read (the file is whole): src/runnerneed.ts learnTooNew. */
export const tooNewForRunner = (tail: string): boolean => UNKNOWN_ARCH.test(tail);

// A graphics card's own memory running out (CUDA, Vulkan, ROCm/HIP, SYCL, Metal), as llama.cpp says it. Pinned host
// buffers ("CUDA_Host", "Vulkan_Host", cudaMallocHost) are RAM, so they are not matched: no digit after the name.
const CARD_OOM = /\b(?:cuda|vulkan|rocm|sycl)\d+ buffer|\bmetal buffer|cudamalloc(?!host)\b[^\n]*(?:out of memory|failed)|cudaerrormemoryallocation|erroroutofdevicememory|out of device memory|device memory allocation[^\n]*failed|hipmalloc\b[^\n]*(?:out of memory|failed)|hiperroroutofmemory/;
const ALLOC_FAIL = /failed to allocate|unable to allocate|out of memory|allocation[^\n]*failed|erroroutofdevicememory|cudaerrormemoryallocation/;

/** llama-server's last lines say it ran out of memory (RAM or a graphics card's): starting it again would only fail again. */
export const ranOutOfMemory = (tail: string): boolean => /out of memory|failed to allocate|unable to allocate|bad_alloc|not enough memory|cudaerrormemoryallocation|erroroutofdevicememory/.test(String(tail ?? '').toLowerCase());

/**
 * When llama-server's last lines say a graphics card ran out of its own memory (not RAM): the card as the runner names
 * it ("CUDA1", "Vulkan0"), or '' when no line names it; null when it was not a card that ran out.
 */
export function cardOutOfMemory(tail: string): string | null {
  const t = String(tail ?? '').toLowerCase();
  if (!ALLOC_FAIL.test(t) || !CARD_OOM.test(t)) return null;
  const s = String(tail ?? '');
  const named = /\b((?:CUDA|Vulkan|ROCm|SYCL)\d+|Metal)\b buffer/i.exec(s)?.[1];
  if (named) return named;
  // "allocating 4820.00 MiB on device 1: cudaMalloc failed: out of memory"
  const dev = /on device (\d+)[^\n]*cudaMalloc/i.exec(s)?.[1];
  return dev ? `CUDA${dev}` : '';
}

/**
 * Why a model would not load, in plain words (what went wrong, why, what to do), from llama-server's last lines.
 * `build`: the llama.cpp build of the runner that start used ("b12250"; '' when not known), named where it matters.
 */
export function whyItFailed(tail: string, file = '', build = ''): string {
  if (vcrtFault(tail)) return VCRT_HELP;
  const late = timeUpWords(tail);
  if (late) return late;
  if (tail.includes(RUNNER_FILE_LINE)) return RUNNER_FILE_HELP;
  const t = tail.toLowerCase();
  if (MISSING.test(tail)) return "This model did not load: its file (or its guessing model's file) is not there any more. The drive it is on may have been unplugged, or the file moved or deleted. Plug the drive in again (or put the file back), then load it again.";
  // Before the damaged-file test: an unknown type ends with "failed to read tensor info", and the file is whole.
  if (UNKNOWN_TYPE.test(tail)) {
    const quant = quantOfName(file);
    const typeNo = /invalid ggml type (\d+)/i.exec(tail)?.[1];
    return `This model did not load: TOMLIN's model runner${build ? ` (llama.cpp ${build})` : ''} cannot read the way this file is packed${quant ? ` (${quant})` : typeNo ? ` (type ${typeNo})` : ''}. The file is not damaged: it was made with a newer or different version of llama.cpp than TOMLIN runs, so downloading it again will not help. Pick another copy of this model (a Q2_K, Q3_K, Q4_K or IQ quant), or another model.`;
  }
  if (UNKNOWN_ARCH.test(t)) {
    return 'This model did not load: it is a kind of model newer than the runner that opened it can read (the file is not damaged). If Models, Model runners lists a newer llama.cpp runner, install it and load the model again; otherwise pick another model.';
  }
  if (TEMPLATE_FAULT.test(t)) {
    return 'This model did not load: the chat format written inside the model file is one the model runner cannot read, and its plain formats did not work for it either. Pick another model, or another copy of this one.';
  }
  if (DAMAGED.test(t)) {
    return 'This model did not load: the file is incomplete or damaged (often a download that stopped part-way). Download it again, or pick another model.';
  }
  if (maxFault(tail)) return 'This model did not load: a PC lending its card for Max mode stopped answering while it loaded (someone started using it, or it left the network). Load it again: it then uses the PCs that lend now.';
  if (/doesn't contain mtp layers|failed to create mtp context/.test(t)) {
    return 'This model did not load: it was set to use its built-in guesser (MTP), but this file has none. Set Guessing model to None (or a smaller model) in its gear, beside Connect, then load it again.';
  }
  const card = cardOutOfMemory(tail);
  if (card !== null) {
    return `This model did not load: the graphics card ran out of memory for it${card ? ` (${card})` : ''}. Put more of it in RAM (its gear, Where it runs), pick fewer cards, or a smaller context or model.`;
  }
  if (/failed to allocate|unable to allocate|out of memory|not enough memory|bad_alloc/.test(t)) {
    return 'This model did not load: this PC ran out of free memory (RAM) for it. Close other programs (LM Studio too, if it has a model open; or drop the picture model with Drop in the top bar), or pick a smaller model.';
  }
  return 'This model did not load: the model runner stopped while opening it. Try once more; if it fails again, pick another model. The runner\'s own words are under "What does this mean?".';
}

const EXE = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';

/** Where llama-server is: runtime/, or a folder inside it (the release zip unpacks with or without one). */
export function findServer(runtimeDir: string): string | null {
  const direct = join(runtimeDir, EXE);
  if (existsSync(direct)) return direct;
  if (!existsSync(runtimeDir)) return null;
  for (const d of readdirSync(runtimeDir)) {
    const p = join(runtimeDir, d, EXE);
    if (existsSync(p)) return p;
  }
  return null;
}

/**
 * The .gguf files in `modelsDir` and its folders (LM Studio keeps them as publisher/model/file.gguf), as paths relative
 * to it with forward slashes, smallest first. A model split into parts (name-00001-of-00003.gguf) is listed once, by
 * its first part, with the size of all parts; llama.cpp finds the rest itself. Vision add-ons (mmproj) are left out.
 */
/**
 * A split model's part from its file name ("Big-Q4_K_M-00002-of-00004.gguf"): the name before the numbers, which part
 * and of how many; null for a file in one piece.
 */
export function splitPart(fileName: string): { base: string; part: number; of: number } | null {
  const m = /^(.*)-(\d{5})-of-(\d{5})\.gguf$/i.exec(fileName);
  return m && Number(m[2]) >= 1 && Number(m[3]) >= 1 ? { base: m[1], part: Number(m[2]), of: Number(m[3]) } : null;
}

/** A chat model's name as lists show it: the file's name without ".gguf", and a split model's without "-00001-of-00004". */
export function plainModelName(file: string): string {
  return file.split(/[\\/]/).pop()!.replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/i, '');
}

/**
 * The chat models in a folder (and its folders, 3 deep). A model split into parts is one entry: its first part's file
 * (the one llama.cpp is given), the size of all its parts, `parts` (how many it should have) and `missing` (the parts not
 * there). A model with a part missing is still listed, so it can be seen and deleted, but it cannot be loaded.
 */
export type ModelFile = { file: string; bytes: number; parts?: number; missing?: number[] };

/** The models among one folder's files (`rel` is the folder inside the models folder): a split model is one entry. */
function modelsIn(rel: string, files: { name: string; size: number }[]): ModelFile[] {
  const found: ModelFile[] = [];
  // Each split model in this folder, by its name and part count: the parts there, their size together, its first part.
  const groups = new Map<string, { of: number; have: Set<number>; bytes: number; first: { part: number; name: string } }>();
  for (const { name: n, size } of files) {
    // Add-ons, not models: a vision file (mmproj) and an MTP drafter (mtp-<model>.gguf, run beside its model).
    if (!/\.gguf$/i.test(n) || /mmproj/i.test(n) || /^mtp[-_]/i.test(n)) continue;
    const split = splitPart(n);
    if (split) {
      const key = `${split.base.toLowerCase()}|${split.of}`;
      const g = groups.get(key) ?? { of: split.of, have: new Set<number>(), bytes: 0, first: { part: split.part, name: n } };
      if (!g.have.has(split.part)) g.bytes += size;
      g.have.add(split.part);
      if (split.part < g.first.part) g.first = { part: split.part, name: n };
      groups.set(key, g);
      continue;
    }
    found.push({ file: rel ? `${rel}/${n}` : n, bytes: size });
  }
  // A split model: one entry, the size of all its parts; the parts not there are named (it cannot be loaded).
  for (const g of groups.values()) {
    const missing = Array.from({ length: g.of }, (_, i) => i + 1).filter(p => !g.have.has(p));
    found.push({ file: rel ? `${rel}/${g.first.name}` : g.first.name, bytes: g.bytes, parts: g.of, ...(missing.length ? { missing } : {}) });
  }
  return found;
}

/**
 * A Hugging Face cache's repo folder (models--<owner>--<repo>, with snapshots/<revision>/ inside): its models are read
 * from its revisions, newest first (the one refs/main names, then by change time), and a file a newer revision has is
 * not listed again from an older one. Only the snapshots are read: the blobs folder beside them holds the same bytes
 * under hashes (on Linux the snapshot files are links to them). A split model always comes from one revision.
 */
export const HF_REPO = /^models--[^\\/]+--[^\\/]+$/;

/** The snapshot folders of a cached repo, newest first: refs/main's first, then by change time (newest first). */
export function hfOrder(snaps: { name: string; time: number }[], main: string): string[] {
  return [...snaps].sort((a, b) => (b.name === main ? 1 : 0) - (a.name === main ? 1 : 0) || b.time - a.time).map(s => s.name);
}

/** A model's key inside its revision: its path there, letter case aside, a split model by its name without the part numbers. */
const hfKey = (file: string, snapRel: string): string => file.slice(snapRel ? snapRel.length + 1 : 0).toLowerCase().replace(/-\d{5}-of-\d{5}\.gguf$/i, '.gguf');

/** The models of a cached repo's revisions, as hfOrder ranks them, each once (`lists`: each revision's models, same order). */
function hfPick(order: string[], rel: string, lists: ModelFile[][]): ModelFile[] {
  const out: ModelFile[] = [];
  const taken = new Set<string>();
  order.forEach((snap, i) => {
    const snapRel = rel ? `${rel}/snapshots/${snap}` : `snapshots/${snap}`;
    const keys = lists[i].map(m => hfKey(m.file, snapRel));
    lists[i].forEach((m, j) => {
      if (!taken.has(keys[j])) out.push(m);
    });
    for (const k of keys) taken.add(k);
  });
  return out;
}

export function listModels(modelsDir: string): ModelFile[] {
  const walk = (dir: string, rel: string, depth: number, into: ModelFile[]) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    const files: { name: string; size: number }[] = [];
    for (const n of names) {
      let st;
      try {
        st = statSync(join(dir, n));
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (HF_REPO.test(n)) into.push(...repo(join(dir, n), rel ? `${rel}/${n}` : n));
        else if (depth < 3 && !n.startsWith('.')) walk(join(dir, n), rel ? `${rel}/${n}` : n, depth + 1, into);
      } else files.push({ name: n, size: st.size });
    }
    into.push(...modelsIn(rel, files));
  };
  // A cached repo's revisions (HF_REPO), each read 2 folders deep.
  const repo = (dir: string, rel: string): ModelFile[] => {
    let snaps: string[];
    try {
      snaps = readdirSync(join(dir, 'snapshots'));
    } catch {
      return [];
    }
    let main = '';
    try {
      main = readFileSync(join(dir, 'refs', 'main'), 'utf8').trim();
    } catch {
      // no refs/main: by change time alone
    }
    const known: { name: string; time: number }[] = [];
    for (const s of snaps) {
      try {
        const st = statSync(join(dir, 'snapshots', s));
        if (st.isDirectory()) known.push({ name: s, time: st.mtimeMs });
      } catch {
        // gone meanwhile
      }
    }
    const order = hfOrder(known, main);
    const lists = order.map(s => {
      const got: ModelFile[] = [];
      walk(join(dir, 'snapshots', s), rel ? `${rel}/snapshots/${s}` : `snapshots/${s}`, 1, got);
      return got;
    });
    return hfPick(order, rel, lists);
  };
  const found = HF_REPO.test(basename(modelsDir)) ? repo(modelsDir, '') : [];
  if (!found.length) walk(modelsDir, '', 0, found);
  return found.sort((a, b) => a.bytes - b.bytes);
}

/**
 * listModels, read without holding TOMLIN up: each file's size is asked of the disk while TOMLIN answers others. On a
 * PC loading a 144 GB model from the same spinning disk, every size waited behind the load's reads, and the folder was
 * walked every 2 seconds on TOMLIN's one thread, so it answered nobody for most of 40 minutes (1 and 3 Dec 2026).
 */
export async function listModelsAsync(modelsDir: string): Promise<ModelFile[]> {
  const walk = async (dir: string, rel: string, depth: number, into: ModelFile[]) => {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch {
      return;
    }
    const files: { name: string; size: number }[] = [];
    for (const n of names) {
      let st;
      try {
        st = await stat(join(dir, n));
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (HF_REPO.test(n)) into.push(...(await repo(join(dir, n), rel ? `${rel}/${n}` : n)));
        else if (depth < 3 && !n.startsWith('.')) await walk(join(dir, n), rel ? `${rel}/${n}` : n, depth + 1, into);
      } else files.push({ name: n, size: st.size });
    }
    into.push(...modelsIn(rel, files));
  };
  const repo = async (dir: string, rel: string): Promise<ModelFile[]> => {
    let snaps: string[];
    try {
      snaps = await readdir(join(dir, 'snapshots'));
    } catch {
      return [];
    }
    const main = (await readFile(join(dir, 'refs', 'main'), 'utf8').catch(() => '')).trim();
    const known: { name: string; time: number }[] = [];
    for (const s of snaps) {
      const st = await stat(join(dir, 'snapshots', s)).catch(() => null);
      if (st?.isDirectory()) known.push({ name: s, time: st.mtimeMs });
    }
    const order = hfOrder(known, main);
    const lists: ModelFile[][] = [];
    for (const s of order) {
      const got: ModelFile[] = [];
      await walk(join(dir, 'snapshots', s), rel ? `${rel}/snapshots/${s}` : `snapshots/${s}`, 1, got);
      lists.push(got);
    }
    return hfPick(order, rel, lists);
  };
  const found = HF_REPO.test(basename(modelsDir)) ? await repo(modelsDir, '') : [];
  if (!found.length) await walk(modelsDir, '', 0, found);
  return found.sort((a, b) => a.bytes - b.bytes);
}


export interface ChatRun {
  /** Context in tokens (8192 unless the person chose otherwise for this model). */
  ctx: number;
  /** Cache type: f16, or q8_0 / q4_0 to fit a longer context in less memory (needs flash attention, so it is turned on). */
  cache: 'f16' | 'q8_0' | 'q4_0';
  /**
   * The context cache in RAM, not on the card (--no-kv-offload). At a 262,144 context Qwen3.8's cache took 6.0 GB of
   * the Z820's 3060 (0.8 GB at 32k), so about 5 GB of weights went to the processors and it wrote 3 times slower.
   */
  kvRam?: boolean;
  /** How the weights are read (src/store.ts RunOptions.load). */
  load?: 'whole' | 'resident' | 'lazy';
  /** No tensor left on the disk to be read as it is needed (-lzm off): set for a start by src/runset.ts lazyOffFor, on a build that has the switch. */
  lazyOff?: boolean;
  /** The whole file read into RAM at the start, not mapped (-lm none): set for a start by src/runset.ts readInFor. */
  readIn?: boolean;
  /** The file's lookup tables (src/gguf.ts isLookupTable, tensor names): kept in this PC's RAM on a card start (-ot <name>=CPU, chatArgs). */
  ramTables?: string[];
  /**
   * Where the weights go on a graphics device (PLAN F8). 'auto': on a PC with a card of its own, llama.cpp's own fit
   * (on by default; it changes only what is not set) fills the card or cards from their real free memory and puts the
   * rest in RAM, the experts first on a mixture-of-experts model. 'card': every layer on the chip. 'ram': every expert
   * in RAM and the rest on the card (a big mixture-of-experts model on a small card).
   */
  place: 'auto' | 'card' | 'ram' | 'layers';
  /**
   * A guessing model's file (speculative drafts): a small model of the same family guesses the next few words and the
   * big one checks them in one pass. The answer is the big model's own; only the speed changes. On a card it sits on the
   * card with the big one (unless draftOn is 'ram'); on the CPU in RAM.
   */
  draft?: string;
  /** The speed setups (src/speedfinder.ts; RunOptions in src/store.ts says what each one is). */
  moeCpu?: number;
  fitMargin?: number;
  fa?: 'on' | 'off';
  threads?: number;
  spec?: 'ngram' | 'mtp';
  draftOn?: 'ram';
  draftCache?: 'q8_0';
  draftMax?: number;
  /**
   * A mixture-of-experts model (read from its header). On a graphics card it reads prompts in chunks of 2048 tokens,
   * not llama.cpp's 512: with the experts in RAM, each chunk carries the experts to the card once, so bigger chunks read
   * a long prompt several times faster.
   */
  moe?: boolean;
  /** The runner build has llama.cpp's MMQ expert-matrix padding fault (runtimes.json `mmqIdsFault`): no 2048-token chunks, whatever the model. */
  smallBatch?: boolean;
  /**
   * The model's file is held in the memory folder (src/memmodels.ts), so it is in RAM already: the runner's repacked copy
   * of the weights would be a second one beside it (GLM-4.7-Flash, 16.6 GB mapped and 14.2 GB repacked, on a 23 GB node:
   * the runner was killed and TOMLIN restarted with it). Started with --no-repack, it reads the weights where they are.
   */
  noRepack?: boolean;
  /**
   * Max mode: linked PCs' cards (or RAM) as more devices, each an address on 127.0.0.1 that is a sealed stream to that
   * PC (src/jobrun/maxhost.ts). llama.cpp's own fit then places the layers over them and this PC.
   */
  rpc?: string[];
  /**
   * Max mode "all" with a mixture-of-experts model (src/maxplace.ts): the layers dealt out by the RAM each PC may lend,
   * the experts in that PC's RAM and the rest on its card. `device`: the runner it was worked out for (device names
   * differ per runner). Set with `rpc`, which then holds only the lenders in use.
   */
  maxPlace?: { device: 'cuda' | 'vulkan' | 'rocm' | 'cpu'; dev: string[]; split: number[]; override: string[]; /** The layers off this PC's processor (src/layersplit.ts); unset: all. */ ngl?: number };
  /** Expert parallel (src/jobrun/epload.ts): the patched runner's environment (LLAMA_EXPERT_SPLIT and the rest). */
  env?: Record<string, string>;
  /** Expert parallel: the batch buffers (-b and -ub), small so the card's compute buffer stays small. Unset: the runner's own. */
  batch?: number;
  /** Answers it writes together (src/slots.ts "At once"): more than 1 starts it with that many slots, each with the whole context. Unset or 1: as before. */
  slots?: number;
  /** The runner gives each slot a context of its own (--no-kv-unified). */
  slotSplit?: boolean;
  /** The cards it runs on and its guessing model's card (src/devices.ts names; unset: every card, as llama.cpp picks). */
  cards?: string[];
  /** A start on the mixed runner (src/mixedrunner.ts): the NVIDIA cards' CUDA ids and the other cards' Vulkan ids, named as they are. */
  mixedCards?: string[];
  draftCard?: string[];
  /**
   * The model's vision add-on (an mmproj file beside it, src/capabilities.ts visionPathFor): started with it, the model
   * can look at a picture sent with a message. Unset: no add-on, or it would not start with it (VISION_FAULT).
   */
  mmproj?: string;
  /**
   * The chat template downloaded beside the model (its repo's .jinja, src/capabilities.ts templatePathFor): started with
   * it in place of the template inside the model file. Unset: none, or the runner would not start with it (TEMPLATE_FAULT).
   */
  template?: string;
  /**
   * The MTP drafter beside the model (src/capabilities.ts drafterPathFor), for spec 'mtp' when the model file has no MTP
   * head of its own: run beside it as --model-draft. Unset: the head in the file, or no drafter (or it would not start).
   */
  mtpDraft?: string;
}

/** The most RAM, in MB, the chat runner keeps for the readings of earlier prompts (llama.cpp's own default is 8192). */
export const PROMPT_CACHE_MB = 2048;

/**
 * The -ot entries that keep a file's lookup tables in RAM (`^per_layer_token_embd\.weight$=CPU`). Each word reads a few
 * rows of such a table and never multiplies it, so a card gains nothing from holding it, and llama.cpp's fit, which
 * fills the cards by size, could still put its gigabytes there with lazy mode off (lazy mode keeps a lazy tensor in RAM
 * whatever -ot says, so the entry does no harm then). A table that an entry of `before` already places (Max mode sending
 * it to a lender's RAM) is left to that entry: llama.cpp takes the first pattern that matches.
 */
export function tableOverrides(tables: string[], before: string[] = []): string[] {
  const placedBy = (name: string) => before.some(o => {
    try {
      return new RegExp(o.slice(0, o.lastIndexOf('='))).test(name);
    } catch {
      return false;
    }
  });
  return tables.filter(t => /^[\w.]+$/.test(t) && !placedBy(t)).map(t => `^${t.replace(/\./g, '\\.')}$=CPU`);
}

/** How llama-server is started for chat on `device`. `plainTemplates`: llama.cpp's own chat formats, for a model
 * whose template it cannot read (Mistral Nemo's). `card`: the device is a graphics card with memory of its own (a chip
 * built into the processor shares the RAM, so Auto keeps every layer on it there, as measured before). `key`: it then
 * answers only requests that carry it (src/runnerkeys.ts), and its slots page (what each slot is working on) is off. */
export function chatArgs(model: string, port: number, device: 'cpu' | 'vulkan' | 'cuda' | 'rocm', threads: number, plainTemplates = false, run: ChatRun = { ctx: 8192, cache: 'f16', place: 'auto' }, card = false, key = ''): string[] {
  // Auto on a card: no layer count, so llama.cpp fits it; otherwise every layer goes to the chip (none on the CPU).
  // With Max mode, its fit places the layers on every device, the lent ones too (the CPU runner included).
  const placed = !!run.rpc?.length && !!run.maxPlace && run.maxPlace.device === device;
  const fits = !placed && ((device !== 'cpu' && run.place === 'auto' && card) || !!run.rpc?.length);
  // Log level 4: only then does the runner write which devices it found and used ("using device CUDA0", "offloaded
  // N/M layers"), which tell a card start from one that quietly went to the CPU. No chat text is written at that level.
  // At once (src/slots.ts): N slots, each keeping the whole context, so N times the context in all. 1: as before.
  const slots = run.slots && run.slots > 1 ? run.slots : 1;
  // --cache-ram: llama.cpp keeps the reading of each finished prompt in RAM so another chat can pick up where it left
  // off. Left to itself it keeps up to 8 GB, which nothing in the memory check counts: over a long session the runner
  // grew by gigabytes on top of the model. PROMPT_CACHE_MB caps it.
  const args = ['-m', model, '--host', '127.0.0.1', '--port', String(port), '-c', String(run.ctx * slots), '--no-webui', '--cache-ram', String(PROMPT_CACHE_MB), '-lv', '4', ...(fits ? [] : ['-ngl', placed && run.maxPlace!.ngl !== undefined ? String(run.maxPlace!.ngl) : device === 'cpu' ? '0' : '999'])];
  // llama.cpp's own fit keeps 1024 MB free on each card unless told a smaller margin.
  if (fits && run.fitMargin) args.push('-fitt', String(run.fitMargin));
  if (run.cache !== 'f16') args.push('-fa', 'on', '-ctk', run.cache, '-ctv', run.cache);
  else if (run.fa && device !== 'cpu') args.push('-fa', run.fa);
  if (run.kvRam && device !== 'cpu') args.push('--no-kv-offload');
  if (!placed && run.place === 'ram' && device !== 'cpu') args.push('--cpu-moe');
  if (!placed && run.place === 'layers' && run.moeCpu && device !== 'cpu') args.push('--n-cpu-moe', String(run.moeCpu));
  const t = run.threads && run.threads > 0 ? run.threads : threads;
  if (run.batch && run.batch > 0) args.push('-b', String(run.batch), '-ub', String(run.batch));
  else if (run.moe && !run.smallBatch && device !== 'cpu') args.push('-ub', '2048');
  if (t > 0) args.push('-t', String(t));
  if (run.noRepack) args.push('--no-repack');
  if (plainTemplates) args.push('--no-jinja');
  if (key) args.push('--api-key', key, '--no-slots');
  // With lenders, the weights are read into memory, not mapped from the file: a model bigger than this PC's RAM, mapped,
  // lets Windows drop this PC's own layers and read them from disk again for every word. DeepSeek-V4-Flash (90 GiB)
  // over three PCs ran at 1.31 tok/s read in, against 0.25 mapped (docs/cluster-native/deepseek3-2026-11-14.txt).
  if (run.rpc?.length) args.push('--rpc', run.rpc.join(','), '-lm', 'none');
  // The whole file read into RAM at the start, not mapped (RunOptions.load, or Auto with the room: src/runset.ts readInFor).
  else if (run.load === 'whole' || run.readIn) args.push('-lm', 'none');
  if (run.lazyOff) args.push('-lzm', 'off');
  // Card choice: only these cards (with Max mode's lent ones, RPC0, RPC1… in --rpc order, which must be named too).
  const mine = placed ? [] : device === 'cuda' && run.mixedCards?.length ? run.mixedCards : idsFor(device, run.cards);
  const override = [...(placed ? run.maxPlace!.override : []), ...(device !== 'cpu' || run.rpc?.length ? tableOverrides(run.ramTables ?? [], placed ? run.maxPlace!.override : []) : [])];
  if (placed) args.push('-dev', run.maxPlace!.dev.join(','), '-ts', run.maxPlace!.split.join(','), ...(override.length ? ['-ot', override.join(',')] : []));
  else {
    if (mine.length) args.push('-dev', [...mine, ...(run.rpc ?? []).map((_, i) => `RPC${i}`)].join(','));
    if (override.length) args.push('-ot', override.join(','));
  }
  if (run.draft) {
    args.push('--spec-type', 'draft-simple', '-md', run.draft, '-ngld', device === 'cpu' || run.draftOn === 'ram' ? '0' : '999');
    const its = run.draftOn === 'ram' ? [] : idsFor(device, run.draftCard);
    if (its.length) args.push('-devd', its[0]);
    if (run.cache !== 'f16') args.push('-ctkd', run.cache, '-ctvd', run.cache);
    else if (run.draftCache) args.push('-ctkd', run.draftCache, '-ctvd', run.draftCache);
  } else if (run.spec === 'ngram') args.push('--spec-type', 'ngram-mod');
  else if (run.spec === 'mtp') {
    args.push('--spec-type', 'draft-mtp');
    // A drafter file of its own, on the card with the model (or in RAM on the CPU). Its makers: run it with flash
    // attention off on CUDA, where the drafter aborts in that kernel (unsloth's Gemma 4 MTP notes, June 2026). A
    // quantized cache needs flash attention, so it keeps it: a start that fails is started again without the drafter.
    if (run.mtpDraft) {
      args.push('-md', run.mtpDraft, '-ngld', device === 'cpu' ? '0' : '999');
      if (device === 'cuda' && run.cache === 'f16') {
        const at = args.indexOf('-fa');
        if (at >= 0) args[at + 1] = 'off';
        else args.push('-fa', 'off');
      }
    }
  }
  if ((run.draft || run.spec === 'mtp') && run.draftMax) args.push('--spec-draft-n-max', String(run.draftMax));
  if (slots > 1) args.push('-np', String(slots), ...(run.slotSplit ? ['--no-kv-unified'] : []));
  if (run.mmproj) args.push('--mmproj', run.mmproj);
  // The repo's own chat template: never with plain templates (--no-jinja), which is the start after a template fault.
  if (run.template && !plainTemplates) args.push('--chat-template-file', run.template);
  return args;
}
