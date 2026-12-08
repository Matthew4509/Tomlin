// Other copies of TOMLIN in the same parent folder (each version unzips into its own folder, e.g.
// tomlin-2.0.45 beside tomlin-2.0.44): their models/ folders are used in place, so a new version does not download
// the same multi-gigabyte files again. Nothing is copied or moved; a copy is known by its package.json name.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

/** The models/ folders of the other copies next to `root`, newest copy first. */
export function otherModelDirs(root: string): string[] {
  const here = resolve(root).toLowerCase();
  const parent = dirname(resolve(root));
  let names: string[];
  try {
    names = readdirSync(parent);
  } catch {
    return [];
  }
  const found: { dir: string; at: number }[] = [];
  for (const n of names) {
    const dir = join(parent, n);
    if (resolve(dir).toLowerCase() === here) continue;
    try {
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: string };
      if (pkg.name !== 'tomlin') continue;
      const models = join(dir, 'models');
      if (statSync(models).isDirectory()) found.push({ dir: models, at: statSync(dir).mtimeMs });
    } catch {
      // Not a copy of TOMLIN.
    }
  }
  return found.sort((a, b) => b.at - a.at).map(f => f.dir);
}

/** otherModelDirs, read without holding up the rest of TOMLIN. */
export async function otherModelDirsAsync(root: string): Promise<string[]> {
  const here = resolve(root).toLowerCase();
  const parent = dirname(resolve(root));
  let names: string[];
  try {
    names = await readdir(parent);
  } catch {
    return [];
  }
  const found: { dir: string; at: number }[] = [];
  for (const n of names) {
    const dir = join(parent, n);
    if (resolve(dir).toLowerCase() === here) continue;
    try {
      const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')) as { name?: string };
      if (pkg.name !== 'tomlin') continue;
      const models = join(dir, 'models');
      if ((await stat(models)).isDirectory()) found.push({ dir: models, at: (await stat(dir)).mtimeMs });
    } catch {
      // Not a copy of TOMLIN.
    }
  }
  return found.sort((a, b) => b.at - a.at).map(f => f.dir);
}

/**
 * Cached for a minute: the Models page and every Connect ask, and a folder listing costs a few disk reads. Only the
 * first ask reads while the caller waits; once a minute has passed, the list kept is given and read again in the
 * background, so no later ask waits on a disk another program holds.
 */
export function cachedOtherModelDirs(root: string): () => string[] {
  let at = 0;
  let dirs: string[] | null = null;
  let reading = false;
  return () => {
    if (dirs === null) {
      dirs = otherModelDirs(root);
      at = Date.now();
    } else if (Date.now() - at > 60_000 && !reading) {
      reading = true;
      void otherModelDirsAsync(root)
        .then(d => {
          dirs = d;
          at = Date.now();
        }, () => undefined)
        .finally(() => {
          reading = false;
        });
    }
    return dirs;
  };
}
