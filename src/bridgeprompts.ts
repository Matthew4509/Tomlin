// The prompts the Bridge's Prompts page kept (<bridge data>/prompts.json), brought into the prompt library
// (src/notes.ts, Snippets (global)) so they live on in TOMLIN's own data whether or not the Bridge is there.
// Read here directly, not through the Bridge's code, and never changed or deleted: the file stays as it was, a backup.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Incoming } from './notes.ts';

/** Where the Bridge keeps its prompts: BRIDGE_DATA when set (as src/server/bridge.ts sets it), else <data>/bridge. */
export function bridgePromptsFile(data: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(env.BRIDGE_DATA ?? join(data, 'bridge'), 'prompts.json');
}

/**
 * The file's prompts, each with its category's name as the subject. Null when there is no file. Throws, saying so,
 * when it cannot be read or is damaged (it is then left alone and tried again next time).
 */
export async function readBridgePrompts(file: string): Promise<Incoming[] | null> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error(`The Bridge's prompts could not be read: ${(e as Error).message}`);
  }
  let d: unknown;
  try {
    d = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  } catch {
    throw new Error("The Bridge's prompts file is damaged, so nothing was brought in from it. It is left as it is.");
  }
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error("The Bridge's prompts file is damaged, so nothing was brought in from it. It is left as it is.");
  const o = d as { categories?: unknown; prompts?: unknown };
  const cats = Array.isArray(o.categories) ? (o.categories as { id?: unknown; name?: unknown }[]) : [];
  const names = new Map(cats.map(c => [String(c?.id ?? ''), String(c?.name ?? '')]));
  const prompts = Array.isArray(o.prompts) ? (o.prompts as { id?: unknown; title?: unknown; text?: unknown; category?: unknown }[]) : [];
  return prompts
    .filter(p => p && typeof p === 'object' && typeof p.text === 'string')
    .map(p => ({ id: typeof p.id === 'string' ? p.id : '', title: typeof p.title === 'string' ? p.title : '', text: p.text as string, subject: names.get(String(p.category ?? '')) ?? '' }));
}
