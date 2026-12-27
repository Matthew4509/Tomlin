// Newer llama.cpp runners: the newest build llama.cpp has put on GitHub, offered beside the runners TOMLIN pins
// (runtimes.json), for a model only a newer build reads. llama.cpp publishes each build as a GitHub pre-release tagged
// bNNNNN (its "latest release" is something else), every file with its SHA-256 and size. One extra pin per device
// (llama-latest-cpu, -vulkan, -cuda) is kept in the data folder (runtimes-latest.json) and joins the pinned runners at
// start; it downloads and is checked by SHA-256 as a pinned one is. The shipped pins are never changed or removed.
// Plain parts only: the release list, the hardware and the shipped pins are handed in (src/server/runnerlatest.ts asks).
import { buildOf, cudaOrder, pinWhy, type Device, type GpuFacts, type RuntimePin } from './runtimes.ts';

/** Where llama.cpp's releases are listed (newest first). */
export const RELEASES_URL = 'https://api.github.com/repos/ggml-org/llama.cpp/releases?per_page=10';
/** Every file of a latest runner must come from here. */
export const DOWNLOAD_FROM = 'https://github.com/ggml-org/llama.cpp/releases/download/';

// No latest ROCm runner is offered (DEVICES below leaves it out): its id is here only so every device has one.
export const LATEST_IDS: Record<Device, string> = { cpu: 'llama-latest-cpu', vulkan: 'llama-latest-vulkan', cuda: 'llama-latest-cuda', rocm: 'llama-latest-rocm' };
export const LATEST_ID = /^llama-latest-(cpu|vulkan|cuda)$/;
export const isLatestId = (id: string): boolean => LATEST_ID.test(id);
export const DEVICES: Device[] = ['cpu', 'vulkan', 'cuda'];

/** What every latest runner's name ends with, so no one takes it for one TOMLIN's maker tried. */
export const NOT_TRIED = '(latest from llama.cpp, not tried by TOMLIN\'s maker)';

export interface ReleaseFile {
  name: string;
  url: string;
  bytes: number;
  sha256: string;
}
export interface Release {
  build: string;
  published: string;
  files: ReleaseFile[];
}

const buildNumber = (b: string): number => Number(/^b(\d+)$/.exec(b)?.[1] ?? 0);

/**
 * One file of a release, or null when it cannot be trusted: no "sha256:" digest, no size, or an address that is not
 * llama.cpp's own download place for that build.
 */
export function fileOf(asset: unknown, build: string): ReleaseFile | null {
  const a = asset as Record<string, unknown> | null;
  if (!a || typeof a !== 'object') return null;
  const name = String(a.name ?? '');
  const url = String(a.browser_download_url ?? '');
  const sha = /^sha256:([0-9a-f]{64})$/i.exec(String(a.digest ?? ''))?.[1]?.toLowerCase();
  const bytes = Number(a.size);
  if (!sha || !Number.isSafeInteger(bytes) || bytes <= 0) return null;
  if (!/^[\w.-]+\.zip$/.test(name) || url !== `${DOWNLOAD_FROM}${build}/${name}`) return null;
  return { name, url, bytes, sha256: sha };
}

/**
 * The newest build in GitHub's release list: not a draft, tagged bNNNNN (other tags are not llama.cpp builds), its
 * files kept only when they can be trusted (fileOf). Null when the list has none.
 */
export function newestRelease(list: unknown): Release | null {
  if (!Array.isArray(list)) return null;
  let best: Release | null = null;
  for (const r of list as Record<string, unknown>[]) {
    const tag = String(r?.tag_name ?? '');
    if (r?.draft === true || !/^b\d+$/.test(tag)) continue;
    if (best && buildNumber(tag) <= buildNumber(best.build)) continue;
    const files = (Array.isArray(r.assets) ? r.assets : []).map(a => fileOf(a, tag)).filter((f): f is ReleaseFile => !!f);
    best = { build: tag, published: String(r.published_at ?? ''), files };
  }
  return best;
}

const part = (f: ReleaseFile) => ({ url: f.url, bytes: f.bytes, sha256: f.sha256 });
const minor = (v: string) => Number(v.split('.')[1] ?? 0);

/**
 * The CUDA facts a latest CUDA build of `version` gets, so pinWhy and cudaOrder keep working: those of the shipped pin of
 * the same CUDA major.minor, else the nearest minor of the same major (CUDA 12.x: the shipped 12.4 pin's), newest build
 * first. What was tried or seen to crash on a shipped build is its own, so it is not copied. Null when no shipped pin is
 * of that major.
 */
export function cudaFactsFor(version: string, shipped: Record<string, RuntimePin>): RuntimePin['cuda'] | null {
  const major = version.split('.')[0];
  const same = Object.entries(shipped)
    .filter(([id, p]) => !isLatestId(id) && p.engine === 'llama' && p.device === 'cuda' && p.cuda && p.cuda.version.split('.')[0] === major)
    .map(([, p]) => p)
    .sort((a, b) => Math.abs(minor(a.cuda!.version) - minor(version)) - Math.abs(minor(b.cuda!.version) - minor(version)) || buildNumber(buildOf(b.name)) - buildNumber(buildOf(a.name)));
  const c = same[0]?.cuda;
  if (!c) return null;
  return { version, native: [...c.native], ptx: [...c.ptx], driver: c.driver, ...(c.jitDriver ? { jitDriver: c.jitDriver } : {}) };
}

const licenceOf = (shipped: Record<string, RuntimePin>, device: Device, fallback: string) => Object.entries(shipped).find(([id, p]) => !isLatestId(id) && p.engine === 'llama' && p.device === device)?.[1].licence ?? fallback;

/**
 * The Windows (x64) runners a release offers, made like the shipped pins: the CPU one, the Vulkan one, and one per CUDA
 * version it carries (the build's zip and its CUDA runtime zip). A CUDA version no shipped pin has facts for is left out.
 */
export function pinsOfRelease(rel: Release, shipped: Record<string, RuntimePin>): { cpu?: RuntimePin; vulkan?: RuntimePin; cuda: RuntimePin[] } {
  const b = rel.build;
  const file = (name: string) => rel.files.find(f => f.name === name);
  const out: { cpu?: RuntimePin; vulkan?: RuntimePin; cuda: RuntimePin[] } = { cuda: [] };
  const cpu = file(`llama-${b}-bin-win-cpu-x64.zip`);
  if (cpu) out.cpu = { engine: 'llama', device: 'cpu', name: `llama.cpp ${b}, CPU ${NOT_TRIED}`, licence: licenceOf(shipped, 'cpu', 'MIT'), parts: [part(cpu)] };
  const vulkan = file(`llama-${b}-bin-win-vulkan-x64.zip`);
  if (vulkan) out.vulkan = { engine: 'llama', device: 'vulkan', name: `llama.cpp ${b}, Vulkan ${NOT_TRIED}`, licence: licenceOf(shipped, 'vulkan', 'MIT'), parts: [part(vulkan)] };
  const cudaName = new RegExp(`^llama-${b}-bin-win-cuda-(\\d+\\.\\d+)-x64\\.zip$`);
  for (const f of rel.files) {
    const version = cudaName.exec(f.name)?.[1];
    if (!version) continue;
    const runtime = file(`cudart-llama-bin-win-cuda-${version}-x64.zip`);
    const cuda = cudaFactsFor(version, shipped);
    if (!runtime || !cuda) continue;
    out.cuda.push({ engine: 'llama', device: 'cuda', name: `llama.cpp ${b}, CUDA ${version} ${NOT_TRIED}`, licence: licenceOf(shipped, 'cuda', "MIT; CUDA runtime under NVIDIA's licence"), cuda, parts: [part(f), part(runtime)] });
  }
  return out;
}

/**
 * The latest runner per device this PC can use: the CPU one always; the Vulkan one when it has a graphics chip; of the
 * CUDA ones, those pinWhy says nothing against, best first by cudaOrder (the same rules as the shipped CUDA pins).
 */
export function pinsForPc(offered: ReturnType<typeof pinsOfRelease>, gpus: GpuFacts[], driver: string | null, platform: string = process.platform): Partial<Record<Device, RuntimePin>> {
  const out: Partial<Record<Device, RuntimePin>> = {};
  if (offered.cpu) out.cpu = offered.cpu;
  if (offered.vulkan && gpus.length) out.vulkan = offered.vulkan;
  if (offered.cuda.length) {
    const pins = Object.fromEntries(offered.cuda.map((p, i) => [`c${i}`, p]));
    const best = cudaOrder(pins, 'llama', gpus, driver).find(id => !pinWhy(pins[id], gpus, driver, 'This PC', [], platform));
    if (best) out.cuda = pins[best];
  }
  return out;
}

/** True when build `build` is newer than every build in `have` ("b13526" against ["b13023", ""]). */
export const newerThan = (build: string, have: string[]): boolean => buildNumber(build) > Math.max(0, ...have.map(buildNumber));

/** What is kept in the data folder: the latest pins installed here, and the devices whose latest runner is used first. */
export interface LatestFile {
  pins: Record<string, RuntimePin>;
  use: Partial<Record<Device, boolean>>;
}

/** A pin as it may be kept: its files from llama.cpp's own place, each with a size and a SHA-256. */
export function pinOk(id: string, p: unknown): p is RuntimePin {
  const pin = p as RuntimePin | null;
  const device = LATEST_ID.exec(id)?.[1];
  return !!pin && !!device && pin.engine === 'llama' && pin.device === device && typeof pin.name === 'string' && !!buildOf(pin.name) && typeof pin.licence === 'string'
    && Array.isArray(pin.parts) && pin.parts.length > 0
    && pin.parts.every(x => typeof x?.url === 'string' && x.url.startsWith(DOWNLOAD_FROM) && /^[0-9a-f]{64}$/.test(String(x.sha256)) && Number.isSafeInteger(x.bytes) && x.bytes > 0)
    && (device !== 'cuda' || (!!pin.cuda && typeof pin.cuda.version === 'string' && Array.isArray(pin.cuda.native) && Array.isArray(pin.cuda.ptx)));
}

/** runtimes-latest.json read back: anything that is not a latest pin made as above is left out. Missing or damaged: nothing. */
export function readLatest(text: string): LatestFile {
  let f: { pins?: Record<string, unknown>; use?: Record<string, unknown> } = {};
  try {
    f = JSON.parse(text) ?? {};
  } catch {
    // Damaged: as if there were none.
  }
  const pins: Record<string, RuntimePin> = {};
  for (const [id, p] of Object.entries(f.pins ?? {})) if (pinOk(id, p)) pins[id] = p;
  const use: Partial<Record<Device, boolean>> = {};
  for (const d of DEVICES) if (f.use?.[d] === true && pins[LATEST_IDS[d]]) use[d] = true;
  return { pins, use };
}

/** Puts the latest pins into the runner list: every older latest pin taken out first, every shipped pin left as it is. */
export function mergeLatest(pins: Record<string, RuntimePin>, latest: Record<string, RuntimePin>): void {
  for (const id of Object.keys(pins)) if (isLatestId(id)) delete pins[id];
  for (const [id, p] of Object.entries(latest)) if (isLatestId(id)) pins[id] = p;
}

/** A device's order with its latest runner first, when it is to be used first and is in that order at all. */
export function latestFirst(ids: string[], device: Device, use: Partial<Record<Device, boolean>>): string[] {
  const id = LATEST_IDS[device];
  return use[device] && ids.includes(id) ? [id, ...ids.filter(x => x !== id)] : ids;
}

/** Said when a newer kind of model could be read by a newer llama.cpp runner. */
export const LATEST_POINTER = 'A newer llama.cpp runner may read it: Updates, Newer llama.cpp runners.';
