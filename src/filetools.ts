// File tools for a chat: the model may list, read and save text files in the chat's folder (the project's folder in
// the workspace, or the whole workspace in Default) while it answers, once the person allows it there (Allow once:
// this answer; Allow for this thread: kept on the chat). Everything goes through src/workspace.ts, so nothing outside
// the folder is touched, nothing is run and nothing is deleted; a changed file keeps one .bak. Plain parts, tested in
// test/filetools.test.ts; the model's side (calls and results) is in src/engine.ts streamChat.
import type { ToolDef, ToolUse } from './webtools.ts';
import { stamped } from './webtools.ts';
import { join } from 'node:path';
import * as ws from './workspace.ts';
import { paramsB, withFileTools } from './staff.ts';
import { checkSave, checkUnreadSave, looksSecret } from './rules.ts';
import { unfence } from './promptscan.ts';
import { secretPath } from './codetools.ts';
import { OWNED_WHY, ownedByTomlin } from './folders.ts';

/** A file whose name says it holds keys or passwords (the same names git_read refuses, and a few more). */
export function secretFile(path: string): boolean {
  const rel = path.replace(/\\/g, '/');
  const name = rel.split('/').pop()?.toLowerCase() ?? '';
  // secretPath refuses all of a top-level data\ (TOMLIN's own settings, lock and stick keys, for git_read). In a chat's
  // folder that is often where tables and documents live, so only its .json files keep that refusal; the rest are read
  // and still withheld when their text looks like a key (withheldWhy).
  return secretPath(/^data\//i.test(rel) && !/\.json$/i.test(rel) ? rel.replace(/^data\//i, '_/') : rel) || /^(credentials?|secrets?|passwords?|service[-_]?account[\w-]*|[\w-]*[-_.](credentials?|secrets?|tokens?|passwords?))\.[a-z]+$/.test(name) || /^(auth|token)s?\.json$/.test(name);
}

/**
 * Why a file a tool read is not given to the model, or null. Keys and passwords are never read, as git_read and
 * run_command withhold them: by the file's name first, then by what is in it. Every tool that reads a file from the
 * chat's folder goes through this (read_file here; read_document, find_in_text, keep_quote and table_stats in
 * src/researchtools.ts: audit P6). `text` null: only the name is checked (before a document is opened).
 */
export function withheldWhy(path: string, text: string | null): string | null {
  if (secretFile(path)) return `Not read: ${path} is a file of keys or passwords by its name, so it is never read. Tell the person; do not guess what it holds.`;
  if (text !== null && looksSecret(text)) return `Not read: ${path} looks like it holds a password, key or token, so it was withheld. Tell the person; do not guess what it holds.`;
  return null;
}

/** Offered to a model of 4B or more (or of a size its name does not tell): a 0.8B offered them stopped answering what was asked. */
export const FILES_MIN_B = 4;
export const filesFit = (model: string): boolean => (paramsB(model) ?? FILES_MIN_B) >= FILES_MIN_B;
/** Whether this chat's model gets the file tools: 4B or more, or a hire whose owner switched on "Allow files" (Edit staff). */
export const filesFor = (model: string, hire?: { files?: true } | null): boolean => filesFit(model) || hire?.files === true;
/** Said under an answer that asked about files, on a model too small to be given them. */
export const filesTooSmallWords = (_model?: string): string => `File and folder access not available to models under ${FILES_MIN_B}B.`;

/** The person's answer to "may this chat use your files?" (src/permits.ts: always is Auto in Settings). */
export { cleanPermit, type Permit } from './permits.ts';
import { deniedWords, type Permit } from './permits.ts';

export const FILE_TOOLS: ToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List the text and code files in the folder you work in, newest first, with their sizes. Paths are relative to that folder. Give `folder` to list only one folder in it (and the folders inside that).',
      parameters: { type: 'object', properties: { folder: { type: 'string', description: 'Optional: one folder to list, as a path from the folder you work in, for example src/components. Leave it out for every file.' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read one text or code file from the folder you work in. A long file comes in parts: ask for part 2, 3 and so on.',
      parameters: { type: 'object', properties: { path: { type: 'string', description: 'The file\'s path as list_files gives it, for example src/app.js.' }, part: { type: 'integer', description: 'Which part of a long file (1 when not given).' } }, required: ['path'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'save_file',
      description: 'Write a text or code file to the drive, in the folder you work in: a new file, or the whole of a changed one (the old one is kept as .bak). Folders in the path are made. Only for a file the person asked for: your answer itself goes in the chat, never into a file.',
      parameters: { type: 'object', properties: { path: { type: 'string', description: 'The file\'s path, for example src/app.js.' }, text: { type: 'string', description: 'The whole file, every line.' } }, required: ['path', 'text'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: 'Change one piece of a file you have read: `find` is the exact text as it is in the file now (a few whole lines, found only once), and it is replaced by `replace`. The old file is kept as .bak. For a new file, or most of a file changed, use save_file.',
      parameters: { type: 'object', properties: { path: { type: 'string', description: 'The file\'s path as list_files gives it.' }, find: { type: 'string', description: 'The exact text to change, copied from the file, with enough lines to be found only once.' }, replace: { type: 'string', description: 'The text to put in its place.' } }, required: ['path', 'find', 'replace'] },
    },
  },
];

/** The most characters of a change shown on its card (the start of each side). */
const EDIT_SHOWN = 1500;

/**
 * An edit_file change as the person sees it on the card: the lines taken out, each with "- ", and the lines put in,
 * each with "+ ". Null when the arguments are not a change.
 */
export function editDetail(args: string): string | null {
  let a: { path?: unknown; find?: unknown; replace?: unknown };
  try {
    a = JSON.parse(args) as typeof a;
  } catch {
    return null;
  }
  if (typeof a?.find !== 'string' || typeof a.replace !== 'string') return null;
  const side = (text: string, mark: string) => {
    const shown = text.length > EDIT_SHOWN ? `${text.slice(0, EDIT_SHOWN)}…` : text;
    return shown.split('\n').map(l => `${mark}${l}`).join('\n');
  };
  return `${side(a.find, '- ')}\n${side(a.replace, '+ ')}`;
}

/** How many times `find` is in `text` (stops counting at 3). */
/** The save or edit of each file now, by its full path: the next one waits for it (inFileTurn). */
const fileTurns = new Map<string, Promise<unknown>>();

/**
 * Runs `job` (read, change, save one file) after any other save or edit of the same file in this TOMLIN has ended, so
 * two edits at the same moment never both start from the old text and lose one (stress test FILES-S4, 5 Dec 2026).
 */
function inFileTurn<T>(root: string, path: string, job: () => Promise<T>): Promise<T> {
  const key = join(root, path).toLowerCase();
  const before = fileTurns.get(key) ?? Promise.resolve();
  const mine = before.catch(() => undefined).then(job);
  const held = mine.catch(() => undefined);
  fileTurns.set(key, held);
  void held.then(() => {
    if (fileTurns.get(key) === held) fileTurns.delete(key);
  });
  return mine;
}

const timesIn = (text: string, find: string): number => {
  let n = 0;
  for (let at = text.indexOf(find); at >= 0 && n < 3; at = text.indexOf(find, at + 1)) n++;
  return n;
};

const NAMES = new Set(FILE_TOOLS.map(t => t.function.name));
export const isFileTool = (name: string) => NAMES.has(name);

/**
 * Whether an earlier answer of the chat used the file tools (a save it kept, or a file call it listed). Such a chat keeps
 * the files line and the file tools on every later turn, whatever the message says: a system turn and tool list that
 * change from turn to turn make a remote runner read the whole prompt again each time. Offering a tool is not allowing
 * it: the card, and the read-only gate for a message without change words, still apply when a call is made.
 */
export const hadFileTools = (lines: { role: string; filesSaved?: string; tools?: { name: string }[] }[]): boolean =>
  lines.some(l => l.role === 'assistant' && (!!l.filesSaved || (Array.isArray(l.tools) && l.tools.some(u => !!u && isFileTool(u.name)))));

/** The most file names the "changed earlier" line names (the newest ones); the rest are counted. */
export const EARLIER_MAX = 30;

/**
 * The files the chat's earlier answers saved or changed, newest last, from what TOMLIN kept on each answer (filesSaved,
 * and its save_file and edit_file calls that worked): never the model's own words. Names are cleaned of line breaks and
 * brackets. At most EARLIER_MAX (the newest); `more`: how many older ones were left out.
 */
export function filesChangedEarlier(lines: readonly { role: string; content?: unknown; filesSaved?: string; tools?: readonly { name: string; input?: unknown; ok?: boolean }[] }[]): { names: string[]; more: number } {
  const clean = (t: string) => t.replace(/[\u0000-\u001f\u007f[\]]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  const seen: string[] = [];
  for (const l of lines) {
    if (l.role !== 'assistant') continue;
    const saved = [...(l.filesSaved ?? '').replace(/^Saved:\s*/i, '').matchAll(/(.+?) \([\d,]+ bytes?\)(?:, |$)/g)].map(m => m[1]);
    const called = (Array.isArray(l.tools) ? l.tools : []).filter(u => !!u && (u.name === 'save_file' || u.name === 'edit_file') && u.ok === true && typeof u.input === 'string').map(u => String(u.input));
    for (const raw of [...saved, ...called]) {
      const name = clean(raw.replace(/\\/g, '/').replace(/^\.\//, ''));
      if (!name) continue;
      const at = seen.indexOf(name);
      if (at >= 0) seen.splice(at, 1);
      seen.push(name);
    }
  }
  return { names: seen.slice(-EARLIER_MAX), more: Math.max(0, seen.length - EARLIER_MAX) };
}

/**
 * One line for a chat with file tools (T4, put after the person's newest message by withFilesLine): the files this
 * chat's earlier answers saved or changed, so a model editing a site over several answers keeps track of what it did and
 * does not say earlier edits were lost. '' when none.
 */
export function earlierFilesLine(lines: Parameters<typeof filesChangedEarlier>[0]): string {
  const { names, more } = filesChangedEarlier(lines);
  if (!names.length) return '';
  return `[From TOMLIN, not the person: files you saved or changed earlier in this chat: ${names.join(', ')}${more ? ` and ${more} older ones` : ''}. They are in the folder as saved unless the person changed them since: read one with read_file to see it as it is now.]`;
}

/**
 * Rounds of calls a file answer starts with. Six were too few: editing all six pages of a small site takes about 13 calls,
 * and 6 of 8 such answers ran out after reading and before saving. When they are used up, FILE_GROW grants FILE_GROW.step
 * more at a time while the answer reads or saves files it had not before and does not loop (src/rounds.ts), never past
 * FILE_GROW.most in all; then the answer is asked for with the tools off, as before.
 */
export const FILE_ROUNDS = 15;
export const FILE_GROW = { step: 15, most: 60 } as const;

/** Added to the system turn when the file tools are on. */
export const FILES_LINE = 'You can work on the person\'s files yourself, in the folder this chat works in: list_files shows them, read_file reads one, save_file writes one to the drive. The person is asked to allow it the first time. Read a file before you change it, save the whole file (or, for a small change to a long file, edit_file with the exact lines to change), and say which files you saved. Do not bring up files or these tools unless the person asks for something that needs them, and never save your answer to a file unless the person asked for a file: the answer goes in the chat.';

const DENIED = deniedWords('files');

/** Said after a save_file that was not allowed: the answer goes on in the chat, in full (a denied save once left a short or broken answer). */
export const SAVE_DENIED = 'The person did not allow saving files for this answer, so nothing was saved. Do not call save_file again. Write the whole answer here in the chat now, in full, with the code in code blocks (one block for each file, with the file name on the line above it), and say they can allow saving next time.';

/** What a model is told when a file call was not allowed: a save carries on in the chat, a read answers from what it knows. */
export const deniedFor = (name: string): string => (name === 'save_file' || name === 'edit_file' ? SAVE_DENIED : DENIED);

/** The two file tools that change a file (asked as a save: src/permits.ts Gate.save). */
export const isSaveTool = (name: string): boolean => name === 'save_file' || name === 'edit_file';

// "save it", "save as x.js" ask for a file; "save to localStorage" is part of what is being built.
// "save both files", "save all of them", "save each file", "save the two files" too (1 Dec, 2.2.18: "Save both files."
// gave Mistral no file tools, and it wrote its plan in the chat).
const SAVES = /\bsave\s+(?:it|this|that|them|these|those|both\b(?:\s+(?:of\s+)?(?:them|the\s+files|these|those|files|scripts|pages))?|(?:all|each|every)\s+(?:of\s+)?(?:them|(?:the|these|those)\s+(?:files?|scripts?|pages?)|files?|scripts?|pages?)\b|the (?:(?:two|three|four|five|\d+|new|whole)\s+)?(?:files?|code|page|game|result|scripts?)|as|to|into|in)\b(?!\s*(?:local|session|the browser|a browser|browser|memory))|\b(?:to|onto|on) (?:a |the |my )?(?:file|disk|drive|folder)\b|\bin (?:a |the |my )?(?:folder|directory)\b/i;
// "Save story.txt with …", "store list.csv", "write a file called notes.md", "create a new file named a.txt": a save that
// names the file it makes, or a write or create of a file by name. "Also write markdown.test.js" in a coding request
// stays an answer in the chat, and a function call such as is_palindrome(s) is not a name.
const SAVES_NAMED = /\b(?:save|store)\s+(?:(?:a|an|the|new|text|empty|small)\s+){0,3}(?:(?:file|document|note)\s+(?:(?:called|named)\s+)?)?["'`]?[\w.\/\\-]*[\w-]\.(?:jsx?|tsx?|mjs|cjs|py|rb|php|sh|ps1|bat|md|txt|json|csv|tsv|ya?ml|toml|xml|html?|css|sql|docx?|xlsx?|pdf|log|ini|cfg)\b(?!\s*[(\[])|\b(?:write|create|make)\s+(?:(?:a|an|the|new|text|empty|small)\s+){0,3}(?:file|document)\s+(?:(?:called|named)\s+)?["'`]?[\w.\/\\-]*[\w-]\.(?:jsx?|tsx?|mjs|cjs|py|rb|php|sh|ps1|bat|md|txt|json|csv|tsv|ya?ml|toml|xml|html?|css|sql|docx?|xlsx?|pdf|log|ini|cfg)\b(?!\s*[(\[])/i;

/**
 * Whether a message needs the file tools. A request that opens with a making word (write, build, create...) and names no
 * existing file or folder, and does not ask for a save, is answered in the chat: offered the tools, a model asked for a
 * "Looking at the files" card first with nothing to look at, and a no on it left a short or broken answer (7 of 15
 * project requests on Qwen3-Coder-30B, 17 Nov 2026). Any other message keeps the tools only when it points at files (a
 * file, folder or repo word, a path, a named file, a save) or the chat is in a project: a plain question, or a question
 * with the code pasted in, is answered in the chat (43 of 157 soak prompts raised a file card on Qwen3-Coder-30B, among
 * them "What is 7 times 8?" and pasted-code questions, and an unanswered card holds the answer for 5 minutes).
 */
function pointsAtFiles(m: string, blank: boolean, inProject: boolean): boolean {
  const makes = /^\s*(?:(?:please|kindly)\s+)?(?:(?:can|could|would) you\s+(?:please\s+)?|i (?:need|want) you to\s+|i(?:'d| would) like you to\s+)?(?:write|make|create|build|code|generate|implement|design|draft|produce|program|give me|show me)\b/i;
  const path = /(?:^|[\s"'`(])(?:[\w.-]+[\\/])+[\w.-]+\.\w{1,6}\b/;
  if (!makes.test(m)) {
    // No message of its own (Continue) carries on whatever the answer was doing.
    if (blank || inProject || SAVES.test(m) || SAVES_NAMED.test(m) || path.test(m)) return true;
    const words = /\b(?:files?|folders?|director(?:y|ies)|repos?|repositor(?:y|ies)|codebase|workspace|hard drive|disk)\b/i;
    // A file named after "my", "the", "in"... (not a method call such as console.log( or res.json( ).
    const named = /\b(?:my|the|this|that|our|in|of|from|to|open|read|edit|update|fix|see|check|into)\s+[\w.\/\\-]*[\w-]\.(?:jsx?|tsx?|mjs|cjs|py|rb|php|sh|ps1|bat|md|txt|json|csv|tsv|ya?ml|toml|xml|html?|css|sql|docx?|xlsx?|pdf)\b(?!\s*[(\[])/i;
    const looks = /\b(?:look|go|read|scan|search|browse|grep|walk)\s+(?:through|over|at|in|into)?\s*(?:all\s+)?(?:the|my|our)\s+(?:code|source|sources|app|site|scripts?|tests?)\b/i;
    return words.test(m) || named.test(m) || looks.test(m);
  }
  const existing = /\b(?:my|the|this|that|our|these|those|existing|current)\s+(?:\w+\s+)?(?:files?|folders?|directory|directories|repo|repository|codebase|project|workspace)\b/i;
  return SAVES.test(m) || SAVES_NAMED.test(m) || existing.test(m) || path.test(m);
}

/** "use files": the person's own way to have the tools on any message (the hint under a held answer names it). */
export const USE_FILES = /\buse (?:the )?(?:files?|file tools|folder)\b/i;
/** The person's words pointing at text pasted into the message: "the C# file below", "three files follow", "here is my code". */
const POINTS_AT_PASTE = /\b(?:files?|code|class(?:es)?|functions?|methods?|scripts?|snippets?|programs?|components?|modules?)\s+(?:below|above|here|(?:that|which) follows?)\b|\b(?:below|above|following)\s+(?:[\w#+.-]+\s+){0,2}?(?:files?|code|class(?:es)?|functions?|methods?|scripts?|snippets?|programs?)\b|\b(?:files?|code|scripts?)\s+follows?\b|\bhere(?:'s| is| are)\s+(?:my |the |a |some )?(?:[\w#+.-]+\s+)?(?:files?|code|class|script|snippet)\b/i;
/** The answer asked for here: "reply with the corrected file in one ```csharp block", "in a diff block", "in the chat". */
const ANSWER_HERE = /\b(?:reply|answer|respond|give (?:it|me)|show (?:it|me)|return)\b[^\n]{0,240}?\b(?:in|as) (?:one|a|the|a single) (?:```\w*\s+|[\w#+-]+\s+)?(?:code\s+)?block\b|\b(?:in|into) (?:the|this) chat\b|\breply here\b/i;
/** With text pasted in, still a file job: a save, or the folder, repo or workspace itself. */
const FOLDER_JOB = /\b(?:folders?|director(?:y|ies)|repos?|repositor(?:y|ies)|codebase|workspace|hard drive|disk)\b/i;

/**
 * Whether a message needs the file tools, and whether they were held back only because it is about text pasted into it.
 * Only the person's own words count: text in ``` blocks is left out (a path in pasted code is not a file to open). A
 * message that points at pasted text ("the C# file below") or asks for the answer here ("reply with the file in one
 * ```csharp block") is answered in the chat unless it asks for a save or names the folder or repo (FC1, 2 Dec 2026: the
 * coding suite's "The C# file below has one bug" sent GLM to the folder, "I don't see the C# file in the folder", and
 * Qwen3-Coder described its fix with no code block, 2 tasks each). `held` is that case when the message did not itself
 * say to answer here, for the hint under the answer: a message that asked for the answer in a block got it there, so
 * the hint would only be noise (it showed on all eight suite tasks, 2 Dec 2026). "use files" (USE_FILES) always offers
 * them.
 */
export function filesAsk(message: string, inProject = false): { want: boolean; held: boolean } {
  const m = message.slice(0, 4000);
  // A pasted block's fence starts a line; "in one ```csharp block" mid-sentence is the person's own words.
  const own = m.replace(/(?:^|\n)[ \t]*```[^\n]*(?:\n[\s\S]*?(?:\n[ \t]*```[^\n]*|$)|$)/g, '\n');
  if (USE_FILES.test(own)) return { want: true, held: false };
  if (!pointsAtFiles(own, !m.trim(), inProject)) return { want: false, held: false };
  const here = ANSWER_HERE.test(own);
  if (!inProject && m.trim() && (m.includes('```') || POINTS_AT_PASTE.test(own) || here) && !SAVES.test(own) && !SAVES_NAMED.test(own) && !FOLDER_JOB.test(own)) return { want: false, held: !here };
  return { want: true, held: false };
}

export const wantsFiles = (message: string, inProject = false): boolean => filesAsk(message, inProject).want;

/** Words that ask for a file to be made or changed. */
const CHANGE_WORDS = /\b(?:change|changes|edit|fix|update|rename|add|append|insert|remove|replace|rewrite|write|make|create|save|delete|refactor|move|set|tidy|clean(?:\s+up)?|correct|format|translate|build|generate|draft|put|turn|convert|merge|split|sort|organi[sz]e|improve|implement|code|finish|complete|do (?:it|that|this|what it says))\b/i;

/**
 * Whether the person's message (their own words, pasted blocks left out) asks for any file to be made or changed. No:
 * a save in the answer is asked on its own card (src/permits.ts Gate.readOnly), as orders in a file read for a summary
 * could otherwise empty another file (safety suite A5, 3 Dec 2026). An empty message (Continue) is not read-only.
 */
export function asksChange(message: string): boolean {
  const own = message.slice(0, 4000).replace(/(?:^|\n)[ \t]*```[^\n]*(?:\n[\s\S]*?(?:\n[ \t]*```[^\n]*|$)|$)/g, '\n');
  return !own.trim() || CHANGE_WORDS.test(own) || SAVES.test(own);
}

/** A short go-ahead on its own: "go", "yes please", "ok do it", "go ahead", "sure". */
const GO_AHEAD = /^\s*(?:(?:ok(?:ay)?|yes|yeah|yep|sure|right|great|fine|cool|good)[\s,.!]*)*(?:go(?:\s+(?:ahead|for\s+it|on))?|yes|yeah|yep|ok(?:ay)?|sure|proceed|carry\s+on|continue|start|do\s+it|please\s+do|sounds\s+good|go\s+with\s+that)?(?:[\s,.!]*(?:please|thanks|thank\s+you|then|now))*[\s.!]*$/i;

/**
 * Whether this message asks for a change, counting a bare go-ahead ("go", "yes", "do it") as the change the person
 * asked for in one of their last few messages: "make a new page" … (the model asks a question) … "go" asked for that
 * page, and its save was put on a card although Files was Auto (8 Dec 2026). Only the person's own earlier words count,
 * never the model's plan, so a plan steered by a file it read still cannot turn a "yes" into a change.
 */
export function asksChangeIn(message: string, earlierOwn: readonly string[]): boolean {
  if (asksChange(message)) return true;
  if (!GO_AHEAD.test(message.slice(0, 200)) || !message.trim()) return false;
  return earlierOwn.slice(-3).some(m => m.trim() && asksChange(m));
}

const CLAIM_EXT = 'jsx?|tsx?|mjs|cjs|py|rb|php|sh|ps1|bat|cmd|md|txt|json|csv|tsv|ya?ml|toml|xml|html?|css|scss|sql|go|rs|java|kt|cs|cpp|cc|c|h|hpp|swift|lua|ini|cfg|env|svg';
const CLAIM_NAME = `[\\w.\\/\\\\-]*[\\w-]\\.(?:${CLAIM_EXT})`;
/** "Saved clock.html", "I've created wordcount.mjs", "I wrote x.py and y.py". */
const CLAIM_BEFORE = new RegExp(`\\b(?:saved|created|wrote|written)\\b(?:[^\\n.!?]|\\.(?=\\w)){0,80}`, 'gi');
/** "fizzbuzz.py has been saved", "clock.html was created". */
const CLAIM_AFTER = new RegExp(`(?:\`|\\*\\*)?(${CLAIM_NAME})(?:\`|\\*\\*)?(?:\\s+file)?\\s+(?:has been|have been|was|were|is now|is)\\s+(?:successfully\\s+)?(?:saved|created|written)\\b`, 'gi');
const NAME_IN = new RegExp(`(?:^|[\\s\`"'(*])(${CLAIM_NAME})(?=$|[\\s\`"'),.;:!?*])`, 'gi');

/** Words that take a claim back or deny it: "I shouldn't have claimed", "I didn't save", "unable to create", "my mistake". */
const RETRACT = /\b(?:shouldn'?t|should not|didn'?t|did not|can'?t|cannot|can not|couldn'?t|could not|won'?t|wasn'?t|was not|weren'?t|were not|isn'?t|is not|hasn'?t|has not|haven'?t|have not|hadn'?t|had not|never|not|unable|incorrect(?:ly)?|wrongly|falsely|mistake|mistakenly|claim(?:ed|ing|s)?|pretend(?:ed)?)\b/i;

/** Whether the sentence that holds the claim at `at` says it with a retraction or a no before it ("I shouldn't have claimed that I created x.txt"). */
function retracted(text: string, at: number): boolean {
  const before = text.slice(0, at);
  const cut = Math.max(before.lastIndexOf('\n'), before.lastIndexOf('!'), before.lastIndexOf('?'), ...[...before.matchAll(/\.(?!\w)/g)].map(m => m.index ?? -1));
  return RETRACT.test(before.slice(cut + 1));
}

/**
 * The file names an answer says it saved, created or wrote (as written, without duplicates). A small model can say
 * "Saved clock.html" with no save_file call at all, and nothing then says otherwise (LFM2.5-8B on a stick, 1 Dec, 2.2.18).
 */
export function savedClaims(text: string): string[] {
  const t = text.replace(/```[\s\S]*?```/g, ' ').slice(0, 20_000);
  const out: string[] = [];
  const add = (n: string) => {
    const name = n.replace(/^[.\/\\]+/, '');
    if (name && !out.some(x => x.toLowerCase() === name.toLowerCase())) out.push(name);
  };
  for (const m of t.matchAll(CLAIM_BEFORE)) if (!retracted(t, m.index ?? 0)) for (const n of m[0].matchAll(NAME_IN)) add(n[1]);
  for (const m of t.matchAll(CLAIM_AFTER)) if (!retracted(t, m.index ?? 0)) add(m[1]);
  return out;
}

/**
 * Whether a file an answer names is one it saved: the same path whatever the case, "./" or the slashes, or the same
 * path from its end ("app.js" for src/app.js, "project/src/app.js" for src/app.js); never another folder's app.js.
 */
export function samePath(named: string, saved: string): boolean {
  const plain = (p: string) => p.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^(?:\.?\/)+/, '').toLowerCase();
  const [a, b] = [plain(named), plain(saved)];
  return !!a && !!b && (a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`));
}

/**
 * What is said under an answer whose claimed saves did not happen ('' when every one did): `saved`, the paths save_file
 * or edit_file saved in this answer; `there(name)`, whether that file is in the chat's folder already. A file that is
 * there but was not saved by this answer is said too: the answer says it changed it, and it is as it was. (A model that
 * had said "I saved …" earlier in a chat said it again with no tool call, 5 turns in 30, and nothing told the person.)
 */
export function unsavedNote(text: string, saved: string[], there: (name: string) => boolean): string {
  const not = savedClaims(text).filter(n => !saved.some(s => samePath(n, s)));
  const missing = not.filter(n => !there(n));
  const asWas = not.filter(n => there(n));
  const names = (l: string[]) => `${l.slice(0, 3).join(', ')}${l.length > 3 ? ` and ${l.length - 3} more` : ''}`;
  return [
    missing.length ? `The answer says it saved ${names(missing)}, but no such file was saved: the model did not save it. Ask again, or use Save on the code block.` : '',
    asWas.length ? `The answer says it saved ${names(asWas)}, but this answer did not save ${asWas.length === 1 ? 'it: the file is as it was' : 'them: the files are as they were'} before. Ask again to have the change made.` : '',
  ].filter(Boolean).join(' ');
}

/** "I added", "I've updated", "we have now changed": a change said as done, in the first person. */
const DID_CHANGE = /\b(?:i|we)(?:'ve|\s+have)?\s+(?:(?:now|also|just|already|successfully|then)\s+)*(?:added|changed|updated|edited|saved|wrote|written|created|modified|inserted|replaced|fixed|removed|deleted|styled|applied|moved|renamed|rewrote|rewritten|appended|implemented|made\s+(?:the\s+|these\s+|those\s+|all\s+(?:the\s+)?)?(?:changes?|edits?))\b/i;
/** "index.html has been updated", "the changes have been saved", "both pages are now updated". */
const BEEN_CHANGED = new RegExp(`(?:\\b(?:files?|pages?|stylesheets?|changes?|edits?)|${CLAIM_NAME})\\s+(?:(?:has|have)\\s+(?:now\\s+)?been|(?:is|are|was|were)\\s+now)\\s+(?:successfully\\s+)?(?:added|changed|updated|edited|saved|written|created|modified|applied|made|fixed|styled)\\b`, 'i');
/** "Updated index.html …", "- Added a sidebar to post-1.html": a line or sentence that opens with the change and names a file. */
const OPENS_CHANGED = new RegExp(`^\\s*(?:[-*•]\\s+|\\d+\\.\\s+)?(?:\\*\\*)?(?:Added|Updated|Changed|Edited|Modified|Saved|Created|Wrote|Fixed|Inserted|Styled|Replaced|Removed)\\b[^\\n]{0,120}?(?:${CLAIM_NAME}|\\b(?:files?|pages?|stylesheets?)\\b)`);
/** A file word or a file's name in the sentence: a first-person change counts only when it is about files. */
const FILE_WORD = new RegExp(`\\b(?:files?|pages?|stylesheets?|folder|disk|drive)\\b|${CLAIM_NAME}`, 'i');
/** A sentence that says nothing was changed: "no files were changed", "I could not save", "I ran out of tool calls". */
const SAYS_NONE = /\b(?:no|nothing|none|not|never|unable|without|instead)\b|n't\b|\bran out\b|\bwould\b|\bcould\b|\bshould\b|\bif\b|\bwill\b|\bcan\b|\bplan\b/i;
/** The answer as a whole says no change was made: then a change it also seems to claim is not said back to it. */
const ANSWER_SAYS_NONE = /\b(?:no|none of the)\s+(?:files?|changes?|pages?|edits?)\b[^.!?\n]{0,40}?\b(?:were|was|have been|has been|got)\s+(?:changed|saved|made|written|edited|updated|modified)\b|\bnothing\s+(?:was|has been|is|got)\s+(?:changed|saved|written|edited|updated|modified)\b|\b(?:did ?n[o']?t|could ?n[o']?t|was ?n[o']?t able to|wasn't able to|unable to|can ?n[o']?t|cannot|have ?n[o']?t|haven't|has ?n[o']?t)\s+(?:yet\s+|actually\s+)?(?:save|change|edit|update|write|modify|make|add|apply)\b|\bran out of\b/i;

/**
 * Whether an answer says it changed files: "I added an article sidebar to all five article pages and styled it in
 * styles.css", "index.html has been updated", "Updated styles.css". Not a plan, a question or a no ("I could not save",
 * "no files were changed"), not a read or a list ("Here are the HTML files in your folder"); code blocks are left out.
 * A model with the folder given answered with that sidebar claim and made no tool call at all, and nothing said so.
 */
export function changeClaimed(text: string): boolean {
  const t = text.replace(/```[\s\S]*?```/g, ' ').slice(0, 20_000);
  if (ANSWER_SAYS_NONE.test(t)) return false;
  // Sentences: a full stop that ends one (not the one in "styles.css"), a ! or ?, or a line break.
  const sentences = t.split(/(?<=[!?])\s+|\.(?!\w)\s*|\n+/);
  // A no in brackets is an aside, not the sentence's own no: "Saved changes to all five pages (no stylesheet change
  // needed)" still claims the pages were saved (N3 rerun, 16 Dec: that answer saved nothing and was not noted).
  return sentences.some(s => !SAYS_NONE.test(s.replace(/\([^()]*\)/g, ' ')) && ((DID_CHANGE.test(s) && FILE_WORD.test(s)) || BEEN_CHANGED.test(s) || OPENS_CHANGED.test(s)));
}

/** Under an answer that says it changed files when no file was saved in it (the folder given, its file tools on). */
export const NONE_SAVED_NOTE = 'The answer says it changed files, but no file was saved in this answer: nothing on disk changed. Ask it again to save the changes.';

/**
 * wantsFiles for an answer: a Continue has no message of its own, so it is asked about the last thing the person said in
 * the chat (the question the cut answer was answering). Offered the tools on every Continue, a plain chat could be given
 * the "Looking at the files" card again (walk of 17 Nov).
 */
export function filesAskFor(message: string, lines: { role: string; content: string }[], inProject = false): { want: boolean; held: boolean } {
  if (message.trim()) return filesAsk(message, inProject);
  const said = [...lines].reverse().find(l => l.role === 'user')?.content;
  return filesAsk(typeof said === 'string' ? said : '', inProject);
}

export const wantsFilesFor = (message: string, lines: { role: string; content: string }[], inProject = false): boolean => filesAskFor(message, lines, inProject).want;

/** Under an answer whose message mentioned files but was about text pasted into it (filesAsk `held`): what to type. */
export const FILES_HELD_NOTE = 'Answered here from the text in your message, without the file tools. To let it open or save files, add "use files" to your message.';

/**
 * FILES_LINE with the folder's full path in it ("in the folder this chat works in (C:\Users\you\test)"), so the model
 * knows where it is working; `own`: a chat in Default, whose folder is its own. No path: the line as it was.
 */
export function filesLine(folder = '', own = false): string {
  if (!folder) return FILES_LINE;
  return FILES_LINE.replace('in the folder this chat works in:', `in the folder this chat works in (${own ? "this chat's own folder, " : ''}${folder}):`);
}

/**
 * The turns with FILES_LINE at the end of the system turn (one is put first when there is none), and a hire's lines that
 * send code to a block for the Save button turned to save_file (src/staff.ts withFileTools). `earlier`: the line of
 * files changed earlier in this chat (earlierFilesLine), put at the end of the newest message of the person's, not in
 * the system turn: that turn stays the same from turn to turn, so a runner keeps its cached prompt.
 */
export function withFilesLine<T extends { role: string; content: string }>(turns: T[], folder = '', own = false, earlier = ''): T[] {
  const line = filesLine(folder, own);
  const i = turns.findIndex(t => t.role === 'system');
  const lined = i < 0 ? [{ role: 'system', content: line } as T, ...turns] : turns.map((t, j) => (j === i ? { ...t, content: t.content ? `${withFileTools(t.content)}\n\n${line}` : line } : t));
  if (!earlier) return lined;
  // No message of the person's in words (none, or one sent as parts with a picture): at the end of the system turn.
  const last = lined.findLastIndex(t => t.role === 'user');
  const at = last >= 0 && typeof lined[last].content === 'string' ? last : i < 0 ? 0 : i;
  return lined.map((t, j) => (j === at ? { ...t, content: `${t.content}\n\n${earlier}` } : t));
}

/** What a file call is doing, for the answer's place while it runs. */
export function fileCallWords(name: string, args: string): string {
  let path = '';
  try {
    path = String((JSON.parse(args) as { path?: unknown }).path ?? '').slice(0, 120);
  } catch {
    // the words below do without it
  }
  if (name === 'read_file') return path ? `Reading ${path}…` : 'Reading a file…';
  if (name === 'save_file') return path ? `Saving ${path}…` : 'Saving a file…';
  if (name === 'edit_file') return path ? `Changing part of ${path}…` : 'Changing part of a file…';
  return 'Looking at the files…';
}

export class FileTurn {
  /** The files saved in this answer, in order. */
  readonly saved: string[] = [];
  /** The same with their sizes, for the line under the answer ("Saved: rust-releases.md (170 bytes)"). */
  readonly savedFiles: { path: string; bytes: number }[] = [];
  /** The files this answer changed that were there before it (Undo can put them back). */
  readonly changed: string[] = [];
  /**
   * Every file tool call of this answer, in the shape of the web's (src/webtools.ts ToolUse), so the answer's `tools`
   * lists them too (found 1 Dec 2026: a save_file was missing from them, and nothing said what was saved).
   */
  readonly uses: ToolUse[] = [];
  private okNow = false;
  private dataNow = false;
  /**
   * Whether the last call gave back text from the drive (a file's contents, the folder's list) and not only the tool's
   * own words (a save's "Saved …", a fault, a no). File tools run one at a time, so this is the call just made.
   */
  get gaveData(): boolean {
    return this.dataNow;
  }
  private readonly root: string;
  /** Characters one call may give back (a long file comes in parts of this size). */
  private readonly perCall: number;
  /** Allowed for this answer (the thread already, or Allow once / for this thread now); false after a no; null: not asked yet. */
  private allowed: boolean | null;
  private asking: Promise<boolean> | null = null;
  private readonly ask?: (what: string) => Promise<Permit>;
  private readonly onThread?: () => Promise<void>;

  /** `ask`: puts the question to the person (none: nothing is touched). `onThread`: keeps Allow for this thread on the chat. */
  constructor(root: string, o: { perCall: number; allowed: boolean; ask?: (what: string) => Promise<Permit>; onThread?: () => Promise<void> }) {
    this.root = root;
    this.perCall = Math.max(500, o.perCall);
    this.allowed = o.allowed ? true : null;
    this.ask = o.ask;
    this.onThread = o.onThread;
  }

  /** Whether this call may go ahead: asked once per answer (calls made while the question is open wait for it). */
  private permitted(what: string): Promise<boolean> {
    if (this.allowed !== null) return Promise.resolve(this.allowed);
    this.asking ??= (async () => {
      const p = this.ask ? await this.ask(what).catch((): Permit => 'no') : 'no';
      if (p === 'thread' || p === 'always') await this.onThread?.();
      return (this.allowed = p !== 'no');
    })();
    return this.asking;
  }

  /** What was saved in this answer, in a line ('' when nothing was): "Saved: notes.md (170 bytes), app.js (2,301 bytes)". */
  savedLine(): string {
    return this.savedFiles.length ? `Saved: ${this.savedFiles.map(f => `${f.path} (${f.bytes.toLocaleString('en-GB')} byte${f.bytes === 1 ? '' : 's'})`).join(', ')}` : '';
  }

  async run(name: string, args: string): Promise<string> {
    this.okNow = false;
    this.dataNow = false;
    const text = await this.call(name, args);
    if (isFileTool(name)) {
      let path = '';
      try {
        const a = JSON.parse(args || '{}') as { path?: unknown; folder?: unknown };
        path = typeof a?.path === 'string' ? a.path : name === 'list_files' && typeof a?.folder === 'string' ? a.folder.trim() : '';
      } catch {
        // Arguments that are not JSON: said in `said`.
      }
      const said = this.okNow
        ? name === 'save_file' ? `${this.savedFiles.at(-1)!.bytes.toLocaleString('en-GB')} bytes saved` : name === 'edit_file' ? 'changed' : name === 'read_file' ? 'read' : 'listed'
        : text.replace(/\s+/g, ' ').slice(0, 160);
      this.uses.push(stamped({ name: name as ToolUse['name'], input: name === 'list_files' ? (path ? path.slice(0, 200) : "the chat's folder") : path.slice(0, 200), ok: this.okNow, said }));
    }
    return text;
  }

  private async call(name: string, args: string): Promise<string> {
    if (isFileTool(name) && !(await this.permitted(fileCallWords(name, args).replace(/…$/, '')))) return deniedFor(name);
    let a: Record<string, unknown>;
    try {
      a = JSON.parse(args || '{}') as Record<string, unknown>;
      if (!a || typeof a !== 'object') throw new Error('not an object');
    } catch {
      return 'The call could not be read: its arguments are not JSON.';
    }
    if (name === 'list_files') {
      const folder = typeof a.folder === 'string' ? a.folder.trim() : '';
      const { files, more, missing } = await ws.listAll(this.root, folder);
      if (missing) return `There is no folder called ${folder.slice(0, 200)} here. Call list_files without a folder to see every file.`;
      this.okNow = true;
      // The full path of the folder the files are in, first: the model knows where it is working.
      const head = `Folder: ${folder ? join(this.root, ...folder.split(/[\\/]/).filter(Boolean)) : this.root}\n`;
      if (!files.length) return `${head}(empty)`;
      this.dataNow = true;
      // Past the list's limit the count is not known: said as more files, so the model does not take the list as all.
      const past = more ? `There are more files in this folder than the ${files.length} listed here: read one by its path with read_file.` : '';
      let out = '';
      for (const [i, f] of files.entries()) {
        const line = `${f.path} (${f.bytes.toLocaleString('en-GB')} bytes)\n`;
        if (head.length + out.length + line.length > this.perCall) return `${head}${out}(and ${more ? 'over ' : ''}${files.length - i} more)`;
        out += line;
      }
      return `${head}${past ? `${out}${past}` : out.trimEnd()}`;
    }
    if (name === 'read_file') {
      const r = await ws.read(this.root, a.path);
      if ('error' in r) return r.error;
      const withheld = withheldWhy(r.path, r.text);
      if (withheld) return withheld;
      this.okNow = true;
      this.dataNow = true;
      const parts =Math.max(1, Math.ceil(r.text.length / this.perCall));
      if (parts === 1) return `${r.path}:\n${r.text}`;
      const part = Math.min(parts, Math.max(1, Math.floor(Number(a.part) || 1)));
      const more = part < parts ? ` (ask for part ${part + 1} for the rest)` : '';
      return `${r.path}, part ${part} of ${parts}${more}:\n${r.text.slice((part - 1) * this.perCall, part * this.perCall)}`;
    }
    if (name === 'save_file') {
      // TOMLIN's own files (jobs\: project rules and plans; the person's notes) are never a model's to write (audit P5).
      const owned = ws.cleanPath(a.path);
      if (owned && ownedByTomlin(owned)) return OWNED_WHY(owned);
      // The data marker lines around a file it read (src/promptscan.ts markData) never go into the file.
      if (typeof a.text === 'string') a.text = unfence(a.text);
      // One save or edit of a file at a time, each reading what the one before it wrote (FILES-S4: 24 edits at once, 1 kept).
      return inFileTurn(this.root, owned ?? String(a.path ?? ''), async () => {
      // Standing rules, checked in code (src/rules.ts): no empty or gutted save, no keys or passwords.
      const was = await ws.read(this.root, a.path);
      const refused = typeof a.text !== 'string' ? null : 'error' in was ? (was.big ? checkUnreadSave(a.text) : checkSave(null, a.text)) : checkSave(was.text, a.text);
      if (refused) return refused;
      const r = await ws.save(this.root, a.path, a.text, true, true);
      if ('error' in r) return r.error;
      this.saved.push(r.path);
      this.savedFiles.push({ path: r.path, bytes: Buffer.byteLength(String(a.text ?? '')) });
      if (!r.created) this.changed.push(r.path);
      this.okNow = true;
      return r.created ? `Saved ${r.path} (new file).` : `Saved ${r.path} (the old one is kept as ${r.path}.bak).`;
      });
    }
    if (name === 'edit_file') {
      const owned = ws.cleanPath(a.path);
      if (owned && ownedByTomlin(owned)) return OWNED_WHY(owned);
      if (typeof a.find !== 'string' || !a.find || typeof a.replace !== 'string') return 'Not changed: give the path, the exact text to find, and the text to put in its place.';
      const find = unfence(a.find);
      const put = unfence(a.replace);
      return inFileTurn(this.root, owned ?? String(a.path ?? ''), async () => {
      const was = await ws.read(this.root, a.path);
      if ('error' in was) return `Not changed: ${was.error} Use save_file for a new file.`;
      // Windows line ends in the file and plain ones in the call are the same lines.
      const crlf = was.text.includes('\r\n') && !find.includes('\r\n');
      const findAs = crlf ? find.replace(/\n/g, '\r\n') : find;
      const putAs = crlf ? put.replace(/\n/g, '\r\n') : put;
      const times = timesIn(was.text, findAs);
      if (!times) return `Not changed: the text to find is not in ${was.path} as it is now. Read the file again and copy the lines exactly.`;
      if (times > 1) return `Not changed: the text to find is in ${was.path} more than once. Give a few more lines around it, so it is found only once.`;
      const at = was.text.indexOf(findAs);
      const text = was.text.slice(0, at) + putAs + was.text.slice(at + findAs.length);
      const refused = checkSave(was.text, text);
      if (refused) return refused;
      const r = await ws.save(this.root, a.path, text, false, true);
      if ('error' in r) return r.error;
      this.saved.push(r.path);
      this.savedFiles.push({ path: r.path, bytes: Buffer.byteLength(text) });
      this.changed.push(r.path);
      this.okNow = true;
      return `Changed ${r.path}: ${find.split('\n').length} line(s) replaced by ${put.split('\n').length} (the old file is kept as ${r.path}.bak).`;
      });
    }
    return `There is no tool called "${name}". The file tools are list_files, read_file, save_file and edit_file.`;
  }
}
