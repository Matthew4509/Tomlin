// The image and helper models TOMLIN knows (registry/*.json, one file per model): what each needs, where its files go,
// whether they are here, and downloading them. Every file is pinned to one Hugging Face revision (or one release
// asset) and checked by SHA-256 before it is kept; downloads carry on from where they stopped.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { stat, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { fetchChecked, hfUrl } from './download.ts';
import { partHave, partHaveAsync } from './dlranges.ts';
import { SPARE } from './modelhome.ts';

/**
 * A picture model's download fault in words: TOMLIN's own faults are already words; a raw one from Node or the network
 * ("fetch failed", "ECONNRESET", "terminated") is said as a lost connection, with what to do.
 */
export function plainDownloadFault(error: unknown): string {
  const msg = String((error as Error)?.message ?? error ?? '');
  if (/^[A-Z][^]*[.)]$/.test(msg) && !/^(TypeError|Error|SyntaxError|RangeError)\b|\bE[A-Z]{3,}\b|fetch failed|terminated|Unexpected token/.test(msg)) return msg;
  return `The download stopped: the connection was lost or refused (${msg.slice(0, 80) || 'no reason given'}). Check this PC's internet connection, then press Download to carry on from where it stopped.`;
}

export interface RegistryFile {
  /** voice: one of the voice model's voices (src/voice.ts), `name` its id. */
  role: 'model' | 'diffusion' | 'llm' | 'llm_vision' | 'clip_l' | 't5xxl' | 'vae' | 'taesd' | 'lora' | 'onnx' | 'upscaler' | 'textenc' | 'voice';
  repo?: string;
  rev?: string;
  path?: string;
  url?: string;
  /** File name on disk, when not the last part of `path`. */
  saveAs?: string;
  /** LoRA name, as the image runner knows it (its file name without the ending). */
  name?: string;
  bytes: number;
  sha256: string;
}

export interface RegistryModel {
  id: string;
  /** video: a Videographer's model (src/videomodels.ts), in a Registry of its own, files in models/video. */
  kind: 'image' | 'helper' | 'video';
  name: string;
  about: string;
  family?: string;
  licence: string;
  nonCommercial?: boolean;
  quant: string;
  minRamGB: number;
  minVramGB: number;
  /** A picture model: on a card with less than this (GB) it is known to run out part-way, so Auto draws on the CPU from the start (P4). */
  cpuBelowGB?: number;
  /** A picture model that takes reference pictures (Qwen-Image-Edit, FLUX.2 Klein): at most this many are given to it (src/cards.ts). */
  refs?: number;
  recommendedModes?: string[];
  native?: number;
  /** The side drawn for Draft, Mid and High (src/quality.ts); left out: from `native`. */
  quality?: { draft?: number; mid?: number; high?: number };
  files: RegistryFile[];
  args?: string[];
  defaults?: { steps: number; cfg: number; sampler: string; scheduler: string; negative: string };
  final?: { steps: number };
  transparent?: boolean;
  transparentPrompt?: string;
}

export interface DownloadState {
  id: string;
  got: number;
  bytes: number;
  checking: boolean;
  error: string | null;
  done: boolean;
  /** Waits for the picture-model downloads asked for before it to end (one runs at a time). */
  waiting?: boolean;
}

const GB = 2 ** 30;

function sizeOf(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return -1;
  }
}

export class Registry {
  readonly models: RegistryModel[];
  /** Where model files go; changed when another folder is chosen (Where models are kept). */
  dir: string;
  /** Added to "not enough free disk space" when another drive has room for `need` bytes (src/modelhome.ts); '' when none. */
  elsewhere: (need: number) => Promise<string> = async () => '';
  /** Why nothing can be downloaded now (the chosen models folder's drive is not there), or ''. */
  noHome: () => string = () => '';
  /** Told when a model's download has finished whole (its id): backed up by itself to a backup drive (src/server/backups.ts). */
  onDone: (id: string) => void = () => undefined;
  private downloads = new Map<string, { state: DownloadState; ac: AbortController }>();
  /** The last download asked for: the next one starts when it ends (one at a time). */
  private line: Promise<unknown> = Promise.resolve();
  /** Downloads running or waiting their turn. */
  private busy = 0;
  /** models/ folders of other copies of TOMLIN beside this one: a whole file there is used where it is. */
  copies: () => string[] = () => [];
  /** Where a file streamed into this PC's memory lies (src/picmemory.ts), or null: a PC that holds none there. Read last: a drive copy wins. */
  inMemory: (file: string) => string | null = () => null;
  /**
   * How long a file's size, once read, is used as it is (0: read every time). Past it, the size kept is given and read
   * again in the background. The model list and every linked PC's hello look at each file of every model several times:
   * read each time on TOMLIN's thread, they waited behind a big model's load from the same disk.
   */
  memoMs = 0;
  private sizes = new Map<string, { n: number; at: number }>();
  private reading = new Set<string>();

  /** Every size kept is read again at its next use (files came, went or moved). */
  forget(): void {
    this.sizes.clear();
  }

  /** A number about a file, kept for memoMs (see there): read now the first time, then in the background. */
  private kept(key: string, now: () => number, later: () => Promise<number>): number {
    if (this.memoMs <= 0) return now();
    const had = this.sizes.get(key);
    if (had) {
      if (Date.now() - had.at >= this.memoMs && !this.reading.has(key)) {
        this.reading.add(key);
        void later()
          .then(n => { if (this.sizes.get(key) === had) this.sizes.set(key, { n, at: Date.now() }); }, () => undefined)
          .finally(() => this.reading.delete(key));
      }
      return had.n;
    }
    const n = now();
    this.sizes.set(key, { n, at: Date.now() });
    return n;
  }

  /** A file's size (-1: not there). */
  private sizeOf(path: string): number {
    return this.kept(path, () => sizeOf(path), () => stat(path).then(st => st.size, () => -1));
  }

  /** The bytes a download of `path` has so far. */
  private partOf(path: string): number {
    return this.kept(`part:${path}`, () => partHave(path), () => partHaveAsync(path));
  }

  /**
   * `dir`: where model files go (models/image, models/helpers and models/video inside it). `registryDir`: the folder of
   * registry/*.json, or the models themselves (the video list, src/videomodels.ts).
   */
  constructor(registryDir: string | RegistryModel[], dir: string) {
    this.dir = dir;
    this.models = (typeof registryDir !== 'string' ? [...registryDir] : readdirSync(registryDir).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(join(registryDir, f), 'utf8')) as RegistryModel))
      .sort((a, b) => a.files.reduce((n, f) => n + f.bytes, 0) - b.files.reduce((n, f) => n + f.bytes, 0));
  }

  get(id: string): RegistryModel | undefined {
    return this.models.find(m => m.id === id);
  }

  fileName(f: RegistryFile): string {
    return f.saveAs ?? (f.path ?? f.url ?? '').split('/').pop()!;
  }

  /** A file's place inside a models folder: image/, image/loras/, helpers/ or video/. */
  private relPath(model: RegistryModel, f: RegistryFile): string[] {
    if (f.role === 'lora') return ['image', 'loras', this.fileName(f)];
    return [model.kind === 'helper' ? 'helpers' : model.kind === 'video' ? 'video' : 'image', this.fileName(f)];
  }

  /** Where a file of `model` goes in this copy's own models folder (a download, or a copy from a linked PC). */
  ownPath(model: RegistryModel, f: RegistryFile): string {
    return join(this.dir, ...this.relPath(model, f));
  }

  /** Where a file of `model` is (or will be). Files shared between models (TAESD) are kept once. */
  filePath(model: RegistryModel, f: RegistryFile, memory = true): string {
    const rel = this.relPath(model, f);
    const own = this.ownPath(model, f);
    if (this.sizeOf(own) === f.bytes) return own;
    // Only a whole file (the exact size) from another copy; anything else downloads here.
    for (const dir of this.copies()) {
      // A copy keeps TOMLIN's layout (image/...); a folder of loose files has them at the top.
      for (const there of [join(dir, ...rel), join(dir, this.fileName(f))]) if (this.sizeOf(there) === f.bytes) return there;
    }
    // Last: a whole file held in this PC's memory (never asked for a copy to the drive, which passes memory = false).
    const held = memory ? this.inMemory(this.fileName(f)) : null;
    if (held && this.sizeOf(held) === f.bytes) return held;
    return own;
  }

  bytes(model: RegistryModel): number {
    return model.files.reduce((n, f) => n + f.bytes, 0);
  }

  /** All files here at their full size (their SHA-256 was checked when they were downloaded). */
  installed(model: RegistryModel): boolean {
    return model.files.every(f => this.sizeOf(this.filePath(model, f)) === f.bytes);
  }

  /** Bytes still to download. */
  missing(model: RegistryModel): number {
    return model.files.reduce((n, f) => {
      const p = this.filePath(model, f);
      if (this.sizeOf(p) === f.bytes) return n;
      return n + f.bytes - Math.min(f.bytes, this.partOf(p));
    }, 0);
  }

  download(id: string): DownloadState | undefined {
    return this.downloads.get(id)?.state;
  }

  allDownloads(): DownloadState[] {
    return [...this.downloads.values()].map(d => d.state);
  }

  /** Starts downloading every missing file of `id` (checks free disk space first). Progress via download(id). */
  async start(id: string): Promise<DownloadState> {
    const model = this.get(id);
    if (!model) throw new Error(`There is no model ${id}.`);
    const running = this.downloads.get(id);
    if (running && !running.state.done && !running.state.error) return running.state;
    const gone = this.noHome();
    if (gone) throw new Error(gone);
    // What is missing now, read from the disk (not as kept).
    this.forget();
    const need = this.missing(model);
    const fs = await statfs(this.dir).catch(() => null);
    const free = fs ? fs.bavail * fs.bsize : Infinity;
    // `room`: the page offers Free up space with these numbers.
    // SPARE (2 GB) is left free on the drive after it, as every other writer keeps.
    if (need + SPARE > free) throw Object.assign(new Error(`Not enough free disk space: ${model.name} needs ${(need / GB).toFixed(1)} GB more, and the drive has ${(free / GB).toFixed(1)} GB free. Free some space (or delete a model you no longer use), then try again.${await this.elsewhere(need).catch(() => '')}`), { room: { name: model.name, bytes: need, free } });
    const state: DownloadState = { id, got: 0, bytes: this.bytes(model), checking: false, error: null, done: false };
    const ac = new AbortController();
    this.downloads.set(id, { state, ac });
    // One model at a time, in the order asked: three big picture models at once each failed their check at the end of
    // their first large file, and one at a time all passed. The others wait their turn (`waiting`).
    const before = this.line;
    if (this.busy) state.waiting = true;
    this.busy++;
    const run = (async () => {
      await before;
      delete state.waiting;
      let before2 = 0;
      try {
        if (ac.signal.aborted) throw new Error('Stopped.');
        for (const f of model.files) {
          const url = f.url ?? hfUrl(f.repo!, f.rev!, f.path!);
          await fetchChecked(url, this.filePath(model, f, false), f.bytes, f.sha256, p => {
            state.got = before2 + p.got;
            state.checking = p.checking;
          }, ac.signal);
          before2 += f.bytes;
          state.got = before2;
        }
        state.done = true;
        try {
          this.onDone(id);
        } catch {
          // a backup not started never fails the download
        }
      } catch (error) {
        state.error = ac.signal.aborted ? 'Stopped. Press Download to carry on from where it stopped.' : plainDownloadFault(error);
      } finally {
        this.busy--;
        // Its files are whole now (or part-way): read again at their next use.
        this.forget();
      }
    })();
    this.line = run;
    return state;
  }

  stop(id: string): void {
    const d = this.downloads.get(id);
    if (!d) return;
    d.ac.abort();
    // One still waiting its turn says Stopped at once (its turn, when it comes, ends at once too).
    if (d.state.waiting) {
      delete d.state.waiting;
      d.state.error = 'Stopped. Press Download to carry on from where it stopped.';
    }
  }
}
