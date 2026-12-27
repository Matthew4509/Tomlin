// @ts-check
// The team: hire a person for a role, see which of your models suit them, and audition the connected model.
// Levels only suggest models; any model can be given to anyone. Uses app.js's helpers ($, el, api, app, panes, loadModels, drawChat).
'use strict';

/** `data` is the last /api/staff answer (a server shape, open here; null until the first one). */
const team = { data: /** @type {any} */ (null), open: /** @type {Set<string>} */ (new Set()) };
/** The Audition section of a profile is hidden for now; true brings it back as it was. */
const SHOW_AUDITION = false;
const dlg = $('#team');
const FIT = { ok: '', tight: ' (tight on memory)', no: ' (too big now)' };
const AGAINST = { match: 'matches the level', above: 'bigger than the level', below: 'smaller than the level', any: '' };

// One plain icon per role (a person for any role not listed).
const ROLE_ICONS = {
  coder: 'M8.7 16.6 4.1 12l4.6-4.6L7.3 6l-6 6 6 6 1.4-1.4Zm6.6 0 4.6-4.6-4.6-4.6L16.7 6l6 6-6 6-1.4-1.4Z',
  default: 'M4 3h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm3 6v2h2V9H7Zm4 0v2h2V9h-2Zm4 0v2h2V9h-2Z',
  writer: 'M3 17.25V21h3.75L17.8 9.94l-3.75-3.75L3 17.25Zm17.7-10.2a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83Z',
  pm: 'M9 2h6v2h3a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3V2Zm1 7v2h7V9h-7Zm0 4v2h7v-2h-7Zm-3-4v2h2V9H7Zm0 4v2h2v-2H7Z',
  designer: 'M4 4h7v7H4V4Zm9 0h7v7h-7V4Zm-9 9h7v7H4v-7Zm12.5 0a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7Z',
  artist: 'M12 3a9 9 0 0 0 0 18c1 0 1.5-.7 1.5-1.4 0-.4-.2-.7-.4-1-.2-.3-.4-.6-.4-1 0-.8.7-1.5 1.5-1.5H16a5 5 0 0 0 5-5c0-4.4-4-8-9-8Zm-5.5 9a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Zm3-4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Zm5 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Zm3 4a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3Z',
  // A video camera.
  videographer: 'M4 6h11a2 2 0 0 1 2 2v2.5l4-3v9l-4-3V16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z',
  // A spy: a hat with a brim over round glasses (the Agent, who works alone).
  agent: 'M7 9.2 8.3 4.6a1 1 0 0 1 1.3-.7L12 4.7l2.4-.8a1 1 0 0 1 1.3.7L17 9.2Z M2 10.4c0-.7.6-1.2 1.3-1.1 5.8.9 11.6.9 17.4 0 .7-.1 1.3.4 1.3 1.1 0 .5-.3.9-.8 1-6.1 1.3-12.3 1.3-18.4 0-.5-.1-.8-.5-.8-1Z M4.2 16.6a3.3 3.3 0 1 0 6.6 0 3.3 3.3 0 1 0-6.6 0Z M5.9 16.6a1.6 1.6 0 1 1 3.2 0 1.6 1.6 0 1 1-3.2 0Z M13.2 16.6a3.3 3.3 0 1 0 6.6 0 3.3 3.3 0 1 0-6.6 0Z M14.9 16.6a1.6 1.6 0 1 1 3.2 0 1.6 1.6 0 1 1-3.2 0Z M10.6 15.9h2.8v1.4h-2.8Z',
};
/** A hire who does not chat: an artist or designer ('image'), or a Videographer ('video'). */
const notChat = m => m?.kind === 'image' || m?.kind === 'video';
const PERSON = 'M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Zm0 2c-4.4 0-8 2.3-8 5.2V21h16v-1.8c0-2.9-3.6-5.2-8-5.2Z';
const PENCIL = 'M3 17.25V21h3.75L17.8 9.94l-3.75-3.75L3 17.25Zm17.7-10.2a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83Z';

/**
 * What a staff member is called in a sentence ("Talk to Rosa"): the first word of a person's name, the whole name for
 * any other (a name with a digit or a part in capitals, such as "Blender Qwen4", "Dur HP800": "Talk to Blender" was wrong).
 */
function callName(name) {
  const words = String(name ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) return words[0] ?? '';
  return words.every(w => /^\p{Lu}[\p{L}'’.-]*$/u.test(w) && !(w.length > 1 && w === w.toUpperCase())) ? words[0] : words.join(' ');
}

function svgIcon(d, size = 20) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', String(size));
  s.setAttribute('height', String(size));
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('focusable', 'false');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('fill', 'currentColor');
  p.setAttribute('d', d);
  s.append(p);
  return s;
}
const roleIcon = id => svgIcon(ROLE_ICONS[id] ?? PERSON);
const pencil = () => svgIcon(PENCIL, 16);
app.pencilIcon = pencil;

function teamFault(message) {
  const f = $('#team-fault');
  f.textContent = message ?? '';
  f.hidden = !message;
}

async function teamLoad() {
  team.data = await api('/api/staff');
  teamDraw();
}

function pick(items, value, onChange) {
  const s = el('select', {}, ...items.map(i => el('option', { value: i.id, text: i.name })));
  s.value = value;
  s.addEventListener('change', () => onChange(s.value));
  return s;
}

/**
 * The Role list on Edit staff: like a select, with each role's icon on the right of its row and a line between the
 * chat roles and the picture roles (a select cannot show pictures). `value` reads and sets the role shown.
 */
/**
 * After Edit staff is drawn again: the keyboard goes to the new copy of control `had` (gone with the old page), by its
 * data-key, else by its aria-label with the same tag.
 * @param {HTMLElement} body
 * @param {HTMLElement} had
 */
function staffEditRefocus(body, had) {
  const key = had.dataset?.key ?? '';
  const label = had.getAttribute('aria-label') ?? '';
  const back = /** @type {HTMLElement | undefined} */ ([...body.querySelectorAll(had.tagName)].find(x => (key ? /** @type {HTMLElement} */ (x).dataset.key === key : !!label && x.getAttribute('aria-label') === label)));
  back?.focus();
}

function rolePicker(roles, value, onChange) {
  let current = value;
  let marked = value;
  const iconOf = id => svgIcon(ROLE_ICONS[id] ?? PERSON, 16);
  const name = el('span', { class: 'rp-name' });
  const icon = el('span', { class: 'rp-icon', 'aria-hidden': 'true' });
  const button = el('button', { class: 'rp-button', type: 'button', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', 'data-key': 'role-pick' }, name, icon);
  const list = el('ul', { class: 'rp-list', role: 'listbox', tabindex: '-1', 'aria-label': 'Role', hidden: true });
  const options = [];
  roles.forEach((r, i) => {
    if (i && notChat(roles[i - 1]) !== notChat(r)) list.append(el('li', { class: 'rp-line', role: 'separator' }));
    const o = el('li', { class: 'rp-option', role: 'option', id: `rp-${r.id}`, title: r.hint ?? '' }, el('span', { text: r.name }), el('span', { class: 'rp-icon', 'aria-hidden': 'true' }, iconOf(r.id)));
    o.dataset.id = r.id;
    o.addEventListener('click', () => choose(r.id));
    o.addEventListener('mousemove', () => mark(r.id));
    options.push(o);
    list.append(o);
  });
  const wrap = el('div', { class: 'role-picker' }, button, list);
  const draw = () => {
    const r = roles.find(x => x.id === current);
    name.textContent = r?.name ?? current;
    button.setAttribute('aria-label', `Role: ${r?.name ?? current}`);
    icon.replaceChildren(iconOf(current));
    for (const o of options) o.setAttribute('aria-selected', String(o.dataset.id === current));
  };
  const mark = id => {
    marked = id;
    for (const o of options) o.classList.toggle('marked', o.dataset.id === id);
    list.setAttribute('aria-activedescendant', `rp-${id}`);
    options.find(o => o.dataset.id === id)?.scrollIntoView({ block: 'nearest' });
  };
  const outside = e => {
    if (!wrap.contains(e.target)) close(false);
  };
  const open = () => {
    list.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    mark(current);
    list.focus();
    document.addEventListener('pointerdown', outside, true);
  };
  const close = (focus = true) => {
    list.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
    if (focus) button.focus();
  };
  const choose = id => {
    close();
    if (id === current) return;
    current = id;
    draw();
    onChange(id);
  };
  button.addEventListener('click', () => (list.hidden ? open() : close()));
  button.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      open();
    }
  });
  list.addEventListener('keydown', e => {
    const at = options.findIndex(o => o.dataset.id === marked);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: options.length - 1 }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      mark(options[Math.max(0, Math.min(options.length - 1, to))].dataset.id);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      choose(marked);
    } else if (e.key === 'Escape') {
      // Only the list closes, not the Edit staff window around it.
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab') close(false);
  });
  Object.defineProperty(wrap, 'value', { get: () => current, set: v => { current = v; draw(); } });
  draw();
  return /** @type {HTMLDivElement & { value: string }} */ (wrap);
}

async function teamAct(body) {
  teamFault(null);
  try {
    team.data = await api('/api/staff', body);
    // A hire who chats is someone to talk to from now: the chat drawn below must not still say to hire someone first.
    if (team.data.staff.some(s => s.kind === 'chat')) app.nobodyToTalkTo = false;
    // The chat list's people too: a new hire's chat head and Tools otherwise said they were not on the team.
    await app.loadChats?.();
    // Their pictures too: a new hire's look, a renamed or fired hire's initials.
    await app.loadFaces?.();
    await loadModels();
    // This window's chat, read again by its id (a fired hire's chat stays, to read).
    showChat(await app.chatAgain());
    teamDraw();
    if (dlg.open) drawEdit();
    if (profileDlg.open) drawProfile();
  } catch (e) {
    // Drawn again from what was last read, so a list or switch changed and refused shows what it really is.
    teamDraw();
    if (dlg.open) drawEdit();
    teamFault(e.message);
  }
}

/** Every brain a hire can be given: the models on this PC (best suggestions first), then each paired PC's loaded model. */
function brainChoices(m) {
  const image = m.kind === 'image';
  // A Videographer's: each video model with the fits guide for the card of the PC (Fits, Tight fit, Not enough memory).
  if (m.kind === 'video') {
    return [
      ...m.models.map(x => ({ id: x.id, name: [x.name, `files ${x.sizeB} GB`, x.installed ? '' : 'not downloaded', x.videoFit ?? 'card not known'].filter(Boolean).join(' · '), audition: null, hidden: false })),
      ...(m.pcBrains ?? []).map(x => ({ id: x.id, name: x.name, audition: null, hidden: false })),
    ];
  }
  return [
    // A Default level says nothing about size, so "matches the level" is left off.
    // A picture model also says how it fits this PC's graphics card (src/calc.ts pictureFit): tight, or too big for
    // the card with about how long a picture takes on the processor.
    ...m.models.map(x => ({ id: x.id, name: [x.name, !image && x.toolGroup ? x.toolGroup.label : '', `about ${x.sizeB}${x.unit}`, x.moe ? 'MoE' : '', image && !x.installed ? 'not downloaded' : '', image ? x.cardFit?.short ?? '' : '', x.against === 'any' ? (FIT[x.fit] ?? '').trim().replace(/^\(|\)$/g, '') : `${AGAINST[x.against] ?? ''}${FIT[x.fit] ?? ''}`, x.audition ? `audition ${x.audition.score}/${x.audition.of}` : ''].filter(Boolean).join(' · '), audition: x.audition, hidden: x.hidden })),
    ...(m.pcBrains ?? []).map(x => ({ id: x.id, name: `${x.name}${x.audition ? ` · audition ${x.audition.score}/${x.audition.of}` : ''}`, audition: x.audition, hidden: x.hidden })),
  ];
}
// Their first choice is named as the server decides it (m.use, src/hiremodel.ts), the same on every screen.
const brainName = (m, ref) => (m.use && (ref ?? null) === (m.model ?? null) ? m.use.text : ref ? brainChoices(m).find(c => c.id === ref)?.name.split(' · ')[0] ?? 'a model no longer here' : m.kind === 'video' ? 'no video model given' : m.kind === 'image' ? 'the picture model connected here' : 'the model connected here');

/** The PC a hire works on: '' for this PC, else the linked PC's id (as the left panel places them). */
const hirePcOf = m => homeRowOf(m)?.pcId ?? (String(m.model ?? '').startsWith('remote:') ? String(m.model).split(':')[1] : '');
/** Whether a model choice is on that PC: this PC's own models, or the models of that one linked PC. */
const onPcOf = pc => c => (pc ? c.id === `remote:${pc}` || c.id.startsWith(`remote:${pc}:`) : !String(c.id).startsWith('remote:'));

/**
 * A hire's model ('model'): changing it saves at once. Only the models on the PC they work on are offered (moving them
 * to another PC is Works on). A hidden model is offered once "Show hidden" is ticked, or while it is this person's pick.
 */
function modelPick(m, key, label, none) {
  // A first choice no longer here shows as itself (not as None) until another is picked.
  const gone = key === 'model' && m.use?.state === 'missing' && m.model ? el('option', { value: m.model, disabled: true, text: m.use.text }) : null;
  const sel = el('select', { 'aria-label': `${label} for ${m.name}`, 'data-pick': key }, el('option', { value: '', text: none }), gone, ...visibleModels(brainChoices(m).filter(onPcOf(hirePcOf(m))), m[key]).filter(c => c.id !== gone?.value).map(c => el('option', { value: c.id, text: c.name })));
  sel.value = m[key] ?? '';
  sel.addEventListener('change', async () => {
    // A pick saves at once, with no Save button: it says so beside the list (the page is drawn again after it, so the
    // word is kept here and shown by the new list), or Fire looked like the only button to press.
    savedPick = { id: m.id, key, at: Date.now(), ok: false };
    await teamAct({ action: 'change', id: m.id, [key]: sel.value || null });
    if (savedPick?.id === m.id && savedPick.key === key && $('#team-fault').hidden) {
      savedPick.ok = true;
      if (dlg.open) drawEdit();
      // Another model picked for them: the speed test is offered when it was never run on it.
      if (key === 'model' && sel.value) await app.offerTest?.(m.id);
    }
  });
  const fresh = savedPick && savedPick.ok && savedPick.id === m.id && savedPick.key === key && Date.now() - savedPick.at < 5000;
  const note = fresh ? el('span', { class: 'pick-saved', role: 'status', text: 'Saved' }) : null;
  if (note && savedPick) setTimeout(() => note.remove(), 5000 - (Date.now() - savedPick.at));
  return el('label', { class: 'field' }, el('span', { text: label }, note ? ' ' : null, note), sel);
}
/** The last model pick that was saved (which hire, which list, when): its "Saved" shows for a few seconds. */
/** @type {{ id: string, key: string, at: number, ok: boolean } | null} */
let savedPick = null;

/** Beside Select model when they cannot answer on it as it is (m.use.pick): what is wrong, in one line. */
function modelWarning(m) {
  if (!m.use?.pick) return null;
  const first = callName(m.name);
  // What they cannot do without a model: an artist draws, a Videographer makes clips, everyone else answers.
  const verb = m.kind === 'video' ? 'make clips' : m.kind === 'image' ? 'draw' : 'answer';
  const text = m.use.state === 'none'
    ? `${first} has no model of their own and no model is loaded here, so ${first} cannot ${verb}. Pick one below.`
    : `${m.use.text.replace(/, (no longer)/, ' is $1')}. ${first} cannot ${verb} until you ${hirePcGone(m) ? 'choose a machine' : 'pick another model'} below.`;
  return el('p', { class: 'model-warn', role: 'status' }, el('span', { class: 'model-warn-mark', 'aria-hidden': 'true', text: '!' }), ` ${text}`);
}

function modelOptions(m) {
  const box = el('div', { class: 'team-models' });
  const choices = brainChoices(m).filter(onPcOf(hirePcOf(m)));
  const warn = modelWarning(m);
  if (warn) box.append(warn);
  if (!choices.length && hirePcGone(m)) {
    // Their PC is gone: there is nowhere to get a model to, so the one way on is said, with its button.
    box.append(el('p', { class: 'hint' }, 'The PC this person worked on is no longer linked. ',
      el('button', { class: 'link', type: 'button', text: 'Choose a PC and model', onclick: () => app.openMove?.(m, '') }), '.'));
    return box;
  }
  if (!choices.length) {
    box.append(el('p', { class: 'hint' }, 'No model is on the PC this person works on yet. Get one there, or move them to another PC under Works on. ',
      el('button', { class: 'link', type: 'button', text: 'Get models', onclick: () => { dlg.close(); app.openModels?.(m.kind === 'video' ? 'video' : undefined); } }), '.'));
    return box;
  }
  const image = m.kind === 'image';
  const select = (key, label, none) => modelPick(m, key, label, none);
  // One model each: no fallback and no other models are kept (src/staff.ts sound()). When it cannot answer, the chat says why and asks.
  box.append(el('div', { class: 'team-pick' },
    select('model', 'Select model', notChat(m) ? 'No model picked' : 'None: the model connected here')), hiddenTick('show-hidden-edit', choices.some(c => c.hidden)));
  // A Videographer's model on this PC: how it fits this PC's card, and Get it when it is not downloaded yet.
  const vid = m.kind === 'video' ? m.models.find(x => x.id === m.model) : null;
  if (vid) {
    box.append(el('p', { class: vid.videoFit === 'Fits' ? 'hint' : 'hs-warn', text: `${vid.videoFit === 'Fits' ? '' : '⚠ '}${vid.videoFit ?? 'Card not known'}: ${vid.fitLine}` }));
    if (!vid.installed) box.append(el('p', { class: 'hint' }, `${vid.name.replace(/\s*\(.*\)$/, '')} is not downloaded on this PC yet. `, el('button', { class: 'link', type: 'button', text: 'Get it on the Models page', onclick: () => { dlg.close(); app.openModels?.('video'); } }), '.'));
  }
  if (image) {
    const st = el('select', { 'aria-label': `Preferred style for ${m.name}` }, el('option', { value: '', text: 'Any: as the words ask' }), ...(m.styles ?? []).map(s => el('option', { value: s.id, text: s.name })));
    st.value = m.style ?? '';
    st.addEventListener('change', () => teamAct({ action: 'change', id: m.id, style: st.value || null }));
    box.append(el('label', { class: 'field' }, el('span', { text: 'Preferred style (used when a picture\'s style is Auto and its words name none)' }), st));
  }
  return box;
}

/** Whether PCs paired with this one see this person and may chat with them (on this PC's models). */
function auditionView(a) {
  const out = el('div', { class: 'team-audition' });
  out.append(el('p', { text: `Audition on ${a.model}: ${a.score} of ${a.of} checks passed, ${a.seconds} s in all.` }));
  if (a.results.some(r => r.picture)) out.append(el('p', { class: 'hint', text: 'The program can only mark whether each picture finished, was cut out and has detail. Open each one and judge it yourself.' }));
  for (const r of a.results) {
    const missed = r.checks.filter(c => !c.pass).map(c => c.label);
    const ask = r.ask.length > 60 ? `${r.ask.slice(0, 60)}…` : r.ask;
    out.append(el('details', {},
      el('summary', { text: `${missed.length ? `Missed: ${missed.join(', ')}` : 'Passed'} · "${ask}" (${r.seconds} s)` }),
      el('p', { class: 'hint', text: r.checks.map(c => `${c.pass ? '✓' : '✗'} ${c.label}`).join('   ') }),
      r.picture ? el('img', { class: 'team-pic', src: `/api/images/file/${r.picture.split('/').map(encodeURIComponent).join('/')}`, alt: r.ask, loading: 'lazy' }) : el('pre', { class: 'team-answer', text: r.answer || '(no answer)' })));
  }
  return out;
}

/** The PC a hire works on, by the name it has on Home ('This PC' for this one). */
function staffPc(m) {
  const row = (typeof homeUi !== 'undefined' ? homeUi.data?.staff : null)?.find(x => x.id === m.id);
  return row?.pc || (String(m.model ?? '').startsWith('remote:') ? 'Another PC' : 'This PC');
}

/** See all staff: everyone, under the PC they work on; each linked PC shows even with nobody on it. */
function teamDraw() {
  const d = team.data;
  const list = $('#team-list');
  list.replaceChildren();
  if (!d.staff.length) list.append(el('p', { class: 'hint', text: 'Nobody hired yet. Press Hire staff: pick a role, their PC and model, and give them a name.' }));
  if (teamMode === 'all') $('#team-title').textContent = d.staff.length ? `All staff (${d.staff.length})` : 'All staff';
  const linked = typeof homeUi !== 'undefined' ? homeUi.pcs ?? [] : [];
  // Grouped by the PC's id, not its name: two linked PCs both called "Worker PC" are two groups, each headed with the
  // words that tell it apart (app.pcLabel). '' is this PC.
  const rows = (typeof homeUi !== 'undefined' ? homeUi.data?.staff : null) ?? [];
  const groups = new Map(/** @type {[string, any[]][]} */ ([['', []], ...linked.map(p => [p.id, []])]));
  const heads = new Map(/** @type {[string, string][]} */ ([['', 'This PC'], ...linked.map(p => [p.id, app.pcLabel?.(p.id) ?? p.name])]));
  for (const m of d.staff) {
    const row = rows.find(x => x.id === m.id);
    const id = row ? row.pcId ?? '' : String(m.model ?? '').startsWith('remote:') ? 'other' : '';
    if (!groups.has(id)) groups.set(id, []);
    if (!heads.has(id)) heads.set(id, staffPc(m));
    /** @type {any[]} */ (groups.get(id)).push(m);
  }
  for (const [id, people] of groups) {
    const pc = heads.get(id);
    const info = linked.find(p => p.id === id);
    if (!people.length && id === '' && !d.staff.length) continue;
    list.append(el('section', { class: 'staff-pc' },
      el('h3', { class: 'staff-pc-name' }, el('span', { text: pc }), info?.backupsOnly ? el('span', { class: 'hint', text: ' · Backups only' }) : null),
      ...(people.length ? [el('div', { class: 'staff-cards' }, ...people.map(staffCard))] : [el('p', { class: 'hint', text: info?.backupsOnly ? 'Keeps backups and takes no staff.' : 'Nobody works on this PC yet.' })])));
  }
}

/** Counts each press of a card's Talk, Draw or Make a clip button (afterHire opens the profile only when there was none). */
let useTurn = 0;

function staffCard(m) {
  const d = team.data;
  const role = d.roles.find(r => r.id === m.role);
  const imageRole = m.kind === 'image';
  const videoRole = m.kind === 'video';
  // A Videographer's clips are made in their chat (app.openVideographer); until that is on this page there is no button.
  const use = videoRole && !app.openVideographer ? null : el('button', { class: 'btn primary', type: 'button', text: videoRole ? `Make a clip with ${m.name}` : imageRole ? `Draw with ${m.name}` : `Talk to ${m.name}` });
  use?.addEventListener('click', async () => {
    useTurn++;
    if (videoRole) {
      dlg.close();
      await app.openVideographer(`staff:${m.id}`).catch(e => app.chatNote?.(e.message));
      return;
    }
    if (imageRole) {
      // Their own chat, in the pictures pane: what is typed there is drawn just as typed.
      dlg.close();
      await app.openArtist(`staff:${m.id}`).catch(e => app.chatNote?.(e.message));
      return;
    }
    // Refused (they were let go meanwhile, TOMLIN busy): said in the chat's note line, as the other two branches do.
    try {
      const r = await app.talkTo(`staff:${m.id}`);
      await loadModels();
      showChat(r);
      await useModelOf(m);
      dlg.close();
      app.showPanes?.();
    } catch (e) {
      dlg.close();
      app.chatNote?.(e.message);
    }
  });
  const edit = el('button', { class: 'btn quiet', type: 'button', title: `See and manage ${m.name}: role, models${SHOW_AUDITION ? ', audition' : ''}` });
  edit.append(pencil(), ' Edit');
  edit.addEventListener('click', () => openProfile(m.id));
  // A tile, as New chat's cards are: picture, name, role, model, then the buttons. The PC is the heading the tile is
  // under, so a model on a linked PC is named alone (not 'on "Worker PC"' again).
  const initials = m.name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
  const model = m.use?.state === 'pc' && m.use.name ? m.use.name : brainName(m, m.model);
  return el('article', { class: 'team-card staff-card', 'data-id': m.id },
    app.avatar?.(`staff:${m.id}`, initials) ?? el('span', { class: 'role-icon', 'aria-hidden': 'true' }, roleIcon(m.role)),
    el('span', { class: 'person-name', text: m.name }),
    el('span', { class: 'person-role', text: role?.name ?? m.role }),
    el('span', { class: 'person-line' }, el('span', { class: 'person-label', text: 'Model' }), el('span', { class: m.use?.pick ? 'model-gone' : '', text: model })),
    el('div', { class: 'staff-card-go' }, pickButton(m), use, edit));
}

/** "Pick a model" on a hire who cannot answer as they are (m.use.pick): Edit staff opens at Select model. */
// When the PC they work on has no model to pick (it is no longer linked, or holds none), Select model would be empty
// and the press did nothing: the window for choosing a PC and a model opens for them instead (hire.js app.openMove).
function pickButton(m) {
  if (!m.use?.pick) return null;
  return el('button', { class: 'btn pick-model', type: 'button', text: 'Pick a model', title: `Give ${m.name} a model to answer on`, onclick: () => {
    const pc = hirePcOf(m);
    if (app.openMove && !brainChoices(m).filter(onPcOf(pc)).length) return void app.openMove(m, hirePcGone(m) ? '' : pc);
    openProfile(m.id, { pick: true });
  } });
}

/** The PC a hire's model names is no longer linked (a stick minted again, a PC removed): nothing can be picked on it. */
const hirePcGone = m => { const pc = hirePcOf(m); return !!pc && !pcChoices().some(p => p.id === pc); };

// The model a person was given is picked in the chat's model list (nothing loads until Connect).
async function useModelOf(m) {
  if (!m?.model || notChat(m)) return;
  const pick = /** @type {HTMLSelectElement} */ (panes.chat.model);
  if (![...pick.options].some(o => o.value === m.model && !o.disabled)) return;
  pick.value = m.model;
  await api('/api/settings', { pane: 'chat', model: m.model }).catch(() => undefined);
}

// Staff (Home's Team, New chat's staff button, the left panel's Hire staff line): All staff, with Hire staff at its top.
// The Staff menu that came between (a name and Create, Manage staff) is gone: Settings' tile has Hire and Manage instead.
$('#team-open').addEventListener('click', () => openStaffMenu());
function openStaffMenu() {
  return app.seeAllStaff();
}
app.openStaffMenu = openStaffMenu;

// ---- The right side: one person's Edit Staff (picked with Edit on the left). Hiring is its own window (hire.js) ----

let editId = '';
// 'menu': the Staff menu's two tiles; 'one': one person on the screen (them on the left, their settings on the right);
// 'all': See all staff.
let teamMode = 'one';
// Reached from the Staff menu: Close goes back to the menu (from the menu itself, back to where it was opened from).
let fromMenu = false;
// The hire last opened with openProfile: opening someone else (or the window again) starts on their Look.
let shownId = '';
function showMode(mode) {
  teamMode = mode;
  $('#staff-all').hidden = mode !== 'all';
  $('#staff-one').hidden = mode !== 'one';
  $('#team-all').hidden = mode !== 'one';
  $('#team-close').title = mode === 'one' ? 'Back to All staff' : 'Close';
  $('#team-close').setAttribute('aria-label', mode === 'one' ? 'Back to All staff' : 'Close');
  // The title says which page this is (the buttons beside it are all plain, so none looks like the page you are on).
  $('#team-title').textContent = mode === 'all' ? `All staff (${team.data?.staff.length ?? 0})` : mode === 'one' ? 'Edit staff' : 'Staff';
}
// Close on one person goes back to All staff; on All staff it closes (as a page: back to where it was opened from).
$('#team-close').addEventListener('click', () => (teamMode === 'one' ? app.seeAllStaff() : dlg.close()));
function staffMode() {
  showMode('one');
  $('#staff-edit').scrollTop = 0;
}
function emptyEdit() {
  $('#staff-person').replaceChildren();
  $('#staff-edit-body').replaceChildren(el('p', { class: 'hint', text: 'Nobody hired yet.' }),
    el('div', { class: 'team-actions' }, el('button', { class: 'btn primary', type: 'button', text: 'Hire staff', onclick: () => app.openHire() })));
  staffMode();
}
$('#team-hire').addEventListener('click', () => app.openHire());
$('#team-all').addEventListener('click', () => {
  teamDraw();
  showMode('all');
});
$('#team-get-models').addEventListener('click', () => {
  dlg.close();
  app.openModels?.();
});

/** After Hire staff (hire.js): the rest of the page catches up, and a hire with no model opens their profile. */
/**
 * After a hire who chats (with a model), one small window: "Start chat now" ('chat'), "Find the fastest setup" ('test',
 * only when their model was never tested; it opens the test, which runs only on its own Start) or "Not now" ('no').
 */
function askStartChat(hired, offerAsk) {
  const box = $('#hired-dlg');
  const first = callName(hired.name);
  return new Promise(done => {
    // Answered once: a button, or Escape (cancel, which fires at once; a close event can come late, after the next ask).
    let answered = false;
    const end = pick => {
      if (answered) return;
      answered = true;
      box.close();
      done(pick);
    };
    // The window is up at once. Whether the model was ever tested is asked behind it (the server may have to read the
    // model first, which took a long time): Optimize and its line appear when the answer comes, if nothing was pressed yet.
    const note = el('p', { class: 'hint', role: 'status' });
    const optimize = el('button', { class: 'btn', type: 'button', text: 'Optimize', onclick: () => end('test') });
    optimize.hidden = true;
    // The X at the top right, as every window has (lib/closex.js): the same as Not now.
    box.replaceChildren(el('div', { class: 'help-body' },
      el('div', { class: 'dlg-top' }, el('h2', { id: 'hired-title', text: `${hired.name} is hired.` }), closeX(() => end('no'))),
      el('p', { text: `Start a chat with ${first} now?` }),
      note,
      el('div', { class: 'team-actions' },
        el('button', { class: 'btn primary', type: 'button', text: 'Start chat', onclick: () => end('chat') }),
        optimize,
        el('button', { class: 'btn', type: 'button', text: 'Not now', onclick: () => end('no') }))));
    box.oncancel = e => {
      e.preventDefault();
      end('no');
    };
    box.showModal();
    /** @type {HTMLElement} */ (box.querySelector('.btn.primary')).focus();
    Promise.resolve(offerAsk).then(offer => {
      if (answered || !offer) return;
      const mins = offer.minutes ? ` (Quick: about ${offer.minutes} minute${offer.minutes === 1 ? '' : 's'})` : '';
      note.replaceChildren(`${hired.modelName || `${first}'s model`} has not been speed tested yet.`, el('br'), 'You can chat or choose to optimize. ',
        el('span', { class: 'net-spec', tabindex: '0', role: 'img', 'aria-label': 'About optimizing', text: '(!)',
          title: `Optimize starts the model a few ways, times each and recommends one${mins}. It starts only when you press Start the test, and nothing changes until you choose. You can also run it later from Edit staff.` }));
      optimize.hidden = false;
    }).catch(() => undefined);
  });
}

/**
 * After a hire is moved to another PC or given another model: when that model has never been through the speed test
 * there, one small window offers it, as "X is hired" does. Optimize opens the test, which runs only on its own Start.
 * Nothing is asked for a model already tested, a picture or video hire, or a PC that cannot run the test.
 */
app.offerTest = async id => {
  const m = team.data?.staff?.find(s => s.id === id);
  if (!m?.model || (m.kind ?? 'chat') !== 'chat' || !app.finderOffer) return;
  const offer = await app.finderOffer(m.model).catch(() => null);
  if (!offer) return;
  const box = $('#hired-dlg');
  const name = m.use?.name || `${callName(m.name)}'s model`;
  const mins = offer.minutes ? ` (Quick: about ${offer.minutes} minute${offer.minutes === 1 ? '' : 's'})` : '';
  const pick = await new Promise(done => {
    let answered = false;
    const end = v => {
      if (answered) return;
      answered = true;
      box.close();
      done(v);
    };
    box.replaceChildren(el('div', { class: 'help-body' },
      el('div', { class: 'dlg-top' }, el('h2', { id: 'hired-title', text: `${m.name} now works on ${name}.` }), closeX(() => end(false))),
      el('p', { text: `${name} has not been speed tested yet${m.use?.state === 'pc' && m.use.pc ? ` on ${m.use.pc}` : ''}.` }),
      el('p', { class: 'hint', text: `Optimize starts the model a few ways, times each and recommends one${mins}. It starts only when you press Start the test, and nothing changes until you choose. You can also run it later from Edit staff.` }),
      el('div', { class: 'team-actions' },
        el('button', { class: 'btn primary', type: 'button', text: 'Optimize', onclick: () => end(true) }),
        el('button', { class: 'btn', type: 'button', text: 'Not now', onclick: () => end(false) }))));
    box.oncancel = e => {
      e.preventDefault();
      end(false);
    };
    box.showModal();
    /** @type {HTMLElement} */ (box.querySelector('.btn.primary')).focus();
  });
  if (pick) await app.openFinder?.(m.model, { name: m.name, who: `staff:${m.id}` });
};

app.afterHire = async hired => {
  const pressed = useTurn;
  if (team.data.staff.some(s => s.kind === 'chat')) app.nobodyToTalkTo = false;
  // A new hire who chats: one window ("X is hired"): Start chat now turns this window's chat to them (the server no
  // longer turns every window's chat to them); a model never through the speed finder also gets "Find the fastest
  // setup", which opens the test (it runs only on its own Start). One with no model opens their profile (below).
  const talks = hired?.kind === 'chat' && !!hired.model;
  let pick = talks ? await askStartChat(hired, app.finderOffer?.(hired.model)) : 'no';
  if (pick === 'test') {
    await app.openFinder?.(hired.model, { name: hired.name, who: `staff:${hired.id}`, ask: true });
    // "Skip, open chat" (or the test done and closed): the chat with them opens, as Start chat does.
    pick = 'chat';
  }
  const turned = pick === 'chat' ? await app.talkTo(`staff:${hired.id}`).catch(() => null) : null;
  // A new artist draws in this window's Images pane (Draw as), asked by this window: the server no longer picks them.
  if (hired?.kind === 'image') await api('/api/settings', { imageAs: hired.id }).catch(() => undefined);
  await app.loadChats?.();
  await app.loadFaces?.();
  await loadModels().catch(() => undefined);
  showChat(turned ?? await app.chatAgain());
  // Start chat now: the chat with them is shown, not left behind Home (or wherever the hire was made from).
  if (turned) setView('chat');
  if (dlg.open) teamDraw();
  await useModelOf(hired);
  app.drawAs?.();
  if (typeof homeAsk !== 'undefined') homeAsk.drawn = '';
  if (typeof refresh === 'function') await refresh().catch(() => undefined);
  // Their profile, unless a Talk, Draw or Make a clip button was pressed while the page caught up: that chat is where
  // they went, and Edit staff opened over it (F15, a race right after hiring).
  if (hired && !hired.model && useTurn === pressed) openProfile(hired.id);
};

api('/api/staff').then(d => {
  team.data = d;
}).catch(() => undefined);

/** @type {(() => unknown)[]} */ (hiddenRedraws).push(() => {
  if (profileDlg.open) drawProfile();
});

/** Opens the staff window with one person on its Edit Staff side (the pencil beside them in the left panel). */
app.editStaff = (id, opts) => {
  fromMenu = false;
  return openProfile(id, opts);
};

// Choosing a person in "Who TOMLIN is" also picks the model they were given.
$('#who').addEventListener('change', async e => {
  const who = /** @type {HTMLSelectElement} */ (e.target);
  if (!String(who.value).startsWith('staff:')) return;
  const d = await api('/api/staff').catch(() => null);
  await useModelOf(d?.staff.find(s => `staff:${s.id}` === who.value));
});

// ---- The host's and a remote hire's profile window; a hire of this PC is edited on the Staff window's right side ----

const profileDlg = $('#profile');
const profileRuns = {};
function profileFault(message) {
  $('#profile-fault').textContent = message ?? '';
  $('#profile-fault').hidden = !message;
}

/** Rename: their chats, notebook and photo stay theirs (they are kept by id, not by name). */
function renameForm(m) {
  const box = el('input', { type: 'text', maxlength: '30', value: m.name, autocomplete: 'off', required: true, 'data-key': 'rename-box' });
  const form = el('form', { class: 'team-hire profile-rename' },
    el('label', { class: 'field' }, el('span', { text: 'Name' }), box),
    el('button', { class: 'btn', type: 'submit', text: 'Rename', 'data-key': 'rename-go' }));
  /** The name typed sent, when it is new: its save (null when there is nothing to send). */
  const send = () => {
    const name = box.value.trim().replace(/\s+/g, ' ');
    if (!name || name === m.name) return null;
    // Home's cards and the left panel read the staff list on their own (home.js refresh): read again too, or a card kept
    // the old name after the rename was saved.
    return teamAct({ action: 'change', id: m.id, name }).then(() => (typeof refresh === 'function' ? refresh() : undefined)).catch(() => undefined);
  };
  form.addEventListener('submit', e => {
    e.preventDefault();
    void send();
  });
  // Save at the foot of their page sends a name typed and not sent yet (the name box is kept by Rename or Enter only).
  /** @type {any} */ (form).sendTyped = send;
  return form;
}

async function openProfile(id, { pick = false } = {}) {
  editId = id;
  teamFault(null);
  // "Pick a model": straight to Select model, after the page has taken the focus to its heading (home.js
  // focusPage, a timeout queued before this one; not a frame: a window in the background draws none).
  const toPick = () => {
    if (pick) setTimeout(() => {
      const sel = $('#staff-edit-body select[data-pick="model"]');
      sel?.scrollIntoView({ block: 'center' });
      sel?.focus();
    }, 0);
  };
  const show = () => {
    // Another person (or the window opened again): their page opens at its top.
    if (!dlg.open || id !== shownId) {
      shownId = id;
      $('#staff-edit').scrollTop = 0;
    }
    drawEdit();
    staffMode();
    teamDraw();
    app.showAsPage(dlg, 'staff');
    // On a phone the two sides stack: the edit side is below the list.
    if (matchMedia('(max-width: 760px)').matches) $('#staff-edit').scrollIntoView({ block: 'start' });
    toPick();
  };
  const record = () => JSON.stringify(team.data?.staff.find(s => s.id === id) ?? null);
  // Shown at once from the list already read: the server asks each linked PC for the staff list, and one that is off
  // takes 3 seconds to give up on ("Pick a model" looked dead that long). The page catches up when it answers.
  const known = !!team.data?.staff.some(s => s.id === id);
  const had = record();
  if (known) show();
  try {
    team.data = await api('/api/staff');
  } catch (e) {
    if (editId === id) teamFault(e.message);
  }
  // Someone else opened, or another page, while the list was read: nothing is drawn over what is on screen now.
  if (editId !== id || !team.data?.staff.some(s => s.id === id)) return;
  if (!known) return show();
  if (!dlg.open || teamMode !== 'one') return;
  teamDraw();
  // Their settings are drawn again only when the answer changed them (a list being picked from is left alone).
  if (record() !== had) {
    drawEdit();
    toPick();
  }
}
app.openProfile = openProfile;
/** The staff window on See all staff (each with Edit), as a page: the Staff menu's Manage staff, Hire staff's See all
 * staff, the Models page's "downloaded" notice. */
app.seeAllStaff = async ({ fromMenu: menu = false } = {}) => {
  const late = app.pageTicket();
  let fault = null;
  // Never read yet (pressed in the first moment after start): the list as last known, which waits on no linked PC.
  if (!team.data) {
    try {
      team.data = await api('/api/staff?known=1');
    } catch (e) {
      fault = e.message;
    }
  }
  // Moved on to another page while the list was read: it stays there.
  if (late()) return;
  fromMenu = menu;
  teamFault(fault);
  // Shown at once from the list already read: the server asks each linked PC for the staff list, and one that is off
  // takes 3 seconds to give up on (See all staff looked dead that long). The list catches up when it answers.
  if (team.data) teamDraw();
  showMode('all');
  app.showAsPage(dlg, 'staff');
  try {
    team.data = await api('/api/staff');
  } catch (e) {
    if (dlg.open && teamMode === 'all') teamFault(e.message);
    return;
  }
  if (dlg.open && teamMode === 'all') teamDraw();
};

// ---- The host's profile: this PC's own assistant, not one of the staff. Its pencil picks its model and its name ----

let hostOpen = false;
async function openHost() {
  hostOpen = true;
  profileFault(null);
  await loadModels().catch(e => profileFault(e.message));
  drawHost();
  if (!profileDlg.open) profileDlg.showModal();
  $('#profile-body').scrollTop = 0;
}
app.editHost = openHost;
profileDlg.addEventListener('close', () => { hostOpen = false; });

function drawHost(said0 = '') {
  const person = chatUi.people.find(p => p.who === 'manager');
  const name = person?.name ?? 'The host';
  const said = app.inSentence(name);
  const mine = app.models?.settings?.hostModel ?? '';
  const list = visibleModels((app.models?.chat ?? []).filter(m => m.installed !== false), mine);
  const row = homeUi.data?.manager;
  $('#profile-top').textContent = name;
  const use = el('button', { class: 'btn primary', type: 'button', text: `Talk to ${said}` });
  use.addEventListener('click', () => {
    profileDlg.close();
    $('#rail-host .rail-row')?.click();
  });
  const sel = el('select', { 'aria-label': `Model for ${said}` },
    el('option', { value: '', text: list.length ? 'Pick a model' : 'No chat model on this PC yet' }),
    ...list.map(m => el('option', { value: m.id, text: `${m.name}${m.fit?.level === 'no' ? ' (may not fit in memory)' : ''}` })));
  sel.value = list.some(m => m.id === mine) ? mine : '';
  const note = el('p', { class: 'hint', role: 'status', text: said0 || `${name} answers on this model. Nothing loads by itself: Connect in its chat loads it.` });
  const save = el('button', { class: 'btn', type: 'button', text: 'Use this model' });
  save.addEventListener('click', async () => {
    if (!sel.value) {
      note.textContent = list.length ? 'Pick a model in the list first.' : 'Get a chat model first: Settings, Models.';
      return;
    }
    try {
      await api('/api/settings', { hostModel: sel.value });
      await loadModels();
      // The host's chat open now shows the new model at once.
      if (app.chatWho?.() === 'manager') await useModelOf({ model: sel.value, kind: 'chat' });
      await refresh();
      if (profileDlg.open && hostOpen) drawHost(`Saved: ${said} answers on ${list.find(m => m.id === sel.value)?.name ?? 'it'} from now on.`);
    } catch (e) {
      note.textContent = e.message;
    }
  });
  const box = el('input', { type: 'text', maxlength: '30', value: person?.named ? name : '', placeholder: 'The host', autocomplete: 'off' });
  const rename = el('form', { class: 'team-hire profile-rename' },
    el('label', { class: 'field' }, el('span', { text: 'Name' }), box),
    el('button', { class: 'btn', type: 'submit', text: 'Rename' }));
  rename.addEventListener('submit', async e => {
    e.preventDefault();
    try {
      await api('/api/names', { who: 'manager', name: box.value });
      await loadChats();
      refresh();
      drawHost();
    } catch (err) {
      profileFault(err.message);
    }
  });
  const section = (title, ...kids) => el('section', { class: 'profile-section' }, el('h3', { text: title }), ...kids);
  $('#profile-body').replaceChildren(
    el('header', { class: 'profile-head' },
      el('div', { class: 'profile-banner', 'aria-hidden': 'true' }),
      el('div', { class: 'profile-id' },
        app.avatar ? app.avatar('manager', person?.avatar ?? 'H') : null,
        el('div', { class: 'profile-names' },
          el('h2', { id: 'profile-name', text: name }),
          el('p', { class: 'profile-headline', text: 'The host · this PC\'s own assistant, not one of the staff' }),
          el('p', { class: 'hint', text: `Model: ${row?.modelName || 'none picked yet'} · ${row?.text ?? ''}` })),
        el('div', { class: 'profile-actions' }, use))),
    section('Model', el('div', { class: 'team-hire' }, el('label', { class: 'field' }, el('span', { text: 'Default model' }), sel), save), note),
    section('What the host is for', el('p', { text: `The one you talk to when you are not talking to someone you hired. It has no role or level, runs no job steps and keeps no notebook of its own (it reads the team notebook). How it talks (Standard, Professional, Friend) is in the chat's settings (the gear). Staff are the people you hire: a role, a level, their own model, a notebook, and job steps in their role.` })),
    section('Name', rename));
}

function drawProfile() {
  if (hostOpen) return drawHost();
}

/** Edit Staff: one hire of this PC, like a profile page on a jobs site, on the right of the Staff window. */
/** A chat hire's own tone for a letter, article or post (until one is picked, the host's, from the chat's gear). */
/** A model's size in billions from its name ("gemma-2-2b-it" is 2), as src/staff.ts paramsB reads it; null when not named. */
const sizeB = name => {
  const m = [...String(name ?? '').replace(/[_-]a\d+(?:\.\d+)?b/gi, ' ').matchAll(/(?:^|[^a-z0-9.])(\d+(?:\.\d+)?)\s*b(?![a-z])/gi)];
  return m.length ? Number(m[m.length - 1][1]) : null;
};
/** Files are given to models of 4B or more (src/filetools.ts FILES_MIN_B). */
const FILES_MIN_B = 4;

/**
 * "Allow files" (Edit staff, Who): for a chat hire on a model under 4B, which is not given files unless the owner says
 * so here. Shown while it is on too, so it can be turned off again after a change of model.
 */
function filesLine(m) {
  if (notChat(m)) return null;
  const size = sizeB(m.model);
  const small = size !== null && size < FILES_MIN_B;
  if (!small && !m.files) return null;
  const first = callName(m.name);
  const sw = app.setSwitch(!!m.files, `Allow files for ${first}`, on => teamAct({ action: 'change', id: m.id, files: on }));
  return el('div', { class: 'files-line' },
    el('label', { class: 'tone-line' }, el('span', { text: 'Allow files' }), sw),
    el('p', { class: 'hint', text: `Models under ${FILES_MIN_B}B are not given files: they often make up file and folder names. Turn this on to give ${first} files anyway, and check what ${first} says about them.` }));
}

/**
 * MCP servers (Edit staff, Who): the servers in Settings, MCP servers, on this PC and offered by linked PCs, that this
 * hire may use in a chat. None at first; Chat permissions, MCP tools still decides each call. Filled in when the lists
 * come (a linked PC is asked, which can take a few seconds).
 */
function mcpLine(m) {
  if (notChat(m)) return null;
  const first = callName(m.name);
  const list = el('div', { class: 'mcp-staff' }, el('span', { class: 'hint', text: 'Reading the MCP servers...' }));
  const box = el('div', { class: 'files-line' }, el('span', { class: 'tone-line' }, el('span', { text: 'MCP servers' })), list);
  const mine = new Set(m.mcp ?? []);
  const tick = (ref, words) => {
    const sw = el('input', { type: 'checkbox', checked: mine.has(ref), 'aria-label': `${first} may use ${words}` });
    sw.addEventListener('change', () => {
      if (sw.checked) mine.add(ref);
      else mine.delete(ref);
      void teamAct({ action: 'change', id: m.id, mcp: [...mine] });
    });
    return el('label', { class: 'check' }, sw, ` ${words}`);
  };
  void Promise.all([api('/api/mcp').catch(() => ({ servers: [] })), api('/api/mcp/linked').catch(() => ({ servers: [] }))]).then(([here, far]) => {
    const rows = [
      ...here.servers.map(s => tick(s.id, `${s.name} (this PC${s.on ? '' : ', Off'})`)),
      // Its PC as every page names it (app.pcLabel), by the id /api/mcp/linked sends; else the server's label.
      ...far.servers.map(s => tick(s.ref, `${s.name} (on ${s.pc && app.pcLabel ? app.pcLabel(s.pc) : s.pcName})`)),
    ];
    list.replaceChildren(...(rows.length ? rows : [el('span', { class: 'hint', text: 'None set up: Settings, MCP servers.' })]),
      el('p', { class: 'hint', text: `Ticked servers' tools are offered to ${first} in a chat, once Settings, Chat permissions, MCP tools is not Never.` }));
  });
  return box;
}

/**
 * Where their model lives on a Bootable USB stick (lib/stickchoice.js): only for a chat hire whose model is on a stick
 * that holds models in RAM (`m.stick`, src/stickmodel.ts). Moved to another PC, it is not shown.
 */
function stickLine(m) {
  if (notChat(m) || !m.stick || typeof stickChoices !== 'function') return null;
  return stickChoices(m, choice => teamAct({ action: 'change', id: m.id, stickModel: choice }));
}

/**
 * Tone for writing, on one line with its list, under Role (Edit staff, Who). Only where it is used: a chat hire with a
 * role (a Default hire is sent no instructions, so a tone would do nothing). Used when they write a letter, article,
 * post or message.
 */
function toneLine(m) {
  const tones = app.models?.tones ?? [];
  if (!tones.length || notChat(m) || m.role === 'default') return null;
  const first = callName(m.name);
  return el('label', { class: 'tone-line', title: `Used when you ask ${first} for a letter, article, post or message in a chat.` },
    el('span', { text: 'Tone for writing' }),
    pick(tones, m.tone ?? app.models.settings?.tone ?? tones[0].id, v => teamAct({ action: 'change', id: m.id, tone: v })));
}

/**
 * Their look (src/look.ts, public/look.js): the person drawn for them, as their round picture when they have no photo,
 * and in the office game. Kept when Save look is pressed; the editor stays as it is (no redraw under the pointer).
 */
/** @type {Promise<boolean | void>} */
let lookSaving = Promise.resolve();
function lookSection(m, section) {
  if (!app.look?.ready()) return null;
  const who = `staff:${m.id}`;
  const first = callName(m.name);
  const note = el('p', { class: 'hint' });
  const fault = el('p', { class: 'fault', hidden: true });
  // "Show initials instead" chosen (kept on the hire): the round picture shows the initials, not the made-up look.
  let initialsOn = !!m.initials;
  // True once saved (Save look reads it: false keeps "not saved yet" showing). initials: "Show initials instead".
  const save = (look, initials = false) => {
    lookSaving = lookSaving.then(async () => {
      try {
        team.data = await api('/api/staff', { action: 'change', id: m.id, ...(initials ? { look: null, initials: true } : { look }) });
        initialsOn = initials;
        fault.hidden = true;
        await app.loadFaces?.();
        const fresh = team.data?.staff.find(s => s.id === m.id);
        if (fresh && editId === m.id) drawPerson(fresh);
        says(!!look);
        return true;
      } catch (e) {
        fault.textContent = `${first}'s look was not saved: ${e.message}`;
        fault.hidden = false;
        return false;
      }
    });
    return lookSaving;
  };
  const drop = el('button', { class: 'btn quiet', type: 'button', text: 'Show initials instead', title: `${first}'s round picture shows the initials, not a drawn look (the office game still draws a made-up person)` });
  const takePhoto = el('button', { class: 'btn quiet', type: 'button', text: 'Take the photo off', title: 'The picture stays in the gallery' });
  const shown = m.look ?? app.look.fromId(m.id, m.role);
  function says(saved) {
    drop.hidden = initialsOn;
    takePhoto.hidden = !app.faceOf?.(who);
    note.textContent = app.faceOf?.(who)
      ? `${first} has a profile photo, so lists and chats show the photo. The office game shows the saved look.`
      : initialsOn ? `${first}'s round picture shows the initials. Save look shows this look instead.`
        : saved ? ''
          : `${first}'s round picture shows this made-up look until you change it. Save look keeps the look you pick.`;
    note.hidden = !note.textContent;
  }
  drop.addEventListener('click', async () => {
    if (await save(null, true)) drawEdit();
  });
  takePhoto.addEventListener('click', async () => {
    try {
      await api('/api/faces', { who, picture: null });
      await app.loadFaces?.();
      if (editId === m.id) drawEdit();
    } catch (e) {
      fault.textContent = e.message;
      fault.hidden = false;
    }
  });
  says(!!m.look);
  const editor = app.look.editor({ look: shown, role: m.role, saved: !!m.look, onSave: save, extra: el('span', { class: 'look-save' }, drop, takePhoto) });
  return section('Look', editor, note, fault);
}

/** What a chat hire's answers have used so far, on any PC, and the same tokens on each API (src/meter.ts ByStaff). */
function usageSection(m, section) {
  const u = m.usage;
  if (!u) return null;
  const t = u.tally;
  const n = x => (x >= 1e6 ? `${(x / 1e6).toLocaleString('en-GB', { maximumFractionDigits: 2 })} M` : x.toLocaleString('en-GB'));
  const first = callName(m.name);
  if (!t.answers) return section('Tokens', el('p', { class: 'hint', text: `Nothing counted for ${first} yet. Each answer ${first} writes from now on is counted here, in chats and job steps, on this PC or a linked one.` }));
  const money = app.money ?? (x => `US$${x.toFixed(2)}`);
  return section('Tokens',
    el('p', { text: `${n(t.in + t.cached + t.out)} tokens in ${t.answers.toLocaleString('en-GB')} answer${t.answers === 1 ? '' : 's'}: ${n(t.in + t.cached)} read${t.cached ? ` (${n(t.cached)} of them from the cache)` : ''}, ${n(t.out)} written${t.ms && app.span ? `, ${app.span(t.ms / 1000)} of work` : ''}.` }),
    el('p', { class: 'hint', text: `The same tokens would cost ${u.apis.map(a => `${money(a.cost)} on ${a.name}`).join(' and ')}.${u.last ? ` Last answer ${new Date(u.last).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}.` : ''}` }));
}

/**
 * The left of one person's page: their picture, name, role and level (a pencil at its top right opens the Look pop-up),
 * the PC they work on, then Talk, Mute and Fire.
 */
function drawPerson(m) {
  const d = team.data;
  const role = d.roles.find(r => r.id === m.role);
  const image = m.kind === 'image';
  const first = callName(m.name);
  const lent = String(m.model ?? '').startsWith('remote:');
  const now = m.active && m.active !== m.model ? m.models.find(x => x.id === m.active)?.name.split(' · ')[0] : brainName(m, m.model);
  const use = m.kind === 'video' && !app.openVideographer ? null : el('button', { class: 'btn primary', type: 'button', text: m.kind === 'video' ? `Make a clip with ${first}` : image ? `Draw with ${first}` : `Talk to ${first}` });
  use?.addEventListener('click', () => {
    const card = [.../** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('#team-list .team-card'))].find(c => c.dataset.id === m.id);
    if (card) /** @type {HTMLElement | null} */ (card.querySelector('.btn.primary'))?.click();
    else talkTo?.({ ...m, kind: m.kind });
  });
  const initials = m.name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
  // The pencil at the top right of their photo and name: the Look, in a pop-up of its own (lookPopup).
  const pencilBtn = el('button', { class: 'person-look-edit', type: 'button', title: `Change how ${first} looks`, 'aria-label': `Change how ${first} looks` }, pencil());
  pencilBtn.addEventListener('click', () => lookPopup(m));
  $('#staff-person').replaceChildren(
    el('div', { class: 'person-head' },
      el('div', { class: 'person-pic' }, app.avatar ? app.avatar(`staff:${m.id}`, initials) : el('span', { class: 'rail-avatar', text: initials })),
      el('h3', { class: 'person-name', text: m.name }),
      el('p', { class: 'person-role', text: role?.name ?? m.role }),
      personFigures(m),
      pencilBtn),
    pcCard(m, now),
    el('div', { class: 'person-actions' }, use));
}

/** Under their role: how fast they answer (a picture hire: nothing). The tokens are folded at the foot of the page. */
function personFigures(m) {
  if (notChat(m)) return null;
  const speed = typeof m.speed === 'number' ? m.speed : m.speed?.expect ?? m.speed?.record?.write;
  return el('p', { class: 'person-figures', title: 'What their model is expected to write (Works on > Speed).' },
    el('span', { text: speed ? app.speedWords(speed, true) : 'speed not measured yet' }));
}

/**
 * Their Look in a pop-up (2.0.65; it was a tab): the two drawings, the parts and colours, Shuffle, Show initials and Save
 * look, as lookSection draws them. Closed by its X or Esc; their picture is drawn again when it closes.
 */
function lookPopup(m) {
  const first = callName(m.name);
  const section = (title, ...kids) => el('div', { class: 'look-pop-body' }, ...kids);
  const close = closeX(() => box.close());
  const box = el('dialog', { class: 'look-pop', 'aria-labelledby': 'look-pop-title' },
    el('div', { class: 'dlg-top' }, el('h2', { id: 'look-pop-title', text: `${first}'s look` }), close),
    lookSection(m, section) ?? el('p', { class: 'hint', text: 'The looks are still loading. Close this and press the pencil again in a moment.' }));
  box.addEventListener('close', () => {
    box.remove();
    const fresh = team.data?.staff.find(s => s.id === m.id);
    if (fresh && editId === m.id) drawPerson(fresh);
  });
  document.body.append(box);
  box.showModal();
  close.focus();
}

/** A question in a pop-up over the window: true for `yes`; `no`, Esc or closing it is false. `no` has the focus. */
function askPopup(title, text, yes, no) {
  return new Promise(done => {
    let answer = false;
    const go = el('button', { class: 'btn danger', type: 'button', text: yes });
    const keep = el('button', { class: 'btn', type: 'button', text: no });
    // Its X says no, as Esc and `no` do.
    const box = el('dialog', { class: 'small-dlg ask-pop', 'aria-label': title },
      el('div', { class: 'dlg-top' }, el('h2', { text: title }), closeX(() => box.close())), el('p', { text }), el('div', { class: 'team-actions' }, go, keep));
    go.addEventListener('click', () => {
      answer = true;
      box.close();
    });
    keep.addEventListener('click', () => box.close());
    box.addEventListener('close', () => {
      box.remove();
      done(answer);
    });
    document.body.append(box);
    box.showModal();
    keep.focus();
  });
}

/** Fire, at the foot of the left side: a large red button; a pop-up asks first. */
function fireSection(m) {
  const b = el('button', { class: 'btn danger fire-btn', type: 'button', text: `Fire ${m.name}` });
  b.addEventListener('click', async () => {
    if (!(await askPopup(`Fire ${m.name}?`, 'Their chats stay in the list to read, but cannot be carried on. Someone hired later with the same name starts fresh.', `Fire ${m.name}`, `Keep ${m.name}`))) return;
    await teamAct({ action: 'fire', id: m.id });
    // Seen in the office (Staff overview): the boss comes in, and they leave with a box.
    if ($('#team-fault').hidden) app.office?.fire(m.id);
  });
  return el('div', { class: 'profile-fire' }, b);
}

/** A hire's row in the left panel (home.js): which PC they sit on (pcId, '' = this PC) and what it runs for them. */
const homeRowOf = m => (typeof homeUi !== 'undefined' ? homeUi.data?.staff : null)?.find(x => x.id === m.id) ?? null;

/** Every PC a hire could sit on: this PC, then each linked PC, with its memory and how it is now (home.js's lists). */
function pcChoices() {
  const hw = app.status?.hardware;
  const vram = hw?.gpu && !hw.gpu.shared ? hw.gpu.total ?? 0 : 0;
  const here = { id: '', name: pcName('here', 'My PC'), ram: hw?.ram.total ?? 0, vram, mem: hw ? memWords(hw.ram.total, vram) : '', make: pcMake('here'), loaded: '', activity: 'available', backupsOnly: false, text: 'This PC' };
  const linked = (typeof homeUi !== 'undefined' ? homeUi.pcs : []).map(p => {
    const mem = homeUi.pcMem[p.id];
    return { id: p.id, name: pcName(p.id, p.name), ram: mem?.ram ?? 0, vram: mem?.vram ?? 0, mem: mem ? memWords(mem.ram, mem.vram) : '', make: pcMake(p.id), loaded: p.model ?? '', activity: p.activity, backupsOnly: !!p.backupsOnly, text: p.text };
  });
  return [here, ...linked];
}
/**
 * Whether a model needing `need` bytes fits a PC, as Hire staff judges it (src/server/team.ts fitThere): on its graphics
 * card, else in its RAM with 3 GB kept for Windows ('ok'); in RAM only by using all of it ('tight'); 'no'; null = not known.
 */
const fitOn = (need, ram, vram) => (!need || !ram ? null : need <= vram || need <= ram - 3 * 2 ** 30 ? 'ok' : need <= ram ? 'tight' : 'no');
const FIT_TAG = { tight: ' · tight', no: ' · too big' };
const pcState = x => (x.backupsOnly ? 'Backups only' : ACTIVITY_WORD[x.activity] ?? '');

/**
 * Under a hire's name: "Uses <model> on", then the PC card as the left panel draws it (pressed: that PC's window).
 * Moving them to another PC is under Works on.
 */
function pcCard(m, now) {
  const row = homeRowOf(m);
  const at = row?.pcId ?? (String(m.model ?? '').startsWith('remote:') ? String(m.model).split(':')[1] : '');
  const x = pcChoices().find(p => p.id === at) ?? { id: at, name: staffPc(m), mem: '', make: '', loaded: '', activity: 'offline', backupsOnly: false, text: 'Not answering' };
  const view = () => app.openPc?.(x.id || 'here');
  const card = staffRow({
    key: x.id ? `pc:${x.id}` : 'pc:mine', name: x.name, avatar: 'PC', sub: (x.backupsOnly ? [x.mem, x.make, 'Backups only'] : [x.mem, x.make, x.loaded]).filter(Boolean).join(' · '),
    state: 'on', stateText: x.text, activity: x.activity, title: `${x.name}: its uptime, total tokens and what its work cost`, onClick: view, mutable: false,
  });
  // A model they cannot answer on is said in full, with Pick a model (it was cut to "Uses a model no longer here on").
  const uses = m.use?.pick && !(m.active && m.active !== m.model)
    ? el('p', { class: 'person-uses model-gone' }, `Model: ${m.use.text}. `, pickButton(m))
    : el('p', { class: 'person-uses' }, `Uses ${String(now ?? '').replace(/ on ".*$/, '') || 'no model yet'} `, ...(m.kind === 'chat' && m.models?.some(x => x.id === m.model) ? toolMarks(m.models.find(x => x.id === m.model)) : []), ' on');
  return el('div', { class: 'person-pc' },
    uses,
    el('ul', { class: 'rail-list person-pc-card' }, card));
}

/**
 * Works on: the PC they work on now with Select model (their models there), then, folded, "Move to another PC, see
 * more models": the Hire staff window for this hire (hire.js app.openMove), where a PC and a model are picked as when
 * hiring, and a model on another PC or a Backups only PC is installed first.
 */
function workPart(m, theirModels) {
  const first = callName(m.name);
  if (hirePcGone(m)) return lostPcPart(m, first);
  const at = hirePcOf(m);
  const x = pcChoices().find(p => p.id === at);
  const now = el('div', { class: 'pc-pick-here' },
    el('p', { class: 'hint', text: `${first} works on ${x?.name ?? staffPc(m)}${x?.mem ? ` (${x.mem})` : ''}.` }), theirModels);
  // Shown, not folded (it was a closed "Move to another PC, see more models" and read as no way to move them): a
  // Move to <PC> for each linked PC that answers and has the same model file (the Move window, home.js deskMove, which
  // checks it fits), then Choose a PC and model for any other PC or model.
  const stem = x => String(x ?? '').replace(/^remote:[0-9a-f]{8}:/, '').replace(/^.*[\\/]/, '').replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/i, '').toLowerCase();
  const mine = stem(m.model);
  const quick = typeof deskMove === 'function' && mine ? pcChoices().filter(p => p.id && p.id !== at && p.activity !== 'offline' && p.activity !== 'owner' && !p.backupsOnly
    && (team.data?.hireChoices?.[m.kind === 'image' ? 'image' : 'chat'] ?? []).some(c => String(c.id).startsWith(`remote:${p.id}:`) && stem(c.id) === mine)) : [];
  const move = el('div', { class: 'move-fold' },
    el('h4', { text: 'Move to another PC' }),
    el('p', { class: 'hint', text: `${quick.length ? `${quick.map(p => p.name).join(' and ')} ${quick.length === 1 ? 'has' : 'have'} ${first}'s model already. ` : ''}Or pick a PC, then a model on it, as when hiring: a model kept on another PC, or on a Backups only PC, can be installed there first. ${first}'s chats and memory stay as they are.` }),
    el('div', { class: 'team-actions' },
      ...quick.map(p => el('button', { class: 'btn primary', type: 'button', text: `Move to ${p.name}`, title: `${first} keeps the same model, on ${p.name}`, onclick: () => deskMove(homeRowOf(m) ?? m, p.id, p.name) })),
      el('button', { class: 'btn', type: 'button', text: 'Choose a PC and model', onclick: () => app.openMove?.(m, at) })));
  return el('div', { class: 'work-part' }, now, move);
}

/**
 * Works on, for a hire whose PC is no longer linked (a stick minted again, a PC removed): what is wrong, then every
 * machine as a tile with its memory and whether their model fits there. One press on a machine opens the move window
 * for it (home.js deskMove), where their model is kept, copied there, or another is picked.
 */
function lostPcPart(m, first) {
  const row = homeRowOf(m);
  const tiles = pcChoices().map(p => {
    const fit = row ? app.deskFit?.(row, p.id) ?? null : null;
    const why = p.backupsOnly ? 'Keeps backups only' : p.activity === 'offline' ? 'Off now' : p.activity === 'owner' ? 'In use by its owner' : fit && !fit.drop ? fit.hint : '';
    const cost = why || (fit?.fit === 'maybe' ? 'Their model can be put there' : fit?.hint ?? 'Choose a model there');
    return el('button', { class: `move-tile${why ? ' off' : ''}`, type: 'button', disabled: !!why, title: `Put ${first} on ${p.name}`,
      onclick: () => (row && app.deskMove ? app.deskMove(row, p.id, p.name) : app.openMove?.(m, p.id)) },
      el('strong', { text: p.name }), el('span', { class: 'hint', text: p.mem || 'memory not known' }), el('span', { class: 'move-cost', text: cost }));
  });
  return el('div', { class: 'work-part' },
    el('p', { class: 'hint', text: `The PC ${first} worked on is no longer linked.` }),
    modelWarning(m),
    el('h4', { text: `Choose a machine for ${first}` }),
    el('div', { class: 'move-tiles lost-pc-tiles' }, ...tiles),
    el('p', { class: 'hint', text: `The next window shows the model beside the machine: it keeps ${first}'s model there, copies it there, or offers the models that fit. ${first}'s chats and memory stay as they are.` }));
}

/** Moved (hire.js, move mode): the lists are read again and Edit staff shows where they work now. */
app.afterMove = async id => {
  if (typeof refresh === 'function') await refresh().catch(() => undefined);
  if (dlg.open) drawEdit();
  // A model never speed tested where they work now: the test is offered once they are there.
  if (id) await app.offerTest?.(id);
};

function drawEdit() {
  const d = team.data;
  const m = d?.staff.find(s => s.id === editId);
  if (!m) {
    // Fired, or gone: the right side says so, with Hire staff.
    editId = '';
    if (!d?.staff.length) return emptyEdit();
    editId = d.staff[0].id;
    return drawEdit();
  }
  const role = d.roles.find(r => r.id === m.role);
  // A Videographer is drawn as a picture hire is (no speed, tone or tokens), with no audition yet.
  const image = notChat(m);
  const video = m.kind === 'video';
  drawPerson(m);
  const run = profileRuns[m.id];
  // A chat hire is auditioned on their own model (it loads if it is not loaded), not on whatever happens to be connected.
  const own = !image && m.model ? brainName(m, m.model) : '';
  const audition = el('button', { class: 'btn', type: 'button', text: run?.busy ? 'Auditioning…' : image ? 'Audition: draw three test pictures' : own ? `Audition ${callName(m.name)} on ${own}` : 'Audition the connected model (no model of their own yet)', title: own ? 'Stops any answer in progress, and loads their model first if it is not loaded' : '', disabled: !!run?.busy });
  audition.addEventListener('click', async () => {
    profileRuns[m.id] = { busy: true };
    drawEdit();
    try {
      profileRuns[m.id] = { result: await api('/api/staff/audition', own ? { id: m.id, ref: m.model } : { id: m.id }) };
      team.data = await api('/api/staff');
    } catch (e) {
      profileRuns[m.id] = { error: e.message };
    }
    if (dlg.open && editId === m.id) drawEdit();
  });
  const section = (title, ...kids) => el('section', { class: 'profile-section' }, el('h3', { text: title }), ...kids);
  // A chat role and a picture role cannot share models: changing across asks first, and names what comes off.
  const roleAsk = el('div', { hidden: true });
  const roleSel = rolePicker(d.roles, m.role, async v => {
    const to = d.roles.find(r => r.id === v);
    const had = [m.model, m.fallback].filter(Boolean).map(ref => brainName(m, ref));
    // Every role has a kind ('chat', 'image' or 'video'): each works with its own kind of model.
    const word = { image: 'picture', video: 'video' };
    const toKind = to?.kind ?? 'chat';
    if (to && toKind !== m.kind && had.length) {
      const first = callName(m.name);
      const doing = { image: 'draw', video: 'make clips' }[toKind] ?? 'chat';
      const ok = await askHere(roleAsk, `${to.name} is a ${word[toKind] ?? 'chat'} role: ${first}'s ${word[m.kind] ?? 'chat'} ${had.length > 1 ? 'models' : 'model'} (${had.join(', ')}) cannot ${doing}, so ${had.length > 1 ? 'they come' : 'it comes'} off ${first}. You then give ${first} a ${word[toKind] ?? 'chat'} model under Models.`, `Make ${first} ${/^[aeiou]/i.test(to.name) ? 'an' : 'a'} ${to.name}`, `Keep ${first} as ${role?.name ?? m.role}`, false);
      if (!ok) {
        roleSel.value = m.role;
        return;
      }
    }
    await teamAct({ action: 'change', id: m.id, role: v });
  });
  // Name and role on one line: the name with Rename, then the Role list (they wrap when narrow). No Level (2.0.75): it
  // follows the size of the model they use.
  // A div, not a <label>: a click on an option was passed on to the label's button, which opened the list again after
  // it closed. The button names itself ("Role: …").
  const rolePick = el('div', { class: 'field' }, el('span', { text: 'Role', 'aria-hidden': 'true' }), roleSel);
  rolePick.title = role?.hint ?? '';
  // One page (2.0.65; it was three tabs), in the order it is used: who they are, the PC and software they work on (the
  // speed folded under one line), how they write, what they remember; then the tokens, folded, beside Fire. The Look is
  // a pop-up from the pencil on their picture (lookPopup).
  const sub = (title, ...kids) => el('div', { class: 'profile-sub' }, el('h4', { text: title }), ...kids);
  const speed = typeof m.speed === 'number' ? m.speed : m.speed?.expect ?? m.speed?.record?.write;
  // Their models are drawn inside the tile of the PC they work on; on a PC that is not in the list (no longer linked)
  // they keep a part of their own under the tiles.
  const models = modelOptions(m);
  const pcs = workPart(m, models);
  const body = [
    section('Who', el('div', { class: 'profile-line' }, renameForm(m), rolePick),
      // The role's default text, Preview and their own text (public/roles.js): what their model is given for the role.
      app.roleChoice?.({ key: m.id, role, on: m.roleDefault !== false, text: m.roleText ?? '', save: next => teamAct({ action: 'change', id: m.id, ...next }) }) ?? null,
      toneLine(m), filesLine(m), mcpLine(m), roleAsk),
    section('Works on',
      pcs,
      stickLine(m),
      models.parentNode ? null : sub('Models', models),
      // How fast their model answers: one line, opened for the figures, the chart, Test speed and Find the fastest setup.
      image ? null : el('details', { class: 'sub profile-speed-fold' },
        el('summary', { text: `Speed: ${speed ? app.speedWords(speed, true) : 'not measured yet'}` }),
        el('div', { class: 'profile-speed' }, app.speedBox(`staff:${m.id}`, m.speed, () => api('/api/staff').then(d => { team.data = d; }).catch(() => undefined), { split: true }),
          m.model ? el('div', { class: 'team-actions' }, app.finderButton(m.model, { name: m.name, who: `staff:${m.id}` })) : null))),
    SHOW_AUDITION && !video ? section('Audition', el('p', { class: 'hint', text: image ? 'Draws three set pictures on the connected picture model for you to judge.' : own ? `Asks ${callName(m.name)}'s own model three set jobs for this role and marks the answers.` : 'Asks the connected model three set jobs for this role and marks the answers.' }), el('div', { class: 'team-actions' }, audition),
      run?.error ? el('p', { class: 'fault', text: run.error }) : run?.result ? auditionView(run.result) : null) : null,
  ];
  // Left out parts are skipped (replaceChildren would write a null as the word "null").
  const memory = el('div', { class: 'profile-memory' });
  // The keyboard goes back to the control it was on (a list, a switch, the role picker, the name box), found again by
  // its data-key, else by its name.
  const editBody = $('#staff-edit-body');
  const had = /** @type {HTMLElement | null} */ (editBody.contains(document.activeElement) ? document.activeElement : null);
  editBody.replaceChildren(...body.filter(Boolean), memory, footer(m));
  if (had && !had.isConnected) staffEditRefocus(editBody, had);
  // The hire's notebook, after How they write (it loads after the rest is drawn). A Default hire reads no notebooks:
  // the lines stay here for when they are given a role.
  const nbHint = `Set a line that you want this staff to remember.${m.role === 'default' ? ` (Read once ${m.name} has a role: the Default role reads no memory.)` : ''}`;
  app.notebookList?.(`staff:${m.id}`, 'Memory', nbHint).then(nb => {
    if (dlg.open && editId === m.id && memory.isConnected) memory.replaceChildren(nb);
  });
}

/**
 * The foot of their page: Save (every change here is kept as it is made, so Save says so; a new name typed in the name
 * box and not sent yet is sent first), then a line, then Fire on the left and the tokens their answers used, folded
 * (rarely needed), beside it.
 */
function footer(m) {
  const usage = notChat(m) ? null : usageSection(m, (_t, ...kids) => el('div', {}, ...kids));
  const said = el('span', { class: 'hint ok', role: 'status' });
  const save = el('button', { class: 'btn primary', type: 'button', text: 'Save', onclick: async () => {
    const sending = /** @type {any} */ ($('#staff-edit-body .profile-rename'))?.sendTyped?.();
    if (sending) {
      save.disabled = true;
      said.textContent = 'Saving the name…';
      await sending;
      save.disabled = false;
    }
    // The page is drawn again after a rename: the line is said in the foot on screen now. A refused name says why above.
    const line = $('#staff-edit-body .profile-save [role=status]') ?? said;
    line.textContent = sending && !$('#team-fault').hidden ? '' : '✓ Saved. Changes here are kept as you make them.';
  } });
  return el('div', { class: 'profile-end' },
    el('div', { class: 'profile-save' }, save, said),
    el('div', { class: 'profile-foot' },
      fireSection(m),
      usage ? el('details', { class: 'sub profile-tokens' }, el('summary', { text: tokensSummary(m) }), usage) : el('span')));
}
/** "Tokens used: 1,326" (or "none yet"): the folded line at the foot. */
function tokensSummary(m) {
  const t = m.usage?.tally;
  const total = t ? t.in + t.cached + t.out : 0;
  return `Tokens used: ${total ? (total >= 1e6 ? `${(total / 1e6).toLocaleString('en-GB', { maximumFractionDigits: 2 })} M` : total.toLocaleString('en-GB')) : 'none yet'}`;
}
