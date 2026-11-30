// A model under 4B is never given the file tools (src/filetools.ts FILES_MIN_B): asked about files, the answer says so,
// in place of what the model made up about "the folder you were given". And a linked PC's context note says that pages
// fill it once, not twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FILES_MIN_B, filesFit, filesTooSmallWords } from '../src/filetools.ts';

test('a 2B asked about files is told why it has none, by its short name', () => {
  assert.equal(FILES_MIN_B, 4);
  assert.equal(filesFit('Qwen3.5-2B-Q4_K_M.gguf'), false);
  assert.equal(filesFit('Qwen3.5-4B-Q4_K_M.gguf'), true);
  const said = filesTooSmallWords('Qwen3.5-2B-Q4_K_M.gguf');
  assert.match(said, /^Files are not given to models under 4B, and Qwen3\.5-2B is smaller/);
  assert.match(said, /what it said about a folder was made up/);
  assert.match(filesTooSmallWords('C:/models/gemma-2-2b-it-Q4_K_M.gguf'), /and gemma-2-2b-it is smaller/);
});

test('the note goes under an answer that asked about files, on a model too small for them', () => {
  const chat = readFileSync('src/server/chat.ts', 'utf8');
  assert.match(chat, /const filesSmall = mode === 'message' && !filesFit\(filesModel\) && wantsFilesFor\(message, history, !!info\?\.project\) \? filesTooSmallWords\(filesModel\) : '';/);
  assert.match(chat, /const note = \[stalledNote, filesSmall,/);
});

test('"pages fill it after a page or two" is said once when that PC already said it', () => {
  const copies = readFileSync('src/jobrun/copies.ts', 'utf8');
  assert.match(copies, /\/fill it after a page or two\/\.test\(said\) \? '' : ' Pages will fill it after a page or two\.'/);
});

test('a Bootable USB stick (no app lock) deletes a model for its admin, as it turns off and changes permissions for it', () => {
  const node = readFileSync('src/jobrun/node.ts', 'utf8');
  const remove = /if \(p === '\/worker\/model-remove'\) \{[\s\S]*?const a = await d\.removeModel/.exec(node)?.[0] ?? '';
  assert.match(remove, /await usbAdminCheck\(\(v, w, h\) => d\.updatePinCheck\(v, w, true, h\)\)\(body\.appPin, keepOf\(who\)/);
  // Only a stick with no app lock, and only the link made with the admin key.
  assert.match(node, /if \(usbStick && !d\.appLockOn\(\) && shareState\.paired\.some\(x => x\.byKey === true && keepOf\(x\) === who\)\)/);
});
