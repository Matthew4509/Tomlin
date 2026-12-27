// @ts-check
// Settings, API (src/server/apps.ts): a key for each other program on this PC that may use TOMLIN, with its ticks (what
// it may do: Recommended, and Advanced in a fold), the PCs it may use, when it ends, its call limit and its idle rule;
// the calls they made (the last 5, or all); and the question shown on screen each time an app wants something that
// needs a yes here (delete staff, delete a model, delete a chat, a big download). Making, changing, pausing or removing
// a key needs this PC's app lock PIN when it has one (askAppPin, nodes.js): an app can never give itself more. With no
// lock, no PIN is asked: anyone at the PC can open TOMLIN anyway. Uses app.js's helpers (el, api, $, askHere, app.copyText).
'use strict';

(() => {
  const dlg = $('#apps-dlg');
  /** @type {any} What /api/apps said last. */
  let view = null;
  /** @type {string | null} The key being changed in the form; null while a new one is made. */
  let editing = null;
  /** Calls shown: the last 5, until Show all. */
  let allCalls = false;
  const CALLS_SHOWN = 5;
  const isAdvanced = (/** @type {string} */ id) => view.ticks.find((/** @type {any} */ t) => t.id === id)?.group === 'advanced';

  const when = (/** @type {string | undefined} */ at) => (at ? new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');
  const fault = (/** @type {string} */ text, box = $('#apps-fault')) => {
    box.textContent = text;
    box.hidden = !text;
  };

  /**
   * A change to the keys, with this PC's app lock PIN asked when the server wants it (and again after a wrong one).
   * Null when the PIN window was cancelled.
   * @param {Record<string, unknown>} body
   * @param {string} button
   * @returns {Promise<any>}
   */
  async function withPin(body, button) {
    /** @type {string | null | undefined} */
    let appPin;
    for (;;) {
      try {
        return await api('/api/apps', appPin === undefined ? body : { ...body, appPin });
      } catch (e) {
        if (!e.data?.needPin) throw e;
        appPin = await askAppPin(appPin === undefined ? '' : e.message, undefined, { about: 'Making, changing or removing an app key needs the PIN (or password) that opens TOMLIN, so an app can never give itself more.', button });
        if (appPin === null) return null;
      }
    }
  }
  app.appKeyChange = withPin;

  function draw() {
    const keys = view?.keys ?? [];
    const tickName = (/** @type {string} */ id) => view.ticks.find((/** @type {any} */ t) => t.id === id)?.label ?? id;
    const pcName = (/** @type {string} */ id) => view.pcs.find((/** @type {any} */ p) => p.id === id)?.name ?? 'a PC no longer linked';
    $('#apps-keys').replaceChildren(...(keys.length ? keys.map((/** @type {any} */ k) => {
      const state = k.expired ? 'Ended' : k.paused ? 'Paused' : 'On';
      return el('section', { class: `apps-key${k.expired || k.paused ? ' is-off' : ''}` },
        el('div', { class: 'apps-key-head' },
          el('strong', { class: 'apps-key-name', text: k.name }),
          el('span', { class: `state apps-key-state${state === 'On' ? ' is-on' : ''}`, text: state }),
          el('span', { class: 'team-actions apps-key-btns' },
            el('button', { class: 'btn', type: 'button', text: 'Change', onclick: () => openForm(k) }),
            el('button', { class: 'btn', type: 'button', text: k.paused ? 'Switch on' : 'Pause', title: k.paused ? 'This key works again' : 'This key is refused until you switch it on again; nothing is deleted', onclick: () => pause(k) }),
            el('button', { class: 'btn danger', type: 'button', text: 'Remove', onclick: () => remove(k) }))),
        ticksPart(k, tickName, pcName),
        el('p', { class: 'hint', text: k.never ? 'Never expires (not recommended).' : `${k.expired ? 'Ended' : 'Ends'} ${when(k.expires)}.` }),
        el('p', { class: 'hint apps-key-last', text: k.last ? `Last used ${when(k.last)}.` : 'Never used.' }));
    }) : [el('p', { class: 'hint', text: 'No keys yet. Press "Make a key" for the first app.' })]));
    const all = view?.log ?? [];
    const log = allCalls ? all : all.slice(0, CALLS_SHOWN);
    $('#apps-log-none').hidden = all.length > 0;
    $('#apps-log').hidden = !all.length;
    $('#apps-log-more-row').hidden = all.length <= CALLS_SHOWN;
    $('#apps-log-count').textContent = allCalls ? `All ${all.length} calls.` : `The last ${CALLS_SHOWN} of ${all.length} calls.`;
    $('#apps-log-more').textContent = allCalls ? 'Show the last 5' : 'Show all';
    $('#apps-log-rows').replaceChildren(...log.map((/** @type {any} */ c) => el('tr', { class: c.status >= 400 ? 'is-refused' : '' },
      el('td', { class: 'apps-log-at', text: when(c.at) }),
      el('td', { text: c.app || 'No key, or a wrong one' }),
      el('td', { text: c.route }),
      el('td', { text: `${c.status >= 400 ? 'Refused' : 'Done'} (${c.status})${c.said ? `: ${c.said}` : ''}` }))));
  }

  /**
   * A key in one short line, "19 permissions, 4 PCs"; which ones, the PCs by name and the call limit in its fold.
   * @param {any} k
   * @param {(id: string) => string} tickName
   * @param {(id: string) => string} pcName
   */
  function ticksPart(k, tickName, pcName) {
    const n = k.ticks.length, pcs = k.pcs.length;
    const head = `${n ? `${n} permission${n === 1 ? '' : 's'}` : 'No permissions yet'}, ${pcs} PC${pcs === 1 ? '' : 's'}`;
    return el('details', { class: 'apps-key-ticks' }, el('summary', { class: 'hint', text: head }),
      el('p', { class: 'hint', text: n ? `May: ${k.ticks.map(tickName).join(', ')}. Frees a model only after it sat unused ${k.idleMinutes ?? 10} minute${k.idleMinutes === 1 ? '' : 's'}${k.ticks.includes('forceFree') ? ' (or at once: Force-free)' : ''}.` : 'May: nothing yet (no ticks).' }),
      el('p', { class: 'hint', text: `PCs: ${k.pcs.map(pcName).join(', ')}. At most ${k.perMinute} calls a minute.` }));
  }

  async function load() {
    try {
      view = await api('/api/apps');
      fault('');
      draw();
    } catch (e) {
      fault(e.message);
    }
  }

  /** @param {any} [k] The key to change; none: a new one. */
  function openForm(k) {
    editing = k?.id ?? null;
    $('#apps-form-title').textContent = k ? `Change the key for ${k.name}` : 'Make a key';
    $('#apps-name').value = k?.name ?? '';
    $('#apps-name').disabled = !!k;
    // One cell a tick, in columns: its name beside the box, what it does folded under it.
    const box = (/** @type {string} */ group, /** @type {any} */ x, /** @type {boolean} */ on, /** @type {string} */ about) => el('div', { class: 'apps-tick' },
      el('label', {}, el('input', { type: 'checkbox', name: group, value: x.id, ...(on ? { checked: '' } : {}) }), ` ${x.label ?? x.name}`),
      about || x.kind === 'ask' ? el('details', { class: 'apps-tick-about' }, el('summary', { text: 'What it does' }), el('p', { class: 'hint', text: `${about ?? ''}${x.kind === 'ask' ? `${about ? ' ' : ''}TOMLIN asks you each time.` : ''}` })) : '');
    // A new key starts with the Recommended ticks; Advanced sits in a fold, open only when the key has one of them.
    const on = (/** @type {any} */ t) => (k ? k.ticks.includes(t.id) : view.recommended.includes(t.id));
    $('#apps-ticks').replaceChildren(...view.ticks.filter((/** @type {any} */ t) => t.group !== 'advanced').map((/** @type {any} */ t) => box('tick', t, on(t), t.about)));
    $('#apps-ticks-advanced').replaceChildren(...view.ticks.filter((/** @type {any} */ t) => t.group === 'advanced').map((/** @type {any} */ t) => box('tick', t, on(t), t.about)));
    $('#apps-advanced').open = view.ticks.some((/** @type {any} */ t) => t.group === 'advanced' && on(t));
    // "CPU threads apps may use" on this PC: for every app's jobs here, saved at once (not with the key).
    threadsShown(/** @type {HTMLSelectElement} */ ($('#apps-compute-threads')), view.computeThreads);
    $('#apps-compute-threads-said').textContent = '';
    $('#apps-pcs').replaceChildren(...view.pcs.map((/** @type {any} */ p) => box('pc', p, k ? k.pcs.includes(p.id) : p.id === 'here', '')));
    $('#apps-days-label').textContent = k ? 'Ends after (days from today; empty: no change)' : 'Ends after (days)';
    $('#apps-days').required = !k;
    $('#apps-days').value = k ? '' : String(view.defaults.days);
    $('#apps-days').max = String(view.defaults.maxDays);
    $('#apps-never').checked = !!k?.never;
    neverShown(k);
    $('#apps-per').value = String(k?.perMinute ?? view.defaults.perMinute);
    $('#apps-per').max = String(view.defaults.maxPerMinute);
    $('#apps-idle').value = String(k?.idleMinutes ?? view.defaults.idleMinutes);
    $('#apps-idle').max = String(view.defaults.maxIdleMinutes);
    $('#apps-save').textContent = k ? 'Save the change' : 'Make the key';
    fault('', $('#apps-form-fault'));
    $('#apps-form').hidden = false;
    $('#apps-make-row').hidden = true;
    (k ? $('#apps-per') : $('#apps-name')).focus();
  }

  function closeForm() {
    $('#apps-form').hidden = true;
    $('#apps-make-row').hidden = false;
  }

  $('#apps-form').addEventListener('submit', async e => {
    e.preventDefault();
    const picked = (/** @type {string} */ group) => [...$('#apps-form').querySelectorAll(`input[name="${group}"]:checked`)].map(i => /** @type {HTMLInputElement} */ (i).value);
    const days = $('#apps-days').value.trim();
    const never = $('#apps-never').checked;
    const body = { action: editing ? 'change' : 'make', ...(editing ? { id: editing } : { name: $('#apps-name').value }), ticks: picked('tick'), pcs: picked('pc'), ...(never ? { never: true } : days ? { days: Number(days) } : {}), perMinute: Number($('#apps-per').value), idleMinutes: Number($('#apps-idle').value) };
    $('#apps-save').disabled = true;
    try {
      const r = await withPin(body, editing ? 'Save the change' : 'Make the key');
      if (!r) return;
      view = r;
      closeForm();
      draw();
      if (r.key) showNew(r.key, body.name ?? '');
    } catch (err) {
      fault(err.message, $('#apps-form-fault'));
    } finally {
      $('#apps-save').disabled = false;
    }
  });
  $('#apps-cancel').addEventListener('click', closeForm);
  /**
   * "Never expires" (not recommended): the days are not asked while it is ticked. A key that never ends, changed back,
   * needs its days.
   * @param {any} [k] The key being changed, if any.
   */
  function neverShown(k = view?.keys?.find((/** @type {any} */ x) => x.id === editing)) {
    const never = $('#apps-never').checked;
    $('#apps-never-warn').hidden = !never;
    $('#apps-days').disabled = never;
    $('#apps-days').required = !never && (!k || !!k.never);
  }
  $('#apps-never').addEventListener('change', () => neverShown());
  $('#apps-tick-recommended').addEventListener('click', () => {
    for (const i of /** @type {NodeListOf<HTMLInputElement>} */ ($('#apps-ticks').querySelectorAll('input[name="tick"]'))) i.checked = view.recommended.includes(i.value);
  });
  $('#apps-compute-threads').addEventListener('change', async e => {
    const sel = /** @type {HTMLSelectElement} */ (e.target);
    // Through the node's save path (public/lib/nodepage.js): the app lock PIN when there is one, as for a key.
    const ok = await nodeShare({ computeThreads: sel.value }, r => { if (view && r?.computeThreads) view.computeThreads = r.computeThreads; });
    $('#apps-compute-threads-said').textContent = ok && view?.computeThreads ? `Saved: an app's job on this PC uses at most ${view.computeThreads.now} threads.` : '';
    if (!ok) threadsShown(sel, view?.computeThreads);
  });
  $('#apps-tick-advanced').addEventListener('click', () => {
    for (const i of /** @type {NodeListOf<HTMLInputElement>} */ ($('#apps-ticks-advanced').querySelectorAll('input[name="tick"]'))) i.checked = true;
  });
  $('#apps-log-more').addEventListener('click', () => {
    allCalls = !allCalls;
    draw();
  });
  $('#apps-make-open').addEventListener('click', () => openForm());

  /** The new key, shown this once with Copy. */
  function showNew(/** @type {string} */ key, /** @type {unknown} */ name) {
    $('#apps-new-name').textContent = `The key for ${String(name)} is made.`;
    $('#apps-new-key').value = key;
    $('#apps-new-said').textContent = '';
    $('#apps-new').hidden = false;
    $('#apps-new-copy').focus();
  }
  app.appKeyShow = showNew;
  $('#apps-new-copy').addEventListener('click', async () => {
    const ok = await app.copyText($('#apps-new-key').value);
    $('#apps-new-said').textContent = ok ? 'Copied. Paste it into the app, then press "I have copied it".' : 'Could not copy here: select the key in the box and copy it with Ctrl+C.';
  });
  $('#apps-new-done').addEventListener('click', () => {
    $('#apps-new-key').value = '';
    $('#apps-new').hidden = true;
  });

  /** @param {any} k */
  async function pause(k) {
    try {
      const r = await withPin({ action: 'pause', id: k.id, paused: !k.paused }, k.paused ? 'Switch it on' : 'Pause the key');
      if (!r) return;
      view = r;
      draw();
    } catch (e) {
      fault(e.message);
    }
  }

  /** @param {any} k */
  async function remove(k) {
    if (!(await askHere($('#apps-ask'), `Remove the key for ${k.name}? The app stops working with TOMLIN at once. To let it in again you would make a new key.`, 'Remove the key', 'Keep it'))) return;
    try {
      const r = await withPin({ action: 'remove', id: k.id }, 'Remove the key');
      if (!r) return;
      view = r;
      draw();
    } catch (e) {
      fault(e.message);
    }
  }

  $('#apps-build-copy').addEventListener('click', async () => {
    try {
      const ok = await app.copyText((await api('/api/apps/prompt')).prompt);
      $('#apps-build-said').textContent = ok ? 'Copied: paste it into Claude, then say what the app should do.' : 'Could not copy here.';
    } catch (e) {
      $('#apps-build-said').textContent = e.message;
    }
  });

  // Opened from Settings, API (homeview.js): a page beside the Settings menu, as Hire staff is (home.js showAsPage), with
  // the breadcrumb "Settings › API" as its way back. Leaving it for another page closes it.
  app.openApps = () => {
    closeForm();
    allCalls = false;
    $('#apps-new').hidden = true;
    app.showAsPage(dlg, 'api');
    // The page's heading takes the focus, as on every other Settings page (it has no entry in home.js's page list).
    const title = $('#apps-title');
    title.tabIndex = -1;
    setTimeout(() => { if (dlg.open && !document.activeElement?.closest('dialog[open]:not(.as-page)')) title.focus({ preventScroll: true }); }, 0);
    void load();
  };
  // A key shown and not yet copied is not kept in the page after the page closes.
  dlg.addEventListener('close', () => {
    $('#apps-new-key').value = '';
    $('#apps-new').hidden = true;
  });

  // ---- An app is asking: shown on top of whatever is open, until Allow or Don't allow (or its 5 minutes run out) ----

  const wants = $('#apps-wants');
  /** @type {any} The question on screen now. */
  let asking = null;
  /** Questions answered here whose answer is on its way: not shown again by a poll that crossed it. */
  const answered = new Set();

  function showAsk(/** @type {any} */ a) {
    asking = a;
    $('#apps-wants-text').textContent = `The app "${a.app}" wants to ${a.what}`;
    // What it would set up (an agent job's whole recipe): shown in full, so Allow is for what is on screen.
    const job = $('#apps-wants-job');
    const lines = Array.isArray(a.lines) ? a.lines : [];
    job.replaceChildren(...lines.map(l => { const d = document.createElement('div'); d.textContent = String(l); return d; }));
    job.hidden = !lines.length;
    const task = typeof a.task === 'string' ? a.task : '';
    $('#apps-wants-task').textContent = task;
    $('#apps-wants-task').hidden = !task;
    $('#apps-wants-task-said').hidden = !task;
    $('#apps-wants-left').textContent = `Nothing happens until you press Allow. With no answer by ${new Date(a.until).toLocaleTimeString([], { timeStyle: 'short' })}, the answer is no.`;
    $('#apps-wants-fault').hidden = true;
    if (!wants.open) wants.showModal();
    $('#apps-wants-no').focus();
    // Allow waits a moment before it takes a click: a double-click on the last Allow, or a click on its way as this
    // question comes up, does not say yes to a question nobody has read (as the chat's cards do).
    const yes = /** @type {HTMLButtonElement} */ ($('#apps-wants-yes'));
    yes.disabled = true;
    setTimeout(() => { if (asking === a) yes.disabled = false; }, 700);
  }

  async function answer(/** @type {boolean} */ allow) {
    const a = asking;
    if (!a) return;
    try {
      await api('/api/apps', { action: 'answer', id: a.id, allow });
    } catch (e) {
      // Answered already, or out of time: said, and the window closes at the next look.
      if (e.status !== 404) {
        $('#apps-wants-fault').textContent = e.message;
        $('#apps-wants-fault').hidden = false;
        return;
      }
    }
    answered.add(a.id);
    asking = null;
    if (wants.open) wants.close();
    if (dlg.open) void load();
    void look();
  }
  $('#apps-wants-yes').addEventListener('click', () => void answer(true));
  $('#apps-wants-no').addEventListener('click', () => void answer(false));
  // Escape is a no, said to the app at once: it is never left waiting behind a closed window.
  wants.addEventListener('cancel', e => {
    e.preventDefault();
    void answer(false);
  });
  // The X closes the window too: a question still on screen is then a no, as Don't allow (the X only hid it, and the
  // next look showed it again). After Allow, Don't allow or a question gone, `asking` is null and nothing is sent.
  wants.addEventListener('close', () => {
    if (asking) void answer(false);
  });

  async function look() {
    if (app.lockShown) return;
    try {
      const asks = (await api('/api/apps/asks')).asks.filter((/** @type {any} */ a) => !answered.has(a.id));
      if (asking && !asks.some((/** @type {any} */ a) => a.id === asking.id)) {
        // Its time ran out, the app stopped waiting, or another window answered it.
        asking = null;
        if (wants.open) wants.close();
      }
      if (!asking && asks.length) showAsk(asks[0]);
    } catch { /* locked, or TOMLIN is restarting: asked again at the next look */ }
  }
  setInterval(look, 3000);
})();
