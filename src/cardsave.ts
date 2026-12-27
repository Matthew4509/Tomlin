// Saving a character or location card (src/server/cards.ts): which saves are refused, and a rename that never leaves a
// card's folder without its card. Kept out of src/server so the tests can run it.
import { randomBytes } from 'node:crypto';
import { rename } from 'node:fs/promises';
import { inFileTurn } from './atomic.ts';
import type { Card } from './cards.ts';
import { notSaved } from './log.ts';

/**
 * Why a save of `card` is refused, or the card it renames. `all`: the project's cards now; `was`: the name the window
 * opened (none for a new card). A window whose card was removed in another window is told so (third audit CR06), not
 * left to bring it back as a new card past the "there is one already" check.
 */
export function saveCheck<C extends Pick<Card, 'kind' | 'name'>>(all: C[], card: Pick<Card, 'kind' | 'name'>, was: unknown): { error: string; status: number } | { was: C | undefined } {
  // A new card (no `was`, as "+ Character" sends) never writes over one of that name: a second window or the same name
  // typed again would lose the first card's words, avoid words and ticks.
  if (typeof was !== 'string' && all.some(c => c.kind === card.kind && c.name === card.name)) return { status: 409, error: `There is a ${card.kind} called "${card.name}" already. Open it to change it, or pick another name.` };
  const opened = typeof was === 'string' ? all.find(c => c.kind === card.kind && c.name === was) : undefined;
  if (typeof was === 'string' && !opened) return { status: 409, error: `"${was}" was removed in another window, so this was not saved. Close it and press + to make it again.` };
  const renamed = opened && opened.name !== card.name ? opened : undefined;
  // One name across characters and locations, so @Name means one card.
  if (all.some(c => c.name.toLowerCase() === card.name.toLowerCase() && c !== renamed && !(c.kind === card.kind && c.name === card.name))) return { status: 409, error: `"${card.name}" is taken already in this project. Pick another name.` };
  return { was: renamed };
}

/** One card save of a project at a time: two windows saving a new card of one name both passed the check (third audit CR05). */
export const inCardTurn = <T>(projectDir: string, job: () => Promise<T>): Promise<T> => inFileTurn(`cards:${projectDir.toLowerCase()}`, job);

/**
 * Renames a card's folder, then writes its card.json; when that write fails the folder goes back to its old name, so the
 * card is listed as it was (the folder kept the new name with the old card.json, which the list passes over: third audit
 * CR04). A change of letter case only goes by a passing name, as Windows sees one folder.
 */
export async function renameAndWrite(fromDir: string, toDir: string, write: () => Promise<unknown>): Promise<void> {
  const caseOnly = fromDir !== toDir && fromDir.toLowerCase() === toDir.toLowerCase();
  const move = async (a: string, b: string) => {
    if (!caseOnly) return rename(a, b);
    const passing = `${a}.renaming-${randomBytes(3).toString('hex')}`;
    await rename(a, passing);
    await rename(passing, b);
  };
  await move(fromDir, toDir);
  try {
    await write();
  } catch (e) {
    await move(toDir, fromDir).catch(notSaved('cards', fromDir));
    throw e;
  }
}
