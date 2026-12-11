// Microsoft's shader compiler for GPU compute (d3dcompiler_47.dll). TOMLIN does not ship it: Dawn (npm "webgpu",
// src/gpu.ts) compiles with its own dxcompiler.dll, and needs Microsoft's file beside dawn.node only on its fallback
// path (it never uses the copy in Windows' own folder by itself). When this PC's owner turns on "Run GPU compute for
// apps" here and agrees (the page's own window: public/nodes.js), the copy in this PC's own Windows folder
// (C:\Windows\System32, in Windows 8.1, 10 and 11) is copied beside dawn.node. Nothing is downloaded or sent anywhere.
// - The copy is made under a temporary name in that folder, then renamed, so Dawn never finds half a file. A leftover
//   temporary file ends in ".part", which an update and the release zip leave out (src/update.ts SKIP), as is the file.
// - The agreement is kept in this PC's settings (share.json gpuCompilerAgreed, its date). An update or a new install
//   brings a new app folder without the file: the next GPU job copies it again, only with the agreement.
// - Windows only: a Bootable USB stick (Linux) runs Dawn on Vulkan and never copies anything.
// Tested in test/gpucompiler.test.ts.
import { randomBytes } from 'node:crypto';
import { copyFile, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const COMPILER = 'd3dcompiler_47.dll';

/** Where the file comes from and goes: tests point them at temporary folders. */
export interface CompilerPlaces {
  platform: string;
  /** This PC's own Windows copy. */
  system: string;
  /** The folder dawn.node is in. */
  dawn: string;
}

export const compilerPlaces = (): CompilerPlaces => ({
  platform: process.platform,
  system: join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', COMPILER),
  dawn: fileURLToPath(new URL('../node_modules/webgpu/dist/win32-x64/', import.meta.url)),
});

export type Placed = { placed: 'copied' | 'there' } | { placed: 'none'; why: 'not-windows' | 'no-windows-file' | 'failed'; error?: string };

const isFile = (p: string) => stat(p).then(s => s.isFile(), () => false);

/** Puts this PC's Windows copy beside dawn.node when it is not there. Never throws. */
export async function placeCompiler(p: CompilerPlaces): Promise<Placed> {
  if (p.platform !== 'win32') return { placed: 'none', why: 'not-windows' };
  const dest = join(p.dawn, COMPILER);
  if (await isFile(dest)) return { placed: 'there' };
  if (!(await isFile(p.system))) return { placed: 'none', why: 'no-windows-file' };
  const temp = join(p.dawn, `${COMPILER}.${randomBytes(4).toString('hex')}.part`);
  try {
    await copyFile(p.system, temp);
    await rename(temp, dest);
    return { placed: 'copied' };
  } catch (e) {
    await rm(temp, { force: true }).catch(() => undefined);
    // Another start put it there meanwhile: as good as copied.
    if (await isFile(dest)) return { placed: 'there' };
    return { placed: 'none', why: 'failed', error: String((e as Error).message ?? e).slice(0, 200) };
  }
}

/** The words of the page's window, before GPU compute is turned on here. */
export const AGREE_WORDS = 'GPU compute uses Microsoft\'s shader compiler (d3dcompiler_47.dll). TOMLIN copies it from this PC\'s Windows folder into TOMLIN\'s folder. It is Microsoft\'s file and Microsoft\'s terms apply to it.';

/** The settings this touches (share.json). */
export interface GpuAgreeState {
  allow?: Record<string, unknown>;
  /** When this PC's owner agreed (ISO date); none until then. */
  gpuCompilerAgreed?: string;
}

/**
 * The owner pressed "Agree and turn on" (or Agree, with GPU compute on from before): the file is copied, the agreement
 * kept, then GPU compute turned on. GPU compute is turned on even when Windows has no such file (Dawn's own compiler
 * does the work) or the copy failed (the next GPU job tries again). Not on Windows: GPU compute on, nothing copied or kept.
 */
export async function agreeGpu<S extends GpuAgreeState>(s: S, p: CompilerPlaces, now = new Date()): Promise<{ state: S & GpuAgreeState & { allow: Record<string, unknown> }; said: string; placed: Placed }> {
  if (p.platform !== 'win32') return { state: { ...s, allow: { ...s.allow, gpu: true } }, said: '', placed: { placed: 'none', why: 'not-windows' } };
  const placed = await placeCompiler(p);
  const state = { ...s, gpuCompilerAgreed: now.toISOString(), allow: { ...s.allow, gpu: true } };
  const said = placed.placed === 'copied' ? 'Microsoft\'s shader compiler was copied from this PC\'s Windows folder. GPU compute is on.'
    : placed.placed !== 'none' ? 'Microsoft\'s shader compiler is in TOMLIN\'s folder. GPU compute is on.'
    : placed.why === 'no-windows-file' ? 'This PC\'s Windows folder has no d3dcompiler_47.dll, so nothing was copied. GPU compute is on: Dawn\'s own compiler does the work.'
    : `d3dcompiler_47.dll could not be copied (${placed.error ?? 'no reason given'}). GPU compute is on; the next GPU job tries the copy again.`;
  return { state, said, placed };
}

/**
 * Before a GPU job loads Dawn: with the agreement kept and the file gone (an update or a new install), it is copied
 * again. The line for the log, or '' when nothing was done. Without the agreement nothing is ever copied.
 */
export async function compilerBeforeJob(agreed: boolean, p: CompilerPlaces): Promise<string> {
  if (!agreed || p.platform !== 'win32') return '';
  const r = await placeCompiler(p);
  if (r.placed === 'copied') return 'Microsoft\'s shader compiler (d3dcompiler_47.dll) was copied again from this PC\'s Windows folder, as agreed: this app folder did not have it.';
  if (r.placed === 'none' && r.why === 'failed') return `Microsoft's shader compiler (d3dcompiler_47.dll) could not be copied again (${r.error}): GPU jobs use Dawn's own compiler.`;
  return '';
}
