// The model runners (runtimes.json): which builds are unpacked, where their server program is, and installing one.
// The chat runner has two CUDA builds (12.4 and 13.4): which one a PC uses is worked out from its NVIDIA cards and the
// code each build carries (cudaOrder); a model can also be held to one of them (RunOptions.runner). An AMD card has a
// ROCm build beside Vulkan: Vulkan stays Auto's first, and the speed finder tries ROCm against it (src/speedfinder.ts).
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { access, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { fetchChecked, type Progress } from './download.ts';
import { rangesOf } from './dlranges.ts';
import { RUNNER_WORD } from './vcrt.ts';
import { notSaved } from './log.ts';

const run = promisify(execFile);

export type Engine = 'llama' | 'sd';
export type Device = 'cpu' | 'vulkan' | 'cuda' | 'rocm';

/**
 * The GPU code inside a CUDA build, as sm levels (compute capability 8.6 is 86, 12.0 is 120): `native` code made for
 * that level, `ptx` code the NVIDIA driver compiles at the first start, for that level and newer. `driver`: the oldest
 * driver for its native code; `jitDriver`: the oldest that can compile its PTX, when that is newer.
 */
export interface CudaCode {
  version: string;
  native: number[];
  ptx: number[];
  driver: string;
  jitDriver?: string;
  /**
   * Hardware this build was tried on and held up (not crashing on long web prompts): cards of these sm levels, with
   * this driver or newer. A PC whose biggest card and driver match comes to this build first (cudaOrder).
   */
  testedOn?: { cc: number[]; driver: string; card: string }[];
  /**
   * Hardware this build crashed on (any NVIDIA card of these sm levels, this driver or newer: crashedHere), with what
   * happened in plain words. Auto puts it after every other build, and Max mode never offers it there.
   */
  crashedOn?: { cc: number[]; driver: string; card: string; why: string }[];
  /**
   * This llama.cpp build has the fault fixed upstream in October 2026 (pull requests 29941 and 29953): its MMQ kernel for
   * expert (mixture-of-experts) matrices reads past the end of its working buffer, and on some cards and pool states that
   * is an "illegal memory access" while a long prompt is read. TOMLIN does not ask such a build for 2048-token prompt chunks.
   * Holds the words for the log.
   */
  mmqIdsFault?: string;
}

export interface RuntimePin {
  engine: Engine;
  device: Device;
  name: string;
  licence: string;
  /** CUDA builds of the chat runner: the code inside (unset: any NVIDIA card, the CUDA 12.4 driver rule). */
  cuda?: CudaCode;
  parts: Array<{ url: string; bytes: number; sha256: string }>;
}

/** The llama.cpp build in a runner's name ("llama.cpp b12250, CUDA 12.4" gives "b12250"), or ''. */
export const buildOf = (name: string): string => /\bb\d{3,6}\b/.exec(name)?.[0] ?? '';

const EXE: Record<Engine, string> = { llama: 'llama-server', sd: 'sd-server' };

/** The engine's server program in `base` or one folder inside it. */
function exeIn(base: string, engine: Engine): string | null {
  const name = process.platform === 'win32' ? `${EXE[engine]}.exe` : EXE[engine];
  if (existsSync(join(base, name))) return join(base, name);
  if (!existsSync(base)) return null;
  for (const d of readdirSync(base)) if (existsSync(join(base, d, name))) return join(base, d, name);
  return null;
}

/** True when `path` is there, asked without holding TOMLIN's thread. */
const thereAsync = (path: string): Promise<boolean> => access(path).then(() => true, () => false);

/** exeIn, read without holding TOMLIN's thread. */
async function exeInAsync(base: string, engine: Engine): Promise<string | null> {
  const name = process.platform === 'win32' ? `${EXE[engine]}.exe` : EXE[engine];
  if (await thereAsync(join(base, name))) return join(base, name);
  let names: string[];
  try {
    names = await readdir(base);
  } catch {
    return null;
  }
  for (const d of names) if (await thereAsync(join(base, d, name))) return join(base, d, name);
  return null;
}

/** What a downloaded build was unpacked from, kept beside it so a later version knows whether it is still the pinned one. */
export const PIN_FILE = 'pin.json';
export const pinKey = (pin: RuntimePin | undefined): string => JSON.stringify(pin?.parts.map(p => p.sha256) ?? []);

/** How old a remembered look at the runner folders may be before it is looked at again (in the background). */
export const FOUND_MS = 5000;

export class Runtimes {
  /** The runners the zip ships (in the app folder). */
  readonly dir: string;
  /** Where downloaded runners go (the home's runtime/), so a new version finds them again. */
  readonly kept: string;
  readonly pins: Record<string, RuntimePin>;
  /**
   * The builds of one kind this PC tries, best first (set once its cards are read: cudaOrder for CUDA). Unset: every
   * pin of that engine and device, in the file's order.
   */
  order: (engine: Engine, device: Device) => string[] = (engine, device) => this.idsOf(engine, device);

  constructor(dir: string, pinsFile: string, kept = dir) {
    this.dir = dir;
    this.kept = kept;
    this.pins = (JSON.parse(readFileSync(pinsFile, 'utf8')) as { runtimes: Record<string, RuntimePin> }).runtimes;
  }

  /** Every pinned build of that engine and device, in the file's order. */
  idsOf(engine: Engine, device: Device): string[] {
    return Object.keys(this.pins).filter(id => this.pins[id].engine === engine && this.pins[id].device === device);
  }

  /**
   * The build that runs `engine` on `device` here: the first of this PC's order that is unpacked, else the first of
   * its order (to name what is missing), else the first pinned of that kind.
   */
  id(engine: Engine, device: Device): string {
    const ids = this.order(engine, device);
    return ids.find(id => this.exePin(id) !== null) ?? ids[0] ?? this.idsOf(engine, device)[0] ?? `${engine}-${device}`;
  }

  /** The llama.cpp build a pinned runner is ("b12250", read from its name), or '' when its name gives none. */
  buildOfPin(id: string): string {
    return buildOf(this.pins[id]?.name ?? '');
  }

  /** The llama.cpp build of the runner whose program is `exe` ('' when it is none of this PC's pins). */
  buildOfExe(exe: string): string {
    const here = exe.toLowerCase();
    for (const id of Object.keys(this.pins)) if (this.exePin(id)?.toLowerCase() === here) return this.buildOfPin(id);
    // The server program and its RPC server sit in the same folder.
    const dir = dirname(here);
    for (const id of Object.keys(this.pins)) {
      const e = this.exePin(id);
      if (e && dirname(e).toLowerCase() === dir) return this.buildOfPin(id);
    }
    return '';
  }

  /** True when a build in this PC's order for that kind is unpacked (one it cannot use is not counted). */
  usable(engine: Engine, device: Device): boolean {
    return this.order(engine, device).some(id => this.exePin(id) !== null);
  }

  /**
   * The server program of this build, in runtime/<id>/ or one folder inside it; null when it is not unpacked. A kept
   * (downloaded) build counts only when it was unpacked from the files this version pins.
   */
  exePin(id: string, engine: Engine = this.pins[id]?.engine ?? (id.startsWith('sd-') ? 'sd' : 'llama')): string | null {
    // Remembered: Home asked this hundreds of times a poll (each model's fit and place), each a read of pin.json and a
    // look in the folder, on the server's thread. Once known, an answer older than a few seconds is given as it is and
    // looked up again in the background, so no poll and no linked PC's hello waits on a disk busy with a model's load.
    // Unpacking or removing a build here forgets it at once; only the first look waits.
    const had = this.found.get(id);
    if (had) {
      if (Date.now() - had.at >= FOUND_MS) this.lookUpLater(id, engine, had);
      return had.exe;
    }
    const exe = this.lookUp(id, engine);
    this.found.set(id, { exe, at: Date.now() });
    return exe;
  }

  private found = new Map<string, { exe: string | null; at: number }>();
  private looking = new Set<string>();

  /** Looks a build up again off TOMLIN's thread; an answer forgotten meanwhile (unpacked, removed) is not put back. */
  private lookUpLater(id: string, engine: Engine, had: { exe: string | null; at: number }): void {
    if (this.looking.has(id)) return;
    this.looking.add(id);
    void this.lookUpAsync(id, engine)
      .then(exe => { if (this.found.get(id) === had) this.found.set(id, { exe, at: Date.now() }); }, () => undefined)
      .finally(() => this.looking.delete(id));
  }

  private async lookUpAsync(id: string, engine: Engine): Promise<string | null> {
    const pin = this.pins[id];
    if (!pin) return null;
    if (this.kept !== this.dir) {
      const was = await readFile(join(this.kept, id, PIN_FILE), 'utf8').catch(() => '');
      const found = was === pinKey(pin) ? await exeInAsync(join(this.kept, id), engine) : null;
      if (found) return found;
    }
    return exeInAsync(join(this.dir, id), engine);
  }

  private there = new Map<string, { yes: boolean; at: number }>();
  private thereLooking = new Set<string>();

  /**
   * Whether a runner's file is there (an RPC server beside its program), remembered as exePin is: asked in every linked
   * PC's hello and in each chat model's start, it is looked at again in the background once a few seconds old.
   */
  fileThere(path: string): boolean {
    const had = this.there.get(path);
    if (had) {
      if (Date.now() - had.at >= FOUND_MS && !this.thereLooking.has(path)) {
        this.thereLooking.add(path);
        void thereAsync(path)
          .then(yes => { if (this.there.get(path) === had) this.there.set(path, { yes, at: Date.now() }); })
          .finally(() => this.thereLooking.delete(path));
      }
      return had.yes;
    }
    const yes = existsSync(path);
    this.there.set(path, { yes, at: Date.now() });
    return yes;
  }

  /** Forgets every file looked at (a build unpacked or taken away). */
  private forgetFiles(): void {
    this.there.clear();
  }

  private lookUp(id: string, engine: Engine): string | null {
    const pin = this.pins[id];
    if (!pin) return null;
    if (this.kept !== this.dir) {
      let was = '';
      try {
        was = readFileSync(join(this.kept, id, PIN_FILE), 'utf8');
      } catch {
        // not downloaded here
      }
      const found = was === pinKey(pin) ? exeIn(join(this.kept, id), engine) : null;
      if (found) return found;
    }
    return exeIn(join(this.dir, id), engine);
  }

  exe(engine: Engine, device: Device): string | null {
    return this.exePin(this.id(engine, device), engine);
  }

  /**
   * Which expert-parallel runner is installed now (the patched llama.cpp in the folder TOMLIN_EXPERT_RUNNER names, else
   * llama-cuda-experts in the home's runtime folder, then the app's; src/jobrun/epload.ts expertRunner looks in the same
   * order): its llama.dll's size and time, '' when there is none. A crash with it is kept against this, so installing
   * another build lets expert parallel be tried again (src/maxmode.ts MaxSpeeds.epCrash).
   */
  expertStamp(said = process.env.TOMLIN_EXPERT_RUNNER ?? ''): string {
    for (const dir of [said.trim(), join(this.kept, 'llama-cuda-experts'), join(this.dir, 'llama-cuda-experts')].filter(Boolean)) {
      const exe = exeIn(dir, 'llama');
      if (!exe) continue;
      try {
        const s = statSync(join(dirname(exe), 'llama.dll'));
        return `${s.size}:${Math.round(s.mtimeMs)}`;
      } catch {
        // No llama.dll beside it: not the patched runner, the next place is looked in.
      }
    }
    return '';
  }

  installedPin(id: string): boolean {
    return this.exePin(id) !== null;
  }

  installed(engine: Engine, device: Device): boolean {
    return this.exe(engine, device) !== null;
  }

  bytesPin(id: string): number {
    return this.pins[id]?.parts.reduce((n, p) => n + p.bytes, 0) ?? 0;
  }

  bytes(engine: Engine, device: Device): number {
    return this.bytesPin(this.id(engine, device));
  }

  /** Where part k of a build's zips is kept while it is downloaded or sent here (the home's runtime/_downloads). `pin`: as fetchZipsPin. */
  zipOfPin(id: string, k: number, pin: RuntimePin | undefined = this.pins[id]): string {
    const part = pin?.parts[k];
    if (!part) throw new Error(`There is no part ${k} of the pinned ${id} build.`);
    // A latest runner's zips (src/runnerlatest.ts) carry its id in front, so a CUDA runtime zip of the same name as a
    // pinned build's, with other bytes, is never taken for that one's.
    const name = basename(new URL(part.url).pathname);
    return join(this.kept, '_downloads', /^llama-latest-/.test(id) ? `${id}--${name}` : name);
  }

  zipOf(engine: Engine, device: Device, k: number): string {
    return this.zipOfPin(this.id(engine, device), k);
  }

  /** The folder those zips are kept in, and the file names every current pin's zips have there (src/oldfiles.ts sweepUnpinned). */
  get downloadsDir(): string {
    return join(this.kept, '_downloads');
  }

  downloadNames(): string[] {
    const names: string[] = [];
    for (const [id, pin] of Object.entries(this.pins)) {
      for (const k of (pin.parts ?? []).keys()) {
        try {
          names.push(basename(this.zipOfPin(id, k)));
        } catch {
          // A part with no address names no file.
        }
      }
    }
    return names;
  }

  /** Every zip of this build is here at its pinned size (checked by SHA-256 when it was downloaded). */
  zipsHerePin(id: string): boolean {
    const pin = this.pins[id];
    if (!pin) return false;
    return pin.parts.every((p, k) => {
      try {
        return statSync(this.zipOfPin(id, k)).size === p.bytes;
      } catch {
        return false;
      }
    });
  }

  zipsHere(engine: Engine, device: Device): boolean {
    return this.zipsHerePin(this.id(engine, device));
  }

  /** Downloads every zip of this build (each checked by SHA-256) and keeps them, not unpacked: gives their paths. */
  /**
   * Downloads build `id`'s zips, each checked by SHA-256. `pin`: the build to download under that id when it is not the
   * one pinned there yet (a newer latest runner, src/server/runnerlatest.ts): the build installed under the id still reads
   * as installed while the new one downloads, and the pin is set only once it is here.
   */
  async fetchZipsPin(id: string, onProgress?: (p: Progress) => void, signal?: AbortSignal, pin: RuntimePin | undefined = this.pins[id]): Promise<string[]> {
    if (!pin) throw new Error(`There is no pinned ${id} build.`);
    const total = pin.parts.reduce((n, p) => n + p.bytes, 0);
    let before = 0;
    const files: string[] = [];
    for (const [k, part] of pin.parts.entries()) {
      const file = this.zipOfPin(id, k, pin);
      await fetchChecked(part.url, file, part.bytes, part.sha256, p => onProgress?.({ got: before + p.got, bytes: total, checking: p.checking }), signal);
      files.push(file);
      before += part.bytes;
    }
    return files;
  }

  fetchZips(engine: Engine, device: Device, onProgress?: (p: Progress) => void, signal?: AbortSignal): Promise<string[]> {
    return this.fetchZipsPin(this.id(engine, device), onProgress, signal);
  }

  /**
   * Unpacks this build's zips into runtime/<id>/ in the home, writes what it was unpacked from, then deletes the zips.
   * The zips must already be checked against the pin. They are unpacked into a fresh folder beside it first
   * (runtime/_unpack/<id>) and checked there: only a build with its server program inside takes the place of the one
   * there now, so a download of the wrong shape, or a runner still in use, leaves the build there as it was.
   */
  async unpackPin(id: string, zips: string[]): Promise<void> {
    const pin = this.pins[id];
    if (!pin) throw new Error(`There is no pinned ${id} build.`);
    const target = join(this.kept, id);
    const fresh = join(this.kept, '_unpack', id);
    const old = join(this.kept, '_unpack', `${id}.old`);
    // What an unpack cut off before (TOMLIN stopped part way) left beside it.
    await rm(fresh, { recursive: true, force: true });
    await rm(old, { recursive: true, force: true });
    await mkdir(fresh, { recursive: true });
    // Windows' own tar unpacks zips; named by full path because Git's tar reads "C:\..." as a remote machine.
    const tar = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    try {
      for (const file of zips) await run(tar, ['-x', '-f', file, '-C', fresh], { windowsHide: true });
      await writeFile(join(fresh, PIN_FILE), pinKey(pin));
    } catch (e) {
      await rm(fresh, { recursive: true, force: true }).catch(() => undefined);
      throw e;
    }
    if (!exeIn(fresh, pin.engine)) {
      await rm(fresh, { recursive: true, force: true }).catch(() => undefined);
      for (const file of zips) await rm(file, { force: true });
      throw new Error(`The ${pin.name} download unpacked, but its server program was not inside. The release may have changed shape.`);
    }
    this.found.delete(id);
    this.forgetFiles();
    // The build there now is moved aside, not deleted, until the new one is in its place.
    let moved = false;
    try {
      if (existsSync(target)) {
        await rename(target, old);
        moved = true;
      }
      await rename(fresh, target);
    } catch (e) {
      if (moved) await rename(old, target).catch(notSaved('runtimes', target));
      await rm(fresh, { recursive: true, force: true }).catch(() => undefined);
      this.found.delete(id);
      this.forgetFiles();
      throw new Error(`The ${pin.name} download unpacked, but it could not take the place of the build there now (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}): a model may still be using it. The build there is as it was; drop every model and try again.`);
    }
    await rm(old, { recursive: true, force: true }).catch(() => undefined);
    for (const file of zips) await rm(file, { force: true });
    this.found.delete(id);
    this.forgetFiles();
    if (!this.installedPin(id)) throw new Error(`The ${pin.name} download unpacked, but its server program was not inside. The release may have changed shape.`);
  }

  unpack(engine: Engine, device: Device, zips: string[]): Promise<void> {
    return this.unpackPin(this.id(engine, device), zips);
  }

  /** Downloads every part (checked), unpacks them into runtime/<id>/, deletes the zips. */
  async installPin(id: string, onProgress?: (p: Progress) => void, signal?: AbortSignal): Promise<void> {
    await this.unpackPin(id, await this.fetchZipsPin(id, onProgress, signal));
  }

  install(engine: Engine, device: Device, onProgress?: (p: Progress) => void, signal?: AbortSignal): Promise<void> {
    return this.installPin(this.id(engine, device), onProgress, signal);
  }

  /** Takes a downloaded build away (runtime/<id>/ in the home, and its kept zips); never a runner the app folder ships. */
  async removePin(id: string): Promise<void> {
    if (this.kept === this.dir) throw new Error('A runner in the app folder is taken away by hand, not from here.');
    this.found.delete(id);
    this.forgetFiles();
    const pin = this.pins[id];
    await rm(join(this.kept, id), { recursive: true, force: true });
    // A zip another build also downloads (the CUDA runtime two CUDA builds share) stays: it may be part way for that one.
    const shared = new Set(Object.keys(this.pins).filter(o => o !== id).flatMap(o => (this.pins[o]?.parts ?? []).map((_, k) => this.zipOfPin(o, k).toLowerCase())));
    for (const k of pin?.parts.keys() ?? []) {
      if (shared.has(this.zipOfPin(id, k).toLowerCase())) continue;
      await rm(this.zipOfPin(id, k), { force: true });
      await rm(`${this.zipOfPin(id, k)}.part`, { force: true });
      await rm(rangesOf(this.zipOfPin(id, k)), { force: true });
    }
    // A look made while it was being taken away is not kept.
    this.found.delete(id);
    this.forgetFiles();
  }

  remove(engine: Engine, device: Device): Promise<void> {
    return this.removePin(this.id(engine, device));
  }
}

/** A chat model's own card runner (RunOptions.runner) and the build each one names. */
export const RUNNER_PINS = { cuda: 'llama-cuda', cuda13: 'llama-cuda13', vulkan: 'llama-vulkan', rocm: 'llama-rocm' } as const;
export type RunnerName = keyof typeof RUNNER_PINS;
export const RUNNER_NAMES = Object.keys(RUNNER_PINS) as RunnerName[];
/** The device a runner name starts on. */
export const runnerDevice = (r: RunnerName): Device => (r === 'vulkan' ? 'vulkan' : r === 'rocm' ? 'rocm' : 'cuda');
/** The runner name of a chat build ('' for one no model is held to, the CPU's). */
export const runnerOfPin = (id: string): RunnerName | '' => RUNNER_NAMES.find(r => RUNNER_PINS[r] === id) ?? '';
/**
 * What a model can be held to (RunOptions.runner): one of the short names above (the speed finder's rows), or any pinned
 * chat card runner by its runtimes.json id ("llama-cuda2"), so a new pin needs no new name here. Checked against this PC's
 * own pins where it is used: a runner it does not pin, has not unpacked or cannot use leaves the model on Auto.
 */
export type HeldRunner = RunnerName | `llama-${string}`;
// A latest runner (src/runnerlatest.ts) can be held to as well: llama-latest-cuda, llama-latest-vulkan (and the CPU one
// for Test now; a model is never held to a CPU runner).
export const RUNNER_ID = /^llama-(cuda\d{0,2}|vulkan|rocm|latest-(?:cuda|vulkan|cpu))$/;
export const isHeldRunner = (r: unknown): r is HeldRunner => typeof r === 'string' && ((RUNNER_NAMES as string[]).includes(r) || RUNNER_ID.test(r));
/** The runtimes.json id a held runner names ('' when it names none). */
export const pinOfRunner = (r: string | undefined): string => (!r ? '' : (RUNNER_NAMES as string[]).includes(r) ? RUNNER_PINS[r as RunnerName] : RUNNER_ID.test(r) ? r : '');

/** The NVIDIA driver a CUDA 12.4 build needs on Windows: an older one cannot compile its code for a Pascal card. */
export const CUDA_DRIVER_MIN = '551.61';

/** The CUDA version of the Linux CUDA build a node runs (tools/usbnode/pins.json: llama-b11284-bin-ubuntu-cuda-12.8). */
export const LINUX_CUDA = '12.8';
/** The lowest sm level that Linux build has code made for (RTX 20 / GTX 16 and newer); older cards get its PTX only. */
export const LINUX_CUDA_NATIVE = 75;

/**
 * The NVIDIA driver a CUDA build needs on Linux, by its CUDA version (NVIDIA's own table: Linux's numbers are not
 * Windows'; 20 Dec 2026, a Debian node with 550.163 was refused the CUDA 12.4 runner for want of Windows' 551.61).
 * null: not known, so not held against it.
 */
export function linuxDriverFor(version: string | undefined): string | null {
  const v = String(version ?? '');
  if (v.startsWith('13.')) return '580.65.06';
  const known: Record<string, string> = { '12.0': '525.60.13', '12.1': '530.30.02', '12.2': '535.54.03', '12.3': '545.23.06', '12.4': '550.54.14', '12.5': '555.42.02', '12.6': '560.28.03', '12.8': '570.26', '12.9': '575.51.03' };
  return known[v.split('.').slice(0, 2).join('.')] ?? null;
}

/** True when driver version `v` (e.g. "581.57") is `min` or newer, compared part by part as numbers. */
export function driverAtLeast(v: string, min: string): boolean {
  const a = v.split('.').map(Number);
  const b = min.split('.').map(Number);
  for (let k = 0; k < Math.max(a.length, b.length); k++) {
    const x = a[k] || 0;
    const y = b[k] || 0;
    if (x !== y) return x > y;
  }
  return true;
}

/** What the CUDA rules need to know about a graphics chip (src/hardware.ts Gpu). `cc`: its sm level, null when not known. */
export interface GpuFacts {
  name?: string;
  vendor: string;
  integrated: boolean;
  total?: number | null;
  cc?: number | null;
  /** In compute-only mode (TCC), and its place in nvidia-smi's list (src/hardware.ts). */
  tcc?: boolean;
  smiIndex?: number;
}

/**
 * Why a PC cannot use the `device` runner ('' when it can): a CUDA runner needs an NVIDIA card of its own and a driver
 * new enough (a driver that could not be read is not held against it). `pc` names the PC in the words.
 */
export function runnerWhy(device: Device, gpus: GpuFacts[], driver: string | null, pc = 'This PC', platform: string = process.platform): string {
  // The ROCm runner: an AMD card of its own (not a chip built into the processor), on Windows (llama.cpp's own build; the
  // Bootable USB stick has no ROCm one). A card the build has no code for fails its first-run test, and is told there.
  if (device === 'rocm') {
    if (!gpus.some(g => g.vendor === 'amd' && !g.integrated)) return `"${pc}" has no AMD card of its own, so the ROCm runner cannot help there.`;
    return platform === 'win32' ? '' : `The ROCm runner is a Windows build: "${pc}" uses Vulkan for its AMD card.`;
  }
  if (device !== 'cuda') return '';
  if (!gpus.some(g => g.vendor === 'nvidia' && !g.integrated)) return `"${pc}" has no NVIDIA card of its own, so the CUDA runner cannot help there.`;
  const min = platform === 'win32' ? CUDA_DRIVER_MIN : linuxDriverFor('12.4');
  if (driver && min && !driverAtLeast(driver, min)) return `"${pc}" has NVIDIA driver ${driver}; the CUDA runner needs ${min} or newer. ${updateWords(platform)}`;
  return '';
}

/** How to get a newer NVIDIA driver, for the PC's own system. */
const updateWords = (platform: string): string => platform === 'win32' ? 'Update the driver (from nvidia.com, or Windows Update) on that PC, then try again.' : 'Update the NVIDIA driver on that PC (on a Bootable USB stick: mint it again for a newer one), then try again.';

/** A card's sm level from nvidia-smi's compute_cap ("8.6" is 86, "12.0" is 120); null when it is not one. */
export function ccNumber(text: string | undefined): number | null {
  const m = /^\s*(\d{1,2})\.(\d)\s*$/.exec(text ?? '');
  return m ? Number(m[1]) * 10 + Number(m[2]) : null;
}

/**
 * A card's sm level from its name, for when nvidia-smi cannot say (an old driver does not know compute_cap): the common
 * GeForce, Quadro and RTX PRO names. Null when the name says nothing certain.
 */
export function ccFromName(name: string): number | null {
  const n = name.replace(/\s+/g, ' ');
  // Order matters: "RTX 5000 Ada" and "Quadro RTX 5000" are not RTX 50 cards; the RTX 2050 and MX570 are Ampere, the
  // MX450/550 Turing, the MX110/130 Maxwell, though their numbers say otherwise.
  const rules: [RegExp, number][] = [
    [/\bRTX \d{4} (SFF )?Ada\b|\bL40S?\b|\bL4\b|\bL20\b/i, 89],
    [/\bQuadro RTX\b|\bTITAN RTX\b/i, 75],
    [/\bGB10\b/i, 121],
    [/\bRTX PRO \d{4}\b|\bRTX 50[5-9]0\b/i, 120],
    [/\bB[12]00\b/i, 100],
    [/\bH100\b|\bH200\b|\bGH200\b/i, 90],
    [/\bRTX 40[5-9]0\b/i, 89],
    [/\bA100\b|\bA800\b|\bA30\b/i, 80],
    [/\bRTX 2050\b|\bMX570\b|\bRTX 30[5-9]0\b|\bRTX A\d{3,4}\b|\bA10G?\b|\bA40\b|\bA2\b/i, 86],
    [/\bMX[45]50\b|\bGTX 1630\b|\bRTX 20[5-8]0\b|\bGTX 16[5-6]0\b|\bQuadro T\d{3,4}\b|\bTesla T4\b|\bT\d{3,4}\b/i, 75],
    [/\bTITAN V\b|\bV100\b|\bGV100\b/i, 70],
    [/\bP100\b/i, 60],
    [/\bMX1[13]0\b/i, 50],
    [/\bGTX 10\d0\b|\bTITAN Xp?\b \(Pascal\)|\bTITAN Xp\b|\bQuadro P\d{3,4}\b|\bTesla P\d+\b|\bMX[1-3]\d0\b|\bGT 1030\b/i, 61],
    // Kepler. Not "Quadro K": the K620, K1200 and K2200 are Maxwell; unknown is safe there.
    [/\bGTX 7[6-8]0\b|\bGTX TITAN( Black| Z)?\b(?! X)|\bTesla K\d+\b/i, 35],
    [/\bGTX 9\d0\b|\bGTX 7[45]0\b|\bQuadro M\d{3,4}\b|\bTesla M\d+\b|\bTITAN X\b/i, 50],
  ];
  for (const [re, cc] of rules) if (re.test(n)) return cc;
  return null;
}

/** How a CUDA build runs on a card: code made for it ('native'), PTX compiled at the first start ('jit'), no code it can use ('none'), or not known. */
export type CudaFit = 'native' | 'jit' | 'none' | 'unknown';

/**
 * How `pin` runs on a card of sm level `cc`. Code made for an sm level runs on that level and later ones of the same
 * generation (sm_86 on an RTX 40 card's 8.9); PTX runs on its level and every later one, compiled by the driver.
 */
export function codeFor(pin: RuntimePin | undefined, cc: number | null | undefined): CudaFit {
  const c = pin?.cuda;
  if (!c || !cc) return 'unknown';
  if (c.native.some(n => Math.floor(n / 10) === Math.floor(cc / 10) && n <= cc)) return 'native';
  if (c.ptx.some(p => p <= cc)) return 'jit';
  return 'none';
}

/** The card generations by their first sm level, newest first, for plain words. */
const GENERATIONS: [number, string][] = [
  [120, 'an RTX 50 series (Blackwell) card'],
  [100, 'a Blackwell data-centre card'],
  [90, 'a Hopper card'],
  [89, 'an RTX 40 series (Ada) card'],
  [80, 'an RTX 30 series (Ampere) card'],
  [75, 'an RTX 20 or GTX 16 series (Turing) card'],
  [70, 'a Volta card'],
  // Pascal is two levels: the Tesla P100 is sm 6.0, every other Pascal card 6.1 (a build may have code for 6.1 only).
  [61, 'a GTX 10 series, Tesla P4/P40 or Quadro P card (sm 6.1; the Tesla P100 is sm 6.0)'],
  [60, 'a Pascal card (the Tesla P100 is sm 6.0)'],
  [50, 'a GTX 750 or GTX 900 series (Maxwell) card'],
];
const generationOf = (cc: number) => GENERATIONS.find(([from]) => cc >= from)?.[1] ?? 'a newer card';
const label = (pin: RuntimePin) => (pin.cuda ? `CUDA ${pin.cuda.version} runner` : 'CUDA runner');

/**
 * Why a PC cannot use the build `pin` ('' when it can). A CUDA build needs an NVIDIA card of its own it has code for,
 * and a driver new enough for that code: its native code's driver when every card it can use has native code, else
 * the driver that compiles its PTX. A driver that could not be read is not held against it. `others`: the other
 * pinned builds, so the words can say which one works there instead.
 */
export function pinWhy(pin: RuntimePin | undefined, gpus: GpuFacts[], driver: string | null, pc = 'This PC', others: RuntimePin[] = [], platform: string = process.platform): string {
  if (pin?.device === 'rocm') return runnerWhy('rocm', gpus, driver, pc, platform);
  if (!pin || pin.device !== 'cuda') return '';
  const c = pin.cuda;
  if (!c) return runnerWhy('cuda', gpus, driver, pc, platform);
  const cards = gpus.filter(g => g.vendor === 'nvidia' && !g.integrated);
  if (!cards.length) return `"${pc}" has no NVIDIA card of its own, so the CUDA runner cannot help there.`;
  const fits = cards.map(g => ({ g, fit: codeFor(pin, g.cc) }));
  const usable = fits.filter(f => f.fit !== 'none');
  if (!usable.length) {
    const lowest = Math.min(...c.native, ...c.ptx);
    const named = cards.length === 1 ? cards[0].name ?? 'its NVIDIA card' : `${cards.length} NVIDIA cards`;
    const instead = others.find(o => o !== pin && o.engine === pin.engine && o.device === 'cuda' && cards.every(g => codeFor(o, g.cc) !== 'none'));
    return `"${pc}" has ${named}, and the ${label(pin)} has no code for ${cards.length === 1 ? 'it' : 'them'}: it needs ${generationOf(lowest)} or newer.${instead ? ` The ${label(instead)} works there instead.` : ''}`;
  }
  // The pin's numbers are Windows'. On Linux the build is llama.cpp's own CUDA build (LINUX_CUDA, tools/usbnode/pins.json),
  // with code made only for LINUX_CUDA_NATIVE and newer: that code runs on the Linux minimum for the pin's CUDA version (minor-version compatibility), but its
  // PTX is compiled by the driver at the first start, and only a driver of that build's CUDA version or newer can: a
  // Quadro K1200 (Maxwell, PTX only) with Debian 13's driver 550 crashed every load at once ("the provided PTX was
  // compiled with an unsupported toolchain") and went to Vulkan.
  const need = platform === 'win32' ? (usable.every(f => f.fit === 'native') ? c.driver : c.jitDriver ?? c.driver) : usable.every(f => f.fit === 'native' && (f.g.cc ?? 0) >= LINUX_CUDA_NATIVE) ? linuxDriverFor(c.version) : linuxDriverFor(LINUX_CUDA);
  if (driver && need && !driverAtLeast(driver, need)) return `"${pc}" has NVIDIA driver ${driver}; the ${label(pin)} needs ${need} or newer there. ${updateWords(platform)}`;
  return '';
}

/**
 * Whether a build can run a model spread over exactly `cards` (the ones a model is held to, or every card): code for
 * each NVIDIA card among them and a driver new enough. pinWhy asks less (code for some card on the PC), so a PC with a
 * GTX 1060 and an RTX 5080 can use CUDA 13 while a model held to the GTX 1060 cannot.
 */
export function buildFits(pin: RuntimePin | undefined, cards: GpuFacts[], driver: string | null): boolean {
  if (!pin || pin.device !== 'cuda') return true;
  const nv = cards.filter(g => g.vendor === 'nvidia' && !g.integrated);
  return !pinWhy(pin, nv, driver) && nv.every(g => codeFor(pin, g.cc) !== 'none');
}

/**
 * The CUDA builds of `engine` this PC can use (pinWhy says nothing against them), best first. A build with code for
 * every NVIDIA card here comes before one without (Auto spreads a model over every card, and a card with no code stops
 * the start); then code made for the biggest card beats PTX the driver compiles at start; equal, the one listed first
 * in runtimes.json (CUDA 12.4, the build every PC had before). A build tried on hardware like this PC's (its
 * `testedOn`: every card of an sm level it was tried on, and a driver as new as the one tried) comes before all of those, as long as
 * it has code for every card here.
 */
export function cudaOrder(pins: Record<string, RuntimePin>, engine: Engine, gpus: GpuFacts[], driver: string | null, o: { avoid?: ReadonlySet<string>; first?: string } = {}): string[] {
  const ids = Object.keys(pins).filter(id => pins[id].engine === engine && pins[id].device === 'cuda' && !o.avoid?.has(id));
  const cards = gpus.filter(g => g.vendor === 'nvidia' && !g.integrated);
  const big = [...cards].sort((a, b) => (b.total ?? 0) - (a.total ?? 0))[0];
  const rank = (id: string) => (crashedHere(pins[id], cards, driver) ? 3 : cards.some(g => codeFor(pins[id], g.cc) === 'none') ? 2 : testedHere(pins[id], cards, driver) ? -1 : codeFor(pins[id], big?.cc) === 'native' ? 0 : 1);
  const sorted = ids
    .filter(id => !pinWhy(pins[id], gpus, driver))
    .map((id, i) => ({ id, i, r: rank(id) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map(x => x.id);
  // A runner this PC's own test kept comes first (src/runnercheck.ts), unless it is known to crash here.
  return o.first && sorted.includes(o.first) && !crashedHere(pins[o.first], cards, driver) ? [o.first, ...sorted.filter(id => id !== o.first)] : sorted;
}

/** "Like the hardware it was tried on": every NVIDIA card here is of a level the build was tried on (a mixed rig is not), the driver as new. */
export function testedHere(pin: RuntimePin | undefined, cards: GpuFacts[], driver: string | null): boolean {
  const nv = cards.filter(g => g.vendor === 'nvidia' && !g.integrated);
  return nv.length > 0 && (pin?.cuda?.testedOn ?? []).some(t => nv.every(g => !!g.cc && t.cc.includes(g.cc)) && (!driver || driverAtLeast(driver, t.driver)));
}

/**
 * Why the build `pin` is known to crash on these cards ('' when it is not): any NVIDIA card here is of a level it
 * crashed on, with a driver as new as the one it crashed with. Any, not every (unlike testedOn): a model split over a
 * mixed rig still runs part of itself on the card that crashed, so a K1200 beside the Z820's RTX 3060 must not bring
 * back the build that crashed on that 3060 (5 Dec 2026).
 */
export function crashedHere(pin: RuntimePin | undefined, cards: GpuFacts[], driver: string | null): string {
  const nv = cards.filter(g => g.vendor === 'nvidia' && !g.integrated);
  if (!nv.length) return '';
  const hit = (pin?.cuda?.crashedOn ?? []).find(t => nv.some(g => !!g.cc && t.cc.includes(g.cc)) && (!driver || driverAtLeast(driver, t.driver)));
  return hit ? `${hit.why} (seen on ${hit.card}, driver ${hit.driver} or newer)` : '';
}

/**
 * What to say when this PC has a graphics card of its own but no runner that can use it, so everything runs on the CPU
 * (an older zip carried only the CPU runners). Empty when a card runner is there, or the PC has no card of its own.
 */
/**
 * Said when an NVIDIA card is in compute-only mode (TCC) and the runner for `what` is not CUDA (`usesCuda` false): the
 * Vulkan runner cannot see that card, so it runs elsewhere (another chip, or the CPU). With the command that changes it.
 */
export function tccNote(gpus: GpuFacts[], usesCuda: boolean, what: 'chat' | 'pictures'): string {
  if (usesCuda) return '';
  const cards = gpus.filter(g => g.vendor === 'nvidia' && g.tcc);
  if (!cards.length) return '';
  const c = cards[0];
  return `${c.name ?? 'An NVIDIA card'} is in compute-only mode (TCC): the CUDA runners can use it, but the Vulkan runner ${what === 'pictures' ? 'for pictures ' : ''}cannot see it, so ${what} run${what === 'chat' ? 's' : ''} elsewhere. To change it: open a command window as administrator, run nvidia-smi -i ${c.smiIndex ?? 0} -dm WDDM, then restart the PC.${cards.length > 1 ? ` (${cards.length} cards here are in TCC mode: change each by its number.)` : ''}`;
}

/**
 * Said before a CUDA start when `pin` has no code made for this PC's NVIDIA cards, only PTX the driver compiles at the
 * first start (a Pascal card on CUDA 12.4: minutes). The driver keeps what it compiled (the runner's code cache is
 * 4 GB: worker.ts runnerEnv), so later starts are quick. '' when it has code made for them, or a card's level is unknown.
 */
export function firstStartNote(pin: RuntimePin | undefined, gpus: GpuFacts[]): string {
  if (!pin?.cuda) return '';
  const cards = gpus.filter(g => g.vendor === 'nvidia' && !g.integrated);
  if (!cards.length || !cards.every(g => codeFor(pin, g.cc) === 'jit')) return '';
  return `The first start on the ${cards.map(g => g.name).join(' and ')} compiles the CUDA runner's code for ${cards.length > 1 ? 'them' : 'it'} (a few minutes, once): later starts are quick.`;
}

/** The runners the Models page downloads: the card ones (CUDA, Vulkan, ROCm); the CPU ones come with TOMLIN. */
export const pageDownloads = (pin: { engine: string; device: string } | undefined) => pin?.device === 'cuda' || pin?.device === 'vulkan' || pin?.device === 'rocm';

export function missingCardRunner(engine: Engine, gpus: { name: string; integrated: boolean }[], installed: (device: Device) => boolean): string {
  const card = gpus.find(g => !g.integrated);
  if (!card || installed('vulkan') || installed('cuda') || installed('rocm')) return '';
  return `This PC has ${card.name}, but no runner for it is installed (${RUNNER_WORD}; this one would use the card), so this runs on the CPU (much slower). To use the card: Models, Model runners: Download the ${engine === 'sd' ? 'picture' : 'chat'} runner for Vulkan, then Connect again (or close TOMLIN, run npm run fetch -- ${engine}-vulkan in its folder, and start it again).`;
}
