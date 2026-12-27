// What the release zip (tools/pack.ts) takes from this source folder, and the checks on it before it is zipped (T9-12).
// A part git tracks (src, public, tools, registry, the files at the top) ships only the files git tracks in it: a
// scratch file, an ignored folder or a maker's run left in the folder never goes in. A part git does not track (the
// runners, node_modules, the background-removal model) is copied whole, as before. Then the disclosure pass the public
// copy uses (tools/publish-public.ts: this PC's details, the private list, other projects' names, AI trails, local
// paths) and its key-shaped strings are run on what was staged, and any finding stops the pack.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';

/** The files git tracks in each of `parts` under `root`, by part: a part with none is not in the map (copied whole). */
export function trackedParts(root: string, parts: readonly string[], git = 'git'): Map<string, string[]> {
  const out = execFileSync(git, ['-C', root, 'ls-files', '-z', '--cached', '--', ...parts], { maxBuffer: 1024 ** 3, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const by = new Map<string, string[]>();
  for (const f of out.toString('utf8').split('\0').filter(Boolean)) {
    const p = parts.find(x => f === x || f.startsWith(`${x}/`));
    if (!p) continue;
    const list = by.get(p);
    if (list) list.push(f);
    else by.set(p, [f]);
  }
  return by;
}

/**
 * The tracked files in `parts` under `root` whose content on disk is not what the last commit holds (changed, added to
 * the index, deleted, or either name of a rename): the pack ships what is on disk, so with any of these the zip would
 * not be that commit. A content diff against HEAD, not `git status`: status also reports a file whose line endings alone
 * were rewritten (the bake's matcheol step) as changed, while its content, as git stores it (`* text=auto`), is the
 * same. Files git does not track are not asked about (trackedParts leaves them out of a tracked part).
 */
export function uncommittedShipped(root: string, parts: readonly string[], git = 'git'): string[] {
  const out = execFileSync(git, ['-C', root, 'diff', 'HEAD', '--name-only', '--no-renames', '-z', '--', ...parts], { maxBuffer: 1024 ** 3, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  return out.toString('utf8').split('\0').filter(Boolean);
}

/** The commit `root` stands on: its id, and its branch ('' when none is checked out). */
export function headOf(root: string, git = 'git'): { commit: string; branch: string } {
  const run = (args: string[]) => execFileSync(git, ['-C', root, ...args], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).toString('utf8').trim();
  const commit = run(['rev-parse', 'HEAD']);
  let branch = '';
  try {
    branch = run(['symbolic-ref', '--short', '-q', 'HEAD']);
  } catch {
    // Not on a branch: the commit alone names it.
  }
  return { commit, branch };
}

/** The lines kept beside the zip (build/<name>.commit.txt), so a zip can always be traced to the commit it was made from. */
export function commitNote(o: { name: string; commit: string; branch: string; at: Date; files: number }): string {
  return [`zip ${o.name}.zip`, `commit ${o.commit}`, `branch ${o.branch || '(none)'}`, `made ${o.at.toISOString()}`, `tracked files shipped ${o.files}, none with changes not committed`, ''].join('\n');
}

/**
 * The project's own folder for `root`: the main checkout when `root` is a git worktree of it (a pack made in
 * .claude\worktrees\<name>), so the pass looks at the projects beside the project, not the other worktrees beside
 * this one.
 */
export function projectFolder(root: string, git = 'git'): string {
  const common = execFileSync(git, ['-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).toString('utf8').trim();
  return /[\\/]\.git$/.test(common) ? dirname(common) : root;
}

/** Folders of the stage the pass does not read: the runners and models (programs and model files, not this source). */
export const NOT_SCANNED = ['runtime', 'models'];

interface Finding { rule: string; sev: string; title: string; where: string }

/**
 * The disclosure pass and the key-shaped strings on the staged copy in `dir`, for the project folder `root` (see
 * projectFolder): every
 * finding the public copy would stop on, as one line each ([] when there is none). `files`: the tracked files staged,
 * as paths from `dir`, which the key-shaped look reads. node_modules is never read by the pass (its own SKIP_DIRS).
 */
export async function disclosureStops(dir: string, root: string, files: string[]): Promise<{ stops: string[]; read: number; notes: string[] }> {
  const pp = await import('./publish-public.ts');
  const disclosure = createRequire(import.meta.url)('../src/bridge/disclosure.js') as {
    disclosurePass: (dir: string, ctx: object) => Promise<{ findings: Finding[]; notes: string[]; read: { files: number } }>;
  };
  const ctx = pp.publicContext(root);
  const pass = await disclosure.disclosurePass(dir, { ...ctx, skip: NOT_SCANNED });
  const stops: string[] = [];
  for (const f of pass.findings) {
    if (pp.ACCEPTED.some(a => a.rule === f.rule && a.file === f.where.replace(/:\d+$/, ''))) continue;
    stops.push(`${f.sev} ${f.rule} ${f.title}: ${f.where}`);
  }
  // A pass that read under half of what was staged from git did not look at the copy: that stops it too.
  if (pass.read.files < files.length * 0.5) stops.push(`the disclosure pass read only ${pass.read.files} of ${files.length} files`);
  for (const k of pp.keyShaped(dir, files)) stops.push(`key-shaped string: ${k}`);
  return { stops, read: pass.read.files, notes: pass.notes };
}
