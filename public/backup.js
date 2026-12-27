// @ts-check
// Backup when a PC is off (PLAN phases 4+5): when neither of a hire's brains can answer, the chat asks what to do
// instead. Send the last message to someone else who is online (the Send to window, to read it first), or pick another
// model for them: PC | Model rows (same model first; a smaller one answers as an intern, drafts only), filtered by All,
// Fits this PC, Fits a chosen PC. Their own PC's models come first; the rest of the network shows after "Move to
// another PC". The message is sent again once a backup is picked: until their PC is back (the default; not offered
// when the model itself is gone), or always (it becomes their first choice).
'use strict';

const backupDlg = $('#backup-dlg');
/** Each opening of the window counts one: a pick answered after its window closed, or opened again, sends nothing. */
let backupTurn = 0;

/**
 * `typedKey`: the chat the message was typed in (chatview.js chatKey; its box holds the message now), and `picture` the
 * picture that went with it. The message is sent again only while this opening of the window is still open and that
 * chat is still the one on screen; else the backup is kept and it says the message waits in its box (third audit UI08).
 * @param {any} data
 * @param {string} message
 * @param {string} [typedKey]
 * @param {string | null} [picture]
 */
app.openBackup = (data, message, typedKey = app.chatKey?.() ?? '', picture = null) => {
  const turn = ++backupTurn;
  const first = data.name.split(/\s+/)[0];
  const fault = el('div', { class: 'fault', role: 'alert', hidden: true });
  let pick = data.choices[0]?.ref ?? '';
  // The filter: 'all', 'here' (fits this PC) or 'pc' (fits the PC chosen beside it).
  let show = 'all';
  // Their own PC first ("This PC" or the linked PC they run on); the network only after Move to another PC (or at once
  // when their PC has nothing to offer).
  const own = (homeUi.data?.staff ?? []).find(s => s.id === data.hire)?.pc || 'This PC';
  const onOwn = c => c.pc.toLowerCase() === own.toLowerCase();
  let wide = !data.choices.some(onOwn);
  const pcs = [...new Map(data.choices.filter(c => c.pcId && c.pcId !== 'here').map(c => [c.pcId, c.pc])).entries()];
  let pcPick = pcs[0]?.[0] ?? '';
  const fits = c => c.fit !== 'no';
  const filtered = c => show === 'all' || (show === 'here' ? c.pcId === 'here' && fits(c) : c.pcId === pcPick && fits(c));
  // Before Move to another PC: their own PC's models only; after it, the filters over every PC.
  const shown = () => data.choices.filter(c => (wide ? filtered(c) : onOwn(c)));

  // ---- Someone else who is online: the last message goes to them (Send to opens with it, to read before it goes) ----
  const others = (homeUi.data?.staff ?? []).filter(s => s.kind !== 'image' && s.id !== data.hire && s.activity !== 'offline' && s.activity !== 'owner');
  const sendTo = el('div', { class: 'backup-send' },
    el('h3', { text: 'Send your last message to' }),
    others.length
      ? el('div', { class: 'team-actions' }, ...others.map(s => el('button', { class: 'btn', type: 'button', text: s.name, title: `Opens Send to with your message and ${s.name} picked: read it, then send`, 'data-backup-choice': '', onclick: () => {
        if (busy) return;
        backupDlg.close();
        // Once Send to has sent it, it comes out of the box of the chat it was typed in, so it is not sent twice from there.
        app.openSend({ text: message, who: `staff:${s.id}`, fromBox: { key: typedKey, message } });
      } })))
      : el('p', { class: 'hint', text: 'Nobody else on the team is online now.' }));

  // ---- Or another model for them: the filters, then PC | Model ----
  const list = el('div', { class: 'backup-list', role: 'radiogroup', 'aria-label': `Models ${first} can use now` });
  const chips = el('div', { class: 'g-shelves backup-filter', role: 'group', 'aria-label': 'Which models to show' });
  const pcSel = pcs.length ? el('select', { 'aria-label': 'The PC to fit' }, ...pcs.map(([id, name]) => el('option', { value: id, text: name }))) : null;
  pcSel?.addEventListener('change', () => {
    pcPick = pcSel.value;
    show = 'pc';
    draw();
  });
  const chip = (id, text) => el('button', { class: 'g-shelf', type: 'button', 'data-show': id, text, onclick: () => { show = id; draw(); } });
  chips.append(chip('all', 'All'), chip('here', 'Fits this PC'), ...(pcSel ? [chip('pc', 'Fits'), pcSel] : []));
  const tagsOf = c => [c.same ? 'same model' : c.intern ? 'smaller: answers as an intern, drafts only' : 'another model', c.ready ? 'answers now' : 'loads first', c.fit === 'tight' ? 'tight on memory' : c.fit === 'no' ? 'may not fit that PC' : ''].filter(Boolean).join(' · ');
  const widen = el('button', { class: 'btn', type: 'button', text: 'Move to another PC', title: `Shows the models available on your network, on every PC that is on`, onclick: () => { wide = true; draw(); } });
  function draw() {
    chips.hidden = !wide;
    widen.hidden = wide;
    for (const b of /** @type {NodeListOf<HTMLElement>} */ (chips.querySelectorAll('[data-show]'))) b.setAttribute('aria-pressed', String(b.dataset.show === show));
    const rows = shown();
    if (!rows.some(c => c.ref === pick)) pick = rows[0]?.ref ?? '';
    list.replaceChildren(el('div', { class: 'backup-head', 'aria-hidden': 'true' }, el('span', {}), el('span', { text: 'PC' }), el('span', { text: 'Model' })),
      ...(rows.length ? rows.map(c => {
        const radio = el('input', { type: 'radio', name: 'backup-pick', value: c.ref, 'aria-label': `${c.pc}, ${c.model}` });
        radio.checked = c.ref === pick;
        radio.addEventListener('change', () => { pick = c.ref; goBtns(); });
        return el('label', { class: 'backup-row' }, radio, el('span', { class: 'backup-pc', text: c.pc }),
          el('span', {}, el('strong', { text: c.model }), el('br'), el('span', { class: 'hint', text: tagsOf(c) })));
      }) : [el('p', { class: 'hint', text: 'None of them fits that. Press All to see every one.' })]));
    goBtns();
  }

  // ---- The model is gone from a linked PC and the same one is here: sent back with one press, then the chat goes on ----
  const r = data.gone && data.reload ? data.reload : null;
  const gbs = n => `${(n / 2 ** 30).toFixed(n >= 10 * 2 ** 30 ? 0 : 1)} GB`;
  const loadNote = el('p', { class: 'hint', role: 'status', hidden: true });
  const loadBtn = r ? el('button', { class: 'btn primary', type: 'button', text: 'Yes, and return to chat', 'data-key': 'backup-reload', title: `Sends ${r.name} from this PC to "${r.pcName}", then sends your message again` }) : null;
  loadBtn?.addEventListener('click', async () => {
    if (busy) return;
    lock(true);
    fault.hidden = true;
    const say = t => { loadNote.textContent = t; loadNote.hidden = false; };
    const doing = r.where === 'memory' ? `Streaming ${r.name} into the memory of "${r.pcName}"` : `Copying ${r.name} to "${r.pcName}"`;
    try {
      say(`${doing}…`);
      const started = (await api('/api/network/send', { pc: r.pc, kind: 'chat', model: r.model, ...(r.where === 'memory' ? { where: 'memory' } : {}) })).transfer;
      let t = started;
      while (t.state === 'working') {
        await new Promise(res => setTimeout(res, 2000));
        if (!backupDlg.open || turn !== backupTurn) return void lock(false);
        try {
          t = (await api('/api/network/transfers')).transfers.find(x => x.id === started.id) ?? { ...started, state: 'failed', said: 'TOMLIN was restarted while it worked.' };
        } catch {
          // TOMLIN did not answer just now: asked again.
        }
        if (t.state === 'working') say(t.queued ? `${r.name}: waiting for its turn…` : `${doing}: ${t.bytes ? Math.min(99, Math.floor((t.done / t.bytes) * 100)) : 0}%…`);
      }
      if (t.state !== 'done') throw new Error(t.said || `${r.name} did not reach "${r.pcName}".`);
      // Sent again as it was: words typed after it in the box since stay there (outside audit C01).
      again(`${r.name} is on "${r.pcName}" now`);
    } catch (err) {
      lock(false);
      loadNote.hidden = true;
      fault.textContent = err.message;
      fault.hidden = false;
    }
  });
  const reloadPart = r ? el('div', { class: 'backup-reload' },
    el('p', { text: `Model not on "${r.pcName}". Load it from This PC?` }),
    el('p', { class: 'hint', text: `${r.name}, ${gbs(r.bytes)}: ${r.where === 'memory' ? `streamed into its memory (gone again when "${r.pcName}" is turned off)` : 'copied to its drive'}.` }),
    el('div', { class: 'team-actions' }, loadBtn), loadNote) : null;

  const go = how => el('button', { class: `btn${how === (data.gone ? 'always' : 'back') && !r ? ' primary' : ''}`, type: 'button', 'data-go': how, text: how === 'back' ? `Until ${first}'s PC is back` : `Use this for ${first} from now on`, onclick: async () => {
    // One pick at a time: both choices (and the others in the window) wait while one is on its way, so one setting is
    // saved and the message is sent again once (third audit UI09). Asking a linked PC that is off takes up to 3 s.
    if (busy) return;
    lock(true);
    try {
      await api('/api/staff/backup', { id: data.hire, ref: pick, for: how });
      // Sent again as it was: words typed after it in the box since stay there (outside audit C01).
      again(`The backup for ${first} is set`);
    } catch (err) {
      lock(false);
      fault.textContent = err.message;
      fault.hidden = false;
    }
  } });
  // The model itself is gone: waiting for "their PC to be back" brings nothing back, so that one is not offered.
  const buttons = data.choices.length ? (data.gone ? [go('always')] : [go('back'), go('always')]) : [];
  // Nothing picked (a filter shows none): the buttons wait. While a pick is on its way, every choice waits.
  let busy = false;
  const goBtns = () => { for (const b of buttons) b.disabled = busy || !pick; };
  const lock = on => {
    busy = on;
    goBtns();
    if (loadBtn) loadBtn.disabled = on;
    for (const b of /** @type {HTMLButtonElement[]} */ ([...sendTo.querySelectorAll('[data-backup-choice]')])) b.disabled = on;
  };
  /**
   * The pick is in: the message is sent again, once, into the chat it was typed in, only while this opening of the
   * window is still open and that chat is on screen. Otherwise nothing is sent or put in any box: the message waits in
   * the box of the chat it was typed in, and that is said (third audit UI08).
   */
  const again = done => {
    const open = turn === backupTurn && backupDlg.open;
    if (open) backupDlg.close();
    if (open && app.sendAgain(message, typedKey, picture) !== false) return;
    app.chatNote(`${done}, but ${open ? 'another chat was opened meanwhile' : 'the window was closed before it was'}, so your message was not sent again. It waits in the box of the chat it was typed in: press Send there.`);
  };

  backupDlg.replaceChildren(el('div', { class: 'help-body' },
    el('h2', { id: 'backup-title', text: data.gone ? `${first}'s model is gone.` : data.off ? `${first}'s PC is offline.` : `${first}'s own model cannot answer now.` }),
    data.why ? el('p', { class: 'hint', text: `Why: ${data.why}.` }) : null,
    reloadPart,
    // The model itself is gone: what TOMLIN knows that could take its place. Only said; each action named is a button of its own.
    // With the one-press load back offered, the long suggestions are left out: the other models stay below.
    ...(data.gone && !r ? [el('p', { text: data.suggest?.length ? 'Suggested:' : `TOMLIN knows of no close match: pick another model for ${first} below, or in Team.` }), ...(data.suggest ?? []).map(s => el('p', { class: 'hint', text: s })), el('p', { class: 'hint', text: 'Nothing is copied, sent or changed until you press it.' })] : []),
    sendTo,
    el('h3', { text: `Or use another model for ${first}` }),
    ...(data.choices.length ? [chips, list, el('div', { class: 'team-actions' }, widen)] : [el('p', { text: `No PC that is on has a chat model that fits. Connect one on another PC, or wait for ${first}'s PC.` })]),
    ...(data.others ?? []).map(o => el('p', { class: 'hint', text: `${o.pc}: ${o.why}.` })),
    el('p', { class: 'hint', text: 'This allows you to keep the chat, the history while changing the model or PC.' }),
    fault,
    el('div', { class: 'team-actions backup-go' }, ...buttons,
      el('button', { class: 'btn quiet', type: 'button', text: 'Cancel', onclick: () => backupDlg.close() }))));
  if (data.choices.length) draw();
  backupDlg.showModal();
};
