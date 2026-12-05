// A guessing model to download for the speed finder (PLAN-GUESSER-DOWNLOAD.md): a model with no guesser on its PC is
// offered a small one of its own family, from a short list of known pairs, looked up on Hugging Face when offered.
// Nothing is downloaded without {yes: true} and the size the window showed. Whether it really guesses for the model
// (the same words list) is checked once it is here (src/runset.ts guessersFor): one that does not match is said so.
// After a test it did not win, the window offers to delete it again (dropOffer), so a PC does not fill up with them.
// Tested in test/guesserget.test.ts.
import { join } from 'node:path';
import { readData, updateData } from '../atomic.ts';
import type { HfLookup } from '../download.ts';
import { HOME, chatModels } from './core.ts';
import { getHf, lookCached } from './hf.ts';

const GB = 2 ** 30;
const GOT = join(HOME.data, 'guessers-got.json');
export const GUESSER_NAME = 'A guessing model to download';

/**
 * Small models known to guess for a family (by the model's file name), first match wins. A family with none here
 * (Qwen 4 in Dec 2026: no small Qwen 4 exists, and it has a words list of its own) gets no offer, said so.
 */
export const GUESSERS: { family: RegExp; repo: string }[] = [
  { family: /^qwen3\.[5-9]/i, repo: 'unsloth/Qwen3.5-0.8B-GGUF' },
  { family: /^qwen3-/i, repo: 'unsloth/Qwen3-0.6B-GGUF' },
  { family: /^gemma-3-/i, repo: 'unsloth/gemma-3-270m-it-GGUF' },
  { family: /^(meta-)?llama-3/i, repo: 'unsloth/Llama-3.2-1B-Instruct-GGUF' },
  { family: /^lfm2/i, repo: 'unsloth/LFM2.5-230M-GGUF' },
];

/** A model too small to gain from a guesser (its own writing is fast already): no offer. */
export const SMALLEST_GUESSED = 3 * GB;
/** The most a guesser may weigh against the model: a quarter (a bigger one costs more than it gains). */
const MOST_SHARE = 0.25;

/** The known guesser repo for a model's file name, or null. */
export function guesserRepo(name: string): string | null {
  const base = name.split(/[\\/]/).pop() ?? name;
  return GUESSERS.find(g => g.family.test(base))?.repo ?? null;
}

/** Which file of the guesser's repo: Q8_0, else Q4_K_M, else the smallest; none over a quarter of the model. */
export function pickGuesserFile(files: { name: string; bytes: number }[], modelBytes: number): { name: string; bytes: number } | null {
  const fits = files.filter(f => f.bytes <= modelBytes * MOST_SHARE && !/mmproj|bf16|f16|f32/i.test(f.name));
  return fits.find(f => /(^|[-_.])Q8_0$/i.test(f.name)) ?? fits.find(f => /(^|[-_.])Q4_K_M$/i.test(f.name)) ?? [...fits].sort((a, b) => a.bytes - b.bytes)[0] ?? null;
}

export interface GuesserOffer {
  repo: string;
  rev: string;
  licence: string;
  file: { name: string; bytes: number };
  /** This PC has the file already (it was not taken as a guesser: its words list differs, or it is too big). */
  have: string | null;
}

/** The offer for one model (null, with `why` for the "Not tried" list, when there is none). */
export async function guesserOffer(o: { name: string; bytes: number }, look: (repo: string) => Promise<HfLookup> = lookCached): Promise<{ offer: GuesserOffer | null; why: string }> {
  if (o.bytes < SMALLEST_GUESSED) return { offer: null, why: '' };
  const repo = guesserRepo(o.name);
  if (!repo) return { offer: null, why: 'no small model of its family is known to TOMLIN, so none can be offered to download' };
  let l: HfLookup;
  try {
    l = await look(repo);
  } catch (e) {
    return { offer: null, why: `Hugging Face could not be asked for one (${(e as Error).message.replace(/\.$/, '')})` };
  }
  const pick = pickGuesserFile(l.models.map(m => ({ name: m.name, bytes: m.bytes })), o.bytes);
  if (!pick) return { offer: null, why: `${repo} has no file small enough to guess for it (a quarter of its size at most)` };
  const m = l.models.find(x => x.name === pick.name)!;
  const here = m.files.every(f => chatModels.has(f.path)) ? chatModels.list().find(x => x.where !== 'ollama' && x.file.toLowerCase().endsWith(m.files[0].path.split('/').pop()!.toLowerCase())) : undefined;
  if (here) return { offer: null, why: `${pick.name} is on this PC, but it cannot guess for this model (its words list differs)` };
  return { offer: { repo: l.repo, rev: l.rev, licence: l.licence, file: pick, have: null }, why: '' };
}

/** The offer as the finder window shows it. */
export const guesserView = (x: GuesserOffer) => ({ name: GUESSER_NAME, file: x.file.name, bytes: x.file.bytes, repo: x.repo, rev: x.rev, licence: x.licence });

/** Guessers the finder downloaded, by file name: for which model, and when. */
type Got = Record<string, { for: string; at: string }>;
const got = async (): Promise<Got> => {
  const j = await readData<Got>(GOT, {});
  return j && typeof j === 'object' ? j : {};
};

/**
 * The download, on the owner's press only: {yes: true} and the same repo, file and size as the offer the window showed
 * (worked out again, so a changed offer is not downloaded). Kept in data/guessers-got.json for the delete offer after.
 */
export async function getGuesser(b: Record<string, unknown>, offer: GuesserOffer | null, modelId: string): Promise<{ status: number; body: Record<string, unknown> }> {
  if (b.yes !== true) return { status: 400, body: { error: 'Nothing was downloaded: the download starts only from its Download button, with its size shown.' } };
  if (!offer || offer.repo !== b.repo || offer.file.name !== b.name || offer.file.bytes !== Number(b.bytes)) return { status: 409, body: { error: 'The guessing model on offer changed since the window was opened (or there is none now). Nothing was downloaded: open Find the fastest setup again to see the offer as it is now.' } };
  const r = await getHf(offer.repo, offer.rev, offer.file.name);
  if (r.status !== 200) return { status: r.status, body: r.json as Record<string, unknown> };
  await updateData<Got>(GOT, {}, now => ({ ...now, [offer.file.name]: { for: modelId, at: new Date().toISOString() } }), 2);
  const waits = Number((r.json as { place?: number }).place) > 0;
  return { status: 200, body: { said: `${waits ? 'Added to the downloads list' : 'Downloading'} ${offer.file.name} (${(offer.file.bytes / GB).toFixed(1)} GB). Once it is here, start the test: it tries the model with it guessing. If it does not make it faster, the test offers to delete it again.` } };
}

/** The last test's best row, as the delete offer reads it. */
export interface LastRun { at: string; best: string | null; rows: { id: string; run: { draft?: string } }[] }

/**
 * A guesser the finder downloaded for `modelId` that the last test (after the download) did not pick: offered for
 * deletion, with its size. Null when there is none, it won, or no test ran since.
 */
export async function dropOffer(modelId: string, last: LastRun | null, have: { id: string; file: string; bytes: number }[] = chatModels.list().filter(m => m.where !== 'ollama')): Promise<{ id: string; name: string; bytes: number } | null> {
  if (!last) return null;
  const mine = Object.entries(await got()).filter(([, g]) => g.for === modelId && Date.parse(last.at) > Date.parse(g.at));
  for (const [name] of mine) {
    const m = have.find(x => (x.file.split('/').pop() ?? '').replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/i, '').toLowerCase() === name.toLowerCase());
    if (!m) continue;
    const best = last.rows.find(r => r.id === last.best);
    if (best?.run.draft === m.id) continue;
    return { id: m.id, name, bytes: m.bytes };
  }
  return null;
}

/** The record of a guesser dropped (deleted) or kept by the owner, so it is not offered again. */
export async function forgetGot(name: string): Promise<void> {
  await updateData<Got>(GOT, {}, now => Object.fromEntries(Object.entries(now).filter(([k]) => k.toLowerCase() !== name.toLowerCase())), 2);
}
