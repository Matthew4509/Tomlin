// @ts-check
// A PC's window (press a PC in the left panel), for this PC and each linked one. Left: its photo, name, make / model and
// specifications. Right: a strip (TOMLIN, tokens, time worked, power cost), its models (search, All | Chat |
// Pictures | Hidden, sort, pages of 10), the staff on it and its most-used models (last 7 days), and folded away, the
// power figures and what its work cost against the Claude and ChatGPT APIs, per project (src/server/costs.ts, src/meter.ts).
// Everything here sits in one block: page scripts share one global scope, so no name of this file can clash.
'use strict';
{
  const dlg = $('#pc-dlg');
  const body = $('#pc-body');
  let showing = 'here';
  /** Settings > This PC: the box the models list is drawn into there (the same list as in this PC's window), and its confirm box. */
  /** @type {HTMLElement | null} */
  let page = null;
  /** @type {HTMLElement | null} */
  let pageAsk = null;
  /** @type {HTMLElement | null} */
  let pageTop = null;
  const askBox = () => (!dlg.open && pageAsk ? pageAsk : $('#pc-ask'));
  // The Updates page's section is lent to this window (Manage PC and updates): given back when the window closes.
  dlg.addEventListener('close', () => {
    app.updateInstallBack?.();
    visit++;
    // A question left open (Move, Delete) is called off with the window: it must not be waiting when the window opens again.
    const ask = /** @type {HTMLElement & { cancelAsk?: (() => void) | null }} */ ($('#pc-ask'));
    if (ask && !ask.hidden && ask.cancelAsk) {
      const cancel = ask.cancelAsk;
      ask.cancelAsk = null;
      cancel();
    }
  });
  /** The models list as you left it on this PC: the words searched, the kind shown, the order and the page. */
  const list = { q: '', cat: 'all', sort: 'name', page: 0 };
  /** What a model's row last said (a speed test that failed, a Delete refused), kept across the redraws. */
  const rowSay = {};
  /** rowSay's key: the PC and the model, so the same file here and on a linked PC (sent by its own id) keep their own lines. */
  const sayKey = (v, x) => `${v.id} ${x.id}`;
  /** A row's line: `fault` only for a fault (a refusal, a failed test), so "Deleted." and "Tuning…" are not drawn as faults. */
  const sayRow = (v, x, text, fault = false) => { rowSay[sayKey(v, x)] = { text, fault }; };
  /** Buttons at work (a tune, a move to SSD), by sayKey and kind: drawn disabled until they end, whatever redraws the list. */
  const rowBusy = new Set();
  /** Models whose last tune found a faster setup here: the row offers Use it. */
  const tuneOffer = {};
  const BIN = 'M9 3h6l1 2h4v2H4V5h4l1-2Zm-3 6h12l-1 12H7L6 9Zm4 2v8h2v-8h-2Zm4 0v8h2v-8h-2Z';
  const PC_PICTURE = 'M3 4h18a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM2 14h20M12 17v4M7 21h10';
  const GBs = n => `${(n / 2 ** 30).toFixed(n >= 10 * 2 ** 30 ? 0 : 1)} GB`;

  const tokens = n => (n >= 1e6 ? `${(n / 1e6).toLocaleString('en-GB', { maximumFractionDigits: 2 })} M` : n.toLocaleString('en-GB'));
  const money = x => (x === null || x === undefined ? null : x === 0 ? 'US$0' : x >= 0.01 ? `US$${x.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : `US$${Number(x.toPrecision(2))}`);
  function span(seconds) {
    const s = Math.max(0, Math.round(seconds));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d) return `${d} day${d === 1 ? '' : 's'} ${h} h`;
    if (h) return `${h} h ${m} min`;
    if (m) return `${m} min`;
    return `${s} s`;
  }
  /** Prompt tokens (new and cached together, as an API counts them), with the cached part, then the written ones. */
  const readWritten = t => `${tokens(t.in + t.cached)}${t.cached ? ` (${tokens(t.cached)} cached)` : ''} / ${tokens(t.out)}`;
  app.readWritten = readWritten;
  app.money = money;
  app.span = span;
  const when = iso => new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

  function say(text, fault = false) {
    const p = $('#pc-said');
    p.textContent = text;
    p.hidden = !text;
    p.classList.toggle('fault-line', fault);
    // It sits below the window's fold: a Save with nothing to see looks dead.
    if (text) p.scrollIntoView({ block: 'nearest' });
  }

  /**
   * Each opening of the window (and each closing): a button's answer that comes after the window was closed, or opened
   * for another PC, is neither said nor drawn. Without it a late answer drew a linked PC into Settings > This PC.
   */
  let visit = 0;
  const stillAt = id => {
    const mine = visit;
    return () => mine === visit && dlg.open && showing === id;
  };
  /**
   * Draws the answer to a change made in the window (`asked`, already sent) only while the window still shows the PC it
   * was made for: a late answer never redraws another PC's window, nor Settings > This PC with the window shut.
   */
  async function drawWhen(id, asked) {
    const still = stillAt(id);
    const r = await asked;
    if (still()) draw(r);
    return r;
  }
  /**
   * Whether Free its memory is offered for a linked PC, by one rule for its window and its Network card (home.js): it
   * answers, its owner has not logged off, it does not only keep backups, it knows how (when it says what it can do),
   * and something is loaded there: a model of its list, or one its hello names that it does not lend.
   */
  app.freeOffered = pc => !!pc.answers && !pc.away && !pc.backupsOnly && (!Array.isArray(pc.can) || pc.can.includes('tune')) && !!pc.loaded;
  /** Each load's turn: an answer for a PC no longer shown (another opened, or this one opened again) is not drawn. */
  let turn = 0;
  /**
   * Read again after a change: the PC in the window while it is open; with it shut, this PC (Settings > This PC is the
   * only place drawn then, and it is this PC's), never the last PC the window showed.
   */
  const loadShown = () => load(dlg.open ? showing : 'here');
  /** `fresh`: the window was just opened. A linked PC's is drawn at once from what it said last, then from its answer now. */
  async function load(id, fresh = false) {
    if (id !== showing) Object.assign(list, { q: '', cat: 'all', sort: 'name', page: 0 });
    showing = id;
    const onPage = !dlg.open && page;
    const mine = ++turn;
    const quick = fresh && id !== 'here' && !onPage;
    let drawn = false;
    try {
      // A PC that is off took over 10 s to say so, with the window stuck on "Reading…": now what it said last shows at once.
      if (quick) {
        const was = await api(`/api/pc?id=${encodeURIComponent(id)}&quick=1`);
        if (mine !== turn) return;
        draw(was);
        drawn = true;
      }
      const v = await api(`/api/pc?id=${encodeURIComponent(id)}`);
      if (mine !== turn) return;
      draw(v);
    } catch (e) {
      if (mine !== turn) return;
      // Drawn already from what it said last: that stays, and the line under it says why it was not read again.
      if (drawn) return say(e.message, true);
      (onPage ? /** @type {HTMLElement} */ (page) : body).replaceChildren(el('p', { class: 'fault', text: e.message }));
      return;
    }
    if (id !== 'here' || onPage) return;
    installBox.replaceChildren(el('h3', { text: 'Install' }), el('p', { class: 'hint', text: 'Checking the install…' }));
    try {
      install = await api('/api/install');
      drawInstall();
    } catch (e) {
      installBox.replaceChildren(el('h3', { text: 'Install' }), el('p', { class: 'fault', text: e.message }));
    }
  }

  // ---- This PC's install (My PC only): Repair install, Shortcut to desktop, Start on start up (src/server/install.ts) ----
  /** @type {any} */
  let install = null;
  /** @type {any} */
  let thisPc = null; // this PC's window data (version, build, tokens), for the Updates and Install tiles
  const installBox = el('div', { class: 'pc-install' });

  /** "Start when this PC starts", as the tick in Network saves it (a node asks for the app lock PIN). */
  async function setStart(on) {
    let appPin;
    for (;;) {
      try {
        await api('/api/share', appPin === undefined ? { autostart: on } : { autostart: on, appPin });
        return true;
      } catch (e) {
        if (!e.data?.needAppPin || typeof askAppPin !== 'function') throw e;
        appPin = await askAppPin(appPin === undefined ? '' : e.message);
        if (appPin === null) return false;
      }
    }
  }

  /** @param {any} [result] */
  function drawInstall(result = null) {
    const s = install;
    if (!s?.windows) return installBox.replaceChildren();
    /** @type {HTMLElement[]} */
    const parts = [el('h3', { text: 'Install' })];
    const dateOf = iso => (iso ? new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
    if (!s.installed || s.outside) {
      parts.push(el('p', {
        text: !s.installed ? `Not installed: TOMLIN runs from ${s.here}.`
          : `This TOMLIN runs from a folder (${s.here}), not from the install in ${s.root}${s.current ? `, which has ${s.current.version}` : ''}. Updates from linked PCs reach the copy that runs, so the install stays behind.`,
      }));
    }
    if (result) {
      if (result.done.length) parts.push(el('p', { text: 'Repaired:' }), el('ul', { class: 'pc-repair' }, ...result.done.map(t => el('li', { text: t }))));
      if (result.failed.length) parts.push(el('p', { class: 'fault-line', text: 'Not repaired:' }), el('ul', { class: 'pc-repair' }, ...result.failed.map(t => el('li', { text: t }))));
      if (!result.done.length && !result.failed.length) parts.push(el('p', { text: 'Nothing needed repairing.' }));
    } else if (s.steps.length) parts.push(el('p', { text: 'Repair install would:' }), el('ul', { class: 'pc-repair' }, ...s.steps.map(t => el('li', { text: t }))));
    for (const l of (result ?? s).left) parts.push(el('p', { class: 'hint', text: l }));
    const nothingToRepair = !result && s.installed && !s.steps.length && !s.left.length;

    const busy = (btn, text) => {
      btn.disabled = true;
      btn.textContent = text;
    };
    const repair = el('button', { class: 'btn primary', type: 'button', text: 'Repair install' });
    repair.addEventListener('click', async () => {
      busy(repair, 'Repairing…');
      say('');
      try {
        const r = await api('/api/install/repair', {});
        install = r.state;
        drawInstall(r.result);
      } catch (e) {
        say(e.message, true);
        drawInstall();
      }
    });
    const deskThere = !!s.desktop?.there;
    const desk = el('button', { class: 'btn', type: 'button', text: 'Install desktop shortcut', disabled: deskThere });
    desk.addEventListener('click', async () => {
      busy(desk, 'Making it…');
      try {
        const r = await api('/api/install/desktop', {});
        install = r.state;
        say('The shortcut is on the desktop.');
      } catch (e) {
        say(e.message, true);
      }
      drawInstall(result);
    });
    const start = el('button', { class: 'btn', type: 'button', text: s.autostart ? 'Cancel start on PC start up' : 'Start on start up' });
    start.addEventListener('click', async () => {
      busy(start, 'Saving…');
      try {
        if (await setStart(!s.autostart)) {
          install = await api('/api/install');
          say(install.autostart ? 'TOMLIN starts when this PC starts.' : 'TOMLIN no longer starts when this PC starts.');
        }
      } catch (e) {
        say(e.message, true);
      }
      drawInstall(result);
    });
    // Each button with its state beside it: "✓ Already installed" instead of a sentence about what is not done.
    const done = (on, text) => (on ? el('span', { class: 'pc-done', text: `✓ ${text}` }) : null);
    parts.push(
      el('div', { class: 'pc-install-row' }, repair, nothingToRepair ? el('span', { class: 'hint', text: 'Nothing to repair' }) : null),
      el('div', { class: 'pc-install-row' }, desk, done(deskThere, 'Already installed')),
      el('div', { class: 'pc-install-row' }, start, done(s.autostart, 'Already on')),
      // The one place for what linked PCs may do here (cluster use too), on This PC: opened from here as well.
      el('div', { class: 'pc-install-row' }, el('button', { class: 'btn', type: 'button', text: 'Sharing and cluster permissions', onclick: () => { dlg.close(); app.openSharePermissions?.(); } }), el('span', { class: 'hint', text: 'What linked PCs may do on this PC' })));
    // Under the buttons: where, when, and the work it has done.
    const out = thisPc?.meter?.total?.out;
    const facts = [['Install location', s.installed ? s.root : s.here], ['Installed', dateOf(s.installedOn)], ['Tokens generated', out != null ? tokens(out) : '']].filter(f => f[1]);
    parts.push(el('dl', { class: 'pc-install-facts' }, ...facts.flatMap(([k, x]) => [el('dt', { text: k }), el('dd', { text: x })])));
    if (s.canSwitch) {
      const go = el('button', { class: 'btn', type: 'button', text: 'Start the installed one now' });
      go.addEventListener('click', async () => {
        busy(go, 'Starting it…');
        try {
          await api('/api/install/switch', {});
          say('This TOMLIN is closing, and the installed TOMLIN starts by the clock. Its own window opens when it is ready; close this one.');
        } catch (e) {
          say(e.message, true);
          drawInstall(result);
        }
      });
      parts.push(el('div', { class: 'team-actions' }, go), el('p', { class: 'hint', text: 'This TOMLIN (started from a folder) closes, and the installed one takes over: from then on, updates from linked PCs reach the install.' }));
    }
    // The left half: updates (the button, then the version and when it was last updated); the right half: the install.
    // Updates are done right here: the Updates page's own section (Check for updates, Update via zip, Update now) sits in this tile.
    const updHost = el('div', { class: 'pc-update-host' });
    const upFacts = [['Version', thisPc ? `TOMLIN ${thisPc.version}${thisPc.build ? `, build ${thisPc.build}` : ''}` : s.version], ['Last updated', dateOf(s.updatedOn)]].filter(f => f[1]);
    const updates = el('div', { class: 'pc-manage-tile' }, el('h3', { text: 'Updates' }),
      updHost,
      el('dl', { class: 'pc-install-facts' }, ...upFacts.flatMap(([k, x]) => [el('dt', { text: k }), el('dd', { text: x })])));
    installBox.replaceChildren(el('div', { class: 'pc-manage-tiles' }, updates, el('div', { class: 'pc-manage-tile' }, ...parts)));
    app.updateInstallInto?.(updHost);
  }

  /** One table row: the project, its tokens and working time, then power and each API, the least of them marked. */
  function costRow(name, t, c, apis, strong = false) {
    const all = [c.power, ...c.apis.map(a => a.cost)].filter(x => x !== null);
    const least = all.length > 1 && (t.in || t.cached || t.out) ? Math.min(...all) : null;
    const cell = x => el('td', { class: 'num' }, x === null ? el('span', { class: 'hint', text: '—' }) : x === least ? el('strong', { text: `${money(x)} (least)` }) : money(x));
    return el('tr', { class: strong ? 'pc-total' : '' },
      el('th', { scope: 'row', text: name }),
      el('td', { class: 'num', text: readWritten(t) }),
      el('td', { class: 'num', text: t.ms ? span(t.ms / 1000) : '—' }),
      cell(c.power),
      ...apis.map(a => cell(c.apis.find(x => x.id === a.id)?.cost ?? null)));
  }

  /** The PC as you know it (src/pcprofile.ts): its photo, what you call it, and its make and model. */
  function profileBlock(v) {
    const p = v.profile;
    const pic = p.photo ? el('img', { class: 'pc-photo-img', src: p.photo, alt: `Photo of ${v.name}` }) : el('span', { class: 'pc-photo-none', 'aria-hidden': 'true', text: 'PC' });
    const file = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: true });
    const change = el('button', { class: 'btn quiet', type: 'button', text: p.photo ? 'Change photo' : 'Add a photo' });
    const remove = p.photo ? el('button', { class: 'btn quiet', type: 'button', text: 'Remove photo' }) : null;
    const saved = async (path, body, words) => {
      const still = stillAt(v.id);
      try {
        await drawWhen(v.id, api(path, body));
        await app.loadFaces?.();
        if (still()) say(words);
      } catch (e) {
        if (!still()) return;
        say(e.message, true);
        draw(v);
      }
    };
    change.addEventListener('click', () => file.click());
    file.addEventListener('change', async () => {
      const f = /** @type {FileList} */ (file.files)[0];
      if (!f) return;
      if (f.size > 15 * 2 ** 20) return say(`That photo is ${Math.round(f.size / 2 ** 20)} MB; the most it takes is 15 MB. Pick a smaller one, or take it again at a lower size.`, true);
      change.disabled = true;
      change.textContent = 'Saving…';
      let image;
      try {
        image = await new Promise((ok, no) => {
          const r = new FileReader();
          r.onload = () => ok(r.result);
          r.onerror = () => no(new Error('That file could not be read. Try another photo.'));
          r.readAsDataURL(f);
        });
      } catch (e) {
        say(e.message, true);
        return draw(v);
      }
      await saved('/api/pc/photo', { id: v.id, image }, 'Photo saved. It shows beside this PC in the left panel.');
    });
    remove?.addEventListener('click', () => saved('/api/pc/photo', { id: v.id, image: null }, 'Photo removed.'));
    const name = el('input', { type: 'text', maxlength: '40', value: p.name, placeholder: 'for example Study laptop, Gaming PC', autocomplete: 'off' });
    const model = el('input', { type: 'text', maxlength: '60', value: p.model, placeholder: 'for example Dell OptiPlex 9020, HP Z240', autocomplete: 'off' });
    const form = el('form', { class: 'pc-profile-form' },
      el('label', { class: 'field' }, el('span', { text: 'Name' }), name),
      el('label', { class: 'field' }, el('span', { text: 'Make / model' }), model),
      el('div', { class: 'team-actions' }, el('button', { class: 'btn', type: 'submit', text: 'Save' })),
      el('p', { class: 'hint', text: v.here ? 'Shown in the left panel in place of "My PC". Only this PC keeps them.' : `Shown in the left panel in place of "${v.ownName}" (the name it gives itself, which stays as it is there). Only this PC keeps them.` }));
    form.addEventListener('submit', e => {
      e.preventDefault();
      saved('/api/pc/profile', { id: v.id, name: name.value, model: model.value }, 'Saved.');
    });
    return el('div', { class: 'pc-profile' }, el('div', { class: 'pc-photo' }, pic, el('div', { class: 'pc-photo-buttons' }, change, remove), file), form);
  }

  // ---- Its models: search, All | Chat | Pictures | Hidden, sort, pages of 10 ----

  const PAGE = 10;
  const CAT_WORD = { all: 'All', chat: 'Chat', image: 'Pictures', hidden: 'Hidden' };
  /** This PC's models after Hide, Unhide or Delete: the window and every list a model is picked from read them again. */
  async function modelsChanged() {
    if (typeof modelListsChanged === 'function') modelListsChanged();
    else loadModels().catch(() => undefined);
    await loadShown();
  }

  /** One model's row: its name, the memory it needs and its file, its state, and (this PC) Test speed, Hide and Delete. */
  function modelRow(v, x) {
    const state = x.busy ? (x.kind === 'image' ? 'Drawing now' : 'Answering now') : x.loaded ? (v.here ? 'In use' : 'Loaded there') : x.ollama ? 'Kept by Ollama' : x.hidden ? 'Hidden' : '';
    const facts = [x.kind === 'image' ? 'Pictures' : 'Chat', !v.here && x.speed?.expect ? app.speedTk(x.speed.expect) : '', x.need ? `needs about ${GBs(x.need)}` : ''].filter(Boolean).join(' · ');
    const said = rowSay[sayKey(v, x)];
    // On show: Test speed. Behind the "…": everything done less often.
    const acts = [];
    const more = [];
    if (v.here) {
      // The speed tile: the button on top (Re-test once it has been tested), a line, then the speed in green.
      if (x.kind === 'chat') {
        const test = app.speedLink(`model:${x.id}`, msg => { sayRow(v, x, msg, true); again(v); }, ok => {
          if (ok) delete rowSay[sayKey(v, x)];
          loadShown();
        }, x.speed?.test ? 'Re-test speed' : 'Test speed');
        acts.push(el('span', { class: 'pc-speed' }, test, x.speed?.expect > 0 ? el('span', { class: 'pc-speed-fig', text: app.speedTk(x.speed.expect) }) : null));
      }
      const hide = el('button', { class: 'link', type: 'button', text: x.hidden ? 'Unhide' : 'Hide', title: x.hidden ? 'Show it again where a model is picked' : 'Keep it (and its speed tests) but leave it out where a model is picked' });
      hide.addEventListener('click', async () => {
        hide.disabled = true;
        try {
          await api('/api/models/hide', { id: x.id, kind: x.kind, hidden: !x.hidden });
          delete rowSay[sayKey(v, x)];
        } catch (e) {
          sayRow(v, x, e.message, true);
        }
        await modelsChanged();
      });
      // Kept pressable whatever its state: pressed, it says why it cannot go now (loaded, hidden, kept by Ollama).
      const del = el('button', { class: 'icon-btn pc-bin', type: 'button', title: `Delete ${x.name} from this PC`, 'aria-label': `Delete ${x.name} from this PC` }, svgIcon(BIN, 18), el('span', { text: 'Delete' }));
      // A Move in progress: the row says so, then what became of it (the model list is read again when it ends).
      const moving = r => {
        if (r.said) sayRow(v, x, r.said);
        else {
          sayRow(v, x, r.copy ? `Copying ${x.name} to "${r.to}". It stays on this PC; the progress is under Network, Models on my other PCs.`
            : `Moving ${x.name} to "${r.to}". It stays on this PC until the copy there is checked; the progress is under Network, Models on my other PCs.`);
          app.followMove(r.transfer, async t => {
            sayRow(v, x, t.state === 'done' ? t.said : `${t.state === 'stopped' ? 'Stopped' : r.copy ? 'Not copied' : 'Not moved'}: ${t.said}`, t.state !== 'done');
            await modelsChanged();
          });
        }
        again(v);
      };
      del.addEventListener('click', async () => {
        if (x.hidden) {
          sayRow(v, x, `${x.name} is hidden, which keeps it from Delete. Unhide it first, then Delete.`, true);
          return again(v);
        }
        const pick = await app.deleteAsk(askBox(), x, { pc: 'here', text: `Delete ${x.name} from this PC? It frees ${GBs(x.bytes)} and cannot be undone.`, yes: `Delete ${x.name}` });
        if (pick === null) return;
        if (pick !== 'delete') return moving(pick);
        try {
          await api('/api/models/delete', { id: x.id, kind: x.kind });
          delete rowSay[sayKey(v, x)];
        } catch (e) {
          sayRow(v, x, e.message, true);
        }
        await modelsChanged();
      });
      // Move: copied to a linked PC, checked byte for byte there, and only then removed from this PC (src/jobrun/copies.ts moveTo).
      const move = el('button', { class: 'link', type: 'button', text: 'Move to another PC', title: `Copy ${x.name} to a linked PC, check the copy, then remove it from this PC` });
      move.addEventListener('click', async () => {
        const r = await app.moveAsk(askBox(), x);
        if (r) moving(r);
      });
      // Move on its own line; Hide at the left and Delete at the right of the next one.
      more.push(...(x.ollama ? [] : [move]), el('span', { class: 'pc-more-row' }, hide, del));
    } else {
      // A linked PC's model: deleted over the link, so a PC nobody sits at can be kept tidy. That PC's own tick ("Accept
      // models from linked PCs") decides, and it refuses a hidden or loaded model, saying why in its own words.
      const del = el('button', { class: 'icon-btn pc-bin', type: 'button', title: `Delete ${x.name} from "${v.name}"`, 'aria-label': `Delete ${x.name} from ${v.name}` }, svgIcon(BIN, 18), el('span', { text: 'Delete' }));
      del.addEventListener('click', async () => {
        if ((await app.deleteAsk(askBox(), x, { pc: v.id, text: `Delete ${x.name} from "${v.name}"? It frees ${GBs(x.bytes)} there and cannot be undone: it would have to be sent again.`, yes: `Delete ${x.name}` })) !== 'delete') return;
        // That PC asks its own app lock PIN, as for an update: asked here, and again after a wrong one.
        let nodePin;
        for (;;) {
          try {
            const r = await api('/api/network/model-remove', nodePin === undefined ? { pc: v.id, id: x.id, kind: x.kind } : { pc: v.id, id: x.id, kind: x.kind, nodePin });
            sayRow(v, x, r.said || 'Deleted.');
            break;
          } catch (e) {
            if (e.data?.needNodePin && typeof askAppPin === 'function') {
              nodePin = await askAppPin(nodePin === undefined ? '' : e.message, v.name, { button: 'Delete', about: `Deleting a model on another PC needs the PIN (or password) that opens TOMLIN on "${v.name}", typed here for this delete. It is checked there and not kept here.` });
              if (nodePin !== null) continue;
            }
            sayRow(v, x, e.message, true);
            break;
          }
        }
        await modelsChanged();
      });
      more.push(del);
    }
    // Find the fastest setup: a chat model here, or one a linked PC lends (that PC runs the test on itself).
    if (x.kind === 'chat' && !x.ollama) more.unshift(app.finderButton(v.here ? x.id : `remote:${v.id}:${x.id}`, { name: x.name, pcName: v.name, link: true }));
    // Tune: threads, batch and cache tried one at a time for 2 minutes, the fastest kept as its speed record (this PC only).
    if (v.here && x.kind === 'chat' && !x.ollama) more.splice(1, 0, tuneButton(v, x));
    return el('li', { class: `pc-model${x.hidden ? ' hidden-model' : ''}` },
      el('span', { class: 'pc-model-text' },
        el('strong', {}, x.name, v.here && x.disk?.hdd ? el('span', { class: 'pc-hdd', title: `On ${x.disk.drive}, a hard disk: it loads slower than from an SSD`, text: 'HDD' }) : null),
        el('span', { class: 'hint', text: facts || 'Size not known' }),
        // Its speed record on this PC (or the linked PC's own), from the one record kept there.
        x.kind === 'chat' ? app.recordLine?.(x.record, v.here ? 'this PC' : `"${v.name}"`) ?? null : null),
      state ? el('span', { class: `pc-model-state${x.loaded || x.busy ? ' on' : ''}`, text: state }) : null,
      acts.length || more.length ? el('span', { class: 'pc-model-acts' }, ...acts,
        more.length ? el('details', { class: 'pc-model-more' }, el('summary', { 'aria-label': `More for ${x.name}`, title: 'Find the fastest setup, Hide, Move, Delete', text: '…' }), el('span', { class: 'pc-model-more-list' }, ...more)) : null) : null,
      x.staffNote ? el('p', { class: 'hint pc-model-staff', text: x.staffNote }) : null,
      // One row for a model found twice (src/server/thispc.ts copiesWords); a split model with a part missing says so.
      x.copiesNote ? el('p', { class: 'hint pc-model-staff', text: x.copiesNote }) : null,
      x.incomplete ? el('p', { class: 'hint fault-line pc-model-staff', text: x.incomplete }) : null,
      diskLine(v, x),
      said ? el('p', { class: `hint${said.fault ? ' fault-line' : ''} pc-model-said`, role: 'status', text: said.text }) : null,
      v.here && tuneOffer[x.id] ? useTunedButton(v, x) : null);
  }

  /** Tune settings: up to 2 minutes of tries (plus loading), then what it found in the row's line. */
  function tuneButton(v, x) {
    const busy = `${sayKey(v, x)} tune`;
    const b = el('button', { class: 'link', type: 'button', disabled: rowBusy.has(busy), text: 'Tune settings (2 min)', title: 'Tries other threads, batch and cache settings one at a time for 2 minutes, keeps the faster each time, and keeps the figures as its speed record. Not while a model answers or this PC lends to another.' });
    b.addEventListener('click', async () => {
      b.disabled = true;
      rowBusy.add(busy);
      sayRow(v, x, `Tuning ${x.name}: about 2 minutes of tries, plus loading it each time. It is put back as it was at the end.`);
      again(v);
      try {
        const r = await api('/api/speed/tune', { model: x.id });
        sayRow(v, x, r.said);
        if (r.better) tuneOffer[x.id] = true;
        else delete tuneOffer[x.id];
      } catch (e) {
        sayRow(v, x, e.message, true);
      }
      rowBusy.delete(busy);
      await loadShown();
    });
    return b;
  }

  /** Use the faster setup the last tune found: saved as the model's settings (loaded again with it if it is loaded). */
  function useTunedButton(v, x) {
    const b = el('button', { class: 'btn', type: 'button', text: 'Use the faster setup' });
    b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        sayRow(v, x, (await api('/api/speed/tune/use', { model: x.id })).said);
      } catch (e) {
        sayRow(v, x, e.message, true);
      }
      delete tuneOffer[x.id];
      await loadShown();
    });
    return el('p', { class: 'pc-model-staff' }, b);
  }

  /**
   * A model on a hard disk (Windows says so; nothing when it does not): the "HDD" mark, the line, and Move to SSD when an
   * SSD of this PC has room and the model is TOMLIN's own. With the load time when it is known. Nothing blocks a load.
   */
  function diskLine(v, x) {
    const d = v.here ? x.disk : null;
    if (!d || (!d.hdd && !d.loadSeconds)) return null;
    const time = d.loadSeconds ? `Loads in about ${span(d.loadSeconds)}${d.hdd ? ` from ${d.drive}` : ''}.` : '';
    const words = [d.hdd ? 'Move to SSD for better performance.' : '', time].filter(Boolean).join(' ');
    /** @type {HTMLButtonElement | null} */
    let go = null;
    if (d.hdd && d.ssd && d.canMove) {
      const busy = `${sayKey(v, x)} ssd`;
      const mv = go = el('button', { class: 'link', type: 'button', disabled: rowBusy.has(busy), text: `Move to SSD (${d.ssd.drive})` });
      mv.addEventListener('click', async () => {
        const yes = await askPick(askBox(), `Move ${x.name} (${GBs(x.bytes)}) from ${d.drive} (a hard disk) to ${d.ssd.drive} (an SSD)? It is copied there, checked, and only then removed from ${d.drive}.${d.ssd.newHome ? ` Models are then kept in ${d.ssd.dir}: new downloads go there too, and the models left on ${d.drive} are still used where they are.` : ''}`, [{ label: `Move to ${d.ssd.drive}`, value: 'go', danger: false }], 'Keep it here');
        if (yes !== 'go') return;
        mv.disabled = true;
        rowBusy.add(busy);
        try {
          const r = await api('/api/models/to-ssd', { id: x.id });
          sayRow(v, x, r.said);
          again(v);
          // Followed until it ends (the same move as Where models are kept: /api/models/where says how it went). A failed
          // ask is asked again (up to 5 in a row) before the move is taken to have ended: the move goes on either way.
          let missed = 0;
          const tick = async () => {
            const w = await api('/api/models/where').catch(() => null);
            if (!w && ++missed < 5) return void setTimeout(tick, 2000);
            if (w) missed = 0;
            if (w?.move?.state === 'moving') return void setTimeout(tick, 2000);
            rowBusy.delete(busy);
            sayRow(v, x, w?.move?.said || (w ? 'The move ended: Models shows where it is now.' : 'This PC stopped saying how the move goes: Models shows where the model is now.'));
            await modelsChanged();
          };
          setTimeout(tick, 2000);
        } catch (e) {
          rowBusy.delete(busy);
          sayRow(v, x, e.message, true);
          again(v);
        }
      });
    }
    return el('p', { class: `hint pc-model-staff${d.hdd ? ' pc-slow-disk' : ''}` }, words, go ? ' ' : null, go);
  }

  const listBox = el('div', { class: 'pc-models-list' });
  /** The PC whose models listBox shows now. */
  let listV = /** @type {any} */ (null);
  /** A row's late answer: the list drawn again only while it still shows that PC (with what it was last drawn from). */
  const again = v => { if (listV && listV.id === v.id) drawList(listV); };
  /** The list and its pages, drawn again on each search, filter, sort or page (the boxes above it keep the keyboard). */
  function drawList(v) {
    listV = v;
    const q = list.q.trim().toLowerCase();
    const shown = v.models.filter(x => (list.cat === 'hidden' ? x.hidden : (!x.hidden || !v.here) && (list.cat === 'all' || x.kind === list.cat)) && (!q || x.name.toLowerCase().includes(q)));
    const by = { name: (a, b) => a.name.localeCompare(b.name), size: (a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name), loaded: (a, b) => Number(b.loaded || b.busy) - Number(a.loaded || a.busy) || a.name.localeCompare(b.name) };
    shown.sort(by[list.sort]);
    const pages = Math.max(1, Math.ceil(shown.length / PAGE));
    list.page = Math.min(list.page, pages - 1);
    const from = list.page * PAGE;
    const rows = shown.slice(from, from + PAGE);
    const go = n => el('button', { class: `btn pc-page${n === list.page ? ' on' : ''}`, type: 'button', text: String(n + 1), 'aria-current': n === list.page ? 'page' : null, 'aria-label': `Page ${n + 1}`, onclick: () => { list.page = n; drawList(v); } });
    // Up to 7 page buttons: the first, the last and those around this one.
    const nums = [...Array(pages).keys()].filter(n => pages <= 7 || n === 0 || n === pages - 1 || Math.abs(n - list.page) <= 2);
    const pager = pages > 1 ? el('div', { class: 'pc-pager' },
      el('button', { class: 'btn quiet', type: 'button', text: 'Previous', disabled: list.page === 0, onclick: () => { list.page--; drawList(v); } }),
      ...nums.flatMap((n, i) => (i && n - nums[i - 1] > 1 ? [el('span', { class: 'hint', text: '…' }), go(n)] : [go(n)])),
      el('button', { class: 'btn quiet', type: 'button', text: 'Next', disabled: list.page >= pages - 1, onclick: () => { list.page++; drawList(v); } })) : null;
    const none = !v.models.length ? (v.here ? 'No models on this PC yet. Models shows which ones fit.' : v.online ? `${v.name} has no models yet. Send one there from Models.` : `${v.name} has not said which models it shares: it is off or not answering.`)
      : q ? `No ${list.cat === 'all' ? '' : `${CAT_WORD[list.cat].toLowerCase()} `}models match "${list.q.trim()}".` : `No ${CAT_WORD[list.cat].toLowerCase()} models.`;
    listBox.replaceChildren(
      rows.length ? el('ul', { class: 'pc-models' }, ...rows.map(x => modelRow(v, x))) : el('p', { class: 'hint', text: none }),
      el('div', { class: 'pc-list-foot' }, shown.length > PAGE ? el('span', { class: 'hint', text: `Showing ${from + 1} to ${from + rows.length} of ${shown.length}` }) : null, pager));
  }

  /**
   * "Free space: C: 162 GB · D: 1611 GB", above Free up space: each drive of that PC with the room it has now. A PC that
   * does not list its drives (an older TOMLIN) gives the one drive it keeps its data on; none known gives nothing.
   */
  /** One row: a drive mark, the free space (each drive, or the one an older PC reports), and Manage storage beside it. */
  function freeSpaceLine(v, manage) {
    const drives = v.drives?.length ? v.drives : [];
    const one = v.disk ?? v.diskThere;
    const words = drives.length
      ? drives.map(d => `${d.drive}${d.label ? ` ${d.label}` : ''} ${GBs(d.free)}`).join(' · ')
      : one ? GBs(one.free) : '';
    const title = drives.length ? 'Free space on each drive of this PC, as it said just now' : 'Free space on the drive it keeps its data on, as it said just now';
    const icon = typeof app.manageIcon === 'function' ? app.manageIcon('drive') : null;
    return el('div', { class: 'pc-free-space' },
      words ? el('span', { class: 'hint', title }, icon ?? '', `Free space: ${words}`) : null,
      words ? el('span', { class: 'hint pc-free-bar', 'aria-hidden': 'true', text: '|' }) : null,
      manage);
  }

  // ---- This PC: its one role (Admin, Node, Backup or Guest pass) and where its models and backups are kept ----
  // One element kept across redraws, so a folder typed and not yet kept stays typed; the figures are read again each time it is drawn.
  const here = { el: /** @type {HTMLElement | null} */ (null), share: /** @type {any} */ (null), linked: /** @type {any} */ (null), guestOnly: false, models: /** @type {any} */ (null), backups: /** @type {any} */ (null), form: /** @type {string | null} */ (null), typed: /** @type {Record<string, string>} */ ({}), said: { models: '', backups: '' }, fault: '', shareFault: '', timer: 0, wasMoving: false, moreOpen: false };

  async function readThis() {
    clearTimeout(here.timer);
    try {
      const [n, others, models, backups] = await Promise.all([api('/api/nodes'), api('/api/nodes/others').catch(() => null), api('/api/models/where').catch(() => null), api('/api/backups/where').catch(() => null)]);
      const pcs = others?.pcs ?? [];
      // Guest pass is this PC's role when every PC it is linked to let it in with a guest pass (and it is not a node).
      const guestOnly = pcs.length > 0 && pcs.every(p => p.role === 'guest');
      Object.assign(here, { share: n.share, linked: others ? pcs.filter(p => p.role !== 'guest').length : null, guestOnly, models, backups, fault: '' });
      // The role choice at the top of This PC shows Guest pass from this too (nodes.js roleSwitchShow).
      app.thisPcGuest = guestOnly;
      app.roleSwitchShow?.();
    } catch (e) {
      here.fault = e.message;
    }
    paintThis();
    const moving = here.models?.move?.state === 'moving';
    if (moving) here.timer = setTimeout(readThis, 1500);
    // The move ended: each model shows in its new place.
    else if (here.wasMoving) loadShown();
    here.wasMoving = moving;
  }

  app.permsWords = permsWords;
  // Read again once a role is picked on This PC (nodes.js rolePick), so Network backups shows or goes with it.
  app.thisPcRead = () => (here.el?.isConnected ? readThis() : undefined);
  app.roleWords = roleWords;

  function paintThis() {
    const sh = here.share;
    // In the My PC window: "This PC is" and its one role. On This PC the role is the choice at the top of the page, so
    // this part is only where things are kept: models, and other PCs' backups while this PC is a Backup.
    const title = el('h3', { id: 'pc-this-title', text: dlg.open ? 'This PC is' : 'Where this PC keeps things' });
    if (!sh) return /** @type {HTMLElement} */ (here.el).replaceChildren(title, el('p', { class: here.fault ? 'fault-line' : 'hint', text: here.fault || 'Reading…' }));
    const backup = pcRole(sh, here.guestOnly) === 'backup';
    // One role, said, not switched: Change opens This PC at the role choice.
    const roles = dlg.open
      ? el('div', { class: 'pc-roles' }, el('span', { class: 'pc-role', id: 'pc-role-line', text: roleWords(sh, here.guestOnly) }),
        el('button', { class: 'link', type: 'button', text: 'Change', title: 'Opens This PC, where its role is picked', onclick: () => { dlg.close(); app.netSection?.('node'); } }))
      : null;
    const where = (key, name, w, disabled, off) => {
      const shown = el('span', { class: 'pc-store-where' }, w ? `${w.missing ?? w.dir}${w.missing ? ' (not there now)' : w.free !== null ? `, ${GBs(w.free)} free on ${w.drive}` : ''}` : 'not known');
      const open = here.form === key && !disabled;
      const btn = el('button', { class: 'btn quiet', type: 'button', text: 'Change folder or drive', disabled, 'aria-expanded': String(open), onclick: () => openStoreForm(key) });
      const input = el('input', { type: 'text', autocomplete: 'off', placeholder: key === 'models' ? 'D:\\Tomlin\\models' : 'D:\\Tomlin\\backups', 'aria-label': `The folder to keep ${key} in`, id: `pc-store-${key}`, value: here.typed[key] ?? (w && !w.isUsual ? w.dir : '') });
      // Typed and not kept yet: drawn back (the part is drawn again on every read, each 1.5 s while models move).
      input.addEventListener('input', () => { here.typed[key] = input.value; });
      // One click per drive (FAT drives are refused, so not offered): it fills <drive>\Tomlin\<models or backups>, to keep or change.
      const fit = (w?.drives ?? []).filter(d => d.total > 0 && !/^fat/i.test(d.fs || ''));
      const drivesRow = fit.length ? el('div', { class: 'pc-store-drives', role: 'group', 'aria-label': `Drives to keep ${key} on` }, el('span', { class: 'hint', text: 'Pick a drive:' }),
        ...fit.map(d => el('button', { class: 'btn quiet', type: 'button', title: `Fills in ${d.drive}\\Tomlin\\${key}${d.removable ? ' (a removable drive: keep it plugged in)' : ''}`, text: `${d.drive}${d.label ? ` ${d.label}` : ''} · ${GBs(d.free)} free`, onclick: () => {
          input.value = `${d.drive}\\Tomlin\\${key}`;
          here.typed[key] = input.value;
          input.focus();
        } }))) : null;
      const form = open ? el('form', { class: 'pc-store-form' }, drivesRow, el('label', { class: 'field grow' }, el('span', { class: 'sr-only', text: `The folder to keep ${key} in` }), input), el('button', { class: 'btn', type: 'submit', text: `Keep ${key} here` }), w && !w.isUsual ? el('button', { class: 'btn quiet', type: 'button', text: 'Back to the usual folder', onclick: () => keepIn(key, null) }) : null) : null;
      form?.addEventListener('submit', e => {
        e.preventDefault();
        keepIn(key, input.value);
      });
      const said = here.said[key] || (disabled ? off : '');
      const toMove = key === 'models' && w?.toMove?.files ? el('p', { class: 'hint' }, `${w.toMove.files} model file${w.toMove.files === 1 ? ' is' : 's are'} still in ${w.toMove.from.join(' and ')} (${GBs(w.toMove.bytes)}). `, w.move?.state === 'moving' ? `Moving ${w.move.now || 'the models'}: ${GBs(w.move.got)} of ${GBs(w.move.bytes)}.` : el('button', { class: 'btn', type: 'button', text: 'Move them to the new folder', onclick: () => api('/api/models/move', {}).then(readThis, e => { here.said.models = e.message; paintThis(); }) })) : null;
      const kept = key === 'backups' && w && !disabled ? el('span', { class: 'hint', text: w.kept ? ` ${w.kept} linked PC${w.kept === 1 ? ' keeps' : 's keep'} backups here now.` : ' No backups kept here yet.' }) : null;
      return el('div', { class: `pc-store-row${disabled ? ' pc-store-off' : ''}` }, el('div', { class: 'pc-store-line' }, el('b', { text: name }), shown, kept, btn), form, said ? el('p', { class: 'hint', role: 'status', text: said }) : null, toMove);
    };
    // In the window only (on This PC the ticks are on the page): what linked PCs may do here, and Change opens them.
    const perms = dlg.open ? el('div', { class: 'pc-perms-row' }, el('b', { text: 'Permissions' }), el('span', { class: 'hint', id: 'pc-perms-said', text: permsWords(sh) }),
      el('button', { class: 'btn quiet', type: 'button', text: 'Change', title: 'Opens This PC at the sharing and cluster permissions', onclick: () => { dlg.close(); app.openSharePermissions?.(); } })) : null;
    // A fault reading this part shows with it.
    const fault = (dlg.open ? '' : here.shareFault) || here.fault ? el('p', { class: 'fault-line', role: 'alert', text: (dlg.open ? '' : here.shareFault) || here.fault }) : null;
    // Each kind of storage under its own heading; the backups part only while this PC is a node with Enable backups on (a
    // Backup on other PCs' cards), so a PC that keeps no one's backups shows only its models.
    const store = el('div', { class: 'pc-store' },
      el('h4', { class: 'pc-store-head', text: 'Model storage:' }),
      where('models', 'Models are kept in', here.models, false, ''),
      backup ? el('h4', { class: 'pc-store-head', text: 'Network backups:' }) : null,
      backup ? where('backups', 'Backups from other PCs are kept in', here.backups, false, '') : null);
    // The keyboard stays in the folder box (its id) with the caret where it was.
    const part = /** @type {HTMLElement} */ (here.el);
    if (!dlg.open) return keepPlace(part, () => part.replaceChildren(...[title, roles, perms, fault, store].filter(Boolean)));
    // In the My PC window (inside its "See more options for this PC" fold): the role and permissions in one half, where
    // models are kept in the other.
    keepPlace(part, () => part.replaceChildren(el('div', { class: 'pc-this-tiles' },
      el('div', { class: 'pc-this-tile' }, ...[title, roles, perms, fault].filter(Boolean)),
      el('div', { class: 'pc-this-tile' }, store))));
  }

  /** Keeps models or backups in `dir` (null: the usual folder), and says how it went in the row. */
  async function keepIn(key, dir) {
    try {
      const w = await api(`/api/${key}/where`, { dir });
      here.said[key] = w.said ?? '';
      here.form = null;
      delete here.typed[key];
    } catch (e) {
      here.said[key] = e.message;
    }
    await readThis();
  }

  /** Opens the folder box of one row ("models" or "backups"), and puts the cursor in it. */
  function openStoreForm(key) {
    here.form = here.form === key ? null : key;
    here.said[key] = '';
    delete here.typed[key];
    paintThis();
    if (here.form) /** @type {HTMLElement} */ (here.el).scrollIntoView({ block: 'nearest' });
    document.getElementById(`pc-store-${key}`)?.focus();
  }

  function thisPcPart() {
    if (!here.el) here.el = el('section', { class: 'pc-part pc-card-part pc-this', 'aria-labelledby': 'pc-this-title' });
    // A refusal said for a press made before is not carried into the next place this part is shown.
    here.shareFault = '';
    if (!here.share) paintThis();
    readThis();
    return /** @type {HTMLElement} */ (here.el);
  }

  function modelsPart(v) {
    const count = k => v.models.filter(x => (k === 'hidden' ? x.hidden : (!x.hidden || !v.here) && (k === 'all' || x.kind === k))).length;
    const cats = ['all', 'chat', 'image', ...(v.here && v.models.some(x => x.hidden) ? ['hidden'] : [])];
    if (!cats.includes(list.cat)) list.cat = 'all';
    const search = el('input', { type: 'search', class: 'pc-search', placeholder: 'Search models', 'aria-label': 'Search models', autocomplete: 'off', value: list.q });
    search.addEventListener('input', () => {
      list.q = search.value;
      list.page = 0;
      drawList(v);
    });
    const shelf = el('div', { class: 'g-shelves pc-cats', role: 'group', 'aria-label': 'Show' }, ...cats.map(k => el('button', { class: 'g-shelf', type: 'button', 'aria-pressed': String(list.cat === k), text: `${CAT_WORD[k]} (${count(k)})`, onclick: e => {
      list.cat = k;
      list.page = 0;
      for (const b of shelf.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
      drawList(v);
    } })));
    const sort = el('select', { 'aria-label': 'Sort the models' }, el('option', { value: 'name', text: 'Name' }), el('option', { value: 'size', text: 'Size, largest first' }), el('option', { value: 'loaded', text: 'In use first' }));
    sort.value = list.sort;
    sort.addEventListener('change', () => {
      list.sort = sort.value;
      drawList(v);
    });
    drawList(v);
    const shown = v.here ? v.models.filter(x => !x.hidden).length : v.models.length;
    // Search, filters and sort are for a long list: with a few models they are clutter. A hidden model still needs its filter.
    const many = v.models.length > 6;
    const add = v.here ? el('button', { class: 'btn', type: 'button', text: 'Get a model', onclick: () => { dlg.close(); app.openModels?.(); } }) : null;
    // Manage storage: Model storage opened on this PC (each drive with its models, copies on two of its drives, Move between
    // them), with Free up space (the models used least, src/cleanup.ts) one press away there.
    const free = el('button', { class: 'link', type: 'button', text: 'Manage storage', title: `Each drive of ${v.here ? 'this PC' : v.name} with its models: spot copies, move models between drives, or free up space`, onclick: () => app.openModelStore?.({ pc: v.here ? 'here' : v.id }) });
    // This PC's list starts folded away (the roles and where things are kept come first); a linked PC's window shows it as before.
    const fold = v.here;
    const open = !fold || foldsOpen.models === true;
    const toggle = fold ? el('button', { class: 'btn quiet pc-models-toggle', type: 'button', text: open ? 'Hide models' : 'Show models', 'aria-expanded': String(open), 'aria-controls': 'pc-models-body' }) : null;
    // Where new models go is chosen in the part above (Models: Change folder or drive); this button takes you there.
    const change = v.here ? el('button', { class: 'btn', type: 'button', text: 'Change folder or drive', title: 'Where new models are kept on this PC', onclick: () => openStoreForm('models') }) : null;
    const listBody = el('div', { class: 'pc-models-body', id: 'pc-models-body', hidden: !open },
      many ? search : null,
      many ? el('div', { class: 'pc-tools' }, shelf, el('label', { class: 'pc-sort' }, 'Sort ', sort)) : cats.includes('hidden') ? el('div', { class: 'pc-tools' }, shelf) : null,
      listBox);
    toggle?.addEventListener('click', () => {
      listBody.hidden = !listBody.hidden;
      foldsOpen.models = !listBody.hidden;
      toggle.textContent = listBody.hidden ? 'Show models' : 'Hide models';
      toggle.setAttribute('aria-expanded', String(!listBody.hidden));
    });
    // The buttons share one row; under it, the free space with Manage storage beside it: long words never push a button down.
    return el('section', { class: 'pc-part pc-card-part' },
      el('div', { class: 'pc-part-head' }, el('h3', { title: 'Memory needed is an estimate (a chat model with an 8K context).', text: `Models (${shown})` }), toggle, el('div', { class: 'pc-free-actions' }, change, add)),
      freeSpaceLine(v, free),
      listBody);
  }

  // ---- Who works on it, and its most-used models (last 7 days) ----

  function peoplePart(v) {
    // A hire's row opens their own window (New chat, Edit staff, their recent chats with Resume chat), over this one.
    const talk = s => app.openPerson?.(`staff:${s.id}`, s.name);
    const rows = v.staff.map(s => {
      const li = el('li', { class: 'pc-person', role: 'button', tabindex: '0', title: `Chat with ${s.name}: New chat, or resume one of theirs`, onclick: () => talk(s), onkeydown: e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); talk(s); } } },
        app.avatar ? app.avatar(`staff:${s.id}`, initials(s.name)) : el('span', { class: 'rail-avatar', 'aria-hidden': 'true', text: initials(s.name) }),
        el('strong', { text: s.name }),
        el('span', { class: 'hint', text: s.role }),
        el('span', { class: 'pc-test-mark hint', 'data-staff': s.id, hidden: true, text: 'Speed test running' }),
        el('span', { class: 'pc-num', text: s.ms ? span(s.ms / 1000) : '—' }));
      // Set through the style property: the page's security policy ignores a style attribute.
      if (app.openPerson) li.style.cursor = 'pointer';
      return li;
    });
    const hire = el('button', { class: 'btn', type: 'button', text: 'Hire staff here', onclick: () => {
      dlg.close();
      app.openHire?.({ pc: v.id });
    } });
    return el('section', { class: 'pc-part pc-card-part' },
      el('div', { class: 'pc-part-head' }, el('h3', { title: 'Time worked, last 7 days', text: `Staff on this PC (${v.staff.length})` }), hire),
      rows.length ? el('ul', { class: 'pc-people' }, ...rows) : el('p', { class: 'hint', text: 'Nobody works on this PC yet.' }),
      rows.length && app.openPerson ? el('p', { class: 'hint', text: 'Press a name to start a chat with them, or resume one.' }) : null);
  }

  function topPart(v) {
    const most = Math.max(1, ...v.top.map(x => x.ms));
    const rows = v.top.map(x => {
      const bar = el('span', { class: 'pc-bar-fill' });
      // Set through the style property: the page's security policy ignores a style attribute.
      bar.style.width = `${Math.max(2, (x.ms / most) * 100).toFixed(1)}%`;
      return el('li', { class: 'pc-top' },
        el('span', { class: 'pc-top-name', text: x.name }),
        el('span', { class: 'pc-bar', role: 'img', 'aria-label': `${x.name}: ${span(x.ms / 1000)} in ${x.answers} answer${x.answers === 1 ? '' : 's'}` }, bar),
        el('span', { class: 'pc-num', text: x.ms ? span(x.ms / 1000) : `${x.answers} ans.`, title: `${x.answers} answer${x.answers === 1 ? '' : 's'}` }));
    });
    return el('section', { class: 'pc-part' },
      el('div', { class: 'pc-part-head' }, el('h3', { text: 'Most-used models' }), el('span', { class: 'hint', text: 'Last 7 days' })),
      rows.length ? el('ul', { class: 'pc-tops' }, ...rows) : el('p', { class: 'hint', text: 'Nothing counted yet. Each answer from now on is counted here, for whoever it was for. Pictures are not counted.' }));
  }

  /**
   * The warning sign at the top right of a PC's head: shown when today's log of that PC has warnings (src/pcwarnings.ts),
   * with how many. Pressed, a window says what each kind means and what to try, and lists the newest 10; Open the log
   * opens the Log fold of this window. `logFold` gives that fold once it is drawn.
   */
  function pcWarnSign(v, logFold) {
    const count = el('span', { class: 'pc-warn-n' });
    const sign = el('button', { class: 'btn quiet pc-warn', type: 'button', hidden: true, 'aria-label': `Warnings on ${v.name}` },
      // A triangle with its mark cut out (team.js svgIcon fills it).
      svgIcon('M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z', 18),
      count);
    /** @type {{ lines: { at: string, level: string, text: string }[], kinds: { title: string, means: string, count: number }[], total: number, off?: boolean } | null} */
    let got = null;
    api(`/api/pc/warnings?pc=${encodeURIComponent(v.here ? 'here' : v.id)}`).then(w => {
      got = w;
      if (!w.total) return;
      count.textContent = String(w.total);
      sign.setAttribute('aria-label', `${w.total} warning${w.total === 1 ? '' : 's'} on ${v.name}`);
      sign.title = `${w.total} warning${w.total === 1 ? '' : 's'} in today's log: ${w.kinds.map(k => k.title.toLowerCase()).join('; ')}. Press to see what they mean.`;
      sign.hidden = false;
    }).catch(() => undefined);
    sign.addEventListener('click', () => {
      if (!got) return;
      const box = el('dialog', { class: 'help pc-warn-dlg', 'aria-labelledby': 'pc-warn-title' });
      const close = () => { box.close(); box.remove(); };
      // A linked PC's window: Download report (.zip) for that PC alone (chatview.js app.downloadReport, src/reportzip.ts).
      const zipSaid = el('p', { class: 'hint', role: 'status', text: 'The zip holds a summary and the last 5 days of logs from this linked PC, with names and addresses taken out. Open it to check before you share it.' });
      const zip = el('button', { class: 'btn', type: 'button', text: 'Download report (.zip)', onclick: async () => {
        zip.disabled = true;
        try {
          await app.downloadReport({ pc: v.id }, text => { zipSaid.textContent = text; });
        } finally {
          zip.disabled = false;
        }
      } });
      box.append(el('div', { class: 'help-body' },
        el('div', { class: 'dlg-top' }, el('h2', { id: 'pc-warn-title', text: `Warnings on "${v.name}" today` }),
          el('button', { class: 'btn quiet dlg-x', type: 'button', text: '✕', title: 'Close', 'aria-label': 'Close', onclick: close })),
        ...got.kinds.map(k => el('section', { class: 'pc-warn-kind' },
          el('h3', { text: `${k.title} (${k.count})` }),
          el('p', { text: k.means }))),
        el('h3', { text: got.total > got.lines.length ? `The newest ${got.lines.length} of ${got.total}` : 'Each one, newest first' }),
        el('ul', { class: 'pc-warn-lines' }, ...got.lines.map(l => el('li', { class: l.level === 'ERROR' ? 'is-error' : '' },
          el('span', { class: 'pc-warn-at', text: l.at }), ' ', el('span', { text: l.text })))),
        el('div', { class: 'team-actions' },
          // This PC's window has no Log fold (its log is in Settings): the button is for a linked PC's window.
          v.here ? null : el('button', { class: 'btn', type: 'button', text: 'Open the log', onclick: () => {
            close();
            const f = logFold();
            if (f) { f.open = true; f.scrollIntoView({ block: 'start' }); }
          } }),
          v.here ? null : zip,
          el('button', { class: 'btn primary', type: 'button', text: 'Close', onclick: close })),
        v.here ? null : zipSaid));
      box.addEventListener('cancel', close);
      document.body.append(box);
      box.showModal();
    });
    return sign;
  }

  /** Its photo, or a computer. */
  function pcPicture(v) {
    if (v.profile.photo) return el('img', { class: 'pc-head-pic', src: v.profile.photo, alt: `Photo of ${v.name}` });
    const pic = svgIcon(PC_PICTURE, 56);
    const line = /** @type {SVGPathElement} */ (pic.querySelector('path'));
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', 'currentColor');
    line.setAttribute('stroke-width', '1.4');
    line.setAttribute('stroke-linecap', 'round');
    line.setAttribute('stroke-linejoin', 'round');
    pic.classList.add('pc-head-pic');
    return pic;
  }

  /** Its name in the title: this PC's, or a linked PC's as the left panel names it (with the words telling twins apart). */
  const pcTitle = v => (v.here ? v.name : app.pcLabel?.(v.id) ?? v.name);

  /** A stick's NVIDIA driver, short, for the line under its name (src/nvstate.ts; its window says what to do). */
  const NV_SHORT = { building: 'NVIDIA card, its driver being built', secureboot: 'NVIDIA card, not used: Secure Boot is on', failed: 'NVIDIA card, its driver build failed', offline: 'NVIDIA card, its driver not fetched yet' };

  /** What it is, in one line: processor, memory, graphics card. */
  const specLine = v => {
    const m = v.memory;
    // The card TOMLIN uses there (the strongest: src/hardware.ts strongestFirst); "and N more" when it has others.
    const more = Math.max(0, (m?.cards?.list?.length ?? 0) - 1);
    const card = m?.gpu && !m.gpu.shared && m.gpu.total ? `${(m.gpu.name ?? 'graphics card').replace(/^(NVIDIA|AMD)\s+(?!card\b)/i, '')} with ${GBs(m.gpu.total)}${more ? ` and ${more} more card${more === 1 ? '' : 's'}` : ''}` : NV_SHORT[m?.nvidia] ?? (m?.noDriver ? 'NVIDIA card without its driver' : m?.ram?.total ? 'no graphics card' : '');
    const cpu = v.cpu?.name?.replace(/\(R\)|\(TM\)|\bCPU\b|@.*$/g, '').replace(/^Intel\s+Core\s+/i, '').replace(/\s+/g, ' ').trim();
    return [cpu, m?.ram?.total ? `${GBs(m.ram.total)} of RAM` : '', card].filter(Boolean).join(', ');
  };

  /** A nearly full disk says so at the top, without being looked for. */
  const LOW_DISK = 10 * 2 ** 30;

  /** Its processor, memory and drive, as known: this PC reads them; a linked PC says its memory when it answers. */
  function specsPart(v) {
    const m = v.memory;
    const rows = [];
    if (v.cpu) rows.push(['Processor', `${v.cpu.name} (${v.cpu.cores} cores, ${v.cpu.threads} threads)`]);
    rows.push(['RAM', m?.ram?.total ? GBs(m.ram.total) : 'Not known yet']);
    rows.push(['Graphics memory', m?.gpu && !m.gpu.shared && m.gpu.total ? `${GBs(m.gpu.total)}${m.gpu.name ? ` (${m.gpu.name})` : ''}${m.gpu.guessed ? ', worked out from its cards together: it runs an older TOMLIN' : ''}` : m?.nvidiaSays && m.nvidia !== 'loaded' ? `None it can use yet. ${m.nvidiaSays}` : m?.noDriver ? 'None it can use: an NVIDIA card is in it, but NVIDIA\'s driver is not installed. On a Bootable USB stick it is put in by itself: start the PC once with a network cable and Secure Boot off; the stick\'s screen says how far it is.' : m?.ram?.total ? 'None of its own' : 'Not known yet']);
    // Two or more cards: each one, the one TOMLIN uses first at the top (src/pccards.ts).
    const cards = m?.cards?.list ?? [];
    if (cards.length > 1) rows.push(['Graphics cards', cards.map((c, i) => `${c.name}, ${GBs(c.total)}${i ? '' : ' (used first)'}`).join('; ')]);
    if (v.disk) rows.push(['Disk free', `${GBs(v.disk.free)} of ${GBs(v.disk.total)} (the drive TOMLIN keeps its data on)`]);
    // An NVIDIA card TOMLIN will not use with CUDA there (its hello's runner.why: src/runtimes.ts pinWhy) is a fault said
    // here, with the check that says why and offers the driver fix where TOMLIN can do it (gpufix.js).
    const cudaWhy = !v.here && v.runner?.nvidia && typeof v.runner.why === 'string' ? v.runner.why : '';
    const gpuFault = cudaWhy ? el('div', { class: 'pc-gpu-fault' },
      el('p', { class: 'fault-line', role: 'alert', text: `Graphics card fault: CUDA is not used there, so chats run through Vulkan or the processor. ${cudaWhy}` }),
      v.usb === true ? el('button', { class: 'btn', type: 'button', text: 'Diagnose graphics card…', onclick: () => void app.gpuFix?.open(v.id, v.name) }) : null) : null;
    return el('section', { class: 'pc-specs' }, el('h3', { text: 'Specifications' }),
      el('dl', {}, ...rows.flatMap(([k, x]) => [el('dt', { text: k }), el('dd', { text: x })])), gpuFault);
  }

  // ---- A linked PC's log (folded): a day of the 7 it keeps, newest line last, with a word to look for ----
  /** The Log part as you left it: the day ('' for today), the word, and the last answer (a redraw shows it again). */
  const logAsk = { pc: '', day: '', find: '', shown: /** @type {any} */ (null) };
  const dayName = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  function logPart(v) {
    if (logAsk.pc !== v.id) Object.assign(logAsk, { pc: v.id, day: '', find: '', shown: null });
    const days = Array.from({ length: 7 }, (_, i) => new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate() - i));
    const pick = el('select', { 'data-key': 'pc-log-day', 'aria-label': 'Which day' }, ...days.map((d, i) => el('option', { value: i ? dayName(d) : '', text: i === 0 ? 'Today' : i === 1 ? 'Yesterday' : d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) })));
    pick.value = logAsk.day;
    const find = el('input', { type: 'search', 'data-key': 'pc-log-find', maxlength: '100', placeholder: 'A word to look for', 'aria-label': 'Only lines with this word', value: logAsk.find });
    const show = el('button', { class: 'btn', type: 'button', text: 'Show' });
    const said = el('p', { class: 'hint', role: 'status' });
    // Text only: the lines are that PC's own words, never read as page code.
    const out = el('pre', { class: 'pc-log-lines', tabindex: '0', 'aria-label': `The log of ${v.name}` });
    const put = s => {
      said.textContent = s.said;
      out.textContent = s.text;
      out.hidden = !s.text;
      // Newest last: the end is what is shown first (once the part is on the page: before that it has no height).
      requestAnimationFrame(() => { out.scrollTop = out.scrollHeight; });
    };
    let mine = 0;
    const read = async () => {
      Object.assign(logAsk, { day: pick.value, find: find.value.trim() });
      const n = ++mine;
      put({ said: 'Reading…', text: '' });
      let s;
      try {
        const q = new URLSearchParams({ pc: v.id, lines: '500', ...(logAsk.day ? { day: logAsk.day } : {}), ...(logAsk.find ? { find: logAsk.find } : {}) });
        const got = await api(`/api/node/log?${q}`);
        const when = pick.selectedOptions[0]?.textContent ?? 'Today';
        const lines = got.lines ?? [];
        const which = logAsk.find ? ` with "${logAsk.find}"` : '';
        s = got.state === 'old' ? { said: 'That PC runs an older TOMLIN that cannot send its log. Update it to read its log here.', text: '' }
          : got.state !== 'on' ? { said: got.error ? `It did not send its log: ${got.error}` : 'It did not answer.', text: '' }
          : { said: `${got.todayOnly ? 'That PC runs an older TOMLIN that sends only today\'s log, every line: update it for other days and the search. ' : ''}${lines.length ? `${got.todayOnly ? 'Today' : when}: ${lines.length === 500 ? 'the last 500 lines' : `${lines.length} line${lines.length === 1 ? '' : 's'}`}${which}, newest last.` : `${when}: no lines${which}.`}`, text: lines.join('\n') };
      } catch (e) {
        s = { said: e.message, text: '' };
      }
      if (n !== mine) return;
      logAsk.shown = s;
      put(s);
    };
    pick.addEventListener('change', read);
    show.addEventListener('click', read);
    find.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      read();
    });
    const part = el('div', { class: 'pc-log' }, el('div', { class: 'pc-log-ask' }, pick, find, show), said, out);
    if (logAsk.shown) put(logAsk.shown);
    else out.hidden = true;
    return { part, read };
  }

  function draw(v) {
    const current = stillAt(v.id);
    // Settings > This PC: only the models list, the same one as in this PC's window (drawn into the page, not the window).
    // On the page, what this PC is and where things are kept have a card of their own above the models (`pageTop`).
    if (!dlg.open && page) {
      if (pageTop && v.here) pageTop.replaceChildren(thisPcPart());
      return page.replaceChildren(...(v.here && !pageTop ? [thisPcPart()] : []), modelsPart(v));
    }
    // Two linked PCs with one name are told apart here as in the left panel (app.pcLabel, public/home.js).
    const title = pcTitle(v);
    $('#pc-title').textContent = title;
    // ---- Behind this PC: Update it sends this PC's TOMLIN there (it starts the new version by itself), or why not ----
    // Behind: a lower version, or the same version with different files (its build id differs from this PC's).
    const older = !v.here && v.update;
    const built = b => (b ? `, build ${b}` : '');
    const version = v.here ? `TOMLIN ${v.version}${built(v.build)}`
      // Why it did not answer is the line under the head: here only what that means for its version.
      : v.fault ? 'Its version is not known until it answers.'
      : v.checking && !v.version ? `Asking ${title} now…`
      : older ? `${pcVersionWords(v, true).line}${v.update.why ? `. ${v.update.why.charAt(0).toUpperCase()}${v.update.why.slice(1)}` : ''}`
      : v.pull ? `${pcVersionWords(v, false).line}${v.pull.why ? `. ${v.pull.why.charAt(0).toUpperCase()}${v.pull.why.slice(1)}` : ''}`
      : v.version === v.ours ? `TOMLIN ${v.version}${built(v.build)}: Up to date${v.installed ? `: Last updated ${new Date(v.installed).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })}` : ''}`
      : `TOMLIN ${v.version ?? '(it did not say)'}: this PC runs ${v.ours}`;
    // ---- Ahead of this PC (a newer version, or the same one with different files): Update this PC from it, or why not ----
    const ahead = !v.here && !older && !v.fault && v.pull;
    /** @type {HTMLButtonElement | null} */
    let go = null;
    // An update going there now (or this PC taking one from it): See progress opens its steps again, never a second one.
    if (v.updating) {
      const seeBtn = go = el('button', { class: 'btn primary', type: 'button', text: 'See progress', title: `Updating to ${v.updating.what} now` });
      seeBtn.addEventListener('click', () => {
        dlg.close();
        app.showUpdate?.(v.updating.id);
      });
    } else if (ahead && !v.pull.why) {
      const pullBtn = go = el('button', { class: 'btn primary', type: 'button', text: pcVersionWords(v, false).button });
      pullBtn.addEventListener('click', async () => {
        pullBtn.disabled = true;
        try {
          const r = typeof pullWithAsk === 'function' ? await pullWithAsk({ id: v.id, name: v.name, version: v.version, build: v.build }) : await api('/api/network/pull', { pc: v.id });
          if (!r) {
            pullBtn.disabled = false;
            return;
          }
          dlg.close();
          app.openUpdate(r.transfer);
        } catch (e) {
          say(e.message, true);
          pullBtn.disabled = false;
        }
      });
    }
    if (older && !v.update.why && !v.updating) {
      const oldBtn = go = el('button', { class: 'btn primary', type: 'button', text: pcVersionWords(v, true).button });
      oldBtn.addEventListener('click', async () => {
        oldBtn.disabled = true;
        try {
          // That PC's own PIN, asked when it asks one (audit X2; nodes.js updatePcWithPin).
          const r = typeof updatePcWithPin === 'function' ? await updatePcWithPin({ id: v.id, name: v.name }) : await api('/api/network/update', { pc: v.id });
          if (!r) {
            oldBtn.disabled = false;
            return;
          }
          // The update's own screen: its steps, and "Keep this window open".
          dlg.close();
          app.openUpdate(r.transfer);
        } catch (e) {
          say(e.message, true);
          oldBtn.disabled = false;
        }
      });
    }
    const on = v.here || (v.online && !v.fault);
    // Its state in one word, the same as the left panel says (src/home.ts pcLook); as it said last until it answers.
    const look = v.look ?? { activity: on ? 'available' : 'offline', word: on ? 'On' : 'Off or not answering' };
    // This PC only: Repair install, Shortcut to desktop, Start on start up, under Manage PC.
    /** @type {HTMLButtonElement | null} */
    let manage = null;
    if (v.here) {
      // Update TOMLIN now sits inside Manage PC and updates (the Updates tile), not beside the version.
      thisPc = v;
      const manageBtn = manage = el('button', { class: 'btn quiet', type: 'button', text: 'Manage PC and updates','aria-expanded': String(!installBox.hidden), 'aria-controls': 'pc-manage' });
      manageBtn.addEventListener('click', () => {
        installBox.hidden = !installBox.hidden;
        manageBtn.setAttribute('aria-expanded', String(!installBox.hidden));
      });
      installBox.id = 'pc-manage';
    }
    // The short version beside the name; said in full only when there is something to do about it.
    const fine = !v.fault && !older && !ahead && (v.here || v.version === v.ours);
    // What is loaded there now, on the right of the head ("Active model"); the list below is 10 to a page by name, so a loaded model can be on a later page.
    // One it does not lend this PC (or an older TOMLIN's, whose list is empty) is still said: by name when the PC names it.
    const there = !v.here && on ? loadedThere(v) : { listed: [], names: [], other: false };
    // While a speed test runs on a model there, it is "speed test", not "answering" (the test is what is using it).
    const testing = { model: '' };
    // Said on the right of the head as "Active model", with Drop: that PC unloads what it loaded for this one, in one click.
    const loadedWords = () => there.listed.map(x => `${x.name}${x.busy ? (x.kind === 'image' ? ' (drawing)' : x.id === testing.model ? ' (speed test)' : ' (answering)') : ''}`).join(', ');
    const loadedLine = there.listed.length ? el('span', { class: 'pc-active-name', text: loadedWords() })
      : there.names.length ? el('span', { class: 'pc-active-name', title: 'Not one it lends to this PC.', text: `${there.names.join(', ')} (not lent here)` })
      : there.other ? el('span', { class: 'pc-active-name', text: 'One it does not lend here' })
      : !v.here && on && !v.checking ? el('span', { class: 'pc-active-name hint', text: 'None' }) : null;
    const dropBtn = there.listed.length || there.names.length || there.other ? el('button', { class: 'chip-drop', type: 'button', 'data-key': `drop:${v.id}`,
      text: 'Drop', title: `Unload what "${title}" loaded for this PC and free its memory. A model still answering is left to finish; one its owner loaded there stays.`,
      'aria-label': `Drop the active model on "${title}"`, onclick: async e => {
        const b = /** @type {HTMLButtonElement} */ (e.currentTarget);
        b.disabled = true;
        try {
          say((await api('/api/network/free', { pc: v.id })).said || `Dropped on "${title}".`);
        } catch (err) {
          say(`Nothing was dropped on "${title}": ${err.message}`, true);
        }
        if (current()) await load(v.id);
      } }) : null;
    const active = loadedLine ? el('span', { class: 'pc-head-active' }, el('span', { class: 'pc-active-k', text: 'Active model' }), el('span', { class: 'pc-active-line' }, loadedLine, dropBtn ?? '')) : null;
    // My PC: the app jobs running here (the top bar's API row, src/server/apps.ts appsHere), with Pause; once paused, Resume.
    const apps = v.here ? app.status?.apps : null;
    const apiBtn = (on, text, tip) => el('button', { class: 'chip-drop', type: 'button', 'data-key': `api:${text}`, text, title: tip, onclick: async e => {
      /** @type {HTMLButtonElement} */ (e.currentTarget).disabled = true;
      try {
        const now = await api('/api/apps', { action: 'pause-here', on });
        if (app.status) app.status.apps = now;
        say(on ? 'App jobs on this PC are paused: new ones are refused, and one running stops within a minute.' : 'Apps may run jobs on this PC again.');
      } catch (err) {
        say(`Not changed: ${err.message}`, true);
      }
      if (current()) await load(v.id);
    } });
    const apiNames = apps ? [...new Set(apps.jobs.map(j => j.app))].join(', ') : '';
    const apiLine = !apps ? null : apps.paused
      ? el('span', { class: 'pc-head-active' }, el('span', { class: 'pc-active-k', text: 'API' }), el('span', { class: 'pc-active-line' }, el('span', { class: 'pc-active-name', text: apps.jobs.length ? `Paused: ${apiNames} stops within a minute` : 'Paused: new app jobs refused' }), apiBtn(false, 'Resume', 'Let apps run jobs on this PC again')))
      : apps.jobs.length ? el('span', { class: 'pc-head-active' }, el('span', { class: 'pc-active-k', text: 'API' }), el('span', { class: 'pc-active-line' }, el('span', { class: 'pc-active-name', text: apiNames }), apiBtn(true, 'Pause', 'Pause app jobs on this PC: the one running gets a minute to finish, then stops')))
      : null;
    const head = el('div', { class: 'pc-head' },
      pcPicture(v),
      el('span', { class: 'pc-head-name' },
        el('span', { class: 'pc-head-title' }, el('strong', { text: title }), el('span', { class: `pc-head-chip${look.activity === 'offline' ? ' off' : look.activity === 'available' && look.word === 'Asleep' ? ' asleep' : ''}`, title: look.text ?? '', text: look.word }), el('span', { class: 'sr-only', text: on ? ' (connected)' : ' (not connected)' })),
        el('span', { class: 'hint', text: [v.profile.model, specLine(v)].filter(Boolean).join(' · ') })),
      el('span', { class: `pc-head-ver${v.fault ? ' fault-line' : ''}${!fine && !v.fault ? ' long-line' : ''}` },
        fine ? el('strong', { text: `TOMLIN ${v.version ?? ''}` }) : version,
        fine && !v.here ? el('span', { class: 'pc-head-ok', text: '✓ Up to date' }) : null),
      active,
      apiLine,
      manage,
      pcWarnSign(v, () => logFold));

    // ---- The actions of a linked PC, under its head: Update (Up to date when it is), Scan and Shut down, in the order and
    // with the marks of Settings, Manage (manage.js), so they are known at a glance ----
    const mark = which => (typeof app.manageIcon === 'function' ? app.manageIcon(which) : null);
    /** @type {HTMLElement | null} */
    let actions = null;
    if (!v.here) {
      const upBtn = go ?? el('button', { class: 'btn', type: 'button', disabled: true, title: v.fault ? 'It is not answering, so it cannot be updated now.' : older ? (v.update.why ? `${v.update.why.charAt(0).toUpperCase()}${v.update.why.slice(1)}.` : '') : 'It runs the same TOMLIN as this PC: nothing to update.', text: older ? 'Update' : 'Up to date' });
      upBtn.prepend(mark('update') ?? '');
      // Scan (in More): that PC reads its processor, RAM and cards again and says what changed (src/jobrun/hwscan.ts).
      const scan = async () => {
        say('Reading its hardware…');
        try {
          const said = (await api('/api/network/hardware-scan', { pc: v.id })).said;
          if (typeof refreshPcs === 'function') refreshPcs();
          // Closed, or another PC's window by now: its answer is not said or drawn there.
          if (!current()) return;
          say(said);
          await load(v.id);
        } catch (e) {
          if (!current()) return;
          say(e.message, true);
        }
      };
      /** @type {HTMLButtonElement | null} */
      let offBtn = null;
      // The question before a shut down, asked in the window (the browser's own confirm box is silently refused in some
      // windows, so the press did nothing).
      const offAsk = el('div', { class: 'pc-off-ask', hidden: true });
      if (v.off?.can) {
        const why = !v.off.allowed ? 'Its owner has not switched on "Allow host to turn this PC off" (Network, sharing permissions).' : v.off.away ? 'Someone is using it now.' : "Shuts that PC down. It asks for its PIN unless it holds this admin PC's key, and stays off until someone switches it on again.";
        const shut = offBtn = el('button', { class: 'btn', type: 'button', title: why, disabled: !v.off.allowed || !!v.off.away }, mark('off') ?? '', 'Shut down');
        shut.addEventListener('click', async () => {
          // What would stop, named: the chats answered there now. Busy, the button says
          // "Shut down anyway", so it is never pressed by mistake but can still be forced.
          const busy = await answeringOn(v.id);
          const stops = busy.length ? ` It is working for you now: ${busy.map(a => `${a.name} ${a.what === 'picture' ? 'drawing' : 'answering'} in "${a.title || 'a chat'}"`).join('; ')}. That stops, and the answer is lost.` : '';
          // Short: the PC is named in the left panel and at the top of its window already. What it is doing now is still
          // said, as the answer there is lost.
          if (!(await askHere(offAsk, `Turn off ${title}${stops ? `.${stops}` : ''}`, busy.length ? 'Shut down anyway' : 'Shutdown', 'Keep it on'))) return;
          shut.disabled = true;
          // Said beside the buttons, not at the foot of the window under its model list, where a refusal was missed
          // ("someone is using it", 23 Dec 2026).
          const tell = nearSay(v.id);
          try {
            const r = typeof powerOffWithPin === 'function' ? await powerOffWithPin({ id: v.id, name: v.name }) : null;
            tell(r ? r.said : 'Not turned off (no PIN given).', !r);
            if (r) goingOff.set(v.id, Date.now());
          } catch (e) {
            tell(e.message, true);
          }
          shut.disabled = false;
        });
      }
      // Not answering: perhaps the router gave it another address. Found again over its own link (home.js, src/findagain.ts).
      // Its outcome is said beside "This PC is not answering" (nearSay), not at the foot of the window, and the window does not move.
      const findBtn = !on && typeof app.findAgainButton === 'function' ? app.findAgainButton({ id: v.id, name: title, answered: /^It answered but said/.test(String(v.fault ?? '')) }, nearSay(v.id), now => { if (current()) load(now || v.id); }) : null;
      // What is loaded there now can be let go from this window too (as Free its memory on its Network card does): that PC
      // never cuts one answering or drawing, nor one its own owner loaded, and says why not in its own words.
      const canFree = app.freeOffered({ answers: on, away: look.activity === 'owner', backupsOnly: v.backupsOnly, can: v.can, loaded: loadedThere(v).listed.length > 0 || loadedThere(v).other });
      // Asked once at a time: More can be opened again while the first answer is still out.
      let freeing = false;
      const free = async () => {
        if (freeing) return;
        freeing = true;
        const tell = nearSay(v.id);
        tell(`Asking "${title}" to unload…`);
        try {
          tell((await api('/api/network/free', { pc: v.id })).said);
        } catch (e) {
          tell(e.message, true);
        }
        freeing = false;
        if (current()) load(v.id);
      };
      // More: what is used less often, so the row keeps Update and Shut down (and Find it again when it is off) at hand.
      // Remove is last, under a line, and asks first (linking.js removePc); it works with that PC off.
      const removeAsk = el('div', { class: 'pc-off-ask', hidden: true });
      // Permissions…: that PC's permissions fold (nodes.js permsPart, as on its Network card), opened here in its window.
      const permsBox = el('div', { class: 'pc-perms' });
      const showPerms = async () => {
        permsBox.replaceChildren(el('p', { class: 'hint', text: 'Reading its permissions…' }));
        try {
          const p = ((await api('/api/nodes/others')).pcs ?? []).find((/** @type {any} */ x) => x.id === v.id);
          const part = p ? permsPart(p) : null;
          if (part) part.open = true;
          permsBox.replaceChildren(part ?? el('p', { class: 'hint', text: `"${title}" does not say its permissions now: it is off, or runs a TOMLIN too old to change them from here.` }));
        } catch (e) {
          permsBox.replaceChildren(el('p', { class: 'fault-line', role: 'alert', text: e.message }));
        }
      };
      // A Bootable USB stick that holds models in RAM: each hire working on it, with where their model lives there (the
      // same three choices as on the hire's page, lib/stickchoice.js), and what its RAM holds now.
      const stickBox = el('div', { class: 'pc-stick-models' });
      const holdsInRam = v.usb === true && Array.isArray(v.can) && v.can.includes('carry-memory');
      const showStick = async () => {
        stickBox.replaceChildren(el('p', { class: 'hint', text: 'Reading its hires…' }));
        try {
          const hires = ((await api('/api/staff')).staff ?? []).filter((/** @type {any} */ m) => m.stick?.pc === v.id);
          if (!current()) return;
          const save = (/** @type {any} */ m) => async (/** @type {string} */ choice) => {
            try {
              await api('/api/staff', { action: 'change', id: m.id, stickModel: choice });
              say(`Saved for ${m.name.split(/\s+/)[0]}: it takes effect when "${title}" next says hello.`);
            } catch (e) {
              say(e.message, true);
            }
            if (current()) void showStick();
          };
          stickBox.replaceChildren(el('h3', { text: 'Hires\' models on this stick' }),
            el('p', { class: 'hint', text: hires[0]?.stick.ram ?? `No hire works on "${title}" now.` }),
            ...(hires.length ? [el('p', { class: 'hint', text: 'Where each hire\'s model lives on this USB stick:' })] : []),
            ...hires.map((/** @type {any} */ m) => stickChoices(m, save(m), undefined, true)));
        } catch (e) {
          stickBox.replaceChildren(el('p', { class: 'fault-line', role: 'alert', text: e.message }));
        }
      };
      const more = el('button', { class: 'btn pc-more', type: 'button', 'data-key': `pc-more:${v.id}`, 'aria-haspopup': 'menu', 'aria-expanded': 'false', text: 'More ▾', title: 'Its permissions, scan its hardware, free its memory, install onto a drive (a stick), or remove it from this PC\'s list' });
      more.addEventListener('click', () => {
        const rows = [];
        // Scan and Free need that PC to answer; Remove does not.
        // Each keeps the keyboard on More (the item it was on goes with the menu), so it stays in the window.
        if (on) rows.push(['Permissions…', () => { more.focus(); void showPerms(); }]);
        if (on) rows.push(['Scan its hardware', () => { more.focus(); void scan(); }]);
        if (on && holdsInRam) rows.push(['Hires\' models on this stick…', () => { more.focus(); void showStick(); }]);
        if (canFree) rows.push(['Free its memory', () => { more.focus(); void free(); }]);
        // Install onto a drive (driveinstall.js): a stick whose root helper can do it says so in its hello's can. An
        // install running for it (started from here, or found when the window opened) is shown again from here.
        if (on && Array.isArray(v.can) && v.can.includes('drive-install')) rows.push(['Install onto a drive…', () => { more.focus(); void app.driveInstall?.open(v.id, title); }]);
        if (app.driveInstall?.running(v.id)) rows.push(['Show install progress', () => { more.focus(); app.driveInstall.show(v.id); }]);
        // Graphics card check (gpufix.js): a Linux node's NVIDIA card, why it is not used with CUDA, and the driver fix
        // where TOMLIN can do it (a PC with Debian installed whose hello says nvidia-fix).
        if (on && v.usb === true) rows.push(['Graphics card check…', () => { more.focus(); void app.gpuFix?.open(v.id, title); }]);
        // Memory test (ramtest.js): a Linux node's kernel memory reports and TOMLIN's RAM test, where its hello says ram-test.
        if (on && v.usb === true && Array.isArray(v.can) && v.can.includes('ram-test')) rows.push(['Memory test…', () => { more.focus(); void app.ramTest?.open(v.id, title); }]);
        if (rows.length) rows.push(null);
        rows.push([`Remove from this PC's list…`, async () => {
          if (await app.removePc({ id: v.id, name: title, ok: on }, removeAsk)) dlg.close();
        }, true]);
        // Put inside the window: the page's body sits under a window open on top.
        railMenu(more, rows, dlg);
      });
      actions = el('div', { class: 'pc-actions', role: 'group', 'aria-label': `Actions for ${title}` }, findBtn ?? '', upBtn, offBtn ?? '', more, offAsk, removeAsk, permsBox, stickBox);
    }

    // ---- The strip: TOMLIN, tokens, time worked, power cost ----
    const updateWords = older && !v.update.why ? 'Update it with the button above' : older ? 'Update it there (see above)' : 'Update it there';
    const t = v.meter?.total ?? null;
    const powerCost = v.meter?.costs.power ?? v.mine.costs.power;
    const stat = (label, value, sub) => el('div', { class: 'pc-stat' }, el('span', { class: 'pc-stat-label', text: label }), el('strong', { class: 'pc-stat-value', text: value }), sub ? el('span', { class: 'hint', text: sub }) : null);
    const strip = el('div', { class: 'pc-strip' },
      stat('TOMLIN', v.version ?? '—', v.here ? 'This PC' : v.fault ? 'Not answering' : older ? (v.update.other ? 'Different files' : 'Outdated') : ahead ? (v.pull.other ? 'Different files' : 'Newer') : v.version === v.ours ? 'Up to date' : ''),
      stat('Tokens processed', t ? tokens(t.in + t.cached + t.out) : '—', t ? `since ${when(v.meter.since)}` : 'Not counted there'),
      stat('Time worked', t?.ms ? span(t.ms / 1000) : '—', t ? `${t.answers.toLocaleString('en-GB')} answer${t.answers === 1 ? '' : 's'}` : ''),
      stat('Est. power cost', powerCost === null ? '—' : money(powerCost), powerCost === null ? 'Set the watts and price below' : 'While working, your watts and price'));
    const tokenLine = v.meter
      ? el('p', { class: 'hint', text: `Since ${when(v.meter.since)}: ${tokens(t.in + t.cached + t.out)} tokens (${tokens(t.in + t.cached)} read, ${tokens(t.cached)} of them from the cache; ${tokens(t.out)} written) in ${t.answers.toLocaleString('en-GB')} answer${t.answers === 1 ? '' : 's'}, ${t.ms ? span(t.ms / 1000) : 'no time'} of work. ${v.here ? 'Everything the chat models on this PC did: chats, job steps, work for linked PCs, programs through /v1. Pictures are not counted.' : 'Everything that PC\'s chat models did, for anyone: its owner, this PC and other PCs. Pictures are not counted.'}` })
      : el('p', { class: 'hint', text: `That PC runs an older TOMLIN that does not count its work. ${updateWords}: it counts from then on.` });

    // Apps' compute jobs that ran on it (no model): how many, how long, and the thread time (time x threads).
    const cm = v.meter?.compute;
    const computeLine = cm?.jobs ? el('p', { class: 'hint', text: `Compute for apps: ${cm.jobs.toLocaleString('en-GB')} job${cm.jobs === 1 ? '' : 's'}, ${span(cm.ms / 1000)} of work (${span(cm.threadMs / 1000)} across its threads).` }) : '';

    // Uptime is not shown: the figures are still kept and sent (v.up, v.checks).

    // ---- Power costs & settings (folded) ----
    const fold = el('details', { class: 'pc-fold' }, el('summary', {}, el('span', { text: 'Power costs & settings' }), el('span', { class: 'hint', text: powerCost === null ? 'No watts or price set' : `${money(powerCost)} estimated so far` })));
    const watts = el('input', { id: 'pc-watts', type: 'number', min: '1', max: '5000', step: '1', inputmode: 'decimal', value: v.power.watts ?? '', placeholder: 'for example 120' });
    const kwh = el('input', { id: 'pc-kwh', type: 'number', min: '0.001', max: '10', step: '0.001', inputmode: 'decimal', value: v.power.kwh ?? '', placeholder: 'for example 0.30' });
    const save = el('button', { class: 'btn', type: 'button', text: 'Save power' });
    save.addEventListener('click', async () => {
      try {
        await drawWhen(v.id, api('/api/pc/power', { id: v.id, watts: watts.value, kwh: kwh.value }));
        say('Saved. The power column uses them now.');
      } catch (e) {
        say(e.message, true);
      }
    });
    fold.append(el('h3', { text: 'Power (optional)' }),
      el('div', { class: 'pc-power' },
        el('label', { class: 'field' }, el('span', { text: 'Power draw while a model works (watts)' }), watts),
        el('label', { class: 'field' }, el('span', { text: 'Power price (US$ per kWh)' }), kwh),
        save),
      el('p', { class: 'hint', text: 'This tool only estimates power costs from when the node is actively working. Idle times are excluded.' }));

    // ---- Cost per project ----
    const apis = v.apis;
    const table = el('table', { class: 'pc-costs' },
      el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: 'Project' }), el('th', { scope: 'col', class: 'num', text: 'Tokens read (cached) / written' }), el('th', { scope: 'col', class: 'num', text: 'Working time' }), el('th', { scope: 'col', class: 'num', text: 'Power' }), ...apis.map(a => el('th', { scope: 'col', class: 'num', text: a.name })))),
      el('tbody', {}, ...v.rows.map(r => costRow(r.name, r.tally, r.costs, apis)),
        ...(v.rows.length > 1 ? [costRow('All your work on this PC', v.mine.tally, v.mine.costs, apis, true)] : []),
        ...(v.meter && !v.here ? [costRow('Total', v.meter.total, v.meter.costs, apis, true)] : [])));
    fold.append(el('h3', { text: 'Estimated cost per project' }),
      v.here ? '' : el('p', { class: 'hint', text: v.synced ? 'Nodes token logs:' : v.online && !v.meter ? `${v.name} runs an older TOMLIN that keeps no log of its own, so these are as counted here from its answers.` : `${v.name} did not answer, so these are as counted here from its answers (and its log as last read).` }),
      v.rows.length || (v.meter && !v.here && v.meter.total.in + v.meter.total.out > 0) ? el('div', { class: 'pc-table-wrap' }, table) : el('p', { class: 'hint', text: 'Nothing counted yet. Every answer from now on is.' }),
      el('p', { class: 'hint', text: 'Power = watts × working hours ÷ 1,000 × price per kWh. The API column estimates the equivalent price if this was via an API key.' }),
      el('p', { class: 'hint', text: 'From the cache: the start of a chat the model had read on the turn before. It is not read again (no work, no power), but an API still bills it, at its lower cached price.' }));

    // ---- Price per million tokens ----
    const pm = v.mine.costs.powerPerMillion ?? v.meter?.costs.powerPerMillion ?? null;
    fold.append(el('h3', { text: 'Price per million tokens' }),
      el('ul', { class: 'pc-prices' },
        pm === null ? '' : el('li', { text: `This PC: about ${money(pm)} per million tokens (power while working, over every token read, cached and written, as an API counts them).` }),
        ...apis.map(a => el('li', { text: `${a.name}: US$${a.in} per million read, US$${a.cached} per million from its cache, US$${a.out} per million written.` }))));
    const prices = el('details', { class: 'pc-edit-prices' }, el('summary', { text: `Prices checked ${v.checked}. Change them` }));
    const inputs = apis.map(a => {
      const name = el('input', { type: 'text', maxlength: '60', value: a.name, 'aria-label': `Name of the API compared (now ${a.name})` });
      const inp = el('input', { type: 'number', min: '0', step: '0.01', value: a.in, 'aria-label': `${a.name}: US$ per million tokens read` });
      const cached = el('input', { type: 'number', min: '0', step: '0.01', value: a.cached, 'aria-label': `${a.name}: US$ per million tokens read from its cache` });
      const out = el('input', { type: 'number', min: '0', step: '0.01', value: a.out, 'aria-label': `${a.name}: US$ per million tokens written` });
      prices.append(el('div', { class: 'pc-price-row' }, name, el('span', { class: 'hint', text: 'read' }), inp, el('span', { class: 'hint', text: 'cached' }), cached, el('span', { class: 'hint', text: 'written' }), out, el('span', { class: 'hint', text: 'US$ per million' })));
      return { id: a.id, name, inp, cached, out };
    });
    const savePrices = el('button', { class: 'btn', type: 'button', text: 'Save prices' });
    savePrices.addEventListener('click', async () => {
      try {
        await drawWhen(v.id, api('/api/pc/prices', { id: v.id, apis: inputs.map(x => ({ id: x.id, name: x.name.value, in: x.inp.value, cached: x.cached.value, out: x.out.value })) }));
        say('Saved: every PC\'s window uses these prices now.');
      } catch (e) {
        say(e.message, true);
      }
    });
    const reset = el('button', { class: 'btn quiet', type: 'button', text: `Put back the prices checked ${v.checked}` });
    reset.addEventListener('click', async () => {
      try {
        await drawWhen(v.id, api('/api/pc/prices', { id: v.id, reset: true }));
        say('The checked prices are back.');
      } catch (e) {
        say(e.message, true);
      }
    });
    prices.append(el('div', { class: 'team-actions' }, savePrices, reset));
    fold.append(prices);
    // Opened before (a price saved, the window drawn again): it stays open.
    fold.open = foldOpen;
    fold.addEventListener('toggle', () => { foldOpen = fold.open; });

    const opened = (key, details) => {
      details.open = !!foldsOpen[key];
      details.addEventListener('toggle', () => { foldsOpen[key] = details.open; });
      return details;
    };
    const detailsFold = opened('details', el('details', { class: 'pc-fold' }, el('summary', {}, el('span', { text: 'Details' }), el('span', { class: 'hint', text: 'processor, disk, tokens, power cost' })), specsPart(v), strip, tokenLine, computeLine, topPart(v)));
    const nameFold = opened('name', el('details', { class: 'pc-fold' }, el('summary', {}, el('span', { text: 'Name and photo' }), el('span', { class: 'hint', text: 'what this PC is called in the left panel' })), profileBlock(v)));
    // A linked PC's log, read from here when the fold is opened (this PC's own is under Help, Open the log).
    /** @type {HTMLDetailsElement | null} */
    let logFold = null;
    if (!v.here) {
      const lp = logPart(v);
      const logBox = logFold = opened('log', el('details', { class: 'pc-fold' }, el('summary', {}, el('span', { text: 'Log' }), el('span', { class: 'hint', text: 'what happened on that PC, the last 7 days' })), lp.part));
      logBox.addEventListener('toggle', () => { if (logBox.open && !logAsk.shown) lp.read(); });
      if (logBox.open && !logAsk.shown) lp.read();
    }
    const lowDisk = v.disk && v.disk.free < LOW_DISK ? el('p', { class: 'fault-line pc-warn', role: 'alert', text: `The disk is nearly full: ${GBs(v.disk.free)} free. A model or a backup may not fit.` }) : null;
    const away = !v.here && v.fault ? el('p', { class: 'fault-line pc-warn', role: 'status', text: v.fault })
      : v.checking ? el('p', { class: 'hint pc-warn', role: 'status', text: `Shown as ${title} said last. Asking it now…` }) : null;
    // A speed test running on that PC: which model and hire, which try, the time, with Open and Cancel test; its hire is marked in the staff list.
    const testBox = on && app.speedTestBox ? app.speedTestBox(v.id || 'here', { pcName: v.name, onState: s => {
      testing.model = s?.model ?? '';
      if (there.listed.length && loadedLine) loadedLine.textContent = loadedWords();
      for (const m of /** @type {NodeListOf<HTMLElement>} */ (body.querySelectorAll('.pc-test-mark'))) m.hidden = !(s && s.staffId && m.dataset.staff === s.staffId);
    } }) : null;
    // The keyboard stays where it was over the redraw (a button under the head, by its key), else in the window: not on the page behind.
    // Only a button held is put on another button: typing in a box (Search models, the name) never lands on Find or Update.
    const was = body.contains(document.activeElement) ? document.activeElement : null;
    const held = was ? was.getAttribute('data-key') ?? '' : null;
    const onButton = was?.tagName === 'BUTTON';
    const near = el('p', { id: 'pc-near-said', class: `pc-warn ${nearSaid?.fault ? 'fault-line' : 'hint'}`, role: 'status', text: nearSaid?.id === v.id ? nearSaid.text : '' });
    near.hidden = !near.textContent;
    // "Update once it's done" waits for this PC (nodes.js askBusyUpdate): said under its actions with Stop, or its last
    // words (it gave up after 24 hours) with Clear.
    const waiting = !v.here && v.updateLater && !v.updating ? el('p', { class: 'hint', role: 'status' }, v.updateLater.words, ' ',
      el('button', { class: 'btn', type: 'button', text: v.updateLater.ended ? 'Clear' : 'Stop', onclick: async e => {
        e.target.disabled = true;
        try {
          await api('/api/network/update-later-stop', { pc: v.id });
          if (typeof refreshOthers === 'function') refreshOthers();
          if (current()) await load(v.id);
        } catch (err) {
          say(err.message, true);
        }
      } })) : null;
    // This PC's own window: what is seldom needed (This PC is, its storage, Details, Name and photo, Power costs) waits
    // under one fold, "See more options for this PC", kept open while the window is drawn again.
    const more = v.here ? el('details', { class: 'pc-fold pc-this-more', open: here.moreOpen === true },
      el('summary', {}, el('span', { text: 'See more options for this PC' })),
      thisPcPart(), detailsFold, nameFold, fold) : null;
    more?.addEventListener('toggle', () => { here.moreOpen = more.open; });
    body.replaceChildren(head, actions ?? '', waiting ?? '', away ?? '', near, testBox ?? '', !v.here && on ? livePart(v) : '', lowDisk ?? '', v.here ? installBox : '', modelsPart(v), peoplePart(v), ...(more ? [more] : [detailsFold, nameFold, fold]), logFold ?? ''
    );
    if (held !== null && !body.contains(document.activeElement)) {
      const same = held ? /** @type {HTMLButtonElement[]} */ ([...body.querySelectorAll('[data-key]')]).find(b => b.getAttribute('data-key') === held && !b.disabled) : null;
      const next = same ?? (onButton ? [...(actions?.querySelectorAll('button') ?? [])].find(b => !b.disabled) : null);
      if (next) next.focus();
      else {
        dlg.setAttribute('tabindex', '-1');
        dlg.focus();
      }
    }
  }
  /** The chats answered on PC `id` now ('here' for this PC), from /api/answering; [] when that cannot be read. */
  async function answeringOn(id) {
    const r = await api('/api/answering').catch(() => null);
    return (r?.answering ?? []).filter(a => a.pcId === id);
  }

  /**
   * "Now": that PC's processor, memory and graphics card as it measures them, and what it is doing for you (each chat
   * being answered there, with Go to chat), read every 3 s while this window shows it. It stops by itself once the
   * window is closed or drawn again. So a PC that is working is plain to see before Shut down or Free its memory.
   */
  /** PCs told to turn off from this window, and when: their Now line says Powering off for the next few minutes. */
  const goingOff = new Map();
  const GOING_OFF_MS = 5 * 60_000;

  function livePart(v) {
    const meters = el('p', { class: 'pc-live-meters', text: 'Reading what it is doing…' });
    const work = el('div', { class: 'pc-live-work' });
    const part = el('section', { class: 'pc-live', 'aria-live': 'polite' }, el('h3', { text: 'Now' }), meters, work);
    const pctOf = (used, total) => (total ? `${Math.round((used / total) * 100)}%` : '–');
    const tick = async () => {
      if (!part.isConnected || !dlg.open) return void clearInterval(timer);
      // A PC busy with a speed test can be slow to answer: after 8 seconds the line says so instead of waiting for ever.
      const late = p => Promise.race([p, new Promise(r => setTimeout(() => r(null), 8000))]);
      const [st, busy] = await Promise.all([late(api(`/api/node/stats?pc=${encodeURIComponent(v.id)}`).catch(() => null)), late(answeringOn(v.id)).then(b => b ?? [])]);
      if (!part.isConnected) return;
      const s = st?.state === 'on' ? st.stats : null;
      const off = Date.now() - (goingOff.get(v.id) ?? -Infinity) < GOING_OFF_MS;
      meters.textContent = off ? 'Powering off.' : !s ? (st?.state === 'old' ? 'Its TOMLIN is too old to share what it is doing: update it.' : 'Not answering just now (it may be busy with a speed test).')
        : [`Processor ${s.cpu}%`, s.ram?.total ? `RAM ${pctOf(s.ram.used, s.ram.total)} (${GBs(s.ram.used)} of ${GBs(s.ram.total)})` : '',
          s.gpu && !s.gpu.unread ? `graphics card ${s.gpu.busy == null ? '' : `${s.gpu.busy}% busy, `}${pctOf(s.gpu.used, s.gpu.total)} of its memory in use` : ''].filter(Boolean).join(' · ');
      const loaded = st?.loaded ? [...st.loaded.chat, ...(st.loaded.image ? [st.loaded.image] : [])] : [];
      work.replaceChildren(
        ...busy.map(a => el('div', { class: 'row pc-live-chat' },
          el('span', { text: `${a.name} is ${a.what === 'picture' ? 'drawing' : 'answering'} in "${a.title || 'a chat'}" (${a.seconds} s)` }),
          el('button', { class: 'btn quiet', type: 'button', text: 'Go to chat', onclick: () => { dlg.close(); if (typeof openChat === 'function') void openChat(a.chat); } }))),
        busy.length ? '' : el('p', { class: 'hint', text: loaded.length ? `Nothing it is doing for you now. Loaded there: ${loaded.join(', ')}.` : 'Nothing it is doing for you now.' }));
    };
    const timer = setInterval(tick, 3000);
    // P8-42: the first read once the part is on the page (the window puts it there right after this returns); read now,
    // it is not yet, and the tick would stop the timer.
    setTimeout(tick, 0);
    return part;
  }

  /**
   * What a linked PC has loaded now: the models of its list (loaded, answering or drawing), and whether it has one that
   * is not in the list it lends (its state is "on" with none of the list loaded), with its name when the PC says it.
   */
  function loadedThere(v) {
    const listed = v.models.filter(x => x.loaded || x.busy);
    const names = listed.length ? [] : (Array.isArray(v.loadedNames) ? v.loadedNames : []).filter(n => typeof n === 'string' && n);
    return { listed, names, other: !listed.length && (names.length > 0 || v.look?.state === 'on') };
  }
  const foldsOpen = {};
  let foldOpen = false;
  installBox.hidden = true;

  /**
   * What a button under the head said (Find it on my network, Free its memory), shown beside "This PC is not answering"
   * and kept over a redraw. Unlike `say` it never scrolls the window: the words are where the button is.
   */
  /** @type {any} */
  let nearSaid = null;
  const nearSay = id => {
    const current = stillAt(id);
    return (text, fault = false) => {
      // Said for the PC whose button was pressed only: never in another PC's window, nor kept for it.
      if (!current()) return;
      nearPut(id, text, fault);
    };
  };
  const nearPut = (id, text, fault) => {
    nearSaid = text ? { id, text, fault } : null;
    const p = /** @type {HTMLElement | null} */ (body.querySelector('#pc-near-said'));
    if (!p) return;
    p.textContent = text;
    p.hidden = !text;
    p.className = `pc-warn ${fault ? 'fault-line' : 'hint'}`;
  };

  /**
   * My PC drawn at once from what the page already holds (its processor, RAM, card and version, from the status it reads
   * anyway): a busy PC took 9 to 30 s to answer /api/pc, with the window on "Reading…". The full answer replaces it.
   */
  function herePlaceholder() {
    const hw = app.status?.hardware;
    const gb = n => gbShort(n);
    const specs = [hw?.cpu?.name, hw?.ram?.total ? `${gb(hw.ram.total)} of RAM` : null, hw?.gpu?.name && !hw.gpu.shared ? `${hw.gpu.name}${hw.gpu.total ? ` with ${gb(hw.gpu.total)}` : ''}` : null].filter(Boolean).join(', ');
    return [
      specs ? el('p', { text: specs }) : null,
      app.status?.version ? el('p', { class: 'hint', text: `TOMLIN ${app.status.version}` }) : null,
      el('p', { class: 'hint', role: 'status', text: 'Reading models, staff, permissions and costs…' }),
    ].filter(Boolean);
  }
  /** Opens a PC's window: 'here' for this PC, else a linked PC's id. */
  app.openPc = id => {
    visit++;
    say('');
    nearSaid = null;
    // The log is read again each time the window opens (an open Log fold reads it at once).
    logAsk.shown = null;
    // Its name at once (a linked PC's window said "My PC" until it answered).
    $('#pc-title').textContent = app.pcLabel?.(id || 'here') ?? (id && id !== 'here' ? 'A linked PC' : 'My PC');
    body.replaceChildren(...(id && id !== 'here' ? [el('p', { class: 'hint', text: 'Reading…' })] : herePlaceholder()));
    if (!dlg.open) dlg.showModal();
    load(id || 'here', true);
    // An install onto a drive running for that PC shows its progress pop-up (driveinstall.js).
    if (id && id !== 'here') void app.driveInstall?.watch(id);
  };
  /**
   * Escape with a model's "…" menu open closes the menu only (focus back on its button); the next Escape closes the
   * window. The keydown is stopped before the dialog takes it as its own close request.
   */
  const openMenu = () => dlg.querySelector('details.pc-model-more[open]');
  const closeMenu = menu => {
    menu.open = false;
    menu.querySelector('summary')?.focus();
  };
  dlg.addEventListener('keydown', e => {
    const menu = e.key === 'Escape' ? openMenu() : null;
    if (!menu) return;
    e.preventDefault();
    e.stopPropagation();
    closeMenu(menu);
  });
  dlg.addEventListener('cancel', e => {
    const menu = openMenu();
    if (!menu) return;
    e.preventDefault();
    closeMenu(menu);
  });
  /** Settings > This PC: draws this PC's models list (search, All | Chat | Pictures, sort, Test speed, Hide, Delete) into `host`. */
  app.pcModelsInto = (host, ask, top) => {
    visit++;
    page = host;
    pageAsk = ask;
    pageTop = top ?? null;
    host.replaceChildren(el('p', { class: 'hint', text: 'Reading…' }));
    return load('here');
  };
}
