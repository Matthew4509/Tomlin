// Models that only a newer llama.cpp build can read. Qwen 4 (Dec 2026) loads its layers in b12250 but its word-piece
// splitter is new: b12250 stops with "unknown pre-tokenizer type: 'qwen4'", and support came in b12977 (4 Dec 2026).
// Such a model goes straight to an installed runner that new, or is refused before the start with the runner to install.
import { readHeader } from './gguf.ts';
import { buildOf, type Device, type RuntimePin } from './runtimes.ts';

/** The oldest llama.cpp build that reads a model, by the header's tokenizer.ggml.pre and general.architecture. */
export const NEEDS: { pre: Record<string, string>; arch: Record<string, string> } = {
  pre: { qwen4: 'b12977' },
  arch: {},
};

/** The build number ("b12977" gives 12977; 0 when it is not a build name). */
export const buildNo = (build: string): number => Number(/^b(\d+)$/.exec(build)?.[1] ?? 0);

/** The oldest build that reads a model with this header, or '' when any of TOMLIN's runners does. */
export function buildNeeded(h: { pre?: string; arch?: string }): string {
  const got = [NEEDS.pre[h.pre ?? ''], NEEDS.arch[h.arch ?? '']].filter(Boolean) as string[];
  return got.sort((a, b) => buildNo(b) - buildNo(a))[0] ?? '';
}

const read = new Map<string, Promise<string>>();
/** The build a model file needs ('' for any, or when its header cannot be read: the start then says what went wrong). */
export function buildNeededFor(path: string): Promise<string> {
  let p = read.get(path);
  if (!p) {
    p = readHeader(path, k => k === 'tokenizer.ggml.pre' || k === 'general.architecture')
      .then(h => buildNeeded({ pre: String(h.get('tokenizer.ggml.pre') ?? ''), arch: String(h.get('general.architecture') ?? '') }))
      .catch(() => '');
    read.set(path, p);
  }
  return p;
}

export type NeedPick = { pin: string } | { install: string } | { none: true };

/**
 * The chat runner for a model that needs `need` or newer: of this PC's runners for `devices` (best device first, each
 * device's own order), the first installed one that new; else the first one that new to install; else none.
 */
export function pinForNeed(pins: Record<string, RuntimePin>, need: string, devices: Device[], order: (d: Device) => string[], installed: (id: string) => boolean): NeedPick {
  const newEnough = devices.flatMap(d => order(d)).filter(id => pins[id]?.engine === 'llama' && buildNo(buildOf(pins[id].name)) >= buildNo(need));
  const have = newEnough.find(installed);
  if (have) return { pin: have };
  return newEnough.length ? { install: newEnough[0] } : { none: true };
}

/** Why a model that needs a newer runner was not started, in plain words ('' when it can start). */
export function needWords(model: string, need: string, pick: NeedPick, pins: Record<string, RuntimePin>): string {
  if ('pin' in pick) return '';
  if ('install' in pick) return `${model} is a newer kind of model: it needs llama.cpp ${need} or newer, and that runner is not installed on this PC. Install "${pins[pick.install].name}" under Models, Model runners, then load it again.`;
  return `${model} is a newer kind of model: it needs llama.cpp ${need} or newer, and none of this PC's runners is that new (the newer runner is for NVIDIA cards only). Pick another model.`;
}
