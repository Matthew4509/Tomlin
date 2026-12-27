// @ts-check
// The Planner page (index.html #planner-page): a page of its own, reached from the left menu, that replaces the old
// "Advanced / job planner" window (project.js) and the Jobs window (jobs.js). Left: the projects, newest first, and New
// project. Right, for the project picked:
//   1. Header: its name, its folder, Open folder, the project page.
//   2. Proposed staff: one chip per seat (project manager, coder, writer, artist, final review) with its PC and model.
//   3. Stages: the plan's steps in five stage cards (public/lib/plannerstages.js), each item one line that opens to its
//      brief, with Edit, Remove and Add an item while it has not run.
//   4. Lanes: one row per PC with a hire in this plan, the steps in run order, each block's state.
//   5. Queue it at the foot (the queue plans a project with no plan, then runs the steps); while it runs, the same page
//      shows each step's state. A step that came back for the person (Review each step) waits here with Save and Throw away.
// Uses app.js's helpers ($, el, api, app, askHere) and lib/plannerstages.js.
// Everything here sits in one block: page scripts share one global scope, so no name of this file can clash.
'use strict';
{
  const page = $('#planner-page');
  const SEATS = [
    { key: 'pm', name: 'Project manager', none: false, hint: 'Plans the work into stages and items.' },
    { key: 'coder', name: 'Coder', none: true, hint: 'The code: page shells, the stylesheet, putting the articles and images in.' },
    { key: 'writer', name: 'Writer', none: true, hint: 'The articles and other text.' },
    { key: 'artist', name: 'Artist', none: false, hint: 'The pictures.' },
    { key: 'audit', name: 'Final review', none: true, hint: 'Reads the finished work and writes the report.' },
  ];
  const STATE_WORDS = { todo: 'To do', done: 'Done', skipped: 'Skipped', running: 'Running now', waiting: 'Waiting for you' };
  const ROLE_CHOICES = [['coder', 'Coder'], ['writer', 'Writer'], ['artist', 'Artist (picture)'], ['designer', 'Designer (icon, logo)']];
  const STAGE_ROLE = { 1: 'coder', 2: 'writer', 3: 'artist', 4: 'coder' };
  /** How many times the final check sends one item back before it asks (src/redo.ts MAX_REDOS). */
  const MAX_REDOS = 2;

  /**
   * `list`: planned jobs (/api/jobs), `unplanned`: projects with no plan yet, `staff`: every hire {id, name, role, model,
   * draws}, `id`: the project on screen ('' = New project), `view`: /api/jobs/get for a planned one, `project`: the
   * unplanned one's row, `queue`: its lines in the queue, `run`: the plan being made (Stop), `editing`: the item open
   * for editing (its index), `adding`: the stage an item is being added to.
   */
  const pl = {
    list: /** @type {any[]} */ ([]), unplanned: /** @type {any[]} */ ([]), staff: /** @type {any[]} */ ([]), setup: /** @type {any} */ (null),
    id: '', view: /** @type {any} */ (null), project: /** @type {any} */ (null), queue: /** @type {any[]} */ ([]),
    run: /** @type {AbortController | null} */ (null), files: /** @type {any} */ (null), editing: -1, adding: 0, draft: /** @type {any} */ (null), timer: 0, showHidden: false, fit: /** @type {any} */ (null),
    /** What the boxes on the page held when it was last drawn (boxesNow): the 4 s look redraws only while they still do. */
    drawn: '',
  };

  function say(text, bad = false) {
    const s = $('#planner-said');
    s.textContent = text ?? '';
    s.classList.toggle('bad', !!text && bad);
  }

  const first = name => String(name ?? '').split(/\s+/)[0];
  const modelWords = ref => {
    const r = String(ref ?? '');
    const far = /^remote:[^:]+:(.+)$/.exec(r);
    // The file's name without its ending or the part number of a split file ("-00001-of-00002").
    return (far ? far[1] : r.startsWith('remote:') ? 'the model loaded there' : r).replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/i, '');
  };
  /** A hire's role as the staff list says it ("Project manager", not "pm"). */
  const roleName = m => [...(pl.setup?.staff ?? []), ...(pl.setup?.artists ?? [])].find(x => x.id === m.id)?.role ?? m.role;
  const pcWords = ref => {
    const pc = pcOfRef(ref);
    return pc ? app.pcLabel?.(pc) ?? (pc === 'here' ? 'This PC' : 'A linked PC') : 'No model chosen';
  };

  // ---- Reading ----

  async function loadAll() {
    const [j, s, setup, q] = await Promise.all([
      api('/api/jobs'),
      api('/api/staff').catch(() => null),
      api('/api/jobs/setup').catch(() => null),
      api('/api/queue').catch(() => null),
    ]);
    pl.list = j.jobs ?? [];
    pl.unplanned = j.unplanned ?? [];
    pl.setup = setup;
    const draws = new Set((setup?.artists ?? []).map(a => a.id));
    pl.staff = (s?.staff ?? []).map(m => ({ id: m.id, name: m.name, role: String(m.role ?? ''), model: m.model ?? '', draws: draws.has(m.id) }));
    // For the artist's warning: each picture model's memory need, and each PC's graphics card.
    pl.fit = { image: s?.hireChoices?.image ?? [], pcs: s?.pcs ?? [], here: s?.here ?? null };
    pl.queue = q?.items ?? [];
  }

  /**
   * The picked project read. An answer for a project no longer picked (another was picked while it came) is dropped,
   * so one project's plan is never shown, or saved, under another's name (planner audit PQ8).
   */
  async function loadOne() {
    const id = pl.id;
    // Another project's view goes at once; this project's stays until the new one is read (a failed read keeps it, and
    // the page is not drawn empty in between).
    if (pl.view?.job?.id !== id) pl.view = null;
    if (pl.project?.id !== id) pl.project = null;
    if (!id) return;
    if (pl.list.some(j => j.id === id)) {
      const view = await api(`/api/jobs/get?id=${encodeURIComponent(id)}`);
      if (pl.id === id && view?.job?.id === id) {
        pl.view = view;
        pl.project = null;
      }
    } else {
      const project = pl.unplanned.find(p => p.id === id) ?? null;
      const got = project ? await api(`/api/projects/get?id=${encodeURIComponent(id)}`).catch(() => null) : null;
      if (pl.id === id) {
        pl.project = project ? { ...project, team: got?.team ?? null } : null;
        pl.view = null;
      }
    }
  }

  /** The project's lines in the queue that are still to come or running now. */
  const queued = () => pl.queue.filter(x => x.project === pl.id && (x.state === 'waiting' || x.state === 'running'));

  // ---- Opening ----

  /** Opens the page at project `id` ('' = New project). `o.plan`: make its plan straight away. */
  app.openPlanner = async (id = '', o = {}) => {
    for (const d of /** @type {NodeListOf<HTMLDialogElement>} */ (document.querySelectorAll('dialog[open]'))) if (!d.classList.contains('as-page')) d.close();
    say('');
    setView('planner');
    page.scrollTop = 0;
    try {
      await loadAll();
      pl.id = id && (pl.list.some(j => j.id === id) || pl.unplanned.some(p => p.id === id)) ? id : id ? '' : pl.id;
      if (id && !pl.id) say('That project is not in this workspace any more.', true);
      pl.editing = -1;
      pl.adding = 0;
      await loadOne();
    } catch (e) {
      say(e.message, true);
    }
    draw();
    tick();
    if (o.plan && pl.project) await makePlan();
  };

  /** Every few seconds while the page shows and the project is in the queue: its states as the queue has them. */
  function tick() {
    clearTimeout(pl.timer);
    pl.timer = setTimeout(async () => {
      if (homeUi.view !== 'planner') return;
      const was = queued().length;
      const q = await api('/api/queue').catch(() => null);
      if (q) pl.queue = q.items ?? [];
      if (was || queued().length) {
        // Running: the plan's step states move on; read it again. An item being edited, or a box or picker in use on
        // the page (the final review's words, a seat), is left alone: a redraw would throw away what is being typed.
        // A box changed and left (focus moved on to a fold's summary or a button) is held too: what it holds now is
        // compared with what the last draw put there.
        const busy = document.activeElement?.closest('#planner-main') && document.activeElement.matches('input, textarea, select');
        if (pl.editing < 0 && !pl.adding && !busy && boxesNow() === pl.drawn) {
          await loadAll().catch(() => undefined);
          await loadOne().catch(() => undefined);
          draw();
        }
      }
      tick();
    }, 4000);
  }

  // The page shown again (the left menu, Back): the queue's states are followed again. The loop ends while the page is
  // away, and only Open planner started it before.
  {
    const viewBefore = app.onView;
    app.onView = view => {
      try {
        viewBefore?.(view);
      } finally {
        if (view === 'planner') tick();
      }
    };
  }

  // ---- Drawing ----

  /** What every box, tick and picker on the page holds now, as one string (compared with pl.drawn before a redraw). */
  function boxesNow() {
    const boxes = /** @type {NodeListOf<HTMLInputElement>} */ (document.querySelectorAll('#planner-main input, #planner-main textarea, #planner-main select'));
    return [...boxes].map(b => (b.type === 'checkbox' || b.type === 'radio' ? String(b.checked) : b.value)).join('\u0000');
  }

  function draw() {
    drawList();
    const main = $('#planner-main');
    if (!pl.id) main.replaceChildren(...newForm());
    else if (!pl.view && !pl.project) main.replaceChildren(el('p', { class: 'hint', text: 'Pick a project on the left, or start a new one.' }));
    else main.replaceChildren(head(), recentBlock(), staffBlock(), ...(pl.view ? [stagesBlock(), lanesBlock(), waitingBlock(), moreBlock()] : [unplannedBlock(), lanesBlock()]), foot());
    pl.drawn = boxesNow();
  }

  /** The projects on the left, newest first: planned ones with how far they are, then the ones with no plan yet. */
  function drawList() {
    const rows = [
      ...pl.list.filter(j => pl.showHidden || !j.hidden).map(j => ({ id: j.id, name: j.name || j.goal.slice(0, 60), at: j.updated, started: j.created, finished: !j.damaged && j.steps > 0 && j.done + j.skipped === j.steps, sub: j.damaged ? 'Plan damaged' : `${j.done} of ${j.steps} done${j.hidden ? ', hidden' : ''}` })),
      ...pl.unplanned.map(p => ({ id: p.id, name: p.name || p.goal.slice(0, 60) || 'A project', at: p.at, started: p.at, finished: false, sub: 'No plan yet' })),
    ].sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const inQueue = new Set(pl.queue.filter(x => x.state === 'waiting' || x.state === 'running').map(x => x.project));
    const hiddenCount = pl.list.filter(j => j.hidden).length;
    $('#planner-list').replaceChildren(
      el('button', { class: `btn${pl.id ? '' : ' primary'} planner-new`, type: 'button', text: 'New project', 'aria-current': pl.id ? null : 'page', onclick: () => pick('') }),
      el('h3', { class: 'planner-list-head', text: 'Projects' }),
      rows.length ? el('ul', { class: 'planner-rows' }, ...rows.map(r => el('li', {},
        el('button', { class: 'planner-row', type: 'button', 'aria-current': r.id === pl.id ? 'page' : null, onclick: () => pick(r.id) },
          el('span', { class: 'planner-row-name' }, r.finished ? el('span', { class: 'planner-done', role: 'img', 'aria-label': 'Done', title: 'Every item done', text: '✓' }) : '', r.name),
          el('span', { class: 'planner-row-sub', text: `${r.sub}${inQueue.has(r.id) ? ' · in the queue' : ''}` }),
          // The day it was started (made), in this PC's own date format.
          r.started && !Number.isNaN(Date.parse(r.started)) ? el('span', { class: 'planner-row-sub', text: `Started ${new Date(r.started).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}` }) : '')))) : el('p', { class: 'hint', text: 'No projects yet.' }),
      hiddenCount ? el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: pl.showHidden, onchange: e => { pl.showHidden = e.target.checked; drawList(); } }), ` Show hidden (${hiddenCount})`) : '');
  }

  /** Calls off a question still up in #planner-ask (answered no, the box shut). */
  function askOff() {
    const box = /** @type {HTMLElement & { cancelAsk?: (() => void) | null, askOpen?: (() => void) | null } | null} */ ($('#planner-ask'));
    if (!box || box.hidden) return;
    const cancel = box.cancelAsk;
    box.cancelAsk = null;
    if (cancel) return cancel();
    const open = box.askOpen;
    box.askOpen = null;
    box.replaceChildren();
    box.hidden = true;
    open?.();
  }

  async function pick(id) {
    if (pl.editing >= 0 || pl.adding) {
      if (!(await askHere($('#planner-ask'), 'An item is open for editing and not saved. Leave it?', 'Leave it', 'Stay'))) return;
    }
    // A question still up was about the project shown until now: its Yes must never act on the one picked.
    askOff();
    pl.id = id;
    pl.editing = -1;
    pl.adding = 0;
    say('');
    try {
      await loadOne();
    } catch (e) {
      say(e.message, true);
    }
    draw();
  }

  // ---- 1. Header ----

  function head() {
    const job = pl.view?.job;
    const p = job ?? pl.project;
    const name = p.name || p.goal?.slice(0, 80) || 'A project';
    const folder = p.folder ? `Workspace\\${String(p.folder).replace(/\//g, '\\')}` : 'The workspace folder itself';
    return el('header', { class: 'planner-head' },
      el('div', {},
        el('h3', { class: 'planner-name', text: name }),
        el('p', { class: 'hint', text: `Folder: ${folder}` }),
        p.goal ? el('p', { class: 'planner-goal', text: p.goal }) : ''),
      el('div', { class: 'planner-head-tools' },
        el('button', { class: 'btn', type: 'button', text: 'Open folder', title: 'Opens the project folder in Windows Explorer', onclick: async () => {
          try { await api('/api/project/open-folder', { project: pl.id, part: '' }); } catch (e) { say(e.message, true); }
        } }),
        app.openProjectPage ? el('button', { class: 'btn quiet', type: 'button', text: 'Project page', title: 'Its chats, code, pictures and writing, and Play it', onclick: () => app.openProjectPage?.(pl.id) }) : ''));
  }

  // ---- 2. Proposed staff ----

  /** The hires who can take a seat: chat hires for the project manager, coder, writer and final review; drawers for the artist. */
  const candidates = seat => (seat === 'artist' ? pl.staff.filter(m => m.draws) : pl.staff.filter(m => !m.draws && (pl.setup?.staff ?? []).some(x => x.id === m.id)));

  /** A picker of the hires who can take `seat`, grouped by PC; `value` the seat's value now. */
  function seatPicker(seat, value, onPick) {
    const def = seat.key === 'pm' ? 'Default: the project manager on the staff, else the strongest worker' : seat.key === 'audit' ? 'Default: the project manager (the planner), else the strongest worker' : seat.key === 'artist' ? 'Default: the first artist on the staff' : `Default: the ${seat.name.toLowerCase()} on the staff, else the project manager`;
    const sel = el('select', { 'aria-label': seat.name, onchange: () => onPick(sel.value) },
      el('option', { value: seat.key === 'pm' ? '' : 'default', text: def }),
      seat.none ? el('option', { value: 'none', text: seat.key === 'audit' ? 'Nobody: no final review' : 'Not assigned: the project manager does it' }) : '');
    /** @type {Map<string, any[]>} */
    const byPc = new Map();
    for (const m of candidates(seat.key)) {
      const pc = pcWords(m.model);
      if (!byPc.has(pc)) byPc.set(pc, []);
      byPc.get(pc)?.push(m);
    }
    const here = app.pcLabel?.('here') ?? 'This PC';
    for (const [pc, hires] of [...byPc].sort(([a], [b]) => Number(b === here) - Number(a === here))) sel.append(el('optgroup', { label: pc }, ...hires.map(m => el('option', { value: m.id, text: `${m.name} (${roleName(m)})` }))));
    sel.value = value ?? (seat.key === 'pm' ? '' : 'default');
    if (sel.value !== value && value) sel.value = seat.key === 'pm' ? '' : 'default';
    return sel;
  }

  /**
   * A warning, not a block: the artist's picture model needs more memory than their PC's graphics card has, so it draws
   * partly or wholly on the processor, much slower (8 Dec 2026: z-image-turbo took about 35 minutes a picture on a 4 GB card).
   */
  function artistWarning(who) {
    const c = (pl.fit?.image ?? []).find(x => x.id === who?.model);
    const pc = pcOfRef(who?.model);
    const card = pc === 'here' ? pl.fit?.here?.vram : (pl.fit?.pcs ?? []).find(x => x.id === pc)?.vram;
    if (!c?.need || !card || c.need <= card) return '';
    const gb = n => gbShort(n);
    return `${modelWords(who.model)} needs about ${gb(c.need)}, more than the ${gb(card)} graphics card on ${pcWords(who.model)}: it may draw partly or wholly on the processor, much slower (on this run: 4 to 5 minutes a picture on a 5 GB card, about 35 on a 4 GB one). Look for a smaller picture model there (Staff, Change model), or an artist on a PC with a bigger card.`;
  }

  /** One chip: photo, seat, who, PC and model, and the picker. */
  function seatChip(seat, team, onPick) {
    const who = doerOf(team, seat.key, pl.staff);
    const words = pl.view?.doers?.[seat.key];
    const nobody = seat.key === 'audit' && team?.audit === 'none';
    const noArtist = seat.key === 'artist' && !who;
    const line = who ? (who.model ? `${pcWords(who.model)} · ${modelWords(who.model)}` : 'No model chosen') : nobody ? 'Nobody reviews this project' : noArtist ? 'Hire an artist for the pictures' : words ? '' : 'Picked when it runs';
    // One line: the role's icon, the role and who has it; under it the PC and model, then Change and the picker.
    const sel = seatPicker(seat, seat.key === 'pm' ? team?.pm ?? '' : team?.[seat.key] ?? 'default', onPick);
    sel.setAttribute('aria-label', `Change ${seat.name.toLowerCase()}`);
    return el('div', { class: 'planner-chip' },
      el('div', { class: 'planner-chip-head' },
        typeof roleIcon === 'function' ? el('span', { class: 'role-icon planner-chip-icon', 'aria-hidden': 'true' }, roleIcon(seat.key)) : '',
        el('span', { class: 'planner-chip-seat', text: seat.name }),
        el('strong', { text: who ? who.name : nobody ? 'Nobody' : noArtist ? 'Nobody draws' : 'The strongest worker' })),
      line ? el('span', { class: 'hint', text: line }) : '',
      seat.key === 'artist' && artistWarning(who) ? el('span', { class: 'hint planner-warn', role: 'note', text: artistWarning(who) }) : '',
      words && !who ? el('span', { class: 'hint', text: words }) : '',
      el('label', { class: 'planner-chip-change' }, el('span', { text: 'Change' }), sel));
  }

  function staffBlock() {
    const team = pl.view?.team ?? pl.project?.team ?? {};
    const save = async (key, value) => {
      say('');
      try {
        if (pl.view) pl.view = { ...pl.view, ...(await api('/api/jobs/change', { id: pl.id, action: 'team', team: { ...team, [key]: value } })) };
        else {
          const r = await api('/api/projects/team', { id: pl.id, team: { ...team, [key]: value } });
          pl.project = { ...pl.project, team: r.team };
        }
        draw();
      } catch (e) {
        say(e.message, true);
      }
    };
    return el('section', { class: 'planner-part', 'aria-labelledby': 'planner-staff-title' },
      el('h3', { id: 'planner-staff-title', text: 'Proposed staff' }),
      el('div', { class: 'planner-chips' }, ...SEATS.map(seat => seatChip(seat, team, v => save(seat.key, v)))));
  }

  // ---- 3. Stages ----

  function stagesBlock() {
    const job = pl.view.job;
    const steps = job.steps;
    const st = stagesOf(steps);
    const live = liveSteps();
    return el('section', { class: 'planner-part', 'aria-labelledby': 'planner-stages-title' },
      el('h3', { id: 'planner-stages-title', text: 'Stages' }),
      el('p', { class: 'hint', text: `${steps.length} item${steps.length === 1 ? '' : 's'} in the plan, run in the order shown by their numbers. ${pl.view.swaps ? `About ${pl.view.swaps} model swap${pl.view.swaps === 1 ? '' : 's'} (${Math.round(pl.view.swapSeconds / 60) || '<1'} min of loading).` : ''}` }),
      ...(pl.view.scopeChecks?.length ? [el('ul', { class: 'planner-checks' }, ...pl.view.scopeChecks.map(t => el('li', { text: t })))] : []),
      ...stageOrder(st).map(stage => stage.n === 5 ? siteCheckCard(stage) : stageCard(stage, steps, st, live)));
  }

  /** The step running now and the step waiting for the person, as the queue and the plan say. */
  function liveSteps() {
    // The project's line says "Step 3: …" while a step runs, and "Waiting for step 4's picture" while its picture is drawn.
    const q = queued();
    const run = q.find(x => x.kind === 'project' && x.state === 'running');
    const drawing = q.some(x => x.kind === 'picture' && x.state === 'running');
    const m = /^Step (\d+):/.exec(run?.stage ?? '') ?? (drawing ? /step (\d+)'s picture/i.exec(q.find(x => x.kind === 'project')?.note ?? '') : null);
    const n = m ? Number(m[1]) - 1 : -1;
    return { running: n, waiting: pl.view?.waiting && pl.view.job.steps[pl.view.waiting.n]?.status === 'todo' ? pl.view.waiting.n : -1 };
  }

  const locked = () => queued().some(x => x.state === 'running') || !!pl.run;

  function stageCard(stage, steps, st, live) {
    const items = steps.map((s, i) => ({ s, i })).filter(x => st[x.i] === stage.n);
    const who = doerOf(pl.view.team, stage.seat, pl.staff);
    const done = items.filter(x => x.s.status !== 'todo').length;
    return el('article', { class: 'planner-stage', 'data-stage': String(stage.n) },
      el('div', { class: 'planner-stage-head' },
        el('h4', { text: `${stage.n} ${stage.name}` }),
        el('span', { class: 'hint', text: [who ? `${who.name}, ${pcWords(who.model)}` : 'Picked when it runs', items.length ? `${done} of ${items.length} done` : 'No items', stage.waits].filter(Boolean).join(' · ') })),
      items.length ? el('ol', { class: 'planner-items' }, ...items.map(x => itemRow(x.s, x.i, live))) : '',
      pl.adding === stage.n ? itemForm(null, stage.n) : el('button', { class: 'btn quiet', type: 'button', text: 'Add an item', disabled: locked(), onclick: () => { pl.adding = stage.n; pl.editing = -1; draw(); } }));
  }

  function itemRow(s, i, live) {
    const state = s.status !== 'todo' ? s.status : live.running === i ? 'running' : live.waiting === i ? 'waiting' : 'todo';
    if (pl.editing === i) return el('li', { class: 'planner-item' }, itemForm(s, 0, i));
    const open = s.status === 'todo' && !locked();
    return el('li', { class: `planner-item st-${state}` },
      el('details', {},
        el('summary', {},
          el('span', { class: 'planner-item-n', text: String(i + 1) }),
          el('span', { class: 'planner-item-title', text: s.title }),
          s.rejected?.length ? el('span', { class: 'planner-redos hint', text: `Redone ${s.rejected.length} time${s.rejected.length === 1 ? '' : 's'}` }) : '',
          el('span', { class: `planner-state st-${state}`, text: STATE_WORDS[state] })),
        el('div', { class: 'planner-item-body' },
          el('p', { class: 'planner-brief', text: s.brief }),
          s.files.length ? el('p', { class: 'hint', text: `Files: ${s.files.join(', ')}` }) : el('p', { class: 'hint', text: 'A picture: no files to write.' }),
          s.check ? el('p', { class: 'hint', text: `To know it worked: ${s.check}` }) : '',
          s.summary ? el('p', { class: 'hint', text: `Done: ${s.summary}` }) : '',
          ...rejectLines(s, i),
          open ? el('div', { class: 'team-actions' },
            el('button', { class: 'btn', type: 'button', text: 'Edit', onclick: () => { pl.editing = i; pl.adding = 0; draw(); } }),
            el('button', { class: 'btn quiet', type: 'button', text: 'Remove', onclick: () => removeItem(i) })) : '',
          s.status === 'done' ? redoBlock(s, i) : '')));
  }

  /**
   * What the final check (Check and redo) said about an item: each time it was sent back, with why and the reject
   * folder its work was set aside in (Open the reject folder), what is wrong now, a small fault it only noted, and an
   * item still at fault after its redos, which waits for the person: Keep it as it is, or Redo.
   */
  function rejectLines(s, i) {
    const out = [];
    const tries = s.rejected ?? [];
    if (tries.length) {
      out.push(el('p', { class: 'hint', text: `Sent back by the final check ${tries.length} time${tries.length === 1 ? '' : 's'} (at most ${MAX_REDOS} redos, then it asks you):` }));
      out.push(el('ul', { class: 'planner-checks' }, ...tries.map(r => el('li', { text: `${timeText(r.at)}, by ${r.by === 'pictures' ? 'the picture check' : 'the final check'}: ${r.why} Kept in ${r.folder}${r.files?.length ? ` (${r.files.map(f => String(f).split('/').at(-1)).join(', ')})` : ''}.` }))));
      out.push(el('div', { class: 'team-actions' }, el('button', { class: 'btn quiet', type: 'button', text: 'Open the reject folder', title: 'Opens the project\'s rejected folder in Windows Explorer: each check that sent work back has a folder of its own, with why.md saying why', onclick: async () => {
        try { await api('/api/project/open-folder', { project: pl.id, part: 'rejected' }); } catch (e) { say(e.message, true); }
      } })));
    }
    if (s.status === 'todo' && s.fault) out.push(el('p', { class: 'hint', text: `To be done again: ${s.fault}` }));
    if (s.firstBrief) out.push(el('p', { class: 'hint', text: `The planner's first brief: ${s.firstBrief}` }));
    if (s.minor) out.push(el('p', { class: 'hint', text: `A small fault the final check noted (not done again): ${s.minor}` }));
    if (s.stuck) {
      out.push(el('p', { class: 'fault', role: 'alert', text: `Done again ${MAX_REDOS} times and the final check still finds a major fault: ${s.stuck} Look at it, then press Redo to try again, or Keep it as it is.` }));
      out.push(el('div', { class: 'team-actions' }, el('button', { class: 'btn', type: 'button', text: 'Keep it as it is', title: 'The final check leaves this item alone from now on', onclick: () => change({ action: 'keep', n: i }, `Item ${i + 1} is kept as it is.`) })));
    }
    return out;
  }

  /**
   * Redo on a finished item. A picture: drawn again by its artist, from its brief or words changed for this time, and
   * written over the file the pages use (the old picture stays in the gallery). Any other item: To do again, and the
   * project queued to run it.
   */
  function redoBlock(s, i) {
    const picture = !s.files.length && (s.role === 'artist' || s.role === 'designer');
    const said = el('p', { class: 'hint', role: 'status' });
    const send = async (body, btn, project = pl.id) => {
      btn.disabled = true;
      try {
        const r = await api('/api/queue/redo', { project, n: i, ...body });
        say(r.said ?? 'In the queue.');
        await loadAll();
        await loadOne();
        draw();
      } catch (e) {
        said.textContent = e.message;
        btn.disabled = false;
      }
    };
    if (!picture) {
      const go = el('button', { class: 'btn', type: 'button', text: 'Redo', title: 'Set this item back to To do and queue the project to run it again. Its files are written again.' });
      go.addEventListener('click', async () => {
        const project = pl.id;
        if (!(await askHere($('#planner-ask'), `Do item ${i + 1} again? Its files are written again when it runs: "${s.title}"`, 'Redo it', 'Keep it'))) return;
        if (pl.id !== project) return;
        await send({}, go, project);
      });
      return el('div', { class: 'team-actions' }, go, said);
    }
    const words = el('textarea', { rows: '3', maxlength: '2000', 'aria-label': 'What to draw this time' });
    words.value = s.brief;
    const go = el('button', { class: 'btn primary', type: 'button', text: 'Draw it again' });
    go.addEventListener('click', () => send(words.value.trim() && words.value.trim() !== s.brief ? { brief: words.value } : {}, go));
    return el('details', { class: 'planner-redo' },
      el('summary', { class: 'btn', text: 'Redo this picture' }),
      el('label', { class: 'field' }, el('span', { text: 'What to draw this time (change the words for a different picture)' }), words),
      el('p', { class: 'hint', text: 'The new picture goes over the old file, so every page that shows it gets the new one. The old picture stays in the gallery.' }),
      el('div', { class: 'team-actions' }, go), said);
  }

  /** The edit form for item `i` (s), or a new item for `stage`. */
  function itemForm(s, stage, i = -1) {
    const role = s?.role ?? STAGE_ROLE[stage] ?? 'coder';
    const title = el('input', { type: 'text', maxlength: '100', value: s?.title ?? '', 'aria-label': 'Title', placeholder: stage === 2 ? 'e.g. Article 3: VRAM and why it matters' : stage === 3 ? 'e.g. Image 2: a graphics card on a workbench' : 'e.g. The stylesheet' });
    const who = el('select', { 'aria-label': 'Who does it' }, ...ROLE_CHOICES.map(([v, t]) => el('option', { value: v, text: t })));
    who.value = role;
    const files = el('input', { type: 'text', maxlength: '300', value: (s?.files ?? []).join(', '), 'aria-label': 'Files', placeholder: 'e.g. index.html, style.css (leave empty for a picture)' });
    const brief = el('textarea', { rows: '4', maxlength: '4000', 'aria-label': 'Brief', placeholder: 'What the worker must do, with every detail it needs: it sees only this and its files.' });
    brief.value = s?.brief ?? '';
    const check = el('input', { type: 'text', maxlength: '200', value: s?.check ?? '', 'aria-label': 'Check', placeholder: 'What to look at to know it worked' });
    // Reopened after a refused save (the plan changed meanwhile): what the person typed, not the saved item (planner audit PQ1).
    const typed = pl.draft;
    pl.draft = null;
    if (typed) {
      title.value = typed.title;
      who.value = typed.role;
      files.value = typed.files;
      brief.value = typed.brief;
      check.value = typed.check;
    }
    const cancel = () => { pl.editing = -1; pl.adding = 0; draw(); };
    const save = async () => {
      if (!title.value.trim()) return title.focus();
      const item = { title: title.value, role: who.value, files: files.value, brief: brief.value, check: check.value };
      const todo = pl.view.job.steps.map((x, n) => ({ x, n })).filter(o => o.x.status === 'todo');
      // Each step names its number, so one not changed keeps what the final check said of it (planner audit PQ1).
      let list = todo.map(o => ({ ...(o.n === i ? item : o.x), n: o.n }));
      if (!s) {
        // Placed where its stage runs (lib/plannerstages.js insertAt), counted among the steps still to do.
        const at = insertAt(pl.view.job.steps, stage);
        const before = pl.view.job.steps.slice(0, at).filter(x => x.status === 'todo').length;
        list = [...list.slice(0, before), item, ...list.slice(before)];
      }
      await saveSteps(list, s ? `Item ${i + 1} saved.` : 'Item added.', s ? { title: s.title, item } : { stage, item });
    };
    return el('div', { class: 'planner-form' },
      el('label', { class: 'field' }, el('span', { text: 'Title' }), title),
      el('label', { class: 'field' }, el('span', { text: 'Who does it' }), who),
      el('label', { class: 'field' }, el('span', { text: 'Files' }), files),
      el('label', { class: 'field' }, el('span', { text: 'Brief' }), brief),
      el('label', { class: 'field' }, el('span', { text: 'How to know it worked' }), check),
      el('div', { class: 'team-actions' },
        el('button', { class: 'btn primary', type: 'button', text: s ? 'Save item' : 'Add item', onclick: save }),
        el('button', { class: 'btn quiet', type: 'button', text: 'Cancel', onclick: cancel })));
  }

  /**
   * The plan's steps to do saved as `list`. The steps to do this page read go with it (`seen`): a step that finished
   * since is never put back to do, the edit is refused and the plan read again (planner audit PQ1). Refused, the plan
   * as it is now is shown, what changed is said, and the item the person was editing or adding (`again`: its old title, or its
   * stage, and what the person typed) is open again with those words in it, to save on the plan as it is now.
   */
  async function saveSteps(list, said, again = /** @type {any} */ (null)) {
    say('');
    const seen = pl.view.job.steps.flatMap((x, n) => (x.status === 'todo' ? [n] : []));
    try {
      pl.view = { ...pl.view, ...(await api('/api/jobs/change', { id: pl.id, action: 'edit', steps: list, seen })) };
      pl.editing = -1;
      pl.adding = 0;
      await loadAll();
      draw();
      say(said);
    } catch (e) {
      if (!e.data?.stale) return say(e.message, true);
      const before = pl.view.job.steps;
      await loadAll().catch(() => undefined);
      await loadOne().catch(() => undefined);
      const open = staleReopen(before, pl.view?.job?.steps ?? [], again);
      pl.editing = open.editing;
      pl.adding = open.adding;
      pl.draft = open.draft;
      draw();
      say(open.words, true);
    }
  }

  async function removeItem(i) {
    const project = pl.id;
    const s = pl.view.job.steps[i];
    if (!(await askHere($('#planner-ask'), `Remove item ${i + 1}, "${s.title}", from the plan?`, 'Remove it', 'Keep it'))) return;
    // Asked about this project's item i: another project picked meanwhile is never edited.
    if (pl.id !== project) return;
    const list = pl.view.job.steps.map((x, n) => ({ x, n })).filter(o => o.x.status === 'todo' && o.n !== i).map(o => ({ ...o.x, n: o.n }));
    await saveSteps(list, `Item ${i + 1} removed.`);
  }

  /** Stage 5: the final review (the end-of-job report, written by the final review seat) and the project's own tests. */
  function siteCheckCard(stage) {
    const job = pl.view.job;
    const all = job.steps.length && job.steps.every(s => s.status !== 'todo');
    const who = doerOf(pl.view.team, 'audit', pl.staff);
    const expect = el('textarea', { rows: '2', maxlength: '300', 'aria-label': 'What the final review should hold the work to', placeholder: 'e.g. every article page opens, the images show, no broken links' });
    expect.value = pl.view.team?.expect ?? '';
    expect.addEventListener('change', async () => {
      try {
        pl.view = { ...pl.view, ...(await api('/api/jobs/change', { id: pl.id, action: 'team', team: { ...pl.view.team, expect: expect.value } })) };
        say('Saved what the final review holds the work to.');
      } catch (e) {
        say(e.message, true);
      }
    });
    const out = el('div', { class: 'planner-report' });
    const go = el('button', { class: 'btn', type: 'button', text: 'Write the final review', disabled: !all || locked(), title: all ? 'The final review reads the plan, each item and every check, then writes what was built and what to do next (review.md)' : 'When every item is done', onclick: async () => {
      go.disabled = true;
      out.replaceChildren(el('pre', { class: 'team-answer', text: 'Writing the report…' }));
      try {
        const r = await stream('/api/jobs/final', { id: pl.id }, { text: d => (/** @type {Node} */ (out.firstChild).textContent = d.text) });
        out.replaceChildren(el('pre', { class: 'team-answer', text: r.data?.text ?? /** @type {Node} */ (out.firstChild).textContent ?? '' }));
      } catch (e) {
        out.replaceChildren();
        say(e.message, true);
      } finally {
        go.disabled = false;
      }
    } });
    // Check and redo: once every item is done, the planner checks the work and has what is badly wrong done again.
    const judge = el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: job.judge === true, disabled: locked(), onchange: e => change({ action: 'judge', on: e.target.checked }, e.target.checked ? 'Check and redo is on: the finished work is checked when every item is done.' : 'Check and redo is off.') }),
      ` Check and redo: when every item is done, the project manager checks each one and a model on this PC that reads pictures looks at each picture. Work with a major fault is moved aside to the project's rejected folder (never deleted) and done again with a revised brief or picture prompt, at most ${MAX_REDOS} times, then it asks you.`);
    const judged = job.judged ? el('p', { class: 'hint', text: `Last checked ${timeText(job.judged.at)}: nothing to do again${job.judged.minor ? `, ${job.judged.minor} small fault${job.judged.minor === 1 ? '' : 's'} noted on the items` : ''}.${job.judged.pictures ? ` ${job.judged.pictures}` : ''}` }) : '';
    const checkNow = job.judge === true && all && !job.judged ? el('button', { class: 'btn', type: 'button', text: 'Check it now', disabled: locked() || queued().length > 0, title: 'Queues the project: the project manager checks the finished work and anything sent back is done again', onclick: async () => {
      try {
        await app.addToQueue([{ kind: 'project', project: pl.id }]);
        await loadAll();
        draw();
        say('In the queue: the finished work is checked, and anything sent back is done again.');
      } catch (e) {
        say(e.message, true);
      }
    } }) : '';
    const tests = pl.setup?.tests ?? [];
    const pickTest = el('select', { 'aria-label': 'Test command' }, ...tests.map(t => el('option', { value: t.id, text: t.label })));
    const testOut = el('div');
    const runTests = el('button', { class: 'btn', type: 'button', text: 'Run tests', disabled: locked(), title: 'Runs the tests in the project folder (the code the models wrote) as you, on this PC. Stops after 60 s.', onclick: async () => {
      runTests.disabled = true;
      testOut.replaceChildren(el('p', { class: 'hint', text: 'Running the tests…' }));
      try {
        const r = await api('/api/jobs/test', { id: pl.id, test: pickTest.value });
        const t = r.job?.tests ?? r.tests;
        testOut.replaceChildren(el('p', { class: t?.ok ? 'hint' : 'fault', text: t ? `${t.label}: ${t.ok ? 'passed' : 'failed'} in ${t.seconds} s.` : 'Done.' }), t?.output ? el('pre', { class: 'team-answer', text: t.output }) : '');
      } catch (e) {
        testOut.replaceChildren(el('p', { class: 'fault', text: e.message }));
      } finally {
        runTests.disabled = false;
      }
    } });
    return el('article', { class: 'planner-stage', 'data-stage': '5' },
      el('div', { class: 'planner-stage-head' },
        el('h4', { text: `5 ${stage.name}` }),
        el('span', { class: 'hint', text: [who ? `${who.name}, ${pcWords(who.model)}` : pl.view.team?.audit === 'none' ? 'Nobody (set under Proposed staff)' : 'The strongest worker', all ? 'Ready' : stage.waits].join(' · ') })),
      el('label', { class: 'field' }, el('span', { text: 'What the final review holds the work to' }), expect),
      judge,
      judged,
      el('div', { class: 'team-actions' }, go, checkNow),
      out,
      tests.length ? el('div', { class: 'team-pick' }, el('label', { class: 'field' }, el('span', { text: 'Tests in the project folder' }), pickTest), el('div', { class: 'team-actions' }, runTests)) : '',
      testOut);
  }

  // ---- Recent: pick the work back up ----

  /**
   * The project's latest chats (press one to open it) and + New chat in it, and its newest files, so the work can be
   * picked up where it was left. The files are read once per project picked (pl.files), not on every redraw.
   */
  function recentBlock() {
    const chatsHere = chatUi.list.filter(c => c.project === pl.id).sort((a, b) => String(b.updated ?? '').localeCompare(String(a.updated ?? ''))).slice(0, 5);
    if (pl.files?.id !== pl.id) {
      pl.files = { id: pl.id, list: null };
      void api(`/api/project/work?id=${encodeURIComponent(pl.id)}`).then(r => {
        const w = r.work ?? {};
        // A .bak (the copy kept when a file is changed) is not work to pick up.
        pl.files = { id: r.id, list: [...(w.code ?? []), ...(w.pictures ?? []), ...(w.writing ?? [])].filter(f => !/\.bak$/i.test(String(f.path))).sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 6) };
        if (homeUi.view === 'planner' && pl.id === r.id) $('#planner-recent')?.replaceWith(recentBlock());
      }).catch(() => { pl.files = { id: pl.id, list: [] }; });
    }
    const files = pl.files.list;
    return el('section', { class: 'planner-part planner-recent', id: 'planner-recent', 'aria-labelledby': 'planner-recent-title' },
      el('h3', { id: 'planner-recent-title', text: 'Recent' }),
      el('div', { class: 'planner-recent-cols' },
        el('div', {},
          el('h4', { text: 'Chats' }),
          chatsHere.length
            ? el('ul', { class: 'planner-recent-list' }, ...chatsHere.map(c => el('li', {}, el('button', { class: 'link', type: 'button', text: c.title || 'Untitled chat', title: 'Open this chat', onclick: () => app.openChat?.(c.id) }), el('span', { class: 'hint', text: ` ${c.name ?? ''}${c.updated ? ` · ${timeText(c.updated)}` : ''}` }))))
            : el('p', { class: 'hint', text: 'No chats in this project yet.' }),
          el('button', { class: 'btn', type: 'button', text: '+ New chat in this project', onclick: () => app.newChatIn?.(pl.id) })),
        el('div', {},
          el('h4', { text: 'Newest files' }),
          files === null ? el('p', { class: 'hint', text: 'Reading the folder…' })
            : files.length ? el('ul', { class: 'planner-recent-list' }, ...files.map(f => el('li', { title: f.path }, el('span', { text: String(f.path).split('/').at(-1) }), el('span', { class: 'hint', text: ` · ${timeText(f.at)}` }))))
            : el('p', { class: 'hint', text: 'No files yet.' }),
          el('p', { class: 'hint', text: 'To change a picture: open its item below and press Redo this picture.' }))));
  }

  // ---- 4. Lanes ----

  function lanesBlock() {
    const steps = pl.view?.job.steps ?? [];
    const team = pl.view?.team ?? pl.project?.team ?? {};
    const pm = doerOf(team, 'pm', pl.staff);
    const lanes = lanesOf(steps, team, pl.staff, liveSteps());
    const one = lanes.filter(l => l.pc).length <= 1;
    const rows = steps.length ? lanes : [{ pc: pm ? pcOfRef(pm.model) : '', blocks: [] }];
    return el('section', { class: 'planner-part', 'aria-labelledby': 'planner-lanes-title' },
      el('h3', { id: 'planner-lanes-title', text: 'PCs and the queue' }),
      el('p', { class: 'hint', text: one ? 'One PC: the hires take turns on it, one item at a time; changing hire loads their model first.' : 'One lane per PC. The pictures are drawn on the artist\'s PC while the writing runs on the writer\'s; the code waits for both, and the other items run one at a time.' }),
      el('div', { class: 'planner-lanes' }, ...rows.map(l => el('div', { class: 'planner-lane' },
        el('span', { class: 'planner-lane-pc', text: l.pc ? app.pcLabel?.(l.pc) ?? l.pc : 'Picked when it runs' }),
        el('ol', { class: 'planner-blocks' },
          ...(!steps.length ? [el('li', { class: 'planner-block st-todo', title: `Planning: ${pm ? pm.name : 'the strongest worker'}`, text: 'Plan' })] : []),
          ...l.blocks.map(b => el('li', { class: `planner-block st-${b.state}`, title: `${b.i + 1}. ${steps[b.i].title}\n${b.who || 'Picked when it runs'}: ${STATE_WORDS[b.state]}`, text: String(b.i + 1) })))))));
  }

  // ---- A step that came back for the person ----

  function waitingBlock() {
    const w = pl.view.waiting;
    if (!w || pl.view.job.steps[w.n]?.status !== 'todo') return '';
    const r = w.result;
    const problems = [...(r.problems ?? []), ...(r.warnings ?? []), ...(r.review?.ok === false ? r.review.problems : [])];
    const summary = el('input', { type: 'text', maxlength: '400', value: r.summary ?? '', 'aria-label': 'Summary for the later items' });
    return el('section', { class: 'planner-part planner-waiting', 'aria-labelledby': 'planner-waiting-title' },
      el('h3', { id: 'planner-waiting-title', text: `Item ${w.n + 1} came back: ${pl.view.job.steps[w.n].title}` }),
      el('p', { class: 'hint', text: `From ${r.worker ?? 'the worker'}. Nothing is saved until you press Save.` }),
      problems.length ? el('ul', { class: 'planner-checks' }, ...problems.map(t => el('li', { text: String(t) }))) : el('p', { class: 'hint', text: 'Every check passed.' }),
      ...(r.files ?? []).map(f => el('details', {}, el('summary', { text: f.path }), el('pre', { class: 'team-answer', text: f.text }))),
      el('label', { class: 'field' }, el('span', { text: 'Summary for the later items (edit if it is wrong)' }), summary),
      el('div', { class: 'team-actions' },
        el('button', { class: 'btn primary', type: 'button', text: 'Save these files and mark it done', onclick: async () => {
          if (problems.length && !(await askHere($('#planner-ask'), `${problems.length} check${problems.length > 1 ? 's' : ''} did not pass (listed above). Save it anyway?`, 'Save it anyway', 'Do not save'))) return;
          // Its item and time name the result shown: one already saved, thrown away or run again elsewhere is refused.
          await change({ action: 'accept', n: w.n, at: w.at, files: r.files ?? [], summary: summary.value }, `Item ${w.n + 1} saved.`);
        } }),
        el('button', { class: 'btn', type: 'button', text: 'Throw it away', onclick: () => change({ action: 'discard', n: w.n, at: w.at }, `Thrown away: queue it again to run item ${w.n + 1} again.`) })));
  }

  async function change(body, said) {
    say('');
    try {
      pl.view = { ...pl.view, ...(await api('/api/jobs/change', { id: pl.id, ...body })) };
      await loadAll();
      await loadOne();
      draw();
      say(said);
    } catch (e) {
      say(e.message, true);
    }
  }

  // ---- More: web, hide, delete ----

  function moreBlock() {
    const job = pl.view.job;
    return el('details', { class: 'planner-part planner-more' },
      el('summary', { text: 'More' }),
      el('label', { class: 'check' }, el('input', { type: 'checkbox', checked: job.web === true, onchange: e => change({ action: 'web', on: e.target.checked }, e.target.checked ? 'Web on for this project.' : 'Web off for this project.') }), ' Web: the staff may search the web and read pages for this project (models that can call tools)'),
      el('div', { class: 'team-actions' },
        el('button', { class: 'btn quiet', type: 'button', text: job.hidden ? 'Show this project again' : 'Hide this project', title: 'Hidden: off the lists (Planner and Home); nothing is deleted', onclick: () => change({ action: 'hide', hidden: !job.hidden }, job.hidden ? 'Shown again.' : 'Hidden. Tick Show hidden on the left to see it.') }),
        el('button', { class: 'btn quiet danger', type: 'button', text: 'Delete this plan', title: 'Deletes the plan and its notes for good. The files its items wrote stay.', onclick: async () => {
          if (!(await askHere($('#planner-ask'), `Delete the plan of "${job.name || job.goal.slice(0, 60)}" for good? Its plan, handoff cards and report go; the files its items wrote stay in the folder.`, 'Delete the plan', 'Keep it'))) return;
          try {
            // The project the question named, not whichever is picked when Yes is pressed.
            await api('/api/jobs/change', { id: job.id, action: 'delete' });
            if (pl.id === job.id) pl.id = '';
            await loadAll();
            await loadOne();
            draw();
            say('The plan was deleted. The files stay in the folder.');
          } catch (e) {
            say(e.message, true);
          }
        } })));
  }

  // ---- A project with no plan yet ----

  function unplannedBlock() {
    const out = el('pre', { class: 'team-answer', id: 'planner-stream', hidden: true });
    return el('section', { class: 'planner-part', 'aria-labelledby': 'planner-noplan-title' },
      el('h3', { id: 'planner-noplan-title', text: 'Stages' }),
      el('p', { class: 'hint', text: 'No plan yet. Make the plan to see its stages and items here and change them before anything runs, or Queue it: the queue plans it and runs the items straight after.' }),
      el('div', { class: 'team-actions' },
        el('button', { class: 'btn primary', type: 'button', id: 'planner-make', text: 'Make the plan', disabled: !!pl.run || queued().length > 0, onclick: makePlan }),
        el('button', { class: 'btn', type: 'button', id: 'planner-stop', text: 'Stop', hidden: !pl.run, onclick: () => pl.run?.abort() })),
      out);
  }

  /** The project manager plans the project on this page; the plan comes in as it is written. */
  async function makePlan() {
    if (pl.run || !pl.project) return;
    const id = pl.id;
    say('');
    draw();
    const out = /** @type {HTMLElement | null} */ (document.getElementById('planner-stream'));
    if (out) {
      out.hidden = false;
      out.textContent = 'Planning…';
    }
    try {
      const r = await stream('/api/jobs/plan', { project: id }, { text: d => { if (out) out.textContent = d.text; }, stage: d => { if (pl.id === id) say(d.text); } });
      await loadAll();
      // Another project (or New project) picked while it planned: only the list on the left is drawn again; the form or
      // project on screen is left as it is.
      if (pl.id !== id) return drawList();
      await loadOne();
      draw();
      say(`The plan from ${r.data?.planner ?? 'the project manager'}: ${r.data?.job?.steps.length ?? 0} items in the stages below. Change them if you like, then Queue it.`);
    } catch (e) {
      if (pl.id !== id) return drawList();
      draw();
      say(e.message, true);
    }
  }

  /** Posts and reads the server's event stream (as the Jobs window did). `on` has a handler per event. */
  async function stream(path, body, on = {}) {
    const ac = new AbortController();
    pl.run = ac;
    const stop = document.getElementById('planner-stop');
    if (stop) stop.hidden = false;
    try {
      const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal });
      if (!res.ok || !res.body || !(res.headers.get('content-type') ?? '').includes('event-stream')) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? `TOMLIN answered ${res.status}.`);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      let last = /** @type {{ ev: string, data: any } | null} */ (null);
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const ev = /^event: ([\w-]+)/m.exec(block)?.[1] ?? '';
          const data = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? '{}');
          if (ev === 'error' || ev === 'refused') throw new Error(data.text);
          on[ev]?.(data);
          if (ev === 'done' || ev === 'finished' || ev === 'stopped') last = { ev, data };
        }
      }
      if (!last) throw new Error('The answer stopped before it finished. Try again.');
      return last;
    } catch (e) {
      if (ac.signal.aborted) throw new Error('Stopped. Nothing was saved.');
      throw e;
    } finally {
      pl.run = null;
    }
  }

  // ---- 5. Queue it ----

  function foot() {
    const q = queued();
    const run = q.find(x => x.state === 'running');
    const job = pl.view?.job;
    const left = job ? job.steps.filter(s => s.status === 'todo').length : null;
    // The queue's last line for this project, when it stopped for the person or did not finish: its reason, in its words.
    const last = pl.queue.filter(x => x.project === pl.id && x.kind === 'project').sort((a, b) => String(a.added).localeCompare(String(b.added))).at(-1);
    const stopped = !q.length && last && (last.state === 'needs' || last.state === 'failed') && last.error ? `Stopped: ${last.error} ` : '';
    const line = run ? `Running now${run.pc ? ` on ${run.pc}` : ''}: ${run.stage ?? run.title}` : q.length ? 'In the queue: it starts when the PCs are free.' : job && !left ? 'Every item is done.' : job ? `${stopped}${left} item${left === 1 ? '' : 's'} to do.` : `${stopped}Queue it: the project manager plans it, then each item goes to its hire.`;
    return el('div', { class: 'planner-foot' },
      el('span', { class: 'hint', role: 'status', text: line }),
      q.length
        ? el('button', { class: 'btn', type: 'button', text: run ? 'Stop' : 'Take it out of the queue', onclick: async () => {
          try {
            for (const x of q) await api('/api/queue/cancel', { id: x.id });
            await loadAll();
            draw();
            say(run ? 'Stopped. Queue it again to go on from the next item.' : 'Taken out of the queue.');
          } catch (e) {
            say(e.message, true);
          }
        } })
        : el('button', { class: 'btn primary', type: 'button', text: 'Queue it', disabled: !!pl.run || (job ? !left || pl.editing >= 0 || !!pl.adding : false), onclick: async e => {
          // Pressed once: a second press while it is added would add the project twice (planner audit PQ9).
          const btn = /** @type {HTMLButtonElement} */ (e.currentTarget);
          btn.disabled = true;
          try {
            await app.addToQueue([{ kind: 'project', project: pl.id }]);
            await loadAll();
            draw();
            say(job ? 'In the queue: each item goes to its hire in turn. Its state shows here as it runs.' : 'In the queue: it is planned first, then each item goes to its hire.');
          } catch (err) {
            btn.disabled = false;
            say(err.message, true);
          }
        } }));
  }

  // ---- New project ----

  function newForm() {
    const name = el('input', { type: 'text', maxlength: '80', autocomplete: 'off', 'aria-label': 'Project name' });
    const folder = el('input', { type: 'text', maxlength: '120', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Folder', placeholder: 'Left empty: named after the project, or the date and a letter (2026-12-08a)' });
    const existing = el('input', { type: 'text', maxlength: '260', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Existing folder', placeholder: 'e.g. C:\\Users\\you\\Documents\\my-site' });
    const goal = el('textarea', { rows: '4', maxlength: '1500', spellcheck: 'true', 'aria-label': 'What should exist when it is finished', placeholder: 'e.g. a blog about GPUs: five article pages, an image for each, a home page that lists them' });
    const team = { pm: '', coder: 'default', writer: 'default', artist: 'default', audit: 'default' };
    const chips = el('div', { class: 'planner-chips' });
    const drawChips = () => chips.replaceChildren(...SEATS.map(seat => seatChip(seat, team, v => { team[seat.key] = v; drawChips(); })));
    drawChips();
    const go = el('button', { class: 'btn primary', type: 'submit', text: 'Make the project' });
    const form = el('form', { class: 'planner-new-form', novalidate: true },
      el('h3', { text: 'New project' }),
      el('label', { class: 'field' }, el('span', { text: 'Project name (optional)' }), name),
      el('label', { class: 'field' }, el('span', { text: 'Folder in the workspace (optional)' }), folder),
      el('details', {}, el('summary', { text: 'Use an existing folder instead' }), el('label', { class: 'field' }, el('span', { text: 'Full folder path (work happens there, in place)' }), existing)),
      el('label', { class: 'field' }, el('span', { text: 'What should exist when it is finished?' }), goal),
      el('h3', { text: 'Proposed staff' }),
      chips,
      el('div', { class: 'team-actions' }, go));
    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (!goal.value.trim()) {
        say('Type what should exist when it is finished first.', true);
        return goal.focus();
      }
      go.disabled = true;
      say('');
      try {
        const r = await api('/api/projects/create', { name: name.value, prompt: goal.value, folder: folder.value, dated: true, ...(existing.value.trim() ? { existingFolder: existing.value.trim() } : {}), pm: team.pm, team, go: true, plan: true });
        await loadAll();
        pl.id = r.id;
        await loadOne();
        draw();
        say(`${r.name} is made, in ${r.path}. Make the plan to see its stages, or Queue it.`);
      } catch (err) {
        say(err.message, true);
      } finally {
        go.disabled = false;
      }
    });
    return [form];
  }

  $('#planner-back').addEventListener('click', () => setView('home'));
  $('#rail-planner').addEventListener('click', () => app.openPlanner());

  // ---- Every way into the old Jobs window and "Advanced / job planner" window leads here now ----
  // Loaded after jobs.js and project.js, so these take the place of theirs: Home's lines, the project page and the
  // Project tab, a notification, Lets go!'s "Project planner" list and the Advanced button.
  app.openJob = id => app.openPlanner(id);
  app.planProject = id => app.openPlanner(id, { plan: true });
  app.planJob = () => app.openPlanner('');
  app.startProject = () => app.openPlanner('');
  for (const id of ['#jobs-open', '#project-open']) {
    const b = /** @type {HTMLElement | null} */ (document.querySelector(id));
    // Its old listener is left behind by a copy of the button with none.
    if (b) {
      const fresh = /** @type {HTMLElement} */ (b.cloneNode(true));
      b.replaceWith(fresh);
      fresh.addEventListener('click', () => app.openPlanner(''));
    }
  }
}
