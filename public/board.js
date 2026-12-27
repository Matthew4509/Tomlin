// @ts-check
// The Production board (index.html #board-dlg, src/server/board.ts): one project's cast (each card, its pictures and
// the model they came from, marked when it differs from the rest of the cast), the PCs drawing for it (each by its own
// name, its card, Busy or Free as it really is, the time a picture takes there, measured) and its line of waiting
// pictures by character, with a Move to… on each and when each PC should be done. Share out shows its moves first,
// then makes them. Read again every 10 s while open. Opened from the project page and the Project tab.
// Uses app.js's helpers ($, el, api, app, store).
'use strict';

/**
 * The board's menu bar (Board, Queue, View) by keyboard, as a menu bar works: Left and Right go along the bar (round the
 * ends; with a menu open the next one opens), Down (or Enter) on a heading opens its menu at the first item, Up and Down
 * go through the items, and Escape closes the open menu with the focus back on its heading (not the whole board). The
 * bar is one stop for Tab: the heading last reached. True when the key was taken.
 * @param {Element} bar
 * @param {KeyboardEvent} e
 */
function boardMenuKey(bar, e) {
  const heads = /** @type {HTMLElement[]} */ ([...bar.querySelectorAll('.board-mi > summary')]);
  const at = /** @type {Element} */ (e.target);
  const mi = /** @type {HTMLDetailsElement | null} */ (at.closest?.('.board-mi'));
  if (!mi || e.altKey || e.ctrlKey || e.metaKey) return false;
  const head = /** @type {HTMLElement} */ (mi.querySelector('summary'));
  const items = /** @type {HTMLElement[]} */ ([...mi.querySelectorAll('.board-drop [role="menuitem"], .board-drop input')]);
  const i = heads.indexOf(head);
  const go = (to, open) => {
    const next = heads[(to + heads.length) % heads.length];
    const was = mi.open;
    mi.open = false;
    const d = /** @type {HTMLDetailsElement} */ (next.parentElement);
    if (open || was) d.open = true;
    for (const h of heads) h.tabIndex = h === next ? 0 : -1;
    (d.open ? /** @type {HTMLElement | null} */ (d.querySelector('.board-drop [role="menuitem"], .board-drop input')) ?? next : next).focus();
  };
  if (e.key === 'Escape') {
    if (!mi.open) return false;
    mi.open = false;
    head.focus();
  } else if (e.key === 'ArrowRight') go(i + 1, false);
  else if (e.key === 'ArrowLeft') go(i - 1, false);
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (at === head) {
      if (e.key === 'ArrowUp') return false;
      mi.open = true;
      items[0]?.focus();
    } else {
      const n = items.indexOf(/** @type {HTMLElement} */ (at));
      items[(n + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
    }
  } else return false;
  e.preventDefault();
  e.stopPropagation();
  return true;
}

{
  const dlg = $('#board-dlg');
  /** `data` is the /api/board answer and `plan` the last share plan (server shapes). */
  const ui = { id: '', data: /** @type {any} */ (null), timer: 0, plan: /** @type {any} */ (null) };

  const gb = n => (n ? gbText(n) : '');
  const span = s => (s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${Math.round((s / 3600) * 10) / 10} h`);
  const clock = s => new Date(Date.now() + s * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const ends = s => (s > 0 ? `${clock(s)} (in ${span(s)})` : 'now');
  const pic = path => `/api/files/picture?path=${encodeURIComponent(path)}`;

  function say(text) {
    const s = $('#board-said');
    s.textContent = text ?? '';
    s.hidden = !text;
  }

  function castPart(d) {
    const show = $('#board-places').checked ? d.cast : d.cast.filter(c => c.kind === 'character');
    if (!show.length) return [el('p', { class: 'hint', text: 'No characters yet: add them in Character sets (Images window, in a chat of this project).' })];
    return [el('ul', { class: 'board-list' }, ...show.map(c => el('li', { class: `board-row${c.odd ? ' board-odd' : ''}`, title: c.words },
      c.thumb ? el('img', { class: 'board-thumb', src: pic(c.thumb), alt: '', loading: 'lazy' }) : el('span', { class: 'board-thumb cs-noimg', 'aria-hidden': 'true', text: c.name.slice(0, 1) }),
      el('span', { class: 'board-main' },
        el('strong', { text: c.name }),
        el('span', { class: 'hint', text: `${c.pictures} picture${c.pictures === 1 ? '' : 's'}${c.waiting ? `, ${c.waiting} to draw` : ''}` }),
        el('span', { class: 'hint', text: c.models.length ? c.models.join(' and ') : 'Not drawn yet' }),
        c.odd ? el('span', { class: 'board-warn', text: c.models.length > 1 ? 'Drawn with two models: the views may not match' : `Not the cast's model (${d.castModel}): may look like another film` }) : null))))];
  }

  function pcsPart(d) {
    const word = { busy: 'Busy', free: 'Free', off: 'Off', away: 'Its owner is using it' };
    return [el('ul', { class: 'board-list' }, ...d.pcs.map(p => el('li', { class: `board-row board-pc board-${p.state}` },
      el('span', { class: 'board-main' },
        el('span', { class: 'board-pc-head' }, el('strong', { text: p.name }), el('span', { class: 'board-state', text: word[p.state] ?? p.state })),
        el('span', { class: 'hint', text: [p.vram ? `${gb(p.vram)} graphics card` : 'No graphics card', p.ram ? `${gb(p.ram)} RAM` : ''].filter(Boolean).join(', ') }),
        el('span', { class: 'hint', text: p.artists.length ? p.artists.map(a => `${a.name} (${a.model})`).join(', ') : 'No artist draws here' }),
        p.running ? el('span', { class: 'hint', text: `Drawing ${p.running.card || p.running.title.slice(0, 40)}${p.running.project && p.running.project !== d.name ? ` for ${p.running.project}` : ''}${p.running.steps ? `, step ${p.running.step ?? 0} of ${p.running.steps}` : p.running.stage ? `, ${p.running.stage.toLowerCase()}` : ''}` }) : null,
        el('span', { class: 'hint', text: `${p.done} done, ${p.left} left here${p.seconds ? `, about ${span(p.seconds)} a picture` : ', no time measured yet'}` }),
        p.ends > 0 ? el('span', { class: 'hint', text: `Free at ${ends(p.ends)}` }) : null))))];
  }

  function linePart(d) {
    if (!d.line.length) return [el('p', { class: 'hint', text: 'Nothing waiting for this project. Make a sheet in Character sets, and its views line up here.' })];
    return [el('ul', { class: 'board-list' }, ...d.line.map(g => {
      const pick = el('select', { 'aria-label': `Move ${g.card.name} to`, 'data-key': `board-move:${g.card.name}:${g.as}`, title: g.running ? 'One view is drawing now: the rest follow it on the same artist, so they stay' : 'Give the pictures still waiting to another artist', disabled: g.running || !g.waiting },
        el('option', { value: '', text: 'Move to…' }),
        ...d.artists.filter(a => a.id !== g.as).map(a => el('option', { value: a.id, text: `${a.name}, ${a.model}, ${a.pc}` })));
      pick.addEventListener('change', () => pick.value && move(g, pick.value));
      return el('li', { class: 'board-row' },
        el('span', { class: 'board-main' },
          el('strong', { text: `${g.card.name} ${g.waiting + (g.running ? 1 : 0)}` }),
          el('span', { class: 'hint', text: `${g.artist}, ${g.model}, ${g.pc}${g.running ? ', drawing now' : ''}` }),
          el('span', { class: 'hint', text: `Done about ${ends(g.ends)}` })),
        pick);
    }))];
  }

  function draw() {
    const d = ui.data;
    if (!d) return;
    $('#board-title').textContent = `Production board: ${d.name}`;
    const drawn = d.cast.filter(c => c.kind === 'character' && c.pictures).length;
    $('#board-sub').textContent = `${d.cast.filter(c => c.kind === 'character').length} characters, ${drawn} with pictures${d.castModel ? `. Cast's model: ${d.castModel}` : ''}`;
    $('#board-cast').replaceChildren(...castPart(d));
    $('#board-pcs').replaceChildren(...pcsPart(d));
    // A "Move to…" list in use (open, or the keyboard on it) is not drawn over by the 10 s read: it closed, and focus went.
    // Otherwise focus comes back to the same list.
    const line = $('#board-line');
    const using = document.activeElement?.tagName === 'SELECT' && line.contains(document.activeElement);
    if (!using) keepPlace(line, () => line.replaceChildren(...linePart(d)));
    const last = d.pcs.filter(p => p.left).reduce((m, p) => Math.max(m, p.ends), 0);
    $('#board-ends').textContent = d.pcs.filter(p => p.left).map(p => `${p.name}: ${clock(p.ends)}`).join(' · ') + (last ? `. All done about ${clock(last)}.` : '');
    $('#board-pause-word').textContent = ui.paused ? 'Resume' : 'Pause';
  }

  async function load() {
    // The project this read is for: an answer that comes after the board was opened on another project is dropped.
    const id = ui.id;
    try {
      const data = await api(`/api/board?project=${encodeURIComponent(id)}`);
      const paused = (await api('/api/queue').catch(() => ({ paused: false }))).paused;
      if (ui.id !== id) return;
      ui.data = data;
      ui.paused = paused;
      say('');
      draw();
    } catch (e) {
      if (ui.id === id) say(e.message);
    }
  }

  async function move(g, to) {
    try {
      const r = await api('/api/board/move', { project: ui.id, card: g.card, from: g.as, to });
      ui.data = r;
      say(r.moved ? `${r.moved} picture${r.moved === 1 ? '' : 's'} of ${g.card.name} moved.` : `Nothing moved: ${g.card.name}'s pictures had started or were done.`);
      draw();
    } catch (e) {
      say(e.message);
    }
  }

  /** Share out: the moves first (nothing changed), then Move them makes them. */
  async function share(apply = false) {
    const box = $('#board-share');
    const oneModel = /** @type {HTMLInputElement | null} */ ($('#board-one'))?.checked ?? true;
    try {
      const r = await api('/api/board/share', { project: ui.id, oneModel, apply });
      ui.data = r;
      draw();
      if (apply) {
        box.hidden = true;
        say(r.moved ? `Shared out: ${r.moved} picture${r.moved === 1 ? '' : 's'} moved.` : 'Nothing moved: the pictures had started meanwhile.');
        return;
      }
      const name = id => r.artists.find(a => a.id === id);
      const one = el('label', { class: 'board-check', title: "Keeps every character on the model most of the cast is drawn with, so the film looks like one film. Untick to use any artist's model for characters not drawn yet." },
        el('input', { type: 'checkbox', id: 'board-one', ...(oneModel ? { checked: true } : {}), onchange: () => share(false) }), ' Keep one model for the cast');
      box.replaceChildren(
        el('strong', { text: 'Share out' }),
        r.moves.length
          ? el('ul', { class: 'board-moves' }, ...r.moves.map(m => el('li', { text: `${m.card.name}: ${m.count} picture${m.count === 1 ? '' : 's'} from ${name(m.from)?.name ?? 'the first artist'} (${name(m.from)?.pc ?? ''}) to ${name(m.to)?.name} (${name(m.to)?.pc}, ${name(m.to)?.model})` })))
          : el('p', { class: 'hint', text: 'Nothing to move: every waiting character is already where it ends soonest' + (oneModel ? ' on the cast\'s model.' : '.') }),
        one,
        el('div', { class: 'team-actions' },
          r.moves.length ? el('button', { class: 'btn primary', type: 'button', text: 'Move them', onclick: () => share(true) }) : null,
          el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => { box.hidden = true; } })));
      box.hidden = false;
    } catch (e) {
      say(e.message);
    }
  }

  async function pause() {
    try {
      const r = await api('/api/queue/pause', { paused: !ui.paused });
      ui.paused = r.paused;
      // Said after the read, which clears the line.
      await load();
      say(r.paused ? 'The queue is paused: what was drawing went back in line.' : 'The queue runs again.');
    } catch (e) {
      say(e.message);
    }
  }

  const acts = {
    refresh: load,
    share: () => share(false),
    pause,
    close: () => dlg.close(),
    project: () => { dlg.close(); app.openProjectPage?.(ui.id); },
  };
  dlg.addEventListener('click', e => {
    const b = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest('[data-act]'));
    if (!b) return;
    b.closest('details')?.removeAttribute('open');
    acts[b.dataset.act]?.();
  });
  // One menu open at a time; a click outside closes it.
  for (const d of /** @type {NodeListOf<HTMLDetailsElement>} */ (dlg.querySelectorAll('.board-mi'))) d.addEventListener('toggle', () => { if (d.open) for (const o of dlg.querySelectorAll('.board-mi')) if (o !== d) o.removeAttribute('open'); });
  dlg.addEventListener('pointerdown', e => { if (!/** @type {Element} */ (e.target).closest('.board-mi')) for (const o of dlg.querySelectorAll('.board-mi[open]')) o.removeAttribute('open'); });
  // The menu bar's keys; Escape with a menu open closes the menu, never the board (its cancel is refused then).
  const bar = /** @type {Element} */ (dlg.querySelector('.board-menu'));
  for (const [n, h] of [...bar.querySelectorAll('.board-mi > summary')].entries()) /** @type {HTMLElement} */ (h).tabIndex = n ? -1 : 0;
  dlg.addEventListener('keydown', e => void boardMenuKey(bar, e));
  dlg.addEventListener('cancel', e => {
    const open = /** @type {HTMLDetailsElement | null} */ (dlg.querySelector('.board-mi[open]'));
    if (!open) return;
    e.preventDefault();
    open.open = false;
    /** @type {HTMLElement} */ (open.querySelector('summary')).focus();
  });
  $('#board-places').checked = store('board-places') === '1';
  $('#board-places').addEventListener('change', e => { store('board-places', /** @type {HTMLInputElement} */ (e.target).checked ? '1' : '0'); draw(); });
  dlg.addEventListener('close', () => { clearInterval(ui.timer); ui.timer = 0; });

  /** Opens project `id`'s Production board. */
  app.openBoard = async id => {
    ui.id = id;
    ui.data = null;
    $('#board-share').hidden = true;
    say('');
    for (const s of ['#board-cast', '#board-pcs', '#board-line']) $(s).replaceChildren(el('p', { class: 'hint', text: 'Reading the board…' }));
    $('#board-ends').textContent = '';
    if (!dlg.open) dlg.showModal();
    clearInterval(ui.timer);
    ui.timer = setInterval(() => { if (dlg.open && $('#board-share').hidden) void load(); }, 10_000);
    await load();
  };
}
