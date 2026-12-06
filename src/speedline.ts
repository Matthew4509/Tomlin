// The speed line: one plain line in the log for each answer a model wrote on this PC, with llama.cpp's own timings
// summed over every round of the answer (a round of tool calls is a round of its own), so a slow answer can be told
// apart: reading the prompt, or writing. Only numbers and the model's name, never the prompt, a file or an answer.
// The speed test and the speed finder write the same line (kind "test"). Tested in test/speedline.test.ts.

/** One round's figures from llama.cpp's `timings`; a figure it did not send is 0. */
export interface RoundTimes {
  /** Tokens of the prompt read this round (not those reused from the cache). */
  readN: number;
  readMs: number;
  /** Tokens reused from the cache (cache_n; 0 when not sent). */
  cached: number;
  writeN: number;
  writeMs: number;
}

/** The figures of every round of one answer, summed: what travels back to the PC that asked. */
export interface RoundsSummary {
  rounds: number;
  readTokens: number;
  readSeconds: number;
  cached: number;
  writeTokens: number;
  writeSeconds: number;
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** One round's figures from a `timings` object (null when it is not one, or holds nothing of use). */
export function roundOf(timings: unknown): RoundTimes | null {
  if (!timings || typeof timings !== 'object') return null;
  const t = timings as Record<string, unknown>;
  const r = { readN: num(t.prompt_n), readMs: num(t.prompt_ms), cached: num(t.cache_n), writeN: num(t.predicted_n), writeMs: num(t.predicted_ms) };
  // A runner that gave speeds but not times: the time is worked out from them.
  if (!r.readMs && r.readN && num(t.prompt_per_second)) r.readMs = (r.readN / num(t.prompt_per_second)) * 1000;
  if (!r.writeMs && r.writeN && num(t.predicted_per_second)) r.writeMs = (r.writeN / num(t.predicted_per_second)) * 1000;
  return r.readN || r.writeN || r.cached ? r : null;
}

/** The rounds added together (null when there are none). */
export function sumRounds(rounds: readonly RoundTimes[]): RoundsSummary | null {
  if (!rounds.length) return null;
  const add = (k: keyof RoundTimes) => rounds.reduce((s, r) => s + (r[k] || 0), 0);
  const sec = (ms: number) => Math.round(ms / 100) / 10;
  return { rounds: rounds.length, readTokens: Math.round(add('readN')), readSeconds: sec(add('readMs')), cached: Math.round(add('cached')), writeTokens: Math.round(add('writeN')), writeSeconds: sec(add('writeMs')) };
}

/** A summary as it arrives from a linked PC (null when it is not one; every figure a plain number). */
export function cleanRounds(x: unknown): RoundsSummary | null {
  if (!x || typeof x !== 'object') return null;
  const o = x as Record<string, unknown>;
  const n = (v: unknown) => Math.round(num(v));
  const s = (v: unknown) => Math.round(num(v) * 10) / 10;
  const r = { rounds: n(o.rounds), readTokens: n(o.readTokens), readSeconds: s(o.readSeconds), cached: n(o.cached), writeTokens: n(o.writeTokens), writeSeconds: s(o.writeSeconds) };
  return r.rounds && (r.readTokens || r.writeTokens) ? r : null;
}

const grouped = (n: number) => Math.round(n).toLocaleString('en-GB');
const rate = (n: number, seconds: number) => (n > 0 && seconds > 0 ? Math.round((n / seconds) * 10) / 10 : 0);
const seconds = (s: number) => (s >= 100 ? String(Math.round(s)) : String(Math.round(s * 10) / 10));

/** A model's name for the line: no folder, no .gguf, at most 40 characters. */
export function modelWord(model: string): string {
  const name = model.split(/[\\/]/).pop()!.replace(/\.gguf$/i, '').trim() || 'model';
  return name.length > 40 ? `${name.slice(0, 40)}…` : name;
}

/**
 * The log line's text (the log adds the time and "[speed]"): what was read and written, how fast, and what the runner was
 * given. `kind`: "answer" for a chat answer, "test" for the speed test or the speed finder. A missing figure is left out.
 */
export function speedLine(o: { model: string; kind?: 'answer' | 'test'; sum: RoundsSummary; ctx?: number; tools?: number; systemChars?: number; promptChars?: number; label?: string }): string {
  const s = o.sum;
  const parts: string[] = [];
  if (s.rounds > 1) parts.push(`${s.rounds} rounds`);
  const readRate = rate(s.readTokens, s.readSeconds);
  parts.push(`read ${grouped(s.readTokens)} tokens${s.cached ? ` (${grouped(s.cached)} reused)` : ''}${s.readSeconds ? ` in ${seconds(s.readSeconds)} s` : ''}${readRate ? ` (${grouped(readRate)} t/s)` : ''}`);
  const writeRate = rate(s.writeTokens, s.writeSeconds);
  parts.push(`wrote ${grouped(s.writeTokens)} tokens${s.writeSeconds ? ` in ${seconds(s.writeSeconds)} s` : ''}${writeRate ? ` (${writeRate} t/s)` : ''}`);
  if (o.ctx && o.ctx > 0) parts.push(`context ${grouped(o.ctx)}`);
  if (o.tools !== undefined) parts.push(`${o.tools} tool${o.tools === 1 ? '' : 's'}`);
  if (o.systemChars !== undefined) parts.push(`system ${grouped(o.systemChars)} chars`);
  if (o.promptChars !== undefined) parts.push(`prompt ${grouped(o.promptChars)} chars`);
  return `${modelWord(o.model)}${o.label ? ` ${o.label}` : ''} ${o.kind ?? 'answer'}: ${parts.join(' · ')}`;
}

/**
 * One speed-finder question's line in the log, in the same words as an answer's (kind "test"), with its prompt length and the
 * context the runner holds. `read`: the context size, given by the caller (src/engine.ts contextOf); never throws.
 */
export function testLineOf(o: { model: string; question: string; json: unknown; promptChars: number; ctx?: number }): string | null {
  const sum = sumRounds([roundOf((o.json as { timings?: unknown } | null)?.timings)].filter((r): r is RoundTimes => !!r));
  return sum ? speedLine({ model: o.model, kind: 'test', label: `(${o.question})`, sum, ...(o.ctx ? { ctx: o.ctx } : {}), promptChars: o.promptChars }) : null;
}
