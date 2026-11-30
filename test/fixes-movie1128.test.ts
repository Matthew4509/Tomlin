// The movie cast test's faults (docs/tests-2026-11-28-movie-cast.md F1, F2, F4, F6, F7, F9) and the sabotage review's
// F1 and F3 (AUDIT-2026-11-28-SABOTAGE-REVIEW.md), fixed on 28 Nov 2026.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SHEET_VIEWS, sheetSize } from '../src/cards.ts';
import { pictureFit, withMeasured } from '../src/calc.ts';
import { Gallery, type Picture } from '../src/gallery.ts';
import { Speeds } from '../src/speed.ts';

const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const GB = 2 ** 30;

test('F1: a sheet asks portrait for full body, square for the close-up and wide for plates, whatever the style', () => {
  const sizes = SHEET_VIEWS.character.map(sheetSize);
  assert.deepEqual(sizes.slice(0, 4), Array(4).fill({ width: 512, height: 768 }));
  assert.deepEqual(sizes[4], { width: 640, height: 640 });
  assert.ok(SHEET_VIEWS.location.map(sheetSize).every(s => s.width === 768 && s.height === 512));
  // The page queues the same shapes with each view (charsets.js), so the two must agree.
  const page = read('public/charsets.js');
  assert.match(page, /startsWith\('full body'\) \? \{ width: 512, height: 768 \}/);
  assert.match(page, /includes\('close-up'\) \? \{ width: 640, height: 640 \} : \{ width: 768, height: 512 \}/);
  assert.match(page, /kind: 'picture', \.\.\.size\(v\)/);
});

test('F2: a model that drew here is timed as measured, not by the guess from its size', () => {
  // Z-Image Turbo on the P2000 (5 GB card): guessed at about an hour on the processor.
  const fit = pictureFit({ bytes: 10 * GB, minRamGB: 16, minVramGB: 8, native: 1024, steps: 8 }, { ram: 64 * GB, vram: 5 * GB, cores: 4 });
  assert.ok(fit && fit.minutes && fit.short.includes('roughly'));
  const m = withMeasured(fit, 222);
  assert.equal(m?.minutes, 4);
  assert.match(m!.short, /about 4 min a picture, as measured/);
  assert.doesNotMatch(m!.short, /roughly|slow/);
  assert.match(m!.line, /about 4 min a picture, as measured/);
  // Slow for real: still called slow. No measure, or a fit with no time: unchanged.
  assert.match(withMeasured(fit, 1800)!.short, /slow: about 30 min a picture, as measured/);
  assert.equal(withMeasured(fit, undefined), fit);
  const ok = pictureFit({ bytes: 2 * GB, minRamGB: 8, minVramGB: 4 }, { ram: 64 * GB, vram: 12 * GB });
  assert.equal(withMeasured(ok, 30), ok);
  // Both lists use it for this PC.
  assert.match(read('src/server/team.ts'), /withMeasured\(fit, tookHere\.get\(id\)\)/);
  assert.match(read('src/server/panes.ts'), /withMeasured\(.*tookHere\.get\(m\.id\)\)/);
});

test('F2: the gallery gives the middle time of each model drawn on this PC, and leaves out linked PCs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tomlin-took-'));
  try {
    const g = new Gallery(dir);
    const pic = (id: string, model: string, seconds: number, device = 'cuda'): Picture => ({
      id, at: new Date().toISOString(), prompt: 'p', modelPrompt: '', negative: '', mode: 'blog', model, modelName: 'M', seed: 1, steps: 4, cfg: 1,
      sampler: 'lcm', generated: { width: 512, height: 512 }, target: { width: 512, height: 512 }, fit: 'crop', device, seconds,
      draft: false, original: `${id}.png`, output: `${id}.png`, format: 'png', bytes: 1,
    });
    for (const p of [pic('a', 'z', 200), pic('b', 'z', 250), pic('c', 'z', 222), pic('d', 'remote', 60, 'on Worker PC'), pic('e', 'k', 0)]) await g.add(p);
    const took = await g.secondsHere();
    assert.equal(took.get('z'), 222);
    assert.equal(took.has('remote'), false);
    assert.equal(took.has('k'), false, 'no time kept: no figure');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('F4: the artist list names the linked PC an artist draws on', () => {
  assert.match(read('src/server/team.ts'), /pcName: labels\[b\.pc\]/);
  const page = read('public/images.js');
  assert.match(page, /`draws on \$\{p\.pcName \?\? 'a linked PC'\}`/);
  assert.match(page, /`\$\{local\.name\} draws on \$\{local\.pcName \?\? 'a linked PC'\}`/);
});

test('F6, F7: Character sets says it is reading, and adds only this project\'s pictures unless asked for every project', () => {
  const page = read('public/charsets.js');
  assert.match(page, /Reading the characters and locations…/);
  assert.match(page, /function inProject\(p\)/);
  assert.match(page, /every\.filter\(inProject\)/);
  assert.match(page, /Show pictures from every project/);
});

test('F9: a picture from a linked PC is saved in its mode\'s format, as this PC saves it', () => {
  const src = read('src/images.ts');
  assert.match(src, /PRESETS\[mode\]\?\.format === 'webp' \? 'webp' : 'png'/);
  assert.match(src, /original: original \|\| output, output, format, bytes: data\.length/);
});

test('audit F1: a speed figure that cannot be saved is said in the log once, and still counts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tomlin-speed-'));
  const said: string[] = [];
  const warn = console.warn;
  console.warn = (...a: unknown[]) => void said.push(a.join(' '));
  try {
    // speed.json is a folder: every save fails.
    const s = await Speeds.load(dir);
    await mkdir(join(dir, 'speed.json'));
    const sample = { write: 12, tokens: 100 };
    assert.equal(s.add('m', 'M', 'here', sample, 'answer'), true);
    await s.flush();
    assert.equal(s.add('m', 'M', 'here', sample, 'answer'), true);
    await s.flush();
    assert.equal(said.filter(x => x.includes('Speed figures could not be saved')).length, 1);
    // Saves work again: a later failure is said again.
    await rm(join(dir, 'speed.json'), { recursive: true });
    s.add('m', 'M', 'here', sample, 'answer');
    await s.flush();
    assert.ok(JSON.parse(await readFile(join(dir, 'speed.json'), 'utf8')).m);
    await rm(join(dir, 'speed.json'));
    await mkdir(join(dir, 'speed.json'));
    s.add('m', 'M', 'here', sample, 'answer');
    await s.flush();
    assert.equal(said.filter(x => x.includes('Speed figures could not be saved')).length, 2);
  } finally {
    console.warn = warn;
    await rm(dir, { recursive: true, force: true });
  }
  void writeFile;
});

test('audit F3: a clip\'s size is read from the file kept, not taken from the runner', () => {
  assert.match(read('src/clips.ts'), /const bytes = await stat\(join\(this\.deps\.shelf\.dir, file\)\)\.then\(s => s\.size, \(\) => made\.bytes\)/);
});

test('G3: a cast list makes one character a line, "Name: words" or "Name - words", and leaves a kept name as it is', () => {
  const page = read('public/charsets.js');
  // The page's parser, run as it is.
  const src = /function parseCast\(text\) \{[\s\S]*?\r?\n  \}\r?\n/.exec(page)?.[0];
  assert.ok(src);
  const parseCast = new Function(`${src}; return parseCast;`)() as (t: string) => { name: string; words: string }[];
  assert.deepEqual(parseCast('Lin Mei: woman in her 30s, green coat\r\n\n  Nok - teenage boy, red cap\nRyo'), [
    { name: 'Lin Mei', words: 'woman in her 30s, green coat' },
    { name: 'Nok', words: 'teenage boy, red cap' },
    { name: 'Ryo', words: '' },
  ]);
  // A hyphen inside a name is kept (only " - " splits).
  assert.deepEqual(parseCast('Min-jun Seo: tall'), [{ name: 'Min-jun Seo', words: 'tall' }]);
  assert.match(page, /if \(have\.has\(x\.name\.toLowerCase\(\)\)\)/);
  assert.match(page, /'\+ Cast list'/);
});

test('G4: Sheets for all asks first, then queues a sheet for each character with no pictures, each with its own seed', () => {
  const page = read('public/charsets.js');
  assert.match(page, /const todo = ui\.cards\.filter\(c => c\.kind === 'character' && !c\.pictures\.length\)/);
  assert.match(page, /await askHere\(\$\('#cs-all-ask'\)/);
  assert.match(page, /todo\.flatMap\(c => sheetItems\(c, c\.words, c\.avoid, \{ seed: Math\.floor\(Math\.random\(\) \* 2 \*\* 31\), \.\.\.ch \}\)\)/);
});
