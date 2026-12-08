// @ts-check
// Apps (src/server/apps.ts): a key for each other program on this PC that may use TOMLIN, with its ticks (what it may
// do), the PCs it may use, when it ends and its call limit; the calls they made; and the question shown on screen each
// time an app wants something that needs a yes here (delete staff, delete a model, delete a chat, a big download).
// Making, changing, pausing or removing a key needs this PC's app lock PIN (askAppPin, nodes.js): an app can never
// give itself more. Uses app.js's helpers (el, api, $, askHere, app.copyText).
'use strict';

(() => {
  const dlg = $('#apps-dlg');
  /** @type {any} What /api/apps said last. */
  let view = null;
  /** @type {string | null} The key being changed in the form; null while a new one is made. */
  let editing = null;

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
        el('p', { class: 'hint', text: `May: ${k.ticks.length ? k.ticks.map(tickName).join(', ') : 'nothing yet (no ticks)'}.` }),
        el('p', { class: 'hint', text: `PCs: ${k.pcs.map(pcName).join(', ')}. ${k.expired ? 'Ended' : 'Ends'} ${when(k.expires)}. At most ${k.perMinute} calls a minute.` }),
        el('p', { class: 'hint apps-key-last', text: k.last ? `Last used ${when(k.last)}.` : 'Never used.' }));
    }) : [el('p', { class: 'hint', text: 'No keys yet. Press "Make a key" for the first app.' })]));
    const log = view?.log ?? [];
    $('#apps-log-none').hidden = log.length > 0;
    $('#apps-log').hidden = !log.length;
    $('#apps-log-rows').replaceChildren(...log.map((/** @type {any} */ c) => el('tr', { class: c.status >= 400 ? 'is-refused' : '' },
      el('td', { class: 'apps-log-at', text: when(c.at) }),
      el('td', { text: c.app || 'No key, or a wrong one' }),
      el('td', { text: c.route }),
      el('td', { text: `${c.status >= 400 ? 'Refused' : 'Done'} (${c.status})${c.said ? `: ${c.said}` : ''}` }))));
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
    const box = (/** @type {string} */ group, /** @type {any} */ x, /** @type {boolean} */ on, /** @type {string} */ about) => el('label', { class: 'apps-tick' },
      el('input', { type: 'checkbox', name: group, value: x.id, ...(on ? { checked: '' } : {}) }),
      el('span', {}, el('strong', { text: x.kind === 'ask' ? `${x.label} (asks you each time)` : x.label ?? x.name }), about ? el('span', { class: 'hint', text: ` ${about}` }) : ''));
    $('#apps-ticks').replaceChildren(...view.ticks.map((/** @type {any} */ t) => box('tick', t, !!k?.ticks.includes(t.id), t.about)));
    $('#apps-pcs').replaceChildren(...view.pcs.map((/** @type {any} */ p) => box('pc', p, k ? k.pcs.includes(p.id) : p.id === 'here', '')));
    $('#apps-days-label').textContent = k ? 'Ends after (days from today; empty: no change)' : 'Ends after (days)';
    $('#apps-days').required = !k;
    $('#apps-days').value = k ? '' : String(view.defaults.days);
    $('#apps-days').max = String(view.defaults.maxDays);
    $('#apps-per').value = String(k?.perMinute ?? view.defaults.perMinute);
    $('#apps-per').max = String(view.defaults.maxPerMinute);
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
    const body = { action: editing ? 'change' : 'make', ...(editing ? { id: editing } : { name: $('#apps-name').value }), ticks: picked('tick'), pcs: picked('pc'), ...(days ? { days: Number(days) } : {}), perMinute: Number($('#apps-per').value) };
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

  $('#apps-open').addEventListener('click', e => {
    // The button sits in the fold's heading: pressing it opens the window, and leaves the fold as it is.
    e.preventDefault();
    closeForm();
    $('#apps-new').hidden = true;
    dlg.showModal();
    void load();
  });
  app.openApps = () => $('#apps-open').click();
  // A key shown and not yet copied is not kept in the page after the window closes.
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
    $('#apps-wants-left').textContent = `Nothing happens until you press Allow. With no answer by ${new Date(a.until).toLocaleTimeString([], { timeStyle: 'short' })}, the answer is no.`;
    $('#apps-wants-fault').hidden = true;
    if (!wants.open) wants.showModal();
    $('#apps-wants-no').focus();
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
