// @ts-check
// The Home view (what is waiting for you, what is working now, set-up links, "Lets create a project", hire from Home)
// and keeping Home fresh. Moved out of home.js, whose rail, desks and Network page it uses; loaded right after it.
'use strict';

// ---- The Home view ----

function itemCard(x, key) {
  // What the queue brought back (Review photos, Review documents, Reply and answer): queue.js draws it.
  if (x.queue && app.queueCard) return app.queueCard(x, key);
  // An agent's run came back (Read the report, Seen): agents.js draws it.
  if (x.agent && app.agentCard) return app.agentCard(x, key);
  if (x.kind === 'pcask') return pcAskCard(x, key);
  if (x.kind === 'backupask') return backupAskCard(x, key);
  if (x.kind === 'helper-reply') return helperReplyCard(x, key);
  const go = el('button', { class: `btn${x.kind === 'result' ? ' primary' : ''}`, type: 'button', text: x.action, 'data-key': key });
  go.addEventListener('click', () => app.openJob(x.job));
  return el('article', { class: `home-item k-${x.kind}` },
    el('div', { class: 'home-item-text' },
      el('strong', { text: x.text }),
      el('span', { class: 'hint', text: x.detail }),
      el('span', { class: 'hint home-goal', text: `Job: ${x.goal}` })),
    el('div', { class: 'home-item-actions' }, go));
}

/**
 * A helper answered after its chat's answer had ended, while the person was not in that chat: its answer is in the chat.
 * Reply and answer opens the chat and has the lead answer again with it; Seen takes the line off with no answer.
 */
function helperReplyCard(x, key) {
  const go = el('button', { class: 'btn primary', type: 'button', text: x.action, 'data-key': key });
  go.addEventListener('click', async () => {
    go.disabled = true;
    await app.openChat(x.chat);
    await app.helperReply?.(x.chat);
    await refresh();
  });
  const off = el('button', { class: 'btn quiet', type: 'button', text: 'Seen', title: 'Take this line off Urgent: the answer stays in the chat, with no reply', 'data-key': `${key}:seen` });
  off.addEventListener('click', async () => {
    off.disabled = true;
    await api('/api/chat/helpers/seen', { chatId: x.chat }).catch(() => undefined);
    await refresh();
  });
  return el('article', { class: 'home-item k-q-reply' },
    el('div', { class: 'home-item-text' }, el('strong', { text: x.text }), el('span', { class: 'hint', text: x.detail })),
    el('div', { class: 'home-item-actions' }, go, off));
}

/** After the update that made project backups start off: they are off, and this asks once whether to turn them back on. */
function backupAskCard(x, key) {
  const answer = on => async e => {
    for (const b of e.target.parentElement.querySelectorAll('button')) b.disabled = true;
    try {
      const r = await api('/api/backup-ask', { on });
      sayHere($('#home-ask-say'), r.text);
    } catch (err) {
      sayHere($('#home-ask-say'), err.message);
    }
    await refresh();
  };
  return el('article', { class: 'home-item k-pcask' },
    el('div', { class: 'home-item-text' }, el('strong', { text: x.text }), el('span', { class: 'hint', text: x.detail })),
    el('div', { class: 'home-item-actions' },
      el('button', { class: 'btn', type: 'button', text: 'Turn them back on', 'data-key': `${key}:on`, onclick: answer(true) }),
      el('button', { class: 'btn primary', type: 'button', text: 'Keep them off', 'data-key': `${key}:off`, onclick: answer(false) })));
}

/**
 * Someone at a linked PC sent "I need to use this PC, halt all use for N hours" from its lock screen. Log out: no new
 * work goes there for those hours (it starts again by itself after); Not now: they are told so on that screen.
 */
function pcAskCard(x, key) {
  const hours = `${x.hours} hour${x.hours === 1 ? '' : 's'}`;
  const sent = new Date(x.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const answer = yes => async e => {
    for (const b of e.target.parentElement.querySelectorAll('button')) b.disabled = true;
    try {
      const r = await api('/api/remotes', { action: 'answer', id: x.pc, at: x.at, yes });
      sayHere($('#home-ask-say'), r.text);
    } catch (err) {
      sayHere($('#home-ask-say'), err.message);
    }
    await refresh();
  };
  return el('article', { class: 'home-item k-pcask' },
    el('div', { class: 'home-item-text' },
      el('strong', { text: x.text }),
      el('span', { class: 'hint', text: `Sent at ${sent} from the lock screen on "${x.name}". Stop all use: no new work goes there for ${hours}, and its models are unloaded once the work running there finishes; it starts again by itself after that.` })),
    el('div', { class: 'home-item-actions' },
      el('button', { class: 'btn primary', type: 'button', text: `Stop all use for ${hours}`, 'data-key': `${key}:yes`, onclick: answer(true) }),
      el('button', { class: 'btn quiet', type: 'button', text: 'Not now', 'data-key': `${key}:no`, onclick: answer(false) })));
}

/**
 * Recent projects: a small tile for each project with chats, newest use first (at most 8): its name, then its mini
 * description, or the subject of its newest chat when it has none. Pressing one opens that newest chat with the
 * Project tab on the right, which lists the project's chats by kind of work (projecttab.js).
 */
const TILES_MOST = 8;
function projectTiles() {
  if (typeof chatUi !== 'object' || !chatUi.projects) return [];
  const newest = new Map();
  for (const c of chatUi.list ?? []) {
    if (!c.project) continue;
    const had = newest.get(c.project);
    if (!had || String(c.updated ?? '') > String(had.updated ?? '')) newest.set(c.project, c);
  }
  return chatUi.projects.filter(p => newest.has(p.id))
    .map(p => ({ id: p.id, name: p.name || 'A project', about: p.about || p.goal || newest.get(p.id).title || '', chat: newest.get(p.id).id, at: String(newest.get(p.id).updated ?? '') }))
    .sort((a, b) => b.at.localeCompare(a.at)).slice(0, TILES_MOST);
}
function drawProjectTiles() {
  const tiles = projectTiles();
  const sig = JSON.stringify(tiles);
  if (sig === homeUi.drawn.tiles) return;
  homeUi.drawn.tiles = sig;
  $('#home-projects-box').hidden = !tiles.length;
  keepFocus($('#home-projects'), tiles.map(t => el('button', { class: 'proj-tile', type: 'button', 'data-key': `tile:${t.id}`, title: `Open ${t.name}: its chats, and its code, pictures, writing and videos`, onclick: async () => {
    if (app.openProjectPage) return app.openProjectPage(t.id);
    await app.openChat(t.chat);
    $('#tab-project')?.click();
  } }, el('strong', { class: 'proj-tile-name', text: t.name }), t.about ? el('span', { class: 'proj-tile-about', text: t.about }) : null)));
}
app.drawProjectTiles = drawProjectTiles;

/** One of the recent projects: its name, how far it is, and Open (Make the plan for one saved without a plan; Open the chat for one started with Lets go!). */
function recentCard(x, key) {
  const go = el('button', { class: 'btn', type: 'button', text: x.action, 'data-key': key });
  go.addEventListener('click', () => (x.chat ? app.openChat(x.chat) : x.plan ? app.planProject(x.job, x.goal) : app.openJob(x.job)));
  // Its name drags onto the To Do (todo.js), while the To Do is shown: hidden, nothing promises it (planner audit H1).
  const todo = !$('#tab-home-todo').hidden;
  return el('article', { class: 'home-item k-recent', draggable: todo ? 'true' : null, 'data-todo-project': `job:${x.job}`, 'data-todo-name': x.name, title: todo ? `Drag ${x.name} onto the To Do (right panel) to plan it in` : null },
    el('div', { class: 'home-item-text' },
      el('strong', { text: x.name }),
      el('span', { class: 'hint', text: x.detail }),
      x.goal && x.goal !== x.name ? el('span', { class: 'hint home-goal', text: x.goal }) : null),
    el('div', { class: 'home-item-actions' }, go));
}

function bar(fraction, label) {
  const pct = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
  // Set through the style property: the page's security policy ignores a style attribute.
  const fill = el('div', { class: 'home-fill' });
  fill.style.width = `${pct}%`;
  return el('div', { class: 'home-track', role: 'progressbar', 'aria-label': label, 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) }, fill);
}

const secsText = n => (n < 60 ? `${n} s` : `${Math.floor(n / 60)} min ${n % 60} s`);

function workingCards() {
  const d = homeUi.data;
  const out = [];
  const w = d.working;
  if (w) {
    const open = el('button', { class: 'btn', type: 'button', text: 'Open the job', 'data-key': 'working-job' });
    open.addEventListener('click', () => app.openPlanner?.(w.job ?? ''));
    out.push(el('article', { class: 'home-item k-working' },
      el('div', { class: 'home-item-text' },
        el('strong', { text: w.text }),
        w.stage ? el('span', { class: 'hint', text: w.stage }) : null,
        w.total ? bar((w.done + (w.skipped ?? 0)) / w.total, `${w.done} of ${w.total} steps done${w.skipped ? `, ${w.skipped} skipped` : ''}`) : null,
        el('span', { class: 'hint', text: `${w.total ? `${w.done} of ${w.total} steps done${w.skipped ? `, ${w.skipped} skipped` : ''} · ` : ''}${secsText(w.seconds)} on this` }),
        el('span', { class: 'hint home-goal', text: `Job: ${w.goal}` })),
      open));
  }
  // Someone answering in a chat (here or on a linked PC), with the chat it is in.
  for (const a of d.answering ?? []) {
    const doing = a.what === 'picture' ? 'is drawing a picture' : a.what === 'handoff' ? 'is writing a handoff' : a.what === 'continue' ? 'is carrying on an answer' : 'is answering';
    const open = el('button', { class: 'btn', type: 'button', text: 'Open the chat', 'data-key': `working-chat:${a.chat}` });
    open.addEventListener('click', () => app.openChat(a.chat));
    out.push(el('article', { class: 'home-item k-working' },
      el('div', { class: 'home-item-text' },
        el('strong', { text: `${a.name} ${doing}.` }),
        el('span', { class: 'hint', text: [a.role, a.pc ? (a.pc === 'this PC' ? 'on this PC' : `on "${a.pc}"`) : '', `${secsText(a.seconds)} so far`].filter(Boolean).join(' · ') }),
        a.title ? el('span', { class: 'hint home-goal', text: `Chat: ${a.title}` }) : null),
      open));
  }
  // A picture being drawn, and a model waking up, are read from the same status the top bar uses.
  const s = app.status;
  const j = s?.panes.image.job;
  if (j && PICTURE_RUNNING.includes(j.state)) {
    const total = j.count * j.steps;
    const done = (Math.max(1, j.image) - 1) * j.steps + j.step;
    const frac = j.state === 'drawing' ? done / Math.max(1, total) : j.state === 'queued' || j.state === 'starting' ? 0 : 1;
    const see = el('button', { class: 'btn', type: 'button', text: 'See it', 'data-key': 'working-picture' });
    see.addEventListener('click', () => $('#job-chip').click());
    // The artist the job is drawn as (its staff id, `as`); a job that names none: the artist at work, as before.
    const artist = (j.as ? d.staff.find(x => x.id === j.as) : null) ?? d.staff.find(x => x.kind === 'image' && x.active);
    out.push(el('article', { class: 'home-item k-working' },
      el('div', { class: 'home-item-text' },
        el('strong', { text: `${artist ? `${artist.name} is drawing` : 'Drawing'} a picture${j.count > 1 ? ` (${j.count} drafts)` : ''}.` }),
        el('span', { class: 'hint', text: j.prompt ?? '' }),
        bar(frac, 'Picture progress'),
        el('span', { class: 'hint', text: `${j.state === 'drawing' ? `Step ${j.step} of ${j.steps}` : j.state === 'queued' ? 'Waiting for the picture before it' : j.state === 'starting' ? 'Starting' : 'Finishing'} · ${secsText(Math.round(j.elapsed ?? 0))} so far` })),
      see));
  }
  // A picture the queue has a linked PC drawing (one drawn here shows above, from the picture pane).
  out.push(...(app.queueWorking?.(d.queue) ?? []));
  for (const [pane, label] of [['chat', 'chat'], ['image', 'picture']]) {
    const v = s?.panes[pane];
    if (v?.state !== 'loading') continue;
    const spent = v.loadStartedAt ? Math.round((Date.now() - v.loadStartedAt) / 1000) : 0;
    out.push(el('article', { class: 'home-item k-working' },
      el('div', { class: 'home-item-text' },
        el('strong', { text: `Waking up the ${label} model: ${(v.modelName ?? '').replace(/\s*[(+].*$/, '')}.` }),
        bar(Math.min(0.95, spent / Math.max(1, v.expectedSeconds)), 'Loading'),
        el('span', { class: 'hint', text: `${secsText(spent)} so far, about ${Math.max(0, Math.round(v.expectedSeconds - spent))} s more (estimated)` }))));
  }
  return out;
}

/** Big set-up cards while the basics are missing; afterwards they live under Settings. */
function setupCards() {
  const u = homeUi.data.setup;
  // Getting started? goes once there is a hire, a model (here, or a linked PC's) and one chat a model answered.
  $('#home-start').hidden = !!(u.staff && (u.chatModels || u.imageModels || u.pcs) && u.answered);
  // A new install: the getting started guide opens by itself, once (startguide.js).
  if (!$('#home-start').hidden && !u.staff && !u.chatModels) app.guideFirstTime?.();
  const box = $('#home-setup');
  const sig = JSON.stringify(u);
  if (sig === homeUi.drawn.setup) return;
  homeUi.drawn.setup = sig;
  if (u.chatModels && u.staff) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const steps = [u.chatModels > 0, u.staff > 0, u.pcs > 0, !!u.node];
  // Only the next step to do has the filled (blue) button; the rest are ordinary buttons.
  const next = steps.indexOf(false);
  let at = 0;
  const card = (done, title, text, button, onClick) => el('article', { class: `setup-card${done ? ' done' : ''}` },
    el('strong', { text: `${done ? '✓ ' : ''}${title}` }), el('p', { class: 'hint', text }),
    el('button', { class: `btn${at++ === next ? ' primary' : ''}`, type: 'button', text: button, onclick: onClick }));
  box.replaceChildren(
    el('h3', { text: `Setup progress ${steps.filter(Boolean).length}/${steps.length} start setup now:` }),
    el('div', { class: 'setup-grid' },
      card(u.chatModels > 0, 'Add a chat model', u.chatModels ? `${u.chatModels} chat model${u.chatModels > 1 ? 's' : ''} found.` : 'TOMLIN needs at least one chat model on this PC. Models shows which ones fit.', 'Models', () => app.openModels()),
      card(u.staff > 0, 'Hire your first staff member', u.staff ? `${u.staff} on the team.` : 'Give a person a name, a role (coder, writer, artist…) and a level. They appear in the list on the left.', u.staff ? 'Manage staff' : 'Hire staff', () => (u.staff ? $('#team-open').click() : app.openHire())),
      card(u.pcs > 0, 'Connect a PC (optional)', [u.pcs ? `${u.pcs} PC${u.pcs > 1 ? 's' : ''} linked.` : '', u.pcsBroken?.length ? `${u.pcsBroken.map(n => `"${n}"`).join(', ')} need${u.pcsBroken.length > 1 ? '' : 's'} linking again: its old link no longer works.` : '', !u.pcs && !u.pcsBroken?.length ? 'Use a stronger PC on your home network for some of the work.' : ''].filter(Boolean).join(' '), 'Other PCs', () => app.openPcs()),
      card(u.node, 'Use this PC as a node (optional)', u.node ? 'Shared with your other PCs.' : 'Let another PC send work to this one: the steps, the memory it has, and which models stay loaded.', 'This PC', () => openThisPc())));
}

// The Home title greets by the time of day, with the date under it.
function greet() {
  const now = new Date();
  const h = now.getHours();
  themeWords.put($('#home-title'), 'greeting', h < 5 ? 'Good evening' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening');
  $('#home-date').textContent = now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

function drawHome() {
  const d = homeUi.data;
  if (!d) return;
  setupCards();
  greet();
  // The staff row follows the hires (hired here, in Staff, or fired): drawn with every refresh, not only by the status.
  drawHomeAsk();
  const sig = JSON.stringify([d.waiting, d.paused, d.recent]);
  if (sig !== homeUi.drawn.items) {
    homeUi.drawn.items = sig;
    keepFocus($('#home-waiting'), d.waiting.length ? d.waiting.map((x, i) => itemCard(x, `w:${x.job}:${i}`)) : [themeWords.put(el('p', { class: 'home-empty' }), 'nothing-waiting', 'Nothing waiting')]);
    $('#home-paused-box').hidden = !d.paused.length;
    keepFocus($('#home-paused'), d.paused.map((x, i) => itemCard(x, `p:${x.job}:${i}`)));
    const recent = d.recent ?? [];
    $('#home-ready-box').hidden = !recent.length;
    keepFocus($('#home-ready'), recent.map((x, i) => recentCard(x, `r:${x.job}:${i}`)));
  }
  drawProjectTiles();
  const working = workingCards();
  keepFocus($('#home-working'), working.length ? working : [themeWords.put(el('p', { class: 'home-empty' }), 'nobody-working', 'Nobody working')]);
  app.drawQueue?.();
  // Folded, the panel still says that someone is working.
  $('#home-working-count').hidden = !working.length;
  $('#home-working-count').textContent = `${working.length} working`;
}

// ---- Keeping it fresh ----

let refreshing = false;
async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    // "front": whether this page is shown and focused; the server raises a Windows notification only when it is not.
    homeUi.data = await api(`/api/home?front=${app.inFront?.() ? 1 : 0}`);
    if (app.models) keepPlain(app.models.settings.who);
    // The message box says who answers (the chat's own name and person are drawn by chats.js).
    // A hire who lives on another PC is not in this PC's staff list: the open chat's own person names them.
    const openChat = chatUi.list.find(c => c.id === (app.chatId ?? chatUi.current));
    // The person in the chat on screen; with no chat open yet, the one chosen (another window may have chosen since).
    const onScreen = String(chatUi.open?.who ?? '');
    const talking = (onScreen ? homeUi.data.staff.find(s => s.kind === 'chat' && `staff:${s.id}` === onScreen) : homeUi.data.staff.find(s => s.kind === 'chat' && s.active))
      ?? (String(openChat?.who ?? '').startsWith('node:') ? { name: openChat.name } : null);
    // The host is off for now (no row) and nobody who chats is hired: the box and the empty chat say to hire someone.
    app.nobodyToTalkTo = !homeUi.data.manager && !homeUi.data.staff.some(s => s.kind === 'chat');
    if (app.nobodyToTalkTo && !chatUi.open) {
      const empty = $('#chat-log .empty');
      if (empty) empty.textContent = app.nobodyYet;
    } else if (!app.nobodyToTalkTo) {
      // Someone was hired since the empty chat was drawn: it no longer says to hire someone first.
      const empty = $('#chat-log .empty');
      if (empty?.textContent === app.nobodyYet) empty.textContent = app.emptyChat;
    }
    // A chat with someone no longer on the team (or a retired node hire) is read, not carried on.
    $('#chat-input').placeholder = chatUi.open && chatUi.open.here === false ? READ_ONLY_BOX
      : app.isClipChat?.() ? 'What should the clip show? e.g. waves rolling onto a beach at sunset'
      : app.nobodyToTalkTo ? 'Hire someone first: press Hire staff on the left'
      : `Message ${app.inSentence?.(talking ? talking.name : chatUi.people.find(p => p.who === 'manager')?.name ?? 'The host') ?? 'the host'}…`;
    drawRail();
    drawHome();
    app.afterHome?.();
    // A chat opened while its answer was still coming (chats.js): drawn again once it is finished.
    const waited = app.awaitAnswer;
    if (waited && !(homeUi.data.answering ?? []).some(a => a.chat === waited)) {
      app.awaitAnswer = '';
      if (app.chatId === waited) showChat(await app.chatAgain());
    }
    refreshNodes();
  } catch {
    // The top bar already says when TOMLIN is not answering.
  } finally {
    refreshing = false;
  }
}
// One ask at a time: a slow answer (a PC that is off takes seconds) is never overtaken by a later one; an ask made
// meanwhile (after a change) runs once when it ends. A failed ask keeps the PCs as last seen (the top bar already
// says when TOMLIN is not answering).
let pcsAsking = false, pcsAgain = false;
let pcsSeen = null;
async function refreshPcs() {
  if (pcsAsking) { pcsAgain = true; return; }
  pcsAsking = true;
  try {
    const got = await api('/api/home/pcs');
    homeUi.pcs = got.pcs;
    // A PC locked out (or no longer): the top bar's "PC locked" chip follows (adminpc.js).
    app.drawLockChip?.();
    // The names given to PCs here, read again now and then (public/faces.js loadPcProfiles).
    await app.loadPcProfiles?.();
    homeUi.cluster = got.cluster ?? { on: false, members: [] };
    drawRail();
    // A PC that came back (or went off, or was linked) redraws the Network page's list at once, not at its next 30 s read.
    const seen = got.pcs.map(p => `${p.id}:${p.activity ?? p.state}`).sort().join(' ');
    if (pcsSeen !== null && seen !== pcsSeen) refreshOthers();
    pcsSeen = seen;
  } catch {
    // Kept as they were.
  } finally {
    pcsAsking = false;
    if (pcsAgain) { pcsAgain = false; refreshPcs(); }
  }
}
greet();
refresh();
refreshPcs();
setInterval(refresh, 3000);
// An update starting or ending (network.js) draws the PCs again at once; while one goes, every 3 seconds, so the
// turning wheel on that PC's card stops soon after it is done.
app.refreshPcs = refreshPcs;
setInterval(() => { if (homeUi.pcs?.some(p => p.updating)) refreshPcs(); }, 3000);
// The queue (queue.js) asks for Home to be drawn again at once after a change.
app.refreshHome = refresh;
// Paired PCs are asked again now and then, so a PC that went off (and its staff) shows as off.
// Every 20 seconds while the page is in front, every minute behind; at once when it comes to the front again.
let pcsAt = Date.now();
const pcsDue = () => { pcsAt = Date.now(); refreshPcs(); };
setInterval(() => { if (!document.hidden || Date.now() - pcsAt >= 60_000) pcsDue(); }, 20_000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - pcsAt >= 5_000) pcsDue(); });
// The picture and loading lines follow the once-a-second status without asking the server again.
app.onStatus.push(() => {
  if (homeUi.data && homeUi.view === 'home') drawHome();
});

// ---- The Settings menu, its tiles and the job box ----

for (const b of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-setup]'))) {
  b.addEventListener('click', () => {
    // Staff, Jobs and Files opened from here close back to Settings (home.js showAsPage).
    asPage.fromMenu = true;
    if (b.dataset.setup === 'settings') app.openSettings?.();
    // Hire staff opens Hire staff (it opened All staff, which Hire staff's See all staff and Settings' Manage open).
    else if (b.dataset.setup === 'staff') app.openHire({ page: true, fromMenu: true });
    else if (b.dataset.setup === 'models') app.openModels();
    else if (b.dataset.setup === 'nodes') openNodes();
    else if (b.dataset.setup === 'cluster') app.openCluster?.();
    else if (b.dataset.setup === 'agents') app.openAgents?.();
    else if (b.dataset.setup === 'roles') app.openRoles?.();
    // The memory editor's own way in, at the team notebook (there before anybody is hired).
    else if (b.dataset.setup === 'memory') app.openMemory?.('team', { choose: true });
    else if (b.dataset.setup === 'thispc') openThisPc();
    else if (b.dataset.setup === 'updates') app.openUpdateInstall?.();
    // The Jobs window is replaced by the Planner page (planner.js).
    else if (b.dataset.setup === 'jobs') app.openPlanner?.();
    else if (b.dataset.setup === 'files') $('#files-open').click();
    else if (b.dataset.setup === 'data') app.openDataLock?.();
    else if (b.dataset.setup === 'perms') app.openPermissions?.();
    else if (b.dataset.setup === 'api') app.openApps?.();
    else if (b.dataset.setup === 'mcp') app.openMcp?.();
    else if (b.dataset.setup === 'colours') app.openColours?.();
    else if (b.dataset.setup === 'storage') app.openStorage?.();
    else if (b.dataset.setup === 'modelstore') app.openModelStore?.();
    else if (b.dataset.setup === 'usb') app.openUsb?.();
    else if (b.dataset.setup === 'remote') app.openRemote?.();
    else if (b.dataset.setup === 'addpc') app.openAddPc?.();
    else if (b.dataset.setup === 'manage') app.openManage?.();
    else if (b.dataset.setup === 'guestpass') app.openGuests?.();
    else app.openPcs();
  });
}
// Settings' tiles are the submenu's own lines, so the two always match: a tile does what its line does, and they sit
// under the same group headings (Staff and models, Your network, Work, This app).
// Two tiles have two buttons on their right, not one press, New then Manage in both: Hire staff (New: Hire, Manage:
// All staff) and Models (New: the Models page, Manage: This PC).
const TILE_PLUS = 'M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5z';
const TILE_LIST = 'M4 6h2v2H4zM9 6h11v2H9zM4 11h2v2H4zM9 11h11v2H9zM4 16h2v2H4zM9 16h11v2H9z';
const tileButton = (text, path, onclick) => el('button', { class: 'btn tile-act', type: 'button', onclick }, text, svgIcon(path, 16));
const settingsTile = b => {
  const icon = el('span', { class: 'settings-tile-icon' }, b.querySelector('svg').cloneNode(true));
  const name = el('strong', { text: b.textContent.trim() });
  const about = el('span', { class: 'hint', text: b.dataset.about });
  if (b.dataset.setup === 'staff') {
    return el('div', { class: 'settings-tile settings-tile-two' }, icon, name, about,
      el('div', { class: 'tile-acts' },
        tileButton('New', TILE_PLUS, () => { asPage.fromMenu = true; app.openHire({ page: true, fromMenu: true }); }),
        tileButton('Manage', TILE_LIST, () => { asPage.fromMenu = true; app.seeAllStaff(); })));
  }
  if (b.dataset.setup === 'models') {
    return el('div', { class: 'settings-tile settings-tile-two' }, icon, name, about,
      el('div', { class: 'tile-acts' }, tileButton('New', TILE_PLUS, () => app.openModels()), tileButton('Model storage', TILE_LIST, () => app.openModelStore?.())));
  }
  // A line not ready yet (Allow remote connections) is greyed here too, and opens nothing.
  return el('button', { class: 'settings-tile', type: 'button', disabled: b.disabled, title: b.title || null, onclick: () => b.click() }, icon, name, about);
};
const settingsGroups = [];
for (const li of /** @type {NodeListOf<HTMLLIElement>} */ (document.querySelectorAll('#rail-settings-sub > li'))) {
  // Hidden lines (Work: Jobs, Files and blog writer) are not tiles either.
  if (li.hidden) continue;
  const h = li.querySelector('.rail-group-head');
  if (h) settingsGroups.push({ id: `settings-group-${h.id.replace('rail-group-', '')}`, words: h.textContent, tiles: [] });
  else if (li.querySelector('[data-setup]')) settingsGroups.at(-1)?.tiles.push(settingsTile(li.querySelector('[data-setup]')));
}
$('#settings-tiles').replaceChildren(...settingsGroups.map(g => el('section', { class: 'settings-group', 'aria-labelledby': g.id },
  el('h3', { id: g.id, text: g.words }), el('div', { class: 'settings-tiles' }, ...g.tiles))));
// Search settings, in the title row: every word typed must be in a tile's name, its line or its group's heading.
// A group with no tile left is hidden; Enter opens the first tile left (New on a two-button tile); Esc clears.
const settingsFind = /** @type {HTMLInputElement} */ ($('#settings-find'));
function findSettings() {
  const words = settingsFind.value.toLowerCase().split(/\s+/).filter(Boolean);
  let shown = 0;
  for (const g of /** @type {NodeListOf<HTMLElement>} */ ($('#settings-tiles').querySelectorAll('.settings-group'))) {
    const head = g.querySelector('h3')?.textContent ?? '';
    let left = 0;
    for (const t of /** @type {NodeListOf<HTMLElement>} */ (g.querySelectorAll('.settings-tile'))) {
      const text = `${head} ${t.querySelector('strong')?.textContent ?? ''} ${t.querySelector('.hint')?.textContent ?? ''}`.toLowerCase();
      t.hidden = !words.every(w => text.includes(w));
      if (!t.hidden) left++;
    }
    g.hidden = !left;
    shown += left;
  }
  const none = $('#settings-none');
  none.hidden = shown > 0;
  none.textContent = shown ? '' : `No setting has "${settingsFind.value.trim()}". Try one word, such as models, PC or backup.`;
}
settingsFind.addEventListener('input', findSettings);
settingsFind.addEventListener('keydown', e => {
  if (e.key === 'Escape' && settingsFind.value) {
    e.preventDefault();
    e.stopPropagation();
    settingsFind.value = '';
    findSettings();
  } else if (e.key === 'Enter') {
    const first = $('#settings-tiles').querySelector('.settings-tile:not([hidden])');
    const press = first?.matches('button') ? first : first?.querySelector('.tile-act');
    if (press && !(/** @type {HTMLButtonElement} */ (press)).disabled) { e.preventDefault(); /** @type {HTMLButtonElement} */ (press).click(); }
  }
});
/** Settings opens with every tile shown and the search box empty. */
app.clearSettingsFind = () => {
  settingsFind.value = '';
  findSettings();
};
// Hiring, letting go, pairing a PC or sharing this one changes the lists: redraw when those windows close.
for (const id of ['#team', '#jobs']) $(id)?.addEventListener('close', () => {
  refresh();
  refreshPcs();
  refreshOthers();
});

// ---- "Lets create a project": a name, a mini description, the prompt, and who leads it ----
// The project's folder is named after it (the date and time, "2026-10-07-1116", with no name), made by the server.

const homeAsk = { pm: '', drawn: '' };

/** Hovering Project name shows the folder it will make, as it is typed. */
function nameHover() {
  const typed = $('#home-name').value.trim();
  const folder = typed ? folderFromName(typed) : folderNow();
  $('#home-name-field').title = `The project's name, shown in the Project planner. It also names the project's folder in your workspace, where the files staff make go: "${folder}"${typed ? '' : ' (left empty: Project and the date and time)'}. A folder of that name already there gets " 2" after it.`;
}
$('#home-name').addEventListener('input', nameHover);
$('#home-name-field').addEventListener('mouseenter', nameHover);
/** "Use an existing folder…" (the tick shows a path box): the server checks it as it is typed and the full path is shown. */
$('#home-existing').addEventListener('change', e => {
  $('#home-existing-field').hidden = !(/** @type {HTMLInputElement} */ (e.target)).checked;
});
$('#home-existing-path').addEventListener('change', async () => {
  const say = $('#home-existing-say');
  const typed = (/** @type {HTMLInputElement} */ ($('#home-existing-path'))).value.trim();
  say.textContent = '';
  if (!typed) return;
  try {
    say.textContent = `The project will work in ${(await api('/api/projects/folder/check', { folder: typed })).folder}`;
  } catch (err) {
    say.textContent = err.message;
  }
});
/** The existing folder to send with Lets go!, when ticked. */
const homeExisting = () => ((/** @type {HTMLInputElement} */ ($('#home-existing'))).checked ? { existingFolder: (/** @type {HTMLInputElement} */ ($('#home-existing-path'))).value } : {});


/** The name it gets when none is typed, and the staff to pick from: Name - software - PC (or Hire staff). */
function drawHomeAsk() {
  $('#home-name').placeholder = `Project ${folderNow()}`;
  // A hire on a PC set to Backups only takes no work, so it is not offered.
  const staff = (homeUi.data?.staff ?? []).filter(s => s.kind === 'chat' && !s.backupsOnly)
    .map(s => ({ id: s.id, name: s.name, model: s.modelName || 'no model yet', pc: s.pc || 'This PC' }));
  if (homeAsk.pm && !staff.some(s => s.id === homeAsk.pm)) homeAsk.pm = '';
  const sig = JSON.stringify([staff, homeAsk.pm, team.data?.roles?.length ?? 0]);
  if (sig === homeAsk.drawn) return;
  homeAsk.drawn = sig;
  const pick = $('#home-staff');
  pick.hidden = !staff.length;
  $('.home-staff-label').hidden = !staff.length;
  // Nobody hired yet: the staff icons (one per chat role), each opening a window to hire one.
  const hire = $('#home-hire');
  hire.hidden = !!staff.length;
  if (!staff.length) hire.replaceChildren(...(team.data?.roles ?? []).map(r => el('button', { class: 'staff-chip', type: 'button', title: r.id === 'default' ? 'Hire someone with no role: pick their PC and model' : `Hire ${/^[aeiou]/i.test(r.name) ? 'an' : 'a'} ${r.name.toLowerCase()}: pick their PC and model`, onclick: () => quickHire(r.id) },
    el('span', { class: 'rail-avatar', 'aria-hidden': 'true' }, roleIcon(r.id)), el('span', { text: r.name }))));
  if (staff.length) {
    pick.replaceChildren(el('option', { value: '', text: 'Default - strongest available PC', title: 'The strongest worker that is free when it starts' }),
      ...staff.map(s => el('option', { value: s.id, text: `${s.name} - ${s.model} - ${s.pc}` })));
    pick.value = homeAsk.pm;
  }
  // Said only when nobody is hired yet: the drop-down says the rest.
  $('#home-staff-line').replaceChildren(...(staff.length ? [] : [el('button', { class: 'link', type: 'button', text: 'Hire staff', onclick: () => app.openHire() }), ' first: each hire answers on a chat model, on this PC or a linked one.']));
  $('#home-staff-line').hidden = !!staff.length;
}
drawHomeAsk();
$('#home-staff').addEventListener('change', e => {
  homeAsk.pm = /** @type {HTMLSelectElement} */ (e.target).value;
  drawHomeAsk();
});

// ---- Hire staff from Home: an icon per role opens Hire staff (hire.js) with that role picked ----

const quickHire = role => app.openHire({ role });
app.onStatus.push(() => {
  if (homeUi.view === 'home') drawHomeAsk();
});

$('#home-ask').addEventListener('submit', async e => {
  e.preventDefault();
  const say = $('#home-ask-say');
  const prompt = $('#home-goal').value.trim();
  const about = $('#home-about').value.trim();
  if (!prompt && !about) {
    sayHere(say, 'Type the prompt first: what should exist when it is finished?');
    $('#home-goal').focus();
    return;
  }
  if ($('#home-staff').hidden) {
    sayHere(say, 'Hire staff first: press Hire staff under the prompt (or one of the role buttons), hire at least one person, then press Lets go! again.');
    return;
  }
  const go = $('#home-go');
  go.disabled = true;
  try {
    // Lets go!: the project, then the queue plans and splits it as a project started anywhere else (a picture alone
    // is one picture step, drawn by the artist) and runs its steps.
    const r = await api('/api/projects/create', { name: $('#home-name').value, about, prompt, pm: homeAsk.pm, go: true, plan: true, ...homeExisting() });
    say.hidden = true;
    // Made: its folder is its own, so the next project starts in the workspace again unless it is ticked again (planner audit PR10).
    (/** @type {HTMLInputElement} */ ($('#home-existing'))).checked = false;
    (/** @type {HTMLInputElement} */ ($('#home-existing-path'))).value = '';
    $('#home-existing-field').hidden = true;
    $('#home-existing-say').textContent = '';
    // A TOMLIN still running older code (started before an update) makes the project but does not plan it.
    if (!r.plan) {
      sayHere(say, 'The project was made (it is in the Project planner), but TOMLIN is still running an older version that does not plan it. Close TOMLIN and open it again, then press Lets go! again.');
      return;
    }
    try {
      await app.addToQueue([{ kind: 'project', project: r.id }]);
    } catch (err) {
      sayHere(say, `The project was made (it is in the Project planner), but it was not added to the queue: ${err.message} Open it and press Make the plan.`);
      return;
    }
    sayHere(say, r.picture ? `${r.name} is in the queue: the artist draws it as one picture.` : `${r.name} is in the queue: it is planned into steps first, then each step goes to its hire.`);
    for (const id of ['#home-name', '#home-about', '#home-goal']) /** @type {HTMLInputElement} */ ($(id)).value = '';
    drawHomeAsk();
  } catch (err) {
    sayHere(say, err.message);
  } finally {
    go.disabled = false;
  }
});



// Getting started? (top of Home): 1 Hire staff, 2 Install a model, 3 Start chatting, each opening where that is done.
$('#home-start-hire').addEventListener('click', () => app.openHire?.({ page: true }));
$('#home-start-model').addEventListener('click', () => app.openModels?.());
$('#home-start-chat').addEventListener('click', () => $('#rail-new').click());
