// Talking to the model: how each family of model is asked, and the streaming client for llama.cpp's server (its
// OpenAI-style /v1/chat/completions). The plain functions are tested in test/engine.test.ts.
import { randomBytes } from 'node:crypto';
import { scope, usedFromPieces, usedFromTimings, type Used } from './meter.ts';
import { FREE_ROUNDS, freeRound, growRounds, LOOP_TIMES, roundsLeftLine, toolFailed, warnNow, type Grow, type RoundsEndSaid, type RoundsSeen } from './rounds.ts';
import { plainFault } from './plainfault.ts';
import { runnerHeaders } from './runnerkeys.ts';
import { rulesNow, withRules } from './rules.ts';
import { withPictures, type PicTurn } from './askpics.ts';
import { capPictures, withToolPictures, type ToolPicture } from './toolpics.ts';
import { takesThinkSwitch } from './capabilities.ts';
import { log } from './log.ts';
import { roundOf, speedLine, sumRounds, type RoundsSummary, type RoundTimes } from './speedline.ts';
import { noteSent, sentOf, type SentRecord } from './sentlast.ts';
import { compactWork, foldOverFor, foldWork, MAX_COMPACTS, wasFolded, WORK_FOLD_OVER, workSize } from './workfold.ts';
import { MAX_RAISES } from './ctxraise.ts';
import { deliveryWatch, type DeliveryRead, type Watch } from './delivery.ts';
import { ANY_CALL, TOOL_MARKUP } from './toolmarkup.ts';

export interface ChatTurn {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/** The longest answer, in word-pieces (about 1,500 words), unless the caller asks for another. */
export const MAX_ANSWER = 2048;

/** The most a chat answer may take, whatever the context (about 12,000 words, or a 1,000-line file). */
export const ANSWER_CEILING = 16384;

/**
 * How long a chat answer may run with a context of `ctx` word-pieces: a quarter of it, up to 16K. At the 8K default
 * that is the same 2,048 as before; at 32K it is 8,192 (a 400-line file in one answer). An answer the limit cuts can be
 * continued (the Continue button).
 */
export function answerRoom(ctx: number): number {
  return Math.max(512, Math.min(ANSWER_CEILING, Math.floor((ctx || 8192) / 4)));
}

/**
 * Where reading speeds go: llama.cpp reports how fast it read the prompt with every answer. The server sets this to
 * keep the figure per model on this PC (the context picker shows the time to read a full context from it).
 */
export const readings: {
  seen: ((model: string, tokens: number, perSecond: number) => void) | null;
  /** Every finished answer's speed (src/speed.ts keeps them per model); `quiet` models are being measured some other way. */
  answered: ((model: string, speed: { write: number; tokens: number; read?: number }) => void) | null;
  /** Every answer's usage on this PC (tokens read, written, and the time it worked): src/meter.ts counts it. */
  used: ((model: string, u: Used) => void) | null;
  quiet: Set<string>;
} = { seen: null, answered: null, used: null, quiet: new Set() };

/**
 * How each family of model is asked, from its file name (fine-tunes keep their base model's name in theirs).
 * - Qwen 3 and 3.5: thinking off (it otherwise writes its reasoning first, hidden from the person, and on a slow CPU
 *   that eats the whole allowance); the Qwen team's sampling for answers without thinking (presence penalty 1.5
 *   against endless repetition).
 * - Gemma: trained with no system role, so the instructions go at the top of the first message; Google's top_p, a
 *   little cooler, and a light presence penalty against loops.
 * - Mistral family: its card's low temperature makes chat flat, so a middle value; it takes a system role. It stops at
 *   the next [INST], in case it runs on in the plain format (used when its own template cannot be read).
 * - Anything else: plain, middle-of-the-road settings.
 */
export interface ChatStyle {
  sampling: Record<string, unknown>;
  systemInFirstMessage: boolean;
}

/**
 * Whether a model works an answer out before writing it (Think), from its file name:
 * - 'switch': Qwen 3 and 3.5 think only when asked (Think); Quick asks them not to.
 * - 'always': reasoning models (DeepSeek R1 and its distills, QwQ, Magistral, "Thinking" builds) think whatever is asked.
 * - 'never': the rest, and Qwen 3's "Instruct-2507" builds, answer straight away.
 */
export type Thinks = 'switch' | 'always' | 'never';
/** GLM 4.5 to 4.9 and GLM 5 and later, from the file name ("GLM-4.7-Flash-UD-Q4_K_XL.gguf"). GLM-4 and 4.1 do not think. */
const isGlmHybrid = (model: string): boolean => /(?<![a-z0-9])glm[-_ ]?(?:4[.-][5-9](?![a-z0-9])|[5-9](?:\.\d|[-_. ]))/i.test(model);
/**
 * GLM 5 and later ("GLM-5.3-UD-IQ2_M"). GLM-5.3's template has no off switch: it always opens the working and takes only
 * reasoning_effort (low or high; anything else, enable_thinking included, is Max, which ran 10 minutes an answer).
 */
const isGlm5 = (model: string): boolean => /(?<![a-z0-9])glm[-_ ]?[5-9](?:\.\d|[-_. ])/i.test(model);
/**
 * DeepSeek V3.1 and later (V4-Flash included) are hybrid: their template thinks only when enable_thinking (or thinking)
 * is true, but llama-server sets enable_thinking true unless told, so without the switch they always thought.
 */
const isDeepSeekHybrid = (model: string): boolean => /deepseek[-_ ]?v(?:3[.-][1-9]|[4-9])(?![0-9])/i.test(model);
/**
 * Qwen 3 (3.5, 3.6, 3.8 too) and Qwen 4 ("Qwen4-35B-A3B"): hybrid, thinking only when enable_thinking is true. Qwen 4 was
 * missed, so it was taken for a model that never thinks: Quick never asked it not to, and it thought before every
 * answer with no room kept for it (coding test, 5 Dec 2026). "Qwen4B" is a Qwen 3 4B build, not Qwen 4.
 */
const isQwenHybrid = (model: string): boolean => /qwen3|qwen4(?![0-9]*b)/i.test(model);
/**
 * Gemma 4 (E2B, E4B, 12B, 26B-A4B): hybrid. Its template opens the working (<|think|>) only when enable_thinking is
 * true, and llama-server sets it true unless told. Filed as never thinking, it was never told: it thought before 88% of
 * Quick answers (overnight test, 21 Dec 2026), and Think never really asked it to. Gemma 2, 3 and 3n have no switch,
 * nor a Gemma 3 4B build named "gemma-4b" (medgemma-4b, translategemma-4b): "4" then a size in B is not Gemma 4.
 * The switch sits at the top of the first turn, so moving between Think and Quick in a Gemma 4 chat reads it again.
 */
const isGemma4 = (model: string): boolean => /gemma[-_ ]?4(?![0-9]*b)/i.test(model);
export function thinksOf(model: string): Thinks {
  // GLM 5 and later cannot be stopped (see isGlm5): filed with the always-thinkers, so the working always has room.
  if (isGlm5(model)) return 'always';
  // GLM 4.5 to 4.9 (4.7-Flash included) are hybrid: they think first by default and take enable_thinking to stop.
  // Filed as "never" they got no room for the working, and once it was cut at its limit nothing asked for the answer.
  if (isGlmHybrid(model) || isDeepSeekHybrid(model) || isGemma4(model)) return 'switch';
  if (isQwenHybrid(model)) return /instruct-2507/i.test(model) ? 'never' : /thinking/i.test(model) ? 'always' : 'switch';
  // gpt-oss reasons before every answer and has no off switch (only reasoning_effort): filed with the always-thinkers,
  // so it is given the working's room whatever was chosen.
  if (/deepseek-r1|\bqwq\b|magistral|thinking|reasoning|gpt-oss|[-_.]r1[-_.]/i.test(model)) return 'always';
  return 'never';
}

/**
 * `think`: Think was chosen for this message. A Qwen model is then asked to think, with the Qwen team's sampling for
 * thinking (temperature 0.6, top_p 0.95, top_k 20; the presence penalty stays against loops in small models).
 */
export function chatStyle(model: string, think = false): ChatStyle {
  const style = styleOf(model, think);
  return 'top_k' in style.sampling ? style : { ...style, sampling: { ...style.sampling, top_k: TOP_K } };
}

/**
 * The most likely next words sampling looks at (llama.cpp's long-standing default), always sent. A newer llama.cpp
 * (b12977, the Qwen 4 runner) without it weighed the whole vocabulary for every word: on Worker PC a Qwen 4 chat wrote
 * 7.8 tokens a second against 19 with it (the speed test's chat parts, 6 Dec 2026).
 */
export const TOP_K = 40;

function styleOf(model: string, think: boolean): ChatStyle {
  if (isQwenHybrid(model) && think && thinksOf(model) === 'switch') return { sampling: { temperature: 0.6, top_p: 0.95, top_k: 20, presence_penalty: 1.5, chat_template_kwargs: { enable_thinking: true } }, systemInFirstMessage: false };
  if (isQwenHybrid(model)) return { sampling: { temperature: 0.7, top_p: 0.8, top_k: 20, presence_penalty: 1.5, chat_template_kwargs: { enable_thinking: false } }, systemInFirstMessage: false };
  // GLM 5 and later: the least working on Quick, and high (not the template's Max) on Think. enable_thinking is kept for a
  // GLM 5 whose template does take it.
  if (isGlm5(model)) return { sampling: { temperature: 0.7, top_p: 0.9, presence_penalty: 0.5, chat_template_kwargs: { enable_thinking: think, reasoning_effort: think ? 'high' : 'low' } }, systemInFirstMessage: false };
  if (isGlmHybrid(model)) return { sampling: { temperature: 0.7, top_p: 0.9, presence_penalty: 0.5, chat_template_kwargs: { enable_thinking: think } }, systemInFirstMessage: false };
  if (isDeepSeekHybrid(model)) return { sampling: { temperature: 0.7, top_p: 0.9, presence_penalty: 0.5, chat_template_kwargs: { enable_thinking: think, thinking: think } }, systemInFirstMessage: false };
  if (isGemma4(model)) return { sampling: { temperature: 0.8, top_p: 0.95, top_k: 64, presence_penalty: 0.5, chat_template_kwargs: { enable_thinking: think } }, systemInFirstMessage: true };
  if (/gemma/i.test(model)) return { sampling: { temperature: 0.8, top_p: 0.95, top_k: 64, presence_penalty: 0.5 }, systemInFirstMessage: true };
  if (/mistral|ministral|nemo/i.test(model)) return { sampling: { temperature: 0.7, top_p: 0.95, presence_penalty: 0.5, stop: ['[INST]', '</s>'] }, systemInFirstMessage: false };
  return { sampling: { temperature: 0.7, top_p: 0.9, presence_penalty: 0.5 }, systemInFirstMessage: false };
}

/**
 * A Default hire's model is asked as a plain chat window asks it: no sampling of ours (the model server's and the
 * model's own defaults). Two things stay: Qwen 3's thinking is off unless Think was chosen (thinking spends a lot of
 * the answer allowance on a slow PC before the first word), and Mistral's stop words (a guard, not a style). Gemma still takes any system text in
 * its first message, as its template needs.
 */
export function plainStyle(model: string, think = false): ChatStyle {
  const style = chatStyle(model, think);
  const keep: Record<string, unknown> = {};
  if ('chat_template_kwargs' in style.sampling) keep.chat_template_kwargs = style.sampling.chat_template_kwargs;
  if ('stop' in style.sampling) keep.stop = style.sampling.stop;
  // Not a style but a speed guard: the runner's own sampling otherwise, with top_k always set (TOP_K).
  keep.top_k = TOP_K;
  return { sampling: keep, systemInFirstMessage: style.systemInFirstMessage };
}

/** The turns as `style` needs them: for a model with no system role, the system text leads the first message. */
export function turnsFor(given: ChatTurn[], style: ChatStyle): ChatTurn[] {
  // Two turns in a row from the same side (an answer that was stopped before its first word leaves two of his
  // messages together) are joined: some models' templates (Gemma) refuse anything but strict turn-taking.
  const turns: ChatTurn[] = [];
  // An empty system line (a Default hire's) is not sent at all, as a plain chat window sends none.
  for (const t of given.filter(x => x.role !== 'system' || x.content.trim())) {
    const last = turns.at(-1);
    if (last && last.role === t.role && t.role !== 'system') turns[turns.length - 1] = { ...last, content: `${last.content}\n\n${t.content}` };
    else turns.push(t);
  }
  if (!style.systemInFirstMessage || turns[0]?.role !== 'system') return turns;
  const [system, ...rest] = turns;
  const first = rest.findIndex(t => t.role === 'user');
  if (first < 0) return rest;
  return rest.map((t, i) => (i === first ? { role: 'user' as const, content: `${system.content}\n\n${t.content}` } : t));
}

/** Some models write their reasoning between <think> tags first; people see only the answer. */
/**
 * A tool call a model wrote as text: Qwen's <tool_call>, Qwen3-Coder's <function=…>, Mistral's [TOOL_CALLS], and what is
 * left of Mistral's call when the runner swallows that marker: name[ARGS]{…} (Ministral 3 ended an answer with
 * open_page[ARGS]{"url": "…"}). Also the forms llama.cpp's own parser can fail to read, so they came through as words
 * (tool audit T10): Llama 3's <|python_tag|>, a whole answer that is only {"name": …, "parameters"/"arguments": …},
 * Gemma's ```tool_code block and GPT-OSS's to=functions.name call. Only these are taken out of a last-round answer.
 * The forms are kept once, in src/toolmarkup.ts (CALL_FORMS), and both patterns are built from them there.
 */
export const hasToolMarkup = (text: string): boolean => ANY_CALL.test(text);
/** Shown in place of call markup that was not run (template mode), outside a code block. */
export const UNRUN_CALL = 'The model wrote a tool call that could not be run, so nothing was done.';
export const stripToolMarkup = (text: string): string => text.replace(TOOL_MARKUP, '').replace(/\n{3,}/g, '\n\n').trim();

/** Where the JSON object that opens at `from` in `text` ends (the place after its closing brace); -1 when it never closes. */
function objectEnd(text: string, from: number): number {
  let depth = 0;
  let quoted = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return i + 1;
  }
  return -1;
}

/**
 * The tool calls a Mistral model wrote as text, name[ARGS]{…} (one after another when there are several, each with or
 * without [TOOL_CALLS] before it and a [CALL_ID] inside), read as calls: only for a tool that was offered (`names`), with
 * arguments that are a whole JSON object. `before`: the words written ahead of the first call. A call to an offered tool
 * whose arguments are not whole JSON (never closed, or broken inside) is `broken`, so it is answered "could not be read"
 * and asked for again, as a Qwen model's is (qwenCalls), not left as words in the answer.
 */
export function argsCalls(text: string, names: string[], keep?: (at: number) => boolean): { calls: { id: string; name: string; args: string }[]; before: string; broken?: { id: string; name: string; args: string }[] } {
  const calls: { id: string; name: string; args: string }[] = [];
  const broken: { id: string; name: string; args: string }[] = [];
  let first = -1;
  for (const { index, from, end, name, id } of argsMarks(text, names)) {
    // Quoted (in a code block): not a call, and left as words.
    if (keep && !keep(index)) continue;
    const args = text.slice(from, end);
    if (first < 0) first = index;
    (jsonObject(args) ? calls : broken).push({ id, name, args: jsonObject(args) ? args : args.trim() });
  }
  return { calls, before: first < 0 ? text : text.slice(0, first).replace(/\[TOOL_CALLS\]\s*$/, '').trimEnd(), ...(broken.length ? { broken } : {}) };
}

/** Each name[ARGS]{…} in `text` for an offered tool: where it starts, where its arguments start and end. An unclosed one runs to the end, and is the last. */
function argsMarks(text: string, names: string[]): { index: number; from: number; end: number; name: string; id: string }[] {
  const out: { index: number; from: number; end: number; name: string; id: string }[] = [];
  const mark = /([\w.-]+)(?:\[CALL_ID\](\w*))?\[ARGS\]\s*(?=\{)/g;
  for (let m = mark.exec(text); m; m = mark.exec(text)) {
    if (!names.includes(m[1])) continue;
    const close = objectEnd(text, mark.lastIndex);
    out.push({ index: m.index, from: mark.lastIndex, end: close < 0 ? text.length : close, name: m[1], id: m[2] ?? '' });
    if (close < 0) break;
    mark.lastIndex = close;
  }
  return out;
}

/**
 * The calls (by where they start) that sit inside a code block (``` or ~~~ at the start of a line, closed or not): a
 * call quoted to show what one looks like, not one to run (tool audit T11). A fence inside a call that is not quoted
 * (a saved file that holds code) does not count.
 */
function quotedCalls(text: string, calls: { index: number; end: number }[]): Set<number> {
  const fences = [...text.matchAll(/^[ \t]*(?:```|~~~)/gm)].map(m => m.index ?? 0);
  const quoted = new Set<number>();
  let inside = false;
  let f = 0;
  for (const c of [...calls].sort((a, b) => a.index - b.index)) {
    while (f < fences.length && fences[f] < c.index) {
      inside = !inside;
      f++;
    }
    if (inside) quoted.add(c.index);
    else while (f < fences.length && fences[f] < c.end) f++;
  }
  return quoted;
}

/**
 * Where the calls that end `text` begin: Qwen's markup with nothing but space between them and after the last; -1 when
 * the text does not end with one. In template mode only these are run: one written earlier, with words after it, was
 * quoted ("this is what a call looks like"), not made (tool audit T11).
 */
export function callsAtEnd(text: string): number {
  const blocks = qwenBlocks(text);
  let at = blocks.length - 1;
  if (at < 0 || !onlyMarks(text.slice(blocks[at].end))) return -1;
  while (at > 0 && onlyMarks(text.slice(blocks[at - 1].end, blocks[at].index))) at--;
  return blocks[at].index;
}

/**
 * Nothing but space and stray marks of the format: a closing </tool_call> or </function> left over (Qwen3-Coder writes a
 * bare <function=…> call and then closes it with </tool_call>), or a token of the chat template (<|im_end|>). Not words,
 * so a call followed by them still ends the text (seen on the Z820: 5 of 9 first calls of Qwen3-Coder 30B-A3B never ran).
 */
const onlyMarks = (rest: string): boolean => /^(?:\s|<\/tool_call>|<\/function>|<\|[a-z_]+\|>)*$/.test(rest);

/**
 * DeepSeek's call markup (V3.2 and V4, "DSML"), with its own bar (｜) or a plain one: a <｜DSML｜function_calls> (or
 * tool_calls) block of <｜DSML｜invoke name="…"> calls, each with <｜DSML｜parameter name="…" string="true|false">
 * values (string="true": the words as they are; "false": JSON). When the runner does not read it, it came through as
 * words and the answer ended there with the call shown and not run (seen on the Z820: DeepSeek V4 Flash in Blender).
 */
const DSML_OPEN = /<[｜|]DSML[｜|](?:function_calls|tool_calls)>/g;
const DSML_CLOSE = /<\/[｜|]DSML[｜|](?:function_calls|tool_calls)>/;

/** Each DSML block in `text`: where it starts and ends, and what is inside. An unclosed one runs to the end. */
function dsmlBlocks(text: string): { index: number; end: number; body: string }[] {
  const out: { index: number; end: number; body: string }[] = [];
  const open = new RegExp(DSML_OPEN.source, 'g');
  for (let m = open.exec(text); m; m = open.exec(text)) {
    const from = m.index + m[0].length;
    const close = DSML_CLOSE.exec(text.slice(from));
    const end = close ? from + close.index + close[0].length : text.length;
    out.push({ index: m.index, end, body: text.slice(from, close ? from + close.index : text.length) });
    open.lastIndex = end;
  }
  return out;
}

/**
 * The calls a DeepSeek model wrote in DSML, read as calls: only to an offered tool (`defs`); one to a tool not offered
 * is `missing`; one whose closing </｜DSML｜invoke> never came, or a string="false" value that is not JSON, is `broken`
 * (asked for again). A block inside a code block is quoted and not read (`keep`).
 */
export function dsmlCalls(text: string, defs: unknown[], keep?: (at: number) => boolean): { calls: TextCall[]; before: string; missing?: TextCall[]; broken?: TextCall[] } {
  const props = new Map(defs.flatMap(d => {
    const fn = (d as { function?: { name?: unknown; parameters?: { properties?: Record<string, { type?: unknown }> } } } | null)?.function;
    return typeof fn?.name === 'string' ? [[fn.name, fn.parameters?.properties ?? {}] as const] : [];
  }));
  const calls: TextCall[] = [];
  const missing: TextCall[] = [];
  const broken: TextCall[] = [];
  let first = -1;
  for (const b of dsmlBlocks(text)) {
    if (keep && !keep(b.index)) continue;
    const invoke = /<[｜|]DSML[｜|]invoke\s+name="([\w.-]+)"\s*>([\s\S]*?)(<\/[｜|]DSML[｜|]invoke>|$)/g;
    for (let m = invoke.exec(b.body); m; m = invoke.exec(b.body)) {
      if (!m[0]) break;
      if (first < 0) first = b.index;
      const name = m[1];
      const known = props.get(name);
      const args: Record<string, unknown> = {};
      let bad = !m[3];
      const param = /<[｜|]DSML[｜|]parameter\s+name="([\w.-]+)"(?:\s+string="(true|false)")?\s*>([\s\S]*?)<\/[｜|]DSML[｜|]parameter>/g;
      for (let p = param.exec(m[2]); p; p = param.exec(m[2])) {
        const [, key, isString, value] = p;
        if (isString === 'true') args[key] = value;
        else if (isString === 'false') {
          try {
            args[key] = JSON.parse(value);
          } catch {
            bad = true;
          }
        } else args[key] = typedValue(known?.[key]?.type, value);
      }
      if (!known) missing.push({ id: '', name, args: JSON.stringify(args) });
      else if (bad) broken.push({ id: '', name, args: m[2].trim().slice(0, 2000) });
      else calls.push({ id: '', name, args: JSON.stringify(args) });
      if (!m[3]) break;
    }
  }
  return { calls, before: first < 0 ? text : text.slice(0, first).trimEnd(), ...(missing.length ? { missing } : {}), ...(broken.length ? { broken } : {}) };
}

/**
 * A call in GLM's form, the inside of its <tool_call>: the tool's name, then <arg_key>key</arg_key><arg_value>value</arg_value>
 * pairs, nothing else. A name alone counts only for an offered tool (a word in a tag is not a call). Null when it is
 * not that form (TOMLIN answered these "could not be read" before, so GLM's calls never ran).
 */
function glmCall(body: string, schema: Map<string, unknown>): { name: string; pairs: [string, string][] } | null {
  const head = /^([\w.-]+)\s*/.exec(body);
  if (!head) return null;
  const pairs: [string, string][] = [];
  let at = head[0].length;
  while (at < body.length) {
    if (!body.startsWith('<arg_key>', at)) return null;
    const keyEnd = body.indexOf('</arg_key>', at);
    if (keyEnd < 0) return null;
    const key = body.slice(at + '<arg_key>'.length, keyEnd).trim();
    const v = /^\s*<arg_value>/.exec(body.slice(keyEnd + '</arg_key>'.length));
    if (!v || !/^[\w.-]+$/.test(key)) return null;
    const from = keyEnd + '</arg_key>'.length + v[0].length;
    // A value ends at the </arg_value> followed only by space and then the next key or the end.
    let close = body.indexOf('</arg_value>', from);
    while (close >= 0 && !/^\s*(?:$|<arg_key>)/.test(body.slice(close + '</arg_value>'.length))) close = body.indexOf('</arg_value>', close + 1);
    if (close < 0) return null;
    pairs.push([key, body.slice(from, close)]);
    at = close + '</arg_value>'.length;
    at += /^\s*/.exec(body.slice(at))![0].length;
  }
  if (!pairs.length && !schema.has(head[1])) return null;
  return { name: head[1], pairs };
}

/** A value written as text, turned back into the number, yes/no, list or object its tool asks for (`type`). */
function typedValue(t: unknown, value: string): unknown {
  if ((t === 'integer' || t === 'number') && /^\s*-?\d+(\.\d+)?\s*$/.test(value)) return Number(value);
  if (t === 'boolean' && /^\s*(true|false)\s*$/i.test(value)) return /true/i.test(value);
  if ((t === 'object' || t === 'array') && /^\s*[[{]/.test(value)) {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

type TextCall = { id: string; name: string; args: string };
/**
 * The tool calls a model wrote as text, when the runner gave none itself: Mistral's name[ARGS]{…} first, then Qwen's
 * markup (argsCalls, qwenCalls), then an answer that is only bare JSON calls (bareCalls). A call inside a code block is quoted and not read; in template mode (`inTemplate`) a
 * Qwen call counts only among the calls that end the text (tool audit T11).
 */
export function textCalls(text: string, defs: unknown[], inTemplate: boolean): { calls: TextCall[]; before: string; missing?: TextCall[]; broken?: TextCall[] } {
  const names = toolNames(defs);
  const quoted = quotedCalls(text, [...qwenBlocks(text), ...argsMarks(text, names), ...dsmlBlocks(text)]);
  const keep = (at: number) => !quoted.has(at);
  const mistral = argsCalls(text, names, keep);
  if (mistral.calls.length || mistral.broken?.length) return mistral;
  const deepseek = dsmlCalls(text, defs, keep);
  if (deepseek.calls.length || deepseek.missing?.length || deepseek.broken?.length) return deepseek;
  const qwen = inTemplate ? qwenAtEnd(text, defs, keep) : qwenCalls(text, defs, keep);
  if (qwen.calls.length || qwen.missing?.length || qwen.broken?.length) return qwen;
  const bare = bareCalls(text, names);
  if (bare) return { calls: bare, before: '' };
  const odd = oddOpener(text, names);
  return odd ? { calls: [], before: text.slice(0, odd.at).trimEnd(), broken: [{ id: '', name: odd.name, args: text.slice(odd.at).trim().slice(0, 2000) }] } : qwen;
}

/**
 * A call to an offered tool that ends the text with something more in its opening tag (<function=read_file path="a">,
 * not Qwen's form, so not a block and not read): where it starts and its tool, so it is answered as a call that could
 * not be read and written again, not left as words. Null when quoted in a code block, or when words follow its
 * </function> (or the opening tag, when it has none).
 */
function oddOpener(text: string, names: string[]): { at: number; name: string } | null {
  const last = [...text.matchAll(/<function=([\w.-]+)\s[^>]*>/g)].at(-1);
  if (!last || !names.includes(last[1])) return null;
  const at = last.index ?? 0;
  const rest = text.slice(at + last[0].length);
  const close = rest.lastIndexOf('</function>');
  if (!onlyMarks(close >= 0 ? rest.slice(close + '</function>'.length) : rest)) return null;
  return quotedCalls(text, [{ index: at, end: text.length }]).has(at) ? null : { at, name: last[1] };
}

/** Template mode: the Qwen calls that end the text (callsAtEnd), with the words before them. */
function qwenAtEnd(text: string, defs: unknown[], keep: (at: number) => boolean): ReturnType<typeof qwenCalls> {
  const at = callsAtEnd(text);
  if (at < 0 || !keep(at)) return { calls: [], before: text };
  return { ...qwenCalls(text.slice(at), defs), before: text.slice(0, at).trimEnd() };
}

/**
 * The calls that end a model's working, when its answer has no words (tool audit T6): Qwen's markup with nothing after
 * it, not in a code block, every one whole and to an offered tool; null for anything else (a call it only weighed up,
 * with more working after it, is not made). `thought`: the working before the calls.
 */
export function thoughtCalls(working: string, defs: unknown[]): { calls: TextCall[]; before: string; thought: string } | null {
  const quoted = quotedCalls(working, qwenBlocks(working));
  const at = callsAtEnd(working);
  if (at < 0 || quoted.has(at)) return null;
  const r = qwenCalls(working.slice(at), defs);
  if (!r.calls.length || r.missing?.length || r.broken?.length) return null;
  return { calls: r.calls, before: '', thought: working.slice(0, at).trimEnd() };
}

/**
 * An answer that is nothing but tool calls written as bare JSON, {"name": …, "parameters" or "arguments": {…}} (one or
 * more, apart by space or ;, after Llama 3's <|python_tag|> or not): what Llama 3.1 writes when llama.cpp's parser does
 * not take its call (tool audit T10). Only when every one is to an offered tool (`names`) with a JSON object for its
 * arguments; anything else, words around it included, is not a call (null).
 */
export function bareCalls(text: string, names: string[]): TextCall[] | null {
  const t = text.trim().replace(/^<\|python_tag\|>\s*/, '');
  const calls: TextCall[] = [];
  for (let i = 0; i < t.length; ) {
    if (/[\s;]/.test(t[i])) {
      i++;
      continue;
    }
    if (t[i] !== '{') return null;
    const end = objectEnd(t, i);
    if (end < 0) return null;
    let o: { name?: unknown; parameters?: unknown; arguments?: unknown };
    try {
      o = JSON.parse(t.slice(i, end));
    } catch {
      return null;
    }
    const a = o.parameters ?? o.arguments;
    if (typeof o.name !== 'string' || !names.includes(o.name) || !a || typeof a !== 'object' || Array.isArray(a)) return null;
    calls.push({ id: '', name: o.name, args: JSON.stringify(a) });
    i = end;
  }
  return calls.length ? calls : null;
}

/**
 * The calls written in Qwen's markup in `text`, each with where it starts and ends: <tool_call>…</tool_call>, or a bare
 * <function=…>…</function>. A call ends at the first closing tag followed only by space and then the end, the next call,
 * or the start of more words that hold another call; a closing tag written inside a value (a file about this very
 * format, an XML sample) is not taken for the end, so the value is not cut there (tool audit T12). An unclosed call
 * runs to the end of the text.
 */
export function qwenBlocks(text: string): { index: number; end: number; body: string }[] {
  const out: { index: number; end: number; body: string }[] = [];
  const open = /<tool_call>|<function=[\w.-]+>/g;
  for (let m = open.exec(text); m; m = open.exec(text)) {
    const wrapped = m[0] === '<tool_call>';
    const close = wrapped ? '</tool_call>' : '</function>';
    const opener = wrapped ? /<tool_call>/ : /<tool_call>|<function=[\w.-]+>/;
    let stop = -1;
    for (let c = text.indexOf(close, m.index + m[0].length); c >= 0; ) {
      // A bare call's </function> with one of its parameters still open is inside that value (a saved file's example
      // call), when a later </function> closes every parameter: it goes on to that one. A call that only lost a
      // </parameter> never comes back even, so it ends as before.
      if (!wrapped && openParameters(text.slice(m.index, c)) > 0) {
        let later = text.indexOf(close, c + close.length);
        while (later >= 0 && openParameters(text.slice(m.index, later)) !== 0) later = text.indexOf(close, later + close.length);
        if (later >= 0) {
          c = later;
          continue;
        }
      }
      const after = c + close.length;
      const next = text.indexOf(close, after);
      // Nothing but space up to the end or another call: this is the end.
      if (/^\s*(?:$|<tool_call>|<function=[\w.-]+>)/.test(text.slice(after))) {
        stop = c;
        break;
      }
      // Words after it, then a new call before any other closing tag, or no other closing tag at all: the end too.
      if (next < 0 || opener.test(text.slice(after, next))) {
        stop = c;
        break;
      }
      c = next;
    }
    const end = stop >= 0 ? stop + close.length : text.length;
    out.push({ index: m.index, end, body: text.slice(m.index + (wrapped ? m[0].length : 0), stop >= 0 ? stop : text.length) });
    open.lastIndex = end;
  }
  return out;
}

/** How many more <parameter=…> than </parameter> `text` holds. */
const openParameters = (text: string): number => (text.match(/<parameter=[\w.-]+>/g)?.length ?? 0) - (text.match(/<\/parameter>/g)?.length ?? 0);

/** The function's name and what is inside it, from a call in the XML form: up to its closing </function>. */
function functionParts(body: string): [string, string, string] | null {
  const m = /<function=([\w.-]+)>/.exec(body);
  if (!m) return null;
  const inner = body.slice(m.index + m[0].length);
  // Its closing tag only when nothing but space and stray marks (a second </tool_call>) follow it (a bare call's block stops before its own).
  const last = inner.lastIndexOf('</function>');
  return [m[0], m[1], last >= 0 && onlyMarks(inner.slice(last + '</function>'.length)) ? inner.slice(0, last) : inner];
}

/**
 * The parameters of a call in the XML form, by name, in order. A value runs to the next <parameter=…> that starts
 * another one: a name not given yet in this call that is one of the tool's own (`known`; any name when the tool is not
 * known) or comes straight after a </parameter> and leads only to more parameters and the end (`toEnd`). It loses its
 * own last </parameter>: one written inside the value stays in it (tool audit T12). A value sits between a newline after
 * its opening tag and one before its closing tag; those two are the format's, not the value's.
 */
function parameterParts(inner: string, known: string[] | null): [string, string][] {
  const seen = new Set<string>();
  // From a <parameter=…> on: each closing tag is followed only by space and then another <parameter=…> or the end. An
  // example call inside a saved file has words after its parameters (its </function>, the rest of the file), so a name
  // the tool does not have, written there after a </parameter>, no longer cut the file (seen on the Z820, Qwen3.5 9B).
  const toEnd = (from: number): boolean => {
    for (let at = from; ; ) {
      const close = inner.indexOf('</parameter>', at);
      if (close < 0) return true;
      const rest = inner.slice(close + '</parameter>'.length);
      const next = /^\s*(?:$|<parameter=[\w.-]+>)/.exec(rest);
      if (!next) return false;
      if (!next[0].trim()) return true;
      at = close + '</parameter>'.length + next[0].length;
    }
  };
  const starts = [...inner.matchAll(/<parameter=([\w.-]+)>/g)].filter((p, i) => {
    const at = p.index ?? 0;
    const fresh = i === 0 || (!seen.has(p[1]) && (!known || known.includes(p[1]) || (/<\/parameter>\s*$/.test(inner.slice(0, at)) && toEnd(at + p[0].length))));
    if (fresh) seen.add(p[1]);
    return fresh;
  });
  return starts.map((p, i) => {
    const from = (p.index ?? 0) + p[0].length;
    const to = i + 1 < starts.length ? (starts[i + 1].index ?? inner.length) : inner.length;
    let v = inner.slice(from, to);
    const last = v.lastIndexOf('</parameter>');
    if (last >= 0 && !v.slice(last + '</parameter>'.length).trim()) v = v.slice(0, last);
    return [p[1], v.replace(/^\n/, '').replace(/\n$/, '')] as [string, string];
  });
}

/**
 * The tool calls a Qwen model wrote as text, read as calls: <tool_call>{"name": …, "arguments": {…}}</tool_call> (Qwen 3)
 * or <tool_call><function=name><parameter=key>value</parameter></function></tool_call> (Qwen 3.5 and later, Qwen3-Coder).
 * Only for a tool that was offered (`defs`); a value written as text is turned back into the number or yes/no its tool
 * asks for. `missing`: whole calls to a tool that was not offered (only when there are some), to be told it is not
 * there rather than lost. `before`: the words written ahead of the first call of either kind. Used when the tools go to
 * the chat template only (toolsInTemplate), so llama.cpp does no tool work of its own for every word.
 */
export function qwenCalls(text: string, defs: unknown[], keep?: (at: number) => boolean): { calls: { id: string; name: string; args: string }[]; before: string; missing?: { id: string; name: string; args: string }[]; broken?: { id: string; name: string; args: string }[] } {
  const schema = new Map(defs.flatMap(d => {
    const fn = (d as { function?: { name?: unknown; parameters?: { properties?: Record<string, { type?: unknown }> } } } | null)?.function;
    return typeof fn?.name === 'string' ? [[fn.name, fn.parameters?.properties ?? {}] as const] : [];
  }));
  const typed = (props: Record<string, { type?: unknown }>, key: string, value: string): unknown => {
    const t = props[key]?.type;
    if ((t === 'integer' || t === 'number') && /^\s*-?\d+(\.\d+)?\s*$/.test(value)) return Number(value);
    if (t === 'boolean' && /^\s*(true|false)\s*$/i.test(value)) return /true/i.test(value);
    if ((t === 'object' || t === 'array') && /^\s*[[{]/.test(value)) {
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    }
    return value;
  };
  const calls: { id: string; name: string; args: string }[] = [];
  const missing: { id: string; name: string; args: string }[] = [];
  const broken: { id: string; name: string; args: string }[] = [];
  let first = -1;
  for (const m of qwenBlocks(text)) {
    // Quoted (in a code block): not a call, and left as words.
    if (keep && !keep(m.index)) continue;
    const body = m.body.trim();
    let call: { name: string; args: string } | null = null;
    let glm: ReturnType<typeof glmCall> = null;
    if (body.startsWith('{')) {
      const end = objectEnd(body, 0);
      try {
        const o = JSON.parse(end > 0 ? body.slice(0, end) : body) as { name?: unknown; arguments?: unknown; parameters?: unknown };
        const a = o.arguments ?? o.parameters ?? {};
        if (typeof o.name === 'string') call = { name: o.name, args: typeof a === 'string' ? a : JSON.stringify(a) };
      } catch {
        // Not a whole call: left as words, unless it names an offered tool. Then it is a broken call (`broken`), with
        // what was written after "arguments", so the model is told it could not be read and writes it again.
        const named = /"name"\s*:\s*"([\w.-]+)"/.exec(body);
        if (named && schema.has(named[1])) {
          const at = /"(?:arguments|parameters)"\s*:\s*/.exec(body);
          const rest = at ? body.slice(at.index + at[0].length) : '';
          const close = rest.startsWith('{') ? objectEnd(rest, 0) : -1;
          if (first < 0) first = m.index ?? 0;
          broken.push({ id: '', name: named[1], args: (close > 0 ? rest.slice(0, close) : rest).trim() });
        }
      }
    } else {
      const fn = functionParts(body);
      if (fn) {
        const props = schema.get(fn[1]) ?? {};
        const args: Record<string, unknown> = {};
        for (const [k, v] of parameterParts(fn[2], schema.has(fn[1]) ? Object.keys(props) : null)) args[k] = typed(props, k, v);
        try {
          call = { name: fn[1], args: JSON.stringify(args) };
        } catch {
          // Nested too deep to write back as JSON: a broken call to an offered tool (asked again), else left as words.
          if (schema.has(fn[1])) {
            if (first < 0) first = m.index ?? 0;
            broken.push({ id: '', name: fn[1], args: fn[2].trim().slice(0, 2000) });
          }
          continue;
        }
      } else if ((glm = glmCall(body, schema))) {
        // GLM's form (GLM 4.5 and later): <tool_call>name<arg_key>k</arg_key><arg_value>v</arg_value>…</tool_call>.
        const g = glm;
        const props = schema.get(g.name) ?? {};
        const args: Record<string, unknown> = {};
        for (const [k, v] of g.pairs) args[k] = typed(props, k, v);
        call = { name: g.name, args: JSON.stringify(args) };
      } else {
        // In neither form (<read_file><path>…</path></read_file>, or the name with no <function=): a broken call when it
        // names an offered tool and ends the text, so the model is told it could not be read and writes it again, not left
        // to vanish. Not one with words after it (a sample written in prose).
        const named = !onlyMarks(text.slice(m.end)) ? undefined : [...schema.keys()].find(n => new RegExp(`(?<![\\w.-])${n.replace(/[.]/g, '\\.')}(?![\\w.-])`).test(body));
        if (named) {
          if (first < 0) first = m.index ?? 0;
          broken.push({ id: '', name: named, args: body.slice(0, 2000) });
        }
      }
    }
    if (!call) continue;
    if (first < 0) first = m.index ?? 0;
    (schema.has(call.name) ? calls : missing).push({ id: '', ...call });
  }
  return { calls, before: first < 0 ? text : text.slice(0, first).trimEnd(), ...(missing.length ? { missing } : {}), ...(broken.length ? { broken } : {}) };
}

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
/**
 * An ID for a call that came without one (read from the text): nine letters and digits. Mistral's own templates (Nemo,
 * Small 3.x) refuse any other ID ("Tool call IDs should be alphanumeric strings with length 9"), so the next round
 * failed with a 500 and the call's result never reached the model (tool audit T9). Every other template takes it.
 */
export function callId(): string {
  return [...randomBytes(9)].map(b => ID_CHARS[b % ID_CHARS.length]).join('');
}

/** The most calls run in one round of an answer on this PC: as many as a linked PC runs for a whole answer (MAX_HOST_CALLS in src/jobrun/tooltalk.ts). */
export const MAX_ROUND_CALLS = 64;
/** Told for each call past MAX_ROUND_CALLS in one round, as its result. */
export const TOO_MANY_CALLS = `Not run: more than ${MAX_ROUND_CALLS} tool calls came in one go, and this PC runs no more than ${MAX_ROUND_CALLS} a round. Use the results you have, and make fewer calls at a time if you need more.`;
/**
 * Told for a call made word for word in each of the LOOP_TIMES - 1 rounds before, as its result: it is not run a
 * LOOP_TIMES-th time in a row (seen on the Z820: Gemma 4 12B listed the same folder once a round for 15 rounds).
 */
export const REPEATED_CALL = `Not run: this exact call was made in each of the last ${LOOP_TIMES - 1} rounds, and its result is above. Do not make it again: use the results you have, or answer in words.`;

/** Told for a call made a second time, word for word, in the same round, as its result: it ran once. */
export const SAME_CALL = 'Not run again: this exact call was already made in this round, and its result is above. Do not repeat it.';

/** Told to a model that called a tool it was not given, as that call's result: it goes on with what it has. */
export const noSuchTool = (name: string, offered: string[]): string =>
  `There is no tool called "${name.slice(0, 60)}" here, so nothing was done.${offered.length ? ` The tools you have: ${offered.join(', ')}.` : ''} Carry on with those, or answer in words, and say plainly what you could not do.`;

type ParamDef = { type?: unknown };
/** A tool's parameters from its definition (OpenAI's form): each by name with its JSON type, and the required ones. */
function paramsOf(defs: unknown[], name: string): { props: Record<string, ParamDef>; required: string[] } | null {
  for (const d of defs) {
    const fn = (d as { function?: { name?: unknown; parameters?: { properties?: unknown; required?: unknown } } } | null)?.function;
    if (fn?.name !== name) continue;
    const props = fn.parameters?.properties && typeof fn.parameters.properties === 'object' ? (fn.parameters.properties as Record<string, ParamDef>) : {};
    const required = Array.isArray(fn.parameters?.required) ? fn.parameters.required.filter((r): r is string => typeof r === 'string') : [];
    return { props, required };
  }
  return null;
}

/** A parameter's JSON types as its definition gives them (one, or a list); empty when it says none. */
const typesOf = (p: ParamDef | undefined): string[] => (typeof p?.type === 'string' ? [p.type] : Array.isArray(p?.type) ? p.type.filter((t): t is string => typeof t === 'string') : []);

/**
 * A whole number written bare where only text is asked (a year, a page, an issue number: small models leave out the
 * quotes), taken as its digits. Only one that JSON keeps exactly: a fraction (1.10 reads as 1.1) or a number past 2^53
 * would come out as other text, so the model is asked to write it again in quotes.
 */
const wholeAsText = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value);

/**
 * Whether `value` will do for a parameter of these JSON types. A number or yes/no written in quotes is taken where a
 * number or yes/no is asked (the tools read it as one, and small models often quote them), and a whole number where
 * text is asked (wholeAsText: the call is given it as text, numbersAsText); anything else must be the type itself. A
 * parameter with no type takes anything.
 */
function fits(value: unknown, types: string[]): boolean {
  if (!types.length) return true;
  return types.some(t => {
    if (t === 'string') return typeof value === 'string' || wholeAsText(value);
    if (t === 'integer') return (typeof value === 'number' && Number.isInteger(value)) || (typeof value === 'string' && /^\s*-?\d+\s*$/.test(value));
    if (t === 'number') return (typeof value === 'number' && Number.isFinite(value)) || (typeof value === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(value));
    if (t === 'boolean') return typeof value === 'boolean' || (typeof value === 'string' && /^\s*(true|false)\s*$/i.test(value));
    if (t === 'array') return Array.isArray(value);
    if (t === 'object') return !!value && typeof value === 'object' && !Array.isArray(value);
    if (t === 'null') return value === null;
    return true;
  });
}

/**
 * A call's arguments with each whole number given for a parameter that takes only text written as that text ("2024"),
 * so the tool gets what its definition says. Any other arguments, and arguments that are not a JSON object, are as given.
 */
export function numbersAsText(defs: unknown[], name: string, args: string): string {
  const p = paramsOf(defs, name);
  if (!p) return args;
  let a: unknown;
  try {
    a = JSON.parse(args.trim() || '{}');
  } catch {
    return args;
  }
  if (!a || typeof a !== 'object' || Array.isArray(a)) return args;
  const o = a as Record<string, unknown>;
  const textOnly = (k: string) => { const t = typesOf(p.props[k]); return t.includes('string') && !t.includes('number') && !t.includes('integer'); };
  const keys = Object.keys(o).filter(k => k in p.props && wholeAsText(o[k]) && textOnly(k));
  if (!keys.length) return args;
  for (const k of keys) o[k] = String(o[k]);
  try {
    return JSON.stringify(o);
  } catch {
    // Nested too deep to write back: given as it was.
    return args;
  }
}

/** A tool's parameters in a line, for a model that wrote a call to it that could not be read. */
export function paramLine(defs: unknown[], name: string): string {
  const p = paramsOf(defs, name);
  const keys = Object.keys(p?.props ?? {});
  if (!p || !keys.length) return `${name} takes no arguments: write its arguments as {}.`;
  const one = (k: string) => `${k} (${typesOf(p.props[k]).join(' or ') || 'any'}${p.required.includes(k) ? ', required' : ''})`;
  return `${name} takes a JSON object with: ${keys.map(one).join(', ')}.`;
}

/**
 * Why a call to an offered tool cannot be read, in a few words, or '' when it can: its arguments are not a JSON object,
 * a required argument is missing, or an argument is of the wrong JSON type. Empty arguments count as {} (a call to a
 * tool with nothing to give). A tool with no definition here is not checked.
 */
export function callProblem(defs: unknown[], name: string, args: string): string {
  const p = paramsOf(defs, name);
  if (!p) return '';
  let a: unknown;
  try {
    a = JSON.parse(args.trim() || '{}');
  } catch {
    return 'its arguments are not JSON';
  }
  if (!a || typeof a !== 'object' || Array.isArray(a)) return 'its arguments are not a JSON object';
  const o = a as Record<string, unknown>;
  const lacking = p.required.filter(k => o[k] === undefined || o[k] === null);
  if (lacking.length) return `${lacking.length === 1 ? 'the required argument' : 'the required arguments'} ${lacking.join(', ')} ${lacking.length === 1 ? 'is' : 'are'} missing`;
  // null is taken for an argument that is not required: small models write it for one they leave out.
  const wrong = Object.keys(o).filter(k => k in p.props && o[k] !== null && !fits(o[k], typesOf(p.props[k])));
  if (wrong.length) return wrong.map(k => `${k} should be ${typesOf(p.props[k]).join(' or ')}`).join(', ');
  return '';
}

/**
 * The call a round cut by the length limit was cut inside, or null when its calls were whole. Written as text: the last
 * one, when the text does not end with a closing tag or brace (a broken one first: an unclosed JSON call). From the
 * runner: the last, when its arguments are not a whole JSON object.
 */
function cutInside<T extends { args: string }>(written: { text: string; calls: T[]; broken: T[] } | null, asked: T[]): T | null {
  if (!written) return asked.length && !jsonObject(asked[asked.length - 1].args) ? asked[asked.length - 1] : null;
  // The last call in the XML form (<function=…><parameter=…>) is whole only with its own closing tag: a closing brace is
  // the end of a JSON call, and code inside a cut save often ends with one (Codex audit 27 Dec 2026, finding 2).
  const last = written.text.slice(Math.max(0, written.text.lastIndexOf('<tool_call>')));
  const ends = /<function=[\w.-]+>/.test(last)
    ? /(?:<\/tool_call>|<\/function>)\s*(?:<\|[a-z_]+\|>\s*)*$/
    : /(?:<\/tool_call>|<\/function>|<\/[｜|]DSML[｜|](?:function_calls|tool_calls)>|\})\s*(?:<\|[a-z_]+\|>\s*)*$/;
  if (ends.test(written.text)) return null;
  return written.broken.at(-1) ?? written.calls.at(-1) ?? null;
}

/** Told to a model whose call was cut off by the length limit for one answer: it is not run, and is written again in parts. */
export const cutCall = (name: string): string =>
  `The call to ${name.slice(0, 60)} was cut off by the length limit of one answer before it was finished, so nothing was done. Write it again shorter, or in smaller parts. For a long file: save the first part with save_file, then add each next part with edit_file, its find the file's last line and its replace that line followed by the next lines. A second save_file replaces the whole file, so the first part would be lost.`;

/** Told to a model whose call could not be read, the first time: it writes the call again. */
export const unreadCall = (name: string, why: string, defs: unknown[]): string =>
  `The call to ${name.slice(0, 60)} could not be read: ${why}, so nothing was done. ${paramLine(defs, name)} Write the call again, whole.`;

/** Told to a model whose call to the same tool could not be read again: it is not asked a third time. */
export const unreadAgain = (name: string, why: string, defs: unknown[]): string =>
  `The call to ${name.slice(0, 60)} could not be read again: ${why}, so nothing was done. ${paramLine(defs, name)} Do not try it that way again. Carry on with the other tools, or answer in words, and say plainly what you could not do.`;

/**
 * The tools go to the chat template only (chat_template_kwargs.tools), not as llama.cpp's own tools: the model is told
 * of them in the same words, writes its calls as text, and TOMLIN reads them (qwenCalls). With llama.cpp's own tools,
 * a newer llama.cpp did tool work for every word written: on Worker PC (a 2012 Xeon) a Qwen 4 chat wrote 11.5 tokens a
 * second against 19 without tools (the speed test's chat parts, 6 Dec 2026). Qwen 3.5 and later, whose templates take them.
 */
export const toolsInTemplate = (model: string): boolean => isQwenHybrid(model);

/** The names of the tools in a ToolBox's definitions. */
const toolNames = (defs: unknown[]): string[] =>
  defs.flatMap(d => {
    const n = (d as { function?: { name?: unknown } } | null)?.function?.name;
    return typeof n === 'string' ? [n] : [];
  });
/** Told to a model whose tool rounds are used up and that still calls one: it answers now with what it has. */
export const OUT_OF_ROUNDS = 'You have no tool calls left for this answer. Answer now, in words, with what you have found so far. If a file could not be saved, put its whole content in your answer so the person can save it, and say what you could not finish.';
/** Said when even that answer was only a tool call. */
/** Told to a model whose round after tool calls ended with no words and no call: it answers now, tools off. */
export const EMPTY_AGAIN = 'You wrote no answer after those tool calls. Answer now, in words, with what you have found so far, and say plainly what you could not find.';
export const OUT_OF_ROUNDS_SAID = 'It used all its tool calls for this answer before it finished. Ask it to carry on.';

/** `raw` without its finished <think> blocks. An unfinished one counts only where it opens what is left: an answer that names the tag later keeps its text. */
function thinkRest(raw: string): { rest: string; open: string | null } {
  const rest = raw.replace(/<think>[\s\S]*?<\/think>\s*/g, '');
  const m = /^\s*<think>([\s\S]*)$/.exec(rest);
  return { rest: m ? '' : rest, open: m ? m[1] : null };
}

/** Qwen call markup, whole or cut, a stray closing tag, or a chat-template token. */
const QWEN_MARKUP = /<tool_call>[\s\S]*?(?:<\/tool_call>|$)|<function=[\w.-]+[^>]*>[\s\S]*?(?:<\/function>|$)|<\/tool_call>|<\/function>|<\|[a-z_]+\|>/g;

/**
 * An answer whose call markup was not run, as it is shown: markup inside a code block stays as written (an example the
 * model meant to show); outside one it is taken out, and UNRUN_CALL ends the answer. Unchanged when there is none.
 */
export function unrunOut(text: string): string {
  let inside = false;
  let removed = false;
  const out = text.split(/(^[ \t]*(?:```|~~~).*$)/m).map(part => {
    if (/^[ \t]*(?:```|~~~)/.test(part)) {
      inside = !inside;
      return part;
    }
    if (inside) return part;
    return part.replace(QWEN_MARKUP, () => {
      removed = true;
      return '';
    });
  });
  if (!removed) return text;
  const left = out.join('').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  return left ? `${left}\n\n${UNRUN_CALL}` : UNRUN_CALL;
}

/** `text` without the call markup at its end, or the start of one coming: what template mode shows while it streams. */
const withoutCallComing = (text: string): string => text.replace(/<tool_call>[\s\S]*$|<function=[\s\S]*$|<[a-z_=]*$/, '').trimEnd();
/**
 * The same for a model whose calls come back as words outside template mode (DeepSeek's DSML, GPT-OSS's to=functions, the
 * other CALL_FORMS): everything from the first call on, and the start of one coming (a "<" or "<｜" at the very end), is not
 * shown while it streams. Its round reads the calls when it ends, as before; until then the person saw the raw
 * <｜DSML｜tool_calls> block, and kept it when the answer was cut short (overnight test, 26 Dec 2026).
 */
export const withoutAnyCall = (text: string): string => {
  const at = ANY_CALL.exec(text)?.index ?? -1;
  return (at >= 0 ? text.slice(0, at) : text).replace(/<[｜|]?[A-Za-z_=]*$/, '').trimEnd();
};

export function visibleText(raw: string): string {
  return thinkRest(raw).rest.trimStart();
}

/** The reasoning inside <think> tags in `raw` (when the model server did not take it out itself), finished or not. */
export function thinkingText(raw: string): string {
  const done = [...raw.matchAll(/<think>([\s\S]*?)<\/think>/g)].map(m => m[1]);
  const open = thinkRest(raw).open;
  return [...done, ...(open === null ? [] : [open])].map(t => t.trim()).filter(Boolean).join('\n\n');
}

/**
 * The most of a round's working sent back with its tool calls (characters, about 2,000 word-pieces): a long one is cut
 * at the start, so the plan it ended with is kept (tool audit T5).
 */
export const REASONING_BACK = 8000;

/** The most thinking kept with an answer (characters): a long one is cut at the start, where it began. */
export const THOUGHT_KEPT = 40_000;

/**
 * The extra a Think answer may run to, in word-pieces, on top of the answer's own allowance: the working comes first
 * and counts against the same limit, so without it a small allowance ends before the answer starts.
 */
export const THINK_ROOM = 6144;

/**
 * The working may run to about this many characters (a word-piece is 3 to 4 of them): past it, it is stopped and the
 * answer asked for with the working so far, so the allowance is never spent on working alone.
 */
export const THINK_CHARS = THINK_ROOM * 3;

/**
 * The sizes of working room a message can be given, smallest first: the first is the default. When the working fills its
 * room, the page offers the next ones up (a drop-down), and asks again with the one picked.
 */
export const THINK_SIZES = [THINK_ROOM, 12288, 24576, 49152] as const;

/** `n` as one of THINK_SIZES (anything else, or nothing, is the default room). */
export const thinkRoomOf = (n: unknown): number => THINK_SIZES.find(s => s === n) ?? THINK_ROOM;

/**
 * The default room for a model that reasons whatever the Think switch says (2 Dec 2026): at 6k, a coding model that always
 * reasons (Xing4.0-29B-A4B) filled its room on 3 of 8 coding tasks with no answer. A size the person picked still wins.
 */
export const ALWAYS_ROOM = 12288;

/** The room asked for: the size the person picked (one of THINK_SIZES), else 12k for a model that always reasons, else the default. */
export const thinkRoomFor = (n: unknown, always: boolean): number => THINK_SIZES.find(s => s === n) ?? (always ? ALWAYS_ROOM : THINK_ROOM);

/**
 * Models seen reasoning when they were not asked to (Think off, or a model filed as 'never' by its name, such as a
 * fine-tune whose name says nothing): they reason whatever is asked, so they are given the bigger room from then on.
 * Kept in the data folder (keepReasoned), so the first answer after a restart gets that room too (3 Dec 2026: kept only
 * while TOMLIN ran, a linked PC's Xing got 6k after a restart and filled it).
 */
const reasonedUnasked = new Set<string>();
/** At most this many are kept: the oldest goes first. */
export const REASONED_MAX = 200;
/** Where the list is kept in the data folder. */
export const REASONED_FILE = 'reasoned.json';
let reasonedSave: ((models: string[]) => void) | null = null;

/** Started once: the models kept from before (a damaged list is none), and how to keep the list each time it grows. */
export function keepReasoned(kept: unknown, save: (models: string[]) => void): void {
  // Gemma 4 seen before it was told enable_thinking (until 21 Dec 2026): not kept, so Quick gives it no working's room. A
  // new sighting (a linked PC on an older TOMLIN that still never tells it) is noted again and counts.
  if (Array.isArray(kept)) for (const m of kept.slice(-REASONED_MAX)) if (typeof m === 'string' && m.trim() && m.length <= 400 && !isGemma4(m)) reasonedUnasked.add(m);
  reasonedSave = save;
}

/** Whether `model` reasons before every answer: filed so by its name (thinksOf), or seen doing it here when not asked. */
export const alwaysReasons = (model: string): boolean => thinksOf(model) === 'always' || [...reasonedUnasked].some(m => model === m || model.includes(m));

/**
 * Said under an answer when Think was chosen for a model that has no Think switch. Nothing for a model that reasons
 * before every answer anyway (LFM 2.5, Ornith): it did think first, so "cannot think first" would be wrong.
 */
export const cannotThinkSaid = (model: string, name: string): string =>
  alwaysReasons(model) ? '' : `${name || 'This model'} cannot think first, so it answered straight away (Qwen 3 and 3.5, and GLM 4.5 and later, can).`;

/**
 * What is said when a model worked and wrote no answer, and nothing stopped it for going round in circles or Answer now.
 * `full`: its working really ran out of room (stopped at its room, or at the length limit). Only then is the room
 * blamed and more of it offered (`moreRoom`: bigger sizes fit; `ctxBound`: the chat's context is what holds it back).
 * Otherwise the model simply ended after a little working, and more room would not help.
 */
export function noAnswerSaid(o: { full: boolean; ctxBound: boolean; moreRoom: boolean; room: number; seconds: number }): string {
  const k = Math.round(o.room / 1024);
  if (!o.full) return `It worked for ${o.seconds} s and then stopped without writing an answer (its working did not run out of room). Send it again, or ask more simply.`;
  if (o.ctxBound) return `Its working used up all the room this chat's context leaves (about ${k}k, ${o.seconds} s) and no answer was written. Send it again with Quick, ask for one part at a time, or start a new chat: a longer chat leaves less room.`;
  return `Its working filled the room it was given (${k}k, ${o.seconds} s) and no answer was written.${o.moreRoom ? ' Give it more room and ask again, send it again with Quick, or ask for one part at a time.' : ' Send it again with Quick, or ask for one part at a time.'}`;
}

/** Noted when a model sent working it was not asked for (see reasonedUnasked). */
export function sawReasoning(model: string): void {
  if (!model || reasonedUnasked.has(model)) return;
  reasonedUnasked.add(model);
  while (reasonedUnasked.size > REASONED_MAX) reasonedUnasked.delete(reasonedUnasked.values().next().value!);
  reasonedSave?.([...reasonedUnasked]);
}

/** What each runner's chat template said about enable_thinking (llama-server /props), by its address. */
const switchAt = new Map<string, boolean>();

/** Kept when a runner's /props is read (src/server/chat.ts propsOf, src/jobrun/node.ts): used by the final ask (finalStyle). */
export function noteTemplate(base: string, template: unknown): void {
  switchAt.set(base, takesThinkSwitch(template));
}

/** Reads a runner's template (llama-server /props) and notes it; false when it cannot be read in 5 s. */
export async function readSwitch(base: string, signal?: AbortSignal): Promise<boolean> {
  try {
    const r = await runnerFetch(`${base}/props`, { headers: runnerHeaders(base), signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000) });
    if (!r.ok) return false;
    noteTemplate(base, ((await r.json()) as { chat_template?: unknown }).chat_template);
    return switchAt.get(base) ?? false;
  } catch {
    return false;
  }
}

/**
 * The working's room once the context is counted: `asked` (one of THINK_SIZES) cut to what the context leaves after the
 * prompt (`usedChars`, about 3 characters a word-piece) and the answer's own allowance, and never under 512. `free` is that
 * leftover itself: the bigger sizes on the card must fit in it, or the context fills before the answer starts.
 */
export function thinkRoomFit(asked: number, ctx: number, usedChars: number, answerTokens: number): { room: number; free: number } {
  const free = Math.max(0, ctx - Math.ceil(usedChars / 3) - answerTokens);
  return { room: Math.min(asked, Math.max(512, free)), free };
}

/** A size in words for a button: 6144 is "6k". */
export const thinkSizeWords = (room: number): string => `${Math.round(room / 1024)}k`;

/**
 * How the answer is asked for once the working was stopped (the `final` ask). A model that reasons before every answer
 * (gpt-oss) cannot be told to stop; it is told to reason as little as it takes (reasoning_effort low), or it worked a
 * second time with no one watching, up to the whole room again, and the answer asked for never came (GLM 5 the same).
 * Every other model (2 Dec 2026): asked again as it was, it reasoned again in the final ask and often wrote nothing
 * (Xing4.0-29B-A4B, GLM-4.7-Flash). One whose chat template takes enable_thinking (`takesSwitch`, or the switch is in its
 * style already) is told not to reason; any other is told to reason little (reasoning_effort low, as gpt-oss).
 */
export function finalStyle(model: string, style: ChatStyle, takesSwitch = false): ChatStyle {
  const kw = style.sampling.chat_template_kwargs as Record<string, unknown> | undefined;
  const withKw = (more: Record<string, unknown>): ChatStyle => ({ ...style, sampling: { ...style.sampling, chat_template_kwargs: { ...kw, ...more } } });
  if (/gpt-oss/i.test(model) || isGlm5(model)) return withKw({ reasoning_effort: 'low' });
  if (takesSwitch || (kw && 'enable_thinking' in kw)) return withKw({ enable_thinking: false, ...(kw && 'thinking' in kw ? { thinking: false } : {}) });
  return withKw({ reasoning_effort: 'low' });
}

/** A line of working that sits on its own and does not read as code (see codeLine). */
const CODE_START = /^(?:function|def|class|return|const|let|var|public|private|protected|static|import|export|from|async|await|fn|pub|impl|struct|enum|interface|type|using|namespace|package|#include|elif|else|if|for|while|switch|case|try|catch|except|finally|throw|raise|yield|with|lambda|assert|void|int|string|bool|double|float|val|fun|print|console\.|self\.|this\.)\b/;

/**
 * A line of working that is code, not words (2 Dec 2026): a model drafting code in its working writes the same lines from
 * draft to draft, and those repeats are not a loop. Code: ends with { } or ;, opens with a closing bracket, has => or
 * === or !==, a // comment, an indented line that opens with a keyword (function, def, class, return, const, public,
 * import ...) or a # comment, a keyword at the start with code marks after it, or mostly brackets and operators.
 * Keywords count only in lower case: "If the user asks..." is a sentence.
 */
export function codeLine(line: string): boolean {
  const t = line.trim();
  if (!t) return false;
  if (/[{};]$/.test(t) || /^[}\])]/.test(t) || /=>|===|!==|::/.test(t) || t.startsWith('//') || t.startsWith('/*')) return true;
  const indented = /^(?: {2,}|\t)/.test(line);
  if (indented && (CODE_START.test(t) || t.startsWith('#'))) return true;
  if (CODE_START.test(t) && /[(){}=:[\]]/.test(t)) return true;
  const marks = (t.match(/[{}()[\];=<>+*/&|!]/g) ?? []).length;
  return marks >= 3 && marks / t.replace(/\s/g, '').length >= 0.15;
}

/**
 * The working with its code taken out: fenced blocks and lines that read as code are left out (not made empty lines, which
 * would part the words around a draft into paragraphs of their own, and a paragraph that comes twice is a loop).
 */
export function proseOf(text: string): string {
  let fenced = false;
  return text.split('\n').filter(line => {
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
      return false;
    }
    return !fenced && !codeLine(line);
  }).join('\n');
}

/** How many times the same line of working may come before it counts as going round in circles (it was 3 to 2 Dec 2026). */
export const LINE_REPEATS = 5;

/**
 * Working that goes round in circles: a paragraph or sentence again (repeatCut), or the same line of 40 characters or
 * more a fifth time (small models write their working as lists, each "Wait, looking at..." line again). Code is not
 * counted (2 Dec 2026): a coding model drafting a function in its working repeats its lines from draft to draft, and
 * the old check (any line a third time) stopped Xing4.0-29B-A4B at about 100 s on every coding task.
 */
export function thinkingLoops(text: string): boolean {
  const prose = proseOf(text);
  if (repeatCut(prose, true, true) !== null) return true;
  const seen = new Map<string, number>();
  for (const line of prose.split('\n')) {
    const l = line.replace(/^[\s*\-\d.)]+/, '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (l.length < 40) continue;
    const n = (seen.get(l) ?? 0) + 1;
    if (n >= LINE_REPEATS) return true;
    seen.set(l, n);
  }
  return false;
}

/** The most of the working shown in place of an answer that never came (characters). */
export const WORKING_SHOWN = 4000;

/** Said above the working's last part when the answer asked for after a stop came back empty (2 Dec 2026). */
export const WORKING_ONLY = 'No answer came after its working was stopped, so this is the last part of its working. It may hold the answer, or part of it:';

/** The answer in place of an empty one: WORKING_ONLY, then the working's last WORKING_SHOWN characters, from a line start. */
export function workingInstead(thought: string): string {
  const t = thought.trim();
  if (!t) return '';
  let tail = t.length > WORKING_SHOWN ? t.slice(-WORKING_SHOWN) : t;
  if (tail.length < t.length) {
    const nl = tail.indexOf('\n');
    tail = `…${nl >= 0 && nl < 400 ? tail.slice(nl + 1) : tail}`;
  }
  return `${WORKING_ONLY}\n\n${tail}`;
}

/**
 * The conversation asked again for the answer alone, once working was stopped (in circles, too long, or Answer now):
 * the working so far goes with the last message, so the answer uses it instead of starting over.
 */
export function withWorking(turns: ChatTurn[], thought: string, toolsOff = false): ChatTurn[] {
  const at = turns.map(t => t.role).lastIndexOf('user');
  if (at < 0 || !thought.trim()) return turns;
  const tail = thought.length > 3000 ? `…${thought.slice(-3000)}` : thought;
  // Tools are off for this ask: the model is told so, so it does not say it saved or ran something that never ran.
  const off = toolsOff ? ' No tool runs now: do not say a file was saved or a tool was used unless a tool result above shows it.' : '';
  return turns.map((t, i) => (i === at ? { ...t, content: `${t.content}\n\nYour working so far (use it; do not repeat it):\n${tail}\n\nNow write only the answer.${off}` } : t));
}

/** What is said while a model writes a tool call (onCalling): what it is writing, and how much so far. */
export function callingWords(name: string, chars: number): string {
  const what = name === 'ask_helper' ? 'a task for a helper' : name === 'ask_artist' ? 'a picture request' : /^(web_search|open_page)$/.test(name) ? 'a web search' : /^(save_file|edit_file|write_file)$/.test(name) ? 'a file to save' : name ? `a call to ${name}` : 'a tool call';
  return `Writing ${what}… (${chars.toLocaleString('en-GB')} characters so far)`;
}

/** `fn` at most once every `ms` (the working so far is sent whole each time, so not after every word-piece). */
export function everyFew<A extends unknown[]>(ms: number, fn: (...a: A) => void): (...a: A) => void {
  let last = 0;
  return (...a: A) => {
    if (Date.now() - last < ms) return;
    last = Date.now();
    fn(...a);
  };
}

/**
 * The answer so far, sent on as it grows but not at every word-piece: each event carries all of it, and a linked PC
 * seals every one while the main PC opens and reads every one (an 8K-token answer sent per word-piece was 306 MB over
 * the link). At most every 150 ms, and less often as it grows (its length / 40 ms: 1.4 s at 56,000 characters, 2 s at
 * most). flush() sends what is waiting: called before done or an error, so the last words are never lost.
 */
export function paced(send: (text: string) => void, now: () => number = Date.now): { push: (text: string) => void; flush: () => void } {
  let last = -Infinity;
  let pending: string | null = null;
  let timer: NodeJS.Timeout | null = null;
  const gap = (length: number) => Math.min(2000, Math.max(150, length / 40));
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    if (pending === null) return;
    const text = pending;
    pending = null;
    last = now();
    send(text);
  };
  return {
    push(text) {
      pending = text;
      const wait = last + gap(text.length) - now();
      if (wait <= 0) flush();
      else timer ??= setTimeout(flush, wait);
    },
    flush,
  };
}

/** The character ranges of the fenced code blocks (an unclosed one runs to the end of the text). */
function codeRanges(text: string): [number, number][] {
  const out: [number, number][] = [];
  let open = -1;
  for (const m of text.matchAll(/^[ \t]*```.*$/gm)) {
    if (open < 0) open = m.index;
    else {
      out.push([open, m.index + m[0].length]);
      open = -1;
    }
  }
  if (open >= 0) out.push([open, text.length]);
  return out;
}

/**
 * A small model can fall into a loop, writing the same paragraph again and again until its allowance runs out.
 * Returns the answer cut before the repeat once a finished paragraph comes round in a way only a loop does, or a
 * sentence a third time; null while it is not repeating. A loop: a paragraph straight after itself, a paragraph whose
 * next paragraph comes round with it (A B A B, seen 30 characters into the second B), or a paragraph a fourth time
 * (PARAGRAPH_TIMES). A chorus or a repeated row a few times with new text between is not, and its sentences are not
 * counted on their own either. `strict` (working, thinkingLoops): any finished paragraph a second time, as before. Prose only: code repeats itself by nature (ctx.fillRect, pipes.forEach ... were
 * "sentences" that came a third time, and a game's page was cut mid-file as a loop, 17 Nov 2026), so a fenced block is
 * checked on its own by repeatedCode: the same eight lines three times.
 */
export function repeatCut(text: string, sentences = true, strict = false): string | null {
  const run = sameRunCut(text);
  if (run !== null) return run;
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  const code = codeRanges(text);
  const inCode = (i: number) => code.some(([x, y]) => i >= x && i < y);
  let at = 0;
  const paras = text.split(/\n\s*\n/);
  const seen = new Set<string>();
  const starts: number[] = [];
  for (const p of paras) {
    const i = text.indexOf(p, at);
    starts.push(i);
    at = i + p.length;
  }
  const normed = paras.map(norm);
  const last = paras.length - 1;
  const before = new Map<string, number[]>();
  // Paragraphs a few repeats of an earlier one (a chorus, a repeated row): their sentences are judged here, not below.
  const repeated = new Set<number>();
  for (let i = 0; i < last; i++) {
    const p = normed[i];
    if (p.length < 30 || inCode(starts[i]) || p.includes('```')) continue;
    if (strict && seen.has(p)) return paras.slice(0, i).join('\n\n').trimEnd();
    seen.add(p);
    const was = before.get(p) ?? [];
    if (!strict && was.length) {
      repeated.add(i);
      // A loop: the same paragraph straight after itself, or the paragraph after it coming round too (a cycle), or a
      // paragraph a fourth time. A chorus or a row a few times with new text between is not.
      if (was.at(-1) === i - 1 || was.some(j => cycleGoesOn(normed, j + 1, i + 1, last)) || was.length + 1 >= PARAGRAPH_TIMES) return paras.slice(0, i).join('\n\n').trimEnd();
    }
    was.push(i);
    before.set(p, was);
  }
  // The paragraph still being written, while it reads as a copy of an earlier one.
  if (!strict && normed[last] && normed.some((p, j) => j < last && p.length >= 30 && p.startsWith(normed[last]))) repeated.add(last);
  // Sentences come in order, so the paragraph each is in moves only forward.
  let para = 0;
  const inRepeated = (index: number) => {
    while (para + 1 < starts.length && starts[para + 1] <= index) para++;
    return repeated.has(para);
  };
  const counts = new Map<string, number>();
  const secondAt = new Map<string, number>();
  // Each run of words is taken whole and kept only when a full stop, ! or ? ends it. The pattern with the stop required
  // tried again from every letter of a long run with none (a list, a run of x's): 40,000 such characters took 4 s a look,
  // and the whole app stood still while an answer like that streamed.
  // `sentences` false: a plan's steps repeat whole sentences by design ("Link styles.css in the head." in every page's
  // brief), and this check cut Qwen 4's plans after three or four steps (8 Dec 2026); a loop of paragraphs still ends it.
  if (!sentences) return repeatedCode(text, code);
  for (const m of text.matchAll(/[^.!?\n]+[.!?]?/g)) {
    if (!/[.!?]$/.test(m[0]) || inCode(m.index) || inRepeated(m.index)) continue;
    const s = norm(m[0]);
    if (s.length < 25) continue;
    const n = (counts.get(s) ?? 0) + 1;
    counts.set(s, n);
    if (n === 2) secondAt.set(s, m.index);
    // A third time shows the loop; the answer is kept up to where the second began.
    if (n === 3) return text.slice(0, secondAt.get(s)).trimEnd();
  }
  return repeatedCode(text, code);
}

/** How many times a paragraph may come, with new text between, before it counts as a loop (the fourth ends it). */
export const PARAGRAPH_TIMES = 4;

/**
 * After a paragraph came again, the one after it repeats the one after its earlier copy: a cycle (A B A B). The one
 * after may still be being written (`last`): then its first 30 characters (or all of a shorter one) are enough.
 */
function cycleGoesOn(normed: string[], was: number, now: number, last: number): boolean {
  const old = normed[was];
  const next = normed[now];
  if (now > last || !old || !next) return false;
  if (now < last) return next === old;
  return next.length >= Math.min(30, old.length) && old.startsWith(next);
}

/** The same eight lines (160 characters or more) a third time inside a code block: cut where the second began. */
function repeatedCode(text: string, code: [number, number][]): string | null {
  const WINDOW = 8;
  for (const [x, y] of code) {
    const lines: { s: string; at: number }[] = [];
    let at = x;
    for (const line of text.slice(x, y).split('\n')) {
      lines.push({ s: line.trim(), at });
      at += line.length + 1;
    }
    const seen = new Map<string, { n: number; second: number }>();
    for (let i = 0; i + WINDOW <= lines.length; i++) {
      const w = lines.slice(i, i + WINDOW).map(l => l.s).join('\n');
      if (w.length < 160) continue;
      const e = seen.get(w) ?? { n: 0, second: 0 };
      e.n++;
      if (e.n === 2) e.second = lines[i].at;
      seen.set(w, e);
      if (e.n === 3) return text.slice(0, e.second).trimEnd();
    }
  }
  return null;
}

/** How long the end of an answer must be one short piece over and over (see sameRunCut). */
export const SAME_RUN = 1200;
/**
 * The same for a piece of one or two characters ("6666…", "xyxy…"): nothing a person wants written is that long, and
 * 1,200 characters of it is minutes on a slow model. A ruled line ("-----", "=====") or a row of dots stays well under it.
 */
export const SAME_RUN_SHORT = 200;

/**
 * The end of the answer is one piece of 1 to 16 characters written again and again for SAME_RUN characters or more,
 * or SAME_RUN_SHORT for a piece of one or two ("xxxx…" with no sentence, paragraph or line to repeat, so the checks
 * above never see it; a 2B model wrote 52,000 x's). Cut where that run began, keeping its first 80 characters so the reader sees what happened. Only the end is
 * looked at: a run still growing is the loop, and the look costs the same however long the answer is.
 */
function sameRunCut(text: string): string | null {
  const n = text.length;
  for (let unit = 1; unit <= 16; unit++) {
    const run = unit <= 2 ? SAME_RUN_SHORT : SAME_RUN;
    if (n < run + 16) continue;
    let i = n - run;
    while (i < n && text[i] === text[i - unit]) i++;
    if (i < n) continue;
    let start = n - run;
    while (start - unit > 0 && text[start - 1] === text[start - 1 + unit]) start--;
    return text.slice(0, start + 80).trimEnd();
  }
  return null;
}

/**
 * repeatCut for an answer as it streams: looked at again once the text has grown by a sixteenth since the last look
 * (200 characters at least), not at every word-piece. Each look reads the whole answer, so looking every word-piece cost
 * 10 s of CPU over an 8K-token answer and 35 s over a 16K one (measured); this is linear. A loop is cut at the same place,
 * a little later in the stream.
 */
export function repeatWatch(sentences = true): (text: string) => string | null {
  let at = 0;
  return text => {
    // A new round of the same answer (after its tool calls) starts again from no text: so does the watch, or a loop in
    // it went unseen until it passed the last round's length (chat core C5: caught after 170 repeats, not 2).
    if (text.length < at) at = 0;
    if (text.length - at < Math.max(200, at / 16)) return null;
    at = text.length;
    return repeatCut(text, sentences);
  };
}

export interface Streamed {
  text: string;
  tokens: number;
  perSecond: number;
  /** Tokens of the prompt read a second (0 when the model did not say). */
  read: number;
  /** How many tokens of the prompt it read this turn (what was cached not counted; 0 when it did not say). */
  readTokens?: number;
  /** Every round of the answer summed (reading and writing times, tokens reused from the cache); absent when the runner gave none. */
  rounds?: RoundsSummary;
  /** The request's system text, tools and settings as the runner got them (src/sentlast.ts); absent when none was sent. */
  sent?: SentRecord;
  /** True when the answer stopped because it reached its length limit (not because it was finished). */
  cut: boolean;
  /** What the model worked out before its answer ('' when it did not think), and for how many seconds. */
  thought: string;
  thoughtSeconds: number;
  /**
   * Why the working was stopped before the answer: it went round in circles ('loop'), ran past its room ('long'), or
   * Answer now was pressed ('hurry'). The answer was then asked for with the working so far (finalStyle); when that too
   * came back empty, the working's last part stands in for it (fromWorking).
   */
  thoughtStopped?: ThoughtStop;
  /** The answer asked for after the stop came back empty, so `text` is the working's last part (workingInstead). */
  fromWorking?: boolean;
  /**
   * Words written before a round of tool calls (a first try, then a search or a file read): taken off the screen when
   * the calls start and kept here, in order, to be folded above the answer. Never sent to the model again.
   */
  drafts?: string[];
  /** Seconds from the ask to the first word-piece (reading the prompt, loading, thinking); 0 when none came. */
  firstWord?: number;
  /** The longest quiet between two word-pieces, in seconds (0 when under one). */
  longestGap?: number;
  /** Set when the model went quiet for this many seconds part-way and the answer was ended there (it is offered Continue). */
  stalled?: number;
  /** How the word-pieces came from the runner, every round (src/delivery.ts): worked out only when asked (a Max answer). */
  delivery?: () => DeliveryRead | null;
}

/** An answer that has begun and then gets no word-piece for this long is ended and offered Continue: a hung runner, not a slow one. */
export const STALL_MS = 10 * 60_000;
/** Before the first word, a runner that sends nothing at all is waited on this many times STALL_MS, then ended. */
export const QUIET_START = 6;
/** STALL_MS, or TOMLIN_STALL_SECONDS (at least 1) for tests: the quiet limits are an hour and ten minutes otherwise. */
export function stallDefault(): number {
  const s = Number(process.env.TOMLIN_STALL_SECONDS);
  return Number.isFinite(s) && s >= 1 ? s * 1000 : STALL_MS;
}
/**
 * The most word-pieces an answer may stream: what was asked, with room to spare. A runner that writes on past it (one
 * that does not keep to max_tokens) is ended there as cut, not left writing until Stop (stress test CHAT-S8, 5 Dec 2026).
 */
export const overrunAt = (maxTokens: number): number => Math.ceil(maxTokens * 1.5) + 256;
/** "an hour", "10 minutes", "40 seconds": how long a quiet limit is, in words. */
function quietWords(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s >= 3600 && s % 3600 === 0) return s === 3600 ? 'an hour' : `${s / 3600} hours`;
  if (s >= 60) return `${Math.round(s / 60)} minute${Math.round(s / 60) === 1 ? '' : 's'}`;
  return `${s} second${s === 1 ? '' : 's'}`;
}

export type ThoughtStop = 'loop' | 'long' | 'hurry';

/**
 * How a chat is asked. `plain`: a Default hire (plainStyle). `think`: Think was chosen. `onThought`: the working so far.
 * `hurry`: Answer now, pressed while it is still working: the working stops and the answer is asked for.
 */
export interface AskOpts {
  plain?: boolean;
  /**
   * TOMLIN's own housekeeping ask (a fold's summary): the person's standing rules are not added. A small model copied them
   * into the summary ("no deletions or changes without consent. Password handling strict"), and they took its room.
   */
  noRules?: boolean;
  /** false: the repeat watch lets a sentence come again (a plan's briefs share sentences); see repeatCut. */
  repeatSentences?: boolean;
  think?: boolean;
  /** The working's room in word-pieces, one of THINK_SIZES (the default when not given). */
  thinkRoom?: number;
  onThought?: (thought: string, seconds: number) => void;
  hurry?: AbortSignal;
  /** Asked again after its working was stopped: not asked a third time. */
  final?: boolean;
  /**
   * Someone is watching the chat (2 Dec 2026): when the loop check fires, the working is not stopped; this is called
   * with the seconds of working so far, and the person decides. It resolves true for "end now" (stopped as before) or
   * false for "continue for longer"; the model keeps working while it waits. `over` aborts once the working has ended
   * (the answer began, the stream ended, Stop), so the question can be taken away. Unset (the queue, agents, a guest's
   * or an older PC's ask over a link): the loop check stops the working at once. A linked PC that serves a watched chat
   * sends the question back to the PC that asked (src/jobrun/loopask.ts).
   */
  loopAsk?: (seconds: number, over: AbortSignal) => Promise<boolean>;
  /** Whether this model's chat template takes enable_thinking, for the final ask (unset: as noteTemplate last saw it). */
  thinkSwitch?: boolean;
  /**
   * Shows the working's last part standing in for an empty answer (workingInstead). Given, it is used instead of onText:
   * that text repeats by nature after a loop stop, so it must not go through the caller's repeat watch. Unset: onText.
   */
  onStandIn?: (text: string) => void;
  /** On a linked PC: the request id the answer is kept under there if the connection is lost (src/outbox.ts). */
  rid?: string;
  /** How far the model is through reading the prompt, before the first word (a long chat takes minutes on a slow PC). */
  onReading?: (r: Reading) => void;
  /**
   * While the model writes a tool call: the tool's name and the characters of its arguments so far. Nothing showed
   * until a call was whole, and a 600-word-piece call on a 5 tok/s card is two minutes of a silent chat (HP 800,
   * overnight test 21 Dec 2026). Callers say it at most once a second (callingWords).
   */
  onCalling?: (name: string, chars: number) => void;
  /** Tools the model may call while it answers (a chat with Web on: src/webtools.ts). */
  tools?: ToolBox;
  /** Web on, for an answer a linked PC writes: its web tools run there (src/jobrun/links.ts remoteBrain). */
  web?: { seed: string[]; perCall: number; total: number };
  /** Inside a round of tool calls: the calls and what they gave so far, sent after the turns (set by streamChat). */
  toolTurns?: Record<string, unknown>[];
  /**
   * The pictures tools sent in the latest round that brought any, by tool_call_id, for a model that can see them: added
   * to those tool messages as they are sent (src/toolpics.ts), never kept in toolTurns (set by streamChat).
   */
  toolPics?: { id: string; pictures: ToolPicture[] }[];
  /** How many times this answer's tool turns were compacted after the context filled (set by streamChat; src/workfold.ts). */
  compacts?: number;
  /** Told when the context filled part-way and the tool turns were compacted to go on. */
  onCompact?: (n: number) => void;
  /**
   * The context still filled after compacting: the runner is asked to start again with a larger one (src/ctxraise.ts),
   * up to MAX_RAISES times an answer. One object for the whole answer (its rounds share it), so the new address holds.
   */
  raise?: RaiseState;
  /** On a PC that answers with its own runner: whether a raise may be asked and where it is told (src/jobrun/raise.ts). */
  raiseGate?: RaiseGate;
  /** Quiet allowed between two word-pieces once the answer has begun, in ms (STALL_MS when not given; for tests). */
  stallMs?: number;
  /** Which round of tool calls this is, 0 the first (set by streamChat). */
  round?: number;
  /** The calls made so far, for a tool box that grows (src/rounds.ts): those of the blocks before, and of this block, and how its rounds ended (set by streamChat). */
  callsSeen?: RoundsSeen;
  /** The tools whose last call could not be read and was asked for again: a second broken one is not asked again (set by streamChat). */
  retrying?: string[];
  /** The calls made in each of the last LOOP_TIMES - 1 rounds of this answer, by name and arguments (set by streamChat). */
  roundCalls?: string[][];
  /** The answer was asked again once with ToolBox.recheck's correction: not rechecked again (set by streamChat). */
  rechecked?: boolean;
  /** Rounds of this answer not counted, all their calls refused by safe mode (src/rounds.ts freeRound; set by streamChat). */
  freeRounds?: number;
  /**
   * The caller asks for words itself when the answer comes back empty after tool calls (Help, src/server/help.ts, with
   * its own words for a place it showed): the engine's own ask (EMPTY_AGAIN) is then not made, so the model is not
   * asked twice.
   */
  ownEmptyAgain?: boolean;
  /** The timings of each round of this answer, kept as the rounds go by (set by streamChat; src/speedline.ts). */
  tally?: AnswerTally;
  /** Pictures for a model here started with its vision add-on, each on the message it came with (src/askpics.ts). */
  pictures?: PicTurn[];
}

/** One answer's context raises: `ask` starts the runner again larger and gives its address (null: it stays as it was). */
export interface RaiseState {
  ask: (signal: AbortSignal) => Promise<string | null>;
  /** The runner's address after the last raise. */
  base?: string;
  times: number;
}

/** Who allows a raise ('' from `why` when it may) and where it is said. */
export interface RaiseGate {
  /** This PC's name as the person reading the answer knows it. */
  pc: string;
  why: () => string;
  say: (text: string) => void;
}

/**
 * Tools for one answer: their definitions (OpenAI's form, which llama-server takes) and running one by name with the
 * arguments the model wrote. `rounds`: how many rounds of calls before the answer is asked for with the tools off.
 */
export interface ToolBox {
  defs: unknown[];
  /** `round`: which round of calls this is, 0 the first. */
  run: (name: string, args: string, signal: AbortSignal, round: number) => Promise<string>;
  /** Told as each call starts, with its name and the arguments as the model wrote them. */
  onCall?: (name: string, args: string) => void;
  /** Told of a call that could not be read (answered with why, and asked for again once), with its name and why. */
  onBroken?: (name: string, why: string) => void;
  /** Told of a call written to a tool that was not offered (answered "no tool called …"), with its name. */
  onMissing?: (name: string) => void;
  /** Told of a call not run because it was made word for word in each of the rounds before (REPEATED_CALL), with its name. */
  onRepeat?: (name: string) => void;
  /** Whether a call by this name may run beside the others in its round (unset: one after another). */
  parallel?: (name: string) => boolean;
  /** A long answer's tool turns made smaller before the next ask (src/researchtools.ts foldToolTurns). Unset: sent whole. */
  fold?: (turns: Record<string, unknown>[]) => Record<string, unknown>[];
  rounds: number;
  /**
   * Told once when the rounds are used up with the model still calling tools: it is asked for its answer with the
   * tools off, with `rounds` the limit it reached (grown ones too). Not for Answer now or any other last ask. `end`: why a
   * box that grows was given no more (src/rounds.ts growRounds); unset for a box that does not grow.
   */
  onOutOfRounds?: (rounds: number, end?: RoundsEndSaid) => void;
  /**
   * Asked after each round of calls: true ends the calls there (an MCP server stopped answering: src/mcp/kit.ts
   * goneNote), so the next ask has the tools off. It is not said to have run out of rounds.
   */
  halt?: () => boolean;
  /**
   * More rounds for an answer that is getting on (src/rounds.ts): when `rounds` are used up, `step` more while the last
   * block read or saved a file it had not before and did not loop, never past `most`. Unset: `rounds` is the end.
   */
  grow?: Grow;
  /**
   * Counts, added to by the engine when set: every call made (`calls`, broken ones too), every call answered with the
   * could-not-be-read error and asked for again (`retried`), and every call still broken on its second try (`failed`).
   */
  stats?: { calls: number; retried: number; failed: number };
  /**
   * Asked of an answer that ended in words with no call, while rounds are left: a correction to ask it once more with
   * (its tools still on, its words kept as a draft), or '' to keep it. An answer that says "Saved notes.md" with no
   * save made is asked to save it or say it did not (src/filetools.ts claimRecheck). Never asked of the answer to it.
   */
  recheck?: (text: string) => string;
  /**
   * The answer was offered a program's MCP tools: `recheck` asks again when it claims a change there with no call
   * (src/claims.ts). Goes over the link (src/jobrun/tooltalk.ts), so the model's PC builds that recheck itself.
   */
  claimCheck?: boolean;
  /**
   * The pictures a call sent back that the model is to be shown, asked with the exact result text `run` gave (taken
   * once; src/toolpics.ts PictureShelf). Unset, or none: the result goes as text only.
   */
  picturesOf?: (result: string) => ToolPicture[];
}

/**
 * Reading the prompt, from llama.cpp's progress (return_progress): `total` word-pieces in the prompt, `cached` already
 * read on an earlier turn (not read again), `done` read so far (the cached ones included), `ms` spent on it.
 */
export interface Reading {
  total: number;
  cached: number;
  done: number;
  ms: number;
}

/** A Reading from anything (a linked PC's line): null when it is not one. */
export function cleanReading(x: unknown): Reading | null {
  const r = x as Record<string, unknown> | null;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : -1);
  const total = n(r?.total), cached = n(r?.cached ?? r?.cache), done = n(r?.done ?? r?.processed), ms = n(r?.ms ?? r?.time_ms);
  return total > 0 && cached >= 0 && done >= 0 && ms >= 0 ? { total, cached: Math.min(cached, total), done: Math.min(done, total), ms } : null;
}

/** A model server that cannot continue a cut answer from where it stopped (no prefill for this model's template). */
export class NoPrefill extends Error {}

/**
 * The chat came to more word-pieces than the model's context holds, as llama.cpp counted them (the app's count is a
 * guess of 3 characters each; JSON and lock files are nearer 2).
 */
export class ContextFull extends Error {
  readonly tokens: number;
  readonly ctx: number;
  constructor(tokens: number, ctx: number) {
    super(`the chat came to ${tokens.toLocaleString('en-GB')} word-pieces, more than the ${ctx.toLocaleString('en-GB')} this model's context holds`);
    this.tokens = tokens;
    this.ctx = ctx;
  }
}

/** llama.cpp's "exceeds the available context size" answer as a ContextFull; null for any other. */
export function contextFull(said: string): ContextFull | null {
  try {
    const e = (JSON.parse(said) as { error?: { type?: string; n_prompt_tokens?: number; n_ctx?: number } }).error;
    return e?.type === 'exceed_context_size_error' && Number(e.n_prompt_tokens) > 0 && Number(e.n_ctx) > 0 ? new ContextFull(Number(e.n_prompt_tokens), Number(e.n_ctx)) : null;
  } catch {
    return null;
  }
}

/** When a model cannot continue its own cut answer (no prefill), it is asked to go on instead. */
export const CONTINUE_ASK = 'Your last answer was cut off by its length limit. Carry on from exactly where it stopped: do not repeat anything, do not greet or explain, start with the next character (inside a code block, carry on the code).';

/**
 * Continue on a model of a linked PC: the turns end with the person's ask to carry on, never with the cut answer. A linked
 * PC takes only a conversation that ends with the person's message (src/brains.ts cleanTurns), so a Continue sent as it is
 * was refused ("the conversation sent was not in the expected form", Z820 on 2.0.95, 17 Nov 2026). Other turns pass as they are.
 */
export function withContinueAsk<T extends { role: string; content: string }>(turns: T[]): T[] {
  return turns.at(-1)?.role === 'assistant' ? [...turns, { role: 'user', content: CONTINUE_ASK } as T] : turns;
}

/**
 * Asks llama.cpp's server at `base` and calls `onText` with the whole visible answer so far after each piece. Stops
 * when `signal` aborts (the caller aborts for the person's Stop button, a loop, or the limits). `plain`: a Default
 * hire, asked with plainStyle. A model's working before its answer (llama.cpp sends it apart, as reasoning_content, or
 * it comes inside <think> tags) is never shown as the answer: it goes to `onThought`.
 */
/**
 * A request to a model runner as JSON, every text made whole: a length limit that cut an emoji in two (a note, a log
 * line, a page part, a step summary) leaves half of it, and llama-server refuses the whole request over one lone half
 * (a 500, measured), and every later turn that carries that text with it.
 */
export const runnerJson = (body: unknown): string => JSON.stringify(body, (_k, v: unknown) => (typeof v === 'string' ? v.toWellFormed() : v));

/**
 * fetch for a model runner, with no time limit on its reply. Node's fetch gives up when no headers come for 300 s, or
 * no bytes between two pieces for 300 s, and a runner sends none while it works: llama-server while it reads a prompt
 * (a progress line once a 2048-token batch, at best), the picture runner until its job is queued. A slow CPU reading a
 * long prompt went past that and the answer failed. The limit is lifted with the agent Node's own fetch uses (made
 * with no time limits); on a Node without it, plain fetch. Stop still ends it: that is the request's signal.
 */
let patient: object | false | null = null;
export async function runnerFetch(url: string, init: RequestInit = {}): Promise<Response> {
  if (patient === null) {
    // Node sets up its fetch agent on the first fetch: a data: address costs nothing.
    await fetch('data:,').catch(() => undefined);
    const agent = (globalThis as unknown as Record<symbol, { constructor?: new (o: object) => object } | undefined>)[Symbol.for('undici.globalDispatcher.1')];
    try {
      patient = agent?.constructor ? new agent.constructor({ headersTimeout: 0, bodyTimeout: 0 }) : false;
    } catch {
      patient = false;
    }
  }
  return fetch(url, patient ? ({ ...init, dispatcher: patient } as RequestInit) : init);
}

/** Told of every answer that came back whole, with the runner's address and its writing speed (the run history). */
export const answered: { on: ((base: string, perSecond: number | null) => void) | null } = { on: null };

/**
 * What a runner's refusal says, in words: a web page (a proxy's or a server's "503 Service Unavailable" page) loses its
 * markup, scripts and styles, so the person is not shown raw HTML. At most 200 characters.
 */
export function plainReply(body: string): string {
  if (!/<(!doctype|html|head|body|title|p|h\d|div|pre)\b/i.test(body)) return body.slice(0, 200);
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1] ?? '';
  const text = body
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '‹')
    .replace(/&gt;/gi, '›')
    .replace(/\s+/g, ' ')
    .trim();
  const said = text || title.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return (said || 'a web page with no words in it').slice(0, 200);
}

/** What each round of one answer reported, and what the runner was given, for the speed line. */
export interface AnswerTally {
  rounds: RoundTimes[];
  tools: number;
  /** The first round's request as the runner got it, without the person's messages (src/sentlast.ts). */
  sent?: SentRecord;
  /** When each word-piece came, every round (src/delivery.ts); a gap between rounds (tool calls) is not counted. */
  pace?: Watch;
}

/**
 * One answer from the runner at `base`: every round of it (tool calls, a final ask) is added up, and one line is written
 * to the log when the answer is over, however it ended (src/speedline.ts). The streaming itself is streamRound.
 */
export async function streamChat(base: string, model: string, turns: ChatTurn[], onText: (text: string) => void, signal: AbortSignal, maxTokens = MAX_ANSWER, opts: AskOpts = {}): Promise<Streamed> {
  // A round inside an answer that is already counted adds to its tally; the first one owns it and writes the line.
  if (opts.tally) return streamRound(base, model, turns, onText, signal, maxTokens, opts);
  const pace = deliveryWatch();
  const tally: AnswerTally = { rounds: [], tools: 0, pace };
  try {
    const got = await streamRound(base, model, turns, onText, signal, maxTokens, { ...opts, tally });
    pace.done();
    const rounds = sumRounds(tally.rounds);
    if (tally.sent) noteSent(tally.sent);
    return { ...got, ...(rounds ? { rounds } : {}), ...(tally.sent ? { sent: tally.sent } : {}), delivery: () => pace.result() };
  } finally {
    // Not waited for: the answer is not held back for a line in the log.
    void writeSpeedLine(opts.raise?.base ?? base, model, turns, tally);
  }
}

/** Written once, after the answer; never throws (the context is read with a 2 s wait). */
async function writeSpeedLine(base: string, model: string, turns: ChatTurn[], tally: AnswerTally): Promise<void> {
  try {
    const sum = sumRounds(tally.rounds);
    if (!sum) return;
    const ctx = await contextOf(base);
    log.info('speed', speedLine({ model, sum, ...(ctx ? { ctx } : {}), tools: tally.tools, systemChars: withRules(turns, rulesHere()).filter(t => t.role === 'system').reduce((n, t) => n + t.content.length, 0) }));
  } catch {
    // A line that cannot be written never costs an answer.
  }
}

/**
 * A tool answer's turns folded for the next round (src/workfold.ts): the context size is asked only once they pass the
 * old fixed point, since below it nothing folds whatever the context.
 */
async function foldNow(base: string, turns: ChatTurn[], work: Record<string, unknown>[], answerTokens: number): Promise<Record<string, unknown>[]> {
  if (workSize(work) <= WORK_FOLD_OVER && !wasFolded(work)) return work;
  const other = turns.reduce((n, t) => n + (typeof t.content === 'string' ? t.content.length : JSON.stringify(t.content ?? '').length), 0);
  return foldWork(work, foldOverFor(await contextSoon(base), other, answerTokens));
}

const ctxSeen = new Map<string, { n: number; at: number }>();
/** contextOf, kept for a minute per address: a tool answer asks it before each round's fold (src/workfold.ts foldOverFor). */
export async function contextSoon(base: string): Promise<number> {
  const had = ctxSeen.get(base);
  if (had && Date.now() - had.at < 60_000) return had.n;
  const n = await contextOf(base);
  if (n > 0) ctxSeen.set(base, { n, at: Date.now() });
  return n;
}

/** The context size a runner was started with (llama-server /props); 0 when it cannot be read in 2 s. */
export async function contextOf(base: string): Promise<number> {
  try {
    const r = await runnerFetch(`${base}/props`, { headers: runnerHeaders(base), signal: AbortSignal.timeout(2000) });
    if (!r.ok) return 0;
    const n = Number(((await r.json()) as { default_generation_settings?: { n_ctx?: unknown } }).default_generation_settings?.n_ctx);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  } catch {
    return 0;
  }
}

/** Whose standing rules this request gets: work for a linked PC (the meter's scope says whom) gets only what it sent. */
const rulesHere = () => rulesNow(!!scope.getStore()?.forPc);

async function streamRound(base: string, model: string, turns: ChatTurn[], onText: (text: string) => void, signal: AbortSignal, maxTokens = MAX_ANSWER, opts: AskOpts = {}): Promise<Streamed> {
  // The runner was started again with a larger context part-way (opts.raise): every later round goes to its new address.
  if (opts.raise?.base) base = opts.raise.base;
  const chosen = opts.plain ? plainStyle(model, opts.think) : chatStyle(model, opts.think);
  // The final ask needs to know whether the template takes enable_thinking. Unless the caller read the model file, the
  // runner's own template is read now (one quick local ask; a note kept by address can belong to the model loaded there
  // before): an answer for a linked PC with no tools offered never read it, so Xing was told only reasoning_effort, which
  // its template ignores, reasoned again and wrote nothing (XL2).
  const takes = opts.final ? (opts.thinkSwitch ?? ((await readSwitch(base, signal)) || (switchAt.get(base) ?? false))) : false;
  const style = opts.final ? finalStyle(model, chosen, takes) : chosen;
  // The working's room: as asked, else 12k for a model that always reasons (ALWAYS_ROOM), else the default.
  const room = opts.thinkRoom ?? (alwaysReasons(model) ? ALWAYS_ROOM : THINK_ROOM);
  // Working from a model filed as never thinking (its name says nothing of it): it reasons whatever is asked. A model with
  // a Think switch is trusted to keep to it.
  const unasked = !opts.think && !opts.final && thinksOf(model) === 'never';
  // Its own stop as well as the caller's: working that goes round in circles is stopped here (below).
  const ac = new AbortController();
  const stop = () => ac.abort();
  signal.addEventListener('abort', stop);
  // Stopped before it began (the page closed while the turn waited): no 'abort' event comes for that, so it stops now.
  if (signal.aborted) ac.abort();
  // Answer now: set once the stream is open (below).
  let hurry: (() => void) | null = null;
  // Tools: offered while rounds are left; the last round says none may be called, so the model answers in words.
  const round = opts.round ?? 0;
  // The rounds used up with calls in the last one: this is the ask with the tools off (Answer now and the like are final).
  if (opts.tools && round > 0 && round >= opts.tools.rounds && !opts.final && !opts.tools.halt?.()) opts.tools.onOutOfRounds?.(opts.tools.rounds, opts.callsSeen?.end);
  const inTemplate = !!opts.tools && toolsInTemplate(model);
  // In the template, the tools are left out once the rounds are used up (llama.cpp's own: tool_choice none).
  const tools = !opts.tools ? {} : inTemplate ? (round >= opts.tools.rounds ? {} : { chat_template_kwargs: { ...((style.sampling.chat_template_kwargs as Record<string, unknown> | undefined) ?? {}), tools: opts.tools.defs } }) : { tools: opts.tools.defs, tool_choice: round >= opts.tools.rounds ? 'none' : 'auto' };
  const stallMs = opts.stallMs ?? stallDefault();
  try {
    // A runner that takes the ask and never answers at all (not even its headers) is ended after the same quiet as one
    // that opened its answer and sent nothing: it was waited on for ever, and a linked PC's line with it (5 Dec 2026).
    let unanswered = false;
    const firstReply = setTimeout(() => {
      unanswered = true;
      ac.abort();
    }, stallMs * QUIET_START);
    // The standing rules of the person asking: this PC's owner's, or for work a linked PC asked, the ones it sent (SEC-02).
    const request = { messages: [...withPictures(turnsFor(opts.noRules ? turns : withRules(turns, rulesHere()), style), opts.pictures ?? []), ...withToolPictures(opts.toolTurns ?? [], opts.toolPics)], stream: true, max_tokens: maxTokens, ...style.sampling, ...tools, return_progress: true };
    // What the runner gets, noted once an answer (its first round): never the person's messages, only their lengths.
    if (opts.tally && !opts.tally.sent) opts.tally.sent = sentOf(model, request);
    let res: Response;
    try {
      res = await runnerFetch(`${base}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...runnerHeaders(base) },
        // return_progress: llama.cpp says how far it has read the prompt, once a batch, before the first word. Asked
        // always, not only when it is shown: a line now and then keeps the stream from going quiet on a long prompt.
        body: runnerJson(request),
        signal: ac.signal,
      });
    } catch (error) {
      if (unanswered && !signal.aborted) throw new Error(`The model server took the question and sent nothing back for ${quietWords(stallMs * QUIET_START)}, so the answer was stopped. Press Send again, or reconnect the model if it happens again.`);
      throw error;
    } finally {
      clearTimeout(firstReply);
    }
    /**
     * What the runner refused with, before the stream or part-way through it (`status` 0): the context-full path
     * (compact, then raise) or the error in words. Part-way it was skipped as a line with no choices, so the answer ended
     * empty or cut with no reason and the context-full path was never tried (tool audit T4).
     */
    const refused = async (all: string, status: number): Promise<Streamed> => {
      const said = plainReply(all);
      if (status === 400 && turns.at(-1)?.role === 'assistant' && /prefill/i.test(said)) throw new NoPrefill(said);
      const full = contextFull(all);
      // Filled part-way through a tool answer: compacted with a handoff and asked again (at most MAX_COMPACTS times),
      // so the rounds already done are not lost (17 Dec 2026: a Rust hire lost three turns of saves at 64k).
      const n = opts.compacts ?? 0;
      if (full && opts.tools && opts.toolTurns?.length && n < MAX_COMPACTS && !signal.aborted) {
        log.info('chat', `${model}: ${full.message} part-way; tool turns compacted (${n + 1} of ${MAX_COMPACTS})`);
        opts.onCompact?.(n + 1);
        return streamChat(base, model, turns, onText, signal, maxTokens, { ...opts, toolTurns: compactWork(opts.toolTurns), compacts: n + 1 });
      }
      // Compacted as far as it goes and still full: the runner started again with a larger context, and the same ask sent
      // again (fold, compact twice, 96k, 128k, then the error).
      const up = full && opts.tools && opts.toolTurns?.length && opts.raise && opts.raise.times < MAX_RAISES && !signal.aborted ? await opts.raise.ask(signal).catch(() => null) : null;
      if (up && !signal.aborted) {
        opts.raise!.base = up;
        opts.raise!.times += 1;
        log.info('chat', `${model}: ${full!.message} after compacting; context raised (${opts.raise!.times} of ${MAX_RAISES})`);
        return streamChat(up, model, turns, onText, signal, maxTokens, opts);
      }
      if (full) throw full;
      if (status) throw new Error(`The model server answered ${status}: ${said}`);
      let words = said;
      try {
        const e = (JSON.parse(all) as { error?: unknown }).error;
        words = String(typeof e === 'string' ? e : ((e as { message?: unknown } | null)?.message ?? said)).slice(0, 200);
      } catch {
        // Not JSON: said as it came.
      }
      throw new Error(`The model server failed part-way through the answer: ${words}`);
    };
    if (!res.ok || !res.body) return refused(await res.text().catch(() => ''), res.status);
    let raw = '';
    let reasoning = '';
    // Timed by a clock that only goes forward, not the PC's clock: one put right part way never looks like a stall.
    const clock = () => performance.now();
    const t0 = clock();
    let thoughtEnd = 0;
    const thoughtSoFar = () => [reasoning.trim(), thinkingText(raw)].filter(Boolean).join('\n\n');
    // A small model can think in a loop ("Wait, looking at the first turn..." again and again) until the whole allowance
    // is spent, minutes on a slow PC: checked as the working grows, before the answer has begun. So is its length, and
    // Answer now (`hurry`) stops it whenever he presses it.
    let stopped: ThoughtStop | null = null;
    const halt = (why: ThoughtStop) => {
      if (stopped || thoughtEnd) return;
      stopped = why;
      ac.abort();
    };
    hurry = () => halt('hurry');
    opts.hurry?.addEventListener('abort', hurry);
    let checkedAt = 0;
    // Someone watching (opts.loopAsk): a suspected loop is put to them, and the working goes on while they decide. After
    // "continue for longer", only the working written since counts, and it is not asked again until at least as long
    // again has passed as it had worked when last asked (2 Dec 2026).
    const loopOver = new AbortController();
    let asking = false;
    let loopFrom = 0;
    let quietUntil = 0;
    let latest = '';
    const watch = (thought: string) => {
      latest = thought;
      if (thoughtEnd || thought.length - checkedAt < 200) return;
      checkedAt = thought.length;
      // Its room is in word-pieces: about 3 characters each in English, about one each in Chinese, Japanese or Korean,
      // which never reached 3 characters a piece before the runner's own limit, so no answer came (chat core C2).
      if (thought.length > room * 3 || pieces > room) halt('long');
      else if (!asking && clock() >= quietUntil && thinkingLoops(thought.slice(loopFrom))) {
        if (!opts.loopAsk) return halt('loop');
        asking = true;
        const ranFor = clock() - t0;
        opts.loopAsk(Math.round(ranFor / 1000), loopOver.signal).then(end => {
          asking = false;
          if (loopOver.signal.aborted) return;
          if (end) return halt('loop');
          loopFrom = latest.length;
          quietUntil = clock() + ranFor;
        }, () => {
          asking = false;
          if (!loopOver.signal.aborted) halt('loop');
        });
      }
    };
    let tokens = 0;
    let perSecond = 0;
    let read = 0;
  let readTokens = 0;
    let cut = false;
    let timings: Parameters<typeof usedFromTimings>[0] = null;
    // Each streamed piece is one token from llama.cpp: counted with the clock, for the speed when its own timings never
    // come (they ride on the last chunk, which an answer ended early by the repeat check, Stop or Answer now never gets).
    let pieces = 0;
    let firstAt = 0;
    let lastAt = 0;
    let longestGap = 0;
    // A model that has begun writing and then goes quiet for STALL_MS is ended, not waited on for ever. Before the first
    // word a runner that sends nothing at all (no reading progress either) for QUIET_START times that long (an hour) is
    // ended too: the stream was opened and then nothing came. A slow read of a long prompt sends its progress, and a
    // slow start that is only slow is given far longer than a stall.
    let stalled = 0;
    let heardAt = t0;
    let silent = false;
    // Ended for writing on past what was asked (overrunAt): kept as cut.
    let overran = false;
    const watchdog = setInterval(() => {
      if (stalled) return;
      if (lastAt && clock() - lastAt >= stallMs) {
        stalled = Math.max(1, Math.round((clock() - lastAt) / 1000));
        ac.abort();
      } else if (!lastAt && clock() - heardAt >= stallMs * QUIET_START) {
        stalled = Math.max(1, Math.round((clock() - heardAt) / 1000));
        silent = true;
        ac.abort();
      }
    }, Math.max(20, Math.min(5000, Math.floor(stallMs / 4))));
    watchdog.unref();
    // Tool calls, as they stream in: each by its index, its name once, its arguments in pieces.
    const calls: { id: string; name: string; args: string }[] = [];
    // An error the runner sent after the stream opened, as it came (handled by `refused` once the stream is left).
    let streamFault = '';
    let buffer = '';
    const decoder = new TextDecoder();
    try {
      // A line end after the stream, so its last line is read even when the server sent none after it.
      const body = res.body as unknown as AsyncIterable<Uint8Array>;
      const stream = (async function* () { yield* body; yield new TextEncoder().encode('\n'); })();
      for await (const chunk of stream) {
        buffer += decoder.decode(chunk, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') continue;
          let msg: { choices?: Array<{ delta?: { content?: string; reasoning_content?: string; tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }> }; finish_reason?: string | null }>; timings?: { predicted_n?: number; predicted_per_second?: number; prompt_n?: number; prompt_per_second?: number; prompt_ms?: number; predicted_ms?: number; cache_n?: number } };
          try {
            msg = JSON.parse(data);
          } catch {
            continue;
          }
          // A line that is JSON but no message (a bare null, a number) is skipped like one that is not JSON: it ended the
          // whole answer with a code error (stress test CHAT-S7, 5 Dec 2026).
          if (!msg || typeof msg !== 'object') continue;
          if ((msg as { error?: unknown }).error && !Array.isArray(msg.choices)) {
            streamFault = data;
            break;
          }
          // Only a line the runner really sent counts as heard (a piece, reading progress, its timings): a stream of junk
          // kept the quiet limit from ever ending the answer (stress test CHAT-S8, 5 Dec 2026).
          if ((Array.isArray(msg.choices) || (msg as { prompt_progress?: unknown }).prompt_progress || msg.timings)) heardAt = clock();
          const reading = (msg as { prompt_progress?: unknown }).prompt_progress;
          if (reading && opts.onReading) {
            const r = cleanReading(reading);
            if (r) opts.onReading(r);
          }
          const thinking = msg.choices?.[0]?.delta?.reasoning_content;
          let callAt = -1;
          for (const c of msg.choices?.[0]?.delta?.tool_calls ?? []) {
            // No index (a server other than llama.cpp): the piece adds to the last call, unless it starts a new one
            // (a new id, or a name when the last call already has one).
            const last = calls.length - 1;
            const fresh = last < 0 || !calls[last] || (!!c.id && !!calls[last].id && c.id !== calls[last].id) || (!!c.function?.name && !!calls[last].name);
            const k = Number.isInteger(c.index) && c.index! >= 0 && c.index! < 16 ? c.index! : fresh ? calls.length : last;
            calls[k] ??= { id: '', name: '', args: '' };
            if (c.id) calls[k].id = c.id;
            if (c.function?.name && !calls[k].name) calls[k].name = c.function.name;
            if (c.function?.arguments) calls[k].args += c.function.arguments;
            callAt = k;
          }
          if (callAt >= 0 && opts.onCalling) opts.onCalling(calls[callAt].name, calls.reduce((n, c) => n + (c?.args.length ?? 0), 0));
          if (thinking || msg.choices?.[0]?.delta?.content || msg.choices?.[0]?.delta?.tool_calls?.length) {
            pieces++;
            const now = clock();
            if (lastAt) longestGap = Math.max(longestGap, now - lastAt);
            opts.tally?.pace?.text(now, lastAt > 0);
            lastAt = now;
            firstAt ||= lastAt;
            if (pieces > overrunAt(maxTokens) && !overran) {
              overran = true;
              ac.abort();
            }
          }
          if (thinking) {
            // Working that was not asked for: this model reasons whatever is asked (alwaysReasons, 2 Dec 2026).
            if (!reasoning && unasked) sawReasoning(model);
            reasoning += thinking;
            const so = thoughtSoFar();
            opts.onThought?.(so, Math.round((clock() - t0) / 1000));
            watch(so);
          }
          const piece = msg.choices?.[0]?.delta?.content;
          if (piece) {
            raw += piece;
            // Calls written as text (tools in the template) are never shown as words, nor the start of one coming.
            const shown = inTemplate ? withoutCallComing(visibleText(raw)) : opts.tools ? withoutAnyCall(visibleText(raw)) : visibleText(raw);
            // Still inside <think> tags: the working grows, nothing of the answer yet.
            if (!shown && /<think>/.test(raw)) {
              if (unasked) sawReasoning(model);
              const so = thoughtSoFar();
              opts.onThought?.(so, Math.round((clock() - t0) / 1000));
              watch(so);
            }
            if (shown && !thoughtEnd) {
              thoughtEnd = clock();
              loopOver.abort();
            }
            onText(shown);
          }
          if (msg.choices?.[0]?.finish_reason === 'length') cut = true;
          if (msg.timings) {
            timings = msg.timings;
            tokens = msg.timings.predicted_n ?? tokens;
            perSecond = msg.timings.predicted_per_second ?? perSecond;
            const { prompt_n: n, prompt_per_second: ps } = msg.timings;
            if (n && ps && msg.choices?.[0]?.finish_reason) readings.seen?.(model, n, ps);
            if (ps) read = ps;
            if (n) readTokens = n;
          }
        }
        if (streamFault) break;
      }
    } catch (error) {
      if (!(stopped || stalled || overran) || signal.aborted) throw error;
    } finally {
      clearInterval(watchdog);
      loopOver.abort();
    }
    if (streamFault && !signal.aborted) {
      // Nothing of the answer yet: handled as a refusal before the stream (compacted or raised when the context filled).
      // Part-way, the words so far are not passed off as the whole answer.
      if (!visibleText(raw).trim() && !calls.some(c => c?.name)) return refused(streamFault, 0);
      const full = contextFull(streamFault);
      if (full) throw full;
      return refused(streamFault, 0);
    }
    if (overran) cut = true;
    if (silent && !signal.aborted) {
      const m = Math.round(stalled / 60);
      throw new Error(`The model server sent nothing for ${m >= 1 ? `${m} minute${m === 1 ? '' : 's'}` : `${stalled} second${stalled === 1 ? '' : 's'}`} after it began, so the answer was stopped. Press Send again, or reconnect the model if it happens again.`);
    }
    if (stalled) cut = true;
    // This round's own figures, for the speed line and the answer's summary (every round counts, not only the last).
    const roundTimes = roundOf(timings);
    if (roundTimes) opts.tally?.rounds.push(roundTimes);
    if (opts.tally && opts.tools) opts.tally.tools = Math.max(opts.tally.tools, opts.tools.defs.length);
    if (!perSecond) {
      const fallback = streamedSpeed(pieces, firstAt, lastAt);
      if (fallback) ({ perSecond, tokens } = fallback);
    }
    if (perSecond > 0 && !readings.quiet.has(model)) readings.answered?.(model, { write: perSecond, tokens, ...(read > 0 ? { read } : {}) });
    // Counted however it ended (done, cut, stopped): the work was done all the same.
    const used = usedFromTimings(timings) ?? usedFromPieces(pieces, firstAt, lastAt);
    if (used) readings.used?.(model, used);
    const all = thoughtSoFar();
    const thought = all.length > THOUGHT_KEPT ? `…${all.slice(-THOUGHT_KEPT)}` : all;
    const thoughtSeconds = all ? Math.round(((thoughtEnd || clock()) - t0) / 1000) : 0;
    // The working was stopped: the answer is asked for once more, with as little reasoning as the model can be asked for
    // (finalStyle), with the working so far, which is kept with the answer. (Set inside the stream's callbacks, which the type checker does not follow.)
    const why = stopped as ThoughtStop | null;
    // The model asked for tools: each one is run, and it is asked again with what they gave (the answer so far is
    // written afresh), until it answers in words or the rounds are used up.
    // A Mistral model's call written as text (name[ARGS]{…}) is run as the call it is, when the runner gave no call itself.
    // Then a Qwen call written as text; neither when it is quoted in a code block, nor in template mode when words follow it (T11).
    const inText = opts.tools && !why && !calls.some(c => c?.name) ? textCalls(visibleText(raw), opts.tools.defs, inTemplate) : null;
    // No words and no call, but a whole call to an offered tool ends the working (a Qwen model wrote it before </think>,
    // so the runner put it in the reasoning): it is run, not lost with an empty answer (tool audit T6).
    const inThought = inText && !inText.calls.length && !inText.missing?.length && !inText.broken?.length && !visibleText(raw).trim() ? thoughtCalls(all, opts.tools!.defs) : null;
    const written = inThought ?? inText;
    // A written call to a tool it was not offered is answered "no tool called …" (below), not taken out with the answer.
    const notOffered = (written as { missing?: { id: string; name: string; args: string }[] } | null)?.missing ?? [];
    // A written call to an offered tool that is not whole JSON is answered "could not be read" (below), not left as words.
    const brokenWritten = (written as { broken?: { id: string; name: string; args: string }[] } | null)?.broken ?? [];
    const writtenAll = [...(written?.calls ?? []), ...notOffered, ...brokenWritten];
    const asked = writtenAll.length ? writtenAll : calls.filter(c => c?.name);
    if (asked.length && opts.tools && round < opts.tools.rounds && !why && !signal.aborted) {
      // The words before the calls ("I will look that up", or a first try it then checks) are not the answer: the next
      // round writes it. They are kept as a draft, folded above the answer.
      const draft = (writtenAll.length ? written!.before : visibleText(raw)).trim();
      onText('');
      const ids = asked.map(c => c.id || callId());
      // Arguments that are not a JSON object (cut by the length limit, or a small model's broken JSON) are sent back as
      // {}: llama-server refuses the whole next ask over them (a 500, measured). The call is not run (below).
      // The round's working goes back with its calls, so the next round goes on from it rather than reasoning afresh:
      // GPT-OSS, Qwen with Think, GLM and DeepSeek expect it, and llama.cpp's templates read it (tool audit T5). Only
      // inside this answer (the tool turns are this answer's own), its last REASONING_BACK characters, and without the
      // calls themselves when they were taken from it (T6).
      const working = (inThought ? inThought.thought : all).trim();
      const back = working.length > REASONING_BACK ? working.slice(-REASONING_BACK) : working;
      const said: Record<string, unknown>[] = [{ role: 'assistant', content: writtenAll.length ? written!.before : visibleText(raw), ...(back ? { reasoning_content: back } : {}), tool_calls: asked.map((c, i) => ({ id: ids[i], type: 'function', function: { name: c.name, arguments: jsonObject(c.args) ? c.args : '{}' } })) }];
      // Calls the tools say may run side by side (web pages: each site keeps its own pace, so two sites take turns) start
      // at once; the others run one after another, in order. The results go back in the order they were asked.
      const tools = opts.tools;
      // A call that cannot be read (not offered, arguments not a JSON object, a required argument missing, one of the
      // wrong type) is not run: it is answered with why and the tool's parameters, so the model writes it again. Once
      // per tool: still broken on its next try, it is answered with the error and counted as failed, never asked again.
      const before = new Set(opts.retrying ?? []);
      const retrying = new Set(before);
      const answers = new Map<(typeof asked)[number], string>();
      // A name the tools do not offer is missing however it came: written in the text, or a native call (llama-server
      // passes any name). It used to reach tools.run, which asked the person to allow a tool that does not exist, and
      // the tool test did not count it as broken (tool audit T2).
      const offeredNames = new Set(toolNames(tools.defs));
      // At most MAX_ROUND_CALLS run in one round, and the same call once: a small model in a repeat wrote one call 40
      // times before its length limit, and every copy ran (tool audit T13). The rest are answered in words.
      const ranThisRound = new Set<string>();
      // Every whole call of this round, run or not, for the repeat across rounds (REPEATED_CALL).
      const madeThisRound = new Set<string>();
      // The round ended at the length limit inside its last call (never closed): that call is not run, even when what was
      // written of it reads as whole (an XML value runs to the end), and the model is told it was cut (seen on the Z820: a
      // 600-line save stopped at line 486 was saved, and the model said all 600 were).
      const cutOne = cut ? cutInside(writtenAll.length ? { text: inThought ? all : visibleText(raw), calls: written!.calls, broken: brokenWritten } : null, asked) : null;
      for (const c of asked) {
        if (tools.stats) tools.stats.calls++;
        if (c === cutOne) {
          if (tools.stats) tools.stats.retried++;
          retrying.add(c.name);
          tools.onBroken?.(c.name, 'it was cut off by the length limit');
          answers.set(c, cutCall(c.name));
          continue;
        }
        const missing = notOffered.includes(c) || !offeredNames.has(c.name);
        const why = missing ? '' : callProblem(tools.defs, c.name, c.args);
        if (!missing && !why) {
          // A whole number where the tool takes text goes to it as that text.
          c.args = numbersAsText(tools.defs, c.name, c.args);
          retrying.delete(c.name);
          const same = `${c.name}\u0000${c.args.trim()}`;
          const recent = opts.roundCalls ?? [];
          // Spacing in the JSON does not make it another call.
          const key = `${c.name}\u0000${jsonObject(c.args) ? JSON.stringify(JSON.parse(c.args)) : c.args.trim()}`;
          madeThisRound.add(key);
          if (ranThisRound.has(same)) answers.set(c, SAME_CALL);
          else if (recent.length >= LOOP_TIMES - 1 && recent.slice(-(LOOP_TIMES - 1)).every(r => r.includes(key))) {
            // Made word for word in each of the rounds before: a loop across rounds (T13 counts only within one).
            answers.set(c, REPEATED_CALL);
            tools.onRepeat?.(c.name);
          }
          else if (ranThisRound.size >= MAX_ROUND_CALLS) answers.set(c, TOO_MANY_CALLS);
          else ranThisRound.add(same);
          continue;
        }
        const again = before.has(c.name);
        if (tools.stats) tools.stats[again ? 'failed' : 'retried']++;
        retrying.add(c.name);
        if (missing) tools.onMissing?.(c.name);
        else tools.onBroken?.(c.name, why);
        answers.set(c, missing ? noSuchTool(c.name, toolNames(tools.defs)) : (again ? unreadAgain : unreadCall)(c.name, why, tools.defs));
      }
      const one = async (c: (typeof asked)[number]): Promise<string> => {
        const answer = answers.get(c);
        if (answer !== undefined) return answer;
        tools.onCall?.(c.name, c.args);
        try {
          // Stop ends the wait at once, even for a tool that does not heed the signal (a command, a screen tool): the
          // answer stayed "working" up to a command's 5 minutes (tool audit T3). The tool itself is told by the signal.
          return await untilStopped(tools.run(c.name, c.args, signal, round), signal);
        } catch (e) {
          if (signal.aborted) throw e;
          // In plain words, without full paths (FILES-S2, S7, S10, 5 Dec 2026).
          return `The tool did not work: ${plainFault(e)}`;
        }
      };
      const side = asked.map(c => (tools.parallel?.(c.name) ? one(c) : null));
      // A side-by-side call that fails while another is awaited is caught when its turn comes (not left unhandled).
      for (const p of side) p?.catch(() => undefined);
      // Pictures a call sent back, for a model that can see them: only this round's are shown from here on (the newest
      // round that brought any), within TOOL_PICS_ROUND and TOOL_PICS_BYTES, so they never pile up in the context.
      const roundPics: { id: string; pictures: ToolPicture[] }[] = [];
      let picsLeft: ToolPicture[] | null = null;
      const contents: string[] = [];
      for (const [i, c] of asked.entries()) {
        const content = await (side[i] ?? one(c));
        contents.push(content);
        said.push({ role: 'tool', tool_call_id: ids[i], content });
        const pics = tools.picturesOf?.(content) ?? [];
        if (pics.length) roundPics.push({ id: ids[i], pictures: pics });
      }
      if (roundPics.length) {
        picsLeft = capPictures(roundPics.flatMap(p => p.pictures));
        const keep = new Set(picsLeft);
        for (const p of roundPics) p.pictures = p.pictures.filter(x => keep.has(x));
      }
      const toolPics = picsLeft ? roundPics.filter(p => p.pictures.length) : opts.toolPics;
      // A tool box that grows: the calls are kept, and when this was its last round, another block is granted while
      // the answer is getting on (src/rounds.ts). Checked before the next ask, which is the one sent with the tools off.
      let seen = opts.callsSeen;
      let box = tools;
      // A round whose every call Blender's safe mode refused ran nothing: it is not counted (one more round), at most
      // FREE_ROUNDS an answer, so a model that keeps sending refused scripts still ends (Blender test, 27 Dec 2026).
      const free = freeRound(contents) && (opts.freeRounds ?? 0) < FREE_ROUNDS;
      if (free) box = { ...box, rounds: box.rounds + 1 };
      // How long this answer has run, for the time budget (Grow.ms): from the start of the question when the box says
      // so (Grow.from), else from the end of its first round.
      const since = seen?.since ?? tools.grow?.from ?? Date.now();
      if (tools.grow) {
        seen = { ...seen, since, before: seen?.before ?? [], block: [...(seen?.block ?? []), ...asked.map((c, i) => ({ name: c.name, args: c.args, ok: !toolFailed(contents[i] ?? '') }))] };
        if (round + 1 >= box.rounds) {
          const more = growRounds(box.rounds, tools.grow, seen.before, seen.block, { folded: wasFolded(opts.toolTurns ?? []), tried: seen.tried ?? 0, ms: Date.now() - since });
          if (more.rounds > box.rounds) {
            box = { ...box, rounds: more.rounds };
            seen = { ...seen, before: [...seen.before, ...seen.block], block: [], tried: more.tried };
          } else if (more.end) seen = { ...seen, end: more.end };
        }
      }
      // A server that stopped answering (tools.halt): no more rounds of calls, the next ask has the tools off (L9).
      if (tools.halt?.()) box = { ...box, rounds: round + 1 };
      // A long tool box tells the model once when ROUNDS_WARN are left, after this round's last result, so a build is
      // finished and saved rather than cut off (a CAD build ran out mid-way, 27 Dec): one that grows only before a real
      // end, its ceiling or its time (src/rounds.ts warnNow), not at the end of each block it grows past.
      const left = box.rounds - (round + 1);
      const lastSaid = said[said.length - 1];
      if (!seen?.warned && warnNow(box.rounds, left, tools.grow, round, Date.now() - since) && lastSaid?.role === 'tool' && typeof lastSaid.content === 'string') {
        lastSaid.content = `${lastSaid.content}\n\n${roundsLeftLine(left)}`;
        if (seen) seen = { ...seen, warned: true };
      }
      const next = await streamChat(base, model, turns, onText, signal, maxTokens, { ...opts, tools: box, ...(seen ? { callsSeen: seen } : {}), ...(free ? { freeRounds: (opts.freeRounds ?? 0) + 1 } : {}), retrying: [...retrying], ...(toolPics?.length ? { toolPics } : {}), roundCalls: [...(opts.roundCalls ?? []), [...madeThisRound]].slice(-(LOOP_TIMES - 1)), toolTurns: tools.fold ? tools.fold([...(opts.toolTurns ?? []), ...said]) : await foldNow(opts.raise?.base ?? base, turns, [...(opts.toolTurns ?? []), ...said], maxTokens), round: round + 1 });
      const drafts = [draft, ...(next.drafts ?? [])].filter(Boolean);
      return { ...next, thought: [thought, next.thought].filter(Boolean).join('\n\n'), thoughtSeconds: thoughtSeconds + next.thoughtSeconds, ...(drafts.length ? { drafts } : {}) };
    }
    // Every model is asked (2 Dec 2026; before, only a model with a Think switch, or after Answer now): finalStyle tells it
    // not to reason, or to reason little. When even that comes back with no words, the working's last part is shown in
    // place of an empty answer, with a plain note (workingInstead).
    if (why && !signal.aborted && !opts.final) {
      // What the tools gave goes with it (Answer now in a later round must not lose the pages read), calls off.
      const web = opts.tools && opts.toolTurns?.length ? { tools: opts.tools, toolTurns: opts.toolTurns, round: opts.tools.rounds, ...(opts.toolPics ? { toolPics: opts.toolPics } : {}) } : {};
      // noRules stays: a summary asked without the standing rules does not get them here (Codex audit, finding 15).
      const againOpts = { plain: opts.plain, final: true, ...(opts.noRules ? { noRules: true } : {}), ...(opts.tally ? { tally: opts.tally } : {}) };
      const againMore = { ...(opts.thinkSwitch !== undefined ? { thinkSwitch: opts.thinkSwitch } : {}), ...web, ...(opts.pictures ? { pictures: opts.pictures } : {}) };
      const again = await streamChat(base, model, withWorking(turns, all, !!opts.tools), onText, signal, Math.max(512, maxTokens - room), { ...againOpts, ...againMore });
      if (!again.text.trim() && !signal.aborted) {
        const instead = workingInstead(all);
        if (instead) {
          (opts.onStandIn ?? onText)(instead);
          return { ...again, text: instead, cut: false, thought, thoughtSeconds, thoughtStopped: why, fromWorking: true };
        }
      }
      return { ...again, thought, thoughtSeconds, thoughtStopped: why };
    }
    // The rounds used up and the model still calling a tool, written as text (Qwen3-Coder's <tool_call><function=…>, with
    // tool_choice none): never shown as the answer. It is asked once more, told it has no calls left; whatever markup
    // that still holds is taken out (1 Dec, 2.2.18: a "look it up, then save it" answer ended as a raw web_search call).
    const said = why ? '' : visibleText(raw);
    // A round after tool calls that ended with neither calls nor words: asked once more, tools off, to answer in words
    // (gpt-oss-20b: 2 of 566 soak answers ended so after one call, and a subagent's last web round, 26-27 Dec 2026).
    // Only once (final), and not after a stop, a cut, or working stopped for going round in circles.
    if (!said.trim() && !why && !cut && opts.tools && opts.toolTurns?.length && !opts.final && !opts.ownEmptyAgain && !signal.aborted) {
      onText('');
      const again = await streamChat(base, model, turns, onText, signal, maxTokens, { ...opts, final: true, round: opts.tools.rounds, toolTurns: [...opts.toolTurns, { role: 'user', content: EMPTY_AGAIN }] });
      return { ...again, thought: [thought, again.thought].filter(Boolean).join('\n\n'), thoughtSeconds: thoughtSeconds + again.thoughtSeconds };
    }
    if (said && opts.tools && round >= opts.tools.rounds && hasToolMarkup(said) && !signal.aborted) {
      if (!opts.final) {
        onText('');
        const again = await streamChat(base, model, turns, onText, signal, maxTokens, { ...opts, final: true, toolTurns: [...(opts.toolTurns ?? []), { role: 'user', content: OUT_OF_ROUNDS }] });
        return { ...again, thought: [thought, again.thought].filter(Boolean).join('\n\n'), thoughtSeconds: thoughtSeconds + again.thoughtSeconds };
      }
      const left = stripToolMarkup(said);
      onText(left);
      if (!signal.aborted) answered.on?.(base, perSecond ?? null);
      return { text: left || OUT_OF_ROUNDS_SAID, tokens, perSecond, read, readTokens, cut: false, thought, thoughtSeconds };
    }
    // Words that claim what the tools did not do (a save never made): asked once more, its tools still on, with the
    // correction after its words, which are kept as a draft ("Before it checked"). Not on the last round, a cut or a
    // stopped answer, after Answer now, or for the answer to the correction.
    const fix = !why && !cut && !asked.length && !opts.final && !opts.rechecked && opts.tools?.recheck && round < opts.tools.rounds && !signal.aborted && !opts.hurry?.aborted ? opts.tools.recheck(visibleText(raw)) : '';
    if (fix) {
      const draft = visibleText(raw).trim();
      onText('');
      const next = await streamChat(base, model, turns, onText, signal, maxTokens, { ...opts, rechecked: true, toolTurns: [...(opts.toolTurns ?? []), { role: 'assistant', content: draft }, { role: 'user', content: fix }], round });
      const drafts = [draft, ...(next.drafts ?? [])].filter(Boolean);
      return { ...next, thought: [thought, next.thought].filter(Boolean).join('\n\n'), thoughtSeconds: thoughtSeconds + next.thoughtSeconds, ...(drafts.length ? { drafts } : {}) };
    }
    // Template mode hides call markup while it streams; markup that was not run as a call (quoted, or not read) is part of
    // the answer, so it is shown now: a linked PC and a job step get only what is shown (src/jobrun/who.ts localBrain), and
    // a call that could not be read used to vanish there, leaving the words before it as the whole answer.
    // Outside a code block that markup is not shown as written: a plain line says a call was written and not run (unrunOut).
    const unrun = inTemplate && !why && !signal.aborted && visibleText(raw).trimEnd() !== withoutCallComing(visibleText(raw)) ? unrunOut(visibleText(raw)) : null;
    if (unrun !== null) onText(unrun);
    // An answer that came back whole: the run history counts it for the runner at `base` (src/server/faults.ts).
    if (!signal.aborted) answered.on?.(base, perSecond ?? null);
    return { text: why ? '' : unrun ?? visibleText(raw), tokens, perSecond, read, readTokens, cut: cut && !why, thought, thoughtSeconds, ...(why ? { thoughtStopped: why } : {}), ...(firstAt ? { firstWord: Math.round((firstAt - t0) / 1000) } : {}), ...(longestGap >= 1000 ? { longestGap: Math.round(longestGap / 1000) } : {}), ...(stalled ? { stalled } : {}) };
  } finally {
    signal.removeEventListener('abort', stop);
    if (hurry) opts.hurry?.removeEventListener('abort', hurry);
  }
}

/** `p`, or a rejection as soon as `signal` ends (its listener taken off either way); `p` failing later is not left unhandled. */
export function untilStopped<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  p.catch(() => undefined);
  if (signal.aborted) return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('stopped'));
  let end = () => undefined as void;
  const stopped = new Promise<never>((_y, no) => {
    end = () => no(signal.reason instanceof Error ? signal.reason : new Error('stopped'));
    signal.addEventListener('abort', end, { once: true });
  });
  return Promise.race([p, stopped]).finally(() => signal.removeEventListener('abort', end));
}

/** True when `text` is a JSON object (what llama-server takes as a tool call's arguments). */
function jsonObject(text: string): boolean {
  try {
    const v: unknown = JSON.parse(text);
    return !!v && typeof v === 'object' && !Array.isArray(v);
  } catch {
    return false;
  }
}

/**
 * Tokens a second from the streamed pieces (one token each) between the first and the last: used only when llama.cpp's
 * own timings did not come. Null for too few pieces or too short a time to mean anything.
 */
export function streamedSpeed(pieces: number, firstAt: number, lastAt: number): { perSecond: number; tokens: number } | null {
  const seconds = (lastAt - firstAt) / 1000;
  if (pieces < 8 || seconds < 0.5) return null;
  return { perSecond: (pieces - 1) / seconds, tokens: pieces };
}
