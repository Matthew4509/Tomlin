// The image pane: one stable-diffusion.cpp worker (sd-server) per loaded model, kept loaded between pictures, and the
// picture pipeline around it: size from the prompt, mode presets, drafts with the fast decoder (TAESD) and finals
// with the full one, resizing, background removal, WebP, .ico, the gallery, and help from the chat model.
import { freeOn, pictureRoomLine } from './lowdisk.ts';
import { driveOf } from './cleanup.ts';
import { request, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, randomInt } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { Pane, type ConnectRequest } from './pane.ts';
import type { Asked } from './worker.ts';
import type { Store } from './store.ts';
import { missingCardRunner, tccNote, type Runtimes, type Device } from './runtimes.ts';
import { pictureCardNeed, pictureOffload, tooLongPath } from './devices.ts';
import { pictureRoom } from './nodestaff.ts';
import type { HardwareInfo, Sampler } from './hardware.ts';
import { Registry, type RegistryModel } from './registry.ts';
import { Gallery, type Picture, type Shelf } from './gallery.ts';
import { fieldSize, parseSize, sizeText, type Size } from './sizes.ts';
import { boosted, detectMode, forModel, groupAsk, MODES, PORTRAIT_NEGATIVE, PORTRAIT_SIZE, portraitAsk, PRESETS, slug, type Mode } from './modes.ts';
import { askedDrawSize, cfgFor, cleanQuality, draftCount, GROUP_SIZE, QUALITIES, qualitySize, shortSizeWords, type Quality } from './quality.ts';
import { centreIcon, fitTo, hasTransparency, iconSet, webp, withAlpha, type Fit } from './imaging.ts';
import sharp from 'sharp';
import { subjectMask } from './rembg.ts';
import { checkMessage, REFUSAL } from './filter.ts';
import { RUNNER_FILE_HELP, RUNNER_FILE_LINE, VCRT_HELP, vcrtFault } from './vcrt.ts';
import type { ImageSource, Made } from './sources.ts';
import { PROMPT_MOST, PROMPT_TYPED_MOST } from './cards.ts';
import { isSeed as isSeedAsked, seedWhy } from './drawrefs.ts';
import { pickedStyle, presetOf } from './styles.ts';
import { notSaved } from './log.ts';

/** Told when a picture model finished a picture (the server keeps its last-used time, src/lastused.ts). */
export const drawings: { drawn: ((model: string) => void) | null } = { drawn: null };

type Decoder = 'fast' | 'full';
const GB = 2 ** 30;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export interface GenerateOptions {
  prompt: string;
  negative?: string;
  /** Hidden "leave out" words dropped by where they come from (the artist's recipe, the style, a portrait, the model). */
  negativeOff?: NegativeSource[];
  /** Hidden "leave out" words dropped one by one, whichever source adds them (the typed words are never touched). */
  negativeDrop?: string[];
  mode?: Mode | 'auto';
  /**
   * The style picked (src/styles.ts): its words in place of its mode's. An artist whose way of working sets the mode
   * keeps theirs, as with the mode. The four styles that are a mode's own draw exactly as that mode.
   */
  look?: string;
  /** Drawn without the artist's way of working (a style sample: only the style changes from one sample to the next). */
  plain?: boolean;
  /** Draft (small, several to pick from), Mid (the model's own size) or High (its largest): src/quality.ts. */
  quality?: Quality;
  width?: number;
  height?: number;
  fit?: Fit;
  seed?: number | null;
  steps?: number;
  cfg?: number;
  sampler?: string;
  drafts?: number;
  ico?: boolean;
  /** Make a final from this draft: same prompt and seed, more steps, full decoder. */
  finalOf?: string;
  /** Draw this picture again with the same seed and settings. */
  again?: string;
  /** Drawn whole, as a final is (the full decoder, not a draft): a picture from the queue, which nobody waits to see. */
  full?: boolean;
  source: 'page' | 'api' | 'chat';
  /** A picture specialist (staff id): their recipe shapes the picture. */
  as?: string;
  /** The chat the picture belongs to (src/chats.ts). Pictures from the page take the chat open at the time. */
  chat?: string;
  /** The queue line's request id it is drawn for, written on the picture so a restart collects it (src/gallery.ts). */
  queued?: string;
  /**
   * Drawn for a linked PC (F7 E2): its name. The picture is made in memory and handed over (takeAway): it never enters
   * the gallery or its folder, and this pane shows only "Drawing for <that PC>".
   */
  forPc?: string;
  /**
   * Drawn from an image source (src/sources.ts): the same words, size and settings, with its seed, or with a new seed
   * when `newSeed` is set. A source whose settings are not known gives only its words and size, for a new picture.
   */
  fromSource?: ImageSource;
  newSeed?: boolean;
  /**
   * The width and height were asked for exactly (a linked PC, a project's picture): drawn at that size when the model
   * can (src/quality.ts askedDrawSize), not at the quality's smaller one, and said in words when it cannot.
   */
  exactSize?: boolean;
  /**
   * Reference pictures (full paths), the characters and locations named with @Name (src/server/cards.ts): given to a
   * model that takes them (its card's `refs`), as many as it takes; another model draws from the words alone.
   */
  refs?: string[];
  /**
   * Reference pictures sent by a linked PC with its picture (src/drawrefs.ts), as base64 PNG: that PC has the project, so
   * this one has no files to read. Used in place of `refs`, as many as the model takes; never kept with a picture here.
   */
  refData?: string[];
}

interface Job {
  id: string;
  state: 'queued' | 'starting' | 'drawing' | 'decoding' | 'finishing' | 'done' | 'failed' | 'cancelled';
  /** When "Turning it into pixels" began: its time left is counted down from here (the runner prints nothing while it decodes). */
  decodeAt?: number;
  opts: GenerateOptions;
  mode: Mode;
  modeWhy: string;
  target: Size;
  generated: Size;
  count: number;
  steps: number;
  step: number;
  image: number;
  perStep: number | null;
  startedAt: number;
  stepAt: number;
  etaSeconds: number | null;
  results: Picture[];
  error: string | null;
  note: string | null;
  /** Said when the size asked is more than the model draws (src/quality.ts shortSizeWords). */
  sizeNote?: string;
  /** The style its words came from (src/styles.ts), when one picked by hand was used (a final keeps its draft's). */
  style?: string;
  done: Promise<void>;
}

export interface ImagesDeps {
  root: string;
  /** Where picture models are downloaded (the home's models/). */
  models: string;
  /** The home's data/ (pictures are in data/images). */
  data: string;
  store: Store;
  runtimes: Runtimes;
  hardware: HardwareInfo;
  sampler: Sampler;
  /** The main chat runner (only whether it is connected is read). */
  chatPane: Pick<Pane, 'view'>;
  devicesFor: (engine: 'llama' | 'sd', asked: Asked) => Device[];
  /** The device the picture runner for `device` is held to (--backend), or null for its own pick. */
  sdDevice?: (device: Device) => Promise<string | null>;
  fit: (bytes: number, pane: 'chat' | 'image') => { level: 'ok' | 'tight' | 'no'; need: number; free: number; otherOn: boolean };
  /** This TOMLIN's version, written into each picture's image source. */
  version?: string;
  /** True while a clip is being made on this PC's graphics card (src/video.ts videoBusy): no picture model goes on it then. */
  clipOnCard?: () => boolean;
  /** Before a picture model loads: an early chat load still loading gives way to it (src/server/panes.ts, P1-1). */
  beforeLoad?: () => Promise<void>;
}

/** Said when a picture or a picture model on the card is asked for while a clip has the card (pictures audit VID-01). */
export const CLIP_HAS_CARD = 'This PC is busy making a clip on its graphics card, so no picture is drawn on the card now. Try again once the clip is done.';

const DEVICE_WORDS: Record<Device, string> = { cpu: 'CPU', vulkan: 'graphics chip', cuda: 'NVIDIA card', rocm: 'AMD card' };
/** The runner's words when a picture came to nothing (on a card: it ran out of memory part-way). */
const NO_RESULTS = /returned no results/i;
/** The runner's words when memory ran out. Not "memory" or "alloc" alone: the lines of every load say both. */
const OUT_OF_MEMORY = /out of memory|outofdevicememory|failed to allocate|alloc.*fail|bad_alloc|not enough memory/i;

/**
 * The line that says a picture on a card ran out of memory ('' when none does): the runner's message, or one of its
 * last lines. Anything else (3 Nov: SD 1.5 at High on a 5 GB card, sampled in 12 s) is no reason to draw it again in
 * RAM or on the CPU, which takes minutes.
 */
function ranOut(msg: string, tail: string): string {
  if (NO_RESULTS.test(msg) || OUT_OF_MEMORY.test(msg)) return msg;
  return tail.split('\n').find(l => OUT_OF_MEMORY.test(l)) ?? '';
}

/** Plain words for why the image runner stopped, from its last lines. */
function whyImage(tail: string): string {
  if (vcrtFault(tail)) return VCRT_HELP.replace('model runner', 'image runner');
  if (tail.includes(RUNNER_FILE_LINE)) return RUNNER_FILE_HELP.replace('model runner', 'image runner');
  const t = tail.toLowerCase();
  if (OUT_OF_MEMORY.test(t)) return 'The picture model did not fit in memory on this device. Drop the chat model (Drop in the top bar), close other programs, or choose CPU under the gear.';
  if (/device_lost|devicelost|vk::|vulkan.*error/.test(t)) return 'The graphics chip stopped responding while it ran the image model (Windows reset it). Choose CPU, or try again.';
  if (/unknown model|unsupported|get sd version failed|invalid/.test(t)) return 'The image runner could not read this model file. It may be damaged or a kind this runner does not know; download it again.';
  return 'The image runner stopped while loading the model. Try once more; if it fails again, choose CPU or another model. Its own words are under "What does this mean?".';
}

/** For a model bigger than the card: weights wait in RAM and move onto the card as each part runs. */
const OFFLOAD = ['--offload-to-cpu'];

export class Images {
  readonly pane = new Pane('image');
  readonly registry: Registry;
  readonly gallery: Gallery;
  recipe: ((id: string) => { mode?: Mode; boost: string; negative: string; drafts: number } | null) | null = null;
  askChat: ((system: string, message: string, maxTokens?: number) => Promise<string>) | null = null;
  /** Told when a picture is kept (added to the gallery): one kept in a project's chat is handed in to it (src/server/places.ts),
   * which says where it went or why not (null: its chat is in no project). */
  onKept: ((p: Picture, file: string | null) => Promise<unknown>) | null = null;
  private deps: ImagesDeps;
  private decoder: Decoder = 'fast';
  /** The sharpener's folder the picture runner was started with (--hires-upscalers-dir), or '' when it was not there. */
  private upscalerDir = '';
  private lastConnect: { id: string; asked: Asked; threads: number } | null = null;
  private jobs: Job[] = [];
  private current: Job | null = null;
  /** Ends what the current picture is asking the runner (Cancel). */
  private asking: AbortController | null = null;
  private used = 0;
  /** Restarts asked for and not yet done: one runs at a time, a new one waits for the one before (S5-02). */
  private restartsOpen = 0;
  private restartTurn: Promise<unknown> = Promise.resolve();
  /** True while a restart is asked for or running (restartsOpen above 0). */
  private restarting = false;
  /** Clips that have (or are making room on) the graphics card now: keepCardFor. */
  private clipsOnCard = 0;
  /** The card ran out of memory with this model: its weights wait in RAM from now on (until another model is loaded). */
  private forceOffload = false;
  /** The last picture failed inside the runner: the next one starts it again first, as a failed runner can fail every picture after (2 Nov). */
  private broken = false;

  constructor(deps: ImagesDeps) {
    this.deps = deps;
    this.registry = new Registry(join(deps.root, 'registry'), deps.models);
    this.gallery = new Gallery(join(deps.data, 'images'));
    this.pane.worker.onLine = line => this.onRunnerLine(line);
  }

  // ---- Models ----

  has(id: string): boolean {
    return this.registry.get(id)?.kind === 'image';
  }

  list() {
    return this.registry.models.filter(m => m.kind === 'image').map(m => ({
      id: m.id,
      name: m.name,
      about: m.about,
      licence: m.licence,
      nonCommercial: !!m.nonCommercial,
      bytes: this.registry.bytes(m),
      installed: this.registry.installed(m),
      missing: this.registry.missing(m),
      minRamGB: m.minRamGB,
      minVramGB: m.minVramGB,
      download: this.registry.download(m.id) ?? null,
      fit: this.deps.fit(this.memoryNeed(m), 'image'),
      hardwareFit: this.hardwareFit(m),
      modes: m.recommendedModes ?? [],
    }));
  }

  /** When the model in use is not made for `mode` and another picture model is (registry recommendedModes), that one:
   * the Images window says "Cartoon looks best with DreamShaper 8" (here or downloadable). Null when it is fine. */
  betterFor(mode: Mode, m: RegistryModel | undefined): { id: string; name: string; installed: boolean } | null {
    if (!m || mode === 'custom' || m.recommendedModes?.includes(mode)) return null;
    const best = this.registry.models.filter(x => x.kind === 'image' && x.recommendedModes?.includes(mode))
      .sort((a, b) => Number(this.registry.installed(b)) - Number(this.registry.installed(a)))[0];
    return best ? { id: best.id, name: best.name.replace(/\s*\(.*\)$/, ''), installed: this.registry.installed(best) } : null;
  }

  helpers() {
    return this.registry.models.filter(m => m.kind === 'helper').map(m => ({ id: m.id, name: m.name, about: m.about, licence: m.licence, bytes: this.registry.bytes(m), installed: this.registry.installed(m), download: this.registry.download(m.id) ?? null }));
  }

  /** RAM a model needs while loaded: its files, or the registry's figure when it is larger. */
  private memoryNeed(m: RegistryModel): number {
    return Math.max(this.registry.bytes(m), m.minRamGB * GB * 0.8);
  }

  /** The biggest graphics card (not a built-in chip), the one pictures are drawn on (src/devices.ts pickSdDevice). */
  private card() {
    return this.deps.hardware.gpus.filter(g => !g.integrated && g.total).sort((a, b) => b.total! - a.total!)[0];
  }

  /** True when the model, with what it works in, is known to be too big for the card's own memory, so its weights wait in RAM. */
  private overCard(m: RegistryModel): boolean {
    return pictureOffload(this.registry.bytes(m), this.card()?.total ?? null, m.native);
  }

  /** Whether this picture model fits on the card beside `held` bytes the chat models hold there now (true when no card is known). */
  cardRoom(id: string, held: number): boolean {
    const m = this.registry.get(id);
    const total = this.card()?.total ?? null;
    if (!m || total === null) return true;
    return pictureRoom({ cardTotal: total, heldByOthers: held, need: pictureCardNeed(this.registry.bytes(m), m.native ?? 512, total) });
  }

  /**
   * Why this PC's card is too small for the model to try it first (below its cpuBelowGB: a size it is known to run out
   * on part-way), or null: then the card is tried as usual, offloading to RAM when it is short.
   */
  private smallCard(m: RegistryModel): string | null {
    const card = this.card();
    if (!card?.total || !m.cpuBelowGB) return null;
    const gb = card.total / GB;
    return gb < m.cpuBelowGB ? `${m.name.replace(/\s*\(.*\)$/, '')} needs a graphics card with ${m.cpuBelowGB} GB or more; ${card.name ?? 'this card'} has ${gb.toFixed(1)} GB, so it draws on the CPU from the start (slower, but a card this small runs out part-way).` : null;
  }

  /** Will this model run on this PC at all? (The free-memory check at Connect is separate.) */
  private hardwareFit(m: RegistryModel): { level: 'ok' | 'slow' | 'no'; text: string } {
    const hw = this.deps.hardware;
    const ramGB = hw.ram / GB;
    const card = this.card();
    const vramGB = card?.total ? card.total / GB : 0;
    if (ramGB < m.minRamGB) return { level: 'no', text: `Needs ${m.minRamGB} GB of RAM; this PC has ${ramGB.toFixed(0)} GB.` };
    if (m.minVramGB >= 4 && vramGB < m.minVramGB) return { level: 'slow', text: `Made for a graphics card with ${m.minVramGB} GB or more; ${card ? `this one has ${vramGB.toFixed(1)} GB` : 'this PC has none'}, so it runs on the CPU and is very slow.` };
    if (card && this.overCard(m)) return { level: 'slow', text: `Too big for this ${vramGB.toFixed(1)} GB card while it draws: part of it waits in RAM and moves to the card as needed, so it is slower, and on a card this small it may not draw at all.` };
    return { level: 'ok', text: 'Fits this PC.' };
  }

  private files(m: RegistryModel) {
    const by = (role: string) => m.files.find(f => f.role === role);
    const path = (role: string) => {
      const f = by(role);
      return f ? this.registry.filePath(m, f) : null;
    };
    return { by, path };
  }

  private args(m: RegistryModel, port: number, threads: number, decoder: Decoder, device: Device = 'cpu', backend: string | null = null, host = '127.0.0.1'): string[] {
    const { path } = this.files(m);
    const args: string[] = [];
    // The card it runs on, when the runner sees more than one graphics chip (src/devices.ts pickSdDevice).
    if (backend) args.push('--backend', backend);
    if (path('model')) args.push('-m', path('model')!);
    if (path('diffusion')) args.push('--diffusion-model', path('diffusion')!);
    if (path('llm')) args.push('--llm', path('llm')!);
    // The text encoder's vision part, which reads the reference pictures (Qwen-Image-Edit with a GGUF text encoder).
    if (path('llm_vision')) args.push('--llm_vision', path('llm_vision')!);
    // FLUX.1's two text encoders (FLUX.2, Qwen-Image and Z-Image read the prompt with one LLM instead).
    if (path('clip_l')) args.push('--clip_l', path('clip_l')!);
    if (path('t5xxl')) args.push('--t5xxl', path('t5xxl')!);
    if (path('vae')) args.push('--vae', path('vae')!);
    if (decoder === 'fast' && path('taesd')) args.push('--taesd', path('taesd')!);
    if (device !== 'cpu' && (this.forceOffload || this.overCard(m))) args.push(...OFFLOAD);
    // The LoRA's own folder: a model lent by another folder or copy has its LoRA there, not in this copy's models.
    if (path('lora')) args.push('--lora-model-dir', dirname(path('lora')!));
    // The sharpener for High, when it is downloaded: the runner finds it in this folder, by its file name (2.0.65).
    const up = this.upscaler();
    this.upscalerDir = up ? dirname(up.path) : '';
    if (up) args.push('--hires-upscalers-dir', this.upscalerDir);
    // Every weight is read at Connect (not on the first picture), so the memory shown is what the model really holds.
    // The address is a private loopback one, new at each start (src/worker.ts pictureHost): sd-server takes no key.
    args.push('--eager-load', ...(m.args ?? []), '--listen-ip', host, '--listen-port', String(port), '-t', String(threads > 0 ? threads : pictureThreads()));
    return args;
  }

  async connect(id: string, asked: Asked, threads: number, devices?: Device[], note?: string): Promise<{ ok: true } | { error: string }> {
    const m = this.registry.get(id);
    if (!m || m.kind !== 'image') return { error: `There is no image model ${id}.` };
    // A clip has the card: nothing is loaded on it beside the clip (VID-01). The CPU is still free to draw on. A restart of
    // a picture already under way goes on (the clip waits for it: freeCard).
    if (this.cardTaken() && !this.restarting && (devices ? devices.some(d => d !== 'cpu') : asked !== 'cpu')) return { error: CLIP_HAS_CARD };
    if (!this.registry.installed(m)) return { error: `${m.name} is not downloaded yet. Download it under Models first.` };
    await this.deps.beforeLoad?.();
    const long = tooLongPath(m.files.map(f => this.registry.filePath(m, f)));
    if (long) return { error: `The picture runner cannot open ${m.name}: the path to its file is ${long.length} characters long, and it stops at 259. Keep the models in a folder with a shorter path.` };
    // A new runner is started: the last one's failure is not a reason to start this one again too (PC-04).
    this.broken = false;
    // Another model starts without the last one's lesson about the card.
    if (this.lastConnect?.id !== id) this.forceOffload = false;
    this.lastConnect = { id, asked, threads };
    await this.deps.store.saveSettings({ image: { model: id, asked, threads } });
    const s = await this.deps.store.settings();
    const decoder = this.decoder;
    // The CUDA picture runner's own list first: one that lists no card is skipped by devicesFor.
    if (!devices && asked !== 'cpu') await this.deps.sdDevice?.('cuda');
    // Auto with a card smaller than the model is known to run out on (its cpuBelowGB): straight to the CPU, said why. On a 4 GB card
    // RealVisXL sat 3 minutes at step 0 and then ran out of memory part-way (P4, 26 Nov), so trying the card first only
    // costs time. Asking for the card (gpu) still tries it.
    const small = this.smallCard(m);
    // The CPU only when its picture runner is here (devicesFor leaves out one that is not): otherwise Auto as usual.
    const cpuOnly = small && asked === 'auto' && !devices ? this.deps.devicesFor('sd', 'cpu') : [];
    const tried = devices ?? (cpuOnly.length ? cpuOnly : this.deps.devicesFor('sd', asked));
    const backends = new Map<Device, string | null>();
    for (const d of tried) backends.set(d, d === 'cpu' ? null : ((await this.deps.sdDevice?.(d)) ?? null));
    const req: ConnectRequest = {
      model: id,
      modelName: m.name,
      asked,
      threads,
      devices: tried,
      // A card in compute-only mode (TCC) that the CUDA picture runner cannot use either (a Tesla P100) is said too.
      note: note ?? (cpuOnly.length && small ? small : undefined) ?? ((asked !== 'cpu' ? [missingCardRunner('sd', this.deps.hardware.gpus, d => this.deps.runtimes.installed('sd', d)), tccNote(this.deps.hardware.gpus, tried.includes('cuda'), 'pictures')].filter(Boolean).join(' ') : '') || undefined),
      expectedSeconds: s.loadSeconds[`image:${id}`] ?? Math.round(this.registry.bytes(m) / (200 * 2 ** 20)) + 4,
      build: device => ({
        exe: this.deps.runtimes.exe('sd', device)!,
        args: (port, _key, host) => this.args(m, port, threads, decoder, device, backends.get(device) ?? null, host),
        ready: async (port, host) => (await fetch(`http://${host}:${port}/sdcpp/v1/capabilities`)).ok,
        device,
        timeoutSeconds: 900,
      }),
      why: whyImage,
    };
    void this.pane.connect(req);
    return { ok: true };
  }

  /** Starts the same model again (Cancel, or switching between the fast and the full decoder). */
  private restart(decoder: Decoder, stage: string, devices?: Device[], note?: string): Promise<boolean> {
    this.restartsOpen++;
    this.restarting = true;
    const p = this.restartTurn.then(() => this.restartNow(decoder, stage, devices, note)).finally(() => {
      this.restartsOpen--;
      this.restarting = this.restartsOpen > 0;
    });
    this.restartTurn = p.catch(() => undefined);
    return p;
  }

  private async restartNow(decoder: Decoder, stage: string, devices?: Device[], note?: string): Promise<boolean> {
    if (!this.lastConnect) return false;
    this.decoder = decoder;
    await this.pane.disconnect();
    const { id, asked, threads } = this.lastConnect;
    const r = await this.connect(id, asked, threads, devices, note);
    if ('error' in r) return false;
    this.pane.worker.view.stage = stage;
    while (this.pane.view.state === 'loading') await sleep(300);
    return this.pane.view.state === 'connected';
  }

  busy(): boolean {
    return !!this.current || this.jobs.length > 0;
  }

  /**
   * The picture model this pane holds now, for the memory watcher (src/picmemory.ts): loaded, loading or ending, and
   * through a restart (a decoder switch, Cancel, a broken runner, the out-of-memory fallback) the model it is started
   * again with, so a model streamed into memory is never let go in the gap between its end and its load (pictures audit PC-02).
   */
  /** Whether a clip has the graphics card now (keepCardFor, or one made here by any runner). */
  private cardTaken(): boolean {
    return this.clipsOnCard > 0 || !!this.deps.clipOnCard?.();
  }

  /**
   * Runs `make` (a clip on this PC's card) with the card kept for it: until it ends, no picture is drawn on the card and
   * no picture model is loaded there (each is refused as busy, so the queue tries it again later). Pictures that would
   * not fit beside it are done first (`freeCard`).
   */
  async keepCardFor<T>(make: () => Promise<T>): Promise<T> {
    this.clipsOnCard++;
    try {
      return await make();
    } finally {
      this.clipsOnCard--;
    }
  }

  /**
   * Before a clip on this PC (inside keepCardFor): a picture model on the graphics card is let go, once the pictures it
   * is drawing or has waiting are done (at most `waitMs`, or until `signal`: the clip's Stop). Gives back its name, or ''
   * when none was on the card. One still drawing after the wait is left alone (''), and the clip goes on beside it.
   */
  async freeCard(signal?: AbortSignal, o: { waitMs?: number; tickMs?: number } = {}): Promise<string> {
    const onCard = () => {
      const v = this.pane.view;
      return (v.state === 'connected' || v.state === 'loading' || this.restarting) && !!v.device && v.device !== 'cpu';
    };
    const until = Date.now() + (o.waitMs ?? 10 * 60_000);
    while (onCard() && (this.busy() || this.restarting || this.pane.view.state === 'loading') && !signal?.aborted && Date.now() < until) await sleep(o.tickMs ?? 1000);
    if (!onCard() || this.busy() || signal?.aborted) return '';
    const name = this.pane.view.modelName || this.pane.view.model || 'the picture model';
    await this.pane.disconnect();
    return name;
  }

  holding(): string | null {
    const v = this.pane.view;
    if (this.restarting) return this.lastConnect?.id ?? v.model ?? null;
    return v.state === 'connected' || v.state === 'loading' || v.state === 'unloading' ? v.model ?? null : null;
  }

  lastUsedAt(pane: string): number {
    return pane === 'image' ? this.used : 0;
  }

  // ---- Progress, from what sd-server prints ----

  private onRunnerLine(line: string): void {
    this.lineAt = Date.now();
    const job = this.current;
    // The runner's last lines can come after Cancel: they never put the picture back to drawing.
    if (!job || job.state === 'cancelled') return;
    // Finishing: High's sharpener runs in the same runner and prints its tiles as "| 100/121" lines, which are not
    // drawing steps (they read "step 121 of 5"): nothing it prints puts the picture back to drawing.
    if (job.state === 'finishing') return;
    const img = /generating image: (\d+)\/(\d+)/.exec(line);
    if (img) {
      job.image = Number(img[1]);
      job.step = 0;
      job.state = 'drawing';
      job.decodeAt = undefined;
    }
    const steps = [...line.matchAll(/\|\s*(\d+)\/(\d+) - ([\d.]+)(s\/it|it\/s)/g)].pop();
    if (steps && job.state !== 'decoding') {
      job.step = Number(steps[1]);
      const v = Number(steps[3]);
      job.perStep = steps[4] === 's/it' ? v : 1 / v;
      job.stepAt = Date.now();
      job.state = 'drawing';
    }
    if (/decoding \d+ latents|decode_first_stage/.test(line) && !/completed/.test(line)) {
      // When this decode began: a picture drawn again (run sets it back to drawing) decodes again from its whole estimate.
      if (job.state !== 'decoding' || job.decodeAt === undefined) job.decodeAt = Date.now();
      job.state = 'decoding';
    }
    void this.updateEta(job);
  }

  private timingKey(): string {
    return `${this.pane.view.model}|${this.pane.view.device}|${this.decoder}`;
  }

  private async updateEta(job: Job): Promise<void> {
    const t = (await this.deps.store.settings()).timings[this.timingKey()];
    const perStep = job.perStep ?? t?.perStep;
    if (!perStep) return void (job.etaSeconds = null);
    const decode = t?.decode ?? perStep;
    // All pictures are drawn first, then all are decoded.
    const stepsLeft = (job.count - Math.max(1, job.image)) * job.steps + Math.max(0, job.steps - job.step);
    // Decoding: the whole of it, counted down in jobView (etaLeft) since it began.
    const left = job.state === 'decoding' ? job.count * decode : stepsLeft * perStep + job.count * decode;
    // A decode timed at under half a second would round to 0, which reads "taking longer than usual" from its start.
    job.etaSeconds = job.state === 'decoding' ? Math.max(1, Math.round(left)) : Math.round(left);
  }

  /**
   * The note of picture `id` (drawn smaller, moved to the CPU …), for the PC it is drawn for: jobView blanks it for a
   * picture drawn for a linked PC (this PC's own pane never shows another PC's words), but that PC is told.
   */
  noteOf(id: string): string | null {
    const j = [this.current, ...this.jobs, this.lastJob].find(x => x?.id === id);
    return j ? [j.sizeNote, j.note].filter(Boolean).join(' ') || null : null;
  }

  jobView() {
    const j = this.current ?? this.jobs[0] ?? this.lastJob;
    if (!j) return null;
    // One for a linked PC shows only who it is for, never the words or the picture (F7 E2).
    const forPc = j.opts.forPc;
    return {
      id: j.id, state: j.state, mode: j.mode, modeWhy: j.modeWhy, target: j.target, generated: j.generated, count: j.count, steps: j.steps, step: j.step, image: j.image,
      perStep: j.perStep, etaSeconds: etaLeft(j.state, j.etaSeconds, j.decodeAt), elapsed: Math.round((Date.now() - j.startedAt) / 1000), results: j.results, error: j.error, note: [j.sizeNote, j.note].filter(Boolean).join(' ') || null,
      finalOf: j.opts.finalOf ?? null, queued: this.jobs.length, prompt: j.opts.prompt,
      chat: j.opts.chat ?? null,
      // The artist it is drawn as: a queued picture (no chat) shows as in progress only in that artist's chats.
      as: j.opts.as ?? null,
      ...(forPc ? { prompt: `Drawing for ${forPc}`, results: [], error: j.error ? `The picture for ${forPc} did not come out.` : null, note: null, forPc } : {}),
    };
  }

  private lastJob: Job | null = null;
  /** When the runner last printed a line (a step, a decode): a picture with none for stallMs is stuck. */
  private lineAt = 0;
  /**
   * How long a picture may go with no step and no line from the runner before it is stopped as stuck: far past the
   * slowest step and decode seen on a CPU (minutes), so only a runner that has hung meets it.
   */
  stallMs = 30 * 60_000;
  /** Pictures drawn for a linked PC, by job, held in memory only until drawForPc takes them (F7 E2). */
  private away = new Map<string, { png: Buffer; modelName: string; modelPrompt: string; mode: Mode; seconds: number; note: string; made: Made }>();

  /** The picture model's own file name (no folder), for the image source. */
  private modelFile(m: RegistryModel): string {
    const f = m.files.find(x => x.role === 'model' || x.role === 'diffusion') ?? m.files[0];
    return f ? this.registry.fileName(f) : '';
  }

  /** The picture drawn for a linked PC, handed over once and forgotten here. */
  takeAway(jobId: string) {
    const pic = this.away.get(jobId) ?? null;
    this.away.delete(jobId);
    return pic;
  }

  // ---- Making pictures ----

  /** Checks and queues a request; returns the job (its `done` settles when the pictures are saved or it fails). */
  async generate(opts: GenerateOptions): Promise<Job | { error: string; status: number }> {
    // A runner that died part way through the last picture is started again by the next one (broken), not refused until
    // Connect is pressed: every picture after one runner crash was refused (stress test MEDIA-S3, 5 Dec 2026).
    // One unloaded since (Unload, the idle unload, the lock: 'disconnected') is not loaded again by itself (pictures audit PC-04).
    if (this.pane.view.state !== 'connected' && !this.restarting && !(this.broken && this.lastConnect && this.pane.view.state !== 'disconnected')) return { error: 'The picture model is not loaded. Press Connect beside it (in an artist\'s chat) first; nothing loads by itself.', status: 409 };
    // Between the old runner ending and the new one asked for (just after a Cancel), the pane names no model for a moment.
    // A clip has the card: a picture model on it is not drawn with until the clip is done (VID-01).
    if (this.cardTaken() && this.pane.view.device && this.pane.view.device !== 'cpu') return { error: CLIP_HAS_CARD, status: 409 };
    const m = this.registry.get(this.pane.view.model ?? this.lastConnect?.id ?? '');
    if (!m) return { error: 'The picture model is loading again. Try again in a moment.', status: 409 };
    let base: Picture | undefined;
    if (opts.finalOf || opts.again) {
      base = await this.gallery.get((opts.finalOf ?? opts.again)!);
      // Deleted (its files are gone) or from the private chat (never served again): as good as not there.
      if (!base || base.removed || base.private) return { error: 'That picture is not in the gallery any more.', status: 404 };
      if (base.settingsUnknown) return { error: 'This picture was drawn on a linked PC running an older TOMLIN, so the settings it was drawn with (seed, steps, sampler) are not known and it cannot be drawn again the same. Use its prompt to draw a new one.', status: 409 };
    }
    const src = base ? undefined : opts.fromSource;
    if (src?.settings === 'known') base = pictureFrom(src, opts.newSeed ? randomInt(0, 2 ** 31 - 1) : src.seed);
    else if (src) {
      if (!opts.newSeed) return { error: 'The settings this picture was drawn with (seed, steps, sampler) are not known, so it cannot be drawn again the same. Draw it with a new seed.', status: 409 };
      opts = { ...opts, prompt: src.prompt, mode: src.mode, width: src.target.width, height: src.target.height };
    }
    // A final or a redraw stays in the draft's chat; a new picture goes into the chat its asker names (never the server's
    // open chat: that is whichever window opened one last).
    const chatId = base && !src ? base.chat : opts.chat;
    opts = { ...opts, chat: chatId || undefined };
    // A final or a redraw uses the reference pictures its draft was drawn with.
    if (base?.refs?.length && !opts.refs?.length) opts = { ...opts, refs: base.refs };
    const typed = (base?.prompt ?? opts.prompt ?? '').trim();
    if (!typed) return { error: 'Type a prompt first: what should the picture show?', status: 400 };
    const tooLong = promptWhy(typed);
    if (tooLong) return { error: tooLong, status: 400 };
    // A seed the runner cannot read is refused in words, never swapped for another (a final or a redraw keeps its draft's).
    const badSeed = base ? null : seedWhy(opts.seed);
    if (badSeed) return { error: badSeed, status: 400 };
    const verdict = checkMessage(typed, { recent: [] });
    if (!verdict.ok) return { error: REFUSAL[verdict.reason].replace('Change the subject and carry on.', 'Change the prompt.').replace('Make someone up instead and carry on.', 'Describe a made-up person instead.'), status: 422 };

    const recipe = !base && opts.as && this.recipe && !opts.plain ? this.recipe(opts.as) : null;
    const parsed = parseSize(typed);
    // Only a size, or only where it will be used: the model would be given no words at all.
    if (!base && !forModel(parsed.prompt)) return { error: 'Type a prompt first: what should the picture show? A size alone is not enough.', status: 400 };
    const asked = fieldSize(opts.width, opts.height);
    // "profile picture of …" with no size: a square portrait; two or more people: wide, so they fit (2.0.65).
    const target0 = base ? base.target : parsed.size ?? asked ?? (portraitAsk(parsed.prompt) ? PORTRAIT_SIZE : groupAsk(parsed.prompt) ? GROUP_SIZE : null);
    // A final or a redraw keeps its draft's size; a new picture is drawn at the quality asked for (Mid unless said).
    const quality: Quality = base ? 'mid' : cleanQuality(opts.quality);
    const look = base || recipe?.mode ? null : pickedStyle(opts.look);
    const { mode, why } = base ? { mode: base.mode, why: 'same as the draft' } : recipe?.mode ? { mode: recipe.mode, why: 'their way of working' } : look ? { mode: look.mode as Mode, why: 'chosen' } : opts.mode && MODES.includes(opts.mode as Mode) ? { mode: opts.mode as Mode, why: 'chosen' } : detectMode(parsed.prompt, target0);
    const preset = look ? presetOf(look) : PRESETS[mode];
    const defaults = m.defaults ?? { steps: 20, cfg: 7, sampler: 'euler_a', scheduler: '', negative: '' };
    const exact = !base && opts.exactSize === true && asked && target0 ? askedDrawSize(m, quality, target0) : null;
    const generated = base ? base.generated : exact ? exact.size : qualitySize(m, quality, target0);
    // High with the sharpener: drawn at the model's size, then enlarged; with no size asked for, to twice that.
    const upscale = !base && quality === 'high' && this.upscalerReady();
    const target = target0 ?? (upscale ? { width: generated.width * 2, height: generated.height * 2 } : generated);
    let modelPrompt = base ? base.modelPrompt : boosted(parsed.prompt, preset);
    if (!base && mode === 'icon' && m.transparent && m.transparentPrompt) modelPrompt = m.transparentPrompt.replace('{prompt}', boosted(parsed.prompt, { ...preset, boost: preset.boost.replace(', plain white background', '') }));
    if (recipe?.boost && !base) modelPrompt = `${modelPrompt.replace(/[\s,.]+$/, '')}, ${recipe.boost}`;
    const negative = base ? base.negative : joinNegative(negativeParts({ typed: opts.negative, recipe: recipe?.negative, mode: preset.negative, portrait: portraitAsk(parsed.prompt), model: defaults.negative }), opts.negativeOff, opts.negativeDrop);
    const final = !!opts.finalOf || opts.full === true;
    // A final keeps the draft's seed and steps (with few-step models, other steps would draw a different picture);
    // what changes is the decoder (full quality) and the file.
    const steps = base ? base.steps : clampInt(opts.steps, 1, 100) ?? defaults.steps;
    const count = final || base ? 1 : clampInt(opts.drafts, 1, 4) ?? draftCount(m, quality);
    const seed = base ? base.seed : isSeedAsked(opts.seed) ? opts.seed : randomInt(0, 2 ** 31 - 1);
    const job: Job = {
      id: randomBytes(6).toString('hex'), state: 'queued', opts: { ...opts, prompt: typed }, mode, modeWhy: why, target, generated, count, steps, step: 0, image: 0, perStep: null,
      startedAt: Date.now(), stepAt: 0, etaSeconds: null, results: [], error: null, note: null, done: Promise.resolve(),
      ...(look ? { style: look.id } : base?.style ? { style: base.style } : {}),
    };
    // A source made with another model: the same seed does not give the same picture, which is said.
    if (exact?.short) job.sizeNote = shortSizeWords(m.name.replace(/\s*\(.*\)$/, ''), generated, target0!);
    if (src && base && src.model && src.model !== m.id) job.note = `Drawn with ${m.name.replace(/\s*\(.*\)$/, '')}: it was made with ${src.modelName || src.model}, so it will not come out the same.`;
    const plan = {
      modelPrompt, negative, seed, steps, final,
      // The fast models' 1 ignores "leave out" words: 1.5 for Mid and High when there are some (src/quality.ts).
      cfg: base && !final ? base.cfg : typeof opts.cfg === 'number' && opts.cfg >= 0 && opts.cfg <= 30 ? opts.cfg : cfgFor(m, quality, negative),
      sampler: base && !final ? base.sampler : opts.sampler && /^[\w+]+$/.test(opts.sampler) ? opts.sampler : defaults.sampler,
      scheduler: base?.scheduler ?? defaults.scheduler,
      fit: (base?.fit ?? opts.fit ?? 'crop') as Fit,
      ico: !!opts.ico,
      draft: !final && quality === 'draft',
      upscale,
    };
    job.done = new Promise<void>(resolve => {
      this.jobs.push(job);
      void this.pump(job, plan, m).finally(resolve);
    });
    return job;
  }

  /** Runs queued jobs one at a time, in order. */
  private async pump(job: Job, plan: Plan, m: RegistryModel): Promise<void> {
    while (this.current || this.jobs[0] !== job) {
      if (job.state === 'cancelled') return;
      await sleep(250);
    }
    this.jobs.shift();
    if (job.state === 'cancelled') return;
    this.current = job;
    this.lastJob = job;
    this.asking = new AbortController();
    job.startedAt = Date.now();
    try {
      await this.run(job, plan, m, true);
    } catch (error) {
      // Not only the runner: loading the model again can fail (the settings cannot be saved). The picture says so.
      this.fail(job, `The picture could not be started: ${(error as Error).message}`);
    } finally {
      this.current = null;
      this.asking = null;
      this.used = Date.now();
    }
  }

  private async run(job: Job, plan: Plan, m: RegistryModel, mayFallBack: boolean): Promise<void> {
    // After each wait below: a Cancel during it stays a Cancel, whatever the wait brought back. (Moving to the CPU comes back here.)
    const cancelled = () => (job.state as string) === 'cancelled';
    if (cancelled()) return;
    const signal = this.asking?.signal;
    job.state = 'starting';
    this.used = Date.now();
    // Drafts use the fast decoder (TAESD), when the model has one; everything else the full one: Mid and High are
    // full quality (2.0.65; before, only a Full quality redraw was, and a 1024 Mid picture showed TAESD's faint grid).
    const wantDecoder: Decoder = (plan.draft && !plan.final) && m.files.some(f => f.role === 'taesd') ? 'fast' : 'full';
    if (wantDecoder !== this.decoder && m.files.some(f => f.role === 'taesd')) {
      job.note = wantDecoder === 'full' ? 'Switching to the full-quality decoder (the model reloads).' : 'Switching back to the fast decoder for drafts (the model reloads).';
      if (!(await this.restart(wantDecoder, wantDecoder === 'full' ? 'Loading the full-quality decoder' : 'Loading the fast decoder'))) return this.fail(job, 'The image model did not load again after switching decoders. Press Connect to try again.');
      this.broken = false;
    }
    if (this.broken) {
      this.broken = false;
      job.note = 'Starting the image runner again first: the last picture failed in it.';
      if (!(await this.restart(this.decoder, 'Starting the image runner again'))) return this.fail(job, 'The image model did not load again after the last picture failed. Press Connect to try again.');
    }
    // A Cancel just before this loads the model again: this picture waits for it (up to 15 minutes) instead of failing.
    for (const t0 = Date.now(); (this.restarting || this.pane.view.state === 'loading') && !cancelled() && Date.now() - t0 < 15 * 60_000;) await sleep(300);
    if (cancelled()) return;
    const base = this.pane.worker.base;
    if (!base || this.pane.view.state !== 'connected') return this.fail(job, 'The picture model was unloaded before the picture started.');
    const device = this.pane.view.device!;
    // The runner drawing it: a look at it that fails while this one still runs (a dropped connection) is tried again.
    const runnerPid = this.pane.worker.pid;
    let missed = 0;
    // On the CPU while this PC has a card it could use: said, as it is far slower and High loses its sharpener (2 Nov,
    // a node's card was full of chat models and five pictures went to the CPU with no word).
    const card = this.card();
    if (device === 'cpu' && this.pane.view.asked !== 'cpu' && card && !job.note) {
      job.note = `Drawn on the CPU, not the ${card.name}: the model could not load on the card (often other models fill it), so it is slower${job.opts.quality === 'high' ? ', and High is drawn without the sharpener' : ''}.`;
    }
    const loras = m.files.filter(f => f.role === 'lora').map(f => ({ path: this.registry.fileName(f), multiplier: 1 }));
    const refImages = job.opts.refData?.length ? await refPicturesOf(job.opts.refData, m.refs ?? 0) : await refPictures(job.opts.refs, m.refs ?? 0);
    const body = {
      prompt: plan.modelPrompt, negative_prompt: plan.negative, width: job.generated.width, height: job.generated.height, seed: plan.seed, batch_count: job.count,
      sample_params: { sample_method: plan.sampler, sample_steps: plan.steps, ...(plan.scheduler ? { scheduler: plan.scheduler } : {}), guidance: { txt_cfg: plan.cfg } },
      lora: loras, output_format: 'png', embed_image_metadata: false,
      ...(refImages.length ? { ref_images: refImages } : {}),
    };
    const t0 = Date.now();
    let sdJob: string;
    try {
      const r = await fetch(`${base}/sdcpp/v1/img_gen`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
      const j = await r.json() as { id?: string; error?: { message?: string } | string };
      if (!r.ok || !j.id) return this.fail(job, `The image runner refused the request: ${typeof j.error === 'string' ? j.error : j.error?.message ?? r.status}.`);
      sdJob = j.id;
    } catch (error) {
      return this.fail(job, `The image runner did not answer: ${(error as Error).message}.`);
    }
    if (cancelled()) return;
    job.state = 'drawing';
    // Drawn again (the card ran out of memory while decoding): the next decode is timed from its own start.
    job.decodeAt = undefined;
    job.image = 1;
    // Cancel (and the progress lines) change the state while this loop waits: read as it is at each look.
    const stateNow = (): string => job.state;
    let result: { images: Array<{ b64_json: string }> } | null = null;
    let decodeStart = 0;
    for (;;) {
      await sleep(400);
      if (stateNow() === 'cancelled') return;
      if (stateNow() === 'decoding' && !decodeStart) decodeStart = Date.now();
      // No step and no line from the runner for this long: it is stuck, and only Cancel would end it otherwise.
      if (Date.now() - Math.max(t0, this.lineAt) > this.stallMs) {
        this.broken = true;
        return this.fail(job, `The image runner gave no sign of drawing for ${waitWords(this.stallMs)} (no step, no line), so the picture was stopped. The runner is started again for the next picture.`);
      }
      let st: { status: string; result?: { images: Array<{ b64_json: string }> }; error?: { message?: string } };
      // An answer that is not the job's state (an HTML page, broken JSON): said as that, never as the runner stopping.
      let odd = '';
      try {
        const r = await fetch(`${this.pane.worker.base ?? base}/sdcpp/v1/jobs/${sdJob}`, { signal });
        const text = await r.text();
        try {
          st = JSON.parse(text);
        } catch (e) {
          odd = text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || `an empty answer, ${r.status}`;
          throw e;
        }
      } catch {
        if (stateNow() === 'cancelled') return;
        if (runnerPid && this.pane.worker.pid === runnerPid && ++missed < 5) continue;
        if (odd) {
          this.broken = true;
          return this.fail(job, `The image runner answered with something that is not the picture's progress ("${odd}"), so the picture was stopped. Draw it again.`);
        }
        // The runner went away (it ran out of memory, or Cancel restarted it).
        const tail = this.pane.worker.tail();
        const oom = device !== 'cpu' ? ranOut('', tail) : '';
        if (mayFallBack && this.pane.view.asked === 'auto' && oom) return this.fallBack(job, plan, m, oom);
        // The next picture starts the runner again (MEDIA-S3).
        this.broken = true;
        return this.fail(job, `The image runner stopped while drawing. ${whyImage(tail)}`);
      }
      missed = 0;
      if (stateNow() === 'cancelled') return;
      // No status: the runner answering now does not know this job (it was started again), so it will never finish.
      if (typeof st?.status !== 'string') return this.fail(job, 'The image runner was started again while it drew, and no longer knows this picture. Draw it again.');
      if (st.status === 'completed') {
        result = st.result ?? null;
        break;
      }
      if (st.status === 'failed' || st.status === 'cancelled') {
        const msg = st.error?.message ?? 'no reason given';
        // "generate_image returned no results" on a card: what the runner says when the card runs out of memory part-way
        // (2 Nov: a 3.1 GB SDXL model on a 4 GB card, every time), with no word of memory in it.
        const oom = device !== 'cpu' ? ranOut(msg, this.pane.worker.tail()) : '';
        const card = !!oom;
        if (mayFallBack && this.pane.view.asked === 'auto' && card) return this.fallBack(job, plan, m, oom);
        this.broken = true;
        return this.fail(job, `The picture failed in the image runner: ${msg}.${card ? ' Most likely the graphics card ran out of memory: choose CPU for pictures, or a smaller model.' : ''}`);
      }
    }
    const seconds = (Date.now() - t0) / 1000;
    // Remember the speed for next time's estimate.
    if (job.perStep) {
      const decode = decodeStart ? (Date.now() - decodeStart) / 1000 / job.count : job.perStep;
      // A speed note that cannot be saved is not worth losing the picture over.
      await this.deps.store.saveSettings({ timings: { [this.timingKey()]: { perStep: job.perStep, decode } } }).catch(notSaved('images', 'the picture speed note'));
    }
    if (cancelled()) return;
    if (!result?.images?.length) return this.fail(job, 'The image runner finished but sent no picture back.');
    drawings.drawn?.(this.pane.view.model ?? '');
    job.state = 'finishing';
    try {
      for (let i = 0; i < result.images.length; i++) {
        const drawn = Buffer.from(result.images[i].b64_json ?? '', 'base64');
        // What cannot be read as a picture is a failed picture, never an empty or broken file in the gallery.
        if (!(await isPicture(drawn))) throw new Error('the image runner sent back something that is not a picture.');
        const png = plan.upscale ? await this.sharpen(job, drawn, signal) : drawn;
        if (cancelled()) return;
        if (job.opts.forPc) {
          // For a linked PC: shaped in memory, never saved here (F7 E2). drawForPc takes it at once.
          const shaped = await this.shape(job, plan, png);
          this.away.set(job.id, { png: shaped.data, modelName: m.name, modelPrompt: plan.modelPrompt, mode: job.mode, seconds: Math.round((seconds / result.images.length) * 10) / 10, note: [job.sizeNote, job.note].filter(Boolean).join(' '),
            made: { seed: plan.seed + i, steps: plan.steps, cfg: plan.cfg, sampler: plan.sampler, scheduler: plan.scheduler, negative: plan.negative, generated: job.generated, target: job.target, fit: shaped.fit, draft: plan.draft, model: m.id, modelFile: this.modelFile(m), licence: m.licence ?? '', tomlin: this.deps.version ?? '' } });
          continue;
        }
        job.results.push(await this.finish(job, plan, m, png, plan.seed + i, seconds / result.images.length, device));
      }
    } catch (error) {
      return this.fail(job, `The picture was drawn but could not be finished: ${(error as Error).message}`);
    }
    if (cancelled()) return;
    job.state = 'done';
    job.etaSeconds = 0;
    // Blog finals get alt text from the chat model when it is connected (nothing loads for it).
    if (plan.final && job.mode === 'blog' && this.deps.chatPane.view.state === 'connected' && this.askChat) {
      for (const p of job.results) await this.altText(p.id).catch(() => undefined);
    }
  }

  /** The sharpener (a helper model) when it is downloaded: its file's path and the name the runner knows it by. */
  private upscaler(): { path: string; name: string } | null {
    const h = this.registry.get(UPSCALER);
    const f = h?.files.find(x => x.role === 'upscaler');
    if (!h || !f || !this.registry.installed(h)) return null;
    const path = this.registry.filePath(h, f);
    return { path, name: this.registry.fileName(f).replace(/.[^.]+$/, '') };
  }

  /**
   * High can be sharpened: the sharpener is here, the runner was started knowing its folder, and it runs on a graphics
   * card. On a CPU it is far too slow to use (measured 28 Oct: a 768 picture on a 4-core CPU had no answer after 30
   * minutes), so High there draws at the model's largest size without it.
   */
  private upscalerReady(): boolean {
    const up = this.upscaler();
    return !!up && this.upscalerDir === dirname(up.path) && (this.pane.view.device ?? 'cpu') !== 'cpu';
  }

  /**
   * One picture enlarged by the sharpener (the runner's own upscale request, 4×); shape() then fits it to the size
   * wanted. A sharpener that fails leaves the picture as drawn, and says so.
   */
  private async sharpen(job: Job, png: Buffer, signal?: AbortSignal): Promise<Buffer> {
    const up = this.upscaler();
    const base = this.pane.worker.base;
    if (!up || !base) return png;
    try {
      // The runner answers when the picture is enlarged: on a CPU that is several minutes, past fetch's own 5-minute
      // wait for an answer (measured: a 768 picture on a 4-core CPU), so a plain HTTP request with a 30-minute limit.
      const r = await postLong(`${base}/sdcpp/v1/upscale`, JSON.stringify({ image: png.toString('base64'), upscaler: up.name, repeats: 1, output_format: 'png' }), 30 * 60_000, signal);
      const j = JSON.parse(r.text) as { images?: Array<{ b64_json?: string }>; error?: { message?: string } | string };
      const out = j.images?.[0]?.b64_json;
      if (r.status !== 200 || !out) throw new Error(typeof j.error === 'string' ? j.error : j.error?.message ?? `answer ${r.status}`);
      return Buffer.from(out, 'base64');
    } catch (e) {
      if (!signal?.aborted) job.note = `Drawn at High, but the sharpener did not run (${(e as Error).message}), so the picture was enlarged plainly.`;
      return png;
    }
  }

  private async fallBack(job: Job, plan: Plan, m: RegistryModel, why: string): Promise<void> {
    const device = this.pane.view.device ?? 'vulkan';
    const first = why.split('\n')[0].slice(0, 120);
    job.state = 'starting';
    job.step = 0;
    job.perStep = null;
    // First the same card with the weights waiting in RAM, when they were not already: slower, but still on the card.
    if (device !== 'cpu' && !this.forceOffload && !this.overCard(m)) {
      this.forceOffload = true;
      job.note = `The ${DEVICE_WORDS[device]} ran out of memory (${first}), so TOMLIN keeps part of the model in RAM and is drawing again on the card. It is slower.`;
      if (await this.restart(this.decoder, 'Keeping part of the model in RAM', [device], job.note)) return this.run(job, plan, m, true);
    }
    job.note = `The ${DEVICE_WORDS[device]} ran out of memory (${first}), so TOMLIN moved the image model to the CPU and is drawing again there.`;
    if (!(await this.restart(this.decoder, 'Moving to the CPU', ['cpu'], job.note))) return this.fail(job, 'The image model did not load on the CPU either. Close other programs and press Connect again.');
    return this.run(job, plan, m, false);
  }

  private fail(job: Job, error: string): void {
    if (job.state === 'cancelled') return;
    job.state = 'failed';
    job.error = error;
  }

  /** Resize and cut the background, in memory: the picture as it will be shown, and how it was fitted. */
  private async shape(job: Job, plan: Plan, png: Buffer): Promise<{ out: Buffer; data: Buffer; transparent: boolean; fit: Fit; format: 'png' | 'webp' }> {
    const preset = PRESETS[job.mode];
    let out = png;
    let transparent = false;
    if (preset.removeBackground) {
      if (!(await hasTransparency(png))) {
        const helper = this.registry.get('rembg-u2netp');
        if (!helper || !this.registry.installed(helper)) throw new Error('the background remover is not downloaded (Models, Background remover).');
        const { mask, size } = await subjectMask(this.registry.filePath(helper, helper.files[0]), png);
        out = await withAlpha(png, mask, size);
      }
      out = await centreIcon(out);
      transparent = true;
    }
    const fit = transparent ? 'pad' : plan.fit;
    if (out.length && (job.target.width !== job.generated.width || job.target.height !== job.generated.height || transparent)) out = await fitTo(out, job.target, fit);
    const format = plan.final && preset.format === 'webp' ? 'webp' : 'png';
    let data = out;
    if (format === 'webp') data = (await webp(out)).data;
    return { out, data, transparent, fit, format };
  }

  /** Resize, cut the background, save, and write the gallery line. */
  private async finish(job: Job, plan: Plan, m: RegistryModel, png: Buffer, seed: number, seconds: number, device: Device): Promise<Picture> {
    const name = slug(job.opts.prompt.replace(/\d{2,4}\s*(px|pixels?)?\s*(x|×|by|\*)\s*\d{2,4}\s*(px|pixels?)?/gi, ''));
    const id = randomBytes(6).toString('hex');
    // Shaped in memory first, and every file saved here deleted again when a later step fails: a picture that cannot
    // be finished leaves no stray file in the gallery's folder.
    const { out, data, transparent, fit, format } = await this.shape(job, plan, png);
    const set = plan.ico && transparent ? await iconSet(out) : null;
    const saved: string[] = [];
    const keep = async (file: string, bytes: Buffer) => {
      const rel = await this.gallery.save(file, bytes);
      saved.push(rel);
      return rel;
    };
    let original: string, output: string;
    let icoFiles: string[] | undefined;
    try {
      original = await keep(`${name}-${seed}-original.png`, png);
      output = await keep(`${name}-${sizeText(job.target).replace('×', 'x')}${plan.draft ? `-draft-${seed}` : ''}.${format}`, data);
      if (set) {
        icoFiles = [];
        for (const p of set.pngs) icoFiles.push(await keep(`${name}-${p.size}.png`, p.data));
        icoFiles.push(await keep(`${name}.ico`, set.ico));
      }
    } catch (error) {
      for (const rel of saved) await rm(join(this.gallery.dir, rel), { force: true }).catch(() => undefined);
      throw error;
    }
    const picture: Picture = {
      id, at: new Date().toISOString(), prompt: job.opts.prompt, modelPrompt: plan.modelPrompt, negative: plan.negative, mode: job.mode, model: m.id, modelName: m.name,
      seed, steps: plan.steps, cfg: plan.cfg, sampler: plan.sampler, scheduler: plan.scheduler, generated: job.generated, target: job.target, fit, device, seconds: Math.round(seconds * 10) / 10,
      draft: plan.draft, finalOf: job.opts.finalOf, original, output, format, bytes: data.length, icoFiles, transparent,
      // Every new picture waits as a draft until the person adds it to the gallery.
      kept: false,
      ...(job.opts.chat ? { chat: job.opts.chat } : {}),
      ...(job.opts.queued ? { queued: job.opts.queued } : {}),
      ...(job.style ? { style: job.style } : {}),
      // Kept only when this model took them (src/images.ts refPictures).
      ...(job.opts.refs?.length && m.refs ? { refs: job.opts.refs.slice(0, m.refs) } : {}),
    };
    await this.gallery.add(picture).catch(async (error: unknown) => {
      for (const rel of saved) await rm(join(this.gallery.dir, rel), { force: true }).catch(() => undefined);
      throw error;
    });
    await this.gallery.saveSource(picture, { modelFile: this.modelFile(m), licence: m.licence ?? '', tomlin: this.deps.version ?? '' });
    return picture;
  }

  /**
   * A picture a paired PC drew for this one: saved in the gallery like one drawn here, as a draft in its chat, with the
   * seed, steps and the rest that PC drew it with (`made`). An older TOMLIN there sends none: the settings are then
   * marked not known, never saved as noughts that look like settings.
   */
  async receive(o: { png: Buffer; prompt: string; modelPrompt: string; mode: string; modelName: string; pc: string; seconds: number; chat?: string; made?: Made | null; queued?: string }): Promise<Picture> {
    const { width = 512, height = 512 } = await sharp(o.png).metadata();
    const size = { width, height };
    const made = o.made ?? null;
    // Saved as this PC saves the same mode (F9: a Photo sheet came back PNG from a linked PC, WebP from this one): the
    // PNG kept as the original, the shown picture in the mode's own format.
    const mode = (MODES as string[]).includes(o.mode) ? (o.mode as Mode) : null;
    const format: 'png' | 'webp' = mode && PRESETS[mode]?.format === 'webp' ? 'webp' : 'png';
    const name = `${slug(o.prompt)}-${width}x${height}`;
    const original = format === 'webp' ? await this.gallery.save(`${name}-original.png`, o.png) : '';
    const data = format === 'webp' ? (await webp(o.png)).data : o.png;
    const output = await this.gallery.save(`${name}.${format}`, data);
    const picture: Picture = {
      id: randomBytes(6).toString('hex'), at: new Date().toISOString(), prompt: o.prompt, modelPrompt: o.modelPrompt, negative: made?.negative ?? '',
      mode: (MODES as string[]).includes(o.mode) ? (o.mode as Mode) : 'custom', model: 'remote', modelName: `${o.modelName || 'a picture model'} on ${o.pc}`,
      seed: made?.seed ?? 0, steps: made?.steps ?? 0, cfg: made?.cfg ?? 0, sampler: made?.sampler ?? '', ...(made ? { scheduler: made.scheduler } : { settingsUnknown: true }),
      generated: made?.generated ?? size, target: size, fit: made?.fit ?? 'crop', device: `on ${o.pc}`, seconds: Math.round(o.seconds * 10) / 10,
      draft: false, original: original || output, output, format, bytes: data.length, kept: false,
      ...(o.chat ? { chat: o.chat } : {}),
      ...(o.queued ? { queued: o.queued } : {}),
    };
    // Not listed, so not kept: files nothing lists could never be seen or deleted.
    await this.gallery.add(picture).catch(async (error: unknown) => {
      for (const rel of [original, output].filter(Boolean)) await rm(join(this.gallery.dir, rel), { force: true }).catch(() => undefined);
      throw error;
    });
    await this.gallery.saveSource(picture, { model: made?.model ?? '', modelFile: made?.modelFile ?? '', licence: made?.licence ?? '', tomlin: made?.tomlin ?? '' });
    return picture;
  }

  /** Stops the current picture. The runner cannot stop part-way, so it is ended and the model loaded again. */
  /**
   * Cancels every picture (the model is being unloaded), or only the one with `id` (the Cancel button, a chat, the
   * queue or another PC that stopped asking).
   * `restart: false` (an unload): the model is not loaded again after it, since it is being unloaded anyway.
   */
  /** Whether picture `id` waits in this PC's queue (not yet drawing). */
  isQueued(id: string): boolean {
    return this.jobs.some(j => j.id === id);
  }

  async cancel(id?: string, o: { restart?: boolean } = {}): Promise<{ restarted: boolean }> {
    if (id !== undefined) {
      const queued = this.jobs.find(j => j.id === id);
      if (queued) {
        queued.state = 'cancelled';
        this.jobs = this.jobs.filter(j => j !== queued);
        return { restarted: false };
      }
      if (this.current?.id !== id) return { restarted: false };
    } else {
      for (const j of this.jobs) j.state = 'cancelled';
      this.jobs = [];
    }
    const job = this.current;
    if (!job) return { restarted: false };
    job.state = 'cancelled';
    job.error = null;
    // A request the runner is holding ends now: the app is free at once, even if the runner never answers.
    this.asking?.abort();
    if (o.restart === false) {
      job.note = 'Cancelled: the picture model was unloaded.';
      return { restarted: false };
    }
    job.note = 'Cancelled. The image runner cannot stop part-way, so it was ended and the model loaded again.';
    if (this.pane.view.state === 'connected') void this.restart(this.decoder, 'Loading again after Cancel').catch(e => console.error(`The image model did not load again after Cancel: ${(e as Error).message}`));
    return { restarted: true };
  }

  // ---- Help from the chat model ----

  private needChat(): string | null {
    if (this.deps.chatPane.view.state !== 'connected' || !this.askChat) return 'This needs a chat model, and none is loaded (nothing loads by itself). Press Connect in the host\'s chat, then try again.';
    return null;
  }

  async enhance(prompt: string): Promise<string> {
    const system = 'You rewrite short picture requests into one detailed prompt for an image model. Keep the subject and any style the person asked for; add setting, lighting, composition and detail. Leave out sizes and pixel counts. Answer with the prompt only: one line, under 60 words, no quotes, no preface.';
    return clean(await this.askChat!(system, prompt, 160));
  }

  /** Alt text for a picture, written from its prompt (the chat model cannot see pictures). */
  async altText(id: string): Promise<Picture | undefined> {
    const p = await this.gallery.get(id);
    if (!p) return undefined;
    const system = 'Write alt text for a picture on a web page, from the description it was made from. One plain sentence, under 125 characters, describing what is shown. No "image of" or "picture of". Answer with the alt text only.';
    const alt = clean(await this.askChat!(system, p.prompt.replace(/\d{2,4}\s*(px)?\s*(x|×|by)\s*\d{2,4}\s*(px)?/gi, '').replace(/\bfor a blog( post)?\b/gi, ''), 80));
    return this.gallery.update(id, { altText: alt, altFrom: 'the prompt (the chat model cannot see pictures)' });
  }

  /** A picture prompt from a chat answer ("what's for dinner?" -> "chicken adobo ..."). */
  async promptFromChat(question: string, answer: string): Promise<string> {
    const system = 'From this chat exchange, write one prompt for an image model that shows the thing being talked about (a dish, a place, an object or a scene) as a photo. One line, under 40 words, no people\'s names, no quotes, no preface.';
    return clean(await this.askChat!(system, `They asked: ${question.slice(0, 500)}\nThe answer: ${answer.slice(0, 1500)}`, 120));
  }

  // ---- Routes ----

  /** GET routes by exact path. src/server.ts joins them with every other area's, and a path two areas answer stops the start. */
  readonly getRoutes: Record<string, (a: ImageAsk) => Promise<unknown>> = {
    '/api/images/job': async ({ res }) => void (send(res, 200, this.jobView())),
    '/api/images/gallery': async ({ res, url }) => {
      const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);
      const shelf = (['gallery', 'drafts', 'all'] as const).find(x => x === url.searchParams.get('shelf')) ?? 'all';
      const q = (url.searchParams.get('q') ?? '').slice(0, 200);
      // ?chat=<id>: only that chat's pictures; no chat given: every picture.
      const chat = url.searchParams.get('chat');
      const list = await this.gallery.list(offset, Math.min(200, Number(url.searchParams.get('limit')) || 60), shelf as Shelf, q, chat === null ? undefined : chat.slice(0, 40));
      // Under 2 GB free where pictures are kept: a quiet line in the pane, no limit (src/lowdisk.ts pictureRoomLine).
      return void (send(res, 200, { ...list, lowDisk: pictureRoomLine(await freeOn(this.gallery.dir), driveOf(this.gallery.dir)) }));
    },
    '/api/downloads': async ({ res }) => void (send(res, 200, { image: this.list(), helpers: this.helpers() })),
    '/api/images/plan': async ({ res, url }) => {
      // What a prompt will do, for the hint under the prompt box (no model needed).
      const parsed = parseSize(url.searchParams.get('prompt') ?? '');
      const target = parsed.size ?? fieldSize(url.searchParams.get('width'), url.searchParams.get('height')) ?? (portraitAsk(parsed.prompt) ? PORTRAIT_SIZE : groupAsk(parsed.prompt) ? GROUP_SIZE : null);
      // Connected: the model in use; otherwise the one chosen in the list.
      const m = this.registry.get((this.pane.view.state === 'connected' ? this.pane.view.model : url.searchParams.get('model') || this.pane.view.model) ?? '');
      const chosen = url.searchParams.get('mode');
      // Drawn as an artist: their recipe's style wins, and their own "leave out" words are added (as in generate).
      const as = url.searchParams.get('as') ?? '';
      const recipe = /^[a-z0-9-]{1,40}$/.test(as) && this.recipe ? this.recipe(as) : null;
      const look = recipe?.mode ? null : pickedStyle(url.searchParams.get('style'));
      const { mode, why } = recipe?.mode ? { mode: recipe.mode, why: 'their way of working' } : look ? { mode: look.mode as Mode, why: 'chosen' } : MODES.includes(chosen as Mode) ? { mode: chosen as Mode, why: 'chosen' } : detectMode(parsed.prompt, target);
      // Each quality's size and how many pictures it draws, for the Draft / Mid / High buttons (2.0.65).
      const quality = cleanQuality(url.searchParams.get('quality'));
      const model = m ?? { native: 512 };
      // High with the sharpener ready: drawn at the model's size, saved at twice it (or the size asked for).
      const sharp2 = this.upscalerReady();
      const qualities = Object.fromEntries(QUALITIES.map(q => {
        const g = qualitySize(model, q, target);
        return [q, { generated: g, count: draftCount(model, q), output: q === 'high' && sharp2 ? target ?? { width: g.width * 2, height: g.height * 2 } : null }];
      }));
      // The words left out without being typed, by where they come from, for the Leave out chips.
      // A style picked leaves out its own words, as when drawing.
      const preset = look ? presetOf(look) : PRESETS[mode];
      const negative = negativeParts({ recipe: recipe?.negative, mode: preset.negative, portrait: portraitAsk(parsed.prompt), model: m?.defaults?.negative }).filter(x => x.source !== 'typed');
      return void (send(res, 200, { size: parsed.size, prompt: parsed.prompt, target, generated: qualitySize(model, quality, target), quality, qualities, mode, why, ...(look ? { style: look.id, styleName: look.name } : {}), drafts: draftCount(model, quality), portrait: portraitAsk(parsed.prompt), group: !parsed.size && groupAsk(parsed.prompt), better: this.betterFor(mode, m), negative }));
    },
  };

  async get(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    const p = url.pathname;
    const route = Object.hasOwn(this.getRoutes, p) ? this.getRoutes[p] : undefined;
    if (route) return await route({ req, res, url, b: {} }), true;
    const file = /^\/api\/images\/file\/(.+)$/.exec(p);
    if (file) {
      // A broken %-escape names no file: not found.
      let rel: string;
      try {
        rel = decodeURIComponent(file[1]);
      } catch {
        return send(res, 404, { error: 'Not found.' }), true;
      }
      const full = await this.gallery.file(rel);
      if (!full) return send(res, 404, { error: 'Not found.' }), true;
      const type = { '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon' }[extname(rel).toLowerCase()] ?? 'application/octet-stream';
      const headers: Record<string, string> = { 'content-type': type, 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' };
      if (url.searchParams.has('download')) headers['content-disposition'] = `attachment; filename="${rel.split('/').pop()}"`;
      // Read before the head is written: a listed picture whose file has gone (or is empty) is "not found", not an
      // empty page under a 200 (stress test MEDIA-S20, 5 Dec 2026).
      const data = await readFile(full).catch(() => null);
      if (!data?.length) return send(res, 404, { error: 'That picture is no longer on the disk.' }), true;
      res.writeHead(200, headers);
      res.end(data);
      return true;
    }
    return false;
  }

  /** POST routes by exact path, joined the same way. Cancel is src/server/pictures.ts's (it also stops a picture drawn on another PC), which calls cancel(). */
  readonly postRoutes: Record<string, (a: ImageAsk) => Promise<unknown>> = {
    '/api/images/finalise': async ({ res, url, b }) => {
      const id = String(b.id ?? '');
      const r = await this.generate({ prompt: '', source: 'page', ...(url.pathname.endsWith('finalise') ? { finalOf: id } : { again: id }), ico: b.ico === true });
      if (!('id' in r)) return void (send(res, r.status, { error: r.error }));
      return void (send(res, 202, { id: r.id, job: this.jobView() }));
    },
    '/api/images/again': (a: ImageAsk) => this.postRoutes['/api/images/finalise'](a),
    '/api/images/keep': async ({ res, b }) => {
      const r = await this.gallery.keep(String(b.id ?? ''), b.kept !== false);
      if (!r) return void (send(res, 404, { error: 'That picture is not in the gallery any more.' }));
      // Where the hand-in went is said under the picture; a fault in it never stops the keep. Every keep asks: a picture
      // kept again after its copy was taken away is copied once more, one whose copy is there is not (handInPicture).
      const saved = b.kept !== false && this.onKept ? await this.onKept(r.picture, await this.gallery.file(r.picture.output)).catch((e: Error) => ({ error: e.message })) : null;
      const picture = (await this.gallery.get(r.picture.id)) ?? r.picture;
      return void (send(res, 200, saved ? { ...picture, saved } : picture));
    },
    '/api/images/delete': async ({ res, b }) => {
      // {ids}: the pictures picked; or {chat, which: 'recent' | 'all'}: a chat's pictures from today, or all of them.
      // Deleted for good (files and entry).
      const live = (await this.gallery.all()).filter(p => !p.removed && !p.private);
      let pick: typeof live = [];
      if (Array.isArray(b.ids)) {
        const want = new Set(b.ids.filter((x): x is string => typeof x === 'string').slice(0, 500));
        pick = live.filter(p => want.has(p.id));
      } else if (b.chat === '' && (b.which === 'recent' || b.which === 'all')) {
        // No chat open: never every kept picture that is in no chat (PIC29-18).
        return void (send(res, 400, { error: 'Open the chat whose pictures to delete first: no chat is open.' }));
      } else if (typeof b.chat === 'string' && (b.which === 'recent' || b.which === 'all')) {
        const since = new Date();
        since.setHours(0, 0, 0, 0);
        pick = live.filter(p => (p.chat ?? '') === b.chat && (b.which === 'all' || new Date(p.at) >= since));
      } else return void (send(res, 400, { error: 'Say which pictures to delete.' }));
      let left = 0;
      let started = 0;
      for (const p of pick) {
        if (await this.gallery.isNeeded(p)) started++;
        left += (await this.gallery.remove(p.id)).length;
      }
      // A deleted picture also leaves the latest results, or a reload draws it again with its files gone.
      const gone = new Set(pick.map(p => p.id));
      for (const j of [this.current, this.lastJob, ...this.jobs]) if (j) j.results = j.results.filter(p => !gone.has(p.id));
      // Out of the gallery either way; a file another program holds open stays on the disk, which is said.
      const notes = [
        left ? `${left === 1 ? 'One file' : `${left} files`} could not be deleted from the disk (another program may have ${left === 1 ? 'it' : 'them'} open): the picture is out of the gallery.` : '',
        started ? `${started === 1 ? 'One picture is' : `${started} pictures are`} the start of a clip on the Videos shelf, so ${started === 1 ? 'its file stays' : 'their files stay'} on this PC for that clip's Make again.` : '',
      ].filter(Boolean);
      const note = notes.length ? notes.join(' ') : undefined;
      return void (send(res, 200, { deleted: pick.length, ids: [...gone], ...(note ? { note } : {}) }));
    },
    '/api/images/enhance': async ({ res, b }) => {
      const no = this.needChat();
      if (no) return void (send(res, 409, { error: no }));
      const prompt = String(b.prompt ?? '').trim();
      if (!prompt) return void (send(res, 400, { error: 'Type a short prompt first; the chat model makes it longer.' }));
      return void (send(res, 200, { prompt: await this.enhance(prompt) }));
    },
    '/api/images/alt': async ({ res, b }) => {
      const no = this.needChat();
      if (no) return void (send(res, 409, { error: no }));
      const p = await this.altText(String(b.id ?? ''));
      return p ? (send(res, 200, p), true) : (send(res, 404, { error: 'That picture is not in the gallery any more.' }), true);
    },
    '/api/images/from-chat': async ({ res, b }) => {
      const no = this.needChat();
      if (no) return void (send(res, 409, { error: no }));
      return void (send(res, 200, { prompt: await this.promptFromChat(String(b.question ?? ''), String(b.answer ?? '')) }));
    },
    '/api/downloads/start': async ({ res, b }) => {
      try {
        return void (send(res, 202, await this.registry.start(String(b.id ?? ''))));
      } catch (error) {
        const room = (error as { room?: unknown }).room;
        return void (send(res, 400, { error: (error as Error).message, ...(room ? { room } : {}) }));
      }
    },
    '/api/downloads/stop': async ({ res, b }) => {
      this.registry.stop(String(b.id ?? ''));
      return void (send(res, 200, { ok: true }));
    },
  };

  async post(req: IncomingMessage, res: ServerResponse, url: URL, b: Record<string, unknown>): Promise<boolean> {
    const route = Object.hasOwn(this.postRoutes, url.pathname) ? this.postRoutes[url.pathname] : undefined;
    if (!route) return false;
    await route({ req, res, url, b });
    return true;
  }

  /** POST /v1/images/generations (OpenAI-style): waits for the pictures and returns them. */
  async openAi(req: IncomingMessage, res: ServerResponse, b: Record<string, unknown>): Promise<void> {
    const size = /^(\d{2,4})x(\d{2,4})$/.exec(String(b.size ?? ''));
    const n = clampInt(b.n, 1, 4) ?? 1;
    const opts = optionsFrom({ ...b, width: size ? Number(size[1]) : undefined, height: size ? Number(size[2]) : undefined, drafts: n, negative: b.negative_prompt }, 'api');
    const r = await this.generate(opts);
    if (!('id' in r)) return send(res, r.status, { error: { message: r.error, type: r.status === 409 ? 'model_not_loaded' : 'invalid_request_error', code: r.status === 409 ? 'model_not_loaded' : null } });
    // A caller that hangs up before the pictures are drawn: they are cancelled, so the card is free again.
    const hungUp = () => void this.cancel(r.id);
    res.once('close', hungUp);
    if (res.destroyed) hungUp();
    await r.done;
    res.off('close', hungUp);
    if (r.state !== 'done') return send(res, 500, { error: { message: r.error ?? (r.state === 'cancelled' ? 'Cancelled in TOMLIN.' : 'The picture failed.'), type: 'server_error' } });
    const asUrl = b.response_format === 'url';
    // A full address: an OpenAI client downloads `url` as it is, and a bare path cannot be fetched.
    const base = asUrl ? origin(req) : '';
    const data = await Promise.all(r.results.map(async p => ({
      ...(asUrl ? { url: `${base}/api/images/file/${p.output.split('/').map(encodeURIComponent).join('/')}` } : { b64_json: (await readFile(join(this.gallery.dir, p.output))).toString('base64') }),
      revised_prompt: p.modelPrompt,
      seed: p.seed,
    })));
    send(res, 200, { created: Math.floor(Date.now() / 1000), data });
  }
}

/**
 * This server's address as the caller reached it (`http://127.0.0.1:8788`): the Host it asked for when that is a plain
 * host and port, else the address the call came in on.
 */
export function origin(req: Pick<IncomingMessage, 'headers' | 'socket'>): string {
  const host = String(req.headers.host ?? '');
  if (/^(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/.test(host)) return `http://${host}`;
  const a = req.socket.localAddress ?? '127.0.0.1';
  return `http://${a.includes(':') ? `[${a}]` : a}:${req.socket.localPort ?? ''}`;
}

/** A POST to the local runner that may take minutes to answer (fetch gives up on an answer after 5): its status and text. */
function postLong(url: string, body: string, ms: number, signal?: AbortSignal): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }, signal }, res => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(parts).toString('utf8') }));
      res.on('error', reject);
    });
    req.setTimeout(ms, () => req.destroy(new Error(`no answer in ${Math.round(ms / 60_000)} minutes`)));
    req.on('error', reject);
    req.end(body);
  });
}

/** The sharpener for High (registry/realesrgan-x4-anime6b.json). */
const UPSCALER = 'realesrgan-x4-anime6b';

interface Plan {
  modelPrompt: string;
  negative: string;
  seed: number;
  steps: number;
  cfg: number;
  sampler: string;
  scheduler: string;
  fit: Fit;
  ico: boolean;
  final: boolean;
  draft: boolean;
  /** High with the sharpener: each picture is enlarged after it is drawn (src/quality.ts, registry/realesrgan-x4-anime6b.json). */
  upscale: boolean;
}

/** An image source as the picture it describes, for drawing it again as a picture from the gallery is. */
const pictureFrom = (s: ImageSource, seed: number): Picture => ({
  id: '', at: s.at, prompt: s.prompt, modelPrompt: s.modelPrompt || s.prompt, negative: s.negative, mode: s.mode, model: s.model, modelName: s.modelName,
  seed, steps: s.steps, cfg: s.cfg, sampler: s.sampler, scheduler: s.scheduler, generated: s.generated, target: s.target, fit: s.fit, device: '', seconds: 0,
  draft: s.draft, original: '', output: '', format: 'png', bytes: 0,
});

function clampInt(v: unknown, lo: number, hi: number): number | undefined {
  const n = Number(v);
  if (v === undefined || v === null || v === '' || !Number.isFinite(n)) return undefined;
  return Math.max(lo, Math.min(hi, Math.round(n)));
}

/** A picture asked for, from a request body (the page's Generate is src/server/pictures.ts, which names its chat). */
/**
 * Why what a person typed for a picture cannot be drawn for its length (null when it can): checked before its @names
 * add their words, here, in the queue and for a linked PC's artist. Refused in words, never cut.
 */
export const typedWhy = (typed: string): string | null => (typed.length > PROMPT_TYPED_MOST ? `That prompt is too long (over ${PROMPT_TYPED_MOST.toLocaleString('en-GB')} characters). Shorten it.` : null);
/**
 * Why a picture's whole prompt cannot be drawn for its length, here or on another PC (null when it can): what was typed
 * with its cards' words added, so a prompt typed under the limit is never refused for them. Refused in words, never cut.
 */
export const promptWhy = (prompt: string): string | null => (prompt.length > PROMPT_MOST ? `That prompt is too long with its cards' words (over ${PROMPT_MOST.toLocaleString('en-GB')} characters). Shorten it, or name fewer cards.` : null);

/** Where a hidden "leave out" word comes from: the artist's recipe, the style (src/modes.ts), a portrait, the model. */
export const NEGATIVE_SOURCES = ['recipe', 'mode', 'portrait', 'model'] as const;
export type NegativeSource = (typeof NEGATIVE_SOURCES)[number];
export interface NegativePart { source: 'typed' | NegativeSource; words: string[] }

const negativeWords = (text?: string): string[] => (text ?? '').split(',').map(w => w.trim()).filter(Boolean);

/** The "leave out" words by source, in the order they are joined: typed first (kept whole, as typed), then the hidden ones. */
/**
 * The time left to show: while "Turning it into pixels", the estimate less the time since it began, and 0 once past it
 * (the page then says it is taking longer than usual). The runner prints nothing while it decodes, so the figure it was
 * given stood still for as long as the decode took.
 */
export function etaLeft(state: string, eta: number | null, decodeAt: number | undefined, now = Date.now()): number | null {
  return state === 'decoding' && eta !== null && decodeAt ? Math.max(0, Math.round(eta - (now - decodeAt) / 1000)) : eta;
}

export function negativeParts(p: { typed?: string; recipe?: string; mode?: string; portrait?: boolean; model?: string }): NegativePart[] {
  const parts: NegativePart[] = [
    { source: 'typed', words: p.typed?.trim() ? [p.typed.trim()] : [] },
    { source: 'recipe', words: negativeWords(p.recipe) },
    { source: 'mode', words: negativeWords(p.mode) },
    { source: 'portrait', words: p.portrait ? negativeWords(PORTRAIT_NEGATIVE) : [] },
    { source: 'model', words: negativeWords(p.model) },
  ];
  return parts.filter(x => x.words.length);
}

/** The negative prompt: every part's words, less the sources turned off and the hidden words dropped (case ignored). */
export function joinNegative(parts: NegativePart[], off: readonly NegativeSource[] = [], drop: readonly string[] = []): string {
  const dropped = new Set(drop.map(w => w.toLowerCase()));
  return parts
    .filter(x => x.source === 'typed' || !off.includes(x.source))
    .flatMap(x => (x.source === 'typed' ? x.words : x.words.filter(w => !dropped.has(w.toLowerCase()))))
    .join(', ');
}

export function optionsFrom(b: Record<string, unknown>, source: GenerateOptions['source']): GenerateOptions {
  const look = pickedStyle(b.style);
  // A style picked names its mode too; the mode alone (an older page, the API) works as it always did.
  const mode = look ? (look.mode as Mode) : MODES.includes(b.mode as Mode) ? (b.mode as Mode) : 'auto';
  const fit = ['crop', 'pad', 'stretch'].includes(String(b.fit)) ? (b.fit as Fit) : 'crop';
  const num = (v: unknown) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? undefined : Number(v));
  return {
    prompt: String(b.prompt ?? ''), negative: typeof b.negative === 'string' ? b.negative.slice(0, 1000) : undefined, mode, fit, ...(look ? { look: look.id } : {}),
    // Only the four sources, each once; dropped words are short strings, at most 100 of them. Anything else is ignored.
    negativeOff: Array.isArray(b.negativeOff) ? NEGATIVE_SOURCES.filter(x => (b.negativeOff as unknown[]).includes(x)) : undefined,
    negativeDrop: Array.isArray(b.negativeDrop) ? b.negativeDrop.filter((w): w is string => typeof w === 'string' && !!w.trim() && w.length <= 80).map(w => w.trim()).slice(0, 100) : undefined,
    width: num(b.width), height: num(b.height), seed: num(b.seed) ?? null, steps: num(b.steps), cfg: num(b.cfg), sampler: typeof b.sampler === 'string' ? b.sampler : undefined,
    drafts: num(b.drafts), ico: b.ico === true, quality: cleanQuality(b.quality), source, as: typeof b.as === 'string' && /^[a-z0-9-]{1,40}$/.test(b.as) ? b.as : undefined,
  };
}

/**
 * The reference pictures for a model that takes `most` of them, as base64 PNG for the runner's ref_images: each made
 * at most 1024 on its longest side (the model reads them at about that size, and a 4K photo would only cost memory).
 * One that cannot be read is passed over: the picture is still drawn from the words. None for a model that takes none.
 */
export async function refPictures(paths: string[] | undefined, most: number): Promise<string[]> {
  const out: string[] = [];
  for (const p of (paths ?? []).slice(0, Math.max(0, most))) {
    try {
      out.push(await remadeRef(await readFile(p)));
    } catch {
      // Not there any more, or not a picture.
    }
  }
  return out;
}

/**
 * Reference pictures a linked PC sent (src/drawrefs.ts cleanRefImages has checked them as whole PNGs): each read and
 * made afresh as this PC's own are, so what reaches the runner is always a picture this PC made. One that cannot be
 * read is passed over.
 */
export async function refPicturesOf(data: string[] | undefined, most: number): Promise<string[]> {
  const out: string[] = [];
  for (const d of (data ?? []).slice(0, Math.max(0, most))) {
    try {
      out.push(await remadeRef(Buffer.from(d, 'base64')));
    } catch {
      // Not a picture this PC can read.
    }
  }
  return out;
}

/** One reference picture read and made again as a PNG of at most 1024 on its longest side, as base64. */
async function remadeRef(bytes: Buffer): Promise<string> {
  // sharp's own pixel limit (about 268 million) refuses a header that claims a huge picture before anything is unpacked.
  const png = await sharp(bytes).resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
  return png.toString('base64');
}

/** A wait in words: "30 minutes", "1 minute", "3 seconds". */
function waitWords(ms: number): string {
  const n = ms >= 60_000 ? Math.round(ms / 60_000) : Math.max(1, Math.round(ms / 1000));
  return `${n} ${ms >= 60_000 ? 'minute' : 'second'}${n === 1 ? '' : 's'}`;
}

/** Whether these bytes can be read as a picture. */
async function isPicture(data: Buffer): Promise<boolean> {
  try {
    // Read to its end, not only its header: a file cut short with a whole header was kept as a drawn picture (stress
    // test MEDIA-S5, 5 Dec 2026). stats() decodes every pixel; a truncated picture fails here.
    await sharp(data, { failOn: 'truncated' }).stats();
    return true;
  } catch {
    return false;
  }
}

/** A model's one-line answer without quotes, labels or a trailing explanation. */
function clean(text: string): string {
  return text.split('\n').map(s => s.trim()).filter(Boolean)[0]?.replace(/^(prompt|alt text|alt)\s*:\s*/i, '').replace(/^["'“]|["'”]$/g, '').trim() ?? '';
}

/** A request as an image route sees it (src/server.ts hands it the whole Ask). */
type ImageAsk = { req: IncomingMessage; res: ServerResponse; url: URL; b: Record<string, unknown> };

function send(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(value));
}

/**
 * Threads for the picture runner when none is set: all but one, never fewer than one. With every thread taken (26 Nov,
 * a 4-core HP 800 drawing on its CPU) TOMLIN itself and Windows went quiet for over a minute, the PC that asked
 * thought the link was gone, and the picture was stopped. One thread, not one core: a 2-core laptop keeps 3 of its 4.
 */
export function pictureThreads(n = availableParallelism()): number {
  return Math.max(1, n - 1);
}
