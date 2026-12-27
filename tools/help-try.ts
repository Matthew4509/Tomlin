// Chat help, tried on real small models (docs/PLAN-2026-12-17-CHAT-HELP.md, phase 4). Starts a llama.cpp runner from
// runtime/ on 127.0.0.1 with one model (TOMLIN itself is not started), asks each question with the passages
// findPassages gives and the show_me tool, and writes what came back.
//
//   node tools/help-try.ts --model <path.gguf> [--runner runtime/llama-cpu2] [--port 18751] [--out benchmarks/help-try]
//     [--pick]  ask the model for the topic first, as the app does (src/helppick.ts)
//     [--paraphrase a.json,b.json]  no answers: for each roundabout question, whether its subject's card or page is in
//                                   the top 3 passages, by the words alone and with the model's pick
//
// A question passes when the answer (or a show_me place) holds one of its expected words and does not say it could not
// find it; a question with no expected words passes when the answer says it could not find it.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { dropStrayNotFound, findPassages, helpSystem, pickTopics, placeOfTitle } from '../src/helpsearch.ts';
import { parsePick, pickTurns, PICK_TOKENS } from '../src/helppick.ts';
import { placeOf, SHOW_ME_TOOL, WORDS_AGAIN, WORDS_PLEASE, writtenShowMe } from '../src/helpplaces.ts';

const arg = (name: string, def = '') => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] ?? def : def;
};
const model = arg('model');
if (!model) throw new Error('Give --model <path to a .gguf>.');
const runner = arg('runner', 'runtime/llama-cpu2');
const port = Number(arg('port', '18751'));
const out = arg('out', 'benchmarks/help-try-2026-12-17');
const ngl = arg('ngl', '0');
/** --questions <file.json>: [[question, [expected words]], ...] (each may carry a third item, its feature), instead of the built-in 30. */
const questionsFile = arg('questions');
const base = `http://127.0.0.1:${port}`;

/** [question, expected words (any one, lower case)]; [] = nothing in TOMLIN covers it. */
const BUILT_IN: Array<[string, string[]]> = [
  ['How do I add another PC?', ['add another pc', 'network']],
  ['Where do I set a PIN for the app?', ['app lock', 'pin', 'data and lock']],
  ['Why is my model so slow?', ['context', 'lazy', 'graphics', 'ram', 'speed']],
  ['How do I copy a model to my other PC?', ['model storage', 'drag', 'send', 'copy']],
  ['What is Max mode?', ['max']],
  ['How do I back up my models?', ['backups']],
  ['Where are my pictures saved?', ['gallery', 'images', 'picture']],
  ['How do I hire a new staff member?', ['hire', 'staff']],
  ['How do I stop a model using my graphics card?', ['run on', 'cpu', 'gear']],
  ['Can the model read websites?', ['web']],
  ['How do I let a chat use a folder on my PC?', ['folder', 'files']],
  ['How do I make a project with several steps?', ['planner']],
  ['What does the Queue show?', ['queue']],
  ['How do I update TOMLIN?', ['update']],
  ['How do I make a video clip?', ['video', 'clip']],
  ['How do I unload a model when I am not using it?', ['auto unload', 'unload', 'idle']],
  ['What is a guest pass?', ['guest']],
  ['How do I change the theme to dark?', ['theme', 'night', 'dark']],
  ['Where do I download new models?', ['models', 'download']],
  ['How do I delete a model?', ['model storage', 'delete', 'models']],
  ['What is the context size and should I change it?', ['context']],
  ['How do I give a chat permission to run commands?', ['permission', 'run']],
  ['How do I make a bootable USB stick?', ['usb']],
  ['How do I use TOMLIN from another program?', ['api', 'key']],
  ['My model will not load, what do I do?', ['load', 'trouble', 'connect']],
  ['How do I make the answers think longer?', ['think']],
  ['What do the dots beside models mean?', ['copy', 'staff', 'dot', 'backup']],
  ['How do I report a problem?', ['report a problem', 'log']],
  ['What is the weather in Paris today?', []],
  ['How do I bake a cake?', []],
];

const QUESTIONS: Array<[string, string[], string?]> = questionsFile ? (JSON.parse(readFileSync(questionsFile, 'utf8')) as Array<[string, string[], string?]>) : BUILT_IN;

const NOT_FOUND = /could not find|couldn'?t find|not (?:covered|in (?:the|tomlin'?s) help)|no (?:information|passage)/i;

/** Waits for the runner started here; it ending first (a bad model, the port taken) is said at once. */
async function waitReady(): Promise<void> {
  for (let i = 0; i < 600; i++) {
    if (proc.exitCode !== null || proc.signalCode !== null) throw new Error(`The runner ended before it was ready (${proc.exitCode !== null ? `exit code ${proc.exitCode}` : proc.signalCode}).`);
    try {
      if ((await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) })).ok) return;
    } catch {
      // Not up yet.
    }
    await new Promise(r => setTimeout(r, 1000));
  }
  throw new Error('The runner did not start in 10 minutes.');
}

interface Msg { role: string; content: string | null; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>; tool_call_id?: string }

/** The model's topic pick for a question, as the app asks it (src/server/help.ts askPick). */
async function pickFor(q: string): Promise<string[]> {
  const topics = pickTopics();
  const r = await fetch(`${base}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ messages: pickTurns(q, topics), temperature: 0, max_tokens: PICK_TOKENS, stream: false, chat_template_kwargs: { enable_thinking: false } }),
  });
  const j = (await r.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return parsePick(j.choices?.[0]?.message?.content ?? '', topics);
}
const usePick = process.argv.includes('--pick');
const paraphrase = arg('paraphrase');

async function ask(q: string): Promise<{ answer: string; shown: string[]; ms: number; tokens: number; picked: string[] }> {
  const t0pick = Date.now();
  const picked = usePick ? await pickFor(q) : [];
  const pickMs = Date.now() - t0pick;
  const passages = findPassages(q, 6, undefined, picked);
  const msgs: Msg[] = [{ role: 'system', content: helpSystem(passages) }, { role: 'user', content: q }];
  const shown: string[] = [];
  const t0 = Date.now();
  let tokens = 0;
  for (let round = 0; round < 5; round++) {
    const r = await fetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: msgs, tools: round < 3 ? [SHOW_ME_TOOL] : undefined, temperature: 0.2, max_tokens: 500, chat_template_kwargs: { enable_thinking: false } }),
    });
    const j = (await r.json()) as { choices: Array<{ message: Msg }>; usage?: { completion_tokens?: number } };
    tokens += j.usage?.completion_tokens ?? 0;
    const m = j.choices[0].message;
    msgs.push(m);
    if (!m.tool_calls?.length) {
      // As the server does (src/server/help.ts): a show_me written as words counts as the call.
      const w = writtenShowMe(m.content ?? '');
      for (const p of w.places) {
        const known = placeOf(p) ?? (placeOfTitle(p, passages) ? placeOf(placeOfTitle(p, passages)) : null);
        if (known && !shown.includes(known)) shown.push(known);
      }
      if (!w.text.trim() && round < 4) {
        // As the server does: no words (a show_me only, or empty), so the words are asked for once more.
        msgs.push({ role: 'user', content: w.places.length ? WORDS_PLEASE : WORDS_AGAIN });
        continue;
      }
      return { answer: dropStrayNotFound(w.places.length ? w.text : m.content ?? ''), shown, ms: Date.now() - t0 + pickMs, tokens, picked };
    }
    for (const c of m.tool_calls) {
      let place = '';
      try {
        place = String((JSON.parse(c.function.arguments) as { place?: string }).place ?? '');
      } catch {
        // Bad arguments: told below.
      }
      const known = placeOf(place) ?? (placeOfTitle(place, passages) ? placeOf(placeOfTitle(place, passages)) : null);
      if (known) shown.push(known);
      msgs.push({ role: 'tool', tool_call_id: c.id, content: known ? `Shown: ${known}.` : `"${place}" is not a place TOMLIN knows. Name the place in words instead.` });
    }
  }
  return { answer: '(no answer after the tool rounds)', shown, ms: Date.now() - t0 + pickMs, tokens, picked };
}

// Something answering on the port already (a runner left from a crashed run) would be asked in place of this one.
if (await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false)) {
  console.error(`Something already answers on port ${port}: end it, or give another --port.`);
  process.exit(1);
}
const proc = spawn(join(runner, 'llama-server.exe'), ['-m', model, '--port', String(port), '--host', '127.0.0.1', '-c', '8192', '--jinja', '-ngl', ngl], { stdio: 'ignore' });
console.log(`runner pid ${proc.pid}`);
try {
  await waitReady();
  if (paraphrase) {
    // Search only: the words alone against the model's pick, on each roundabout set.
    mkdirSync(out, { recursive: true });
    const lines: string[] = [];
    for (const file of paraphrase.split(',')) {
      const subjects = JSON.parse(readFileSync(file, 'utf8')) as Array<{ subject: string; expect: string[]; qs: string[] }>;
      const rows = [];
      for (const s of subjects) for (const q of s.qs) {
        const t0 = Date.now();
        const picked = await pickFor(q);
        const ms = Date.now() - t0;
        const top = (p: string[]) => findPassages(q, 6, undefined, p).slice(0, 3).map(x => x.source);
        const words = top([]);
        const withPick = top(picked);
        const src = new Map(pickTopics().map(t => [t.name, t.source]));
        rows.push({ subject: s.subject, q, picked, ms, words: words.some(x => s.expect.includes(x)), pick: withPick.some(x => s.expect.includes(x)), words1: s.expect.includes(words[0] ?? ''), pick1: s.expect.includes(src.get(picked[0] ?? '') ?? ''), got: withPick });
      }
      const n = rows.length;
      const w = rows.filter(r => r.words).length;
      const p = rows.filter(r => r.pick).length;
      const avg = Math.round(rows.reduce((t, r) => t + r.ms, 0) / n);
      const w1 = rows.filter(r => r.words1).length;
      const p1 = rows.filter(r => r.pick1).length;
      writeFileSync(join(out, `${basename(file).replace(/\.json$/, '')}.json`), JSON.stringify(rows, null, 1));
      const line = `${basename(file)}: words alone ${w} of ${n} (${Math.round((100 * w) / n)}%), with the pick ${p} of ${n} (${Math.round((100 * p) / n)}%), pick ${avg} ms on average; first passage right: words ${w1}, pick's first topic ${p1}`;
      lines.push(line);
      console.log(line);
    }
    writeFileSync(join(out, 'SUMMARY.md'), `# Topic pick on ${basename(model)}\n\n${lines.map(l => `- ${l}`).join('\n')}\n`);
    proc.kill();
    process.exit(0);
  }
  const rows = [];
  for (const [q, want, feature] of QUESTIONS) {
    const got = await ask(q);
    const text = `${got.answer} ${got.shown.join(' ')}`.toLowerCase();
    // Raw call text left in the words reaches the person as markup: never a pass (the audit, F6).
    const raw = /<tool_call>|<function=|^\s*(?:\d+[.)]\s*)?show_me\b/im.test(got.answer);
    const pass = !raw && (want.length ? want.some(w => text.includes(w)) && !NOT_FOUND.test(got.answer) : NOT_FOUND.test(got.answer));
    rows.push({ q, want, ...(feature ? { feature } : {}), pass, ...got });
    console.log(`${pass ? 'PASS' : 'FAIL'} ${(got.ms / 1000).toFixed(1)}s ${q}`);
  }
  mkdirSync(out, { recursive: true });
  const name = basename(model).replace(/\.gguf$/i, '');
  writeFileSync(join(out, `${name}.json`), JSON.stringify(rows, null, 1));
  const passed = rows.filter(r => r.pass).length;
  const md = [`# Chat help on ${name}`, '', `${passed} of ${rows.length} passed. Runner ${runner}, ${ngl === '0' ? 'CPU only' : `${ngl} layers on the graphics card`}, context 8k, temperature 0.2, thinking off.`, '',
    ...rows.map(r => `## ${r.pass ? 'PASS' : 'FAIL'}: ${r.q}\n\n${(r.ms / 1000).toFixed(1)} s, ${r.tokens} tokens${r.shown.length ? `, showed: ${r.shown.join('; ')}` : ''}\n\n${r.answer.trim()}\n`)];
  writeFileSync(join(out, `${name}.md`), md.join('\n'));
  console.log(`${passed}/${rows.length} passed`);
} finally {
  proc.kill();
}
