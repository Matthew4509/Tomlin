// A new project's files in the workspace (src/server/work.ts): the Scope card and design brief first, project.json last,
// so a project is listed only once all three are there. Kept out of src/server so the tests can run it.
import { rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import * as ws from './workspace.ts';
import { projectPath } from './project.ts';

type ProjectFile = 'project.json' | 'scope.md' | 'design.md';

/**
 * Saves a new project's three files. project.json goes last: it is what the project lists read, so a Scope card or
 * design brief that could not be saved never leaves a project listed without them, and a retry never shows it twice
 * (third audit CR09). On a failure the project's new folder is taken away again; one that was there before is left.
 */
export async function saveProjectFiles(root: string, id: string, files: Record<ProjectFile, string>): Promise<{ ok: true } | { error: string }> {
  const dir = join(root, 'jobs', id);
  const wasThere = await stat(dir).then(() => true, () => false);
  for (const file of ['scope.md', 'design.md', 'project.json'] as const) {
    const r = await ws.save(root, projectPath(id, file), files[file]).catch((e: unknown) => ({ error: ((e as Error).message || String(e)).split('\n')[0] }));
    if ('error' in r) {
      if (!wasThere) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      return { error: r.error };
    }
  }
  return { ok: true };
}
