// Reject and redo: the planner's final check of a finished project gives each item a verdict (pass, minor: only reported,
// major: sent back to be done again with a revised brief), and each picture is looked at by a model on this PC that reads
// pictures, which answers pass or fault with a revised picture prompt. A major item goes back to To do with what went
// wrong, is done again by the same staff member and checked again; after MAX_REDOS redos it stops and asks the person.
// The plain functions (prompts, reading the answers, sending an item back) are tested in test/redo.test.ts; the files
// are set aside by src/rejects.ts and the check is run by src/jobrun/judge.ts.
import type { Job, Step } from './jobs.ts';

/** How many times one item is sent back and done again before the person is asked. */
export const MAX_REDOS = 2;

export type Verdict = 'pass' | 'minor' | 'major';

/** One item's verdict. `n` counts from 0. `revised`: the brief (or picture prompt) to do it to next time. */
export interface ItemVerdict {
  n: number;
  verdict: Verdict;
  why: string;
  revised?: string;
}

/** One time an item was sent back: when, why, where its files were set aside, and the brief it had been done to. */
export interface Rejection {
  at: string;
  why: string;
  /** The reject folder, from the project folder ("rejected/2026-12-17-1030"). */
  folder: string;
  /** The files set aside, as they were in the project (from the project folder). */
  files: string[];
  /** The brief (or picture prompt) the rejected work was done to. */
  brief: string;
  /** Who found the fault: the final review (the planner) or the picture check. */
  by: 'review' | 'pictures';
}

const oneLine = (s: unknown, max: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

// ---- The planner's verdicts ----

export const VERDICT_SYSTEM = [
  'You are the project manager doing the final check of a finished project. You read the goal, each item of the plan, what each item did and the files it wrote. You do not rewrite anything.',
  'Give every item a verdict:\n- PASS: it does what its brief asked.\n- MINOR: a small fault the person should hear about, not worth doing again.\n- MAJOR: it is wrong or missing so much that it must be done again.',
  'Answer with one line per item, in exactly this form, and nothing else:\nITEM <number>: PASS\nITEM <number>: MINOR - what is wrong, in one sentence\nITEM <number>: MAJOR - what is wrong, in one sentence\nFor each MAJOR item, add one more line straight after it:\nREDO <number>: the revised brief: what the worker must do this time, in two or three plain sentences, with every detail, because the worker sees only this brief and the item\'s files.',
  'Say MAJOR only for a real fault you can name. Do not praise. Pictures are checked by another model: leave picture items out.',
].join('\n\n');

/**
 * The final check's message: the goal, every item that a worker wrote (pictures are left to the picture check) with its
 * brief, what it did and its files, cut to `room` characters of file text in all.
 */
export function verdictUser(job: Job, texts: Record<string, string>, findings: string[], room: number, front = ''): string {
  const parts = [front, `The goal: ${job.goal}`].filter(Boolean);
  if (job.team?.expect) parts.push(`What the person expects of the work: ${job.team.expect}`);
  let left = Math.max(0, room);
  const items: string[] = [];
  job.steps.forEach((s, i) => {
    if (!judgedByPlanner(s)) return;
    const lines = [`ITEM ${i + 1}: ${s.title}`, `Brief: ${s.brief}`];
    if (s.summary) lines.push(`What it did: ${s.summary}`);
    for (const f of s.wrote) {
      const t = texts[f];
      if (t == null) continue;
      const shown = t.length > left ? `${t.slice(0, left)}\n[... cut: the rest was too long to show]` : t;
      left = Math.max(0, left - shown.length);
      lines.push(`=== FILE: ${f} ===\n${shown}\n=== END FILE ===`);
    }
    items.push(lines.join('\n'));
  });
  parts.push(items.length ? `The items to check:\n\n${items.join('\n\n')}` : 'There are no written items to check.');
  if (findings.length) parts.push(`Checks made by code already found:\n${findings.map(f => `- ${f}`).join('\n')}`);
  parts.push('Now give one line per item: ITEM <number>: PASS, MINOR - why, or MAJOR - why, then REDO <number>: the revised brief for each MAJOR.');
  return parts.join('\n\n');
}

/** A step the planner's check judges: done, written by a worker (not a picture), and not kept as it is by the person. */
export const judgedByPlanner = (s: Step) => s.status === 'done' && !isPicture(s) && s.keep !== true;

/** A picture step: drawn by an artist or a designer, no files to write. */
export const isPicture = (s: Pick<Step, 'role' | 'files'>) => (s.role === 'artist' || s.role === 'designer') && !s.files.length;

/** The verdict a word stands for, or null. */
function verdictWord(word: string): Verdict | null {
  const w = word.toLowerCase();
  if (/^(pass|passed|ok|okay|good|fine|done|accept(ed)?|correct)$/.test(w)) return 'pass';
  if (/^(minor|small|warning|warn|note|nit)$/.test(w)) return 'minor';
  if (/^(major|reject(ed)?|redo|fail(ed)?|fault|wrong|bad|broken)$/.test(w)) return 'major';
  return null;
}

/**
 * The verdicts in the planner's answer, for the steps it may judge (`steps`, numbered from 1 in the answer). Tolerant of
 * what small models write: "**Item 3:** Major - …", "Step 3 - MAJOR: …", "3. minor: …", a revised brief on a REDO,
 * REVISED, NEW BRIEF or BRIEF line. Never throws. An item not named, a word not known or an unreadable answer is a pass;
 * a MAJOR that does not say what is wrong is only reported (minor): it cannot be fixed without knowing what to fix.
 * The first verdict for an item counts.
 */
export function parseVerdicts(text: string, steps: Step[]): ItemVerdict[] {
  const t = String(text ?? '').replace(/\r/g, '').replace(/\*\*|__|`/g, '');
  const out = new Map<number, ItemVerdict>();
  const redo = new Map<number, string>();
  let lastMajor = -1;
  for (const raw of t.split('\n')) {
    const line = raw.replace(/^\s*[-*•>]\s*/, '').trim();
    if (!line) continue;
    const r = /^(?:REDO|REVISED(?:\s+BRIEF)?|NEW\s+BRIEF)\s*(?:for\s+)?(?:item|step)?\s*#?(\d+)?\s*[:.\-–]\s*(.+)$/i.exec(line);
    if (r) {
      const n = r[1] ? Number(r[1]) - 1 : lastMajor;
      if (n >= 0 && !redo.has(n)) redo.set(n, r[2]);
      continue;
    }
    const m = /^(?:(?:item|step)\s*#?\s*)?(\d+)\b\s*(.*)$/i.exec(line);
    if (!m) continue;
    const n = Number(m[1]) - 1;
    // PASS, MINOR or MAJOR anywhere in the line (the first one); else the first word after the number ("3. ok").
    const key = /\b(PASS(?:ED)?|MINOR|MAJOR)\b\s*[:.\-–,]?\s*(.*)$/i.exec(m[2]) ?? /^[\s:.)\-–]*([A-Za-z]+)\b\s*[:.\-–,]?\s*(.*)$/.exec(m[2]);
    const verdict = key ? verdictWord(key[1]) : null;
    if (!key || !verdict || n < 0 || n >= steps.length || out.has(n)) continue;
    const why = oneLine(key[2].replace(/^[-–:]\s*/, ''), 300);
    out.set(n, { n, verdict, why });
    if (verdict === 'major') lastMajor = n;
  }
  const verdicts: ItemVerdict[] = [];
  for (const v of [...out.values()].sort((a, b) => a.n - b.n)) {
    const s = steps[v.n];
    if (!s || !judgedByPlanner(s)) continue;
    if (v.verdict === 'major' && v.why.length < 6) {
      verdicts.push({ n: v.n, verdict: 'minor', why: 'The final review called it a major fault but did not say what is wrong, so it was not sent back.' });
      continue;
    }
    const revised = redo.has(v.n) ? String(redo.get(v.n)).replace(/\s+/g, ' ').trim().slice(0, 4000) : '';
    verdicts.push({ ...v, ...(v.verdict === 'major' && revised.length >= 12 ? { revised } : {}) });
  }
  return verdicts;
}

// ---- The picture check ----

/** A model on this PC that reads pictures (its vision add-on, an mmproj file, beside it), asked about one picture. */
export interface PictureLooker {
  /** Its name, for the words on the plan. */
  label: string;
  /** Its answer about one PNG or JPEG picture. Loads the model first when it must (`stage` says so). */
  ask: (system: string, user: string, picture: { mime: string; data: Buffer }, stage: (text: string) => void, signal: AbortSignal) => Promise<string>;
}

export const PICTURE_REVIEW_SYSTEM = [
  'You check one picture against the brief it was drawn for. Look at what is really in the picture.',
  'Answer in exactly this form, and nothing else:\nVERDICT: PASS or FAULT\nWHY: one sentence saying what the picture shows and what is wrong, if anything\nPROMPT: for a FAULT only, a revised picture prompt that would draw what the brief asks for: what is in the picture, where, the style and the light, in one or two sentences',
  'Say FAULT only when the picture plainly does not show what the brief asks for (the wrong thing, something missing, or broken beyond use). Small matters of taste are a PASS.',
].join('\n\n');

/** The picture check's message for one picture step. */
export function pictureReviewUser(step: Step, file: string): string {
  return `The picture ${file.split('/').at(-1)} was drawn for this item: ${step.title}\nIts brief (what it should show): ${step.brief}\nDoes the picture show what the brief asks for?`;
}

/**
 * The picture check's answer: a fault with what is wrong and a revised prompt, else a pass. Tolerant: "Verdict - fault",
 * "FAULT." on its own line, "Revised prompt:". An answer with no verdict in it is a pass (`unclear` says so): a picture is
 * never thrown out on a muddled answer.
 */
export function parsePictureReview(text: string): { fault: boolean; why: string; prompt: string; unclear: boolean } {
  const t = String(text ?? '').replace(/\r/g, '').replace(/\*\*|__|`/g, '');
  const said = /VERDICT\s*[:\-–]\s*([A-Za-z]+)/i.exec(t)?.[1] ?? /^\s*(PASS|FAULT|FAIL|OK)\b/im.exec(t)?.[1] ?? '';
  const v = verdictWord(said);
  const why = oneLine(/(?:^|\n)\s*(?:WHY|REASON)\s*[:\-–]\s*(.+)/i.exec(t)?.[1], 300);
  const prompt = oneLine(/(?:^|\n)\s*(?:REVISED\s+)?(?:PICTURE\s+)?PROMPT\s*[:\-–]\s*(.+)/i.exec(t)?.[1], 600);
  if (v === 'major') return { fault: true, why: why || 'The picture check found that the picture does not show what its brief asks for.', prompt, unclear: false };
  return { fault: false, why, prompt: '', unclear: v === null };
}

// ---- Sending an item back ----

/**
 * Sends a finished item back to To do (a major fault): the rejection is kept on the item, the redo count goes up, what
 * went wrong is kept for the worker (`fault`), and the brief becomes the revised one when there is one (the first brief
 * is kept). 'ask' when the item was redone MAX_REDOS times already: it stays done, `stuck` says why, and the person
 * decides. `files`: the files set aside in `folder`.
 */
export function sendBack(step: Step, v: { why: string; revised?: string; by: Rejection['by'] }, at: string, folder: string, files: string[]): 'redo' | 'ask' {
  if ((step.redos ?? 0) >= MAX_REDOS) {
    step.stuck = v.why;
    return 'ask';
  }
  step.rejected = [...(step.rejected ?? []), { at, why: v.why, folder, files, brief: step.brief, by: v.by }];
  step.redos = (step.redos ?? 0) + 1;
  step.fault = v.why;
  if (v.revised && v.revised !== step.brief) {
    step.firstBrief ??= step.brief;
    step.brief = v.revised;
  }
  step.status = 'todo';
  step.redoAt = at;
  step.summary = '';
  step.wrote = [];
  delete step.minor;
  delete step.stuck;
  delete step.checked;
  return 'redo';
}

/** What the worker is told on a redo, with the brief: what was wrong last time. '' for an item never sent back. */
export function faultNote(step: Step): string {
  return step.fault ? `This item was done before and sent back by the final check (redo ${step.redos ?? 1} of ${MAX_REDOS}). What was wrong: ${step.fault} Do it again so that this is fixed.` : '';
}

/** The words that stop a run for the person: items redone MAX_REDOS times that still have a major fault. */
export function stuckWords(job: Job, ns: number[]): string {
  const lines = ns.map(n => `Item ${n + 1} ("${job.steps[n].title}"): ${job.steps[n].stuck ?? ''}`);
  return `${ns.length === 1 ? 'An item was' : `${ns.length} items were`} done again ${MAX_REDOS} times and the final check still finds a major fault, so it stopped for you. ${lines.join(' ')} Its rejected tries are in the project's rejected folder. Look at ${ns.length === 1 ? 'it' : 'them'} and press Redo to try again, or Keep it as it is.`;
}

/**
 * The project-relative picture a picture item's redo is drawn over: the file its last rejection set aside, so the pages
 * that show it get the new one. Undefined for an item never sent back.
 */
export function redoPicture(step: Pick<Step, 'rejected' | 'status'>): string | undefined {
  if (step.status !== 'todo') return undefined;
  return step.rejected?.at(-1)?.files.find(f => /(^|\/)specialists\/images\/[^/]+\.(png|webp|jpe?g)$/i.test(f));
}
