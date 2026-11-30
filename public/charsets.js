// The artist's two kinds of work in the Images window: [Pictures] (drawing as before) and [Character sets]: the
// chat's project's characters and locations (src/cards.ts, src/server/cards.ts). A card is a name, words that describe
// it, words to leave out, and its pictures, the best ones ticked as references. Writing @Name in What to draw (or in a
// clip or a shot of a chat in the project) adds its words; the chips under What to draw put @Name in for you.
// Make a sheet queues the card's views with one seed (the queue draws them into the gallery and the project), and Add
// puts a gallery picture into the card's folder.
// Uses app.js's helpers ($, el, api, app) and chats.js's chatUi.
'use strict';
{
  // top: the chat's project is kept at the top of the workspace (no folder for cards); recent: the Add rows (addRows).
  const ui = { tab: 'blog', project: '', top: false, cards: [], open: null, fresh: false, recent: [] };
  const fileUrl = rel => `/api/files/picture?path=${encodeURIComponent(rel)}`;
  const galleryUrl = rel => `/api/images/file/${rel.split('/').map(encodeURIComponent).join('/')}`;
  const projectOf = () => chatUi.list?.find(c => c.id === app.chatId)?.project ?? '';
  const projectName = id => chatUi.projects?.find(p => p.id === id)?.name ?? 'this project';

  function say(text, bad = false) {
    const s = $('#cs-said');
    s.textContent = text ?? '';
    s.hidden = !text;
    s.classList.toggle('fault', !!bad);
  }

  function setTab(tab) {
    ui.tab = tab;
    for (const b of document.querySelectorAll('#img-kinds [role=tab]')) {
      const on = b.dataset.kind === tab;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    $('#img-form').hidden = tab !== 'blog';
    $('#cs-panel').hidden = tab !== 'sets';
    if (tab === 'sets') void load();
  }

  async function load() {
    const was = ui.project;
    ui.project = projectOf();
    ui.top = false;
    if (!ui.project) {
      ui.cards = [];
      draw();
      // The chips too: a chat in no project kept the last project's under "Use tags from this project?".
      drawChips();
      return;
    }
    // F6: a line while the cards are read (the tab was an empty box), when there is nothing of this project shown yet.
    if (was !== ui.project || !ui.cards.length) {
      $('#cs-head').replaceChildren(el('p', { class: 'hint', text: 'Reading the characters and locations…' }));
      $('#cs-list').replaceChildren();
    }
    try {
      const r = await api(`/api/cards?project=${encodeURIComponent(ui.project)}`);
      ui.cards = r.cards;
      say('');
    } catch (e) {
      ui.cards = [];
      // 409: the project is kept at the top of the workspace, with no folder for cards: the head offers a new project.
      ui.top = e.status === 409;
      say(ui.top ? '' : e.message, true);
    }
    if (ui.open && !ui.fresh) ui.open = ui.cards.find(c => c.kind === ui.open.kind && c.name === ui.open.name) ?? null;
    draw();
    drawChips();
  }

  let chipsOpen = false;
  let chipsFor = '';
  /** The cards as chips under What to draw: a press puts @Name in the prompt. */
  function drawChips() {
    const box = $('#img-cards');
    if (!box) return;
    box.hidden = !ui.cards.length;
    // Folded shut until asked for: a project's whole cast above the prompt was in the way when none of it was wanted.
    // Opened, it stays open while the chat stays in that project.
    if (chipsFor !== ui.project) { chipsFor = ui.project; chipsOpen = false; }
    const fold = el('details', { class: 'img-cards-fold' }, el('summary', { text: `Use tags from this project? (${ui.cards.length})`, title: 'The characters and locations kept in this project: press one to put its @Name in What to draw' }));
    fold.open = chipsOpen;
    fold.addEventListener('toggle', () => { chipsOpen = fold.open; });
    const list = el('div', { class: 'img-cards-list' });
    fold.append(list);
    box.replaceChildren(...(ui.cards.length ? [fold] : []));
    list.replaceChildren(...(ui.cards.length ? [el('span', { class: 'img-seg-name', text: 'Characters and locations:' }), ...ui.cards.map(c => el('button', { class: 'btn quiet cs-chip', type: 'button', text: `@${c.name}`, title: `${c.kind === 'character' ? 'Character' : 'Location'}: ${c.words || c.name}\nPress to put @${c.name} in What to draw`, onclick: () => {
      const p = $('#img-prompt');
      p.value = `${p.value.trim()}${p.value.trim() ? ' ' : ''}@${c.name} `;
      p.focus();
    } }))] : []));
  }
  app.drawCardChips = () => void (ui.project === projectOf() ? drawChips() : load());

  function list() {
    const kinds = [['character', 'Characters'], ['location', 'Locations']];
    return kinds.map(([kind, title]) => {
      const mine = ui.cards.filter(c => c.kind === kind);
      return el('section', { class: 'cs-kind', 'aria-label': title },
        el('div', { class: 'cs-kind-head' }, el('h4', { text: title }),
          el('button', { class: 'btn quiet', type: 'button', text: kind === 'character' ? '+ Character' : '+ Location', onclick: () => edit({ kind, name: '', words: '', avoid: '', refs: [], pictures: [] }, true) }),
          kind === 'character' ? el('button', { class: 'btn quiet', type: 'button', text: '+ Cast list', title: 'Add many characters at once: one a line, Name: what they look like', onclick: () => { ui.castOpen = !ui.castOpen; draw(); } }) : null,
          kind === 'character' && mine.length ? el('button', { class: 'btn quiet', type: 'button', text: 'Sheets for all', title: 'Makes a sheet for every character with no pictures yet, in the style and quality picked', onclick: sheetsForAll }) : null),
        kind === 'character' ? el('div', { id: 'cs-all-ask', hidden: true }) : null,
        kind === 'character' && ui.castOpen ? el('div', { class: 'cs-castform' },
          el('label', { class: 'field' }, el('span', { text: 'One character a line: Name: what they look like' }),
            el('textarea', { id: 'cs-cast', rows: '6', maxlength: '20000', placeholder: 'Lin Mei: woman in her 30s, short black hair, green coat\nNok: teenage boy, store uniform, red cap' })),
          el('div', { class: 'cs-acts' },
            el('button', { class: 'btn primary', type: 'button', text: 'Add them', onclick: addCast }),
            el('button', { class: 'btn quiet', type: 'button', text: 'Close', onclick: () => { ui.castOpen = false; draw(); } }))) : null,
        mine.length ? el('div', { class: 'cs-cards' }, ...mine.map(c => el('button', { class: `cs-card${ui.open?.name === c.name && ui.open?.kind === c.kind ? ' on' : ''}`, type: 'button', title: c.words || c.name, onclick: () => edit(c) },
          c.refs[0] ? el('img', { src: fileUrl(`${c.folder}/${c.refs[0]}`), alt: '' }) : el('span', { class: 'cs-noimg', 'aria-hidden': 'true', text: c.name.slice(0, 1) }),
          el('span', { class: 'cs-card-name', text: c.name }),
          el('span', { class: 'cs-card-n', text: `${c.pictures.length} picture${c.pictures.length === 1 ? '' : 's'}` }))))
          : el('p', { class: 'hint', text: kind === 'character' ? 'No characters yet: a person, an animal or a mascot drawn the same in every picture and shot.' : 'No locations yet: a place drawn the same in every picture and shot.' }));
    });
  }

  function edit(c, fresh = false) {
    ui.open = c;
    ui.fresh = fresh;
    draw();
    void loadRecent();
  }

  /**
   * The Add rows: this chat's newest pictures, then the newest of the rest (older pictures kept with no chat, and other
   * chats'), so a picture from before this chat can always be added too. A row with nothing in it is left out.
   */
  function addRows(mine, all, every = true) {
    const ids = new Set(mine.map(p => p.id));
    const rest = all.filter(p => !ids.has(p.id));
    return [
      mine.length ? { title: 'Add from this chat\'s newest pictures:', pictures: mine } : null,
      rest.length ? { title: every ? (mine.length ? 'Or from older pictures and other chats:' : 'Add from the newest pictures of every chat:') : (mine.length ? 'Or from this project\'s other chats:' : 'Add from this project\'s newest pictures:'), pictures: rest } : null,
    ].filter(Boolean);
  }

  /** A picture drawn in a chat of this project, or saved to it (F7: the foxes of another project came in too). */
  function inProject(p) {
    const chats = new Set((chatUi.list ?? []).filter(c => c.project === ui.project).map(c => c.id));
    return (!!p.chat && chats.has(p.chat)) || (p.savedTo ?? []).some(s => s.project === ui.project);
  }

  async function loadRecent() {
    const newest = (chat, limit = 12) => api(`/api/images/gallery?shelf=all&offset=0&limit=${limit}${chat ? `&chat=${encodeURIComponent(chat)}` : ''}`).then(g => g.pictures ?? []);
    try {
      // Every chat's: read deeper when only this project's are wanted, so its 12 newest are found among the rest.
      const [mine, every] = await Promise.all([app.chatId ? newest(app.chatId) : [], newest('', ui.allProjects ? 12 : 200)]);
      const all = ui.allProjects ? every : every.filter(inProject).slice(0, 12);
      ui.recent = addRows(mine, all, !!ui.allProjects);
    } catch {
      ui.recent = [];
    }
    if (ui.open) drawEditor();
  }

  async function save() {
    const c = ui.open;
    const card = { kind: c.kind, name: $('#cs-name').value.trim(), words: $('#cs-words').value, avoid: $('#cs-avoid').value, refs: [...document.querySelectorAll('#cs-pics input:checked')].map(x => x.value) };
    try {
      const r = await api('/api/cards/save', { project: ui.project, card, ...(ui.fresh ? {} : { was: c.name }) });
      ui.cards = r.cards;
      ui.open = r.cards.find(x => x.kind === c.kind && x.name === r.saved) ?? null;
      ui.fresh = false;
      say(`${r.saved} is saved in ${projectName(ui.project)}. Write @${r.saved} in What to draw, a clip or a shot to use it.`);
    } catch (e) {
      say(e.message, true);
    }
    draw();
    drawChips();
  }

  async function addPicture(p) {
    try {
      const r = await api('/api/cards/picture', { project: ui.project, kind: ui.open.kind, name: ui.open.name, picture: p.id });
      ui.cards = r.cards;
      ui.open = r.cards.find(x => x.kind === ui.open.kind && x.name === ui.open.name) ?? null;
      say('Added. Tick the best views as references.');
    } catch (e) {
      say(e.message, true);
    }
    draw();
  }

  /**
   * One card's sheet as queue lines, all with one seed: the views of src/cards.ts SHEET_VIEWS, each in its own shape
   * (sheetSize: portrait full body, square close-up, wide plates), drawn as `as` in style `mode` at `quality`.
   */
  function sheetItems(c, words, avoid, { seed, as, mode, quality }) {
    const views = c.kind === 'character' ? ['full body, front view', 'full body, three-quarter view', 'full body, side view', 'full body, back view', 'head and shoulders close-up, front view'] : ['wide shot', 'middle shot', 'close detail shot'];
    const w = String(words ?? '').trim().replace(/[.\s]+$/, '');
    const base = `${c.name}${w ? `, ${w}` : ''}`;
    const size = v => (v.startsWith('full body') ? { width: 512, height: 768 } : v.includes('close-up') ? { width: 640, height: 640 } : { width: 768, height: 512 });
    return views.map(v => ({ kind: 'picture', ...size(v), prompt: c.kind === 'character' ? `Character sheet of ${base}, ${v}, plain light grey background, even studio light, no other people` : `${base}, ${v}, no people`, negative: String(avoid ?? '').trim() || undefined, seed, mode, style: mode, quality, project: ui.project, card: { kind: c.kind, name: c.name }, ...(app.chatId ? { chat: app.chatId } : {}), ...(as ? { as } : {}) }));
  }
  /** The artist, style and quality picked (the editor's, else the last ones used). */
  const sheetChoice = () => ({ as: $('#draw-as')?.value || undefined, mode: $('#cs-style')?.value || ui.style || 'auto', quality: $('#cs-quality')?.value || ui.quality || 'mid' });

  async function sheet() {
    const c = ui.open;
    const seed = Math.floor(Math.random() * 2 ** 31);
    const items = sheetItems(c, $('#cs-words').value, $('#cs-avoid').value, { seed, ...sheetChoice() });
    try {
      await api('/api/queue/add', { items });
      say(`${items.length} views of ${c.name} are in the queue, all with seed ${seed}. Each one goes into ${c.name}'s pictures here as it is drawn: tick the best as references. Home shows how far they are.`);
      watchSheet(c);
    } catch (e) {
      say(e.message, true);
    }
  }

  /** G4: a sheet for every character with no pictures yet, each with its own seed, asked first. */
  async function sheetsForAll() {
    const todo = ui.cards.filter(c => c.kind === 'character' && !c.pictures.length);
    if (!todo.length) return say('Every character has pictures already. Open one and press Make a sheet to draw it again.');
    const ch = sheetChoice();
    const style = sheetStyles().find(([v]) => v === ch.mode)?.[1] ?? ch.mode;
    const q = ch.quality === 'draft' ? 'Draft' : ch.quality === 'high' ? 'High' : 'Mid';
    if (!(await askHere($('#cs-all-ask'), `Make a sheet for ${todo.length} character${todo.length === 1 ? '' : 's'} with no pictures (${todo.map(c => c.name).join(', ')})? That is ${todo.length * 5} pictures, ${style} style, ${q}.`, 'Make the sheets', 'Not now'))) return;
    const items = todo.flatMap(c => sheetItems(c, c.words, c.avoid, { seed: Math.floor(Math.random() * 2 ** 31), ...ch }));
    try {
      await api('/api/queue/add', { items });
      say(`${items.length} views for ${todo.length} character${todo.length === 1 ? '' : 's'} are in the queue. The Production board shows the line and when each is done.`);
    } catch (e) {
      say(e.message, true);
    }
  }

  /**
   * G3: a cast from a list, one character a line: "Name: what they look like" (or "Name - ..."). A name already kept is
   * left as it is; the rest are saved one by one, and what was made is said.
   */
  function parseCast(text) {
    return String(text ?? '').split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
      const m = /^([^:]{1,40}?)\s*(?::|\s[-\u2013\u2014]\s)\s*(.*)$/.exec(l);
      return m ? { name: m[1].trim(), words: m[2].trim().slice(0, 600) } : { name: l.slice(0, 40).trim(), words: '' };
    });
  }
  app.parseCast = parseCast;
  async function addCast() {
    const list = parseCast($('#cs-cast').value);
    if (!list.length) return say('Write one character a line: Name: what they look like.', true);
    const have = new Set(ui.cards.filter(c => c.kind === 'character').map(c => c.name.toLowerCase()));
    const made = [];
    const skipped = [];
    for (const x of list) {
      if (have.has(x.name.toLowerCase())) {
        skipped.push(x.name);
        continue;
      }
      try {
        const r = await api('/api/cards/save', { project: ui.project, card: { kind: 'character', name: x.name, words: x.words, avoid: '', refs: [] } });
        ui.cards = r.cards;
        have.add(x.name.toLowerCase());
        made.push(r.saved);
      } catch (e) {
        skipped.push(`${x.name} (${e.message})`);
      }
    }
    ui.castOpen = false;
    draw();
    drawChips();
    say(`${made.length ? `Added ${made.join(', ')}.` : 'Nobody added.'}${skipped.length ? ` Left as they were: ${skipped.join(', ')}.` : ''}${made.length ? ' Press Sheets for all to draw them.' : ''}`, !made.length);
  }

  // While a sheet is drawn: its views drawn so far, and the card's pictures, every 10 s until none is left to draw.
  let watching = 0;
  function watchSheet(c) {
    clearInterval(watching);
    const since = new Date(Date.now() - 60000).toISOString();
    watching = setInterval(async () => {
      const q = await api('/api/queue').catch(() => null);
      const mine = (q?.items ?? []).filter(i => i.project === ui.project && i.card?.kind === c.kind && i.card?.name === c.name && i.added >= since);
      const left = mine.filter(i => i.state === 'waiting' || i.state === 'running');
      const run = left.find(i => i.state === 'running');
      if (ui.tab === 'sets' && ui.project) {
        // load() clears the line, so it goes first.
        await load();
        say(left.length ? `${c.name}: ${mine.length - left.length} of ${mine.length} views drawn${run ? `, one drawing on ${run.pc || 'its PC'}${run.steps ? ` (step ${run.step ?? 0} of ${run.steps})` : ''}` : ''}.` : `${c.name}'s views are drawn. Tick the best as references.`);
      }
      if (!left.length) clearInterval(watching);
    }, 10000);
  }

  async function remove() {
    const c = ui.open;
    if (!(await askHere($('#cs-ask'), `Stop keeping ${c.name} as a ${c.kind}? Its pictures stay in its folder, and @${c.name} no longer adds its words.`, 'Stop keeping it', 'Keep it'))) return;
    try {
      const r = await api('/api/cards/remove', { project: ui.project, kind: c.kind, name: c.name });
      ui.cards = r.cards;
      ui.open = null;
      say(r.said);
    } catch (e) {
      say(e.message, true);
    }
    draw();
    drawChips();
  }

  /** The Sheet style list: every style (stylepick.js), or the four it always had before the styles are read. */
  const sheetStyles = () => stylePick.now()?.styles?.map(s => [s.value, s.name]) ?? [['auto', 'Auto'], ['blog', 'Photo'], ['cartoon', 'Cartoon'], ['icon', 'Flat']];
  /** The style tile picked shown pressed, without drawing the editor again (words typed and not saved stay). */
  function pressStyle() {
    const v = $('#cs-style')?.value ?? 'auto';
    for (const b of document.querySelectorAll('#cs-style-tiles .style-tile')) b.setAttribute('aria-pressed', String(stylePick.now()?.styles?.find(s => s.id === b.dataset.style)?.value === v));
  }

  function drawEditor() {
    const box = $('#cs-editor');
    const c = ui.open;
    box.hidden = !c;
    if (!c) return box.replaceChildren();
    const kindWord = c.kind === 'character' ? 'character' : 'location';
    const picks = c.pictures.map(path => {
      const file = path.split('/').pop();
      return el('label', { class: 'cs-pic', title: `${file}\nTick to give it to a reference-picture model as ${c.name}` },
        el('img', { src: fileUrl(path), alt: file, loading: 'lazy' }),
        el('span', {}, el('input', { type: 'checkbox', value: file, checked: c.refs.includes(file) }), ' Reference'));
    });
    // Parts left out are null: replaceChildren would write them as the word "null".
    box.replaceChildren(...[
      el('h4', { text: ui.fresh ? `New ${kindWord}` : c.name }),
      el('label', { class: 'field' }, el('span', { text: 'Name (used as @Name)' }), el('input', { id: 'cs-name', type: 'text', maxlength: '40', value: c.name, placeholder: c.kind === 'character' ? 'e.g. Ember' : 'e.g. Pine forest' })),
      el('label', { class: 'field' }, el('span', { text: c.kind === 'character' ? 'What they look like, always the same words' : 'What it looks like, always the same words' }),
        el('textarea', { id: 'cs-words', rows: '3', maxlength: '600', placeholder: c.kind === 'character' ? 'e.g. a young red fox, bright orange coat, white chest, black legs, amber eyes, slim build' : 'e.g. tall pines in deep snow, soft morning light, light mist, no path' }, c.words)),
      el('label', { class: 'field' }, el('span', { text: 'Leave out' }), el('input', { id: 'cs-avoid', type: 'text', maxlength: '300', value: c.avoid, placeholder: 'e.g. extra legs, collar' })),
      ui.fresh ? null : el('div', { class: 'cs-pics-head' }, el('strong', { text: 'Pictures' }), el('span', { class: 'hint', text: `Tick up to 4 best views as references. Kept in ${c.folder}` })),
      ui.fresh ? null : (picks.length ? el('div', { class: 'cs-pics', id: 'cs-pics' }, ...picks) : el('p', { class: 'hint', id: 'cs-pics', text: 'No pictures yet: press Make a sheet, and its views come in here as they are drawn.' })),
      ui.fresh ? null : el('div', { class: 'cs-sheet-opts' },
        el('label', {}, el('span', { text: 'Sheet style ' }), el('select', { id: 'cs-style', title: 'How every view of the sheet is drawn: Photo for a film, Cartoon for an illustrated story', onchange: e => { ui.style = e.target.value; pressStyle(); } }, ...sheetStyles().map(([v, t]) => el('option', { value: v, text: t, ...(v === (ui.style ?? 'auto') ? { selected: true } : {}) })))),
        el('label', {}, el('span', { text: ' Quality ' }), el('select', { id: 'cs-quality', title: 'Draft is quick and small; High is the largest this artist draws well', onchange: e => { ui.quality = e.target.value; } }, ...[['draft', 'Draft'], ['mid', 'Mid'], ['high', 'High']].map(([v, t]) => el('option', { value: v, text: t, ...(v === (ui.quality ?? 'mid') ? { selected: true } : {}) }))))),
      // The styles with no sample yet, said once above the tiles (stylepick.js), not under each one.
      ui.fresh || !stylePick.now() || !stylePick.missing(artistModel().model, artistModel().modelName) ? null : el('p', { class: 'hint style-none', text: stylePick.missing(artistModel().model, artistModel().modelName) }),
      ui.fresh || !stylePick.now() ? null : el('div', { class: 'style-tiles cs-style-tiles', id: 'cs-style-tiles', role: 'group', 'aria-label': 'Sheet style' }, ...stylePick.tiles({ ...artistModel(), value: ui.style ?? 'auto', pick: s => {
        ui.style = s.value;
        $('#cs-style').value = s.value;
        pressStyle();
      } })),
      ui.fresh ? null : el('label', { class: 'cs-every', title: 'Off: only pictures drawn in this project\'s chats or saved to it. On: the newest of every project too.' },
        el('input', { type: 'checkbox', checked: !!ui.allProjects, onchange: e => { ui.allProjects = e.target.checked; void loadRecent(); } }), ' Show pictures from every project'),
      ...(ui.fresh ? [] : ui.recent.map(row => el('div', { class: 'cs-recent' }, el('span', { class: 'hint', text: row.title }),
        el('div', { class: 'cs-recent-row' }, ...row.pictures.map(p => el('button', { class: 'cs-recent-pic', type: 'button', title: `${p.prompt}\nPress to add it to ${c.name}`, onclick: () => addPicture(p) }, el('img', { src: galleryUrl(p.output), alt: p.altText ?? p.prompt, loading: 'lazy' }))))))),
      el('div', { class: 'cs-acts' },
        el('button', { class: 'btn primary', type: 'button', text: 'Save', onclick: save }),
        ui.fresh ? null : el('button', { class: 'btn', type: 'button', text: 'Make a sheet', title: c.kind === 'character' ? 'Queues 5 views (front, three-quarter, side, back, close-up) with one seed, on a plain background' : 'Queues 3 plates (wide, middle, close) with one seed', onclick: sheet }),
        ui.fresh ? null : el('button', { class: 'btn quiet', type: 'button', text: 'Stop keeping it', onclick: remove }),
        el('button', { class: 'btn quiet', type: 'button', text: 'Close', onclick: () => { ui.open = null; ui.fresh = false; draw(); } })),
      el('div', { id: 'cs-ask', hidden: true })].filter(Boolean));
  }

  /** The words above "Make a project for these characters": a chat in no project, or in one kept at the top of the workspace. */
  function noFolderWords(top, name) {
    return top
      ? `${name} is kept at the top of the workspace, so it has no folder of its own for characters and locations. Make a project for these characters: it gets its own folder, and this chat moves into it.`
      : 'Characters and locations are kept in a project, and this chat is in none. Make a project for these characters, or put this chat in one you have.';
  }

  /** A new project with its own folder, and this chat put in it (chats.js putInProject, as New project does). */
  async function makeProject() {
    const name = $('#cs-pname').value.trim();
    const chat = chatUi.open;
    if (!name) return say('Give the project a name first.', true);
    if (!chat) return say('Open the artist\'s chat first.', true);
    try {
      const made = await api('/api/projects/create', { name, fromChat: true });
      await app.loadChats?.();
      // putInProject (chats.js) draws the lists again and loads Character sets for the new project.
      await putInProject(chat, made.id);
      // Loaded here too, so the line below is said after the load (which clears the line) and stays.
      await load();
      if (projectOf() === made.id) say(`${name} is made, and this chat is in it. Press + Character to make the first one.`);
    } catch (e) {
      say(e.message, true);
    }
  }

  /** The Project choice in the panel on the right, opened (the panel unfolded and its Project tab shown). */
  function openProjectChoice() {
    const fold = $('#subjects-fold');
    if (fold && !fold.open) fold.open = true;
    $('#tab-project')?.click();
    // The tab's own list goes through the head's list (projecttab.js); it gets the keyboard when it is there.
    setTimeout(() => ($('#panel-project select') ?? $('#tab-project'))?.focus(), 0);
  }

  function draw() {
    const head = $('#cs-head');
    if (!ui.project || ui.top) {
      const can = !!chatUi.open && chatUi.open.here !== false;
      const name = ui.project ? projectName(ui.project) : 'This project';
      head.replaceChildren(...[
        el('p', { class: 'hint', text: noFolderWords(ui.top, name) }),
        can ? el('form', { class: 'cs-make', onsubmit: e => { e.preventDefault(); void makeProject(); } },
          el('label', { class: 'field' }, el('span', { text: 'Project name' }), el('input', { id: 'cs-pname', type: 'text', maxlength: '80', autocomplete: 'off', placeholder: 'e.g. Fox and the forest', value: $('#cs-pname')?.value ?? '' })),
          el('div', { class: 'cs-acts' },
            el('button', { class: 'btn primary', type: 'submit', text: 'Make a project for these characters' }),
            ui.top ? null : el('button', { class: 'btn quiet', type: 'button', text: 'Pick a project you have', title: 'Opens the Project tab in the panel on the right', onclick: openProjectChoice }))) : null,
      ].filter(Boolean));
      $('#cs-list').replaceChildren();
      $('#cs-editor').hidden = true;
      return;
    }
    head.replaceChildren(el('p', { class: 'hint', text: `In ${projectName(ui.project)}. Write @Name in What to draw, a clip or a shot, and its words are added each time.` }));
    $('#cs-list').replaceChildren(...list());
    drawEditor();
  }

  for (const b of document.querySelectorAll('#img-kinds [role=tab]')) b.addEventListener('click', () => setTab(b.dataset.kind));
  app.charSets = { load, setTab };
}
