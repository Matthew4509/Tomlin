// Checks every model file on the PC it runs on, and writes what it found as a plain-words report. Run it on each PC:
//   node tools/model-audit.ts                  headers, sizes, parts and left-overs (quick: only headers are read)
//   node tools/model-audit.ts --hash           also the SHA-256 of each file whose hash TOMLIN knows, or that is on TOMLIN's
//                                              list of published files (registry/hashes/hf-hashes.json) (slow: every byte)
//   node tools/model-audit.ts --out <file>     where the report goes (else model-audit-<PC name>-<date>.md here)
// It only reads. Nothing is written, moved, renamed or deleted, except its own report file. It runs at low priority, so
// the PC stays usable. TOMLIN_HOME points it at another home, as it does TOMLIN.
//
// Where it looks: the models folder TOMLIN keeps models in now and those it used before (models-home.txt), the other
// folders named in models-folder.txt, the models folders of copies of TOMLIN beside this one, and on every drive the PC
// can see: TOMLIN\models, TOMLIN\torrents, TOMLIN\Model store, TOMLIN\backups and any TOMLIN\bad-files-* folder (a
// move or a hand clean-up may have left parts there).
//
// What it checks: a split model has every part, in one folder (parts found in another folder are named, so they can be
// put back together); each .gguf starts with "GGUF", its header's split numbers match its name, and the file is long
// enough for the tensors its header lists (a copy or download that stopped short shows here without reading every
// byte); empty and tiny parts; left-over .part, .!qB, .tmp and similar files; the same model in two places; sizes and,
// with --hash, SHA-256 against what TOMLIN wrote down when it downloaded or backed up a file, and against every published
// version of it on TOMLIN's list (src/hfhashes.ts: read from disk, never looked up online). A file not on that list is
// fine (LM Studio's, or any other source): it is said to be not on the list, never counted as a fault.
import { createHash } from 'node:crypto';
import { createReadStream, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { open, writeFile } from 'node:fs/promises';
import { constants, hostname, setPriority } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { backupsDirOf, driveListFrom, BACKUPS_JSON } from '../src/backups.ts';
import { gbOrMb } from '../src/bytes.ts';
import { checkPublished, shippedHashes, verdictWords, type HashIndex, type HfVerdict } from '../src/hfhashes.ts';
import { OLD_STORE_FOLDER, STORE_FOLDER } from '../src/dlqueue.ts';
import { TYPE_SIZE } from '../src/gguf.ts';
import { resolveHome } from '../src/keep.ts';
import { plainModelName, splitPart } from '../src/llama.ts';
import { DRIVE_PARENT, ModelsHome } from '../src/modelhome.ts';
import { linesOf } from '../src/models.ts';
import { otherModelDirs } from '../src/oldcopies.ts';
import type { RegistryModel } from '../src/registry.ts';
import { videoRegistryModels } from '../src/videomodels.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MB = 2 ** 20;

// ---- The pure parts (tested in test/model-audit.test.ts) ----

/** One file found: where, its size and when it last changed. */
export interface Found { path: string; dir: string; name: string; bytes: number; at: number }

/** One thing wrong. `bad`: true for a fault (the model will not load, or a copy is damaged), false for one worth a look. */
export interface Fault { model: string; folder: string; fault: string; todo: string; bad: boolean; paths: string[] }

/** Files that are models, or parts of models: chat (.gguf), picture and helper models (.onnx, .safetensors). */
export const isModelFile = (name: string): boolean => /\.(gguf|onnx|onnx_data|onnx\.data|safetensors)$/i.test(name);

/** The ending of a left-over file (a copy, download or save that did not finish), or null for any other name. */
export function strayEnd(name: string): string | null {
  const m = /\.(part|!qb|tmp|temp|partial|crdownload|download|failed|repair|old|bak)$/i.exec(name);
  return m ? m[0] : null;
}

/** The file a left-over would have become: "x.gguf.part" -> "x.gguf"; a save's "x.gguf.1234-ab12cd34.tmp" -> "x.gguf". */
export function strayTarget(name: string): string {
  const end = strayEnd(name);
  if (!end) return name;
  return name.slice(0, -end.length).replace(/\.\d+-[0-9a-f]{8}$/i, '');
}

/** A left-over worth naming: one that was (or held) a model, or a big one (small .tmp files of settings are left out). */
export const strayWorthIt = (f: Found): boolean => strayEnd(f.name) !== null && (isModelFile(strayTarget(f.name)) || f.bytes >= MB);

/** A split model as found: its name, how many parts it should have, and which parts each folder holds. */
export interface SplitSet { model: string; of: number; byDir: Map<string, Map<number, Found>> }

const lower = (p: string) => resolve(p).toLowerCase();

/** The split .gguf models among `files`, grouped by name and part count, across every folder. */
export function splitSets(files: Found[]): SplitSet[] {
  const sets = new Map<string, SplitSet>();
  for (const f of files) {
    if (strayEnd(f.name) || !/\.gguf$/i.test(f.name)) continue;
    const sp = splitPart(f.name);
    if (!sp) continue;
    const key = `${sp.base.toLowerCase()}|${sp.of}`;
    const s = sets.get(key) ?? { model: sp.base, of: sp.of, byDir: new Map() };
    const d = lower(f.dir);
    const parts = s.byDir.get(d) ?? new Map<number, Found>();
    parts.set(sp.part, f);
    s.byDir.set(d, parts);
    sets.set(key, s);
  }
  return [...sets.values()];
}

/** Parts 1..of not in `have`. */
export const missingParts = (of: number, have: Iterable<number>): number[] => {
  const h = new Set(have);
  return Array.from({ length: of }, (_, i) => i + 1).filter(p => !h.has(p));
};

const two = (n: number) => String(n).padStart(2, '0');
/** A time as this PC's clock shows it: "2026-12-10 12:14". */
export const when = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

/** The day `ms` falls on by this PC's clock ("2026-12-10"): the report's title and file name. */
export const reportDate = (ms = Date.now()): string => when(ms).slice(0, 10);

/** A folder files were set aside in by hand (bad-files-<date>). */
export const setAside = (dir: string): boolean => /[\\/]bad-files[^\\/]*([\\/]|$)/i.test(dir);

const dirOf = (parts: Map<number, Found>): string => [...parts.values()][0].dir;
const list = (ns: number[]) => (ns.length === 1 ? `part ${ns[0]}` : `parts ${ns.join(', ')}`);

/**
 * The faults of the split models: parts missing from the folder that holds the others, with where else each one is (so
 * it can be put back), parts of a model that is whole somewhere else, and parts whose number is past the count.
 */
export function setFaults(sets: SplitSet[], damaged: Set<string> = new Set()): Fault[] {
  const out: Fault[] = [];
  for (const s of sets) {
    const dirs = [...s.byDir.values()];
    const whole = dirs.filter(p => missingParts(s.of, p.keys()).length === 0);
    for (const parts of dirs) {
      const past = [...parts.keys()].filter(n => n > s.of);
      if (past.length) out.push({ model: s.model, folder: dirOf(parts), fault: `Its name says ${s.of} parts, but ${list(past)} is here too.`, todo: 'A file name was changed by hand, or two downloads were mixed: look at it before using the model.', bad: true, paths: past.map(n => parts.get(n)!.path) });
    }
    if (whole.length) {
      // Whole in a folder: parts of it anywhere else are left-overs (a move or copy that stopped part-way).
      for (const parts of dirs) {
        if (whole.includes(parts)) continue;
        const files = [...parts.values()];
        const wholeDir = dirOf(whole[0]);
        const sizes = files.map(f => {
          const sp = splitPart(f.name)!;
          const there = whole[0].get(sp.part);
          return `part ${sp.part}: ${gbOrMb(f.bytes)}${there ? (there.bytes === f.bytes ? ' (same size as there)' : ` (there: ${gbOrMb(there.bytes)})`) : ''}`;
        });
        out.push({ model: s.model, folder: dirOf(parts), fault: `Left-over ${list([...parts.keys()].sort((a, b) => a - b))} of ${s.of}; the whole model is in ${wholeDir}. ${sizes.join('; ')}.`, todo: `Nothing loads from here (part 1 missing or parts missing). Once the copy in ${wholeDir} is known to be good (--hash, or it loads), these can be deleted.`, bad: false, paths: files.map(f => f.path) });
      }
      continue;
    }
    // Whole nowhere: one row for the model, naming which folder holds which parts and where each missing part is.
    const have = new Set(dirs.flatMap(p => [...p.keys()]));
    const nowhere = missingParts(s.of, have);
    const main = dirs.slice().sort((a, b) => (b.has(1) ? 1 : 0) - (a.has(1) ? 1 : 0) || b.size - a.size)[0];
    const lacking = missingParts(s.of, main.keys());
    const found: string[] = [];
    for (const p of lacking) {
      const at = dirs.filter(d => d !== main && d.has(p)).map(d => d.get(p)!);
      if (at.length) found.push(`part ${p} is in ${at.map(f => `${f.dir} (${gbOrMb(f.bytes)}; ${damaged.has(lower(f.path)) ? 'its header shows it is damaged' : 'its header and length look right'}${setAside(f.dir) ? '; it was set aside there, perhaps as damaged' : ''})`).join(' and ')}`);
    }
    const fault = `${list(lacking)} of ${s.of} missing here (${main.size} of ${s.of} present).` + (found.length ? ` On this PC, ${found.join('; ')}.` : '') + (nowhere.length ? ` ${list(nowhere)} not found anywhere on this PC.` : '');
    const todo = nowhere.length
      ? `It cannot load. Look on the other PCs for ${list(nowhere)}; else download the model again (Download checks every file's SHA-256).${found.length ? ' The parts found elsewhere can be copied beside the others first.' : ''}`
      : `Copy ${found.length > 1 ? 'those parts' : 'that part'} back beside the others in ${dirOf(main)} (copy, do not move, until it loads), then run this again with --hash${found.some(t => t.includes('set aside')) ? ' (a part from a set-aside folder may be the reason it was set aside: if its SHA-256 is not known or does not match, download the model again)' : ''}; or download the model again.`;
    out.push({ model: s.model, folder: dirOf(main), fault, todo, bad: true, paths: dirs.flatMap(p => [...p.values()].map(f => f.path)) });
  }
  return out;
}

/** Empty files, and parts or models under 1 MB (a part 1 can be small: it may hold only the header). */
export function tinyFaults(files: Found[]): Fault[] {
  const out: Fault[] = [];
  for (const f of files) {
    if (strayEnd(f.name) || !isModelFile(f.name)) continue;
    const sp = splitPart(f.name);
    if (f.bytes === 0) out.push({ model: plainModelName(f.name), folder: f.dir, fault: `${f.name} is empty (0 bytes).`, todo: 'A copy or download that never started writing. Delete it and copy or download that file again.', bad: true, paths: [f.path] });
    else if (f.bytes < MB && /\.gguf$/i.test(f.name) && !(sp && sp.part === 1)) out.push({ model: plainModelName(f.name), folder: f.dir, fault: `${f.name} is only ${f.bytes.toLocaleString('en-GB')} bytes.`, todo: 'Far too small for a model or a part of one: copy or download that file again.', bad: true, paths: [f.path] });
  }
  return out;
}

/** What TOMLIN wrote down about a file (by name, lower case): its size and SHA-256, and where that was written. */
export interface Known { bytes?: number; sha256?: string; from: string }

/** Left-over files: what they would have become, and whether that file is whole somewhere. */
export function strayFaults(files: Found[], known: Map<string, Known[]> = new Map()): Fault[] {
  const out: Fault[] = [];
  // qBittorrent's unfinished files: one row a folder (a torrent of 48 parts is one download, not 48 faults).
  const torrents = new Map<string, Found[]>();
  for (const f of files) if (strayWorthIt(f) && strayEnd(f.name)!.toLowerCase() === '.!qb') torrents.set(lower(f.dir), [...(torrents.get(lower(f.dir)) ?? []), f]);
  for (const fs of torrents.values()) {
    const latest = when(Math.max(...fs.map(f => f.at)));
    const names = fs.length <= 3 ? fs.map(f => `${f.name} (${gbOrMb(f.bytes)})`).join(', ') : `${fs[0].name} ... ${fs[fs.length - 1].name}`;
    out.push({ model: /\.gguf$/i.test(strayTarget(fs[0].name)) ? plainModelName(strayTarget(fs[0].name)) : basename(fs[0].dir), folder: fs[0].dir, fault: `${fs.length} unfinished torrent file${fs.length === 1 ? '' : 's'} (.!qB), ${gbOrMb(fs.reduce((n, f) => n + f.bytes, 0))} in all, last changed ${latest}: ${names}.`, todo: 'qBittorrent is still downloading these, or stopped. Finish or remove the torrent in qBittorrent, not by hand. Nothing here is used by TOMLIN until it is whole and checked.', bad: false, paths: fs.map(f => f.path) });
  }
  for (const f of files) {
    if (!strayWorthIt(f)) continue;
    const target = strayTarget(f.name);
    const end = strayEnd(f.name)!.toLowerCase();
    if (end === '.!qb') continue;
    const done = files.filter(x => x !== f && !strayEnd(x.name) && x.name.toLowerCase() === target.toLowerCase());
    const want = known.get(target.toLowerCase())?.find(k => k.bytes)?.bytes;
    const size = `${gbOrMb(f.bytes)}${want ? ` of ${gbOrMb(want)} (${Math.floor((f.bytes / want) * 100)}%)` : ''}, last changed ${when(f.at)}`;
    const whole = done.find(x => !want || x.bytes === want);
    let todo: string;
    if (end === '.failed') todo = 'Set aside because its SHA-256 did not match. Delete it, and get the file again.';
    else if (whole) todo = `The whole file is at ${whole.path} (${gbOrMb(whole.bytes)}): this is the remains of a copy that finished or was started again. It can be deleted once that file is known to be good.`;
    else todo = 'An unfinished copy or download. Resume it from TOMLIN (the same copy or download again), or delete it. It is never listed as a model.';
    out.push({ model: plainModelName(target), folder: f.dir, fault: `Left-over ${f.name}: ${size}.`, todo, bad: false, paths: [f.path] });
  }
  return out;
}

const isBackupDir = (dir: string) => /\\TOMLIN\\backups(\\|$)/i.test(dir);

/**
 * The same model in two or more places (backups left out: they are copies on purpose). A split model counts when it is
 * whole in each place; a single file by its name. Sizes that differ mean one of them is damaged or a different build.
 */
export function duplicateFaults(files: Found[], sets: SplitSet[]): Fault[] {
  const out: Fault[] = [];
  const byName = new Map<string, Found[]>();
  for (const f of files) {
    if (strayEnd(f.name) || !isModelFile(f.name) || splitPart(f.name) || isBackupDir(f.dir)) continue;
    const k = f.name.toLowerCase();
    byName.set(k, [...(byName.get(k) ?? []), f]);
  }
  const singles = [...byName.values()].flatMap(sameCopies);
  for (const same of singles) {
    if (same.length < 2) continue;
    const equal = same.every(f => f.bytes === same[0].bytes);
    out.push({ model: plainModelName(same[0].name), folder: same.map(f => f.dir).join('; '), fault: `${same[0].name} is in ${same.length} places: ${same.map(f => `${f.dir} (${gbOrMb(f.bytes)}, ${f.bytes.toLocaleString('en-GB')} bytes)`).join('; ')}. ${equal ? 'Same size.' : 'Sizes differ.'}`, todo: (equal ? 'TOMLIN uses the first one it finds. One copy can go once the other is known to be good (--hash).' : 'At least one is damaged or another build: run again with --hash, keep the one that matches, delete the other.') + asideNote(same.map(f => f.dir)), bad: !equal, paths: same.map(f => f.path) });
  }
  for (const s of sets) {
    const whole = [...s.byDir.values()].filter(p => missingParts(s.of, p.keys()).length === 0 && !isBackupDir(dirOf(p)));
    if (whole.length < 2) continue;
    const total = (p: Map<number, Found>) => [...p.values()].filter(f => (splitPart(f.name)?.part ?? 0) <= s.of).reduce((n, f) => n + f.bytes, 0);
    const equal = whole.every(p => total(p) === total(whole[0]));
    out.push({ model: s.model, folder: whole.map(dirOf).join('; '), fault: `Whole in ${whole.length} places: ${whole.map(p => `${dirOf(p)} (${gbOrMb(total(p))})`).join('; ')}. ${equal ? 'Same size.' : 'Sizes differ.'}`, todo: (equal ? 'TOMLIN uses the first one it finds. One copy can go once the other is known to be good (--hash).' : 'At least one is damaged or another build: run again with --hash, keep the one that matches.') + asideNote(whole.map(dirOf)), bad: !equal, paths: whole.flatMap(p => [...p.values()].map(f => f.path)) });
  }
  return out;
}

/**
 * Files of one name split into the groups that are copies of one file: the same size, or in folders of the same name
 * (C:\TOMLIN\models and D:\TOMLIN\models), or one set aside. Two models' own model.safetensors or mmproj-F16.gguf
 * (each in its model's folder, sizes apart) are not copies of each other.
 */
function sameCopies(named: Found[]): Found[][] {
  const top = named.map((_, i) => i);
  const root = (i: number): number => (top[i] === i ? i : (top[i] = root(top[i])));
  const parent = (f: Found) => basename(f.dir).toLowerCase();
  for (let i = 0; i < named.length; i++) for (let j = i + 1; j < named.length; j++) {
    const a = named[i];
    const b = named[j];
    if (a.bytes === b.bytes || parent(a) === parent(b) || setAside(a.dir) || setAside(b.dir)) top[root(j)] = root(i);
  }
  const groups = new Map<number, Found[]>();
  named.forEach((f, i) => groups.set(root(i), [...(groups.get(root(i)) ?? []), f]));
  return [...groups.values()];
}

/** Said when one of the places is a folder files were set aside in. */
const asideNote = (dirs: string[]): string => {
  const aside = dirs.filter(setAside);
  return aside.length ? ` The copy in ${aside.join(' and ')} was set aside, perhaps as damaged: delete neither until --hash has shown which is good.` : '';
};

/**
 * A file name many models use for their own file (model.safetensors, diffusion_pytorch_model.fp16.safetensors,
 * mmproj-F16.gguf, model.onnx): a record of that name may be another model's, so it is not held against this file.
 */
export const sharedName = (name: string): boolean =>
  /^(?:diffusion_pytorch_model|pytorch_model|model|adapter_model|text_encoder(?:_\d)?|vae|unet|encoder_model|decoder_model(?:_merged)?|mmproj(?:-model)?)(?:[-_.](?:f16|f32|bf16|fp16|fp32|q\d\w*|\d{5}-of-\d{5}))*\.(?:gguf|onnx|onnx_data|onnx\.data|safetensors)$/i.test(name);

/** Each file's size against what TOMLIN wrote down for that file name (not for a name many models share). */
export function sizeFaults(files: Found[], known: Map<string, Known[]>): Fault[] {
  const out: Fault[] = [];
  for (const f of files) {
    if (strayEnd(f.name) || !isModelFile(f.name) || f.bytes === 0 || sharedName(f.name)) continue;
    const ks = (known.get(f.name.toLowerCase()) ?? []).filter(k => k.bytes !== undefined);
    if (!ks.length || ks.some(k => k.bytes === f.bytes)) continue;
    const k = ks[0];
    out.push({ model: plainModelName(f.name), folder: f.dir, fault: `${f.name} is ${f.bytes.toLocaleString('en-GB')} bytes; ${k.from} says ${k.bytes!.toLocaleString('en-GB')} (${f.bytes < k.bytes! ? 'short by' : 'longer by'} ${gbOrMb(Math.abs(k.bytes! - f.bytes))}).`, todo: f.bytes < k.bytes! ? 'Cut short: a copy or download that stopped. Copy or download that file again.' : 'Not the file that was downloaded (or a different build of it). Download it again if the model will not load.', bad: f.bytes < k.bytes!, paths: [f.path] });
  }
  return out;
}

// ---- Reading a file's header ----

/** A reader over the start of a file, 1 MB at a time; steps over long lists without reading them. */
class HeadReader {
  pos = 0;
  private buf = Buffer.alloc(0);
  private from = 0;
  private fh: import('node:fs/promises').FileHandle;
  private size: number;
  constructor(fh: import('node:fs/promises').FileHandle, size: number) {
    this.fh = fh;
    this.size = size;
  }
  private async have(n: number): Promise<number> {
    if (this.pos + n > this.size) throw new Error('the file ends inside its header');
    if (this.pos >= this.from && this.pos + n <= this.from + this.buf.length) return this.pos - this.from;
    const len = Math.min(Math.max(n, MB), this.size - this.pos);
    const b = Buffer.alloc(len);
    const { bytesRead } = await this.fh.read(b, 0, len, this.pos);
    if (bytesRead < n) throw new Error('the file could not be read');
    this.buf = b.subarray(0, bytesRead);
    this.from = this.pos;
    return 0;
  }
  async bytes(n: number): Promise<Buffer> { const i = await this.have(n); this.pos += n; return this.buf.subarray(i, i + n); }
  async u32(): Promise<number> { return (await this.bytes(4)).readUInt32LE(0); }
  async u64(): Promise<number> { return Number((await this.bytes(8)).readBigUInt64LE(0)); }
  skip(n: number): void {
    if (!(n >= 0) || this.pos + n > this.size) throw new Error('the file ends inside its header');
    this.pos += n;
  }
  async str(): Promise<string> {
    const n = await this.u64();
    if (n > MB) throw new Error('a header text is far too long (damaged header)');
    return (await this.bytes(n)).toString('utf8');
  }
}

/** Bytes of each GGUF value type (8, text, and 9, list, are read apart). */
const VALUE_BYTES: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };

/** What a .gguf file's header says: its split numbers, and the bytes its tensors need (null: a type not known here). */
export interface GgufFacts { splitNo?: number; splitCount?: number; need: number; needKnown: boolean }

/**
 * Reads a .gguf header and tensor list (not the weights). The tensor list gives each tensor's place in the file, so
 * the bytes the file must have are known: a file shorter than that was cut short. Throws, in plain words, on a file
 * that is not GGUF or whose header is damaged. (src/gguf.ts reads the header for loading, but not the tensors' places.)
 */
export async function ggufFacts(path: string): Promise<GgufFacts> {
  const size = statSync(path).size;
  const fh = await open(path, 'r');
  try {
    const r = new HeadReader(fh, size);
    const magic = (await r.bytes(4)).toString('latin1');
    if (magic !== 'GGUF') throw new Error(`it does not start with "GGUF" (it starts with ${JSON.stringify(magic)})`);
    const version = await r.u32();
    if (version < 2 || version > 3) throw new Error(`its header says GGUF version ${version}, which is not a real one`);
    const tensors = await r.u64();
    const count = await r.u64();
    if (count > 100_000 || tensors > 1_000_000) throw new Error('its header claims far more entries than any model has');
    const facts: GgufFacts = { need: 0, needKnown: true };
    let align = 32;
    for (let k = 0; k < count; k++) {
      const key = await r.str();
      const type = await r.u32();
      if (type === 8) { r.skip(await r.u64()); continue; }
      if (type === 9) {
        const item = await r.u32();
        const n = await r.u64();
        if (n > 4_000_000) throw new Error('its header claims a list longer than any model has');
        if (item === 8) for (let i = 0; i < n; i++) r.skip(await r.u64());
        else if (VALUE_BYTES[item]) r.skip(n * VALUE_BYTES[item]);
        else throw new Error(`its header has a list of unknown type ${item}`);
        continue;
      }
      const b = VALUE_BYTES[type];
      if (!b) throw new Error(`its header has a value of unknown type ${type}`);
      const v = await r.bytes(b);
      const num = b === 1 ? v.readUInt8(0) : b === 2 ? v.readUInt16LE(0) : b === 4 ? v.readUInt32LE(0) : Number(v.readBigUInt64LE(0));
      if (key === 'split.no') facts.splitNo = num;
      else if (key === 'split.count') facts.splitCount = num;
      else if (key === 'general.alignment' && num > 0) align = num;
    }
    let end = 0;
    for (let t = 0; t < tensors; t++) {
      await r.str();
      const nd = await r.u32();
      if (nd > 8) throw new Error('a tensor in its list has too many dimensions (damaged header)');
      let values = 1;
      for (let i = 0; i < nd; i++) values *= await r.u64();
      const type = await r.u32();
      const offset = await r.u64();
      const ts = TYPE_SIZE[type];
      if (!ts) facts.needKnown = false;
      end = Math.max(end, offset + (ts ? Math.ceil(values / ts[1]) * ts[0] : 1));
    }
    const dataStart = Math.ceil(r.pos / align) * align;
    facts.need = tensors > 0 ? dataStart + end : r.pos;
    return facts;
  } finally {
    await fh.close();
  }
}

/** A .safetensors file's length as its header says (8 bytes, the header, then the data); throws on a damaged one. */
export async function safetensorsNeed(path: string): Promise<number> {
  const size = statSync(path).size;
  const fh = await open(path, 'r');
  try {
    const r = new HeadReader(fh, size);
    const n = await r.u64();
    if (n < 2 || n > 200 * MB || 8 + n > size) throw new Error('its header length is not possible (damaged or not a safetensors file)');
    const head = JSON.parse((await r.bytes(n)).toString('utf8')) as Record<string, { data_offsets?: [number, number] }>;
    let end = 0;
    for (const [k, v] of Object.entries(head)) if (k !== '__metadata__' && Array.isArray(v?.data_offsets)) end = Math.max(end, Number(v.data_offsets[1]));
    return 8 + n + end;
  } finally {
    await fh.close();
  }
}

/** The faults its header shows: not GGUF, damaged, cut short, or split numbers that do not match its name. */
export async function headerFaults(f: Found): Promise<Fault[]> {
  if (f.bytes === 0 || strayEnd(f.name)) return [];
  const model = plainModelName(f.name);
  const at = { model, folder: f.dir, paths: [f.path] };
  try {
    if (/\.safetensors$/i.test(f.name)) {
      const need = await safetensorsNeed(f.path);
      if (f.bytes < need) return [{ ...at, fault: `${f.name} is ${gbOrMb(f.bytes)}, but its header needs ${gbOrMb(need)} (${(need - f.bytes).toLocaleString('en-GB')} bytes short).`, todo: 'Cut short: a copy or download that stopped. Copy or download it again.', bad: true }];
      return [];
    }
    if (!/\.gguf$/i.test(f.name)) return [];
    const g = await ggufFacts(f.path);
    const out: Fault[] = [];
    if (f.bytes < g.need) out.push({ ...at, fault: `${f.name} is ${gbOrMb(f.bytes)}, but the tensors its header lists need ${g.needKnown ? '' : 'at least '}${gbOrMb(g.need)} (${(g.need - f.bytes).toLocaleString('en-GB')} bytes short).`, todo: 'Cut short: a copy or download that stopped, or was resumed wrongly. Copy or download that file again.', bad: true });
    const sp = splitPart(f.name);
    if (sp && g.splitCount !== undefined && (g.splitCount !== sp.of || g.splitNo !== sp.part - 1)) {
      out.push({ ...at, fault: `${f.name}: its header says part ${(g.splitNo ?? -1) + 1} of ${g.splitCount}, its name says part ${sp.part} of ${sp.of}.`, todo: 'Renamed by hand or mixed with another download: it will not load as named. Download that part again.', bad: true });
    }
    if (!sp && g.splitCount !== undefined && g.splitCount > 1) {
      out.push({ ...at, fault: `${f.name}: its header says it is part ${(g.splitNo ?? 0) + 1} of ${g.splitCount}, but its name is not a split name.`, todo: 'Renamed by hand: give it its "-0000N-of-0000M" name back beside its other parts, or download the model again.', bad: true });
    }
    return out;
  } catch (e) {
    return [{ ...at, fault: `${f.name}: ${(e as Error).message}.`, todo: 'Damaged, or not a model file. Copy or download it again.', bad: true }];
  }
}

// ---- Where to look, and what TOMLIN wrote down ----

/** The drive letters this PC has now ("C:" ...), Windows only. */
function drivesHere(): string[] {
  if (process.platform !== 'win32') return [];
  const out: string[] = [];
  for (let c = 67; c <= 90; c++) {
    const d = `${String.fromCharCode(c)}:`;
    try {
      if (statSync(`${d}\\`).isDirectory()) out.push(d);
    } catch {
      // Not there.
    }
  }
  return out;
}

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** Every folder to walk, with why it is looked at (each once). */
export function foldersToScan(home = resolveHome(), drives = drivesHere()): { dir: string; why: string }[] {
  const out: { dir: string; why: string }[] = [];
  const add = (dir: string, why: string) => {
    if (!dir || out.some(o => lower(o.dir) === lower(dir))) return;
    out.push({ dir: resolve(dir), why });
  };
  const mh = new ModelsHome(join(home.home, 'models-home.txt'), home.models);
  add(mh.dir(), 'TOMLIN keeps models here now');
  for (const d of mh.others()) add(d, 'a models folder TOMLIN used before (still read)');
  let named: string[] = [];
  try {
    named = linesOf(readFileSync(home.modelsFile, 'utf8'));
  } catch {
    named = linesOf(process.env.TOMLIN_MODELS);
  }
  for (const d of named) add(d, 'an other folder named in models-folder.txt');
  add(join(ROOT, 'models'), 'the models folder in this app folder');
  for (const d of otherModelDirs(ROOT)) add(d, 'a copy of TOMLIN beside this one');
  for (const name of safeList(home.home)) if (/^bad-files/i.test(name)) add(join(home.home, name), 'files set aside');
  for (const drive of drives) {
    const parent = `${drive}\\${DRIVE_PARENT}`;
    add(join(parent, 'models'), `TOMLIN's models folder on ${drive}`);
    add(join(parent, 'torrents'), `torrents on ${drive}`);
    add(`${drive}\\${STORE_FOLDER}`, `Model store on ${drive}`);
    add(`${drive}\\${OLD_STORE_FOLDER}`, `Model store on ${drive} (old name)`);
    add(backupsDirOf(drive), `backups on ${drive}`);
    for (const name of safeList(parent)) if (/^bad-files/i.test(name)) add(join(parent, name), 'files set aside');
  }
  return out.filter(o => isDir(o.dir));
}

const safeList = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

/**
 * Every model file and left-over in `roots` (6 folders deep), each file once even when two roots overlap. Folders and
 * files are told apart by where they lead, not by their path text: a junction or link to a models folder beside the
 * real one (or a file linked into another folder) is the same files, not a second copy that "can go".
 */
export function walkFolders(roots: string[]): Found[] {
  const seen = new Set<string>();
  const seenFiles = new Set<string>();
  const out: Found[] = [];
  const real = (p: string) => {
    try {
      return realpathSync.native(p).toLowerCase();
    } catch {
      return lower(p);
    }
  };
  const walk = (dir: string, depth: number) => {
    const key = real(dir);
    if (seen.has(key)) return;
    seen.add(key);
    for (const n of safeList(dir)) {
      const p = join(dir, n);
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        if (depth < 6 && !n.startsWith('.')) walk(p, depth + 1);
      } else if (isModelFile(n) || strayEnd(n)) {
        // Where it leads, so a link to a file already found is not listed again. (Hard links are two names of one file:
        // each is listed, and deleting one leaves the other.)
        const id = real(p);
        if (seenFiles.has(id)) continue;
        seenFiles.add(id);
        out.push({ path: p, dir, name: n, bytes: st.size, at: st.mtimeMs });
      }
    }
  };
  for (const r of roots) walk(r, 0);
  return out;
}

/** Adds `k` for file `name`. */
const keep = (m: Map<string, Known[]>, name: string, k: Known) => {
  const key = name.toLowerCase();
  const had = m.get(key) ?? [];
  if (!had.some(h => h.sha256 === k.sha256 && h.bytes === k.bytes)) had.push(k);
  m.set(key, had);
};
const readJson = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
  } catch {
    return null;
  }
};
const isSha = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{64}$/i.test(s);

/**
 * What TOMLIN wrote down about each file: data/model-sources.json and data/download-queue.json (Hugging Face's SHA-256,
 * written when a chat model was downloaded), the picture, helper and video lists (registry/*.json), and every drive's
 * backups.json. Also each chat model's whole size from model-sources.json.
 */
export function knownFiles(home = resolveHome(), drives = drivesHere()): { files: Map<string, Known[]>; models: Map<string, Known>; repos: Map<string, string> } {
  const files = new Map<string, Known[]>();
  const models = new Map<string, Known>();
  // The Hugging Face repo each downloaded file came from (by file name, lower case), for TOMLIN's list of published files.
  const repos = new Map<string, string>();
  const sources = readJson(join(home.data, 'model-sources.json')) as Record<string, { repo?: unknown; via?: unknown; bytes?: number; files?: { path: string; sha256: string }[] }> | null;
  for (const [name, s] of Object.entries(sources ?? {})) {
    if (typeof s?.bytes === 'number') models.set(name.toLowerCase(), { bytes: s.bytes, from: 'the download record (model-sources.json)' });
    for (const f of s?.files ?? []) if (isSha(f.sha256)) keep(files, f.path.split('/').pop()!, { sha256: f.sha256.toLowerCase(), from: "Hugging Face's SHA-256 (model-sources.json)" });
    if (typeof s?.repo === 'string' && s.via !== 'torrent') for (const f of s.files ?? []) if (typeof f?.path === 'string') repos.set(f.path.split('/').pop()!.toLowerCase(), s.repo);
  }
  const queue = readJson(join(home.data, 'download-queue.json'));
  for (const x of Array.isArray(queue) ? queue : []) {
    for (const f of Array.isArray(x?.files) ? x.files : []) {
      if (typeof f?.path !== 'string') continue;
      if (typeof x?.repo === 'string') repos.set(f.path.split('/').pop()!.toLowerCase(), x.repo);
      keep(files, f.path.split('/').pop()!, { ...(typeof f.bytes === 'number' ? { bytes: f.bytes } : {}), ...(isSha(f.sha256) ? { sha256: f.sha256.toLowerCase() } : {}), from: 'the download list (download-queue.json)' });
    }
  }
  const registry: RegistryModel[] = [];
  for (const n of safeList(join(ROOT, 'registry'))) if (n.endsWith('.json')) { const j = readJson(join(ROOT, 'registry', n)) as RegistryModel | null; if (j?.files) registry.push(j); }
  registry.push(...videoRegistryModels());
  for (const m of registry) for (const f of m.files) {
    const name = f.saveAs ?? (f.path ?? f.url ?? '').split('/').pop()!;
    if (name) keep(files, name, { bytes: f.bytes, ...(isSha(f.sha256) ? { sha256: f.sha256.toLowerCase() } : {}), from: `TOMLIN's list of picture and helper models (${m.id})` });
  }
  for (const d of drives) {
    const l = driveListFrom((() => { try { return readFileSync(join(backupsDirOf(d), BACKUPS_JSON), 'utf8'); } catch { return ''; } })());
    for (const e of l?.list ?? []) for (const f of e.files ?? []) keep(files, f.rel.split('/').pop()!, { bytes: f.bytes, ...(isSha(f.sha256) ? { sha256: f.sha256.toLowerCase() } : {}), from: `the backup record on ${d}` });
  }
  return { files, models, repos };
}

/** A whole chat model's size against its download record (a part missing is reported apart). */
export function modelSizeFaults(files: Found[], sets: SplitSet[], models: Map<string, Known>): Fault[] {
  const out: Fault[] = [];
  const check = (model: string, dir: string, bytes: number, paths: string[]) => {
    const k = models.get(model.toLowerCase());
    if (!k?.bytes || k.bytes === bytes) return;
    out.push({ model, folder: dir, fault: `All its files together are ${bytes.toLocaleString('en-GB')} bytes; ${k.from} says ${k.bytes.toLocaleString('en-GB')}.`, todo: bytes < k.bytes ? 'Smaller than downloaded: a file was cut short or swapped. Run again with --hash, or download it again.' : 'Larger than downloaded (a vision add-on counted, or another build). Worth a --hash run.', bad: bytes < k.bytes, paths });
  };
  for (const f of files) if (!strayEnd(f.name) && /\.gguf$/i.test(f.name) && !splitPart(f.name) && !isBackupDir(f.dir)) check(plainModelName(f.name), f.dir, f.bytes, [f.path]);
  for (const s of sets) for (const parts of s.byDir.values()) {
    if (missingParts(s.of, parts.keys()).length || isBackupDir(dirOf(parts))) continue;
    const fs = [...parts.values()];
    check(s.model, dirOf(parts), fs.reduce((n, f) => n + f.bytes, 0), fs.map(f => f.path));
  }
  return out;
}

// ---- SHA-256 (with --hash) ----

/** Whether a file's SHA-256 is worth working out: TOMLIN wrote one down for it, or its name is on the list of published files. */
export const worthHashing = (f: Found, known: Map<string, Known[]>, index: HashIndex): boolean =>
  f.bytes > 0 && ((known.get(f.name.toLowerCase()) ?? []).some(k => k.sha256) || index.byName.has(f.name.toLowerCase()));

/**
 * What a file's SHA-256 says: good when it matches what TOMLIN wrote down or any published version on the list (a file
 * Hugging Face replaced in place still counts); a fault only when it matches neither and TOMLIN wrote one down for it, or
 * when the list holds every published version of it and it is none of them. Not on the list: never a fault.
 */
export function hashVerdict(f: Found, sha256: string, known: Known[], index: HashIndex, repo?: string): { ok: boolean; recorded: boolean; published: HfVerdict; fault?: Fault } {
  // A record of another size is of another file of that name (another model's model.safetensors): its SHA-256 says
  // nothing about this one, and a cut-short copy is said by the size check. For a name many models share, only a record
  // of this very size counts.
  const ks = known.filter(k => k.sha256 && (k.bytes === undefined ? !sharedName(f.name) : k.bytes === f.bytes));
  const recorded = ks.some(k => k.sha256 === sha256);
  const published = checkPublished(index, { name: f.name, bytes: f.bytes, sha256, ...(repo ? { repo } : {}) });
  const ok = recorded || published.kind === 'match';
  if (ok) return { ok, recorded, published };
  const base = { model: plainModelName(f.name), folder: f.dir, bad: true, paths: [f.path] };
  if (ks.length) {
    const also = published.kind === 'unlisted' ? '' : ` ${verdictWords(published)}.`;
    return { ok, recorded, published, fault: { ...base, fault: `${f.name}: its SHA-256 is ${sha256.slice(0, 16)}..., ${ks[0].from} says ${ks[0].sha256!.slice(0, 16)}....${also}`, todo: 'The bytes are not the ones downloaded: damaged. Do not move or copy it on. Download that file again (or copy it from a copy that matches).' } };
  }
  if (published.kind === 'differs') return { ok, recorded, published, fault: { ...base, fault: `${f.name}: ${verdictWords(published)}. Its SHA-256 is ${sha256.slice(0, 16)}....`, todo: 'Damaged, or a build that was never published there. Nothing was changed. If it should be that published file, download it again (or copy it from a copy that matches); a file you made or changed yourself is fine as it is.' } };
  return { ok, recorded, published };
}

async function sha256Of(f: Found): Promise<{ hex: string; mbs: number }> {
  const h = createHash('sha256');
  const t0 = Date.now();
  let got = 0;
  let shown = 0;
  for await (const chunk of createReadStream(f.path, { highWaterMark: 4 * MB })) {
    h.update(chunk as Buffer);
    got += (chunk as Buffer).length;
    if (Date.now() - shown > 2000) {
      shown = Date.now();
      const s = (Date.now() - t0) / 1000;
      process.stdout.write(`\r  ${f.name}: ${f.bytes ? Math.floor((got / f.bytes) * 100) : 100}% at ${Math.round(got / MB / Math.max(s, 0.001))} MB/s   `);
    }
  }
  const mbs = Math.round(got / MB / Math.max((Date.now() - t0) / 1000, 0.001));
  process.stdout.write(`\r  ${f.name}: done at ${mbs} MB/s${' '.repeat(20)}\n`);
  return { hex: h.digest('hex'), mbs };
}

// ---- The report ----

const cell = (s: string) => s.replace(/\|/g, '/').replace(/\r?\n/g, ' ');

/** The report in Markdown: counts, the faults (worst first), what was looked at, and the models with nothing wrong. */
export function reportText(o: { pc: string; date: string; folders: { dir: string; why: string }[]; files: Found[]; faults: Fault[]; ok: string[]; hashed: { matched: number; differed: number; unknown: number; ran: boolean; published?: { match: number; differs: number; unproved: number; unlisted: number; built: string } } }): string {
  const bad = o.faults.filter(f => f.bad);
  const look = o.faults.filter(f => !f.bad);
  const modelFiles = o.files.filter(f => isModelFile(f.name) && !strayEnd(f.name));
  const lines: string[] = [];
  lines.push(`# Model audit: ${o.pc}, ${o.date}`, '');
  lines.push(`Read only: nothing was written, moved, renamed or deleted. ${o.hashed.ran ? "Run with --hash: every file whose SHA-256 TOMLIN knows, or that is on TOMLIN's list of published files, was read whole. Nothing was looked up online." : 'Run without --hash: headers and sizes only, no file was read whole.'}`, '');
  lines.push('## Summary', '');
  lines.push(`- Folders looked in: ${o.folders.length}`);
  lines.push(`- Model files found: ${modelFiles.length} (${gbOrMb(modelFiles.reduce((n, f) => n + f.bytes, 0))})`);
  lines.push(`- Faults: ${bad.length}`);
  lines.push(`- Worth a look (left-overs, copies in two places): ${look.length}`);
  lines.push(`- Models with nothing found wrong: ${o.ok.length}`);
  if (o.hashed.ran) lines.push(`- SHA-256: ${o.hashed.matched} matched, ${o.hashed.differed} did not, ${o.hashed.unknown} files with no known hash (not read)`);
  const p = o.hashed.published;
  if (o.hashed.ran && p) lines.push(`- TOMLIN's list of published files${p.built ? ` (made ${p.built})` : ''}: ${p.match} match a published file, ${p.differs} do not match any published version, ${p.unproved ? `${p.unproved} differ from the one version the list holds (not proved either way), ` : ''}${p.unlisted} not on the list (fine for files from other sources)`);
  lines.push('');
  const table = (rows: Fault[]) => {
    lines.push('| Model | Folder | What is wrong | What to do |', '|---|---|---|---|');
    for (const f of rows) lines.push(`| ${cell(f.model)} | ${cell(f.folder)} | ${cell(f.fault)} | ${cell(f.todo)} |`);
    lines.push('');
  };
  lines.push('## Faults', '');
  if (bad.length) table(bad);
  else lines.push('None found.', '');
  lines.push('## Worth a look', '');
  if (look.length) table(look);
  else lines.push('Nothing.', '');
  lines.push('## Models with nothing found wrong', '');
  if (o.ok.length) for (const l of o.ok) lines.push(`- ${l}`);
  else lines.push('None.');
  lines.push('', '## Folders looked in', '');
  for (const f of o.folders) lines.push(`- ${f.dir}: ${f.why}`);
  lines.push('', 'Not looked at: Ollama\'s own folder (its files have no model names), other PCs (run this there too), drives not plugged in now.', '');
  return lines.join('\n');
}

/** The models with no fault: one line each (name, folder, size, what was checked). */
export function okLines(files: Found[], sets: SplitSet[], faults: Fault[], known: Map<string, Known[]>, hashes: Map<string, boolean>, published: Map<string, HfVerdict> = new Map()): string[] {
  const faulted = new Set(faults.flatMap(f => f.paths.map(lower)));
  const out: { bytes: number; line: string }[] = [];
  const what = (fs: Found[]) => {
    const h = fs.map(f => hashes.get(f.path));
    const pv = fs.map(f => published.get(f.path));
    if (pv.length && pv.every(v => v?.kind === 'match')) return verdictWords(pv[0]!);
    const odd = pv.find(v => v?.kind === 'unproved');
    if (h.length && h.every(x => x === true)) return `SHA-256 matches${odd ? `; ${verdictWords(odd)}` : pv.some(v => v?.kind === 'unlisted') ? `; ${verdictWords({ kind: 'unlisted' })}` : ''}`;
    if (odd) return verdictWords(odd);
    if (pv.length && pv.every(v => v)) return `SHA-256 read; ${verdictWords({ kind: 'unlisted' })}`;
    const sized = fs.every(f => (known.get(f.name.toLowerCase()) ?? []).some(k => k.bytes === f.bytes));
    return sized ? 'header read, size as recorded' : /\.gguf$/i.test(fs[0].name) ? 'header read, no size on record' : 'no size on record';
  };
  for (const f of files) {
    if (strayEnd(f.name) || !isModelFile(f.name) || splitPart(f.name) || faulted.has(lower(f.path))) continue;
    out.push({ bytes: f.bytes, line: `${f.name}: ${f.dir}, ${gbOrMb(f.bytes)}, ${what([f])}` });
  }
  for (const s of sets) for (const parts of s.byDir.values()) {
    const fs = [...parts.values()];
    if (missingParts(s.of, parts.keys()).length || fs.some(f => faulted.has(lower(f.path)))) continue;
    const bytes = fs.reduce((n, f) => n + f.bytes, 0);
    out.push({ bytes, line: `${s.model} (${s.of} parts): ${dirOf(parts)}, ${gbOrMb(bytes)}, ${what(fs)}` });
  }
  return out.sort((a, b) => b.bytes - a.bytes).map(o => o.line);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const hash = args.includes('--hash');
  const oi = args.indexOf('--out');
  const pc = hostname();
  // This PC's own date, as every time inside the report is (a run near midnight is filed under the day it ran).
  const date = reportDate();
  const out = resolve(oi >= 0 && args[oi + 1] ? args[oi + 1] : `model-audit-${pc}-${date}.md`);
  // Low priority: the PC stays usable while this reads its disks.
  try {
    setPriority(constants.priority.PRIORITY_LOW);
  } catch {
    // Not allowed here: runs at the usual priority.
  }
  const drives = drivesHere();
  const folders = foldersToScan(resolveHome(), drives);
  console.log(`Looking in ${folders.length} folders on ${pc}...`);
  const files = walkFolders(folders.map(f => f.dir));
  const { files: known, models, repos } = knownFiles(resolveHome(), drives);
  // TOMLIN's list of published files, shipped with it: read from disk, never looked up online.
  const index = shippedHashes();
  const sets = splitSets(files);
  const modelList = files.filter(f => isModelFile(f.name) && !strayEnd(f.name));
  console.log(`Reading the headers of ${modelList.length} model files...`);
  const heads: Fault[] = [];
  for (const f of modelList) heads.push(...(await headerFaults(f)));
  const damaged = new Set(heads.flatMap(h => h.paths.map(lower)));
  const faults: Fault[] = [...setFaults(sets, damaged), ...heads, ...tinyFaults(files), ...strayFaults(files, known), ...duplicateFaults(files, sets), ...sizeFaults(files, known), ...modelSizeFaults(files, sets, models)];
  const hashes = new Map<string, boolean>();
  const published = new Map<string, HfVerdict>();
  const hashed = { matched: 0, differed: 0, unknown: 0, ran: hash, published: { match: 0, differs: 0, unproved: 0, unlisted: 0, built: index.built } };
  if (hash) {
    const todo = modelList.filter(f => worthHashing(f, known, index));
    hashed.unknown = modelList.length - todo.length;
    const total = todo.reduce((n, f) => n + f.bytes, 0);
    console.log(`Reading ${todo.length} files whole for their SHA-256 (${gbOrMb(total)}), one at a time...`);
    let i = 0;
    for (const f of todo) {
      i++;
      console.log(`[${i}/${todo.length}] ${f.path} (${gbOrMb(f.bytes)})`);
      let r: { hex: string; mbs: number };
      try {
        r = await sha256Of(f);
      } catch (e) {
        faults.push({ model: plainModelName(f.name), folder: f.dir, fault: `${f.name} could not be read whole: ${(e as Error).message}.`, todo: 'A read error on the disk, or the file is in use. Try again; if it fails again, copy the file again from a good copy.', bad: true, paths: [f.path] });
        continue;
      }
      const v = hashVerdict(f, r.hex, known.get(f.name.toLowerCase()) ?? [], index, repos.get(f.name.toLowerCase()));
      hashes.set(f.path, v.ok);
      published.set(f.path, v.published);
      if (v.published.kind === 'match') hashed.published.match++;
      else if (v.published.kind === 'differs') hashed.published.differs++;
      else if (v.published.kind === 'unproved') hashed.published.unproved++;
      else hashed.published.unlisted++;
      // A file that matches what TOMLIN wrote down at download says so, not "not on the list" (the shipped list may not hold its repo).
      console.log(`  ${v.recorded && v.published.kind !== 'match' ? `Matches the SHA-256 written down when it was downloaded (${(known.get(f.name.toLowerCase()) ?? []).find(k => k.sha256 === r.hex)?.from ?? 'the download record'})` : verdictWords(v.published)}`);
      if (v.ok) hashed.matched++;
      else if (v.fault) {
        hashed.differed++;
        faults.push(v.fault);
      }
    }
    hashed.published.unlisted += hashed.unknown;
  }
  const text = reportText({ pc, date, folders, files, faults, ok: okLines(files, sets, faults, known, hashes, published), hashed });
  await writeFile(out, text, 'utf8');
  const bad = faults.filter(f => f.bad).length;
  console.log(`${bad} faults, ${faults.length - bad} worth a look. Report: ${out}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // A run that stopped ends with code 1, so a script running it on each PC sees it failed.
  await main().then(() => { process.exitCode = 0; }, e => {
    console.error(`The audit stopped: ${(e as Error).message}`);
    process.exitCode = 1;
  });
}

