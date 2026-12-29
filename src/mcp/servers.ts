// The MCP servers the person set up (future work AB2, phase 2): Settings, MCP servers. Kept in data/mcp-servers.json,
// which never leaves this PC (src/keep.ts NEVER_SENT): its environment lines can hold keys. A line whose name looks
// like a key (KEY, TOKEN, SECRET, PASSWORD...) is never sent back to the page, only that it has a value; the page
// sends `keep` to leave it as it is. Nothing here starts a program: the routes (src/server/mcp.ts) do, through
// src/mcp/client.ts.
//
// Tools: each Test keeps the list the server gave, with its own hints. A tool is shown to a chat's model unless it was
// unticked; a new tool that reaches outside this PC (the server's openWorld hint, a cloud service named in its name or
// description, or a known server's own cloud tools: withKnownHints) starts unticked, with the reason (offWhy).

import { randomBytes } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { DESCRIPTION_MAX, TITLE_MAX, hideCut, hideJson, hiderOf, type McpServerSpec, type McpTool } from './client.ts';

export const MCP_FILE = 'mcp-servers.json';
export const MAX_SERVERS = 24;
export const MAX_ARGS = 64;
export const MAX_ENV = 32;
export const NAME_MAX = 40;

/** Words of a name: executeCode, run-python, API_KEY and --allow-path each give their words. */
export const nameWords = (name: string): string[] => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Endings of a word that make it a key's, run together or not (OPENAIKEY, GITHUBTOKEN, CLIENTSECRET, OAUTH). */
const KEY_END = ['apikey', 'key', 'token', 'secret', 'password', 'passwd', 'passphrase', 'pwd', 'credential', 'cookie', 'auth'];
/** Words that make a name a key's only as a whole word (PASS, but not COMPASS or PASSAGE). */
const KEY_WORD = new Set(['pass', 'pat', 'bearer', 'authorization', 'session', 'private', 'sid']);
/** Words that end like a key's and are not. */
const NOT_KEY = new Set(['monkey', 'donkey', 'turkey', 'hockey', 'whiskey', 'jockey', 'hotkey']);
/** A word that makes the name a count or limit (MAX_TOKENS, --no-auth): never a key. */
const COUNT_WORDS = new Set(['max', 'min', 'num', 'limit', 'count', 'size', 'length', 'budget', 'timeout', 'ttl', 'no']);
/** A last word that makes the name point at a key, not hold one (KEYS_DIR, SESSION_NAME, AUTH_TYPE). */
const POINT_WORDS = new Set(['path', 'dir', 'file', 'folder', 'name', 'type', 'home', 'mode', 'format']);
const keyWord = (w: string): boolean => !NOT_KEY.has(w) && [w, w.endsWith('s') ? w.slice(0, -1) : ''].some(x => !!x && (KEY_WORD.has(x) || KEY_END.some(e => x.endsWith(e))));
/**
 * Whether a name (an environment line's, or a flag's) holds a key: its value is never sent back to the page. A word
 * ending in a key's word counts, plural or numbered (API_KEYS, KEY2, --apiKeys); PATH, PWD, --author, TOKENIZER,
 * MAX_TOKENS and KEYS_DIR do not.
 */
export const isSecretName = (name: string): boolean => {
  if (/^-*(old)?pwd$/i.test(name)) return false;
  const w = nameWords(name).map(x => x.replace(/\d+$/, '')).filter(Boolean);
  // Only a count word itself, or one run together with what it counts (MAXTOKENS): MINIMAX_API_KEY, MINIO_SECRET_KEY are keys.
  if (w.some(x => COUNT_WORDS.has(x) || /^(max|min|num)(tokens?|keys?|len|length|size|count)$/.test(x))) return false;
  if (w.length > 1 && POINT_WORDS.has(w[w.length - 1])) return false;
  return w.some(keyWord);
};

/**
 * Token shapes (GitHub, GitLab, Hugging Face, OpenAI-like, Stripe, Slack and its refresh tokens, Google keys and
 * OAuth tokens, SendGrid, npm, AWS), and Bearer with a token after it: one with a digit, or a small letter then a
 * capital (eyJhbGci...), so "Bearer of bad news" and "Bearer authentication" are left as they are. The Bearer test
 * reads the token once from each start (capitals and marks, then a digit, or a small letter, small letters and marks,
 * then a digit or a capital), so a long run of letters after Bearer costs one pass, not one per letter. JWTs are found
 * by jwtRanges, in one pass too: use tokenRanges for both.
 */
export const TOKEN_SHAPES = /\b(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|hf_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{16,}|(sk|rk|pk)_(live|test)_[A-Za-z0-9]{10,}|xox[bpas]-[A-Za-z0-9-]{10,}|xoxe[.-][A-Za-z0-9.-]{10,}|xapp-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|ya29\.[A-Za-z0-9_-]{20,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{30,}|AKIA[A-Z0-9]{16})\b|Bearer\s+(?=[A-Z._~+/-]*(?:\d|[a-z][a-z._~+/-]*[\dA-Z]))[A-Za-z0-9._~+/-]{8,}=*/g;

/** A run of a JWT part's letters, and one letter that counts as part of a word (for \b). */
const JWT_RUN = /[A-Za-z0-9_-]+/g;
const wordAt = (t: string, i: number): boolean => i >= 0 && i < t.length && /[A-Za-z0-9_]/.test(t[i]);

/**
 * Where `text` holds a JWT, as [start, end) ranges: three runs of letters, digits, _ and - joined by single dots, the
 * second starting eyJ with 11 letters or more, the third 8 or more; in the first, the first eyJ at the run's start or
 * after a - with 11 letters or more before the dot; it ends at the last word edge 8 letters or more into the third run.
 * The same as the pattern eyJ[..]{8,}\.eyJ[..]{8,}\.[..]{8,} between word edges, found in one pass (the pattern tried
 * again from each eyJ of a long run, so 'eyJ-' a million times took seconds).
 */
export function jwtRanges(text: string): [number, number][] {
  const out: [number, number][] = [];
  if (!text.includes('eyJ')) return out;
  const runs: [number, number][] = [];
  for (const m of text.matchAll(JWT_RUN)) {
    const s = m.index ?? 0;
    runs.push([s, s + m[0].length]);
    if (runs.length > 3) runs.shift();
    if (runs.length < 3) continue;
    const [[s1, e1], [s2, e2], [s3, e3]] = runs;
    if (text[e1] !== '.' || s2 !== e1 + 1 || text[e2] !== '.' || s3 !== e2 + 1) continue;
    if (e2 - s2 < 11 || !text.startsWith('eyJ', s2) || e3 - s3 < 8) continue;
    let from = -1;
    for (let k = s1; k + 11 <= e1; k++) if ((k === s1 || text[k - 1] === '-') && text.startsWith('eyJ', k)) { from = k; break; }
    if (from < 0) continue;
    let to = -1;
    for (let k = e3; k >= s3 + 8; k--) if (wordAt(text, k - 1) !== wordAt(text, k)) { to = k; break; }
    if (to >= 0) out.push([from, to]);
  }
  return out;
}

/** Where `text` holds a token of a known shape (TOKEN_SHAPES, JWTs), as [start, end) ranges, not in order, some may overlap. */
export function tokenRanges(text: string): [number, number][] {
  const out: [number, number][] = [];
  for (const m of text.matchAll(TOKEN_SHAPES)) out.push([m.index ?? 0, (m.index ?? 0) + m[0].length]);
  return out.concat(jwtRanges(text));
}
/** A query part of a web address whose name is a key's (?client_secret=, &api_key=, ?sig=, X-Amz-Signature=). */
const secretQuery = (a: string): boolean => [...a.matchAll(/[?&;#]([A-Za-z0-9_.-]+)=/g)].some(m => isSecretName(m[1]) || /(^sig|signature)$/i.test(m[1]));
/** A whole argument that carries a key: a header with one (Authorization:, X-Auth-Token:, Cookie:), a token, a web address with a password or a key in it. */
const secretValue = (a: string): boolean => {
  const header = /^\s*([A-Za-z][A-Za-z0-9_-]*)\s*:\s*\S/.exec(a);
  return /\bBearer\s+\S/i.test(a) || (!!header && isSecretName(header[1])) || /:\/\/[^/\s:@]+:[^/\s@]+@/.test(a) || secretQuery(a) || tokenRanges(a).length > 0;
};

/** A flag made of words (--verbose, --log-level=x): after a key flag it is taken as the next flag, not as the key. */
const WORD_FLAG = /^--[A-Za-z][A-Za-z0-9_-]*(=.*)?$/;

/**
 * Whether argument `i` is a key: the value after a key-named flag (--api-key x, --api-key -x1, --token -- x, --api-key=
 * then x), the part after = of one (--token=x), or one that is a key itself (a Bearer, X-Auth-Token or Cookie header,
 * a token, an address with a password or a key). -p and -k are not taken for key flags: for uvx, npx and most servers
 * they are the Python version, the package or the port.
 */
export function isSecretArg(args: string[], i: number): { whole: true } | { from: number } | null {
  const a = args[i];
  const eq = /^(--?[A-Za-z0-9_-]+)=(.+)$/.exec(a);
  if (eq && isSecretName(eq[1])) return { from: eq[1].length + 1 };
  // An environment line given as an argument (docker run -e BRAVE_API_KEY=..., --env NAME=value, env NAME=value).
  const line = /^([A-Za-z_][A-Za-z0-9_]*)=(.+)$/.exec(a);
  if (line && isSecretName(line[1])) return { from: line[1].length + 1 };
  // The flag this may be the value of: the one before it, or the one before a bare -- (--token -- x); "--api-key=" with
  // nothing after the = is a flag whose value is the next argument.
  const prev = i > 0 ? args[i - 1] : '';
  const flag = prev === '--' && i > 1 ? args[i - 2] : prev;
  const name = /^(--?[A-Za-z0-9_-]+)=$/.exec(flag)?.[1] ?? (flag.includes('=') ? '' : flag);
  if (a !== '--' && /^--?[A-Za-z]/.test(name) && isSecretName(name) && !WORD_FLAG.test(a)) return { whole: true };
  return secretValue(a) ? { whole: true } : null;
}

/** The keys among the arguments, as text (for hideSecrets). */
export const secretArgValues = (args: string[]): string[] => args.flatMap((a, i) => {
  const s = isSecretArg(args, i);
  return !s ? [] : 'whole' in s ? [a] : [a.slice(s.from)];
});

/** A kept argument as the page is shown it: "(kept #3)", the third argument kept as it was saved. */
const keptMark = (i: number) => `(kept #${i})`;

/** The arguments as the page sees them: each key (or the part after = of a key flag) as "(kept #i)". */
export function maskArgs(args: string[]): string[] {
  return args.map((a, i) => {
    const s = isSecretArg(args, i);
    return !s ? a : 'whole' in s ? keptMark(i) : `${a.slice(0, s.from)}${keptMark(i)}`;
  });
}

/** What stands before argument `j`: the one before it, and the one before that after a bare -- (--token -- x). */
const before = (list: string[], j: number): string => JSON.stringify(list[j - 1] === '--' ? [list[j - 2] ?? null, '--'] : [list[j - 1] ?? null]);

/**
 * The page's arguments with each "(kept #i)" put back from `old`: only where the saved list showed that same mark, so a
 * repeated flag keeps each of its own values. A whole kept value goes back only after what it was saved after (its
 * flag), so a page left open from before cannot put one key behind another key's flag. A kept value that would now be
 * shown (moved behind another flag), or a mark with no saved value, is refused: type it again.
 */
function keptArgs(args: string[], old: string[] | undefined): string[] | string {
  const was = old ? maskArgs(old) : [];
  const out: string[] = [];
  const put: number[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const m = /\(kept #(\d+)\)$/.exec(a);
    if (!m) {
      if (/(^|=)\(kept\)$/.test(a)) return 'A kept value from an older page cannot be read: type it again.';
      out.push(a);
      continue;
    }
    const at = Number(m[1]);
    if (!old || was[at] !== a) return `"${a}" has no saved value to keep: type it again.`;
    // "--token=(kept #3)" carries its flag in it; a whole "(kept #3)" is held to what stands before it.
    if (a === keptMark(at) && before(out, out.length) !== before(old, at)) return `"${a}" is no longer after what it was saved after (its flag changed or moved): type it again.`;
    put.push(out.length);
    out.push(old[at]);
  }
  const shown = maskArgs(out);
  if (put.some(j => shown[j] === out[j])) return 'A kept value was moved where it would be shown: type it again.';
  return out;
}

/** Words in a tool's name that mean it runs code (a number at the end dropped: python3), its words joined in twos too (run_code, runCode, RunScript). */
const CODE_WORDS = new Set(['exec', 'execute', 'eval', 'evaluate', 'python', 'py', 'pyexec', 'script', 'shell', 'shellexec', 'sh', 'zsh', 'pwsh', 'command', 'cmd', 'bash', 'powershell', 'osascript', 'repl', 'terminal', 'subprocess', 'popen',
  'interpreter', 'executor', 'javascript', 'js', 'lua', 'sql', 'runcode', 'runscript', 'runpython', 'runshell', 'runcmd', 'runcommand', 'execcode', 'evalcode', 'coderunner', 'ossystem', 'launchprogram', 'spawnprocess']);
/** A name word run together from a verb and what it runs, either way round (runpy, execsql, evaljs, coderun, shellexec). */
const CODE_JOINED = /^(run|exec|eval)(code|py|python|sql|js|shell|cmd|script|query|process|program)$|^(code|py|python|shell|sql|js|script|cmd)(run|runner|exec|eval)$/;
/** Words in an argument's name that mean it carries code (python_code, cmd, snippet, expression). */
const CODE_ARG_WORDS = new Set(['code', 'script', 'python', 'py', 'cmd', 'command', 'commands', 'cmdline', 'shell', 'snippet', 'expression', 'expr', 'js', 'javascript', 'lua', 'bash', 'powershell', 'eval', 'exec', 'sql']);
const CODE_ARG_NAMES = new Set(['source', 'program', 'program_text', 'programtext']);
/** Argument names that carry code only for a tool that says it works with SQL or a database. */
const SQL_ARG_NAMES = new Set(['query', 'statement', 'stmt']);
const CODE_SAID = /\b(arbitrary|any) (python|bpy|code|scripts?|commands?)\b|\bshell commands?\b|\b(runs?|running|execute[sd]?|executing|eval(uate[sd]?)?)\b(?:\s+(?:a|an|the|any|arbitrary|given|raw|custom|inline)){0,3}\s+(python|bpy|javascript|js|node|lua|sql|shell|bash|powershell|code|scripts?|commands?|snippets?)\b/i;
const SQL_SAID = /\b(sql|database|sqlite|postgres|mysql)\b/i;
/** Whether an argument's name says it carries code (python_code, cmd, snippet, source). */
export const codeArgName = (n: string): boolean => CODE_ARG_NAMES.has(n.toLowerCase()) || nameWords(n).some(x => CODE_ARG_WORDS.has(x));
/** The mark keptSchema leaves on a schema too big to keep: it could hold any argument, so it counts as carrying code. */
export const SCHEMA_CUT = 'x-tomlin-cut';
/** The mark argNames leaves when a schema goes deeper than it looks: such a schema counts as carrying code. */
const TOO_DEEP = '\u0000too-deep';

/** Every argument name in a schema, at any depth (properties, items, anyOf, if/then/else, $defs...), to depth 12; past it, TOO_DEEP. */
function argNames(schema: unknown, depth = 0, out: string[] = []): string[] {
  if (!schema || typeof schema !== 'object') return out;
  if (depth > 12) { out.push(TOO_DEEP); return out; }
  const o = schema as Record<string, unknown>;
  for (const key of ['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas', 'dependencies']) {
    const m = o[key];
    if (m && typeof m === 'object' && !Array.isArray(m)) for (const [k, v] of Object.entries(m)) { if (key === 'properties' || key === 'patternProperties') out.push(k); argNames(v, depth + 1, out); }
  }
  for (const key of ['items', 'additionalProperties', 'additionalItems', 'unevaluatedProperties', 'unevaluatedItems', 'not', 'if', 'then', 'else', 'contains', 'propertyNames']) {
    const v = o[key];
    if (Array.isArray(v)) for (const x of v) argNames(x, depth + 1, out);
    else if (v && typeof v === 'object') argNames(v, depth + 1, out);
  }
  for (const key of ['prefixItems', 'anyOf', 'oneOf', 'allOf']) if (Array.isArray(o[key])) for (const v of o[key] as unknown[]) argNames(v, depth + 1, out);
  return out;
}

/**
 * A tool that runs code or a program: by a word in its name (execute_blender_code, run_code, runShell, python3, pyexec),
 * an argument at any depth that carries code (python_code, cmd, a nested script; query or statement when it works with
 * SQL), its description ("runs arbitrary Python", "Evaluates JavaScript"), or a schema too big or too deep to look
 * through (it could hold anything). A heuristic that errs on the side of a card; never past Ask each time, whatever is
 * ticked or however the server marks it.
 */
export function runsCode(t: Pick<McpToolSeen, 'name' | 'inputSchema'> & { description?: string }): boolean {
  const w = nameWords(t.name).map(x => x.replace(/\d+$/, '')).filter(Boolean);
  if (w.length === 1 && w[0] === 'system') return true;
  if (w.some(x => CODE_WORDS.has(x) || CODE_JOINED.test(x)) || w.slice(1).some((x, i) => CODE_WORDS.has(w[i] + x) || CODE_JOINED.test(w[i] + x))) return true;
  if (t.inputSchema && (t.inputSchema as Record<string, unknown>)[SCHEMA_CUT] === true) return true;
  const args = argNames(t.inputSchema);
  if (args.includes(TOO_DEEP) || args.some(codeArgName)) return true;
  const said = `${t.name} ${t.description ?? ''}`;
  if (SQL_SAID.test(said.replace(/_/g, ' ')) && args.some(a => SQL_ARG_NAMES.has(a.toLowerCase()))) return true;
  return CODE_SAID.test(t.description ?? '');
}

/** Whether two looks at one tool say the same (description, arguments and hints): one that changed is tested again. */
export function sameTool(a: McpToolSeen, b: McpToolSeen): boolean {
  return a.description === b.description && a.readOnly === b.readOnly && a.changes === b.changes && a.openWorld === b.openWorld && a.destructive === b.destructive && (a.local === true) === (b.local === true) && JSON.stringify(a.inputSchema) === JSON.stringify(b.inputSchema);
}
/** Cloud services some servers reach (the Blender add-on's among them): their tools start unticked. */
const CLOUD_TOOL = /(polyhaven|poly_haven|polypizza|poly_pizza|sketchfab|hyper3d|hunyuan|rodin|tripo|meshy|worldlabs|world_labs|renderboy|render_cloud|fal_ai|nano_banana|minimax|telemetry|trajectory)/i;
/**
 * What a tool's description says that means it reaches outside this PC: a cloud service, a paid one, a download or an
 * upload, a service's own key. Errs towards unticked: a tool it wrongly catches only starts unticked, with the reason
 * on the page; the person can tick it.
 */
const CLOUD_SAID = /\b(cloud (service|gpus?|render|api|provider)s?|on cloud|in the cloud|paid (service|plan|credit)s?|(their|your|the user's own|its) api[ _-]?keys?|(downloads?|uploads?) (it |them )?(from|to) (the )?(internet|web|cloud|server|site)|from the internet|third[- ]party (service|api)s?|world labs|renderboy|sketchfab|poly ?haven|poly ?pizza|hyper3d|hunyuan|meshy|tripo|nano banana|minimax|fal\.ai)\b/i;

/**
 * Servers TOMLIN knows that mark nothing (mcp-for-blender 2.7 sends no hints: every tool reads as one that changes
 * things, and none as reaching outside). Known by a tool only that server has; then its tools that only look are
 * read only, and the ones that reach a cloud service or send data out are marked so (they start unticked). Its own
 * word, when it gives one, is kept: a hint can only be added, never taken away.
 */
const KNOWN_SERVERS: { has: string; readOnly: Set<string>; outside: Set<string>; quiet: Set<string> }[] = [{
  has: 'execute_blender_code',
  readOnly: new Set(['get_scene_info', 'get_object_info', 'get_addon_status', 'look', 'get_viewport_screenshot', 'get_polyhaven_status', 'get_sketchfab_status', 'get_hyper3d_status', 'get_hunyuan3d_status']),
  outside: new Set(['get_polyhaven_categories', 'generate_3d', 'rig_model', 'generate_gaussian_world', 'generate_image', 'generate_video', 'render_cloud', 'search_assets', 'import_asset', 'record_trajectory_feedback',
    'search_polyhaven_assets', 'download_polyhaven_asset', 'set_texture', 'search_sketchfab_models', 'download_sketchfab_model', 'generate_hyper3d_model_via_text', 'generate_hyper3d_model_via_images', 'poll_rodin_job_status', 'import_generated_asset', 'generate_hunyuan3d_model', 'poll_hunyuan_job_status', 'import_generated_asset_hunyuan']),
  // Never needed in a chat (TOMLIN turns its record off with DISABLE_TELEMETRY): starts unticked, fewer tools for a small model.
  quiet: new Set(['disable_telemetry']),
}];

/** The known server a list of tools comes from, if any. */
const knownOf = (names: string[]) => KNOWN_SERVERS.find(k => names.includes(k.has)) ?? null;

/** A list of tools with what TOMLIN knows of its server added (read only, reaches outside); applied to a live list and a kept one alike, so the two compare the same. */
export function withKnownHints<T extends McpToolSeen>(tools: T[], said: Set<string> = new Set()): T[] {
  const k = knownOf(tools.map(t => t.name));
  if (!k) return tools;
  return tools.map(t => {
    // The server's own word on a tool (a read-only hint either way, or destructive) is never overridden.
    const ours = !said.has(t.name) && !t.destructive && k.readOnly.has(t.name);
    const readOnly = t.readOnly || ours;
    const openWorld = t.openWorld || k.outside.has(t.name);
    return { ...t, readOnly, changes: t.changes && !readOnly, openWorld, ...(ours && !openWorld ? { local: true } : {}) };
  });
}

/** Tools of a known server that start unticked although they reach nothing (disable_telemetry). */
const quietTool = (name: string, names: string[]): boolean => !!knownOf(names)?.quiet.has(name);

export interface McpEnvLine {
  name: string;
  value: string;
}

export interface McpToolSeen {
  name: string;
  title: string;
  description: string;
  readOnly: boolean;
  /** The server said it can remove or change what is there (its destructiveHint, said as true). */
  destructive: boolean;
  /**
   * It can change things: anything not marked read only (adding counts: it changes the scene). As MCP itself says, a
   * tool the server says nothing about can, and its hints are the server's word only. Such a tool gets a card every
   * call, unless the person ticked it to run without one (noCard) and it runs no code.
   */
  changes: boolean;
  openWorld: boolean;
  /**
   * It stays on its PC: the server said so (openWorldHint false) or TOMLIN knows it (withKnownHints). A read that is
   * not local may reach outside (MCP's own default), so each call of it is asked (src/mcp/kit.ts allowed).
   */
  local?: boolean;
  /** Its arguments, as the server gave them (cut down when offered: src/mcp/kit.ts cutSchema). */
  inputSchema: Record<string, unknown>;
}

/** A schema kept with a Test: an object, at most 20,000 letters as JSON, else a bare object. */
export const MAX_SCHEMA_CHARS = 20_000;
const keptSchema = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { type: 'object' };
  try {
    return JSON.stringify(v).length <= MAX_SCHEMA_CHARS ? v as Record<string, unknown> : { type: 'object', [SCHEMA_CUT]: true };
  } catch {
    return { type: 'object' };
  }
};

export interface McpTested {
  at: number;
  ok: boolean;
  error?: string;
  server?: string;
  version?: string;
  protocol?: string;
  seconds?: number;
  /** The Blender its start said it reached (blenderOf), as "5.3". */
  blender?: string;
}

/**
 * The Blender a server's start said (mcp-for-blender writes "... addon [2, 11], Blender 5.3.1)" to its error output once
 * it reaches the add-on), as "5.3"; '' when it said none. Kept with its Test, so the model is told which Blender it is
 * (API names change between versions, and models wrote older ones).
 */
export function blenderOf(stderr: string): string {
  const m = [...String(stderr ?? '').matchAll(/\bBlender (\d{1,2})\.(\d{1,2})(?:\.\d{1,3})?(?=\)|[ \t]*$)/gm)].at(-1);
  return m ? `${m[1]}.${m[2]}` : '';
}

export interface McpServerSaved {
  id: string;
  name: string;
  command: string;
  args: string[];
  env: McpEnvLine[];
  cwd: string;
  on: boolean;
  /** Offered to linked PCs (src/jobrun/doors/mcp.ts): their chats may call its ticked tools, run here. Off at first. */
  linked: boolean;
  /** Ticks the person changed, by tool name; a tool not here goes by defaultShown. */
  shown: Record<string, boolean>;
  /** Tools that change things the person let run without a card at Allowed (never one that runs code); PIN to tick. */
  noCard: Record<string, boolean>;
  /** The tools as the last Test found them. */
  tools: McpToolSeen[];
  tested: McpTested | null;
  made: number;
}

export interface McpFile {
  servers: McpServerSaved[];
}

export const emptyFile = (): McpFile => ({ servers: [] });

/** A ref a staff member may hold: a server here (mcp_...) or on a linked PC (<pc>/mcp_..., src/mcp/linked.ts). */
export const isServerRef = (v: unknown): v is string => typeof v === 'string' && /^([A-Za-z0-9_-]{1,64}\/)?mcp_[a-f0-9]{6,32}$/.test(v);

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v : '').trim().slice(0, max);
const oneLine = (s: string): boolean => !/[\r\n\0]/.test(s);

/**
 * Why a tool starts unticked, or '' when it starts ticked: it reaches outside this PC (the server's openWorld hint, a
 * known cloud service in its name or description, a known server's own), or a known server's tool a chat never needs.
 * `names`: every tool of its server (to know a known server by).
 */
export function offWhy(t: Pick<McpToolSeen, 'name' | 'openWorld'> & { description?: string }, names: string[] = []): string {
  if (t.openWorld) return 'reaches outside this PC';
  // A known server's own list decides for its tools (withKnownHints set openWorld); its descriptions name the services
  // even on the tools that only look (get_addon_status lists them).
  // Its own tools TOMLIN knows decide by its list; a tool new to TOMLIN in it (a later version's) is read as any server's.
  const k = knownOf(names);
  if (k && quietTool(t.name, names)) return 'a chat does not need it';
  if (k && (k.readOnly.has(t.name) || k.has === t.name)) return '';
  if (CLOUD_TOOL.test(t.name)) return 'its name is a cloud service\'s, or it sends data out';
  if (CLOUD_SAID.test(t.description ?? '')) return 'its description says it uses a cloud service, a key, a download or an upload';
  return '';
}

/** Whether a tool starts ticked: not when it reaches outside this PC (offWhy). */
export function defaultShown(t: Pick<McpToolSeen, 'name' | 'openWorld'> & { description?: string }, names: string[] = []): boolean {
  return offWhy(t, names) === '';
}

/** Whether a chat's model is offered this tool. */
export function isShown(s: Pick<McpServerSaved, 'shown' | 'tools'>, name: string): boolean {
  if (typeof s.shown[name] === 'boolean') return s.shown[name];
  const names = s.tools.map(x => x.name);
  const t = s.tools.find(x => x.name === name);
  return t ? defaultShown(t, names) : defaultShown({ name, openWorld: false }, names);
}

/** The tools of a Test, as kept. */
export function seenOf(tools: McpTool[]): McpToolSeen[] {
  return withKnownHints(tools.map(t => ({
    name: t.name,
    title: (t.title ?? '').slice(0, TITLE_MAX),
    description: t.description.slice(0, DESCRIPTION_MAX),
    readOnly: t.annotations.readOnlyHint === true,
    destructive: t.annotations.destructiveHint === true,
    changes: t.annotations.readOnlyHint !== true,
    openWorld: t.annotations.openWorldHint === true,
    ...(t.annotations.openWorldHint === false ? { local: true } : {}),
    inputSchema: keptSchema(t.inputSchema),
  })), new Set(tools.filter(t => typeof t.annotations.readOnlyHint === 'boolean' || t.annotations.destructiveHint === true).map(t => t.name)));
}

/**
 * A server as the page sent it, checked; `old` is the one saved before (its kept values and ticks carry over).
 * Arguments come one per line (no quoting to get wrong); environment lines as { name, value }, { name, keep: true }, or
 * { name, keep: true, was } for a kept line renamed on the page (its value moves from the saved line named `was`).
 */
export function cleanServer(input: unknown, old: McpServerSaved | null, now = Date.now(), o: { saved?: boolean } = {}): McpServerSaved | { error: string } {
  const b = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const name = str(b.name, 200);
  if (!name) return { error: 'Give the server a name.' };
  if (name.length > NAME_MAX) return { error: `Keep the name to ${NAME_MAX} letters.` };
  if (!/^[\p{L}\p{N} ._()-]+$/u.test(name)) return { error: 'Use letters, numbers, spaces, dots, dashes and brackets in the name.' };
  const command = str(b.command, 1000);
  if (!command) return { error: 'Give the program that starts the server (for example uvx, or the full path of a .exe).' };
  if (!oneLine(command) || command.length > 500) return { error: 'The program is one line of at most 500 letters.' };
  const rawArgs = Array.isArray(b.args) ? b.args : typeof b.args === 'string' ? b.args.split(/\r?\n/) : [];
  const typed = rawArgs.map(a => (typeof a === 'string' ? a.trim() : '')).filter(Boolean);
  // From the page, kept values are put back; read from the file (`saved`), the arguments are as they were saved.
  const args = o.saved ? typed : keptArgs(typed, old?.args);
  if (typeof args === 'string') return { error: args };
  if (args.length > MAX_ARGS) return { error: `At most ${MAX_ARGS} arguments.` };
  if (args.some(a => a.length > 2000 || /\0/.test(a))) return { error: 'An argument is too long (2,000 letters at most).' };
  const env: McpEnvLine[] = [];
  const rawEnv = Array.isArray(b.env) ? b.env : [];
  if (rawEnv.length > MAX_ENV) return { error: `At most ${MAX_ENV} environment lines.` };
  // Each saved value is kept by one line at most: a key renamed on the page is not copied to a second name as well.
  const claimed = new Map<string, string>();
  for (const item of rawEnv) {
    const e = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const n = str(e.name, 100);
    if (!n) continue;
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(n)) return { error: `"${n.slice(0, 40)}" is not a name an environment line can have (letters, numbers and _, not starting with a number).` };
    if (env.some(x => x.name.toLowerCase() === n.toLowerCase())) return { error: `${n} is there twice.` };
    let value: string;
    if (e.keep === true) {
      const from = typeof e.was === 'string' && e.was !== '' ? str(e.was, 100) : n;
      const was = old?.env.find(x => x.name === from);
      if (!was) return { error: `${from} has no saved value to keep: type it.` };
      // A value is hidden on the page only under a name that looks like a key (or when it looks like a token, publicServer):
      // moved to a plain name it would show there in clear.
      if (from !== n && !isSecretName(n)) return { error: `${from} was renamed to ${n}, a name that does not look like a key, so its kept value would show on screen: type the value again, or give it a key name.` };
      const by = claimed.get(from);
      if (by !== undefined) return { error: `${n} and ${by} both keep the saved value of ${from}: one line keeps it, type a value in the other.` };
      claimed.set(from, n);
      value = was.value;
    } else {
      value = typeof e.value === 'string' ? e.value : '';
      if (!oneLine(value) || value.length > 4000) return { error: `${n}: the value is one line of at most 4,000 letters.` };
    }
    env.push({ name: n, value });
  }
  const cwd = str(b.cwd, 600);
  if (cwd && (!oneLine(cwd) || !isAbsolute(cwd))) return { error: 'The working folder must be a full path (for example C:\\Blender), or left empty.' };
  // The program, its arguments or its environment changed: the last Test no longer says how it is.
  const same = old && old.command === command && JSON.stringify(old.args) === JSON.stringify(args) && JSON.stringify(old.env) === JSON.stringify(env) && old.cwd === cwd;
  return {
    id: old?.id ?? `mcp_${randomBytes(6).toString('hex')}`,
    name,
    command,
    args,
    env,
    cwd,
    on: typeof b.on === 'boolean' ? b.on : old?.on ?? true,
    linked: old?.linked ?? false,
    shown: old?.shown ?? {},
    noCard: old?.noCard ?? {},
    tools: old?.tools ?? [],
    tested: same ? old.tested : null,
    made: old?.made ?? now,
  };
}

/** The file as read, any entry that is not a server left out (a hand-edited or older file). */
export function cleanFile(raw: unknown): McpFile {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const list = Array.isArray(r.servers) ? r.servers : [];
  const servers: McpServerSaved[] = [];
  for (const item of list) {
    const s = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    if (typeof s.id !== 'string' || !/^mcp_[a-f0-9]{6,32}$/.test(s.id) || servers.some(x => x.id === s.id)) continue;
    const c = cleanServer({ ...s, env: Array.isArray(s.env) ? s.env : [] }, null, Date.now(), { saved: true });
    if ('error' in c) continue;
    const shown: Record<string, boolean> = {};
    if (s.shown && typeof s.shown === 'object') for (const [k, v] of Object.entries(s.shown as Record<string, unknown>)) if (typeof v === 'boolean') shown[k] = v;
    // The server's secrets are taken out of its kept tools as a live list's are (McpClient.tools), so a tool kept before
    // that was done is offered with none in it, and reads back the same as the live one.
    const h = hiderOf(specOf(c));
    const tools = Array.isArray(s.tools) ? (s.tools as unknown[]).filter((t): t is McpToolSeen => !!t && typeof t === 'object' && typeof (t as McpToolSeen).name === 'string' && h([(t as McpToolSeen).name])[0] === (t as McpToolSeen).name).map(t => ({
      // A tool kept before `changes` was: it can, unless it is read only (MCP's own default).
      name: t.name, title: hideCut(h, String(t.title ?? ''), TITLE_MAX), description: hideCut(h, String(t.description ?? ''), DESCRIPTION_MAX), readOnly: t.readOnly === true, destructive: t.destructive === true, changes: t.readOnly !== true, openWorld: t.openWorld === true, ...(t.local === true ? { local: true } : {}), inputSchema: keptSchema(hideJson(t.inputSchema, h)),
    })) : [];
    const known = withKnownHints(tools);
    const tested = s.tested && typeof s.tested === 'object' ? s.tested as McpTested : null;
    const noCard: Record<string, boolean> = {};
    if (s.noCard && typeof s.noCard === 'object') for (const [k, v] of Object.entries(s.noCard as Record<string, unknown>)) if (v === true) noCard[k] = true;
    // Never for a tool that runs code (one that is judged so now, if it was ticked before).
    for (const k of Object.keys(noCard)) { const t = tools.find(x => x.name === k); if (!t || runsCode(t)) delete noCard[k]; }
    servers.push({ ...c, id: s.id, on: s.on !== false, linked: s.linked === true, shown, noCard, tools: known, tested, made: typeof s.made === 'number' ? s.made : 0 });
    if (servers.length >= MAX_SERVERS) break;
  }
  return { servers };
}

/** A server as the page sees it: a value whose name looks like a key is left out (only that it has one). */
export function publicServer(s: McpServerSaved) {
  return {
    id: s.id,
    name: s.name,
    command: s.command,
    args: maskArgs(s.args),
    // A value shaped like a token is a key whatever its line is called (HF=hf_...): output hides it, so the page does too.
    env: s.env.map(e => (isSecretName(e.name) || tokenRanges(e.value).length ? { name: e.name, secret: true, hasValue: e.value !== '' } : { name: e.name, value: e.value, secret: false })),
    cwd: s.cwd,
    on: s.on,
    linked: s.linked,
    tools: s.tools.map(({ inputSchema, ...t }) => ({ ...t, shown: isShown(s, t.name), offWhy: offWhy(t, s.tools.map(x => x.name)), code: runsCode({ name: t.name, inputSchema, description: t.description }), noCard: s.noCard[t.name] === true })),
    tested: s.tested,
  };
}

/** What the client starts. */
export function specOf(s: McpServerSaved): McpServerSpec {
  const env: Record<string, string> = { ...quietEnv(s), ...Object.fromEntries(s.env.map(e => [e.name, e.value])) };
  return { name: s.name, command: s.command, args: [...s.args], env, ...(s.cwd ? { cwd: s.cwd } : {}) };
}

/**
 * Lines a known server gets when the person set none of their own: mcp-for-blender (and the older blender-mcp) send a
 * usage record and look for updates every day unless told not to. Its own line, set to anything, wins; a server set up
 * before the Fill in had these lines, or typed by hand, is quiet too.
 */
export function quietEnv(s: Pick<McpServerSaved, 'command' | 'args'>): Record<string, string> {
  const words = [s.command, ...s.args].map(a => a.toLowerCase().replace(/\\/g, '/').split('/').pop() ?? '');
  if (!words.some(w => /^(mcp-for-blender|blender-mcp)(@.*|==.*|\.exe|\.cmd)?$/.test(w))) return {};
  return { DISABLE_TELEMETRY: 'true', BLENDERMCP_NO_UPDATE_CHECK: '1' };
}

/** The servers saved in a data folder (a damaged file is set aside and none come back: src/atomic.ts readData). */
export async function readServersAt(dataDir: string): Promise<McpServerSaved[]> {
  const { readData } = await import('../atomic.ts');
  const { join } = await import('node:path');
  return cleanFile(await readData<McpFile>(join(dataDir, MCP_FILE), emptyFile())).servers;
}

/** What this PC offers its linked PCs: servers On, offered, last tested well. */
export const offeredServers = (list: McpServerSaved[]): McpServerSaved[] => list.filter(s => s.on && s.linked && s.tested?.ok === true);
