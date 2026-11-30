// Putting a hire back on a PC with the model they had: a hire on a linked PC's model keeps that model's name when the
// PC is gone (a Bootable USB stick started again, a PC unlinked), and the move window offers to copy this PC's file of
// the same name to the PC they are put on. After a move or a new model, the speed test is offered when the model was
// never tested there, and the chat's gear box has its own line for it. Run: node --test test/putback.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { sameFileHere } from '../src/hiremodel.ts';

const read = (f: string) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const home = read('public/home.js');
const grab = (re: RegExp) => re.exec(home)![0];
const GB = 2 ** 30;
const GONE = 'remote:aaaa2222:Fakemodel-2B-Q4_K_M.gguf';

test('this PC\'s copy of a linked PC\'s model is found by its file name, in any folder and any case', () => {
  assert.equal(sameFileHere(GONE, [{ id: 'Other-7B.gguf' }, { id: '*/fakemodel-2b-q4_k_m.gguf' }]), '*/fakemodel-2b-q4_k_m.gguf');
  assert.equal(sameFileHere(GONE, [{ id: 'Fakemodel-2B-Q4_K_M.gguf' }]), 'Fakemodel-2B-Q4_K_M.gguf');
});

test('no copy is named for a model of this PC, a PC\'s loaded model, another file, or an Ollama model', () => {
  assert.equal(sameFileHere('Fakemodel-2B-Q4_K_M.gguf', [{ id: 'Fakemodel-2B-Q4_K_M.gguf' }]), '');
  assert.equal(sameFileHere('remote:aaaa2222', [{ id: 'Fakemodel-2B-Q4_K_M.gguf' }]), '');
  assert.equal(sameFileHere(GONE, [{ id: 'Fakemodel-2B-Q8_0.gguf' }]), '');
  assert.equal(sameFileHere(GONE, [{ id: 'ollama:Fakemodel-2B-Q4_K_M' }]), '');
  assert.equal(sameFileHere(null, [{ id: 'Fakemodel-2B-Q4_K_M.gguf' }]), '');
});

const src = [grab(/const workOf = .*\n/), grab(/function deskModels\(s, pc\) \{[\s\S]*?\n\}\n/), grab(/function deskFit\(s, pc\) \{[\s\S]*?\n\}\n/), grab(/const moveFit = .*\n/)].join('\n');
function fitOn(chat: unknown[], s: Record<string, unknown>) {
  const data = { here: { ram: 32 * GB, vram: 0 }, pcs: [{ id: 'stick', ok: true, ram: 16 * GB, vram: 0 }], hireChoices: { chat } };
  const sandbox: Record<string, unknown> = { team: { data }, GB, visibleModels: (l: unknown[]) => l, s, out: null };
  runInNewContext(`${src}\nout = deskFit(s, 'stick');`, sandbox);
  return sandbox.out as { fit: string; drop: boolean; hint: string } | null;
}
const rosa = { id: 'r', name: 'Rosa', kind: 'chat', model: GONE, modelName: '', modelFile: 'Fakemodel-2B', pcGone: true, pcId: 'aaaa2222' };
const copy = { id: '*/Fakemodel-2B-Q4_K_M.gguf', name: 'Fakemodel-2B', need: 3 * GB, ramFit: 'ok' };

test('a hire whose PC is gone can be dropped on a PC with no models when this PC has their model\'s file', () => {
  assert.deepEqual({ ...fitOn([copy], { ...rosa, sendId: copy.id }) }, { fit: 'maybe', drop: true, hint: 'No model for them here: drop to see other ways' });
});

test('the copy is not offered to a PC it would not fit, and there is then nothing for them there', () => {
  const r = fitOn([{ ...copy, need: 40 * GB }], { ...rosa, kind: 'image', sendId: copy.id });
  assert.equal(r?.drop, false);
});

test('with no copy here, a chat hire can still be dropped: the window looks for a download', () => {
  assert.equal(fitOn([], { ...rosa, sendId: '' })?.drop, true);
});

const move = /async function deskMove\(s, pc, pcName\) \{[\s\S]*?\n\}\n/.exec(home)![0];

test('the move window sends this PC\'s copy for a hire on a linked PC\'s model, and names the model', () => {
  assert.match(move, /const own = s\.model && !String\(s\.model\)\.startsWith\('remote:'\) \? s\.model : s\.sendId \|\| '';/);
  assert.match(move, /const uses = s\.modelGone \? \(s\.modelWas \|\| ''\) : \(s\.modelName \|\| s\.modelFile \|\| ''\);/);
  assert.match(move, /short\(s\.modelName \|\| s\.modelFile\)/);
  assert.match(move, /was on a PC that is no longer linked, and \$\{pcName\} does not have it\./);
  assert.doesNotMatch(move, /has \$\{s\.modelName\}/, 'a hire with no name for their model is not told "has , ..."');
});

test('the server tells the page the model\'s name, this PC\'s copy and whether the PC is gone', () => {
  const team = read('src/server/team.ts');
  assert.match(team, /modelFile: where\.kind === 'remote' && where\.model && !video/);
  assert.match(team, /sendId: video \? '' : sameFileHere\(m\.model, image \? pictures\.filter\(x => x\.installed\) : chats\)/);
  assert.match(team, /pcGone: where\.kind === 'remote' && !s\.remotes\.some\(x => x\.id === where\.pc\)/);
});

test('after a move or another model, the speed test is offered when the model was never tested', () => {
  const team = read('public/team.js');
  const offer = /app\.offerTest = async id => \{[\s\S]*?\n\};\n/.exec(team)![0];
  assert.match(offer, /app\.finderOffer\(m\.model\)/);
  assert.match(offer, /if \(!offer\) return;/, 'a tested model asks nothing');
  assert.match(offer, /has not been speed tested yet/);
  assert.match(offer, /text: 'Optimize'/);
  assert.match(offer, /text: 'Not now'/);
  assert.match(offer, /if \(pick\) await app\.openFinder/, 'the test opens only on Optimize, and runs only on its own Start');
  assert.match(team, /app\.afterMove = async id => \{[\s\S]*?app\.offerTest\?\.\(id\)/);
  assert.match(team, /if \(key === 'model' && sel\.value\) await app\.offerTest\?\.\(m\.id\);/);
  assert.match(home, /if \(app\.afterMove\) await app\.afterMove\(moved\);/, 'the move window goes through afterMove, so Edit staff behind it is drawn again too');
});

test('the gear box has "Run auto test to find best settings?" under Model, above the settings it finds', () => {
  const html = read('public/index.html');
  const at = html.indexOf('>Run auto test to find best settings?</button>');
  assert.ok(at > html.indexOf('<span>Model</span><select class="model">'), 'under Model');
  assert.ok(at < html.indexOf('id="live-stats"'), 'above the settings');
  const chats = read('public/chats.js');
  assert.match(chats, /\$\('#ctx-find'\)\.addEventListener\('click'/);
  assert.match(chats, /if \(!m\?\.model \|\| m\.use\?\.pick\) return openStaff\(true, closeGear\);/, 'no model to test: Select model opens');
});

// ---- The drop screen: the model beside the machine, the sum, one press, and the two lists of tiles ----

test('the window is headed "Loading <model> on <machine>" when Continue gets their own model there', () => {
  assert.match(move, /main && uses \? `Loading \$\{uses\} on \$\{pcName\}` : `Move \$\{s\.name\} to \$\{pcName\}`/);
  assert.match(move, /main = \{ how: 'pick', model: same\.id, uses \}/);
  assert.match(move, /main = \{ how: 'send', send: own, uses \}/);
  assert.match(move, /main = \{ how: 'fetch', uses \}/);
  assert.match(move, /\$\('#desk-move-go'\)\.hidden = !main;/);
});

test('a model that does not fit says the sum and both ways on, and the lists open by themselves', () => {
  assert.match(move, /model \$\{gb\(mine\.bytes\)\} \+ context \$\{gb\(mine\.need - mine\.bytes\)\} = \$\{gb\(mine\.need\)\}/);
  assert.match(move, /Unable to load this model: select a different model, or move to another machine\./);
  assert.match(move, /sum\.classList\.toggle\('fault', mineFit === 'no'\)/);
  assert.match(move, /other\.open = !main;/);
});

test('machines that fit the model on the left, models that fit the machine on the right, each tile with its cost', () => {
  const html = read('public/index.html');
  const lists = /<details id="desk-move-other"[\s\S]*?<\/details>/.exec(html)![0];
  assert.match(lists, /<summary>Load a different model\?<\/summary>/);
  assert.ok(lists.indexOf('desk-move-pcs') < lists.indexOf('desk-move-models'), 'machines first');
  assert.match(move, /`Machines that fit \$\{uses\}`/);
  assert.match(move, /`Models that fit \$\{pcName\}`/);
  assert.match(move, /'Has it' : `Copy \$\{gb\(mine\?\.bytes \?\? 0\)\}`/);
  assert.match(move, /cost: `\$\{where === 'memory' \? 'Stream' : 'Copy'\} \$\{gb\(c\.bytes\)\}`/);
  assert.match(move, /'On it, loaded' : 'On it'/);
  assert.match(move, /'In use by its owner' : 'Off now'/, 'a machine that is off is shown, and cannot be pressed');
  assert.match(move, /onclick: \(\) => moveGo\(t\.act\)/, 'one click changes the model');
  assert.match(move, /deskMove\(s, x\.id, x\.name\)/, 'one click changes the machine');
});

test('once they are on a linked PC their chat model is loaded there at once, and a failed load is said', () => {
  const go = /async function moveGo\(act\) \{[\s\S]*?\n\}\n/.exec(home)![0];
  assert.match(go, /pc && kind === 'chat' && there \? await moveLoad\(run, pc, there, act\.uses, pcName\) : ''/);
  assert.match(go, /is on \$\{pcName\} now\. \$\{notLoaded\}/, 'they stay moved when the load fails');
  const load = /async function moveLoad\(run, pc, ref, uses, pcName\) \{[\s\S]*?\n\}\n/.exec(home)![0];
  assert.match(load, /api\('\/api\/network\/load', \{ pc, model \}\)/);
  assert.match(load, /only: 'state'/);
  assert.match(load, /did not load on \$\{pcName\}/);
});

test('the node has a door that loads a model before any question: not for a guest, not while its owner uses it', () => {
  const node = read('src/jobrun/node.ts');
  const door = /if \(p === '\/worker\/load'\) \{[\s\S]*?\n    \}\n/.exec(node)![0];
  assert.match(door, /if \(guest\) return workerJson\(res, 403/);
  assert.match(door, /if \(away && !only\) return workerJson\(res, 503/);
  const here = /async function loadHere\([\s\S]*?\n\}\n/.exec(node)![0];
  assert.match(here, /if \(only\) return \{ status: 200, json: now\(\) \};/, 'asking how it stands starts nothing');
  assert.match(here, /nodestaff\.modelRefusal\(id/, 'a model no longer there is refused');
  assert.match(here, /chatsMakeRoomFor\(id, forPc, link, at\)/, 'it makes room as an answer does');
  assert.match(here, /loadedFor\(id, forPc, link, true\)/, 'it counts as loaded for that PC, so it drops when unused');
  assert.match(here, /state: 'failed', error: \(e as Error\)\.message/);
  const copies = read('src/jobrun/copies.ts');
  assert.match(copies, /if \(status === 404\) return \{ status: 200, body: \{ state: 'old' \} \};/, 'an older TOMLIN there: it loads at the first message');
  assert.match(read('src/jobrun.ts'), /case '\/api\/network\/load': reply\(await loadOn\(b\)\); return true;/);
});

test('a hire with no PC left gets machines to choose in Works on, and Pick a model leads somewhere', () => {
  const team = read('public/team.js');
  assert.match(team, /if \(hirePcGone\(m\)\) return lostPcPart\(m, first\);/);
  const part = /function lostPcPart\(m, first\) \{[\s\S]*?\n\}\n/.exec(team)![0];
  assert.match(part, /pcChoices\(\)\.map\(p =>/, 'every machine, this PC too');
  assert.match(part, /app\.deskMove\(row, p\.id, p\.name\)/, 'one press opens the move window for that machine');
  assert.match(part, /'Keeps backups only' : p\.activity === 'offline' \? 'Off now' : p\.activity === 'owner' \? 'In use by its owner'/);
  assert.match(part, /`Choose a machine for \$\{first\}`/);
  const pick = /function pickButton\(m\) \{[\s\S]*?\n\}\n/.exec(team)![0];
  assert.match(pick, /!brainChoices\(m\)\.filter\(onPcOf\(pc\)\)\.length\) return void app\.openMove\(m, hirePcGone\(m\) \? '' : pc\);/, 'no model to pick where they work: the PC and model window opens');
  assert.match(team, /hirePcGone\(m\) \? 'choose a machine' : 'pick another model'/);
});

test('a recent chat with a hire can be dragged onto a PC: it moves the person', () => {
  const chats = read('public/chats.js');
  assert.match(chats, /if \(hire && typeof deskDrag === 'function'\) \{\n\s*deskDrag\(b, hire\);/);
  assert.match(chats, /Drag onto a PC to move \$\{hire\.name\} there/);
});
