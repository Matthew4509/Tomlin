// Which projects work in an existing folder outside the workspace (src/externalfolder.ts), kept in TOMLIN's own data folder
// as { "<project id>": "C:\full\path" }. It is not kept in the plan or the project file: those are files in the workspace,
// which a model's file tools or a copied folder could change, and a folder outside the workspace may only be set by this
// PC's owner. Read at start; a change is written at once.
import { readFileSync } from 'node:fs';
import { inFileTurn, writeAtomic } from './atomic.ts';
import { externalWhy } from './externalfolder.ts';

let file: string | null = null;
let held = new Map<string, string>();

/** Reads the file (none yet is fine); called once at start with the data folder's file, and by tests with their own. */
export function initExternals(path: string | null): void {
  file = path;
  held = new Map();
  if (!path) return;
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) for (const [k, v] of Object.entries(raw)) if (/^[\w-]{1,60}$/.test(k) && typeof v === 'string' && v) held.set(k, v);
  } catch {
    // no file yet, or one that is not ours: no project has an outside folder
  }
}

/** The folder as it was set for this project, or null. Not checked: use() checks it. */
export const get = (project: string): string | null => held.get(project) ?? null;

/** Sets (path) or clears ('') a project's folder; the caller has checked it with externalWhy. */
export function set(project: string, path: string): Promise<void> {
  // One change at a time, each built from the list as the last one left it: two at once kept only the last.
  return inFileTurn('externals', async () => {
    // The new list is written first and used only once it is saved: a write that failed left the folder in use until a
    // restart, and then quietly not (third audit R03).
    const next = new Map(held);
    if (path) next.set(project, path);
    else next.delete(project);
    if (file) await writeAtomic(file, JSON.stringify(Object.fromEntries(next), null, 2));
    held = next;
  });
}

/** The real folder to work in, checked again now; says in words why not when it cannot be used any more. */
export function use(path: string): string {
  const e = externalWhy(path);
  if ('error' in e) throw new Error(`This project's own folder (${path}) cannot be used now: ${e.error}`);
  return e.folder;
}
