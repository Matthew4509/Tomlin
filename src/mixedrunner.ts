// The mixed runner (src/devices.ts mixedIds): the CUDA build's files with the Vulkan engine beside them, in a folder of
// its own next to the CUDA one. Never in the CUDA folder itself: a CUDA start that names no cards would then also list
// the NVIDIA card again through Vulkan, and llama.cpp would spread the model over the same card twice. The files are
// linked, not copied (the CUDA build is about 1.2 GB), and made again when either build changes. Both builds must be
// the same llama.cpp build: an engine file of another build does not fit the base files beside it.
import { copyFile, link, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { VULKAN_ENGINE } from './devices.ts';

/** Written last in the mixed folder: which two builds it was made from. */
export const MIXED_MARK = 'mixed.json';

/** The mixed folder for the CUDA runner in `cudaDir`. */
export const mixedDirOf = (cudaDir: string) => `${cudaDir}-and-vulkan`;

export interface MixedFrom {
  /** The CUDA runner's program (llama-server.exe) and its llama.cpp build ("b11284"). */
  cudaExe: string;
  cudaBuild: string;
  /** The Vulkan runner's program and build. */
  vulkanExe: string;
  vulkanBuild: string;
}

/** Why the two cannot be put together ('' when they can). */
export function mixedWhy(f: MixedFrom): string {
  if (!f.cudaBuild || !f.vulkanBuild) return 'the llama.cpp build of the CUDA or Vulkan runner is not known';
  if (f.cudaBuild !== f.vulkanBuild) return `the CUDA runner is llama.cpp ${f.cudaBuild} and the Vulkan runner ${f.vulkanBuild}: they must be the same build`;
  return '';
}

const made = new Map<string, Promise<string>>();

/**
 * The mixed runner's program, made the first time it is asked for (and again when a build changed); the reason in
 * words when it cannot be made. Kept per pair, so each start asks the disk nothing more.
 */
export function mixedExe(f: MixedFrom): Promise<{ exe: string } | { why: string }> {
  const why = mixedWhy(f);
  if (why) return Promise.resolve({ why });
  const key = `${f.cudaExe}|${f.cudaBuild}|${f.vulkanExe}|${f.vulkanBuild}`;
  let p = made.get(key);
  if (!p) {
    p = makeMixed(f);
    made.set(key, p);
    p.catch(() => made.delete(key));
  }
  return p.then(exe => ({ exe }), (e: Error) => ({ why: `the mixed runner could not be made (${e.message})` }));
}

async function makeMixed(f: MixedFrom): Promise<string> {
  const from = dirname(f.cudaExe);
  const dir = mixedDirOf(from);
  const exe = join(dir, basename(f.cudaExe));
  const mark = JSON.stringify({ cuda: f.cudaBuild, vulkan: f.vulkanBuild, from });
  const was = await readFile(join(dir, MIXED_MARK), 'utf8').catch(() => '');
  if (was === mark && (await stat(exe).catch(() => null))) return exe;
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  for (const n of await readdir(from)) {
    const s = await stat(join(from, n));
    if (!s.isFile() || n === VULKAN_ENGINE) continue;
    // A link where the disk allows it (same drive), else a copy.
    await link(join(from, n), join(dir, n)).catch(() => copyFile(join(from, n), join(dir, n)));
  }
  await copyFile(join(dirname(f.vulkanExe), VULKAN_ENGINE), join(dir, VULKAN_ENGINE));
  await writeFile(join(dir, MIXED_MARK), mark);
  return exe;
}
