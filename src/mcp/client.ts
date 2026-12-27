// The MCP client core (future work AB2, phase 1): TOMLIN talks to one MCP server the person installed, over stdio.
// JSON-RPC 2.0, one message per line. Only tools: initialize (protocol version agreed), tools/list with paging,
// tools/call, ping both ways, notifications/tools/list_changed, and cancel on stop or time limit. Prompts, resources,
// sampling, roots and elicitation are not offered: a server that asks for them is told the method is not there.
//
// The server is started with no shell (as run_command), with an environment that holds no key, token or password
// of TOMLIN's own (only the lines the person wrote for that server are added), a start time limit, a call time limit
// and caps on what it may send back. Stopping a client ends the server's whole process tree (taskkill /T on Windows,
// the process group elsewhere); every client still running is stopped as TOMLIN exits.
//
// Results: text parts as text, picture parts as bytes (savePictures writes them into a folder), other parts named and
// left out. What a server sends is outside text: phase 3 marks it so before a model sees it.

import { spawn, type ChildProcess } from 'node:child_process';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join } from 'node:path';
import { testEnv } from '../checks.ts';
import { onExit } from '../exithook.ts';
import { killTree } from '../proc.ts';
import { MAX_RESULT_CHARS } from '../jobrun/tooltalk.ts';
import { isSecretName, secretArgValues, tokenRanges } from './servers.ts';

/** The protocol versions this client speaks, newest first. It asks for the first; the server may answer with another. */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const;

export const START_TIMEOUT_MS = 60_000;
export const CALL_TIMEOUT_MS = 120_000;
/**
 * The longest one tools/call may wait, however often the server says it is still working: each progress notice for the
 * call starts its CALL_TIMEOUT_MS again, never past this (a render or a long export that reports progress; T14).
 */
export const CALL_CEILING_MS = 15 * 60_000;
/** One line from the server (a picture comes as base64 in one line). Past this the server is stopped. */
export const MAX_LINE_CHARS = 24 * 1024 * 1024;
/** Pictures in one result, decoded. */
export const MAX_PICTURE_BYTES = 12 * 1024 * 1024;
export const MAX_TOOLS = 500;
const MAX_PAGES = 50;
/** A tool's title and description, at most (as a Test keeps them: src/mcp/servers.ts seenOf). */
export const TITLE_MAX = 200;
export const DESCRIPTION_MAX = 2000;
/** Parts of a result looked at, and parts left out that are named one by one (the rest are counted). */
export const MAX_PARTS = 200;
const MAX_NOTES = 20;
const STDERR_KEEP = 4000;
const CLOSE_GRACE_MS = 1500;

/** One server as the person set it up (Settings, MCP servers, in phase 2). */
export interface McpServerSpec {
  name: string;
  /** The program: a full path, or a name found on PATH. */
  command: string;
  args?: string[];
  /** The person's own lines for this server (keys allowed: they are for it). */
  env?: Record<string, string>;
  cwd?: string;
}

export interface McpToolHints {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpTool {
  name: string;
  title?: string;
  description: string;
  inputSchema: Record<string, unknown>;
  /** The server's own hints. They are the server's word, not a promise. */
  annotations: McpToolHints;
}

export type McpPart =
  | { kind: 'text'; text: string }
  | { kind: 'picture'; mimeType: string; data: Buffer }
  | { kind: 'left-out'; note: string };

export interface McpCallResult {
  parts: McpPart[];
  /** The tool said it failed (a tool error, not a protocol error). */
  isError: boolean;
  /** Text was cut to fit the cap. */
  cut: boolean;
}

export interface McpServerInfo {
  protocolVersion: string;
  name: string;
  version: string;
  instructions: string;
  hasTools: boolean;
}

/** A protocol error the server sent back, or one of the client's own (code 0: not from the server). */
export class McpError extends Error {
  code: number;
  constructor(message: string, code = 0) {
    super(message);
    this.name = 'McpError';
    this.code = code;
  }
}

export interface StartOptions {
  startTimeoutMs?: number;
  callTimeoutMs?: number;
  /** The most a call may run while its progress notices keep it going (CALL_CEILING_MS by default; the tests give less). */
  callCeilingMs?: number;
  maxResultChars?: number;
  /** The environment the server's own is taken from (this process's by default; the tests pass their own). */
  baseEnv?: NodeJS.ProcessEnv;
  /** Told when the server's tool list changes. */
  onToolsChanged?: () => void;
  /** Told once when the server stops by itself (not by close()). */
  onGone?: (why: string) => void;
  /** Ends a start still waiting for the server's answer to initialize: the server is stopped then, not at the start limit. */
  signal?: AbortSignal;
}

export interface CallOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout | null;
  method: string;
  /** A progress notice for this request came: its time limit starts again (tools/call only, up to its ceiling). */
  progress?: () => void;
}

// ---- starting the program ----

/** The environment the server gets: the safe part of TOMLIN's (no key, token or password) and the person's lines. */
export function serverEnv(spec: McpServerSpec, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = testEnv(base);
  // uv and the XDG folders tell uvx where its cache and tools are.
  for (const [k, v] of Object.entries(base)) if (v !== undefined && /^(UV_[A-Z_]+|XDG_[A-Z_]+)$/i.test(k) && !/(TOKEN|SECRET|PASSW|KEY|AUTH|CREDENTIAL)/i.test(k)) out[k] = v;
  for (const k of Object.keys(out)) if (/^NODE_(OPTIONS|TEST_CONTEXT|CHANNEL_FD|UNIQUE_ID)$/i.test(k)) delete out[k];
  for (const [k, v] of Object.entries(spec.env ?? {})) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || typeof v !== 'string') continue;
    // Windows names are one name whatever their case (Path and PATH): the person's line takes the inherited one's place,
    // never sits beside it (which of two the server would see is not known).
    if (process.platform === 'win32') for (const had of Object.keys(out)) if (had.toLowerCase() === k.toLowerCase()) delete out[had];
    out[k] = v;
  }
  return out;
}

/** Values never taken for a key, whatever their line is called: on and off words, and the like. */
const PLAIN_VALUE = /^(true|false|yes|no|on|off|null|none|nil|auto|default|enabled?|disabled?|local|localhost|dev|test|prod|debug|info|warn|error|always|never|hidden)$/i;
/** A key-named line's value (or a key argument) worth hiding: 4 letters or more, not a plain word, not a number shorter than 12 digits (a port, a count). */
const keyValue = (v: string): boolean => v.trim().length >= 4 && !PLAIN_VALUE.test(v.trim()) && !(/^[+-]?[\d.]+$/.test(v.trim()) && v.replace(/\D/g, '').length < 12);
/**
 * Another line's value that looks like a token: 20 letters or more of a token's alphabet (no dots, slashes or spaces,
 * so no host, path or model file name), with one run of 16 or more holding letters and digits both (Meta-Llama-3-8B-
 * Instruct is short words joined, not a token).
 */
const looksToken = (v: string): boolean => {
  if (v.length < 20 || !/^[A-Za-z0-9_+=-]+$/.test(v)) return false;
  return v.split(/[-_]/).some(s => s.length >= 16 && /\d/.test(s) && /[A-Za-z]/.test(s));
};
/** The values of this server's own that are keys: key-named lines', token-like ones', and its key arguments'. */
const secretValues = (spec: Pick<McpServerSpec, 'env' | 'args'>): string[] => [...new Set([
  ...Object.entries(spec.env ?? {}).filter(([k, v]) => typeof v === 'string' && (isSecretName(k) ? keyValue(v) : looksToken(v))).map(([, v]) => v.trim()),
  ...secretArgValues(spec.args ?? []).filter(keyValue).map(v => v.trim()),
])];
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Where `text` holds a secret, as [start, end) ranges in order, overlapping ones joined. */
function secretRanges(text: string, long: string[], short: RegExp[]): [number, number][] {
  const found: [number, number][] = [];
  // A long value anywhere; a short one (under 8) only standing as a word of its own, so "abc1" is not cut out of "xabc1y".
  for (const v of long) for (let i = text.indexOf(v); i >= 0; i = text.indexOf(v, i + v.length)) found.push([i, i + v.length]);
  for (const re of short) for (const m of text.matchAll(re)) found.push([m.index ?? 0, (m.index ?? 0) + m[0].length]);
  found.push(...tokenRanges(text));
  found.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const out: [number, number][] = [];
  for (const r of found) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

/**
 * Pieces of one text with the secrets in `ranges` (in order, none overlapping) taken out: each "(hidden)" in the piece
 * it starts in, and the rest of it left out of the next. One walk through the pieces and the ranges together.
 */
function cutOut(texts: string[], ranges: [number, number][]): string[] {
  if (!ranges.length) return texts;
  const joined = texts.join('');
  const out: string[] = [];
  let start = 0;
  let r = 0;
  for (const t of texts) {
    const end = start + t.length;
    // Ranges that end before this piece are done with, for this piece and every later one.
    while (r < ranges.length && ranges[r][1] <= start) r++;
    let s = '';
    let i = start;
    for (let k = r; k < ranges.length && ranges[k][0] < end; k++) {
      const [a, b] = ranges[k];
      if (a > i) s += joined.slice(i, a);
      if (a >= start) s += '(hidden)';
      i = Math.max(i, Math.min(b, end));
    }
    if (i < end) s += joined.slice(i, end);
    out.push(s);
    start = end;
  }
  return out;
}

/** Takes secrets out of pieces of one text, as hideParts does. */
export type Hider = (texts: string[]) => string[];

/** hideParts for one server, its secret values found once, when it is made (a client keeps one). */
export function hiderOf(spec: Pick<McpServerSpec, 'env' | 'args'>): Hider {
  const values = secretValues(spec);
  const long = values.filter(v => v.length >= 8);
  const short = values.filter(v => v.length < 8).map(v => new RegExp(`(?<![A-Za-z0-9_])${escapeRe(v)}(?![A-Za-z0-9_])`, 'g'));
  return texts => cutOut(texts, secretRanges(texts.join(''), long, short));
}

/**
 * Pieces of one text (a result's text parts, in order) with the server's secrets taken out, looked for across the
 * pieces as if they were one, so a key split between two parts is found too: each is "(hidden)" in the piece it starts
 * in, and the rest of it is left out of the next.
 */
export function hideParts(texts: string[], spec: Pick<McpServerSpec, 'env' | 'args'>): string[] {
  return hiderOf(spec)(texts);
}

/**
 * A server's own words with its secrets taken out, before they reach a page, a log, a link or a model (and before any
 * cut, so a key across the cut is not left half shown): every value of an environment line whose name is a key's (not
 * a plain word such as false, or a short number), any other line's value that looks like a token, every key among its
 * arguments (src/mcp/servers.ts isSecretArg), and the usual token shapes and Bearer tokens.
 */
export function hideSecrets(text: string, spec: Pick<McpServerSpec, 'env' | 'args'>): string {
  return hideParts([text], spec)[0];
}

/** How much past a cut is looked through for secrets, so a key across the cut is found whole. */
export const LOOK_PAST = 8192;

/**
 * One text of a server's, its secrets taken out, at most `max` letters: looked through to `max` and LOOK_PAST more, then
 * cut, then looked through again (a cut can leave a token's start that now ends at a word edge), and cut again. Doing it
 * again changes nothing, so a tool saved this way reads back the same (src/mcp/servers.ts cleanFile, sameTool).
 */
export function hideCut(h: Hider, text: string, max: number): string {
  const once = h([text.slice(0, max + LOOK_PAST)])[0].slice(0, max);
  const twice = h([once])[0];
  return twice === once ? once : twice.slice(0, max);
}

/**
 * JSON (a tool's schema) with the secrets taken out of every text in it, at any depth; names are left as they are. The
 * texts are looked through in one go, each between NULs: no key or token holds one (an environment line or an argument
 * with one is refused), so none is found across two texts, and each is looked through as if alone. With nothing to take
 * out it comes back as it was; else as a copy.
 */
export function hideJson(root: unknown, h: Hider): unknown {
  if (typeof root === 'string') return h([root])[0];
  if (!root || typeof root !== 'object') return root;
  // Walked with a list of what is left to do, not by calling itself, so no depth of nesting can run out of stack; both
  // walks meet the texts in the same order.
  const found: string[] = [];
  for (const todo: object[] = [root]; todo.length;) {
    for (const v of Object.values(todo.pop()!)) {
      if (v && typeof v === 'object') todo.push(v);
      else if (typeof v === 'string') found.push(v);
    }
  }
  if (!found.length) return root;
  const got = h(found.flatMap((t, i) => (i ? ['\0', t] : [t])));
  const hidden = found.map((_, i) => got[i * 2] ?? '');
  if (hidden.every((t, i) => t === found[i])) return root;
  // A name __proto__ (JSON can have one) is set as a name of its own, never as the copy's prototype.
  const put = (o: object, k: string, v: unknown) => { if (k === '__proto__') Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true }); else (o as Record<string, unknown>)[k] = v; };
  const top: object = Array.isArray(root) ? [] : {};
  let next = 0;
  for (const todo: [object, object][] = [[root, top]]; todo.length;) {
    const [from, to] = todo.pop()!;
    for (const [k, v] of Object.entries(from)) {
      if (v && typeof v === 'object') {
        const copy: object = Array.isArray(v) ? [] : {};
        put(to, k, copy);
        todo.push([v, copy]);
      } else put(to, k, typeof v === 'string' ? hidden[next++] : v);
    }
  }
  return top;
}

/** Tools with the server's secrets taken out of their titles, descriptions and every text in their schemas; one whose name holds one is left out. */
export function hideTools(tools: McpTool[], h: Hider): McpTool[] {
  const out: McpTool[] = [];
  for (const t of tools) {
    if (h([t.name])[0] !== t.name) continue;
    const annotations = { ...t.annotations };
    if (typeof annotations.title === 'string') annotations.title = hideCut(h, annotations.title, TITLE_MAX);
    out.push({
      name: t.name,
      ...(typeof t.title === 'string' ? { title: hideCut(h, t.title, TITLE_MAX) } : {}),
      description: hideCut(h, t.description, DESCRIPTION_MAX),
      inputSchema: hideJson(t.inputSchema, h) as Record<string, unknown>,
      annotations,
    });
  }
  return out;
}

const there = (p: string): Promise<boolean> => access(p).then(() => true, () => false);

/**
 * The program and arguments to start, with no shell. On Windows a name is looked up on PATH with PATHEXT; a .exe runs
 * as it is; npx and npm (.cmd launchers) run as Node with npm's own script; any other .cmd or .bat is refused, as it
 * would need a shell. Elsewhere the name is left to the system's own PATH lookup.
 */
export async function resolveProgram(command: string, args: string[], env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform, nodeExe: string = process.execPath, cwd?: string): Promise<{ exe: string; args: string[] } | { error: string }> {
  const cmd = String(command ?? '').trim();
  if (!cmd) return { error: 'No program is set for this server.' };
  if (/[\r\n\0]/.test(cmd)) return { error: 'The program name has a line break in it.' };
  if (platform !== 'win32') return { exe: cmd, args };
  // Windows' names are one whatever their case (PATH, Path).
  const envOf = (name: string) => Object.entries(env).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
  const exts = (envOf('PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').split(';').map(e => e.trim().toLowerCase()).filter(Boolean);
  const candidates: string[] = [];
  // "uvx" and "python3.11" get each PATHEXT ending tried; "uvx.exe" is taken as it is.
  const named = (p: string) => (exts.includes(extname(cmd).toLowerCase()) ? [p] : exts.map(e => p + e));
  if (isAbsolute(cmd)) candidates.push(...named(cmd));
  // A relative path (tools\\server.exe) is where the server is started from, its working folder, as spawn runs it.
  else if (/[\\/]/.test(cmd)) candidates.push(...named(cwd && isAbsolute(cwd) ? join(cwd, cmd) : cmd));
  else {
    const path = envOf('PATH') ?? '';
    for (const dir of path.split(';').map(d => d.trim().replace(/^"|"$/g, '')).filter(Boolean)) candidates.push(...named(join(dir, cmd)));
  }
  for (const c of candidates) {
    if (!(await there(c))) continue;
    const ext = extname(c).toLowerCase();
    if (ext === '.exe' || ext === '.com') return { exe: c, args };
    if (ext === '.cmd' || ext === '.bat') {
      const stem = basename(c, extname(c)).toLowerCase();
      if (stem === 'npx' || stem === 'npm') {
        const script = `${stem}-cli.js`;
        for (const at of [join(dirname(c), 'node_modules', 'npm', 'bin', script), join(dirname(nodeExe), 'node_modules', 'npm', 'bin', script)]) {
          if (await there(at)) return { exe: nodeExe, args: [at, ...args] };
        }
        return { error: `${basename(c)} was found, but npm's own ${script} next to it was not, so it cannot be started without a shell.` };
      }
      return { error: `${basename(c)} is a batch file, which needs a shell to run. Give the program it starts instead (a .exe, or node with a script).` };
    }
    // A file with no Windows program extension (a script with no .exe): not runnable as it is.
    return { error: `${basename(c)} is not a program Windows can start by itself.` };
  }
  return { error: `The program "${cmd}" was not found${isAbsolute(cmd) ? '' : ' on PATH'}.` };
}

// ---- stopping the whole tree ----

const live = new Set<McpClient>();
let exitHooked = false;

function hookExit(): void {
  if (exitHooked) return;
  exitHooked = true;
  onExit(() => {
    for (const c of [...live]) c.stopNow();
  });
}

/** Ends a process and everything it started. `wait`: block until taskkill has run (as TOMLIN exits). */
const endTree = (child: ChildProcess, wait: boolean): void => killTree(child, { wait });

// ---- results ----

/**
 * A tool's result as parts, with text capped at `maxChars` and pictures at MAX_PICTURE_BYTES in all; past MAX_PARTS
 * parts the rest is cut, and past MAX_NOTES parts left out the others are only counted. `hide` takes the secrets out of
 * the text parts (hideParts) before they are cut, so no key is left half shown at the cut, and out of the notes on
 * parts left out (an address, a kind) before they are cut. Only what can be shown is looked through, and twice
 * LOOK_PAST more, so a long result costs no more than a short one.
 */
export function readResult(raw: unknown, maxChars: number = MAX_RESULT_CHARS, hide?: Hider): McpCallResult {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const h = (t: string): string => (hide ? hide([t])[0] : t);
  const parts: McpPart[] = [];
  let bytes = 0;
  let notes = 0;
  let cut = false;
  const addText = (t: string) => { parts.push({ kind: 'text', text: t }); };
  // The note is made only when it is named.
  const leave = (note: () => string) => { if (++notes <= MAX_NOTES) parts.push({ kind: 'left-out', note: note() }); };
  const all = Array.isArray(r.content) ? r.content : [];
  if (all.length > MAX_PARTS) cut = true;
  for (const item of all.slice(0, MAX_PARTS)) {
    const c = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const type = String(c.type ?? '');
    if (type === 'text' && typeof c.text === 'string') addText(c.text);
    else if (type === 'image' && typeof c.data === 'string') {
      const said = typeof c.mimeType === 'string' ? c.mimeType : '';
      const mime = said.toLowerCase();
      if (!/^image\/(png|jpeg|jpg|gif|webp)$/.test(mime)) { leave(() => `a picture of a kind not shown (${said ? cutTo(h(said), 40) : 'no kind given'})`); continue; }
      const data = Buffer.from(c.data, 'base64');
      if (!data.length) { leave(() => 'an empty picture'); continue; }
      // The bytes must be the kind it says (it is saved with that kind's ending): anything else is left out.
      if (!pictureIs(data, mime)) { leave(() => `a picture whose bytes are not ${mime}`); continue; }
      if (bytes + data.length > MAX_PICTURE_BYTES) { leave(() => `a picture too big to keep (${Math.round(data.length / 1024)} KB)`); continue; }
      bytes += data.length;
      parts.push({ kind: 'picture', mimeType: mime === 'image/jpg' ? 'image/jpeg' : mime, data });
    } else if (type === 'audio') leave(() => 'a sound');
    else if (type === 'resource_link') leave(() => `a link to ${shownUri(c.uri, h)}`);
    else if (type === 'resource') {
      const res = (c.resource && typeof c.resource === 'object' ? c.resource : {}) as Record<string, unknown>;
      leave(() => `a file from the server (${shownUri(res.uri, h)})`);
    } else leave(() => `a part of a kind not known (${cutTo(h(type), 40) || 'none'})`);
  }
  if (notes > MAX_NOTES) parts.push({ kind: 'left-out', note: `${notes - MAX_NOTES} more part${notes - MAX_NOTES === 1 ? '' : 's'}` });
  // A result with only structured content: shown as its JSON.
  if (!parts.some(p => p.kind === 'text') && r.structuredContent !== undefined) {
    let json = '';
    try { json = JSON.stringify(r.structuredContent, null, 1); } catch { json = ''; }
    if (json) addText(json);
  }
  // What can be shown: up to the cap, and when the text was cut before it was looked through, never its last LOOK_PAST
  // letters after hiding, where a key cut in two could stand unfound (keys hidden before it make the text shorter).
  let limit = maxChars;
  if (hide) {
    const texts = parts.filter((p): p is Extract<McpPart, { kind: 'text' }> => p.kind === 'text');
    let room = maxChars + 2 * LOOK_PAST;
    let early = false;
    for (const p of texts) {
      if (p.text.length > room) { p.text = p.text.slice(0, room); early = true; }
      room -= p.text.length;
    }
    const got = hide(texts.map(p => p.text));
    texts.forEach((p, i) => { p.text = got[i] ?? ''; });
    if (early) {
      cut = true;
      limit = Math.max(0, Math.min(maxChars, texts.reduce((n, p) => n + p.text.length, 0) - LOOK_PAST));
    }
  }
  // Then the text is cut to fit: past the cap, a part is cut short, and those after it are left out.
  let chars = 0;
  const out: McpPart[] = [];
  for (const p of parts) {
    if (p.kind !== 'text') { out.push(p); continue; }
    if (chars >= limit) { cut = true; continue; }
    const room = limit - chars;
    const kept = p.text.length > room ? p.text.slice(0, room) : p.text;
    if (kept.length < p.text.length) cut = true;
    chars += kept.length;
    out.push({ kind: 'text', text: kept });
  }
  return { parts: out, isError: r.isError === true, cut };
}

/** Whether `data` starts as a picture of kind `mime` does (PNG, JPEG, GIF, WEBP). */
export function pictureIs(data: Buffer, mime: string): boolean {
  const head = (bytes: number[], at = 0) => bytes.every((v, i) => data[at + i] === v);
  if (mime === 'image/png') return head([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (mime === 'image/jpeg' || mime === 'image/jpg') return head([0xff, 0xd8, 0xff]);
  if (mime === 'image/gif') return head([0x47, 0x49, 0x46, 0x38]);
  if (mime === 'image/webp') return head([0x52, 0x49, 0x46, 0x46]) && head([0x57, 0x45, 0x42, 0x50], 8);
  return false;
}

const cutTo = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 3)}...` : s);
/** Schemes whose addresses are written with // even with no host (file:///C:/x). */
const SLASHED = new Set(['http:', 'https:', 'ws:', 'wss:', 'ftp:', 'file:']);

/**
 * An address a result named, as a note says it: its secrets taken out first, then only its scheme, host and path (no
 * user name or password, and "its query left out" when it had a query or a #part), cut to 120 letters. One that cannot
 * be read as an address: its first 60 letters, secrets taken out first.
 */
const shownUri = (u: unknown, h: (t: string) => string): string => {
  const s = typeof u === 'string' ? u : '';
  if (!s) return 'no address given';
  const hidden = h(s);
  let url: URL;
  try {
    url = new URL(hidden);
  } catch {
    return cutTo(hidden, 60);
  }
  const slashed = SLASHED.has(url.protocol) || url.host !== '' || /^[\s\0-\x1f]*[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(hidden);
  const base = slashed ? `${url.protocol}//${url.host}${url.pathname}` : `${url.protocol}${url.pathname}`;
  return `${cutTo(h(base), 120)}${url.search || url.hash ? ' (its query left out)' : ''}`;
};

/** The result's text as one string, with a line for each part left out and for a cut. */
export function resultText(r: McpCallResult): string {
  const lines: string[] = [];
  for (const p of r.parts) {
    if (p.kind === 'text') lines.push(p.text);
    else if (p.kind === 'picture') lines.push(`[A picture (${p.mimeType}) came back.]`);
    else lines.push(`[Left out: ${p.note}.]`);
  }
  if (r.cut) lines.push('[The rest was cut: the result was too long.]');
  return lines.join('\n');
}

const PICTURE_EXT: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' };

/** Writes the result's pictures into `dir` as `<stem>-1.png`, ...; returns the paths written. */
export async function savePictures(r: McpCallResult, dir: string, stem: string): Promise<string[]> {
  const safe = stem.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'mcp';
  const pics = r.parts.filter((p): p is Extract<McpPart, { kind: 'picture' }> => p.kind === 'picture');
  if (!pics.length) return [];
  await mkdir(dir, { recursive: true });
  const out: string[] = [];
  let n = 0;
  for (const p of pics) {
    n++;
    let at = join(dir, `${safe}-${n}${PICTURE_EXT[p.mimeType] ?? '.png'}`);
    for (let k = 2; await there(at); k++) at = join(dir, `${safe}-${n}-${k}${PICTURE_EXT[p.mimeType] ?? '.png'}`);
    await writeFile(at, p.data, { flag: 'wx' });
    out.push(at);
  }
  return out;
}

// ---- tool list ----

/** Tools as the server listed them, the ones with no usable name or schema left out. */
export function readTools(list: unknown[]): McpTool[] {
  const out: McpTool[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const t = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const name = typeof t.name === 'string' ? t.name.trim() : '';
    if (!name || name.length > 128 || seen.has(name)) continue;
    const schema = t.inputSchema && typeof t.inputSchema === 'object' && !Array.isArray(t.inputSchema) ? t.inputSchema as Record<string, unknown> : { type: 'object' };
    const a = (t.annotations && typeof t.annotations === 'object' ? t.annotations : {}) as Record<string, unknown>;
    const hints: McpToolHints = {};
    if (typeof a.title === 'string') hints.title = a.title;
    for (const k of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const) if (typeof a[k] === 'boolean') hints[k] = a[k] as boolean;
    seen.add(name);
    out.push({
      name,
      title: typeof t.title === 'string' ? t.title : hints.title,
      description: typeof t.description === 'string' ? t.description : '',
      inputSchema: schema,
      annotations: hints,
    });
    if (out.length >= MAX_TOOLS) break;
  }
  return out;
}

// ---- the client ----

export class McpClient {
  readonly spec: McpServerSpec;
  info: McpServerInfo = { protocolVersion: '', name: '', version: '', instructions: '', hasTools: false };
  private child: ChildProcess;
  private opts: StartOptions;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  /** The pieces of a line not ended yet, and their length: a long line is joined once, at its end. */
  private buf: string[] = [];
  private bufChars = 0;
  /** Lines of this piece that were not JSON, for the error tail (only the last are looked at). */
  private noise: string[] = [];
  private stderrTail = '';
  private closed = false;
  private gone = '';
  private toolCache: McpTool[] | null = null;
  /** Counts list_changed notices, so a list read while one came is not kept. */
  private toolGen = 0;
  /** Takes this server's own secrets out of what it sends, before anything else sees it. */
  private readonly hide: Hider;
  private readonly hideOne = (t: string): string => this.hide([t])[0];

  private constructor(spec: McpServerSpec, child: ChildProcess, opts: StartOptions) {
    this.spec = spec;
    this.child = child;
    this.opts = opts;
    this.hide = hiderOf(spec);
  }

  /** Starts the server and agrees the protocol version. Throws McpError when it cannot start or answer in time. */
  static async start(spec: McpServerSpec, opts: StartOptions = {}): Promise<McpClient> {
    const env = serverEnv(spec, opts.baseEnv ?? process.env);
    const args = (spec.args ?? []).map(a => String(a));
    const prog = await resolveProgram(spec.command, args, env, process.platform, process.execPath, spec.cwd);
    if ('error' in prog) throw new McpError(prog.error);
    let child: ChildProcess;
    try {
      child = spawn(prog.exe, prog.args, {
        cwd: spec.cwd || undefined,
        env,
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        // Elsewhere than Windows the server heads its own process group, so the whole tree can be ended.
        detached: process.platform !== 'win32',
      });
    } catch (e) {
      throw new McpError(`The server could not be started: ${(e as Error).message}`);
    }
    const c = new McpClient(spec, child, opts);
    live.add(c);
    hookExit();
    c.wire();
    const limit = opts.startTimeoutMs ?? START_TIMEOUT_MS;
    let stopped = false;
    const onAbort = () => { stopped = true; void c.close(); };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      if (opts.signal?.aborted) onAbort();
      await c.initialize(limit);
      if (stopped) throw new McpError('Stopped.');
    } catch (e) {
      await c.close();
      throw stopped ? new McpError('Stopped.') : e instanceof McpError ? e : new McpError((e as Error).message);
    } finally {
      opts.signal?.removeEventListener('abort', onAbort);
    }
    return c;
  }

  /** Whether the server is still there to take calls. */
  get running(): boolean {
    return !this.closed && !this.gone;
  }

  /** The last lines the server wrote to its error output (for a fault message). */
  get stderr(): string {
    return this.stderrTail;
  }

  private wire(): void {
    const child = this.child;
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => this.onData(d));
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (d: string) => this.keepErr(d));
    child.stdin?.on('error', () => {}); // EPIPE as the server ends: the exit handler reports it.
    child.on('error', e => this.fail(`The server could not be started: ${e.message}`));
    child.on('exit', (code, signal) => this.fail(signal ? `The server stopped (${signal}).` : `The server stopped (exit code ${code}).`));
  }

  /**
   * Keeps the end of what the server wrote to its error output, its secrets taken out before the front is cut (a key
   * split between two writes is found once both have come). Looked through: the last STDERR_KEEP letters and 8 KB more.
   */
  private keepErr(d: string): void {
    this.stderrTail = this.hideOne((this.stderrTail + d).slice(-(STDERR_KEEP + LOOK_PAST))).slice(-STDERR_KEEP);
  }

  private fail(why: string): void {
    if (this.gone) return;
    this.gone = why;
    live.delete(this);
    const tail = this.stderrTail.trim().split(/\r?\n/).slice(-6).join('\n');
    // Its own words can hold its keys (a start error that prints them): taken out before they go anywhere.
    const full = this.hideOne(tail && !this.closed ? `${why}\nIts last words:\n${tail}` : why);
    for (const [, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(new McpError(full));
    }
    this.pending.clear();
    if (!this.closed) this.opts.onGone?.(full);
  }

  private onData(d: string): void {
    // Only the new piece is looked through for line ends: looking through all that came before at every piece held the
    // app for seconds on a long line (a 20 MB picture, or a server that floods).
    let from = 0;
    for (;;) {
      const nl = d.indexOf('\n', from);
      if (nl < 0) break;
      const end = d.slice(from, nl);
      const line = (this.buf.length ? this.buf.join('') + end : end).replace(/\r$/, '');
      this.buf = [];
      this.bufChars = 0;
      from = nl + 1;
      if (line.trim()) this.onLine(line);
    }
    // Lines that were not JSON go to the error tail once a piece, not once a line (a flood of them held the app).
    if (this.noise.length) {
      // Only the last ones can stand in the tail: each is cut to 300 letters, so a few dozen fill it.
      const said: string[] = [];
      for (let i = this.noise.length - 1, n = 0; i >= 0 && n <= STDERR_KEEP + LOOK_PAST; i--) {
        const one = `[stdout] ${hideCut(this.hide, this.noise[i], 300)}\n`;
        said.unshift(one);
        n += one.length;
      }
      this.noise = [];
      this.keepErr(said.join(''));
    }
    if (from < d.length) {
      this.buf.push(from ? d.slice(from) : d);
      this.bufChars += d.length - from;
    }
    if (this.bufChars > MAX_LINE_CHARS) {
      this.buf = [];
      this.bufChars = 0;
      this.fail('The server sent a message too long to take.');
      endTree(this.child, false);
    }
  }

  private onLine(line: string): void {
    let msg: unknown;
    try {
      // A message is an object or a list: any other line is not read as JSON at all (a throw for each line of a flood
      // cost more than the rest).
      msg = /^\s*[[{]/.test(line) ? JSON.parse(line) : undefined;
    } catch {
      msg = undefined;
    }
    if (msg === undefined) {
      // Not JSON: a server printing to the wrong output. Kept with its error output, never taken as a message (only its
      // start is looked through: a long line costs no more than a short one).
      this.noise.push(line);
      return;
    }
    for (const m of Array.isArray(msg) ? msg : [msg]) this.onMessage(m);
  }

  private onMessage(raw: unknown): void {
    if (!raw || typeof raw !== 'object') return;
    const m = raw as Record<string, unknown>;
    const hasId = typeof m.id === 'number' || typeof m.id === 'string';
    if (typeof m.method === 'string') {
      if (hasId) this.onServerRequest(m.id as number | string, m.method);
      else this.onNotification(m.method, m.params);
      return;
    }
    if (!hasId || typeof m.id !== 'number') return;
    const p = this.pending.get(m.id);
    if (!p) return; // Late answer to a call already ended (cancelled or timed out).
    this.pending.delete(m.id);
    if (p.timer) clearTimeout(p.timer);
    if (m.error && typeof m.error === 'object') {
      const e = m.error as Record<string, unknown>;
      p.reject(new McpError(`The server refused ${p.method}: ${hideCut(this.hide, String(e.message ?? 'no reason given'), 500)}`, typeof e.code === 'number' ? e.code : -32603));
    } else p.resolve(m.result);
  }

  private onServerRequest(id: number | string, method: string): void {
    if (method === 'ping') this.send({ jsonrpc: '2.0', id, result: {} });
    else this.send({ jsonrpc: '2.0', id, error: { code: -32601, message: `TOMLIN does not offer ${method.slice(0, 80)}` } });
  }

  private onNotification(method: string, params?: unknown): void {
    if (method === 'notifications/tools/list_changed') {
      this.toolCache = null;
      this.toolGen++;
      this.opts.onToolsChanged?.();
    }
    // Progress for a call still waiting (its token is the call's own id, sent with it): its time limit starts again.
    if (method === 'notifications/progress' && params && typeof params === 'object') {
      const token = (params as Record<string, unknown>).progressToken;
      if (typeof token === 'number') this.pending.get(token)?.progress?.();
    }
    // Others (log lines) are let pass.
  }

  private send(msg: Record<string, unknown>): void {
    if (this.gone || !this.child.stdin?.writable) return;
    this.child.stdin.write(`${JSON.stringify(msg)}\n`);
  }

  private request(method: string, params: Record<string, unknown> | undefined, timeoutMs: number, signal?: AbortSignal, ceilingMs = 0): Promise<unknown> {
    if (this.closed) return Promise.reject(new McpError('The server was stopped.'));
    if (this.gone) return Promise.reject(new McpError(this.gone));
    if (signal?.aborted) return Promise.reject(new McpError('Stopped.'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const end = (why: string) => {
        if (!this.pending.has(id)) return;
        const p = this.pending.get(id)!;
        this.pending.delete(id);
        if (p.timer) clearTimeout(p.timer);
        signal?.removeEventListener('abort', onAbort);
        // initialize is never cancelled (the spec says so); everything else is.
        if (method !== 'initialize') this.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: why } });
        reject(new McpError(why));
      };
      const onAbort = () => end('Stopped.');
      const t0 = Date.now();
      const secs = (ms: number) => Math.round(ms / 1000);
      const timer = setTimeout(() => end(`No answer to ${method} in ${secs(timeoutMs)} seconds.`), timeoutMs);
      // With a ceiling (tools/call): each progress notice gives it timeoutMs more, never past ceilingMs from the start.
      const progress = ceilingMs > timeoutMs ? () => {
        const p = this.pending.get(id);
        if (!p) return;
        const left = ceilingMs - (Date.now() - t0);
        if (left <= 0) return;
        if (p.timer) clearTimeout(p.timer);
        p.timer = left <= timeoutMs
          ? setTimeout(() => end(`No answer to ${method} in ${Math.round(ceilingMs / 60_000)} minutes, the longest a call may run, though it said it was still working.`), left)
          : setTimeout(() => end(`No answer to ${method} in ${secs(Date.now() - t0)} seconds: it said nothing more for ${secs(timeoutMs)} seconds.`), timeoutMs);
      } : undefined;
      this.pending.set(id, {
        resolve: v => { signal?.removeEventListener('abort', onAbort); resolve(v); },
        reject: e => { signal?.removeEventListener('abort', onAbort); reject(e); },
        timer,
        method,
        ...(progress ? { progress } : {}),
      });
      signal?.addEventListener('abort', onAbort, { once: true });
      // A progress token (the call's own id) asks the server for progress notices: only then does it send them (MCP spec).
      const sent = progress && params ? { ...params, _meta: { ...((params._meta && typeof params._meta === 'object') ? params._meta as Record<string, unknown> : {}), progressToken: id } } : params;
      try {
        this.send(sent === undefined ? { jsonrpc: '2.0', id, method } : { jsonrpc: '2.0', id, method, params: sent });
      } catch (e) {
        // Not sent (arguments that cannot be written as JSON): nothing waits for an answer, nor is the server told to cancel.
        this.pending.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(new McpError(`The ${method} ask could not be written: ${(e as Error).message}`));
      }
    });
  }

  private async initialize(timeoutMs: number): Promise<void> {
    const res = await this.request('initialize', {
      protocolVersion: PROTOCOL_VERSIONS[0],
      capabilities: {},
      clientInfo: { name: 'TOMLIN', version: '1' },
    }, timeoutMs);
    const r = (res && typeof res === 'object' ? res : {}) as Record<string, unknown>;
    const version = typeof r.protocolVersion === 'string' ? r.protocolVersion : '';
    if (!(PROTOCOL_VERSIONS as readonly string[]).includes(version)) {
      throw new McpError(`The server speaks MCP version ${hideCut(this.hide, version, 40) || '(none given)'}, which TOMLIN does not know (it knows ${PROTOCOL_VERSIONS.join(', ')}).`);
    }
    const caps = (r.capabilities && typeof r.capabilities === 'object' ? r.capabilities : {}) as Record<string, unknown>;
    const si = (r.serverInfo && typeof r.serverInfo === 'object' ? r.serverInfo : {}) as Record<string, unknown>;
    // Its name, version and instructions are its own words: its secrets are taken out before they are cut.
    this.info = {
      protocolVersion: version,
      name: typeof si.name === 'string' ? hideCut(this.hide, si.name, 200) : '',
      version: typeof si.version === 'string' ? hideCut(this.hide, si.version, 100) : '',
      instructions: typeof r.instructions === 'string' ? hideCut(this.hide, r.instructions, 8000) : '',
      hasTools: !!caps.tools,
    };
    this.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  }

  /** The server's tools (all pages), kept until the server says the list changed. */
  async tools(o: CallOptions = {}): Promise<McpTool[]> {
    if (this.toolCache) return this.toolCache;
    const gen = this.toolGen;
    const all: unknown[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const res = await this.request('tools/list', cursor ? { cursor } : undefined, o.timeoutMs ?? this.opts.callTimeoutMs ?? CALL_TIMEOUT_MS, o.signal);
      const r = (res && typeof res === 'object' ? res : {}) as Record<string, unknown>;
      if (Array.isArray(r.tools)) all.push(...r.tools);
      const next = typeof r.nextCursor === 'string' && r.nextCursor ? r.nextCursor : undefined;
      if (!next || next === cursor || all.length >= MAX_TOOLS) break;
      cursor = next;
    }
    // Titles, descriptions and every text in a schema reach a model, a page and linked PCs: the server's secrets are
    // taken out of them first, and a tool whose name holds one is left out.
    const list = hideTools(readTools(all), this.hide);
    // A change told while the pages were read (even in the same chunk as the last page): the next call reads again.
    if (gen === this.toolGen) this.toolCache = list;
    return list;
  }

  /** Calls one tool. A tool's own failure comes back with isError; a protocol fault, stop or time limit throws McpError. */
  async call(name: string, args: Record<string, unknown>, o: CallOptions = {}): Promise<McpCallResult> {
    const res = await this.request('tools/call', { name, arguments: args ?? {} }, o.timeoutMs ?? this.opts.callTimeoutMs ?? CALL_TIMEOUT_MS, o.signal, this.opts.callCeilingMs ?? CALL_CEILING_MS);
    // A server that echoes its own key in a result (or an error result): taken out here, before the text is cut and
    // before any model or link sees it.
    return readResult(res, this.opts.maxResultChars ?? MAX_RESULT_CHARS, this.hide);
  }

  /** Asks the server whether it is still there. */
  async ping(timeoutMs = 10_000): Promise<void> {
    await this.request('ping', undefined, timeoutMs);
  }

  /** Stops the server and everything it started. Elsewhere than Windows its input is closed first and it gets a moment to leave. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    live.delete(this);
    for (const [, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(new McpError('The server was stopped.'));
    }
    this.pending.clear();
    const child = this.child;
    if (child.exitCode !== null || child.signalCode !== null) { endTree(child, false); return; }
    const exited = new Promise<void>(res => child.once('exit', () => res()));
    if (process.platform === 'win32') {
      // taskkill finds the tree only while the server lives, so on Windows the tree is ended first, with no grace.
      endTree(child, false);
      await Promise.race([exited, new Promise<void>(res => setTimeout(res, 5000).unref())]);
      return;
    }
    try { child.stdin?.end(); } catch { /* gone */ }
    const quick = await Promise.race([exited.then(() => true), new Promise<boolean>(res => setTimeout(() => res(false), CLOSE_GRACE_MS).unref())]);
    // Even when the server itself left, a child it started may not have: end the tree either way.
    endTree(child, false);
    if (!quick) await Promise.race([exited, new Promise<void>(res => setTimeout(res, 5000).unref())]);
  }

  /** Ends the tree at once and waits for it (as TOMLIN exits; nothing async can run then). */
  stopNow(): void {
    this.closed = true;
    live.delete(this);
    endTree(this.child, true);
  }

  /** The server's process id (for the tests). */
  get pid(): number | undefined {
    return this.child.pid;
  }
}

/** How many clients are running (for the tests). */
export const liveClients = (): number => live.size;
