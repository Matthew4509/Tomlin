// Audit of the page-side test-fault fixes (2.2.3): the linked PC window's "Loaded there now" line, Free its memory and
// the in-place line under the head (pcs.js); the office's standing and resting places (office.js); the linked artist's
// model in words (images.js); the two Project lists and the pictures pane's head (chats.js, faces.js); the folded
// @Name chips (charsets.js). The page scripts themselves are run here, in a small stand-in page: pcs.js, charsets.js
// and office.js whole (office.js with one line added that hands out its inner functions), the others by the function.
// A test marked todo is a fault left open (P2): it fails now and is counted as "todo", not as a failure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const read = (f: string) => readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
/** Lets every promise already answered run its course. */
const settle = async () => {
  for (let k = 0; k < 20; k++) await Promise.resolve();
  await new Promise(r => setTimeout(r, 0));
};
/** Function `name` of a page script, cut out by its braces (with `async` when it has it). */
function cut(js: string, name: string): string {
  const at = js.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `no function ${name}`);
  let depth = 0;
  let end = js.indexOf('{', at);
  for (let i = end; i < js.length; i++) {
    if (js[i] === '{') depth++;
    else if (js[i] === '}' && --depth === 0) { end = i + 1; break; }
  }
  return js.slice(js.lastIndexOf('\n', at) + 1, end);
}

// ---- A stand-in page: elements, el() and $() as public/app.js has them, focus, and simple selectors ----

function makeDom() {
  const doc: Any = { hidden: false };
  const camel = (k: string) => k.replace(/-(\w)/g, (_m, c: string) => c.toUpperCase());
  const dashed = (k: string) => k.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`);
  const simple = (n: Any, s: string): boolean => {
    const m = /^([a-zA-Z0-9]*)((?:[#.][\w-]+|\[[^\]]+\])*)$/.exec(s);
    if (!m) return false;
    if (m[1] && n.tagName !== m[1].toUpperCase()) return false;
    for (const part of m[2].match(/[#.][\w-]+|\[[^\]]+\]/g) ?? []) {
      if (part[0] === '#') { if (n.id !== part.slice(1)) return false; }
      else if (part[0] === '.') { if (!n.classList.contains(part.slice(1))) return false; }
      else {
        const a = /^\[([\w-]+)(?:="?([^"\]]*)"?)?\]$/.exec(part);
        if (!a) return false;
        if (a[1] === 'open' ? !n.open : !(a[1] in n.attrs)) return false;
        if (a[2] !== undefined && n.attrs[a[1]] !== a[2].replace(/\\(.)/g, '$1')) return false;
      }
    }
    return true;
  };
  const matchesPath = (n: Any, sel: string): boolean => {
    const parts = sel.split(/\s*>\s*|\s+/).filter(Boolean);
    if (!simple(n, parts.at(-1)!)) return false;
    let at = n.parentNode;
    for (let i = parts.length - 2; i >= 0; i--) {
      while (at && !simple(at, parts[i])) at = at.parentNode;
      if (!at) return false;
      at = at.parentNode;
    }
    return true;
  };
  class FakeNode {
    tagName: string;
    children: Any[] = [];
    parentNode: Any = null;
    attrs: Record<string, string> = {};
    text = '';
    listeners: Record<string, Any[]> = {};
    style: Any = { setProperty(k: string, v: string) { this[k] = v; }, removeProperty(k: string) { delete this[k]; } };
    data: Record<string, string> = {};
    dataset: Any;
    classList: Any;
    disabled = false;
    value = '';
    open = false;
    scrolled = 0;
    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      const self = this;
      this.dataset = new Proxy(this.data, { set: (t, k, v) => { t[String(k)] = String(v); self.attrs[`data-${dashed(String(k))}`] = String(v); return true; } });
      this.classList = {
        toggle(c: string, on?: boolean) { const s = new Set(self.className.split(/\s+/).filter(Boolean)); const want = on === undefined ? !s.has(c) : !!on; if (want) s.add(c); else s.delete(c); self.className = [...s].join(' '); return want; },
        add(...c: string[]) { for (const x of c) this.toggle(x, true); },
        remove(...c: string[]) { for (const x of c) this.toggle(x, false); },
        contains(c: string) { return self.className.split(/\s+/).includes(c); },
      };
    }
    get className() { return this.attrs.class ?? ''; }
    set className(v: string) { this.attrs.class = String(v); }
    get id() { return this.attrs.id ?? ''; }
    set id(v: string) { this.attrs.id = String(v); }
    get hidden() { return 'hidden' in this.attrs; }
    set hidden(v: boolean) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden; }
    get title() { return this.attrs.title ?? ''; }
    set title(v: string) { this.attrs.title = String(v); }
    get src() { return this.attrs.src ?? ''; }
    set src(v: string) { this.attrs.src = String(v); }
    get placeholder() { return this.attrs.placeholder ?? ''; }
    set placeholder(v: string) { this.attrs.placeholder = String(v); }
    setAttribute(k: string, v: unknown) {
      if (k === 'disabled') this.disabled = true;
      if (k === 'value') this.value = String(v);
      if (k === 'open') this.open = true;
      this.attrs[k] = String(v);
      if (k.startsWith('data-')) this.data[camel(k.slice(5))] = String(v);
    }
    getAttribute(k: string) { return k in this.attrs ? this.attrs[k] : null; }
    removeAttribute(k: string) { delete this.attrs[k]; }
    get textContent(): string { return this.children.length ? this.children.map(c => (typeof c === 'string' ? c : c.textContent)).join('') : this.text; }
    set textContent(v: unknown) { for (const c of this.children) if (typeof c === 'object') c.parentNode = null; this.children = []; this.text = v == null ? '' : String(v); }
    get firstChild() { return this.children[0] ?? null; }
    get lastChild(): Any {
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      const self = this;
      const c = this.children.at(-1);
      if (typeof c !== 'string') return c ?? null;
      return { get textContent() { return self.children.at(-1); }, set textContent(v: unknown) { self.children[self.children.length - 1] = String(v); } };
    }
    adopt(k: Any): Any[] { if (k == null) return []; if (typeof k !== 'object') return k === '' ? [] : [String(k)]; if (k.parentNode) k.remove(); k.parentNode = this; return [k]; }
    flush() { if (this.text) { this.children.push(this.text); this.text = ''; } }
    append(...kids: Any[]) { this.flush(); for (const k of kids) this.children.push(...this.adopt(k)); }
    prepend(...kids: Any[]) { this.flush(); this.children.unshift(...kids.flatMap(k => this.adopt(k))); }
    after(...kids: Any[]) { const p = this.parentNode; if (!p) return; const i = p.children.indexOf(this); p.children.splice(i + 1, 0, ...kids.flatMap(k => p.adopt(k))); }
    replaceChildren(...kids: Any[]) {
      for (const c of this.children) if (typeof c === 'object') c.parentNode = null;
      this.children = [];
      this.text = '';
      for (const k of kids) this.children.push(...this.adopt(k));
      // As a browser does: an element taken off the page loses the keyboard to <body>.
      if (!doc.activeElement.isConnected) doc.activeElement = doc.body;
    }
    remove() { const p = this.parentNode; if (!p) return; p.children = p.children.filter((c: Any) => c !== this); this.parentNode = null; if (!doc.activeElement.isConnected) doc.activeElement = doc.body; }
    get isConnected(): boolean { for (let n: Any = this; n; n = n.parentNode) if (n === doc.body) return true; return false; }
    contains(o: Any): boolean { for (let n = o; n; n = n.parentNode) if (n === this) return true; return false; }
    addEventListener(t: string, f: Any) { (this.listeners[t] ??= []).push(f); }
    dispatch(t: string) { const e = { type: t, target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} }; return Promise.all((this.listeners[t] ?? []).map(f => f(e))); }
    click() { return this.disabled ? Promise.resolve([]) : this.dispatch('click'); }
    focus() { if (this.isConnected) doc.activeElement = this; }
    scrollIntoView() { this.scrolled++; }
    showModal() { this.open = true; }
    close() { if (!this.open) return undefined; this.open = false; return this.dispatch('close'); }
    getClientRects() { return []; }
    closest(sel: string): Any { for (let n: Any = this; n; n = n.parentNode) if (simple(n, sel.trim().split(/\s+/).at(-1)!)) return n; return null; }
    *walk(): Generator<Any> { for (const c of this.children) if (typeof c === 'object') { yield c; yield* c.walk(); } }
    querySelectorAll(sel: string): Any[] { return [...this.walk()].filter(n => sel.split(',').some(s => matchesPath(n, s.trim()))); }
    querySelector(sel: string): Any { return this.querySelectorAll(sel)[0] ?? null; }
    get innerHTML(): string { return this.children.map(c => (typeof c === 'string' ? c : c.outerHTML)).join('') + this.text; }
    set innerHTML(_v: string) { this.textContent = ''; }
    get outerHTML(): string { return `<${this.tagName} ${JSON.stringify(this.attrs)}>${this.innerHTML}`; }
  }
  doc.body = new FakeNode('body');
  doc.activeElement = doc.body;
  doc.createElement = (t: string) => new FakeNode(t);
  doc.querySelector = (s: string) => doc.body.querySelector(s);
  doc.querySelectorAll = (s: string) => doc.body.querySelectorAll(s);
  doc.addEventListener = () => {};
  const $ = (sel: string, root: Any = doc): Any => root.querySelector(sel);
  // public/app.js's el, word for word.
  const el = (tag: string, attrs: Record<string, Any> = {}, ...kids: Any[]): Any => {
    const e = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids) if (k != null) e.append(k);
    return e;
  };
  /** An element with this id on the page, for a script that looks it up. */
  const need = (id: string, tag = 'div', parent: Any = doc.body): Any => { const e = el(tag, { id }); parent.append(e); return e; };
  return { document: doc, $, el, need };
}

// ---- pcs.js, whole, with home.js's own findAgainButton; every request waits until the test answers it ----

function loadPcs() {
  const dom = makeDom();
  const { document, $, el, need } = dom;
  const dlg = need('pc-dlg', 'dialog');
  const body = need('pc-body', 'div', dlg);
  for (const [id, tag] of [['pc-title', 'h2'], ['pc-said', 'p'], ['pc-ask', 'div'], ['pc-more', 'button']]) need(id, tag, dlg);
  type Call = { path: string; body: Any; resolve: (v: Any) => void; reject: (e: Error) => void };
  const calls: Call[] = [];
  const pending: Call[] = [];
  const api = (path: string, sent?: Any) => new Promise((resolve, reject) => { const c = { path, body: sent, resolve, reject }; calls.push(c); pending.push(c); });
  const app: Any = { finderButton: () => el('button'), speedLink: () => el('button'), speedWords: () => '', avatar: () => el('span'), pcLabel: (id: string) => (id === 'here' ? 'My PC' : `PC ${id}`) };
  const ctx: Any = { document, $, el, api, app, console, setTimeout, clearTimeout, Promise, encodeURIComponent, Date, Math, JSON, Object, String, Number, Array, Set, Map, Intl, Error, CSS: { escape: (s: string) => s } };
  vm.createContext(ctx);
  const home = read('home.js');
  vm.runInContext(`${cut(home, 'findAgainButton')}\napp.findAgainButton = findAgainButton;`, ctx);
  // What pcs.js borrows from the page's other scripts, as plain stand-ins.
  vm.runInContext(`
    var pcTitle = v => v.name;
    var pcVersionWords = () => ({ line: 'version', button: 'Update' });
    var askHere = async () => true;
    var refreshPcs = () => {};
    var svgIcon = () => el('svg', {}, el('path'));
    var initials = n => String(n).slice(0, 2);
    var sayHere = (box, t) => { box.textContent = t; };
  `, ctx);
  vm.runInContext(read('pcs.js'), ctx, { filename: 'pcs.js' });
  /** Answers the oldest waiting request whose path holds `part`. */
  const answer = async (part: string, value: Any, fail = false) => {
    const i = pending.findIndex(c => c.path.includes(part));
    assert.ok(i >= 0, `no request waiting for ${part} (waiting: ${pending.map(c => c.path).join(', ') || 'none'})`);
    const [c] = pending.splice(i, 1);
    if (fail) c.reject(Object.assign(new Error(String(value)), { status: 409 }));
    else c.resolve(value);
    await settle();
  };
  const button = (words: string) => body.querySelectorAll('button').find((b: Any) => b.textContent.includes(words));
  const near = () => body.querySelector('#pc-near-said');
  /** Opens a linked PC's window and answers its two reads (as it said last, then now). */
  const open = async (id: string, v: Any) => {
    app.openPc(id);
    await answer(`id=${id}&quick=1`, { ...v, checking: true });
    await answer(`/api/pc?id=${id}`, v);
  };
  return { dom, app, dlg, body, calls, pending, answer, button, near, open };
}
/** A PC's window data, as GET /api/pc answers (src/server/costs.ts pcView): the parts the window reads. */
const pcData = (id: string, o: Any = {}) => ({
  id, name: id === 'here' ? 'My PC' : `PC ${id}`, ownName: `PC ${id}`, profile: { model: '', photo: null, name: '' }, here: id === 'here', online: true, look: null, checking: false, version: '2.2.3', installed: null, memory: null,
  build: 'abc1234', update: null, updating: null, pull: null, off: null, ours: '2.2.3', ourBuild: 'abc1234', fault: '', synced: true, up: null, saidAt: null, checks: null, meter: null,
  mine: { tally: { in: 0, cached: 0, out: 0, ms: 0, answers: 0 }, costs: [] }, rows: [], power: { watts: 0, kwh: 0 }, apis: [], defaults: [], checked: '', cpu: null, disk: null, drives: [], diskThere: null,
  models: [], staff: [], top: [], ...o,
});
const model = (id: string, o: Any = {}) => ({ id, name: `Model ${id}`, kind: 'chat', bytes: 1, need: 1, loaded: false, busy: false, hidden: false, ...o });

test('U-01: a late answer to Free its memory, after the window is closed, never draws a linked PC\'s models into Settings > This PC', async () => {
  const h = loadPcs();
  const host = h.dom.need('node-models');
  const ask = h.dom.need('node-models-ask');
  await h.open('A', pcData('A', { models: [model('a1', { loaded: true })] }));
  void h.button('Free its memory').click();
  await settle();
  // The window is closed and Settings > This PC is opened while that PC is still being asked.
  h.dlg.close();
  h.app.pcModelsInto(host, ask, null);
  await h.answer('/api/pc?id=here', pcData('here', { models: [model('mine')] }));
  assert.match(host.textContent, /Model mine/, 'this PC\'s own models are on its page');
  await h.answer('/api/network/free', { said: 'Unloaded.' });
  if (h.pending.some(c => c.path.includes('/api/pc?id=A'))) await h.answer('/api/pc?id=A', pcData('A', { models: [model('a1')] }));
  assert.doesNotMatch(host.textContent, /Model a1/, 'Settings > This PC lists the linked PC\'s models');
  assert.match(host.textContent, /Model mine/, 'this PC\'s own models are gone from its own page');
});

test('U-02: a late answer to Find it on my network for one PC is not said in another PC\'s window, and does not turn that window into the first PC\'s',async () => {
  const h = loadPcs();
  await h.open('A', pcData('A', { online: false, fault: 'This PC is not answering.' }));
  void h.button('Find it on my network').click();
  await settle();
  h.dlg.close();
  await h.open('B', pcData('B', { models: [model('b1', { loaded: true })] }));
  assert.equal(h.near().hidden, true, 'the other PC\'s window starts with nothing said');
  await h.answer('/api/remotes', { note: 'It was found at another address.' });
  const said = h.near();
  assert.ok(!said || said.hidden || !said.textContent, `PC A's outcome is said in PC B's window: ${said?.textContent}`);
  if (h.pending.some(c => c.path.includes('/api/pc?id=A'))) await h.answer('/api/pc?id=A', pcData('A', { models: [model('a1')] }));
  assert.equal(h.dom.$('#pc-title').textContent, 'PC B', 'the window opened for PC B shows PC B');
  assert.match(h.body.textContent, /Model b1/);
});

test('U-03: after Free its memory the keyboard stays in the window (its button, or the window itself), not on <body>',async () => {
  const h = loadPcs();
  const v = pcData('A', { models: [model('a1', { loaded: true })] });
  await h.open('A', v);
  const free = h.button('Free its memory');
  free.focus();
  void free.click();
  await settle();
  await h.answer('/api/network/free', { said: 'It is answering, so it was left.' });
  await h.answer('/api/pc?id=A', v);
  assert.notEqual(h.dom.document.activeElement, h.dom.document.body, 'the redraw dropped the keyboard onto <body>');
  assert.ok(h.dlg.contains(h.dom.document.activeElement));
});

test('U-04: "Nothing is loaded there now." is not said of a PC that says it has a model loaded (one outside the list it lends)',async () => {
  const h = loadPcs();
  // An older TOMLIN, or a PC that lends none of its models: its hello names what it has loaded, and its list is empty.
  // Its state is then "on" (src/home.ts pcLook); "asleep" is the state with no model loaded.
  await h.open('A', pcData('A', { models: [], look: { state: 'on', text: 'On', activity: 'available', word: 'Available' } }));
  assert.doesNotMatch(h.body.textContent, /Nothing is loaded there now/);
  assert.match(h.body.textContent, /A model is loaded there now: not one it lends to this PC\./);
  // Its Network card offers Free its memory for such a PC (its hello names a model), so its window does too: one rule.
  assert.ok(h.button('Free its memory'), 'the window offers Free its memory when something is loaded there');
  assert.match(read('home.js'), /app\.freeOffered\?\.\(\{ answers: p\.ok, away, backupsOnly: p\.backupsOnly, can: p\.can \?\? \[\], loaded: p\.model \|\| p\.image\?\.model \|\| p\.models\?\.some\(m => m\.loaded \|\| m\.busy\) \}\) \? el\('button', \{ class: 'btn', type: 'button', text: 'Free its memory'/);
  // Named when that PC's answer names it; asleep (nothing loaded) says so and offers nothing to free.
  const named = loadPcs();
  await named.open('A', pcData('A', { loadedNames: ['Qwen 9B'], look: { state: 'on', text: 'On', activity: 'available', word: 'Available' } }));
  assert.match(named.body.textContent, /Loaded there now: Qwen 9B \(not one it lends to this PC\)\./);
  const asleep = loadPcs();
  await asleep.open('A', pcData('A', { look: { state: 'asleep', text: 'Asleep: no model loaded', activity: 'available', word: 'Asleep' } }));
  assert.match(asleep.body.textContent, /Nothing is loaded there now\./);
  assert.equal(asleep.button('Free its memory'), undefined);
  // Logged off by its owner: not offered, as on its card.
  const away = loadPcs();
  await away.open('A', pcData('A', { models: [model('a1', { loaded: true })], look: { state: 'off', text: 'Logged off', activity: 'owner', word: 'In use by its owner' } }));
  assert.equal(away.button('Free its memory'), undefined);
});

test('U-05: the loaded line and Free its memory: only for a PC that answers; the button cannot be pressed twice, an error is said in place and kept over the redraw', async () => {
  for (const v of [pcData('A', { online: false, fault: 'This PC is not answering.' }), pcData('A', { online: true, fault: 'It answered but said: no.' })]) {
    const h = loadPcs();
    await h.open('A', v);
    assert.doesNotMatch(h.body.textContent, /loaded there now/i);
    assert.equal(h.button('Free its memory'), undefined);
  }
  const h = loadPcs();
  const v = pcData('A', { models: [model('a1', { loaded: true }), model('p1', { kind: 'image', busy: true })] });
  // Drawn as it said last (still being asked): no "Nothing is loaded" before it answers.
  h.app.openPc('A');
  await h.answer('id=A&quick=1', { ...pcData('A'), checking: true });
  assert.doesNotMatch(h.body.textContent, /Nothing is loaded there now/);
  await h.answer('/api/pc?id=A', v);
  assert.match(h.body.textContent, /Loaded there now: Model a1, Model p1 \(drawing\)\./);
  const free = h.button('Free its memory');
  assert.equal(free.getAttribute('data-key'), 'pc-free:A');
  void free.click();
  void free.click();
  await settle();
  assert.equal(h.calls.filter(c => c.path === '/api/network/free').length, 1, 'asked once');
  await h.answer('/api/network/free', 'Its owner has not ticked the box.', true);
  assert.equal(h.near().textContent, 'Its owner has not ticked the box.');
  await h.answer('/api/pc?id=A', v);
  assert.equal(h.near().textContent, 'Its owner has not ticked the box.', 'kept over the redraw');
  assert.match(h.near().className, /fault-line/);
  assert.equal(h.button('Free its memory').disabled, false);
  assert.equal(h.dom.$('#pc-said').scrolled, 0, 'the window did not jump to its foot');
  // Opened again: nothing said.
  await h.open('A', v);
  assert.equal(h.near().hidden, true);
});

test('U-06: Settings > This PC draws before any PC window was opened (nothing of the in-place line is read before it exists)', async () => {
  const h = loadPcs();
  const host = h.dom.need('node-models');
  h.app.pcModelsInto(host, h.dom.need('node-models-ask'), null);
  await h.answer('/api/pc?id=here', pcData('here', { models: [model('mine')] }));
  assert.match(host.textContent, /Model mine/);
});

// ---- office.js, whole: one line added so the test can reach its placement function and its people ----

function loadOffice(rooms?: Any) {
  const hook = 'app.office = {';
  const js = read('office.js');
  assert.ok(js.includes(hook));
  /** Stands in for anything the office draws on or asks: every property and call answers another one. */
  const stub = (): Any => {
    const kept: Record<string | symbol, Any> = {};
    return new Proxy(function () {}, {
      get(_t, k) {
        if (k === Symbol.iterator) return function* () {};
        if (k === Symbol.toPrimitive) return () => '';
        if (k === 'then') return undefined;
        if (k === 'length') return 0;
        return (kept[k] ??= stub());
      },
      set(_t, k, v) { kept[k] = v; return true; },
      apply: () => stub(),
      construct: () => stub(),
    });
  };
  const app: Any = {};
  const document = stub();
  document.hidden = false;
  document.querySelectorAll = () => [];
  const ctx: Any = {
    app, console, performance, Math, Date, JSON, Map, Set, Promise, Int32Array, Array, Object, String, Number, Symbol, Error, Infinity,
    el: () => stub(), $: () => stub(), api: () => new Promise(() => {}), document, window: {}, homeUi: {}, localStorage: { getItem: () => null, setItem() {} },
    matchMedia: () => ({ matches: false, addEventListener() {} }), requestAnimationFrame: () => 0, setTimeout: () => 0, setInterval: () => 0, clearTimeout() {}, clearInterval() {},
  };
  vm.createContext(ctx);
  vm.runInContext(js.replace(hook, `${hook} __t: { world, step, walkable, regrid, blocksOf, REST, ROOMS },`), ctx, { filename: 'office.js' });
  const t = app.office.__t;
  if (rooms) {
    t.world.rooms = rooms;
    t.world.blocks = t.blocksOf();
    t.regrid();
  }
  const people = (): Any[] => [...t.world.people.values()];
  /** Inside one of the four rooms, clear of its walls. */
  const inRoom = (x: number, y: number) => t.ROOMS.some((r: Any) => x > r.x + 9 && x < r.x + r.w - 9 && y > r.y + 9 && y < r.y + r.h - 9);
  return { app, t, people, inRoom };
}
const desksOf = (n: number) => Array.from({ length: n }, (_, i) => ({ key: i ? `pc${i}` : '', name: `PC ${i}`, activity: 'available' }));
const hire = (id: string, pcId: string, doing: string, idleFor: number | null = null) => ({ id, name: id, pcId, doing, state: doing === 'resting' ? 'asleep' : 'on', idleFor });
const FURNISHED = { boardroom: { table: false, chairs: 0, whiteboard: false, plants: false, clock: false, cooler: false }, lounge: { armchair: true, bookcase: true, sofa: true, tv: true, gym: true, arcade: true }, desks: {}, rest: ['coffee', 'vending', 'lunch', 'tv', 'library', 'chat', 'nap', 'treadmill', 'weights', 'arcade'], away: ['tv', 'library', 'chat', 'nap', 'treadmill', 'weights', 'arcade'], deckchairs: 0, volleyball: false, flamingo: false, trophy: null };

test('U-07: at the desks no two hires are sent to the same spot, from 1 to 12 PCs with 1 to 14 hires working on each', () => {
  for (const pcs of [1, 2, 3, 4, 7, 12]) for (const each of [1, 3, 4, 5, 8, 9, 14]) {
    const o = loadOffice();
    const desks = desksOf(pcs);
    o.app.office.update({ staff: desks.flatMap(d => Array.from({ length: each }, (_, i) => hire(`${d.key}-${i}`, d.key, 'typing'))), desks, follow: null });
    const spots = o.people().map(p => `${p.target.x},${p.target.y}`);
    assert.equal(new Set(spots).size, spots.length, `${pcs} PCs, ${each} hires each`);
    const standing = o.people().filter(p => p.targetKey.startsWith('stand:'));
    assert.equal(standing.length, pcs * Math.max(0, each - 3));
    // Whoever stands is not drawn sitting, and their chair's screen is not lit for them.
    assert.ok(standing.every(p => p.target.area === 'desk' && !p.targetKey.startsWith('seat:')));
  }
});

test('U-08: a hire standing behind a desk\'s chairs is not put on the desk in the next row, nor into the room\'s wall',() => {
  const bad: string[] = [];
  for (const pcs of [4, 6, 10, 12]) {
    const o = loadOffice();
    const desks = desksOf(pcs);
    o.app.office.update({ staff: desks.flatMap(d => Array.from({ length: 4 }, (_, i) => hire(`${d.key}-${i}`, d.key, 'typing'))), desks, follow: null });
    for (const p of o.people().filter(q => q.targetKey.startsWith('stand:'))) {
      const { x, y } = p.target;
      const desk = o.t.world.desks.find((d: Any) => x >= d.x - 51 && x <= d.x + 51 && y >= d.y - 20 && y <= d.y + 13);
      if (desk) bad.push(`${pcs} PCs: ${p.targetKey} at ${x},${y} is on the desk of ${desk.name}`);
      else if (!o.inRoom(x, y)) bad.push(`${pcs} PCs: ${p.targetKey} at ${x},${y} is in the wall`);
    }
  }
  assert.deepEqual(bad, []);
});

test('U-09: every resting or away spot is inside its room and clear of the furniture (four away at the lounge window, a full lounge)',() => {
  const bad = new Set<string>();
  const run = (rooms: Any, n: number, doing: string) => {
    const o = loadOffice(rooms);
    o.app.office.update({ staff: Array.from({ length: n }, (_, i) => ({ ...hire(`r${i}`, '', doing, 100000), state: doing === 'owner' ? 'on' : 'asleep' })), desks: desksOf(1), follow: null });
    for (let i = 0; i < 20 * 60; i++) {
      o.t.step(0.05);
      if (i % 20) continue;
      for (const p of o.people()) {
        const { x, y } = p.target;
        if (!o.inRoom(x, y)) bad.add(`${p.targetKey} at ${x},${y}: outside the room`);
        else if (!o.t.walkable(x, y)) bad.add(`${p.targetKey} at ${x},${y}: on furniture`);
      }
    }
  };
  run(undefined, 4, 'owner');
  run(FURNISHED, 40, 'resting');
  assert.deepEqual([...bad].sort(), []);
});

test('U-10: someone resting keeps their spot when another person comes to or leaves the same place',() => {
  const o = loadOffice();
  o.app.office.update({ staff: Array.from({ length: 6 }, (_, i) => hire(`r${i}`, '', 'resting', 100000)), desks: desksOf(1), follow: null });
  for (let i = 0; i < 40; i++) o.t.step(0.05);
  // Two at one place: the earlier of them in team order moves to another place.
  const byPlace = Map.groupBy(o.people(), (p: Any) => p.rest.id);
  const pair = [...byPlace.values()].find(g => g.length >= 2)!;
  assert.ok(pair, 'six resting over three places: some place has two');
  const [first, second] = pair;
  const was = { key: second.targetKey, x: second.target.x, y: second.target.y };
  for (const p of o.people()) p.restUntil = o.t.world.time + 1000;
  first.rest = o.t.REST.find((r: Any) => o.t.world.rooms.rest.includes(r.id) && r.id !== first.rest.id);
  for (let i = 0; i < 40; i++) o.t.step(0.05);
  assert.deepEqual({ key: second.targetKey, x: second.target.x, y: second.target.y }, was, 'the one who stayed was sent to another spot');
});

test('U-11: with as many resting as there are places, they still change place now and then', { todo: 'P2' }, () => {
  const o = loadOffice();
  o.app.office.update({ staff: Array.from({ length: 3 }, (_, i) => hire(`r${i}`, '', 'resting', 100000)), desks: desksOf(1), follow: null });
  const at = () => o.people().map(p => p.rest?.id).join(',');
  for (let i = 0; i < 40; i++) o.t.step(0.05);
  const first = at();
  let changed = false;
  // Five minutes: each rest lasts 25 to 55 seconds.
  for (let i = 0; i < 20 * 300 && !changed; i++) {
    o.t.step(0.05);
    changed = at() !== first;
  }
  assert.ok(changed, `nobody changed place in five minutes (${first})`);
});

test('U-12: the fourth and fifth hires of a PC sit down when its chairs are empty (the first three are away resting)', { todo: 'P2' }, () => {
  const o = loadOffice();
  const staff = [...Array.from({ length: 3 }, (_, i) => hire(`away${i}`, '', 'resting', 100000)), hire('d', '', 'typing'), hire('e', '', 'typing')];
  o.app.office.update({ staff, desks: desksOf(1), follow: null });
  const keys = o.people().filter(p => ['d', 'e'].includes(p.id)).map(p => p.targetKey);
  assert.ok(keys.every(k => k.startsWith('seat:')), `they stand behind three empty chairs: ${keys.join(', ')}`);
});

// ---- images.js: the linked artist's model, in words ----

async function nodeArtistWords(staffRow: Any, choices: Any[]) {
  const { document, $, el, need } = makeDom();
  const pane = need('pane-image');
  pane.append(el('div', { class: 'connect-row' }));
  need('node-artist');
  need('node-artist-label', 'span');
  need('node-artist-model', 'strong');
  need('node-artist-line', 'p');
  const draw = new Function('$', 'el', 'document', 'api', 'drawAs', 'app', 'panes', `${cut(read('images.js'), 'drawNodeArtist')}; return drawNodeArtist;`)($, el, document, async () => null, { value: staffRow.id }, {}, { image: { root: pane } });
  await draw({ staff: [staffRow], hireChoices: { image: choices } });
  return { label: $('#node-artist-label').textContent as string, model: $('#node-artist-model').textContent as string, line: $('#node-artist-line').textContent as string };
}
const ann = (ref: string) => ({ id: 'ann', name: 'Ann', kind: 'image', model: ref, pcName: 'Worker PC' });

test('U-13: a linked artist\'s model is named once, with its state in brackets, for every name the server makes (src/server/team.ts)',async () => {
  const shapes: [string, string, string][] = [
    ['remote:pc1:ds8', 'DreamShaper 8 on "Worker PC" (loads there when asked)', 'DreamShaper 8 (loads there when asked)'],
    ['remote:pc1:ds8', 'DreamShaper 8 on "Worker PC" (loaded there)', 'DreamShaper 8 (loaded there)'],
    ['remote:pc1:ds8', 'DreamShaper 8 on "Worker PC" (drawing now)', 'DreamShaper 8 (drawing now)'],
    ['remote:pc1:ds8', 'DreamShaper 8 on "Worker PC" (off now)', 'DreamShaper 8 (off now)'],
    ['remote:pc1:sdxl', 'SDXL (base) 1.0 on "Worker PC" (loaded there)', 'SDXL (base) 1.0 (loaded there)'],
    ['remote:pc1:ds8', 'DreamShaper 8 on "The "big" PC (attic)" (loaded there)', 'DreamShaper 8 (loaded there)'],
  ];
  for (const [ref, name, want] of shapes) {
    const got = await nodeArtistWords(ann(ref), [{ id: ref, name }]);
    assert.equal(got.label, 'Ann draws on Worker PC:');
    assert.equal(got.model, want, name);
  }
  // No choice by that id (the model is no longer lent, the PC is backups only): the plain words, once.
  assert.equal((await nodeArtistWords(ann('remote:pc1:gone'), [])).model, 'the picture model loaded there');
  // An older PC: whatever it has loaded. The state is said once.
  const old = (await nodeArtistWords(ann('remote:pc1'), [{ id: 'remote:pc1', name: 'On "Worker PC": the model it has loaded (now DreamShaper 8)' }])).model;
  assert.equal(old.match(/\(now DreamShaper 8\)/g)?.length, 1, old);
  assert.doesNotMatch(old, /Worker PC/, 'the PC is named in the label already');
});

test('U-14: a linked artist\'s box never says "undefined", and a PC name with markup is shown as letters', async () => {
  const markup = 'M on "<img src=x>" (loaded there)';
  const got = await nodeArtistWords({ ...ann('remote:pc1:m'), pcName: undefined }, [{ id: 'remote:pc1:m', name: markup }]);
  assert.equal(got.label, 'Ann draws on a linked PC:');
  assert.doesNotMatch(`${got.label} ${got.model} ${got.line}`, /undefined|null/);
  // Set as text: the stand-in page keeps what was given, letter for letter.
  assert.ok(got.model.includes('<img src=x>') || !got.model.includes('<'));
  assert.doesNotMatch(read('images.js').slice(read('images.js').indexOf('async function drawNodeArtist')).split('app.onModels')[0], /innerHTML/);
});

test('U-15: a decoding picture past its time says so; one with time left, or none known, does not', () => {
  const stateText = new Function('secondsText', 'MODE_NAME', `${cut(read('images.js'), 'stateText')}; return stateText;`)((s: number) => `${s} s`, {}) as (j: Any) => string;
  assert.match(stateText({ state: 'decoding', etaSeconds: 0, count: 1 }), /taking longer than usual/);
  assert.equal(stateText({ state: 'decoding', etaSeconds: 5, count: 1 }), 'Turning it into pixels · about 5 s left');
  assert.equal(stateText({ state: 'decoding', etaSeconds: null, count: 1 }), 'Turning it into pixels');
  assert.equal(stateText({ state: 'decoding', count: 2 }), 'Turning the drafts into pixels');
  assert.doesNotMatch(stateText({ state: 'drawing', etaSeconds: 0, count: 1, step: 3, steps: 4 }), /longer than usual/);
});

// ---- chats.js: the two Project lists, and the pictures pane's head ----

function loadProjectLists() {
  const chats = read('chats.js');
  const from = chats.indexOf('function drawChatProject(chat) {');
  const to = chats.indexOf('app.chatSaveTo = ', from);
  assert.ok(from >= 0 && to > from);
  const d = makeDom();
  const { $, el, need } = d;
  for (const [row, sel] of [['chat-project-row', 'chat-project'], ['image-project-row', 'image-project']]) need(sel, 'select', need(row, 'label'));
  const dlg = need('project-new', 'dialog');
  for (const [id, tag] of [['project-new-form', 'form'], ['project-new-cancel', 'button'], ['project-new-name', 'input'], ['project-new-about', 'input'], ['project-new-fault', 'p']]) need(id, tag, dlg);
  const chatUi: Any = { open: null, projects: [{ id: 'p1', name: 'One' }, { id: 'p2', name: 'Two' }], list: [], recent: [], openProjects: new Set() };
  type Call = { path: string; body: Any; resolve: (v: Any) => void };
  const calls: Call[] = [];
  const api = (path: string, body: Any) => new Promise(resolve => calls.push({ path, body, resolve }));
  const app: Any = { chatNote() {}, charSets: { load() {} } };
  const fns = new Function('$', 'el', 'chatUi', 'api', 'app', 'drawChats', 'loadChats', `${chats.slice(from, to)}; return { drawChatProject, NEW_PROJECT };`)($, el, chatUi, api, app, () => {}, async () => {});
  const pick = async (list: string, value: string) => {
    $(list).value = value;
    void $(list).dispatch('change');
    await settle();
  };
  return { $, dlg, chatUi, calls, pick, ...(fns as { drawChatProject: (c: Any) => void; NEW_PROJECT: string }) };
}

test('U-16: the pictures pane\'s Project list: hidden with no chat or a chat kept on another PC; it moves the chat, shows in both lists, and New project then Cancel puts both back', async () => {
  const h = loadProjectLists();
  h.drawChatProject(null);
  assert.deepEqual([h.$('#chat-project-row').hidden, h.$('#image-project-row').hidden], [true, true]);
  await h.pick('#image-project', 'p1');
  assert.equal(h.calls.length, 0, 'no chat open: nothing is asked');
  h.drawChatProject({ id: 'c', here: false, project: 'p1' });
  assert.deepEqual([h.$('#chat-project-row').hidden, h.$('#image-project-row').hidden], [true, true]);
  h.chatUi.open = { id: 'c1', project: 'p1' };
  h.drawChatProject(h.chatUi.open);
  await h.pick('#image-project', h.NEW_PROJECT);
  assert.equal(h.dlg.open, true);
  assert.equal(h.calls.length, 0);
  await h.$('#project-new-cancel').click();
  await settle();
  assert.deepEqual([h.$('#chat-project').value, h.$('#image-project').value], ['p1', 'p1']);
  await h.pick('#image-project', 'p2');
  assert.deepEqual(h.calls.map(c => [c.path, c.body]), [['/api/chats/project', { id: 'c1', project: 'p2' }]]);
  h.calls[0].resolve({ chat: { project: 'p2', saveTo: 'x' }, chats: [], recent: [] });
  await settle();
  assert.deepEqual([h.$('#chat-project').value, h.$('#image-project').value, h.chatUi.open.project], ['p2', 'p2', 'p2']);
});

test('U-17: a chat moved to a project whose answer comes after another chat was opened does not become the open chat again',async () => {
  const h = loadProjectLists();
  h.chatUi.open = { id: 'c1', project: '' };
  h.drawChatProject(h.chatUi.open);
  await h.pick('#image-project', 'p2');
  // Another chat is opened while the move (its files move with it) is still being done.
  h.chatUi.open = { id: 'c2', project: 'p1' };
  h.drawChatProject(h.chatUi.open);
  h.calls[0].resolve({ chat: { project: 'p2', saveTo: 'x' }, chats: [], recent: [] });
  await settle();
  assert.equal(h.chatUi.open.id, 'c2', 'the chat on screen is c2, yet the next Project choice would move c1');
  assert.deepEqual([h.$('#chat-project').value, h.$('#image-project').value], ['p1', 'p1']);
});

test('U-18: the pictures pane\'s head: the artist\'s name, then the chat\'s title; a writer, a hire who left and no chat do not throw', () => {
  const head = (chat: Any, people: Any[]) => {
    const { $, el, need } = makeDom();
    for (const id of ['chat-title', 'chat-name', 'chat-software', 'chat-pc', 'chat-who-box', 'chat-with', 'chat-input', 'pane-chat', 'chat-menu-open', 'panes', 'image-title', 'image-with', 'image-menu-open', 'img-prompt-label', 'draw-as-row']) need(id);
    const chatUi = { open: chat, people, projects: [], list: [] };
    const drawHead = new Function('$', 'el', 'chatUi', 'app', 'kindOf', 'titleEdit', 'titleEditing', 'readOnly', 'modelWords', 'nodeMeters', 'READ_ONLY_BOX', 'drawSubjects', 'drawChatProject', `${cut(read('chats.js'), 'drawHead')}; return drawHead;`)($, el, chatUi, { models: { settings: { who: 'standard' } } }, (w: string) => w, () => {}, null, () => {}, () => 'model', () => {}, 'read only', () => {}, () => {});
    drawHead();
    return { show: $('#panes').dataset.show as string, title: $('#image-title').textContent as string, under: $('#image-with').textContent as string };
  };
  const artist = { who: 'staff:ann', name: 'Ann Lee', kind: 'image', role: 'Artist · draws what you ask', model: 'DreamShaper 8', pc: 'this PC' };
  const writer = { who: 'staff:bob', name: 'Bob', kind: 'chat', role: 'Writer', model: 'M', pc: 'this PC' };
  assert.deepEqual(head({ id: 'c', who: 'staff:ann', here: true }, [artist]), { show: 'image', title: 'Ann Lee', under: 'Artist · DreamShaper 8 on this PC · draws your words just as you type them' });
  assert.match(head({ id: 'c', who: 'staff:ann', here: true, title: 'A fox in snow' }, [artist]).under, /^A fox in snow · Artist · /);
  assert.deepEqual(head({ id: 'c', who: 'staff:bob', here: true, title: 'Notes' }, [artist, writer]), { show: 'chat', title: 'Notes', under: '' });
  assert.deepEqual(head({ id: 'c', who: 'staff:gone', here: true, title: 'Old' }, [artist]), { show: 'chat', title: 'Old', under: '' });
  assert.deepEqual(head(null, [artist]), { show: 'chat', title: 'Pictures', under: '' });
});

// ---- faces.js: the face beside the pictures pane's heading ----

test('U-19: the pictures pane\'s face: shown for an artist with a photo or a look, hidden for anyone else and for an artist with neither (never the artist before)', () => {
  const { $, el, need } = makeDom();
  need('chat-avatar', 'button').append(el('img', { class: 'avatar-img' }));
  const face = need('image-avatar', 'span');
  face.hidden = true;
  face.append(el('img', { class: 'avatar-img', alt: '' }));
  for (const id of ['avatar-line', 'avatar-line-name', 'chat-log']) need(id);
  const now: Any = { who: '', looks: {} };
  const people = [{ who: 'a', name: 'Ann', kind: 'image' }, { who: 'b', name: 'Bea', kind: 'image' }, { who: 'w', name: 'Will', kind: 'chat' }];
  const photos: Record<string, Any> = { a: { url: '/face/a.png', prompt: 'p' }, w: { url: '/face/w.png', prompt: 'p' } };
  const draw = new Function('$', 'app', 'chatWho', 'personOf', 'pictureOf', `${cut(read('faces.js'), 'drawChatFaces')}; return drawChatFaces;`)($, { faceOf: (who: string) => photos[who] ?? null }, () => now.who, (who: string) => people.find(p => p.who === who), (who: string) => now.looks[who] ?? null) as () => void;
  const shown = () => (face.hidden ? null : $('.avatar-img', face).src);
  now.who = 'a';
  draw();
  assert.equal(shown(), '/face/a.png');
  now.who = 'b';
  draw();
  assert.equal(shown(), null, 'an artist with no photo and no look: no face, not the one before');
  now.looks.b = 'data:look-b';
  draw();
  assert.equal(shown(), 'data:look-b');
  for (const who of ['w', 'gone']) {
    now.who = who;
    draw();
    assert.equal(shown(), null, who);
  }
});

// ---- charsets.js, whole: the folded @Name chips ----

async function loadChips() {
  const { document, $, el, need } = makeDom();
  for (const id of ['img-cards', 'cs-said', 'cs-head', 'cs-list', 'cs-editor', 'img-form', 'cs-panel']) need(id);
  const prompt = need('img-prompt', 'textarea');
  const chatUi = { list: [{ id: 'c1', project: 'p1' }, { id: 'c2', project: '' }, { id: 'c3', project: 'p2' }], projects: [{ id: 'p1', name: 'One' }, { id: 'p2', name: 'Two' }], open: { id: 'c1' } };
  const app: Any = { chatId: 'c1' };
  const cards: Record<string, Any[]> = { p1: [{ kind: 'character', name: 'Fox', words: 'a red fox' }, { kind: 'location', name: 'Forest', words: '' }], p2: [{ kind: 'character', name: 'Owl', words: 'an owl' }] };
  const api = async (path: string) => ({ cards: (cards[new URL(path, 'http://x').searchParams.get('project') ?? ''] ?? []).map(c => ({ avoid: '', refs: [], pictures: [], folder: 'f', ...c })) });
  const ctx: Any = { document, $, el, api, app, chatUi, console, encodeURIComponent, Promise, setTimeout };
  vm.createContext(ctx);
  vm.runInContext(read('charsets.js'), ctx, { filename: 'charsets.js' });
  const box = $('#img-cards');
  return { app, box, prompt, document, fold: () => box.querySelector('details') as Any, chips: () => box.querySelectorAll('.cs-chip').map((b: Any) => b.textContent as string) };
}

test('U-20: the @Name chips: folded with the right count, a press puts @Name in the prompt with the keyboard there, an opened fold stays open over a redraw and shuts for another project', async () => {
  const h = await loadChips();
  await h.app.charSets.load();
  assert.equal(h.fold().querySelector('summary').textContent, 'Use tags from this project? (2)');
  assert.equal(h.fold().open, false);
  // Opened by hand (the browser sets open, then sends toggle).
  h.fold().open = true;
  await h.fold().dispatch('toggle');
  await h.box.querySelectorAll('.cs-chip')[0].click();
  assert.equal(h.prompt.value, '@Fox ');
  assert.equal(h.document.activeElement, h.prompt);
  // A card saved: the list is read and drawn again.
  await h.app.charSets.load();
  h.app.drawCardChips();
  assert.equal(h.fold().open, true);
  assert.equal(h.fold().listeners.toggle.length, 1);
  h.app.chatId = 'c3';
  await h.app.charSets.load();
  assert.deepEqual([h.fold().open, h.chips()], [false, ['@Owl']]);
  assert.equal(h.fold().querySelector('summary').textContent, 'Use tags from this project? (1)');
});

test('U-21: a chat in no project shows no @Name chips left over from the project of the chat before',async () => {
  const h = await loadChips();
  await h.app.charSets.load();
  assert.deepEqual(h.chips(), ['@Fox', '@Forest']);
  h.app.chatId = 'c2';
  await h.app.charSets.load();
  assert.ok(h.box.hidden || !h.chips().length, `still offered in a chat with no project: ${h.fold()?.querySelector('summary').textContent} ${h.chips().join(' ')}`);
});

// ---- The markup the scripts look up ----

test('U-22: each id these scripts look up is in index.html once, and nothing still treats the linked artist\'s model as a list', () => {
  const html = read('index.html');
  for (const id of ['image-avatar', 'image-project-row', 'image-project', 'node-artist-label', 'node-artist-model', 'node-artist-line', 'chat-project-row', 'chat-project', 'img-cards']) assert.equal(html.split(`id="${id}"`).length - 1, 1, id);
  assert.match(html, /<strong id="node-artist-model">/);
  assert.match(html, /<label class="chat-project" id="image-project-row"[^>]*><span>Project<\/span><select id="image-project">/);
  const used = read('images.js').match(/\$\('#node-artist-model'\)\.\w+/g) ?? [];
  assert.deepEqual([...new Set(used)], ["$('#node-artist-model').textContent"]);
  const css = read('style.css');
  for (const rule of css.match(/\.img-cards[^{]*\{[^}]*\}/g) ?? []) assert.doesNotMatch(rule, /font-size:\s*(?:[0-9]|1[01])px/, rule);
});
