// The reject folder: work the final check sent back is set aside in rejected/<date and time>/ inside the project folder,
// with a note saying why, so the person can look at it later. Nothing is ever deleted: each file is copied there as it
// was (keeping its folders), and the redo then writes over the working copy, so the pages that link to it keep working.
// Tested in test/rejects.test.ts.
import { copyFile, mkdir, readFile, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { stamp } from './folders.ts';
import { writeAtomic } from './atomic.ts';
import * as ws from './workspace.ts';

export const REJECTED = 'rejected';

/** The reject folder for a check made at `now`, from the project folder: "rejected/2026-12-17-1030". */
export const rejectFolder = (now = new Date()) => `${REJECTED}/${stamp(now)}`;

const there = (full: string) => stat(full).then(s => s.isFile(), () => false);

/**
 * Sets an item's files aside in `folder` (rejectFolder) inside the project at `root`, and adds a section to the
 * folder's why.md: the item, when, why, the brief it was done to and the files kept. A file that is not there is named
 * in `missing`; a name already used in the folder (the same file sent back twice in one minute) gets " (2)" before its
 * ending. Never deletes or moves anything.
 */
export async function rejectFiles(root: string, folder: string, files: string[], o: { n: number; title: string; why: string; brief: string; by: string; redo: number; of: number; now?: Date }): Promise<{ kept: string[]; missing: string[] }> {
  const kept: string[] = [];
  const missing: string[] = [];
  for (const rel of files) {
    const from = await ws.inside(root, rel, false);
    if (!from || !(await there(from))) {
      missing.push(rel);
      continue;
    }
    let to = `${folder}/${rel}`;
    for (let k = 2; await ws.inside(root, to, false).then(p => !!p && there(p)); k++) to = `${folder}/${rel.replace(/(\.[^./]+)?$/, ` (${k})$1`)}`;
    const full = await ws.inside(root, to, false);
    if (!full) {
      missing.push(rel);
      continue;
    }
    await mkdir(dirname(full), { recursive: true });
    await copyFile(from, full);
    kept.push(to);
  }
  const note = await ws.inside(root, `${folder}/why.md`, false);
  if (note) {
    const was = await readFile(note, 'utf8').catch(() => '');
    // This PC's own time, as the folder's name has it: "2026-12-17 10:30".
    const at = stamp(o.now ?? new Date()).replace(/^(\d{4}-\d{2}-\d{2})-(\d\d)(\d\d)$/, '$1 $2:$3');
    const section = [
      `## Item ${o.n + 1}: ${o.title}`,
      '',
      `Sent back by ${o.by} on ${at}, redo ${o.redo} of ${o.of}.`,
      '',
      `Why: ${o.why}`,
      '',
      `The brief it was done to: ${o.brief.replace(/\s+/g, ' ').trim()}`,
      '',
      kept.length ? `Kept here: ${kept.map(k => k.slice(folder.length + 1)).join(', ')}` : 'No file of it was there to keep.',
      ...(missing.length ? ['', `Not found, so not kept: ${missing.join(', ')}`] : []),
    ].join('\n');
    await mkdir(dirname(note), { recursive: true });
    await writeAtomic(note, `${was ? `${was.replace(/\s+$/, '')}\n\n` : '# Rejected work\n\nWork the final check sent back to be done again. Nothing here is used by the project; it is kept for you to look at.\n\n'}${section}\n`);
  }
  return { kept, missing };
}
