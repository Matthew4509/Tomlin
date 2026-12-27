// @ts-check
// The alt Home, "Start the day" (docs/ALT-HOME-REVIEW-2026-12-20.md, sections 4 and 5). The full stop after Home's date
// is a button that switches Home between Classic (as it always was) and Alt, remembered in this browser
// (tomlin.homeLayout; Classic unless changed); Settings, Theme has the same choice for anyone who forgets the dot.
// Alt keeps the left panel and the "Lets create a project" box (the same form, not a copy) and puts above it: a strip
// of PC cards (this PC and each linked PC: what is loaded, one plain state, a helper working there), then Start the day:
// chat staff by PC with ticks, each PC's memory as bars from a dry plan (POST /api/staff/start-day with dry: true, which
// loads nothing), saved sets of ticks kept in this browser (tomlin.daySets), and "Load N staff", followed row by row
// (GET /api/staff/start-day?id=). The server plans and loads (src/startday.ts, src/server/team.ts); this only draws.
// Uses app.js's helpers (el, api, store, gb, $).
'use strict';

const DAY_LAYOUT_KEY = 'tomlin.homeLayout';
const DAY_SETS_KEY = 'tomlin.daySets';
/** The plan is asked again this often while Alt Home is on screen (the PCs as they said last: cheap for the server). */
const DAY_PLAN_MS = 15_000;
/** A run is followed this often until every row is done. */
const DAY_RUN_MS = 1500;
/** The select's own choices beside the saved sets. */
const DAY_ALL = '*all';
const DAY_NONE = '*none';

const dayUi = {
  box: /** @type {HTMLElement | null} */ (null),
  /** The ticked hires (null until the first plan: then whoever is loaded now). */
  ticks: /** @type {Set<string> | null} */ (null),
  /** The set picked in Set (its name, or Everyone or None ticked), kept across draws so Delete set can be pressed. */
  set: '',
  /** The name typed for a new set and not saved yet: the row is built anew on every draw (each 15 s plan, each tick). */
  setName: '',
  /** The last dry plan: { people, rows, pcs }. */
  plan: /** @type {any} */ (null),
  /** The run being followed (its id) and its last answer: { rows, done }. */
  run: '',
  runView: /** @type {any} */ (null),
  asking: false,
  again: false,
  runTimer: 0,
};

/** 'alt' or 'classic' (the default). */
const dayLayout = () => (store(DAY_LAYOUT_KEY) === 'alt' ? 'alt' : 'classic');

/** @param {'alt' | 'classic'} v */
function daySetLayout(v) {
  store(DAY_LAYOUT_KEY, v);
  dayApply();
}

/** Home as chosen: Alt hides the classic parts above the project box (style.css, the alt Home block) and shows its own. */
function dayApply() {
  const alt = dayLayout() === 'alt';
  $('#home').classList.toggle('alt-home', alt);
  for (const r of /** @type {NodeListOf<HTMLInputElement>} */ (document.querySelectorAll('[data-home-layout] input[name="home-layout"]'))) r.checked = r.value === dayLayout();
  if (!alt) return;
  dayBox();
  dayDraw();
  void dayAsk();
}

// ---- Saved sets (this browser only) ----

/** @returns {Record<string, string[]>} */
function daySets() {
  try {
    const got = JSON.parse(store(DAY_SETS_KEY) ?? '{}');
    if (!got || typeof got !== 'object' || Array.isArray(got)) return {};
    return Object.fromEntries(Object.entries(got).filter(([k, v]) => k && Array.isArray(v)).map(([k, v]) => [k.slice(0, 60), v.map(String)]));
  } catch {
    return {};
  }
}
/** @param {Record<string, string[]>} sets */
const dayKeepSets = sets => store(DAY_SETS_KEY, JSON.stringify(sets));

// ---- The panel ----

function dayBox() {
  if (dayUi.box) return dayUi.box;
  const box = el('div', { class: 'day-home', id: 'day-home' },
    el('div', { class: 'day-pcs', 'data-day': 'pcs', role: 'list', 'aria-label': 'PCs' }),
    el('section', { class: 'home-part day-start', 'aria-labelledby': 'day-start-title' },
      el('h3', { id: 'day-start-title', text: 'Start the day' }),
      el('p', { class: 'hint', text: 'Tick who you want ready. Their models load now, on the PC each one works on, so the first message does not wait. Nothing loaded now is dropped.' }),
      el('div', { class: 'day-sets', 'data-day': 'sets' }),
      el('div', { class: 'day-groups', 'data-day': 'groups' }),
      el('p', { class: 'hint', 'data-day': 'others' }),
      el('div', { class: 'day-foot' },
        el('span', { class: 'day-sum', 'data-day': 'sum', role: 'status' }),
        el('button', { class: 'btn', type: 'button', 'data-day': 'stop', hidden: true, text: 'Stop following', title: 'Loads not started yet are not started; one under way goes on', onclick: () => void dayStop() }),
        el('button', { class: 'btn primary', type: 'button', 'data-day': 'go', text: 'Load', onclick: () => void dayGo() })),
      el('p', { class: 'set-said', 'data-day': 'said', role: 'status' })));
  $('#home-ask').before(box);
  dayUi.box = box;
  return box;
}

/** @param {string} part */
const dayPart = part => /** @type {HTMLElement} */ (dayUi.box?.querySelector(`[data-day="${part}"]`));

/** @param {string} text */
function daySay(text) {
  const p = dayPart('said');
  if (p) p.textContent = text;
}

/** One plain word for a PC's state; Loading while this run loads there. */
function dayPcWord(p) {
  if ((dayUi.runView?.rows ?? []).some(r => r.pc === p.id && r.state === 'loading')) return 'Loading';
  return { on: 'Ready', guest: 'Ready', loading: 'Loading', busy: 'Busy', away: 'Away', off: 'Not answering' }[p.state] ?? 'Ready';
}

/** A memory bar: used now (grey), what the plan adds (blue), what will not fit (red); "estimated" on a linked PC. */
function dayBar(label, b, estimated) {
  if (!b?.total) return el('div', { class: 'day-bar' }, el('span', { text: label }), el('span', { class: 'hint', text: 'Not known' }), el('span'));
  const pct = n => `${Math.max(0, Math.min(100, (n / b.total) * 100))}%`;
  const free = Math.max(0, b.total - b.used - b.add);
  const words = `${label}: ${gb(b.used)} used, ${gb(b.add)} to add${b.over ? `, ${gb(b.over)} will not fit` : ''}, of ${gb(b.total)}${estimated ? ' (estimated)' : ''}`;
  // Widths set through .style: the page's security policy refuses a style="" attribute.
  const part = (cls, n) => {
    const i = el('i', { class: cls });
    i.style.width = pct(n);
    return i;
  };
  return el('div', { class: 'day-bar', title: words },
    el('span', { text: `${label} ${gb(b.total)}` }),
    el('span', { class: 'day-track', role: 'img', 'aria-label': words }, part('day-used', b.used), part('day-add', b.add), part('day-over', b.over)),
    el('span', { text: `${gb(free)} free` }));
}

/** The strip of PC cards: name, what is loaded, one plain state, and who a helper there works for. */
function dayStrip(pcs) {
  return pcs.map(p => el('div', { class: `day-pc${p.state === 'away' || p.state === 'off' ? ' day-pc-off' : ''}`, role: 'listitem' },
    el('div', { class: 'day-pc-head' }, el('strong', { text: p.name }), el('span', { class: `day-state day-${dayPcWord(p).replace(/ /g, '-').toLowerCase()}`, text: dayPcWord(p) })),
    el('div', { class: 'hint', text: p.loaded?.length ? `Loaded: ${p.loaded.join(', ')}` : 'Nothing loaded' }),
    p.helping?.length ? el('div', { class: 'hint', text: `Helping ${p.helping.join(', ')}` }) : null));
}

/** What a hire's row says now: the run's line when it is in the run, else the plan's, else loaded or not ticked. */
function dayNow(person) {
  const run = (dayUi.runView?.rows ?? []).find(r => r.id === person.id);
  if (run) {
    const secs = run.seconds ? run.state === 'loading' && run.expect ? ` ${run.seconds} s of about ${run.expect} s` : ` ${run.seconds} s` : '';
    const word = { waiting: 'Waiting', loading: 'Loading', ready: 'Ready', failed: 'Did not load', skipped: 'Skipped' }[run.state] ?? run.state;
    return [el('span', { class: `day-state day-${run.state}`, text: `${word}${secs}` }), el('div', { class: 'hint', text: run.said }), run.note ? el('div', { class: 'hint', text: run.note }) : null];
  }
  const plan = (dayUi.plan?.rows ?? []).find(r => r.id === person.id);
  if (!plan || !dayUi.ticks?.has(person.id)) return [el('span', { class: 'hint', text: person.loaded ? 'Loaded' : 'Not ticked' })];
  const word = { loaded: 'Loaded', loading: 'Loading', load: 'Will load', same: 'Will load', no: 'Will not load', skip: 'Nothing to load' }[plan.plan] ?? '';
  return [el('span', { class: `day-state day-plan-${plan.plan}`, text: word }), el('div', { class: 'hint', text: plan.why }), plan.note ? el('div', { class: 'hint', text: plan.note }) : null];
}

function dayGroups(d, going) {
  const chat = d.people.filter(x => x.kind === 'chat');
  if (!chat.length) return [el('p', { class: 'hint', text: 'Nobody to load yet: hire chat staff first (Hire staff, on the left).' })];
  const out = [];
  const groups = [...d.pcs.map(p => ({ p, people: chat.filter(x => x.pc === p.id) })), { p: null, people: chat.filter(x => !x.pc || !d.pcs.some(p => p.id === x.pc)) }];
  for (const { p, people } of groups) {
    if (!people.length) continue;
    const there = !!p && p.id !== 'here';
    out.push(el('section', { class: 'day-group', 'aria-label': p ? p.name : 'No PC' },
      el('div', { class: 'day-group-head' }, el('strong', { text: p ? p.name : 'Not on a PC' }), p ? el('span', { class: 'hint', text: `${p.runners} of ${p.max} chat models loaded` }) : null),
      p ? dayBar('RAM', p.ram, there) : null,
      p?.card ? dayBar('Graphics card', p.card, there) : null,
      p?.note ? el('p', { class: 'hint', text: p.note }) : null,
      el('table', { class: 'day-table' },
        el('thead', {}, el('tr', {}, el('th', { class: 'day-tick' }, el('span', { class: 'sr-only', text: 'Load' })), el('th', { text: 'Staff' }), el('th', { text: 'Model' }), el('th', { text: 'Needs' }), el('th', { text: 'Now' }))),
        el('tbody', {}, ...people.map(x => el('tr', {},
          el('td', { class: 'day-tick' }, el('input', { type: 'checkbox', 'data-key': `day-tick:${x.id}`, checked: !!dayUi.ticks?.has(x.id), disabled: going, 'aria-label': `Load ${x.name}`, onchange: e => dayTick(x.id, /** @type {HTMLInputElement} */ (e.target).checked) })),
          el('td', {}, el('div', { text: x.name }), el('div', { class: 'hint', text: x.role })),
          el('td', { text: x.modelName || 'None' }),
          el('td', { text: x.need ? gb(x.need) : 'Not known' }),
          el('td', {}, ...dayNow(x))))))));
  }
  return out;
}

function daySetsRow(d, going) {
  const sets = daySets();
  const pick = el('select', { 'aria-label': 'Set', 'data-key': 'day-set-pick', disabled: going },
    el('option', { value: '', text: 'Pick a set…' }),
    ...Object.keys(sets).sort().map(n => el('option', { value: n, text: n })),
    el('option', { value: DAY_ALL, text: 'Everyone' }),
    el('option', { value: DAY_NONE, text: 'None ticked' }));
  // Each draw builds the row anew: the set picked is shown again, and Delete set is on for a saved set.
  if (dayUi.set && !Object.hasOwn(sets, dayUi.set) && dayUi.set !== DAY_ALL && dayUi.set !== DAY_NONE) dayUi.set = '';
  pick.value = dayUi.set;
  const del = el('button', { class: 'btn', type: 'button', 'data-key': 'day-set-del', text: 'Delete set', disabled: going || !Object.hasOwn(sets, dayUi.set), onclick: () => {
    const all = daySets();
    const gone = pick.value;
    delete all[gone];
    dayKeepSets(all);
    dayUi.set = '';
    daySay(`Set "${gone}" deleted.`);
    dayDraw();
  } });
  pick.addEventListener('change', () => {
    const v = pick.value;
    dayUi.set = v;
    del.disabled = !v || v === DAY_ALL || v === DAY_NONE;
    if (!v) return;
    const chat = d.people.filter(x => x.kind === 'chat').map(x => x.id);
    dayUi.ticks = new Set(v === DAY_ALL ? chat : v === DAY_NONE ? [] : (daySets()[v] ?? []).filter(id => chat.includes(id)));
    dayChanged();
  });
  const name = el('input', { type: 'text', maxlength: 60, 'aria-label': 'Name for the set', 'data-key': 'day-set-name', placeholder: 'e.g. Writing day', disabled: going, value: dayUi.setName, oninput: () => { dayUi.setName = name.value; } });
  const save = el('button', { class: 'btn', type: 'button', 'data-key': 'day-set-save', text: 'Save ticks as a set', disabled: going, onclick: () => {
    const n = name.value.trim();
    if (!n) return daySay('Give the set a name first.');
    dayKeepSets({ ...daySets(), [n]: [...(dayUi.ticks ?? [])] });
    dayUi.set = n;
    dayUi.setName = '';
    daySay(`Saved "${n}" in this browser.`);
    dayDraw();
  } });
  return [el('label', { class: 'day-sets-label', text: 'Set' }), pick, del, name, save];
}

/** Everything drawn again from the last plan and run. */
function dayDraw() {
  const d = dayUi.plan;
  if (!dayUi.box) return;
  if (!d) {
    dayPart('groups').replaceChildren(el('p', { class: 'hint', text: 'Loading…' }));
    return;
  }
  const going = !!dayUi.runView && !dayUi.runView.done;
  dayPart('pcs').replaceChildren(...dayStrip(d.pcs));
  // The keyboard stays on the tick, picker or box it was on (by data-key), with the words typed in it.
  const sets = dayPart('sets');
  keepPlace(sets, () => sets.replaceChildren(...daySetsRow(d, going)));
  const groups = dayPart('groups');
  keepPlace(groups, () => groups.replaceChildren(...dayGroups(d, going)));
  const others = d.people.filter(x => x.kind !== 'chat').length;
  dayPart('others').textContent = others ? `${others} picture or video staff ${others > 1 ? 'are' : 'is'} not listed: Start the day loads chat staff only. Their models load when they work.` : '';
  const rows = d.rows.filter(r => dayUi.ticks?.has(r.id));
  const go = rows.filter(r => r.plan === 'load' || r.plan === 'same');
  const no = rows.filter(r => r.plan === 'no');
  const sum = dayPart('sum');
  const btn = /** @type {HTMLButtonElement} */ (dayPart('go'));
  if (going) {
    const left = dayUi.runView.rows.filter(r => r.state === 'waiting' || r.state === 'loading').length;
    sum.textContent = `Loading: ${left} still to go.`;
  } else sum.textContent = `${go.length} to load${no.length ? `, ${no.length} will not load` : ''}. Nothing loaded now is dropped.`;
  btn.textContent = go.length ? `Load ${go.length} staff` : 'Nothing to load';
  btn.disabled = going || !go.length;
  dayPart('stop').hidden = !going;
}

/** @param {string} id @param {boolean} on */
function dayTick(id, on) {
  // A tick of his own: the ticks are no longer the set picked.
  dayUi.set = '';
  dayUi.ticks ??= new Set();
  if (on) dayUi.ticks.add(id);
  else dayUi.ticks.delete(id);
  dayChanged();
}

/** Ticks changed: a finished run's lines go, and the plan is asked again. */
function dayChanged() {
  if (dayUi.runView?.done) {
    dayUi.run = '';
    dayUi.runView = null;
  }
  daySay('');
  dayDraw();
  void dayAsk();
}

/** The dry plan for the ticks, asked again (one at a time; an ask made meanwhile runs once after). */
async function dayAsk() {
  if (dayLayout() !== 'alt' || homeUi.view !== 'home') return;
  if (dayUi.asking) {
    dayUi.again = true;
    return;
  }
  dayUi.asking = true;
  try {
    const got = await api('/api/staff/start-day', { ids: [...(dayUi.ticks ?? [])], dry: true });
    if (!dayUi.ticks) {
      // The first plan: whoever is loaded now starts ticked.
      dayUi.ticks = new Set(got.people.filter(x => x.kind === 'chat' && x.loaded).map(x => x.id));
      dayUi.again = true;
    }
    dayUi.plan = got;
    dayDraw();
  } catch (e) {
    daySay(e.message);
  } finally {
    dayUi.asking = false;
    if (dayUi.again) {
      dayUi.again = false;
      void dayAsk();
    }
  }
}

async function dayGo() {
  const btn = /** @type {HTMLButtonElement} */ (dayPart('go'));
  btn.disabled = true;
  daySay('');
  try {
    const r = await api('/api/staff/start-day', { ids: [...(dayUi.ticks ?? [])] });
    dayUi.plan = { people: r.people, pcs: r.pcs, rows: r.plan };
    dayUi.run = r.id;
    dayUi.runView = { rows: r.rows, done: r.done };
    dayDraw();
    dayFollow();
  } catch (e) {
    daySay(e.message);
    dayDraw();
  }
}

/** The run, asked again until every row is done; then the plan once more (what is loaded now). */
function dayFollow() {
  clearTimeout(dayUi.runTimer);
  dayUi.runTimer = setTimeout(async () => {
    const id = dayUi.run;
    if (!id) return;
    try {
      const v = await api(`/api/staff/start-day?id=${encodeURIComponent(id)}`);
      if (id !== dayUi.run) return;
      dayUi.runView = v;
      dayDraw();
      if (!v.done) return dayFollow();
      app.refreshHome?.();
      void dayAsk();
    } catch (e) {
      daySay(e.message);
      // TOMLIN restarted (the run is not known): nothing to follow any more.
      if (e.status === 404) dayUi.runView = { ...(dayUi.runView ?? { rows: [] }), done: true };
      else dayFollow();
      dayDraw();
    }
  }, DAY_RUN_MS);
}

async function dayStop() {
  if (!dayUi.run) return;
  try {
    dayUi.runView = await api('/api/staff/start-day/stop', { id: dayUi.run });
    daySay('Stopped: the loads not started yet were not started. One under way goes on.');
    dayDraw();
  } catch (e) {
    daySay(e.message);
  }
}

// ---- The ways in: the full stop after the date, and Settings, Theme ----

$('#home-dot').addEventListener('click', () => daySetLayout(dayLayout() === 'alt' ? 'classic' : 'alt'));
for (const r of /** @type {NodeListOf<HTMLInputElement>} */ (document.querySelectorAll('[data-home-layout] input[name="home-layout"]'))) {
  r.addEventListener('change', () => { if (r.checked) daySetLayout(r.value === 'alt' ? 'alt' : 'classic'); });
}
// Home shown again: the plan is asked at once.
{
  const viewBefore = app.onView;
  app.onView = view => {
    try {
      viewBefore?.(view);
    } finally {
      if (view === 'home' && dayLayout() === 'alt') void dayAsk();
    }
  };
}
setInterval(() => {
  if (!document.hidden && dayLayout() === 'alt' && homeUi.view === 'home' && !(dayUi.runView && !dayUi.runView.done)) void dayAsk();
}, DAY_PLAN_MS);
dayApply();
