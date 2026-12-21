// Models that only a newer llama.cpp build can read. Qwen 4 (Dec 2026) loads its layers in b12250 but its word-piece
// splitter is new: b12250 stops with "unknown pre-tokenizer type: 'qwen4'", and support came in b12977 (4 Dec 2026).
// Such a model goes straight to an installed runner that new, or is refused before the start with the runner to install.
import { readHeader } from './gguf.ts';
import { buildOf, type Device, type RuntimePin } from './runtimes.ts';
import { LATEST_POINTER } from './runnerlatest.ts';

/** The oldest llama.cpp build that reads a model, by the header's tokenizer.ggml.pre and general.architecture. */
export const NEEDS: { pre: Record<string, string>; arch: Record<string, string> } = {
  pre: { qwen4: 'b12977' },
  // Inkling 2 Mini: b12250 stops with "unknown model architecture: 'inkling2_loop'"; the b12977 runner has the name in
  // its llama.dll. The build between the two that first read it is not known, so the oldest runner known to is named.
  arch: { inkling2_loop: 'b12977' },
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

/**
 * Learned from a start that failed: a model a runner called too new for it ("unknown model architecture", "unknown
 * pre-tokenizer"), by model id, with the newest build that could not read it. Until TOMLIN starts again, that model
 * goes straight to a newer installed runner, or is refused at once with the words, in place of starting the same old
 * runner again on every ask (one such model was started 8 times in a minute on a linked PC, failing each time).
 */
const tooNew = new Map<string, string>();

/** The model the runner of `build` could not read: kept (the newest such build counts). The kind it named, for the log. */
export function learnTooNew(id: string, build: string, tail = ''): string {
  if (!buildNo(build)) return '';
  const was = tooNew.get(id);
  if (!was || buildNo(build) > buildNo(was)) tooNew.set(id, build);
  return /unknown (?:model )?architecture:?\s*'([^']+)'|unknown pre-tokenizer type:?\s*'([^']+)'/i.exec(tail)?.slice(1).find(Boolean) ?? '';
}

/** The build a model needs, by what its header says (`need`) and what a failed start taught: the newer of the two. */
export function needWith(id: string, need: string): string {
  const failed = tooNew.get(id);
  const after = failed ? `b${buildNo(failed) + 1}` : '';
  return buildNo(after) > buildNo(need) ? after : need;
}

/** For tests: forget what was learned. */
export const forgetTooNew = () => tooNew.clear();

export type NeedPick = { pin: string } | { install: string } | { none: true };

/**
 * The chat runner for a model that needs `need` or newer: of this PC's runners for `devices` (best device first, each
 * device's own order), the first installed card runner that new; else the first card runner that new to install; else
 * the CPU runner that new (b12977, beside the older b11284 one), installed or to install; else none. The CPU runner comes
 * last so a PC with a card is told to install the card's runner, not put on the much slower processor; with no card, Run
 * on: CPU, or only a chip built into the processor, it is the one that reads the model.
 */
export function pinForNeed(pins: Record<string, RuntimePin>, need: string, devices: Device[], order: (d: Device) => string[], installed: (id: string) => boolean): NeedPick {
  const newEnough = devices.flatMap(d => order(d)).filter(id => pins[id]?.engine === 'llama' && buildNo(buildOf(pins[id].name)) >= buildNo(need));
  const card = newEnough.filter(id => pins[id].device !== 'cpu');
  const cpu = newEnough.filter(id => pins[id].device === 'cpu');
  const have = card.find(installed);
  if (have) return { pin: have };
  if (card.length) return { install: card[0] };
  const cpuHave = cpu.find(installed);
  if (cpuHave) return { pin: cpuHave };
  return cpu.length ? { install: cpu[0] } : { none: true };
}

/**
 * Whether a newer llama.cpp runner than any here could be fetched that is at least `need` (src/server/runnerlatest.ts
 * sets it: the newest llama.cpp build on GitHub, asked at most once an hour). False until then, and on Linux.
 */
export const latestHint = { reads: async (_need: string): Promise<boolean> => false };

/**
 * Why a model that needs a newer runner was not started, in plain words ('' when it can start). `latest`: a newer
 * llama.cpp runner could be fetched (latestHint), so the words say where.
 */
export function needWords(model: string, need: string, pick: NeedPick, pins: Record<string, RuntimePin>, linux = false, latest = false): string {
  if ('pin' in pick) return '';
  // On Linux (a Bootable USB stick, or a PC TOMLIN was installed on from one) the runners come with the stick, never
  // from Model runners (those are Windows builds).
  if ('install' in pick && linux) return `${model} is a newer kind of model: it needs llama.cpp ${need} or newer, and this PC's stick does not carry that runner yet. Mint the stick again on your admin PC (Bootable USB) so it carries "${pins[pick.install].name}", start this PC from it, then load the model again.`;
  // The CPU runners come with TOMLIN (tools/pack.ts), never from Model runners: a copy without the newer one is mended.
  if ('install' in pick && pins[pick.install]?.device === 'cpu') return `${model} is a newer kind of model: it needs llama.cpp ${need} or newer, and this copy of TOMLIN lacks the "${pins[pick.install].name}" runner, which comes with TOMLIN. Close TOMLIN, run  npm run fetch -- ${pick.install}  in its folder (or update TOMLIN), start it again, then load the model again.`;
  if ('install' in pick) return `${model} is a newer kind of model: it needs llama.cpp ${need} or newer, and that runner is not installed on this PC. Install "${pins[pick.install].name}" under Models, Model runners, then load it again.`;
  return `${model} is a newer kind of model: it needs llama.cpp ${need} or newer, and none of this PC's runners is that new. ${latest && !linux ? LATEST_POINTER : 'Pick another model.'}`;
}
