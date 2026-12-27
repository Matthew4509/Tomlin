// Jobs: a goal split into small steps by a project manager, each step done by a worker, with the plan kept on disk. The
// plan file and the workspace files are the memory, not the chat, so a long job never depends on one long conversation.
// This file holds the plain functions (plan format, prompts, reading a worker's answer); the plain functions are tested in
// test/jobs.test.ts. Nothing here runs code or touches the disk: the server saves the plan as jobs/<id>/plan.json.
import { AGENTS, firstWords, keptFromModels, RESERVED, SPECIALISTS, stamp } from './folders.ts';
import { cleanPath } from './workspace.ts';
import { faultNote, type Rejection } from './redo.ts';

export const ROLE_IDS = ['coder', 'writer', 'artist', 'designer'] as const;
/**
 * Steps the planner may make; the person (and "fix the failing tests") may add more, up to MAX_STEPS. 8 was too few for a
 * blog of five articles with a picture each (8 Dec 2026: Qwen 4 planned 12 and the last four, the build step among
 * them, were dropped without a word); 12 was too few for three pictures a page (one picture is one step).
 */
export const PLAN_STEPS = 30;
export const MAX_STEPS = 40;
export const MAX_STEP_FILES = 4;
/** The longest brief a step keeps (characters). */
export const BRIEF_MAX = 4000;
/** What a model with an 8,192-token context can take in one step: the files a step reads must fit this. */
export const MAX_INPUT_CHARS = 8000;

/** The most a job step's answer may take, in tokens, however big the context (PLAN F10 G2). */
export const STEP_CEILING = 32768;

/**
 * Room in a context of `ctx` tokens: the answer (whole files, or edit blocks for a long one) in tokens, and the files
 * read in, in characters (about 2.2 characters a token for code, on the safe side), after the instructions and the
 * notes. From 16K up the answer is a third of the context (6,000 at least, 32,768 at most), so a bigger context buys a
 * bigger step: 16K reads about 19,500 characters of files, 64K about 92,800.
 */
export function budget(ctx: number, front = 0): { answer: number; input: number } {
  const answer = ctx >= 16384 ? Math.max(6000, Math.min(STEP_CEILING, Math.floor(ctx / 3))) : ctx >= 8192 ? 3000 : 1500;
  // `front`: the characters of the packet's front (Scope card, design brief, notebooks), about 3 characters a token.
  return { answer, input: Math.max(2000, Math.round((ctx - answer - 1500 - Math.ceil(front / 3)) * 2.2)) };
}
const MAX_NOTES = 1600;

export type StepStatus = 'todo' | 'done' | 'skipped';

/**
 * How far a job's steps are, never calling a skipped step done: `words` is "2 of 5 steps done" (", 1 skipped" after
 * it when one was), "All 5 steps done", or "All steps finished: 4 done, 1 skipped". `finished`: done and skipped.
 */
export function stepCount(steps: { status: StepStatus }[]): { done: number; skipped: number; finished: number; total: number; all: boolean; words: string } {
  const total = steps.length;
  const done = steps.filter(s => s.status === 'done').length;
  const skipped = steps.filter(s => s.status === 'skipped').length;
  const finished = done + skipped;
  const all = total > 0 && finished === total;
  const words = all
    ? skipped ? `All steps finished: ${done} done, ${skipped} skipped` : `All ${total} step${total === 1 ? '' : 's'} done`
    : `${done} of ${total} step${total === 1 ? '' : 's'} done${skipped ? `, ${skipped} skipped` : ''}`;
  return { done, skipped, finished, total, all, words };
}

export interface Step {
  title: string;
  role: string;
  /** The files this step may read and change (workspace paths). It may not touch any other. */
  files: string[];
  brief: string;
  /** What to look at to know the step worked (shown to the person; nothing is run). */
  check: string;
  status: StepStatus;
  /** Two or three lines about what was done, kept for the later steps. */
  summary: string;
  wrote: string[];
  // Reject and redo (src/redo.ts): set by the final check of a finished project; none on a step never checked.
  /** How many times the final check sent it back to be done again. */
  redos?: number;
  /** Each time it was sent back: why, and the reject folder its files were set aside in. */
  rejected?: Rejection[];
  /** What was wrong the last time, told to the worker on the redo. */
  fault?: string;
  /** The planner's own brief, when a redo gave it a revised one. */
  firstBrief?: string;
  /** When it was last sent back (a picture drawn for it before then is not its picture any more). */
  redoAt?: string;
  /** Redone MAX_REDOS times and still a major fault: why, until the person decides. */
  stuck?: string;
  /** A minor fault the final check found: only reported. */
  minor?: string;
  /** A picture the picture check passed (not looked at again). */
  checked?: true;
  /** The person chose to keep it as it is: the final check leaves it alone. */
  keep?: true;
}

export interface Job {
  id: string;
  goal: string;
  created: string;
  updated: string;
  /** Decisions so far, one line per finished step: the only thing later steps are told besides their own brief and files. */
  notes: string;
  steps: Step[];
  /** The last test run the person started (output kept short). */
  tests?: { label: string; ok: boolean; at: string; output: string; seconds: number };
  /** Hidden from the lists (Jobs, Home); its folder and files stay, and it can be shown again. */
  hidden?: boolean;
  /** The project's name (Home, "Lets create a project"); older jobs have none and show their goal. */
  name?: string;
  /** The project folder inside the workspace that the steps' files are in; '' (or none) = the workspace itself. */
  folder?: string;
  /** Who does what on this job; none = every seat on its default. */
  team?: Team;
  /** Web on for this job: its steps' model may search the web and read pages (src/webtools.ts). */
  web?: boolean;
  /** Run and probe (src/verify.ts): the rounds used so far and the faults the last one found, so the same fault twice halts. */
  verify?: { rounds: number; last: string[] };
  /** Check and redo (src/redo.ts): once every item is done, the planner checks each and sends back what is badly wrong. */
  judge?: boolean;
  /** The last final check, when no item was sent back by it: when, and what it said about the pictures. */
  judged?: { at: string; pictures: string; minor: number };
}

/**
 * Who does what on one job. `pm` plans: '' = the strongest worker available, else a hire's id. Coder, writer and
 * auditing: 'default' (a hire in that role, else the project manager; auditing: the strongest worker), 'none' (not
 * assigned: the project manager does the coder's or the writer's steps; nobody audits), or a hire's id. `expect`: what
 * the person expects of the final audit, given to the auditor with the end-of-job report.
 */
export interface Team { pm: string; coder: string; writer: string; audit: string; expect: string; artist: string }
export const TEAM_DEFAULT: Team = { pm: '', coder: 'default', writer: 'default', audit: 'default', expect: '', artist: 'default' };
export const SEATS = ['coder', 'writer', 'audit'] as const;

/**
 * A team from loose fields: only known hire ids (from `hires`), the three seat words, and one short line of expectations.
 * `artist` is the hire who draws the project's pictures ('default': the first hire in the step's role, src/picturestep.ts
 * stepArtist). Artists never chat, so they are not in `hires`: with `artists` given, only one of those ids is kept;
 * without it, any plain id is kept and checked when a picture is drawn (a hire who left falls back to the default there).
 */
export function cleanTeam(raw: unknown, hires: string[], base: Team = TEAM_DEFAULT, artists?: string[]): Team {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: Team = { ...TEAM_DEFAULT, ...base };
  if ('artist' in r) {
    const v = typeof r.artist === 'string' ? r.artist : '';
    out.artist = /^[\w-]{1,64}$/.test(v) && v !== 'default' && (!artists || artists.includes(v)) ? v : 'default';
  }
  if (artists && out.artist !== 'default' && !artists.includes(out.artist)) out.artist = 'default';
  if ('pm' in r) out.pm = typeof r.pm === 'string' && hires.includes(r.pm) ? r.pm : '';
  for (const k of SEATS) {
    if (!(k in r)) continue;
    const v = String(r[k] ?? '');
    out[k] = v === 'none' || hires.includes(v) ? v : 'default';
  }
  if ('expect' in r) out.expect = String(r.expect ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  // A hire who left the team is no longer picked: the seat goes back to its default.
  if (out.pm && !hires.includes(out.pm)) out.pm = '';
  for (const k of SEATS) if (out[k] !== 'default' && out[k] !== 'none' && !hires.includes(out[k])) out[k] = 'default';
  return out;
}

/** A project folder inside the workspace, as typed: plain names joined by "/", or null when it cannot be one. */
export function cleanProjectFolder(input: unknown): string | null {
  const raw = String(input ?? '').replace(/\\/g, '/').trim().replace(/^\/+|\/+$/g, '');
  if (!raw || raw.length > 120 || /[\0<>:"|?*]/.test(raw)) return null;
  const parts = raw.split('/').map(p => p.trim());
  if (parts.length > 3 || parts.some(p => !p || p === '.' || p === '..' || p.startsWith('.') || /[ .]$/.test(p) || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(p))) return null;
  // jobs\ holds every project's plan, agents\ the agents' reports; chats\ and notes\ hold quick chats and notes (src/folders.ts).
  if (parts[0].toLowerCase() === 'jobs' || parts[0].toLowerCase() === AGENTS || parts[0] === 'node_modules' || RESERVED.includes(parts[0].toLowerCase())) return null;
  return parts.join('/');
}

/** The default project folder: the date and time, "2026-10-07-1116" (src/folders.ts). */
export const folderStamp = stamp;

/**
 * The folder for a project when none is typed: its name in plain words ("Harbour: Bakery/2?" is "Harbour Bakery 2"), or
 * the date and time when the name has no words or is one a project cannot take ("jobs", "CON").
 */
export function projectFolderFrom(name: unknown, now = new Date()): string {
  const text = String(name ?? '');
  return (/[\p{L}\p{N}]/u.test(text) ? cleanProjectFolder(firstWords(text)) : null) ?? stamp(now);
}

/**
 * The Planner page's folder for a project with no name and no folder typed: the date and a letter, "2026-12-08a", then
 * "2026-12-08b" for the next one that day; past "z", "2026-12-08z2" on.
 * `n` counts from 1.
 */
export function datedFolder(now: Date, n: number): string {
  const day = stamp(now).slice(0, 10);
  return n <= 26 ? `${day}${String.fromCharCode(96 + n)}` : `${day}z${n - 25}`;
}

const oneLine = (s: unknown, max: number) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export function jobId(now = new Date(), rand = Math.random()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  const t = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}`;
  return `${t}-${Math.floor(rand * 0x10000).toString(16).padStart(4, '0')}`;
}

export const validId = (id: unknown): id is string => typeof id === 'string' && /^\d{8}-\d{4}-[0-9a-f]{4}$/.test(id);

export const planPath = (id: string) => `jobs/${id}/plan.json`;

/**
 * Whether a path's own name reads like a file name, not a sentence: a small model sometimes puts its picture prompt or
 * its brief in FILES ("A cosy cafe table with two cups at golden hour.md"). Names the app makes itself (the date and
 * time, then up to 40 characters of first words: src/folders.ts) always pass.
 */
export function looksLikeFileName(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const base = name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name;
  if (base.length > 60) return false;
  return /^\d{4}-\d{2}-\d{2}-\d{4}(-\d+)? /.test(base) || base.split(/\s+/).length <= 5;
}

/**
 * L3: a planner-named file that starts with a made-up date and time joined by hyphens ("2025-01-15-1000-article.md")
 * loses it: the model copied the look of TOMLIN's own stamp (which has a space after the time, and is kept) with a date
 * of its own. A date with no time ("2025-01-15-post.md", as a blog engine wants) is left alone.
 */
export const undatedName = (p: string | null): string | null => {
  if (!p) return p;
  const at = p.lastIndexOf('/') + 1;
  const name = p.slice(at).replace(/^\d{4}-\d{2}-\d{2}-\d{4}-(?=[\p{L}\p{N}])/u, '');
  return p.slice(0, at) + name;
};

/** A list of workspace paths from "a.js, b.css" or an array: only plain relative text files, no repeats, however many. */
export function cleanFilesAll(input: unknown): string[] {
  const raw = Array.isArray(input) ? input.map(String) : String(input ?? '').split(/[,;\n]/);
  const out: string[] = [];
  for (const r of raw) {
    const p = undatedName(cleanPath(r.replace(/^[`'"\s-]+|[`'"\s]+$/g, '')));
    if (p && looksLikeFileName(p) && !p.startsWith('jobs/') && !keptFromModels(p) && !out.includes(p)) out.push(p);
  }
  return out;
}

/** The same, at most MAX_STEP_FILES (a plan's longer list is made into parts first: parsePlan). */
export const cleanFiles = (input: unknown): string[] => cleanFilesAll(input).slice(0, MAX_STEP_FILES);

/** A file name written in prose: "app.js", "src/app.js", "`notes.md`". */
const FILE_WORD = /[\w./-]*\w\.(?:md|txt|html?|css|m?js|jsx|tsx?|json|csv|xml|ya?ml|py|php|sql|toml)\b/gi;

const CODE_EXT =/\.(js|mjs|ts|tsx|jsx|py|php|sql|css|html?|json|ya?ml|toml)$/i;

/** A role id from the model's word ("Coder", "developer", "copywriter"); a guess from the files when it is unclear. */
export function cleanRole(word: unknown, files: string[]): string {
  const w = String(word ?? '').toLowerCase();
  if (/design|icon|logo/.test(w)) return 'designer';
  if (/artist|illustrat|picture|image/.test(w)) return 'artist';
  if (/writ|copy|text|blog|edit/.test(w)) return 'writer';
  if (/cod|dev|program|engineer/.test(w)) return 'coder';
  return files.some(f => CODE_EXT.test(f)) ? 'coder' : 'writer';
}

/** One step from loose fields (the model's, or the person's edit): limits applied, status and summary left to the caller. */
export function cleanStep(raw: Record<string, unknown>): Step | null {
  const title = oneLine(raw.title, 100);
  if (!title) return null;
  // 1,600 cut a build step's brief (every page described) part-way, without a word (8 Dec 2026).
  const brief = String(raw.brief ?? '').replace(/\r/g, '').trim().slice(0, BRIEF_MAX) || title;
  let role = ROLE_IDS.includes(String(raw.role) as never) ? String(raw.role) : cleanRole(raw.role, cleanFiles(raw.files));
  // A model often leaves FILES empty and names the file in the brief ("In app.js, write ..."): take it from there.
  let files = cleanFiles(raw.files);
  if (!files.length && role !== 'artist' && role !== 'designer') files = cleanFiles(`${title} ${brief}`.match(FILE_WORD) ?? []);
  // A step with files to write is text or code, never a picture (a model calls CSS work "designer").
  if (files.length && (role === 'artist' || role === 'designer')) role = cleanRole('', files);
  return {
    title,
    role,
    files,
    brief,
    check: oneLine(raw.check, 200),
    status: 'todo',
    summary: '',
    wrote: [],
  };
}

/**
 * The most the project manager may write for a plan. 1,500 cut a plan of detailed briefs off after three of its steps
 * (Qwen 4, a design brief copied into the first step); PLAN_STEPS steps of two or three sentences each fit in this.
 */
export const PLAN_TOKENS = 12000;

/** What the project manager is told. A fixed line format, because small models keep to lines better than to JSON. */
export function planSystem(existing: string[], workers = '', handed: string[] = []): string {
  return [
    'You are a project manager. You plan; you do not do the work. Split the goal into small steps that one worker can finish in one go: one file or one function per step, at most ' + PLAN_STEPS + ' steps.',
    'Answer with the steps only, in exactly this form, one block per step, no other text:',
    'STEP: short title\nROLE: coder or writer or artist or designer\nFILES: file names this step reads or changes, separated by commas (workspace paths such as src/app.js or blog/post.md; leave empty for a picture)\nBRIEF: what the worker must do, in two or three plain sentences, with every detail the worker needs, because the worker sees only this brief and those files\nCHECK: what a person can look at to know the step worked',
    'A file too long to write out whole is changed with find-and-replace blocks, so a step may name a long file; keep each step to one change in it.',
    'Order the steps so each one only needs what earlier steps made. Name the files in the plan so later steps can find them. When two steps must agree on a name (an element id, a function, a heading), write that exact name into both briefs, because a worker never sees the other worker\'s file. Use coder for code, writer for text, artist for a picture or scene, designer for an icon or logo.',
    'The writer writes text files only (Markdown under ' + SPECIALISTS + '/writer/), never HTML pages or code; a coder step then puts each text into its page, with the text file in that step\'s FILES.',
    'One picture per artist or designer step: never two pictures in one step. A page with a header picture and two smaller pictures in its text needs three picture steps. Say in each picture step\'s title which page it is for and where it goes (header, or in the text), and say in the step that builds the pages which picture goes where. Give picture steps no FILES: the picture\'s file name is chosen when it is drawn and told to the later steps.',
    'Do not add a last step that only tests, only checks or only reviews: nothing is run inside a step, so such a step changes nothing and only costs time. Code checks every step\'s files as it is saved, and the person runs the tests afterwards.',
    existing.length ? `Files already in the workspace (you may plan to change them): ${existing.slice(0, 40).join(', ')}.` : 'The workspace has no files yet.',
    `Text the writer writes for people to read (chapters, articles, copy) is handed in under ${SPECIALISTS}/writer/, each file name starting with the date and time; pictures from the artist or designer go under ${SPECIALISTS}/images/.`,
    handed.length ? `Work the specialists have handed in, newest first (read these for what is done; the newest of each folder is the current one): ${handed.join(', ')}.` : '',
    workers,
  ].filter(Boolean).join('\n\n');
}

/** Words that say a picture is wanted but not what is in it ("Picture", "Draw the logo"). */
const PICTURE_WORDS = /^(a|an|the|of|for|and|to|it|draw|make|create|add|picture|pictures|pic|image|images|img|illustration|drawing|art|artwork|photo|icon|logo|hero|header|banner|cover|step|\d+)$/i;
/** Whether a picture step says what to draw: at least two words beyond "draw the picture". */
export const picturePromptOk = (prompt: string) => prompt.split(/[^\p{L}\p{N}]+/u).filter(w => w && !PICTURE_WORDS.test(w)).length >= 2;

/**
 * The steps from the manager's answer. Takes "STEP:" blocks; falls back to a numbered list. Empty when there is nothing
 * usable. A picture step that does not say what to draw (no brief, or only "draw the picture") is left out.
 */
export function parsePlan(text: string): Step[] {
  const clean = text.replace(/\r/g, '').replace(/\*\*/g, '');
  const blocks = clean.split(/^\s*(?:#+\s*)?STEP\s*\d*\s*:/im).slice(1);
  const steps: Step[] = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    const raw: Record<string, string> = { title: lines[0] };
    let key = 'title';
    for (const line of lines.slice(1)) {
      const m = /^\s*(ROLE|FILES?|BRIEF|CHECK)\s*:\s*(.*)$/i.exec(line);
      if (m) {
        key = m[1].toLowerCase().replace(/^file$/, 'files');
        raw[key] = m[2];
      } else if (key !== 'title' && line.trim()) raw[key] = `${raw[key] ?? ''} ${line.trim()}`;
    }
    // A step naming more files than one step writes becomes parts, MAX_STEP_FILES files each, with the same brief and
    // a line saying which files this part makes (before, the files past the fourth were dropped without a word: a
    // blog's build step lost two of its pages, 8 Dec 2026).
    const named = cleanFilesAll(raw.files);
    if (named.length > MAX_STEP_FILES) {
      const parts: string[][] = [];
      for (let i = 0; i < named.length; i += MAX_STEP_FILES) parts.push(named.slice(i, i + MAX_STEP_FILES));
      for (const [k, files] of parts.entries()) {
        const others = named.filter(f => !files.includes(f));
        const part = cleanStep({ ...raw, title: `${String(raw.title).trim()} (part ${k + 1} of ${parts.length})`, files, brief: `This part makes only ${files.join(', ')}. ${others.join(', ')} ${others.length === 1 ? 'is' : 'are'} made in the other part${parts.length > 2 ? 's' : ''} of this step.\n\n${String(raw.brief ?? '').trim()}` });
        if (part) steps.push(part);
      }
      continue;
    }
    const step = cleanStep(raw);
    const picture = step && !step.files.length && (step.role === 'artist' || step.role === 'designer');
    if (step && !(picture && !picturePromptOk(`${step.title} ${step.brief}`))) steps.push(step);
  }
  if (!steps.length) {
    for (const m of clean.matchAll(/^\s*\d+[.)]\s+(.{4,})$/gm)) {
      const step = cleanStep({ title: m[1].replace(/\s+[-–:].*$/, '') || m[1], brief: m[1] });
      if (step) steps.push(step);
    }
  }
  // Every step the plan holds: more than PLAN_STEPS is refused by the planner (src/jobrun/actions.ts), never dropped here.
  return textToWriter(steps);
}

const PAGE_FILE = /\.(html?|php|jsx|tsx|vue|svelte)$/i;

/**
 * The writer writes text files, never pages or code: a writer step that names a page writes that page's text into
 * specialists/writer/<page name>.md instead, and the later code step that names the page is given the text file too
 * (when it has room), so the coder puts the text in. Before, the writer was handed a whole HTML page to fill in and sent
 * back 65 characters of 3,743 (a small model rewriting a page): refused, the project stopped (8 Dec 2026).
 */
export function textToWriter(steps: Step[]): Step[] {
  const out = steps.map(s => ({ ...s, files: [...s.files] }));
  out.forEach((s, i) => {
    if (s.role !== 'writer') return;
    const pages = s.files.filter(f => PAGE_FILE.test(f) || CODE_EXT.test(f));
    if (!pages.length) return;
    const texts = pages.map(p => `${SPECIALISTS}/writer/${p.replace(/^.*\//, '').replace(/\.[^.]+$/, '')}.md`);
    s.files = [...s.files.filter(f => !pages.includes(f)), ...texts].filter((f, k, a) => a.indexOf(f) === k).slice(0, MAX_STEP_FILES);
    s.brief = `Write only the text, in Markdown, into ${texts.join(', ')} (no HTML, no code): a later code step puts it into ${pages.join(', ')}.\n\n${s.brief}`.slice(0, BRIEF_MAX);
    pages.forEach((page, k) => {
      const build = out.slice(i + 1).find(x => x.role === 'coder' && x.files.includes(page));
      if (build && !build.files.includes(texts[k]) && build.files.length < MAX_STEP_FILES) {
        build.files.push(texts[k]);
        build.brief = `Put the text from ${texts[k]} into ${page} (do not change ${texts[k]}).\n\n${build.brief}`.slice(0, BRIEF_MAX);
      }
    });
  });
  return out;
}

/**
 * The texts whose web addresses a step with Web on may open: only what the person wrote (the goal, their notes for the
 * step). Not the job's notes or a step's brief: models write those, so a page read in one step could plant an address
 * there for the next.
 */
export function webSeedOf(job: Job, ownerNotes: string[]): string[] {
  return [job.goal, ...ownerNotes];
}

/** Records a finished step in the job's notes, keeping the newest lines when it grows past the limit. */
export function addNote(notes: string, n: number, title: string, summary: string, facts: string[] = []): string {
  // A file's names are listed once, as they are now: an older list for the same file is dropped.
  const paths = facts.filter(Boolean).map(f => `  ${f.slice(0, f.indexOf(':') + 1)}`);
  const lines = [...dropNote(notes, n).split('\n').filter(l => l && !paths.some(p => l.startsWith(p))), `Step ${n} (${title}): ${oneLine(summary, 300) || 'done.'}`, ...facts.filter(Boolean).map(f => `  ${oneLine(f, 400)}`)];
  while (lines.join('\n').length > MAX_NOTES && lines.length > 1) lines.shift();
  return lines.join('\n');
}

/** Takes a step's own line out of the notes (the step is to be done again); the names read from its files stay, as the files do. */
export const dropNote = (notes: string, n: number) => notes.split('\n').filter(l => !l.startsWith(`Step ${n} (`)).join('\n');

/**
 * The names other files must use, read from a saved file by code (not by the model, which forgets to mention them):
 * element ids in HTML, functions and top-level names in JavaScript/TypeScript/Python/PHP, class selectors in CSS.
 * Empty when there is nothing to name.
 */
const uniq = (xs: Iterable<string>, max = 1000) => [...new Set(xs)].slice(0, max);
const extOf = (path: string) => path.slice(path.lastIndexOf('.')).toLowerCase();
const isHtml = (p: string) => /^\.html?$/.test(extOf(p));
/** tip.test.mjs, test_tip.py, tests/x.js, x.spec.ts */
const isTestFile = (p: string) => /(^|[/._-])(test|tests|spec)([/._-]|$)/i.test(p);
const isScript = (p: string) => /^\.(m?js|jsx|tsx?)$/.test(extOf(p));
/** Element ids a page defines. */
const idsIn = (html: string) => uniq([...html.matchAll(/\bid\s*=\s*["']([^"']+)["']/gi)].map(m => m[1]));
/** Local scripts and style sheets a page loads. */
const loadsIn = (html: string) => uniq([...html.matchAll(/\b(?:src|href)\s*=\s*["'](?!\w+:|\/\/)([^"'?#]+\.(?:m?js|css))["']/gi)].map(m => m[1].replace(/^\.\//, '')));
/** Element ids a script looks up. */
const idsUsedIn = (js: string) => uniq([...js.matchAll(/getElementById\(\s*["']([^"']+)["']|querySelector(?:All)?\(\s*["']#([\w-]+)["']/g)].map(m => m[1] ?? m[2]));

export function factsOf(path: string, text: string): string {
  const ext = extOf(path);
  const parts: string[] = [];
  if (isHtml(path)) {
    const ids = idsIn(text).slice(0, 20);
    if (ids.length) parts.push(`ids ${ids.join(', ')}`);
    const links = loadsIn(text).slice(0, 12);
    if (links.length) parts.push(`loads ${links.join(', ')}`);
  } else if (isScript(path)) {
    const names = uniq([...text.matchAll(/^(?:export\s+)?(?:async\s+)?(?:function\s*\*?\s*([A-Za-z_$][\w$]*)|(?:const|let|var|class)\s+([A-Za-z_$][\w$]*))/gm)].map(m => m[1] ?? m[2]), 12);
    if (names.length) parts.push(`defines ${names.join(', ')}`);
    const ids = idsUsedIn(text).slice(0, 12);
    if (ids.length) parts.push(`uses ids ${ids.join(', ')}`);
  } else if (ext === '.py') {
    const names = uniq([...text.matchAll(/^(?:async\s+)?(?:def|class)\s+(\w+)/gm)].map(m => m[1]));
    if (names.length) parts.push(`defines ${names.join(', ')}`);
  } else if (ext === '.php') {
    const names = uniq([...text.matchAll(/^\s*(?:function|class)\s+(\w+)/gm)].map(m => m[1]));
    if (names.length) parts.push(`defines ${names.join(', ')}`);
  } else if (ext === '.css') {
    const sel = uniq([...text.matchAll(/([#.][A-Za-z_][\w-]*)(?=[^{}]*\{)/g)].map(m => m[1]), 16);
    if (sel.length) parts.push(`styles ${sel.join(', ')}`);
  }
  return parts.length ? `${path}: ${parts.join('; ')}` : '';
}

/**
 * Plain checks across the web files of the workspace as they would be after saving (no model, nothing run): a script
 * looking up an id no page has, a style rule for an id no page has, and a script or style sheet no page loads.
 * Only looks when there is at least one page. Paths are relative to the workspace.
 */
export function crossCheck(files: Record<string, string>): string[] {
  const pages = Object.keys(files).filter(isHtml);
  if (!pages.length) return [];
  const ids = new Set(pages.flatMap(p => idsIn(files[p])));
  const loaded = new Set(pages.flatMap(p => {
    const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '';
    return loadsIn(files[p]).map(l => (l.startsWith('/') ? l.slice(1) : dir + l));
  }));
  const out: string[] = [];
  for (const [path, text] of Object.entries(files)) {
    if (isScript(path)) {
      const missing = idsUsedIn(text).filter(id => !ids.has(id));
      if (missing.length) out.push(`${path} looks up ${missing.map(id => `"${id}"`).join(', ')}, but no page has an element with ${missing.length > 1 ? 'those ids' : 'that id'}.`);
    }
    if (extOf(path) === '.css') {
      const missing = uniq([...text.matchAll(/#([A-Za-z_][\w-]*)(?=[^{}]*\{)/g)].map(m => m[1])).filter(id => !ids.has(id));
      if (missing.length) out.push(`${path} styles ${missing.map(id => `#${id}`).join(', ')}, but no page has ${missing.length > 1 ? 'those ids' : 'that id'}.`);
    }
    // Only beside a page: a script elsewhere may be a server file or a module another script imports.
    const besidePage = pages.some(p => p.slice(0, p.lastIndexOf('/') + 1) === path.slice(0, path.lastIndexOf('/') + 1));
    if (besidePage && !isTestFile(path) && (/\.m?js$/.test(path) || extOf(path) === '.css') && !loaded.has(path) && !Object.values(files).some(t => t.includes(`/${path.split('/').pop()}'`) || t.includes(`/${path.split('/').pop()}"`))) out.push(`${path} is not loaded by any page (${pages.join(', ')}).`);
  }
  return out.slice(0, 12);
}

/** The steps the person edited, merged with the job: finished steps stay as they were, in front; the rest take the edited order. */
export function applyEdit(job: Job, edited: unknown, seen?: unknown): Step[] | { error: string; stale?: true } {
  const r = editPlan(job, edited, seen);
  return 'error' in r ? r : r.steps;
}

/** Said when an edit was made on a page that read the plan before a step finished or the plan was changed elsewhere. */
export const STALE_EDIT = 'The plan changed after this page read it (a step finished, or it was changed in another window), so nothing was saved: saving it would have run a finished step again. The plan is read again: make the change again.';

// A plan from an older TOMLIN (or written by hand) may lack a field: missing counts as empty.
const sameWork = (a: Step, b: Step) => a.title === b.title && a.role === b.role && (a.brief ?? '') === b.brief && (a.check ?? '') === b.check && (a.files ?? []).join('\n') === b.files.join('\n');

/**
 * An edit as applyEdit makes it, with where each old step went (`moved`: old index to new; a step taken out is not in
 * it, nor a step whose work was changed), so what is kept by step number (a picture line in the queue) can follow it.
 * `seen`: the steps still to do when the page read the plan (their indexes); an edit is refused (`stale`) when the plan's steps to do are not those now,
 * because the page's list would put a step that finished since back to do (planner audit PQ1). Each edited step may
 * name its index (`n`); one not changed is kept whole, with what the final check said of it (its fault, redos and
 * rejections), rather than made again from its fields. No `seen` (an older caller): every step is made again, as before.
 */
export function editPlan(job: Job, edited: unknown, seen?: unknown): { steps: Step[]; moved: Map<number, number> } | { error: string; stale?: true } {
  if (!Array.isArray(edited)) return { error: 'There are no steps to save.' };
  const todoNow = job.steps.flatMap((s, i) => (s.status === 'todo' ? [i] : []));
  if (seen !== undefined) {
    const was = Array.isArray(seen) ? [...new Set(seen.map(Number))].sort((a, b) => a - b) : null;
    if (!was || was.join(',') !== todoNow.join(',')) return { error: STALE_EDIT, stale: true };
  }
  const moved = new Map<number, number>();
  const kept: Step[] = [];
  job.steps.forEach((s, i) => {
    if (s.status !== 'todo') moved.set(i, kept.push(s) - 1);
  });
  const rest: Step[] = [];
  const named = new Set<number>();
  for (const e of edited.slice(0, MAX_STEPS)) {
    const step = e && typeof e === 'object' ? cleanStep(e as Record<string, unknown>) : null;
    if (!step) continue;
    const n = seen !== undefined ? Number((e as { n?: unknown }).n) : NaN;
    const old = Number.isInteger(n) && todoNow.includes(n) && !named.has(n) ? job.steps[n] : undefined;
    if (old) named.add(n);
    const whole = !!old && sameWork(old, step);
    // Only a step kept whole is followed: one whose work he changed ("a cat" made "a dog") is a new step, and what was
    // drawn or done for the old one belongs to no step now (planner audit PQ2, round 2).
    if (whole) moved.set(n, kept.length + rest.length);
    rest.push(whole ? structuredClone(old) : step);
  }
  if (kept.length + rest.length > MAX_STEPS) return { error: `A job has at most ${MAX_STEPS} steps.` };
  return { steps: [...kept, ...rest], moved };
}

/** The index of the next step to do, or -1. */
export const nextIndex = (job: Job) => job.steps.findIndex(s => s.status === 'todo');

/**
 * While a project's pictures are drawn on the artist's PC (`drawing`: their step numbers), the step that may run at the
 * same time: the first step still to do that is not one of those pictures, when it is the writer's. Writing never needs
 * a picture; code after a picture puts the pictures in, so it waits. -1: nothing may run until the pictures are back.
 */
export function nextBesidePictures(steps: Step[], drawing: Set<number>): number {
  const i = steps.findIndex((s, k) => s.status === 'todo' && !drawing.has(k));
  return i >= 0 && steps[i].role === 'writer' ? i : -1;
}

/**
 * Which of a step's files go back whole and which by edit blocks (PLAN F10 G2): a new file and the shorter files go
 * whole while together they take at most 4/5 of the answer (`answerChars`); a file past that is too long to write out
 * whole, so it is changed with find-and-replace blocks that code checks before anything is saved.
 */
export function editFiles(files: string[], texts: Record<string, string | null>, answerChars: number): string[] {
  let used = 0;
  const out: string[] = [];
  for (const f of [...files].sort((a, b) => (texts[a]?.length ?? 0) - (texts[b]?.length ?? 0))) {
    const n = texts[f]?.length ?? 0;
    if (texts[f] == null || used + n <= answerChars * 0.8) used += n;
    else out.push(f);
  }
  return files.filter(f => out.includes(f));
}

/** The edit block's form, with the real file name in it (a small model copies the form as it is written). */
const editForm = (path: string) => `=== EDIT: ${path} ===\n<<<<<<< SEARCH\n[the exact lines to change, copied from the file]\n=======\n[the same lines, changed]\n>>>>>>> REPLACE\n=== END EDIT ===`;

/** What a worker is told. It sees its brief, its files and the notes, never the whole job. `edit`: files changed by edit blocks. */
export function workerSystem(rolePrompt: string, job: Job, step: Step, n: number, front = '', edit: string[] = []): string {
  const whole = step.files.filter(f => !edit.includes(f));
  return [
    front,
    rolePrompt,
    `You are doing step ${n} of ${job.steps.length} of a job. The overall goal: ${job.goal}`,
    job.notes ? `Done so far:\n${job.notes}` : '',
    step.files.length ? `You may write only these files: ${step.files.join(', ')}.` : '',
    whole.length
      ? `Give ${edit.length ? `${whole.join(', ')}` : 'each file you write'} IN FULL (never a fragment or "the rest is unchanged"), in this form:\n=== FILE: path ===\nthe whole file text\n=== END FILE ===`
      : '',
    edit.length
      ? `${edit.join(', ')} ${edit.length > 1 ? 'are' : 'is'} too long to write out whole: change ${edit.length > 1 ? 'them' : 'it'} with one or more EDIT blocks, in this form (the words in [ ] say what goes there):\n${editForm(edit[0])}\nThe SEARCH lines must be copied from the file exactly (same spaces, same words) and be enough to match one place only, or the change is refused. Several SEARCH/REPLACE pairs may follow one another inside one EDIT; to add new lines, SEARCH for the line they go after and repeat it above the new lines.`
      : '',
    step.files.length
      ? 'Then one last line: SUMMARY: two or three short sentences saying what you did, with the exact names a later step must use (element ids, function names, file names).'
      : 'Answer with what was asked, then one last line: SUMMARY: two or three short sentences saying what you did.',
    'Do not invent facts. If something you need is missing, say so in the SUMMARY.',
  ].filter(Boolean).join('\n\n');
}

/** The names read from files earlier steps saved (the indented lines of the notes). */
export const notedFacts = (notes: string) => notes.split('\n').filter(l => l.startsWith('  ')).map(l => l.trim());

/** A drawn picture's file in its step's summary, from the project folder ("specialists/images/2026-12-08-2010 a gpu.png"). */
const DRAWN = /specialists\/images\/[^\n]*?\.(?:png|jpe?g|webp|gif|svg|ico)\b/i;

/** The picture file a picture step's summary names (from the project folder), or null. */
export const drawnFile = (summary: string): string | null => DRAWN.exec(summary)?.[0] ?? null;

/**
 * The pictures drawn for a job so far, one line per picture step that is done: its number, title and file. The job's
 * notes keep only their newest lines (MAX_NOTES), so with many pictures the first ones' names were gone by the time
 * the step that puts them in the pages ran; this list comes from the steps themselves.
 */
export function picturesDrawn(steps: Step[]): string[] {
  return steps.flatMap((s, i) => {
    if (s.status !== 'done' || workerRole(s)) return [];
    const file = DRAWN.exec(s.summary)?.[0];
    return file ? [`Step ${i + 1} (${s.title}): ${file}`] : [];
  });
}

/** The pictures' lines as the code step reads them, or '' when none are drawn. */
export function picturesNote(lines: string[]): string {
  return lines.length ? `Pictures already drawn for this project, by the step that drew each (paths from the project folder: a page in a sub-folder such as src/ links to them with ../ in front; write each space in a name as %20). Use these exact file names, and pick each by its step's title:\n${lines.map(l => `- ${l}`).join('\n')}` : '';
}

/** The owner's notes from the job room, addressed to this person: they come with the brief and weigh as much. */
export const ownerNote = (notes: string[]) => `Owner's note${notes.length > 1 ? 's' : ''} for this step (follow ${notes.length > 1 ? 'them' : 'it'} as part of the brief):\n${notes.map(n => `- ${n.replace(/\s+/g, ' ').trim()}`).join('\n')}`;

/** The worker's message: the brief, the exact names other files use (next to the brief, where a small model still reads them), and the current text of each file it may change. */
export function workerUser(step: Step, texts: Record<string, string | null>, notes = '', ownerNotes: string[] = [], edit: string[] = [], pictures: string[] = []): string {
  const facts = notedFacts(notes).filter(f => !step.files.some(p => f.startsWith(`${p}:`)));
  const parts = [`Your step: ${step.title}\n\n${step.brief}`];
  if (step.fault) parts.push(faultNote(step));
  if (ownerNotes.length) parts.push(ownerNote(ownerNotes));
  if (pictures.length) parts.push(picturesNote(pictures));
  if (facts.length) parts.push(`Other files already made. Use exactly these names, do not invent new ones:\n${facts.map(f => `- ${f}`).join('\n')}`);
  for (const f of step.files) parts.push(texts[f] == null ? `File ${f} does not exist yet: create it.` : `Current ${f}${edit.includes(f) ? ' (too long to write out whole: change it with EDIT blocks)' : ''}:\n=== FILE: ${f} ===\n${texts[f]}\n=== END FILE ===`);
  // Last, because a small model follows the last thing it read: it otherwise rewrites the other files too.
  const how = edit.length ? `. Change ${edit.join(' and ')} with EDIT blocks only, never the whole file` : '';
  if (step.files.length) parts.push(`Write only ${step.files.join(' and ')}${facts.length ? '. Do not write any other file: the others are done' : ''}${how}. End with the SUMMARY line.`);
  return parts.join('\n\n');
}

export interface Result {
  files: { path: string; text: string }[];
  summary: string;
  /** Files the worker wrote that the step did not allow (dropped). */
  dropped: string[];
  /** Find-and-replace blocks for long files, in the order given (applied by applyEdits, checked by code). */
  edits?: { path: string; find: string; replace: string }[];
}

/**
 * The EDIT blocks in an answer: "=== EDIT: path ===", then one or more SEARCH (or FIND) / ======= / REPLACE parts, closed by
 * ">>>>>>> REPLACE"; the END EDIT line is optional. Only allowed paths count; the rest are named in `dropped`.
 */
export function parseEdits(answer: string, allowed: string[]): { edits: { path: string; find: string; replace: string }[]; dropped: string[]; rest: string } {
  const text = answer.replace(/\r/g, '');
  const edits: { path: string; find: string; replace: string }[] = [];
  const dropped: string[] = [];
  const head = /^\s*=+\s*EDIT:\s*(.+?)\s*=*\s*$/gm;
  const heads = [...text.matchAll(head)];
  let rest = text;
  heads.forEach((m, k) => {
    const start = m.index! + m[0].length;
    const nextHead = /^\s*=+\s*(?:EDIT|FILE):/m.exec(text.slice(start));
    const stop = k + 1 < heads.length ? heads[k + 1].index! : nextHead ? start + nextHead.index : text.length;
    let chunk = text.slice(start, stop);
    const end = /^\s*=+\s*END(?: EDIT)?\s*=*\s*$/im.exec(chunk);
    if (end) chunk = chunk.slice(0, end.index);
    const path = cleanPath(m[1].replace(/^[`'"\s]+|[`'"\s]+$/g, ''));
    const ok = !!path && allowed.includes(path);
    if (!ok && !dropped.includes(m[1].trim())) dropped.push(m[1].trim());
    for (const b of stripFence(chunk).matchAll(/^<{5,}\s*(?:SEARCH|FIND)\s*\n([\s\S]*?)^={5,}\s*\n([\s\S]*?)^>{5,}\s*REPLACE\s*$/gm)) {
      if (ok) edits.push({ path: path!, find: b[1].replace(/\n$/, ''), replace: b[2].replace(/\n$/, '') });
    }
    rest = rest.replace(text.slice(m.index!, end ? start + end.index + end[0].length : stop), '\n');
  });
  return { edits, dropped, rest };
}

/**
 * A step's new text for a file with Windows line ends (CRLF), given back with them: a model writes plain ones, and saved
 * so every line of the file showed as changed (in git, and in a diff), where edit_file keeps them. A file with none, or
 * new text that already has them, is left as it is.
 */
export function sameLineEnds(was: string | null | undefined, text: string): string {
  return was?.includes('\r\n') && !text.includes('\r\n') ? text.replace(/\n/g, '\r\n') : text;
}

/**
 * The file after its edit blocks, in order, or what is wrong. A SEARCH must match one place only: exactly, else line by
 * line ignoring spaces at the ends of lines. A SEARCH that matches nothing, or more than one place, is refused, and so
 * nothing of that file is changed. Matched with plain line ends; a file with Windows ones (CRLF) gets them back.
 */
export function applyEdits(path: string, text: string, edits: { find: string; replace: string }[]): { text: string } | { problems: string[] } {
  const problems: string[] = [];
  let out = text.replace(/\r\n/g, '\n');
  edits.forEach((e, k) => {
    const label = `${path}, edit ${k + 1}`;
    if (!e.find.trim()) return void problems.push(`${label}: the SEARCH part is empty. Copy the exact lines to change from the file.`);
    const at = indexesOf(out, e.find);
    if (at.length === 1) return void (out = out.slice(0, at[0]) + e.replace + out.slice(at[0] + e.find.length));
    if (at.length > 1) return void problems.push(`${label}: the SEARCH lines are in ${at.length} places. Copy more lines around the change so they match one place only.`);
    // Spaces at line ends are the usual slip: match line by line without them.
    const lines = out.split('\n');
    const want = e.find.split('\n').map(l => l.trimEnd());
    const hits: number[] = [];
    for (let i = 0; i + want.length <= lines.length; i++) if (want.every((w, j) => lines[i + j].trimEnd() === w)) hits.push(i);
    if (hits.length === 1) {
      lines.splice(hits[0], want.length, ...e.replace.split('\n'));
      return void (out = lines.join('\n'));
    }
    const first = want.find(l => l.trim()) ?? '';
    problems.push(hits.length > 1
      ? `${label}: the SEARCH lines are in ${hits.length} places. Copy more lines around the change so they match one place only.`
      : `${label}: the SEARCH lines are not in ${path} (the first is "${first.trim().slice(0, 80)}"). Copy them exactly from the current file, same spaces and words.`);
  });
  if (problems.length) return { problems };
  const done = out.endsWith('\n') ? out : `${out}\n`;
  // Windows line ends in the file: every line has them again, the replaced ones too.
  return { text: text.includes('\r\n') ? done.replace(/\r?\n/g, '\r\n') : done };
}

function indexesOf(text: string, find: string): number[] {
  const out: number[] = [];
  for (let i = text.indexOf(find); i >= 0 && out.length < 5; i = text.indexOf(find, i + 1)) out.push(i);
  return out;
}

/** The SUMMARY line that ends a file block with no END line: the last one in capitals, near the end of the block. */
function closingSummary(chunk: string): RegExpExecArray | null {
  const last = [...chunk.matchAll(/^\s*\**SUMMARY\**\s*:/gm)].at(-1);
  if (!last) return null;
  const after = chunk.slice(last.index + last[0].length).split('\n').slice(1).filter(l => l.trim());
  return after.length <= 2 ? last : null;
}

/** The files and summary in a worker's answer. Only the step's own files are accepted. With one allowed file and one code fence, the fence is that file. */
export function parseResult(answer: string, allowed: string[], edit: string[] = []): Result {
  const blocks = edit.length ? parseEdits(answer, edit) : null;
  const text = blocks ? blocks.rest : answer.replace(/\r/g, '');
  const files: Result['files'] = [];
  const dropped: string[] = [];
  const add = (rawPath: string, body: string) => {
    const path = cleanPath(rawPath.replace(/^[`'"\s]+|[`'"\s]+$/g, ''));
    const trimmed = body.replace(/^\n/, '').replace(/\n+$/, '');
    if (path && allowed.includes(path)) {
      if (!files.some(f => f.path === path)) files.push({ path, text: `${trimmed}\n` });
    } else if (!dropped.includes(rawPath.trim())) dropped.push(rawPath.trim());
  };
  // A block runs from its FILE line to its END line; small models sometimes leave the END line out, so the next FILE
  // line, the closing SUMMARY line or the end of the answer also closes it. "Summary:" in the file's own words never
  // does: only the form the worker was told to end with, in capitals, with at most two lines after it.
  const head = /^\s*=+\s*FILE:\s*(.+?)\s*=*\s*$/gm;
  const heads = [...text.matchAll(head)];
  let rest = text;
  heads.forEach((m, k) => {
    const start = m.index! + m[0].length;
    const stop = k + 1 < heads.length ? heads[k + 1].index! : text.length;
    const chunk = text.slice(start, stop);
    const end = /^\s*=+\s*END(?: FILE)?\s*=*\s*$/im.exec(chunk) ?? closingSummary(chunk);
    add(m[1], stripFence(end ? chunk.slice(0, end.index) : chunk));
    rest = rest.replace(text.slice(m.index!, end ? start + end.index + (/^\s*=/.test(end[0]) ? end[0].length : 0) : stop), '\n');
  });
  if (!heads.length && allowed.length === 1) {
    const fence = /```[\w+-]*\n([\s\S]*?)```/.exec(text);
    if (fence) {
      add(allowed[0], fence[1]);
      rest = rest.replace(fence[0], '\n');
    }
  }
  // The last SUMMARY: anywhere in a line (a model sometimes echoes "Then one last line: SUMMARY: ...").
  const summaries = [...rest.matchAll(/.*SUMMARY\**\s*:\s*(.*)/gi)];
  const summary = summaries.length ? summaries[summaries.length - 1][1] : rest.replace(/```[\s\S]*?```/g, '');
  return { files, summary: oneLine(summary, 400), dropped: [...dropped, ...(blocks?.dropped ?? [])], ...(blocks ? { edits: blocks.edits } : {}) };
}

/**
 * Files that came back much shorter than they went in (under half, from at least 500 characters): a small model often
 * sends back a fragment of a long file and says it is whole. Saving it would throw the rest away, so it is a failed check.
 */
export function shrunk(before: Record<string, string | null>, after: { path: string; text: string }[]): string[] {
  return after.flatMap(f => {
    const was = before[f.path]?.length ?? 0;
    return was >= 500 && f.text.length < was / 2 ? [`${f.path} came back at ${f.text.length.toLocaleString('en-GB')} characters, from ${was.toLocaleString('en-GB')}: most of the file was left out. Give the WHOLE file, every line, with the change made.`] : [];
  });
}

/**
 * The step's new files (not on the disk when it ran) that did not come back in the answer. A step is not done without
 * them: a new file the plan named and nobody wrote would only be found missing later. A file that is already there and
 * did not come back is left as it is (the step may only need to change some of its files).
 */
export function missingNew(planned: string[], before: Record<string, string | null>, got: { path: string }[]): string[] {
  return planned.filter(f => before[f] == null && !got.some(x => x.path === f));
}

/** The check that fails when new files did not come back, naming each one. */
export function missingWords(missing: string[]): string {
  const list = missing.join(', ');
  return missing.length === 1
    ? `${list} did not come back. It is a new file this step must make, so the step is not done without it.`
    : `${list} did not come back. They are new files this step must make, so the step is not done without them.`;
}

/** Told to the worker on a retry: what failed, and to give the whole files again. Last in the message, where a small model reads it. */
export function fixMessage(problems: string[], allowed: string[], edit: string[] = [], missing: string[] = []): string {
  // Only new files were left out: the ones that came back are kept, so the retry asks for exactly the missing ones.
  if (missing.length && problems.length === 1 && problems[0] === missingWords(missing)) {
    return `Your last answer left out ${missing.join(', ')}. The other files that came back are kept. Give only ${missing.length > 1 ? 'these files' : 'that file'}, whole, each in the "=== FILE: ${missing[0]} ===" form with its END FILE line, then the SUMMARY line.`;
  }
  const whole = allowed.filter(f => !edit.includes(f));
  const again = [whole.length ? `${whole.length > 1 ? 'the files' : whole[0]} again, whole and fixed, in the same form` : '', edit.length ? `every EDIT block for ${edit.join(' and ')} again, in the "=== EDIT: ${edit[0]} ===" form, with SEARCH lines copied exactly from the file as it was given to you` : ''].filter(Boolean).join(', and ');
  return `Your last answer failed these checks:\n${problems.map(p => `- ${p}`).join('\n')}\n\nGive ${again}, then the SUMMARY line.`;
}

// ---- Who does each step, and how often the model has to change ----

/** The role whose model a step needs: picture steps need none here (they are drawn in the Images window). */
export const workerRole = (step: Step) => (step.role === 'artist' || step.role === 'designer' ? null : step.role === 'writer' ? 'writer' : 'coder');

/**
 * How many times the chat model would have to be swapped to run the waiting steps in order, starting from the model
 * that is connected now. `modelFor` gives the model id for a role ('' = whatever is connected: never a swap).
 */
export function swapCount(steps: Step[], connected: string | null, modelFor: (role: string) => string): { swaps: number; loads: string[] } {
  let now = connected ?? '';
  const loads: string[] = [];
  for (const s of steps) {
    const role = s.status === 'todo' ? workerRole(s) : null;
    if (!role) continue;
    const want = modelFor(role);
    if (want && want !== now) {
      loads.push(want);
      now = want;
    }
  }
  return { swaps: loads.length, loads };
}

// ---- The reviewer ----

export const REVIEW_SYSTEM = [
  'You are a careful reviewer. You read one step of a job: its brief, the names other files use, and the files the worker wrote. You do not rewrite anything.',
  'Look for: what the brief asked for and is missing; names (ids, functions, files) that do not match the other files; code that cannot work; text that states facts it cannot know.',
  'Answer in exactly this form:\nVERDICT: OK or PROBLEMS\nthen, for PROBLEMS, at most five lines in the form "- file name: what is wrong and why, in one sentence". A line with only a file name is no use to anyone.\nDo not praise, do not repeat the code.',
].join('\n\n');

/** The reviewer's message for one step's proposed files (cut to what the context can take). */
export function reviewUser(job: Job, step: Step, files: { path: string; text: string }[], findings: string[], maxChars = MAX_INPUT_CHARS, ownerNotes: string[] = [], front = ''): string {
  const facts = notedFacts(job.notes).filter(f => !step.files.some(p => f.startsWith(`${p}:`)));
  const parts = [front, `The goal of the whole job: ${job.goal}`, `The step: ${step.title}\n${step.brief}`].filter(Boolean);
  if (ownerNotes.length) parts.push(ownerNote(ownerNotes));
  if (facts.length) parts.push(`Names in the other files:\n${facts.map(f => `- ${f}`).join('\n')}`);
  if (findings.length) parts.push(`Checks made by code already found:\n${findings.map(f => `- ${f}`).join('\n')}`);
  let room = maxChars;
  for (const f of files) {
    const text = f.text.length > room ? `${f.text.slice(0, Math.max(0, room))}\n[... cut: the rest of the file was too long to show]` : f.text;
    room -= text.length;
    parts.push(`=== FILE: ${f.path} ===\n${text}\n=== END FILE ===`);
  }
  return parts.join('\n\n');
}

/** OK, problems, or unclear (null) when the reviewer did not answer in the form. */
export function parseReview(text: string): { ok: boolean | null; problems: string[] } {
  const t = text.replace(/\r/g, '').replace(/\*\*/g, '');
  const verdict = /VERDICT\s*:\s*(OK|PROBLEMS?)/i.exec(t)?.[1]?.toUpperCase();
  // A line that is only a file name ("- tip.mjs") says nothing: small reviewers write those.
  const problems = [...t.matchAll(/^\s*[-*•]\s+(.{6,})$/gm)].map(m => oneLine(m[1], 300)).filter(p => !/^`?[\w./-]+`?:?$/.test(p)).slice(0, 5);
  if (verdict === 'OK') return { ok: true, problems: [] };
  if (verdict) return { ok: false, problems: problems.length ? problems : ['The reviewer said there are problems but did not say what they are.'] };
  return { ok: null, problems };
}

export const JOB_REVIEW_SYSTEM = 'You are a careful reviewer writing the end-of-job report for the person who asked for the work. From the goal, the plan, what each step did and the checks, write: what was built (one short paragraph), what was checked and what was NOT checked, known problems, and the next thing the person should do. Plain words, short, no praise, no invented facts. Under 250 words.';

/** The end-of-job message: goal, steps with their summaries, the names in the files, and every finding. */
export function jobReviewUser(job: Job, findings: string[], files: string[], front = '', handed: string[] = []): string {
  return [
    front,
    `Goal: ${job.goal}`,
    job.team?.expect ? `What the person expects of this final review: ${job.team.expect.replace(/[.!?\s]+$/, '')}. Say plainly how the work measures up to that, and what it would still take.` : '',
    `Steps:\n${job.steps.map((s, i) => `${i + 1}. [${s.status}] ${s.title}${s.summary ? `: ${s.summary}` : ''}${s.wrote.length ? ` (wrote ${s.wrote.join(', ')})` : ''}`).join('\n')}`,
    `Files in the workspace now: ${files.slice(0, 60).join(', ') || 'none'}`,
    handed.length ? `Work the specialists handed in (${SPECIALISTS} folders), newest first; the newest of each folder is the current one:\n${handed.map(h => `- ${h}`).join('\n')}` : '',
    notedFacts(job.notes).length ? `Names in the files:\n${notedFacts(job.notes).map(f => `- ${f}`).join('\n')}` : '',
    `Findings from the checks:\n${findings.length ? findings.map(f => `- ${f}`).join('\n') : '- none'}`,
  ].filter(Boolean).join('\n\n');
}

/** Workspace paths a file imports by a relative path ("./tip.mjs", require('../lib/x.js')). */
export function relativeImports(path: string, text: string, workspaceFiles: string[]): string[] {
  const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')).split('/') : [];
  const out: string[] = [];
  for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)["'](\.{1,2}\/[^"']+)["']|^\s*from\s+\.(\w+)\s+import/gm)) {
    if (m[2]) {
      const py = [...dir, `${m[2]}.py`].join('/');
      if (workspaceFiles.includes(py)) out.push(py);
      continue;
    }
    const parts = [...dir];
    for (const seg of m[1].split('/')) {
      if (seg === '..') parts.pop();
      else if (seg !== '.') parts.push(seg);
    }
    const p = parts.join('/');
    const hit = [p, `${p}.js`, `${p}.mjs`, `${p}.ts`].find(c => workspaceFiles.includes(c));
    if (hit && !out.includes(hit)) out.push(hit);
  }
  return out;
}

/**
 * A new step to fix failing tests: the test output in the brief, and the files to change: those the output names plus
 * the files the failing tests import (the code under test), code before tests; else the last code step's files.
 */
export function testFixStep(job: Job, label: string, output: string, workspaceFiles: string[], texts: Record<string, string> = {}): Step {
  const named = workspaceFiles.filter(f => !f.startsWith('jobs/') && output.includes(f.split('/').pop()!));
  const imported = named.filter(isTestFile).flatMap(f => relativeImports(f, texts[f] ?? '', workspaceFiles));
  const both = [...new Set([...imported, ...named])].sort((a, b) => Number(isTestFile(a)) - Number(isTestFile(b)));
  const lastCode = [...job.steps].reverse().find(s => s.role === 'coder' && s.files.length)?.files ?? [];
  const files = cleanFiles(both.length ? both : lastCode);
  const tail = output.length > 1200 ? `${output.slice(0, 1200)}...` : output;
  return {
    title: `Fix the failing tests (${label})`,
    role: 'coder',
    files,
    brief: `The tests (${label}) failed. Change the code so they pass; do not change what the tests expect unless the test itself is wrong. The test output:\n${tail}`,
    check: `${label} passes`,
    status: 'todo',
    summary: '',
    wrote: [],
  };
}

/** A worker sometimes wraps the file text in a code fence inside the FILE markers: remove it. */
function stripFence(body: string): string {
  const m = /^\s*```[\w+-]*\n([\s\S]*?)\n?```\s*$/.exec(body);
  return m ? m[1] : body;
}

// ---- Jobs that finish (6 Nov 2026, from the build test on the P2000) ----

/** Every id the page's HTML sets, once each, in the order they appear. */
export function pageIds(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/\bid\s*=\s*["']([^"'<>\s]+)["']/gi)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

/**
 * For a step that changes a script or a style sheet but does not hold the page: the page's real ids, so the code looks
 * up what exists (a step reads only its own files, and a script written without the page invents ids such as
 * "chart-canvas" for a canvas the page calls "volume-chart"). Empty when the step holds a page, changes no script or
 * style, or no page has an id. The list is cut so it never fills the context.
 */
export function pageNote(workspace: Record<string, string>, stepFiles: string[]): string {
  const isPage = (p: string) => /\.html?$/i.test(p);
  if (stepFiles.some(isPage) || !stepFiles.some(p => /\.(m?js|css)$/i.test(p))) return '';
  const pages = Object.keys(workspace).filter(isPage).sort((a, b) => (/(^|\/)index\.html?$/i.test(a) ? 0 : 1) - (/(^|\/)index\.html?$/i.test(b) ? 0 : 1) || a.localeCompare(b));
  const lines: string[] = [];
  for (const p of pages) {
    const ids = pageIds(workspace[p] ?? '');
    if (ids.length) lines.push(`${p}: ${ids.join(', ')}`);
  }
  if (!lines.length) return '';
  const body = lines.join('\n').slice(0, 1800);
  return `The page's own ids (you may not change the page in this step; use only these ids for the page, and no other id):\n${body}`;
}

/** What a small context costs a long edit, said once when an answer was cut off or edits are needed. */
export function contextAdvice(ctx: number): string {
  if (ctx >= 16384) return '';
  const now = budget(ctx).answer, bigger = budget(16384).answer;
  return `The context here is ${ctx.toLocaleString()} tokens, so a step's answer can be about ${now.toLocaleString()} tokens. With 16,384 or more it is a third of the context (about ${bigger.toLocaleString()} at 16,384). In the model's run options, choose a bigger context for jobs with long files.`;
}

/** True when this try and the one before it both did nothing but send the files back unchanged: more tries will not help. */
export function repeatsNoChange(problems: string[], before: string[]): boolean {
  const none = (p: string[]) => p.length === 1 && p[0].startsWith('The answer changed nothing');
  return none(problems) && none(before);
}

/** A plan made in a workspace that already holds files (an earlier job's pages) says so: the new job may change them. */
export function workspaceNote(paths: string[]): string {
  const mine = paths.filter(p => !p.startsWith('jobs/') && !p.endsWith('.bak'));
  if (!mine.length) return '';
  const shown = mine.slice(0, 5).join(', ') + (mine.length > 5 ? '…' : '');
  return `This workspace already holds ${mine.length} file${mine.length === 1 ? '' : 's'} (${shown}). The job may build on or change them. For a new project, start it in its own folder, or clear them first.`;
}

/**
 * The two-tries rule (the starter prompt in the Bridge, 6 Nov 2026: "If the same fix fails twice, stop.
 * Explain the cause and what you've tried, and wait for me"). A step is tried this many times; a finished job is
 * repaired this many rounds by running it (src/verify.ts). In the build tests a third try never rescued a step.
 */
export const STEP_TRIES = 2;
export const VERIFY_ROUNDS = 2;

/**
 * What a change removed from a file: its top-level functions and classes (Python, JavaScript) and the program start
 * (`if __name__ == "__main__"`). A repair that rewrites a long file can lose its ending; the step is sent back then.
 */
export function droppedDefinitions(before: string, after: string): string[] {
  const names = (t: string) => {
    const out = new Set<string>();
    for (const m of t.matchAll(/^(?:export\s+)?(?:async\s+)?(?:def|class|function)\s+([A-Za-z_$][\w$]*)/gm)) out.add(m[1]);
    if (/^if\s+__name__\s*==\s*['"]__main__['"]/m.test(t)) out.add('the program start (if __name__ == "__main__")');
    return out;
  };
  const now = names(after);
  return [...names(before)].filter(n => !now.has(n));
}

/**
 * Keep going (6 Nov build tests: every stop needed a manual Continue): a step that stops on its checks is tried again
 * by itself, at most this many times, and never when the same check fails twice (the two-tries rule).
 */
export const KEEP_GOING_STOPS = 2;

/** True: try the stopped step again by itself. `earlier`: the blockers of this step's earlier stops in this run. */
export function keepGoing(earlier: string[][], blockers: string[]): boolean {
  if (earlier.length >= KEEP_GOING_STOPS) return false;
  // "May already be done": a person decides (Mark done), another go only sends the same files back.
  if (blockers.some(b => b.startsWith('It came back unchanged twice'))) return false;
  const norm = (s: string) => s.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
  const last = earlier.at(-1)?.map(norm) ?? [];
  return !blockers.some(b => last.includes(norm(b)));
}

/** The context a job step asks for on a local model (32,768 worked on every build test; 8,192 cut long edits off). */
export const JOB_CTX = 32_768;
const BIG_FILE_CHARS = 4_000;

/**
 * The context to reload a local model with before a step, or null to leave it: when it is under JOB_CTX, the step's
 * biggest file is over 4,000 characters, and the bigger cache fits in free memory with 1 GB to spare.
 */
export function raiseContext(ctx: number, biggestFile: number, extraBytes: number, freeBytes: number): number | null {
  if (ctx >= JOB_CTX || biggestFile <= BIG_FILE_CHARS) return null;
  return extraBytes + 2 ** 30 <= freeBytes ? JOB_CTX : null;
}

/** How many tests a file holds: Python `def test_…` (in a class or not) and JavaScript `it(` / `test(` calls. */
const countTests = (t: string): number =>
  (t.match(/^[ \t]*(?:async\s+)?def\s+test_\w*/gm)?.length ?? 0) + (t.match(/(?:^|[^\w.$])(?:it|test)(?:\.only|\.skip)?\s*\(/g)?.length ?? 0);

/**
 * A change that leaves a file with fewer tests than it had: a small model can "fix" a failing test by deleting it (the
 * blog self-repair, 6 Nov). Null when the file had none, or has as many or more.
 */
export function droppedTests(before: string, after: string): { before: number; after: number } | null {
  const b = countTests(before), a = countTests(after);
  return b > 0 && a < b ? { before: b, after: a } : null;
}
