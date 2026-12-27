// A small linter for TOMLIN's own code (T8, T58, S5): plain-text rules only, no packages, no type information.
//   empty-catch    a catch that does nothing, with no comment saying why (src/, public/): `catch {}`, `catch (e) {}`,
//                  `.catch(() => {})`. A comment inside the braces, or after them on the same line, is the reason.
//   native-popup   confirm(, alert( or prompt( in the page's code (public/): a browser pop-up can be blocked, and then
//                  the question answers "no" without a word; the page has its own (askConfirm, askPopup).
//   long-line      a line over 400 characters in src/ or public/ code (T43): a ratchet, not a reformat.
//   raw-colour     a hex colour in the page's CSS outside a --token: line (T61): a raw colour does not follow the theme.
// Not covered: floating and misused promises (they need the types; no linter package is installed here).
// Today's places are listed in tools/lint-allow.json, per rule and file, with how many. The list may only shrink: a new
// place fails, and so does a file with fewer than listed (take its count down in the same commit). Run: npm run lint.
// `node tools/lint.ts --write-allow` writes the list as it is now (for a maker who has decided to accept new places).
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const ALLOW_FILE = join(ROOT, 'tools', 'lint-allow.json');
const LONG = 400;
/**
 * Native pop-ups kept on purpose, each with why. Not part of the shrinking list: these stay until the reason goes.
 */
export const KEPT_POPUPS: { file: string; text: string; why: string }[] = [
  { file: 'public/usb.js', text: "confirm('Are you sure? This removes the PC that was connected.')", why: 'test/usbadminserver.test.ts holds this exact question; move it to askConfirm together with that test' },
];

export type Rule = 'empty-catch' | 'native-popup' | 'long-line' | 'raw-colour';
export interface Hit { rule: Rule; file: string; line: number; text: string }

/** Every file under `dir` (repo-relative, "/" between folders) whose name `want` takes. */
function filesUnder(dir: string, want: RegExp): string[] {
  const out: string[] = [];
  const walk = (rel: string) => {
    for (const e of readdirSync(join(ROOT, rel), { withFileTypes: true })) {
      const p = `${rel}/${e.name}`;
      if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'museum') walk(p); }
      else if (want.test(e.name)) out.push(p);
    }
  };
  walk(dir);
  return out.sort();
}

/** The places one file breaks a rule. `file` is repo-relative; `text` its contents. */
export function lintText(file: string, text: string): Hit[] {
  const hits: Hit[] = [];
  const lines = text.split(/\r?\n/);
  const isCode = /\.(ts|js|mjs|cjs)$/.test(file);
  const isPage = file.startsWith('public/');
  const add = (rule: Rule, at: number) => hits.push({ rule, file, line: at + 1, text: lines[at].trim().slice(0, 160) });
  if (isCode) {
    // An empty catch: the braces hold only white space (they may span lines), and no comment follows on that line.
    const emptyCatch = /\bcatch\s*(\(\s*[\w$]*\s*\))?\s*\{\s*\}|\.catch\(\s*(\(\s*[\w$]*\s*\)|[\w$]+)\s*=>\s*\{\s*\}\s*\)/g;
    for (const m of text.matchAll(emptyCatch)) {
      const end = m.index + m[0].length;
      const rest = text.slice(end, text.indexOf('\n', end) < 0 ? text.length : text.indexOf('\n', end));
      if (/^\s*\)?\s*;?\s*(\/\/|\/\*)/.test(rest)) continue;
      add('empty-catch', text.slice(0, m.index).split('\n').length - 1);
    }
    lines.forEach((l, i) => {
      if (l.length > LONG) add('long-line', i);
      if (isPage && !/^\s*(\*|\/\*|\/\/)/.test(l) && !KEPT_POPUPS.some(k => k.file === file && l.includes(k.text))) {
        // A call of the browser's own, not a method of another object ("x.confirm(") nor a name that ends so ("askConfirm("),
        // nor a file's own function of that name (finder.js has a confirm() of its own).
        const code = l.replace(/\/\/.*$/, '').replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''");
        const m = /(^|[^\w$.]|\bwindow\.)(confirm|alert|prompt)\s*\(/.exec(code);
        if (m && !new RegExp(`function ${m[2]}\\s*\\(`).test(text)) add('native-popup', i);
      }
    });
  } else if (/\.css$/.test(file)) {
    lines.forEach((l, i) => {
      const code = l.replace(/\/\*.*?\*\//g, '');
      if (/#[0-9a-fA-F]{3,8}\b/.test(code) && !/^\s*--[\w-]+\s*:/.test(code)) add('raw-colour', i);
    });
  }
  return hits;
}

/** Every place in src/ and public/ that breaks a rule. */
export function lintAll(): Hit[] {
  const files = [...filesUnder('src', /\.(ts|js|mjs|cjs)$/), ...filesUnder('public', /\.(js|css)$/)];
  return files.flatMap(f => lintText(f, readFileSync(join(ROOT, f), 'utf8')));
}

export type Allow = Partial<Record<Rule, Record<string, number>>>;

/** How many places each file has, by rule. */
export function counted(hits: Hit[]): Allow {
  const out: Allow = {};
  for (const h of hits) {
    const r = (out[h.rule] ??= {});
    r[h.file] = (r[h.file] ?? 0) + 1;
  }
  for (const r of Object.keys(out) as Rule[]) out[r] = Object.fromEntries(Object.entries(out[r]!).sort(([a], [b]) => a.localeCompare(b)));
  return out;
}

/** What is wrong against the allow list: new places (with each line), and files now under their count. */
export function judge(hits: Hit[], allow: Allow): { fresh: Hit[]; shrunk: string[] } {
  const now = counted(hits);
  const fresh: Hit[] = [];
  const shrunk: string[] = [];
  const rules = new Set([...Object.keys(now), ...Object.keys(allow)] as Rule[]);
  for (const rule of rules) {
    const files = new Set([...Object.keys(now[rule] ?? {}), ...Object.keys(allow[rule] ?? {})]);
    for (const f of files) {
      const have = now[rule]?.[f] ?? 0;
      const may = allow[rule]?.[f] ?? 0;
      if (have > may) fresh.push(...hits.filter(h => h.rule === rule && h.file === f));
      else if (have < may) shrunk.push(`${rule} ${f}: ${have} now, ${may} listed`);
    }
  }
  return { fresh, shrunk };
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('tools/lint.ts')) {
  const hits = lintAll();
  if (process.argv.includes('--write-allow')) {
    writeFileSync(ALLOW_FILE, `${JSON.stringify(counted(hits), null, 1)}\n`);
    console.log(`Wrote ${ALLOW_FILE}: ${hits.length} places allowed.`);
  } else {
    const allow = JSON.parse(readFileSync(ALLOW_FILE, 'utf8')) as Allow;
    const { fresh, shrunk } = judge(hits, allow);
    for (const h of fresh) console.log(`${h.file}:${h.line} ${h.rule}: ${h.text}`);
    if (fresh.length) console.log(`\n${fresh.length} place(s) in files over their count in tools/lint-allow.json (a file's places are all shown; the new one is among them). Fix it, or give an empty catch a comment saying why.`);
    for (const s of shrunk) console.log(`Fewer than listed, take the count down in tools/lint-allow.json: ${s}`);
    if (fresh.length || shrunk.length) process.exit(1);
    console.log(`Lint passed: ${hits.length} older place(s) still listed in tools/lint-allow.json, none new.`);
  }
}
