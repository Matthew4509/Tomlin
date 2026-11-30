// Add my new sticks (Settings, Manage; public/home.js addMySticks): the page's own function run against stand-in
// answers. Only sticks minted here that are not linked are added (a stick minted again included), each with the admin
// key; a name another linked PC has already is numbered; one that fails is named in the end line, the rest still added.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const home = readFileSync(new URL('../public/home.js', import.meta.url), 'utf8');
const src = `${/const STOCK_NAME = .*/.exec(home)?.[0]}\n${/async function addMySticks\([\s\S]*?\r?\n\}\r?\n/.exec(home)?.[0]}`;

function run(found: object[], linkedNames: string[], refuse: string[] = [], suggest: Record<string, string> = {}) {
  const calls: { path: string; body: any }[] = [];
  let k = 0;
  const api = async (path: string, body?: any) => {
    calls.push({ path, body });
    if (path === '/api/remotes' && body?.action === 'scan') return { found };
    if (path === '/api/nodes/others') return { pcs: linkedNames.map(name => ({ name })) };
    if (path === '/api/remotes' && body?.action === 'add') {
      if (refuse.includes(body.url)) throw new Error('That PC said: no');
      return { linked: { id: `pc${++k}`, name: 'USB node', ...(suggest[body.url] ? { suggest: suggest[body.url] } : {}) } };
    }
    if (path === '/api/pc/profile') return {};
    throw new Error(`not expected: ${path}`);
  };
  const fn = new Function('api', '$', 'app', 'refreshPcs', 'refreshOthers', `${src}; return addMySticks;`)(api, () => null, {}, () => {}, () => {});
  return { calls, go: () => fn() as Promise<string> };
}

test('the page has Add my new sticks, and its function is found', () => {
  assert.ok(src, 'addMySticks in public/home.js');
  const manage = readFileSync(new URL('../public/manage.js', import.meta.url), 'utf8');
  assert.match(manage, /row\('sticks', mark\(ICON_STICK\), 'Add my new sticks'/);
  assert.match(manage, /await addMySticks\(step\)/);
});

test('only new sticks minted here are added, with the admin key, and a name already taken is numbered', async () => {
  const found = [
    { url: 'http://192.168.1.50:8741', name: 'USB node', mine: true, linked: false, broken: false },
    { url: 'http://192.168.1.51:8741', name: 'USB node', mine: true, linked: false, broken: false },
    { url: 'http://192.168.0.178:8741', name: 'USB node', mine: true, linked: true, broken: false },
    { url: 'http://192.168.0.20:8741', name: 'Study PC', mine: false, linked: false, broken: false },
  ];
  const r = run(found, ['USB node', 'Study PC']);
  const said = await r.go();
  const adds = r.calls.filter(c => c.body?.action === 'add');
  assert.deepEqual(adds.map(c => c.body), [{ action: 'add', url: found[0].url, adminKey: true }, { action: 'add', url: found[1].url, adminKey: true }]);
  assert.deepEqual(r.calls.filter(c => c.path === '/api/pc/profile').map(c => c.body), [{ id: 'pc1', name: 'USB node 2' }, { id: 'pc2', name: 'USB node 3' }]);
  assert.equal(said, 'Added 2 sticks: "USB node 2", "USB node 3". One that is behind this PC can now be updated with Update all.');
});

test('a stick is named after its hardware; two of the same kind are numbered', async () => {
  const found = ['176', '177'].map(n => ({ url: `http://192.168.0.${n}:8741`, name: 'USB node', mine: true, linked: false, broken: false }));
  const hp = 'HP EliteDesk 800 G1 SFF 24 GB';
  const r = run(found, ['Study PC'], [], { [found[0].url]: hp, [found[1].url]: hp });
  assert.match(await r.go(), /^Added 2 sticks: "HP EliteDesk 800 G1 SFF 24 GB", "HP EliteDesk 800 G1 SFF 24 GB 2"\./);
  assert.deepEqual(r.calls.filter(c => c.path === '/api/pc/profile').map(c => c.body.name), [hp, `${hp} 2`]);
});

test('a stick minted again on a PC this one knows comes back under that PC\'s name, not renamed', async () => {
  const found = [{ url: 'http://192.168.0.188:8741', name: 'USB node', mine: true, linked: false, broken: false, heals: { id: 'old1', name: 'HP 800 G1 24 GB', byCard: true } }];
  const calls: { path: string; body: any }[] = [];
  const api = async (path: string, body?: any) => {
    calls.push({ path, body });
    if (body?.action === 'scan') return { found };
    if (path === '/api/nodes/others') return { pcs: [{ name: 'USB node' }] };
    if (body?.action === 'add') return { linked: { id: 'new1', name: 'USB node', suggest: 'HP EliteDesk 800 G1 SFF 24 GB', healed: { from: 'old1' } } };
    throw new Error(`not expected: ${path}`);
  };
  const go = new Function('api', '$', 'app', 'refreshPcs', 'refreshOthers', `${src}; return addMySticks;`)(api, () => null, {}, () => {}, () => {});
  assert.equal(await go(), 'Added 1 stick: "HP 800 G1 24 GB" (minted again). One that is behind this PC can now be updated with Update all.');
  assert.ok(!calls.some(c => c.path === '/api/pc/profile'), 'its name is not changed');
});

test('one that fails is named and the others are still added; nothing new says so', async () => {
  const found = [
    { url: 'http://192.168.1.50:8741', name: 'USB node', mine: true, linked: false, broken: false },
    { url: 'http://192.168.1.51:8741', name: 'USB node', mine: true, linked: false, broken: false },
  ];
  const r = run(found, [], ['http://192.168.1.50:8741']);
  const said = await r.go();
  assert.match(said, /^Added 1 stick: "USB node"\. .* Not added: "USB node" at 192.168.1.50:8741: That PC said: no$/);
  assert.equal(await run([{ url: 'http://x:8741', name: 'USB node', mine: true, linked: true, broken: false }], []).go(), 'Every stick minted here that answered is linked already.');
  assert.match(await run([], []).go(), /^No PC started from a stick minted here answered/);
});
