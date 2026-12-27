// @ts-check
// Ask Help (docs/PLAN-2026-12-17-CHAT-HELP.md): a small chat on the Help page only, beside the help pages. It answers on
// a small chat model of this PC (src/server/help.ts), from TOMLIN's own words, and can show where something is: the
// page's showMe (showme.js) opens it and makes it glow. It never clicks or changes anything.
'use strict';

(() => {
  const box = /** @type {HTMLElement | null} */ (document.getElementById('help-chat'));
  if (!box) return;
  const GiB = 2 ** 30;
  const size = (/** @type {number} */ n) => `${(n / GiB).toFixed(1)} GB`;

  /** What the panel knows: the last /api/help answer, the answer coming now and the question waiting on a yes. */
  const ui = {
    /** @type {any} */ view: null,
    /** @type {AbortController | null} */ running: null,
    /** @type {string} */ ask: '',
    /** @type {string} */ said: '',
    /** @type {boolean} */ fetching: false,
    /** @type {number | null} */ timer: null,
    /** @type {string} The file Download was pressed for, followed until it is listed, fails or is stopped. */ getting: '',
  };

  const head = el('h3', { text: 'Ask Help' });
  const intro = el('p', { class: 'hint', text: 'Ask how to do something. Help answers from these pages and can show you where a setting is. It never clicks or changes anything.' });
  const pick = el('select', { 'aria-label': 'The model Help answers on' });
  const load = el('button', { class: 'btn', type: 'button', text: 'Load' });
  const state = el('span', { class: 'help-chat-state', role: 'status' });
  const modelRow = el('div', { class: 'help-chat-row' }, pick, load, state);
  const askRow = el('div', { class: 'help-chat-ask', role: 'alert' });
  askRow.hidden = true;
  const note = el('p', { class: 'hint', 'aria-live': 'polite' });
  const log = el('div', { class: 'help-chat-log', 'aria-live': 'polite' });
  const input = el('textarea', { 'aria-label': 'Your question for Help', placeholder: 'For example: where do I set how long a model stays loaded?', maxlength: '2000' });
  const send = el('button', { class: 'btn primary', type: 'submit', text: 'Ask' });
  const stop = el('button', { class: 'btn', type: 'button', text: 'Stop' });
  stop.hidden = true;
  const clear = el('button', { class: 'btn quiet', type: 'button', text: 'Clear this chat' });
  const form = el('form', { class: 'help-chat-form' }, input, el('div', { class: 'help-chat-row' }, send, stop, clear));
  box.append(head, intro, modelRow, askRow, note, log, form);

  /** One line of Help's chat; an answer that showed a place says so under it. An answer's Markdown is drawn (lib/helpwords.js). */
  function line(/** @type {{ role: string, content: string, note?: string }} */ l) {
    const out = [l.role === 'user'
      ? el('div', { class: 'help-chat-line user', text: l.content })
      : el('div', { class: 'help-chat-line assistant' }, helpWords(l.content))];
    if (l.note) out.push(el('div', { class: 'help-chat-shown', text: l.note }));
    return out;
  }

  function draw() {
    const v = ui.view;
    if (!v) return;
    const models = /** @type {{ id: string, name: string, bytes: number, recommended: boolean, smaller: boolean }[]} */ (v.models);
    const none = !models.length;
    pick.hidden = none;
    load.hidden = none;
    if (!none) {
      pick.replaceChildren(...models.map(m => el('option', { value: m.id, text: `${m.name} (${size(m.bytes)})${m.recommended ? ' · Recommended' : m.smaller ? ' · For a smaller PC' : ''}` })));
      pick.value = v.pick;
    }
    const loaded = v.state === 'loaded';
    load.textContent = loaded ? 'Loaded' : v.state === 'loading' ? 'Loading…' : 'Load';
    load.disabled = loaded || v.state === 'loading';
    state.textContent = none ? '' : loaded ? 'Ready on this PC.' : v.state === 'loading' ? 'Loading on this PC…' : v.error ? `It did not load: ${v.error}` : 'Not loaded yet.';
    if (none) {
      // One file picked from this PC's card and RAM (src/helpoffer.ts), the other sizes folded under it.
      const o = v.offer;
      const get = el('button', { class: 'btn primary', type: 'button', text: `Download ${o.pick.name} (${size(o.pick.bytes)})` });
      get.addEventListener('click', () => void download(get, o.pick));
      const others = el('details', { class: 'help-other-sizes' }, el('summary', { text: 'Other sizes' }), ...o.others.map((/** @type {any} */ f) => {
        const b = el('button', { class: 'btn', type: 'button', text: `Download ${f.name} (${size(f.bytes)})` });
        b.addEventListener('click', () => void download(b, f));
        return b;
      }));
      modelRow.replaceChildren(el('p', { class: 'hint', text: `There is no small chat model on this PC for Help (one of ${size(v.maxBytes)} or less). ${o.why} Any other small chat model works too.` }), get, others, state);
    } else if (!modelRow.contains(pick)) modelRow.replaceChildren(pick, load, state);
    if (ui.said) state.textContent = ui.said;
    // The chat as kept, unless an answer is being written now (that part is drawn as it comes).
    if (!ui.running) log.replaceChildren(...(/** @type {any[]} */ (v.lines)).flatMap(line));
    log.scrollTop = log.scrollHeight;
    send.disabled = !loaded || !!ui.running;
    stop.hidden = !ui.running;
    clear.disabled = !!ui.running || !v.lines.length;
    // Polled while something moves (a load, a download), so the button and words follow it.
    const moving = v.state === 'loading' || ui.said.startsWith('Downloading');
    if (moving && ui.timer === null) ui.timer = setInterval(() => void refresh(), 2000);
    if (!moving && ui.timer !== null) {
      clearInterval(ui.timer);
      ui.timer = null;
    }
  }

  async function refresh() {
    if (ui.fetching) return;
    ui.fetching = true;
    try {
      ui.view = await api('/api/help');
      // A download that finished: the new model is in the list now.
      if (ui.said.startsWith('Downloading') && ui.view.models.length) ui.said = '';
      // One that failed or was stopped: said, and no longer followed.
      else if (ui.said.startsWith('Downloading')) {
        const j = await api('/api/chatmodels/get').catch(() => null);
        if (j?.name !== ui.getting) { /* another download's end: this one is still followed */ }
        else if (j?.state === 'failed') ui.said = `The download failed: ${j.error}`;
        else if (j?.state === 'stopped') ui.said = 'The download was stopped. Download it again to carry on from where it stopped.';
      }
      draw();
    } catch (e) {
      note.textContent = e.message;
    } finally {
      ui.fetching = false;
    }
  }

  async function download(/** @type {HTMLButtonElement} */ btn, /** @type {{ repo: string, rev: string, name: string }} */ d) {
    btn.disabled = true;
    try {
      await api('/api/chatmodels/get', { repo: d.repo, rev: d.rev, name: d.name });
      ui.getting = d.name;
      app.refreshDownloads?.();
      ui.said = 'Downloading. You can follow it on the Models page; Help lists it here once it is done.';
    } catch (e) {
      ui.said = e.message;
      btn.disabled = false;
    }
    draw();
  }

  async function doLoad(agree = false) {
    askRow.hidden = true;
    load.disabled = true;
    ui.said = '';
    try {
      ui.view = await api('/api/help/load', { model: pick.value, agree });
    } catch (e) {
      if (e.status === 409 && e.data?.ask) {
        // Loading would let go of a model loaded now: asked first, and a no is a no.
        const yes = el('button', { class: 'btn primary', type: 'button', text: 'Yes, load Help' });
        const no = el('button', { class: 'btn', type: 'button', text: 'No' });
        yes.addEventListener('click', () => void doLoad(true));
        no.addEventListener('click', () => {
          askRow.hidden = true;
          load.disabled = false;
        });
        askRow.replaceChildren(el('span', { text: e.data.ask }), yes, no);
        askRow.hidden = false;
        return;
      }
      ui.said = e.message;
    }
    draw();
  }

  pick.addEventListener('change', async () => {
    try {
      ui.view = await api('/api/help/pick', { model: pick.value });
      ui.said = '';
    } catch (e) {
      ui.said = e.message;
    }
    askRow.hidden = true;
    draw();
  });
  load.addEventListener('click', () => void doLoad(false));
  stop.addEventListener('click', () => {
    void api('/api/help/stop', {}).catch(() => undefined);
    ui.running?.abort();
  });
  clear.addEventListener('click', async () => {
    try {
      ui.view = await api('/api/help/clear', {});
    } catch (e) {
      note.textContent = e.message;
    }
    draw();
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      form.requestSubmit();
    }
  });

  /** Asks Help and draws the answer as it comes: its words, and a line for each place it showed. */
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const message = input.value.trim();
    if (!message || ui.running) return;
    const ac = new AbortController();
    ui.running = ac;
    note.textContent = '';
    log.append(...line({ role: 'user', content: message }));
    const answer = el('div', { class: 'help-chat-line assistant', text: 'Help is reading the help pages…' });
    log.append(answer);
    log.scrollTop = log.scrollHeight;
    input.value = '';
    draw();
    try {
      const res = await fetch('/api/help/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message }), signal: ac.signal });
      if (!res.ok || !res.body || !(res.headers.get('content-type') ?? '').includes('event-stream')) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error ?? `TOMLIN answered ${res.status}.`);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const ev = /^event: ([\w-]+)/m.exec(block)?.[1];
          const data = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? '{}');
          if (ev === 'text') answer.replaceChildren(data.text ? helpWords(data.text) : 'Help is reading the help pages…');
          else if (ev === 'show') {
            // The one tool: the page opens at the place and it glows. Nothing is clicked.
            app.showMe?.(data.place);
            log.append(el('div', { class: 'help-chat-shown', text: `Showed you: ${data.place}` }));
          } else if (ev === 'done' || ev === 'stopped') answer.replaceChildren(helpWords(data.text));
          else if (ev === 'error') throw new Error(data.text);
          log.scrollTop = log.scrollHeight;
        }
      }
    } catch (err) {
      if (!ac.signal.aborted) {
        note.textContent = err.message;
        // The question goes back in the box (the kept chat drawn next may not have it), unless something new is typed.
        if (!input.value) input.value = message;
      }
    } finally {
      ui.running = null;
      await refresh();
    }
  });

  // Read when the Help page is first shown, and each time it is opened again.
  const page = document.getElementById('help');
  if (page) {
    let seen = false;
    new IntersectionObserver(entries => {
      const on = entries.some(x => x.isIntersecting);
      if (on && !seen) void refresh();
      seen = on;
    }).observe(page);
  }
})();
