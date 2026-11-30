// "Copy file" or "Stream on demand": a chat model put on a node goes onto its drive (kept across power-off) or into a
// folder in its memory (nothing written to its drive, gone at power-off, copied again when next needed). The node's
// memory folder, its doors, its hello, the host's send and the move window's two choices.
// Run: node --test test/streamordrive.test.ts
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as carry from '../src/carry.ts';
import { MEMORY_CAN, MOUNTED, SHM, WHERE_WORDS, memoryDir, streamRoomWhy, streamWhy, whereOf } from '../src/memmodels.ts';
import { Models } from '../src/models.ts';
import { cleanShared, sharedList } from '../src/nodestaff.ts';

const made: string[] = [];
const tmp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'sm-stream-'));
  made.push(dir);
  return dir;
};
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
const MB = 2 ** 20;
const GB = 2 ** 30;
const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

test('the memory folder: none on Windows, the mounted one on a stick, else one inside /dev/shm, or the one named', () => {
  const none = { isDir: () => false, writable: () => false, make: () => undefined };
  assert.equal(memoryDir({ platform: 'win32', env: {}, ...none }), null);
  assert.equal(memoryDir({ platform: 'linux', env: {}, ...none }), null);
  assert.equal(memoryDir({ platform: 'linux', env: {}, isDir: d => d === MOUNTED, writable: () => true, make: () => undefined }), MOUNTED);
  const madeDirs: string[] = [];
  const shm = memoryDir({ platform: 'linux', env: {}, isDir: d => d === SHM, writable: () => true, make: d => void madeDirs.push(d) });
  assert.equal(shm!.replace(/\\/g, '/'), `${SHM}/tomlin-models`);
  assert.equal(madeDirs.length, 1);
  // The mounted folder there but not writable by this user: /dev/shm is used.
  assert.equal(memoryDir({ platform: 'linux', env: {}, isDir: () => true, writable: d => d !== MOUNTED, make: () => undefined })!.replace(/\\/g, '/'), `${SHM}/tomlin-models`);
  const named = join(tmp(), 'mem');
  assert.equal(memoryDir({ platform: 'win32', env: { TOMLIN_MEMORY_MODELS: named } }), named);
  assert.ok(existsSync(named));
});

test('a model in the memory folder is listed with the rest, marked, and loads from there; the drive\'s copy wins', () => {
  const root = tmp();
  const own = join(root, 'chat');
  const mem = join(root, 'mem');
  mkdirSync(own);
  mkdirSync(mem);
  writeFileSync(join(own, 'OnDrive-2B.gguf'), randomBytes(2000));
  writeFileSync(join(mem, 'InMemory-2B.gguf'), randomBytes(3000));
  writeFileSync(join(mem, 'OnDrive-2B.gguf'), randomBytes(2000));
  const m = new Models(own, join(root, 'none.txt'), undefined, null);
  assert.deepEqual(m.list().map(x => x.id), ['OnDrive-2B.gguf']);
  m.memory = mem;
  const list = m.list();
  assert.deepEqual(list.map(x => [x.id, x.memory === true]), [['OnDrive-2B.gguf', false], ['InMemory-2B.gguf', true]]);
  assert.equal(m.path('InMemory-2B.gguf'), join(mem, 'InMemory-2B.gguf'));
  assert.equal(m.path('OnDrive-2B.gguf'), join(own, 'OnDrive-2B.gguf'));
  assert.equal(m.has('inmemory-2b.gguf'), true);
});

test('the hello marks a model held in memory, and the mark survives the host\'s cleaning', () => {
  const said = sharedList({ models: [{ id: 'a.gguf', name: 'a', bytes: 5, memory: true }, { id: 'b.gguf', name: 'b', bytes: 6 }], ctxOf: () => 8192, loaded: () => false, busy: () => false });
  assert.equal(said[0].memory, true);
  assert.equal('memory' in said[1], false);
  const kept = cleanShared(JSON.parse(JSON.stringify(said)));
  assert.equal(kept[0].memory, true);
  assert.equal('memory' in kept[1], false);
  assert.equal('memory' in cleanShared([{ id: 'c.gguf', name: 'c', bytes: 5, memory: 'yes' }])[0], false);
});

/** A node with a drive folder and (unless `noMemory`) a memory folder, and a wire to it. */
function aNode(o: { noMemory?: boolean; free?: (dir: string) => number } = {}) {
  const root = tmp();
  const chatDir = join(root, 'chat');
  const memDir = join(root, 'mem');
  mkdirSync(chatDir);
  mkdirSync(memDir);
  const installed: string[] = [];
  const handle = carry.nodeSide({
    allow: () => ({ pull: true, backup: true, update: false, tune: false, lend: false, receive: true, give: false, off: true }),
    shared: () => [],
    pcName: () => 'USB node',
    chatFiles: () => null,
    pictureFiles: () => null,
    chatDir,
    memDir: () => (o.noMemory ? null : memDir),
    chatHas: name => existsSync(join(chatDir, name)) || existsSync(join(memDir, name)),
    pictureDest: () => null,
    keptRoot: join(root, 'kept'),
    freeBytes: async dir => o.free?.(dir) ?? Infinity,
    onInstalled: name => installed.push(name),
  });
  const who = { key: 'b1b2b3b4', name: 'Admin PC' };
  const asked: Record<string, unknown>[] = [];
  const json = (a: carry.NodeAnswer) => {
    if (!('json' in a)) throw new Error('a piece came where words were expected');
    if (a.status !== 200 && !(a.status === 409 && typeof a.json.at === 'number')) throw new Error(String(a.json.error));
    return a.json;
  };
  const wire: carry.Wire = {
    ask: async (p, b) => (asked.push(b), json(await handle(p, b, who))),
    getPiece: async () => Buffer.alloc(0),
    putPiece: async (p, b, piece) => (asked.push(b), json(await handle(p, b, who, piece))),
  };
  return { root, chatDir, memDir, wire, asked, installed };
}
const aFile = (bytes: number, name = 'Fakemodel-2B-Q4_K_M.gguf') => {
  const dir = tmp();
  const data = randomBytes(bytes);
  writeFileSync(join(dir, name), data);
  return { data, files: [{ name, path: join(dir, name), bytes }] };
};
const send = (node: ReturnType<typeof aNode>, f: ReturnType<typeof aFile>, where?: 'memory') =>
  carry.push(node.wire, { kind: 'chat', model: f.files[0].name, name: 'Fakemodel-2B', files: f.files, progress: () => undefined, signal: new AbortController().signal, ...(where ? { where } : {}) });

test('Stream on demand: the model lands whole in the memory folder, and nothing is written to the drive', async () => {
  const node = aNode();
  const f = aFile(20 * MB + 7);
  assert.equal(await send(node, f, 'memory'), true);
  assert.ok(readFileSync(join(node.memDir, f.files[0].name)).equals(f.data));
  assert.equal(existsSync(join(node.chatDir, f.files[0].name)), false);
  assert.equal(existsSync(join(node.chatDir, `${f.files[0].name}.part`)), false);
  assert.ok(node.asked.every(b => b.where === 'memory'));
  assert.deepEqual(node.installed, ['Fakemodel-2B']);
  // Sent again: it is there, nothing goes.
  assert.equal(await send(node, f, 'memory'), false);
});

test('Copy file: the model lands on the drive as before, and no "where" is said to the node', async () => {
  const node = aNode();
  const f = aFile(3 * MB);
  assert.equal(await send(node, f), true);
  assert.ok(readFileSync(join(node.chatDir, f.files[0].name)).equals(f.data));
  assert.equal(existsSync(join(node.memDir, f.files[0].name)), false);
  assert.ok(node.asked.every(b => !('where' in b)));
});

test('a model whole on the drive is not streamed beside it; one in memory copied to the drive leaves the memory', async () => {
  const node = aNode();
  const f = aFile(2 * MB);
  await send(node, f);
  assert.equal(await send(node, f, 'memory'), false);
  assert.equal(existsSync(join(node.memDir, f.files[0].name)), false);

  const other = aNode();
  await send(other, f, 'memory');
  assert.equal(await send(other, f), true);
  assert.ok(readFileSync(join(other.chatDir, f.files[0].name)).equals(f.data));
  assert.equal(existsSync(join(other.memDir, f.files[0].name)), false);
});

test('a node with no memory folder refuses a stream in words, and so does a picture model; no room in memory says so', async () => {
  const f = aFile(1 * MB);
  await assert.rejects(send(aNode({ noMemory: true }), f, 'memory'), /"USB node" has no memory folder to hold a model in, so nothing was sent\. Use Copy file\./);
  const node = aNode();
  const a = await node.wire.ask('/worker/carry-offer', { kind: 'chat', model: 'x.gguf', name: 'x', files: [{ name: 'x.gguf', bytes: 5 }] });
  assert.equal(a.have, false);
  await assert.rejects(node.wire.ask('/worker/carry-offer', { kind: 'image', where: 'memory', model: 'x', name: 'x', files: [] }), /only a chat model can be held in the memory of "USB node"/);
  // The drive has room and the memory has not: the stream is refused for the memory, and the copy would go.
  const tight = aNode({ free: dir => (dir.endsWith('mem') ? 1 * GB : 100 * GB) });
  await assert.rejects(send(tight, f, 'memory'), /not enough room on "USB node" \(the memory it holds models in\)/);
  assert.equal(await send(tight, f), true);
});

test('what the host says of a PC: it streams only to one that says it can, with room in its memory', () => {
  const stick = { name: 'USB node', can: ['carry', MEMORY_CAN], memModels: { total: 16 * GB, free: 10 * GB } };
  assert.equal(streamWhy(stick), '');
  assert.match(streamWhy({ name: 'Worker PC', can: ['carry'] }), /^"Worker PC" cannot hold a model in memory: a Bootable USB or Linux node with a newer TOMLIN can$/);
  assert.equal(streamRoomWhy(stick, 7 * GB, 2 * GB), '');
  assert.match(streamRoomWhy(stick, 9 * GB, 2 * GB), /^"USB node" has 10 GB of memory free for models, and it needs 9\.0 GB with 2\.0 GB kept free besides$/);
  // Not said (an answer kept from before): not refused here; the node checks at the offer.
  assert.equal(streamRoomWhy({ name: 'USB node', can: [MEMORY_CAN] }, 90 * GB, 2 * GB), '');
  assert.equal(whereOf('memory'), 'memory');
  for (const v of ['drive', undefined, 'ram', 1]) assert.equal(whereOf(v), 'drive');
  assert.deepEqual(WHERE_WORDS, { drive: 'Copy file', memory: 'Stream on demand' });
});

test('the code that joins them up: the hello, the send, the staff list and the stick\'s start script', () => {
  const node = read('src/jobrun/node.ts');
  assert.match(node, /const memCan = memDir \? \[MEMORY_CAN\] : \[\];/);
  assert.equal(node.split('DRAW_REFS_CAN].concat(memCan)').length, 3, 'both hellos (away and not) say it');
  // Its room is never waited for in a hello (a hello has 3 s).
  assert.match(node, /const memModels = memDir \? memRoomNow\(memDir\) : null;/);
  assert.match(node, /memDir: \(\) => d\.carry\.memDir\?\.\(\) \?\? null,/);
  // A guest is told nothing of the memory folder.
  assert.match(node, /const memDir = guest \? null : /);
  const copies = read('src/jobrun/copies.ts');
  assert.match(copies, /const where = whereOf\(b\.where\);/);
  assert.match(copies, /const cannot = streamWhy\(pc\);/);
  assert.match(copies, /stream: streamWhy\(pc\), memFree: pc\.memModels\?\.free \?\? null,/);
  assert.match(read('src/jobrun/links.ts'), /memModels: carry\.cleanDisk\(data\.memModels\),/);
  assert.match(read('src/server/team.ts'), /memory: r\.ok && x\.memory === true \}\)\);/);
  assert.match(read('src/server/core.ts'), /chatModels\.memory = memoryDir\(\);/);
  const start = read('tools/usbnode/start.sh');
  assert.match(start, /mount -t tmpfs -o size=80%,mode=0700,uid="\$\(id -u "\$NODE_USER"\)",gid="\$\(id -g "\$NODE_USER"\)" tomlin-models \/run\/tomlin-node\/models/);
  assert.ok(start.includes(MOUNTED));
});

test('the move window: the two choices by their names, stream first where the PC can, each saying its cost', () => {
  const page = read('public/index.html');
  assert.match(page, /<button class="move-tile" type="button" role="radio" id="desk-move-drive"><strong>Copy file<\/strong>/);
  assert.match(page, /<button class="move-tile" type="button" role="radio" id="desk-move-memory"><strong>Stream on demand<\/strong>/);
  const home = read('public/home.js');
  assert.ok(home.includes("moveDlg.where = !ways.memory ? 'memory' : 'drive';"));
  assert.ok(home.includes('Kept on its drive across power-off: no transfer next time.'));
  assert.ok(home.includes('Held in its memory, nothing written to its drive. Gone at power-off, and copied again when next needed.'));
  assert.ok(home.includes("...(moveDlg.where === 'memory' && kind === 'chat' ? { where: 'memory' } : {})"));
  // A tile that cannot get there the chosen way is shown and cannot be pressed (the drive's free space, or the memory's).
  assert.ok(home.includes("'No room in its memory' : 'No room on its drive'"));
  assert.ok(home.includes('net?.free != null && bytes + spare > net.free'));
});

// The window's own sums, run as the page runs them.
test('the window\'s sums: what each way says for a file against the drive\'s and the memory\'s free space', () => {
  const home = read('public/home.js');
  const src = /const way = bytes => \(\{[\s\S]*?\n  \}\);\n/.exec(home)![0];
  const run = (net: unknown, bytes: number) => new Function('net', 'bytes', 'spare', 'pcName', 'gb', 'moveCap', `${src}\nreturn way(bytes);`)(net, bytes, 2 * GB, 'USB node', (n: number) => `${(n / GB).toFixed(1)} GB`, (x: string) => `${x.charAt(0).toUpperCase()}${x.slice(1)}.`) as { drive: string; memory: string };
  const stick = { free: 9 * GB, stream: '', memFree: 20 * GB };
  assert.deepEqual(run(stick, 1.6 * GB), { drive: '', memory: '' });
  const big = run(stick, 16 * GB);
  assert.match(big.drive, /^Not enough room: its drive has 9\.0 GB free, and 16\.0 GB is needed with 2\.0 GB kept free\.$/);
  assert.equal(big.memory, '');
  assert.match(run({ ...stick, memFree: 4 * GB }, 16 * GB).memory, /^Not enough memory: 4\.0 GB is free for models there/);
  assert.equal(run({ free: null, stream: '"Worker PC" cannot hold a model in memory', memFree: null }, 5 * GB).memory, '"Worker PC" cannot hold a model in memory.');
  assert.equal(run(null, 5 * GB).memory, 'USB node did not say whether it can.');
});

test('Go with this config ends on DONE and, opened for a hire, their card: New chat, Edit staff, Memory, and Resume chat on each recent chat', () => {
  const finder = read('public/finder.js');
  assert.match(finder, /el\('strong', \{ text: 'DONE' \}\)/);
  const done = /function finderDone\(said\) \{[\s\S]*?\n\}\n/.exec(finder)![0];
  for (const words of ["text: 'New chat'", "text: 'Edit staff'", "text: 'Memory'", "text: 'Recent chats'", '`Model: ${info.model}`']) assert.ok(done.includes(words), words);
  // Their chats are the person page's own rows (each with its Resume chat), and the card's figures are the page's.
  assert.match(done, /personChatRows\(list, who, s\.name,/);
  assert.match(done, /app\.personInfo\?\.\(who\.slice\(6\)\)/);
  assert.match(read('public/chats.js'), /text: 'Resume chat'/);
  assert.match(read('public/home.js'), /app\.personInfo = id => \{/);
  // Both ends of Go: the setup it has now, and one that was applied. After a hire (ask) the window closes as before.
  assert.match(finder, /return finderDone\('That is the setup it has now: nothing to change\.'\);/);
  assert.match(finder, /if \(finder\.t\.ask\) return finderBox\(\)\.close\(\);\n      return finderDone\(said\);/);
  // Edit staff opens it for the hire, so the button names them.
  assert.match(read('public/team.js'), /app\.finderButton\(m\.model, \{ name: m\.name, who: `staff:\$\{m\.id\}` \}\)/);
});
