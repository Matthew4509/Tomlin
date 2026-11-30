// Fixes from the 27 Nov walk (REVIEW-2026-11-27-PICTURES-VIDEO-WALK.md): read in the page and server code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('L2: a hire on a model made for 720p starts at 720p, and that size is kept apart from the others', () => {
  const page = read('public/clips.js');
  assert.match(page, /const sizeKey = \(\) => \(app\.chatPerson\?\.hd \? 'size720' : 'size'\);/);
  assert.match(page, /const first = \(app\.chatPerson\?\.hd && sizes\.find\(s => s\.hd\)\) \|\| sizes\[0\];/);
  assert.match(page, /clipSize\.addEventListener\('change', \(\) => clipKeep\(sizeKey\(\), clipSize\.value\)\);/);
});

test('F2: Edit staff offers the same styles as the style tiles, and an artist\'s preferred one is used when a picture names none', async () => {
  const { sampleStyles, STYLES } = await import('../src/styles.ts');
  const team = read('src/server/team.ts');
  assert.match(team, /styles: sampleStyles\(\)\.map\(st => \(\{ id: st\.id, name: st\.name \}\)\),/);
  assert.equal(sampleStyles().length, STYLES.length - 1, 'every style but Auto');
  assert.match(read('src/staff.ts'), /if \(change\.style !== undefined\) m\.style = pickedStyle\(change\.style\)\?\.id \?\? null;/);
  const pic = read('src/server/pictures.ts');
  assert.match(pic, /const pref = preferredLook\(/);
  assert.match(pic, /const look = pickedStyle\(o\.look\) \?\? \(o\.plain \? null : preferredLook\(/);
});

test('a clip has the card: a linked PC lets go of idle models loaded for linked PCs and waits while a chat answers; this PC unloads idle chat models first', () => {
  const node = read('src/jobrun/node.ts');
  assert.match(node, /busy: \(\) => \(drawing \|\| d\.imageBusy\(\) \? 'it is drawing a picture' : chatAnswering\(\) \? 'it is answering a chat for a linked PC' : null\),/);
  assert.match(node, /makeRoom: \(\) => modelsMakeWayForClip\(\),/);
  assert.match(node, /async function modelsMakeWayForClip\(\): Promise<string\[\]> \{[\s\S]{0,400}if \(lending\.has\(id\) \|\| d\.busy\(r\)\) continue;[\s\S]{0,200}await r\.disconnect\(\);/);
  const clips = read('src/server/clips.ts');
  assert.match(clips, /runner: \(pc, hire\) => \(pc === 'here' \? hereWithRoom\(runnerNow\) : linkedRunner\(pc, hire\)\),/);
  assert.match(read('src/server/pictures.ts'), /export async function roomForClip\(\): Promise<string\[\]> \{[\s\S]{0,300}!answeringBusy\(p\)/);
});

test('F6 and F10: a hire with no model "cannot draw" or "cannot make clips"; the Save to project tooltip keeps its backslash', () => {
  const team = read('public/team.js');
  assert.match(team, /const verb = m\.kind === 'video' \? 'make clips' : m\.kind === 'image' \? 'draw' : 'answer';/);
  assert.ok(read('public/images.js').includes(String.raw`title: 'A copy goes into the specialists\\images folder`));
});
