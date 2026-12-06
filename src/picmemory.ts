// Picture models streamed into a node's memory ("Stream on demand", src/memmodels.ts): every file of the model lies in
// the folder in RAM (pictures/ inside it), nothing on the node's drive. A small record (held.json) says which models are
// held and by which files, so the picture registry reads them there (src/registry.ts inMemory) and they are let go as one:
// when the model was loaded and is unloaded, when it was never used for a while, when memory is needed, or at start (a
// restart empties it, so no half model is left looking installed).
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Registry } from './registry.ts';

/** A model streamed here and never loaded is let go after this long. */
export const UNUSED_MS = 30 * 60_000;

const RECORD = 'held.json';
type Held = Record<string, { files: string[]; at: number }>;

/** The folder a picture model's files lie in inside the memory folder `mem` (made when `make`). */
export function folder(mem: string, make = false): string {
  const dir = join(mem, 'pictures');
  if (make) mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** Where a file of that name lies (never a path the sender chose: the registry's own file name). */
export const pathOf = (mem: string, name: string): string => join(folder(mem), basename(name));

function read(mem: string): Held {
  try {
    const j = JSON.parse(readFileSync(join(folder(mem), RECORD), 'utf8')) as Held;
    return j && typeof j === 'object' ? j : {};
  } catch {
    return {};
  }
}

function write(mem: string, held: Held): void {
  const dir = folder(mem, true);
  const tmp = join(dir, `${RECORD}.tmp`);
  writeFileSync(tmp, JSON.stringify(held));
  renameSync(tmp, join(dir, RECORD));
}

/** The model ids held in memory now. */
export const heldIds = (mem: string | null): string[] => (mem ? Object.keys(read(mem)) : []);

/** The path of a held file of that name, or null when no held model has it (the registry still checks its size). */
export function heldPath(mem: string | null, name: string): string | null {
  if (!mem) return null;
  const n = basename(name);
  return Object.values(read(mem)).some(h => h.files.includes(n)) ? pathOf(mem, n) : null;
}

/** A picture model is whole in memory: said once every file of it has arrived. */
export function record(mem: string, id: string, files: string[], now = Date.now()): void {
  const held = read(mem);
  held[id] = { files: files.map(f => basename(f)), at: now };
  write(mem, held);
}

/** Lets go of one model: its record, and each of its files no other held model uses. Gives back the file names removed. */
export function release(mem: string, id: string): string[] {
  const held = read(mem);
  const mine = held[id];
  if (!mine) return [];
  delete held[id];
  const used = new Set(Object.values(held).flatMap(h => h.files));
  const gone: string[] = [];
  for (const f of mine.files) {
    if (used.has(f)) continue;
    try {
      rmSync(pathOf(mem, f), { force: true });
      rmSync(`${pathOf(mem, f)}.part`, { force: true });
      gone.push(f);
    } catch {
      // stays; the next sweep takes it
    }
  }
  write(mem, held);
  return gone;
}

/** At start: everything streamed before goes (also a half-sent model and its parts), so nothing half there looks installed. */
export function sweep(mem: string | null): number {
  if (!mem) return 0;
  const dir = folder(mem);
  let n = 0;
  try {
    for (const name of readdirSync(dir)) {
      rmSync(join(dir, name), { force: true, recursive: true });
      n++;
    }
  } catch {
    // no folder: nothing was held
  }
  return n;
}

/** Bytes of the memory folder the held pictures use (for the room a stream needs). */
export function bytesHeld(mem: string | null): number {
  if (!mem) return 0;
  const seen = new Set(Object.values(read(mem)).flatMap(h => h.files));
  let n = 0;
  for (const f of seen) {
    try {
      n += statSync(pathOf(mem, f)).size;
    } catch {
      // gone
    }
  }
  return n;
}

/**
 * Watches the held models: one that was loaded and is not now (its loan ended), or that nobody loaded for UNUSED_MS, is
 * let go. `loaded` is the picture model loaded or loading now (null: none). `now` is for tests. Gives back what was let go.
 */
export function watcher(o: { mem: () => string | null; loaded: () => string | null; busy?: () => boolean; letGo?: (id: string, files: string[]) => void; now?: () => number }) {
  const used = new Set<string>();
  const clock = o.now ?? Date.now;
  return {
    tick(): string[] {
      const mem = o.mem();
      if (!mem) return [];
      const held = read(mem);
      const loaded = o.loaded();
      const out: string[] = [];
      for (const [id, h] of Object.entries(held)) {
        if (loaded === id) {
          used.add(id);
          continue;
        }
        if (o.busy?.()) continue;
        if (used.has(id) || clock() - h.at > UNUSED_MS) {
          used.delete(id);
          const gone = release(mem, id);
          o.letGo?.(id, gone);
          out.push(id);
        }
      }
      for (const id of [...used]) if (!(id in held)) used.delete(id);
      return out;
    },
    /** Memory is needed: every held model that is not loaded now goes. True when something did. */
    makeRoom(): boolean {
      const mem = o.mem();
      if (!mem) return false;
      const loaded = o.loaded();
      let any = false;
      for (const id of Object.keys(read(mem))) {
        if (id === loaded) continue;
        used.delete(id);
        const gone = release(mem, id);
        o.letGo?.(id, gone);
        any = true;
      }
      return any;
    },
  };
}

/** Drops a model's record after its files were deleted by hand (a delete over the link). */
export function forget(mem: string | null, id: string): void {
  if (mem) release(mem, id);
}

/**
 * Where each file of picture model `id` goes when it is streamed into memory `mem`: a file whole on a drive of this PC stays
 * there (the drive's copy wins, nothing is sent for it), the others go to the memory folder. Null: not a picture model here.
 */
export function memDest(registry: Registry, mem: string, id: string): { name: string; path: string; bytes: number; have: boolean; sha256: string }[] | null {
  const m = registry.get(id);
  if (!m || m.kind !== 'image') return null;
  folder(mem, true);
  const size = (p: string) => statSync(p, { throwIfNoEntry: false })?.size;
  return m.files.map(f => {
    const name = registry.fileName(f);
    const drive = registry.filePath(m, f, false);
    const driveHas = size(drive) === f.bytes;
    const inMem = pathOf(mem, name);
    return { name, path: driveHas ? drive : inMem, bytes: f.bytes, have: driveHas || size(inMem) === f.bytes, sha256: f.sha256 };
  });
}
