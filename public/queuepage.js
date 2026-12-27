// @ts-check
// The Queue page (index.html #queue-page): reached from the left menu under Planner. One column per PC (this PC first,
// linked PCs that are on, then the ones that are off), each with the work lined up for it, what runs now on top: who
// does it, the task and the project. A project's items are spread over the PCs of their doers (lib/queuecols.js).
// Stop, Cancel and the arrows stay in Home's Queue panel. Split the queue: a card for each hire with messages waiting
// behind the one running, to share them with other PCs that hold the same model (src/server/queuesplit.ts). Read
// again every 4 s while the page shows; ticks not yet sent are kept through each reading.
// Uses app.js's helpers ($, el, api, app), home.js's setView and homeUi, and lib/plannerstages.js.
// Everything here sits in one block: page scripts share one global scope, so no name of this file can clash.
'use strict';
{
  /** `readFault`: the line under the page says a read failed (a good read clears that, and only that). */
  const qp = { timer: 0, /** @type {Record<string, string[]>} */ ticks: {}, sending: false, readFault: false };
  const time = n => (n < 60 ? `${n} s` : n < 3600 ? `${Math.floor(n / 60)} min` : `${Math.floor(n / 3600)} h ${Math.floor((n % 3600) / 60)} min`);

  function say(text, bad = false) {
    const s = $('#queue-page-said');
    s.textContent = text ?? '';
    s.classList.toggle('bad', !!text && bad);
  }

  async function read() {
    // W7: the staff as last known (?known=1): only names, roles and models are used here (the PCs' state is homeUi.pcs),
    // and the full read waits on every linked PC's hello (about 4 s with PCs off), so the page was empty that long on
    // opening, and each 4 s read sent a round of hellos.
    const [q, s, setup, split] = await Promise.all([api('/api/queue'), api('/api/staff?known=1').catch(() => null), api('/api/jobs/setup').catch(() => null), api('/api/queue/split').catch(() => null)]);
    const items = q.items ?? [];
    const draws = new Set((setup?.artists ?? []).map(a => a.id));
    const staff = (s?.staff ?? []).map(m => ({ id: m.id, name: m.name, role: String(m.role ?? ''), model: m.model ?? '', draws: draws.has(m.id) }));
    const ids = [...new Set(items.filter(x => x.kind === 'project' && (x.state === 'waiting' || x.state === 'running')).map(x => x.project))];
    /** @type {Record<string, any>} */
    const jobs = {};
    await Promise.all(ids.map(async id => {
      jobs[id] = await api(`/api/jobs/get?id=${encodeURIComponent(id)}`).catch(() => null);
      if (!jobs[id]) jobs[id] = { job: { steps: [] }, team: (await api(`/api/projects/get?id=${encodeURIComponent(id)}`).catch(() => null))?.team ?? {} };
    }));
    const pcs = [{ id: 'here', label: app.pcLabel?.('here') ?? 'This PC', offline: false },
      ...(homeUi.pcs ?? []).map(p => ({ id: p.id, label: app.pcLabel?.(p.id) ?? p.name, offline: p.activity === 'offline' }))];
    const got = queueColumns(items, jobs, staff, pcs);
    // The off system of a box whose other system answers now is that PC: no empty column of its own (UI walk P1-1, P3-7).
    return { paused: !!q.paused, split: split?.cards ?? [], ...got, cols: got.cols.filter(c => c.cards.length || !app.pcIsTwin?.(c.id)) };
  }

  const card = c => el('li', { class: `qp-card st-${c.state}`, 'data-key': c.key },
    el('span', { class: 'qp-who', text: c.who }),
    el('span', { class: 'qp-task', text: c.task }),
    c.project ? el('span', { class: 'qp-sub', text: c.project }) : '',
    el('span', { class: 'qp-sub', text: c.state === 'running'
      ? [c.note && c.note !== 'Running now' ? c.note : 'Running now', c.seconds != null ? `for ${time(c.seconds)}` : '', c.eta != null ? `about ${time(c.eta)} left` : ''].filter(Boolean).join(' · ')
      : c.note }));

  /** Share the queue (lanes ticked) or Stop sharing (stop) for one hire; the cards come back with the answer. */
  async function share(staffId, body) {
    if (qp.sending) return;
    qp.sending = true;
    try {
      const r = await api('/api/queue/split', { staff: staffId, ...body });
      delete qp.ticks[staffId];
      drawSplit(r.cards ?? []);
      say(r.said ?? '');
    } catch (e) {
      say(e.message, true);
    } finally {
      qp.sending = false;
    }
  }

  /** One card per hire: a row per other PC, tickable when it holds the same model file and answers now. */
  function drawSplit(cards) {
    const box = $('#queue-page-split');
    box.hidden = !cards.length;
    for (const id of Object.keys(qp.ticks)) if (!cards.some(c => c.staff.id === id)) delete qp.ticks[id];
    // Drawn again every 4 s: the keyboard stays on the same tick or button (data-key).
    keepPlace(box, () => box.replaceChildren(...cards.map(c => {
      const first = String(c.staff.name).split(/\s+/)[0];
      const ticked = qp.ticks[c.staff.id] ?? c.rows.filter(r => r.ticked).map(r => r.lane);
      const rows = c.rows.map(r => {
        const pick = el('input', { type: 'checkbox', value: r.lane, 'data-key': `qp-tick:${c.staff.id}:${r.lane}` });
        pick.checked = r.can && ticked.includes(r.lane);
        pick.disabled = !r.can;
        pick.addEventListener('change', () => {
          const now = new Set(qp.ticks[c.staff.id] ?? ticked);
          if (pick.checked) now.add(r.lane); else now.delete(r.lane);
          qp.ticks[c.staff.id] = [...now];
        });
        return el('li', { class: `qp-split-row${r.can ? '' : ' off'}` }, el('label', {}, pick, el('span', { text: r.name }), el('span', { class: 'qp-sub', text: r.words })));
      });
      const go = el('button', { class: 'btn', type: 'button', 'data-key': `qp-share:${c.staff.id}`, text: 'Share the queue' });
      go.disabled = !c.rows.some(r => r.can);
      go.addEventListener('click', () => share(c.staff.id, { lanes: qp.ticks[c.staff.id] ?? ticked }));
      const stop = el('button', { class: 'btn quiet', type: 'button', 'data-key': `qp-stop:${c.staff.id}`, text: 'Stop sharing' });
      stop.hidden = !c.sharing.length;
      stop.addEventListener('click', () => share(c.staff.id, { stop: true }));
      return el('section', { class: 'qp-split-card', 'aria-label': `Split the queue: ${c.staff.name}` },
        el('h3', { text: `Split the queue: ${first} (on ${c.home})` }),
        el('p', { class: 'qp-sub', text: c.line }),
        rows.length ? el('ul', { class: 'qp-split-rows' }, ...rows) : el('p', { class: 'hint', text: 'No other PC is linked to this one.' }),
        el('div', { class: 'qp-split-go' }, go, stop));
    })));
  }

  function draw(d) {
    drawSplit(d.split ?? []);
    const busy = d.cols.reduce((n, c) => n + c.cards.length, 0) + d.loose.length;
    $('#queue-page-line').textContent = (d.paused ? 'The queue is stopped: nothing new starts until Resume (Home). ' : '')
      + (busy ? `${busy} task${busy === 1 ? '' : 's'} lined up or running.` : 'Nothing in the queue.');
    const loose = $('#queue-page-loose');
    loose.hidden = !d.loose.length;
    loose.replaceChildren(...(d.loose.length ? [el('h3', { text: 'Not given a PC yet' }), el('ol', { class: 'qp-cards qp-row' }, ...d.loose.map(card))] : []));
    $('#queue-page-cols').replaceChildren(...d.cols.map(c => el('section', { class: `qp-col${c.offline ? ' off' : ''}`, 'aria-label': c.label },
      el('h3', { class: 'qp-pc' }, el('span', { text: c.label }), el('span', { class: 'qp-sub', text: c.offline ? 'Offline' : c.cards.length ? `${c.cards.length} lined up` : 'Free' })),
      c.cards.length ? el('ol', { class: 'qp-cards' }, ...c.cards.map(card)) : el('p', { class: 'hint', text: c.offline ? 'Off: nothing can run here.' : 'Nothing lined up.' }))));
  }

  /** `poll`: the 4 s look: a good answer leaves the line under the page as it is (the answer to Share the queue stays). */
  async function refresh(poll = false) {
    try {
      draw(await read());
      if (!poll || qp.readFault) say('');
      qp.readFault = false;
    } catch (e) {
      say(e.message, true);
      qp.readFault = true;
    }
  }

  function tick() {
    clearTimeout(qp.timer);
    qp.timer = setTimeout(async () => {
      if (homeUi.view !== 'queue') return;
      await refresh(true);
      tick();
    }, 4000);
  }

  app.openQueuePage = async () => {
    for (const d of /** @type {NodeListOf<HTMLDialogElement>} */ (document.querySelectorAll('dialog[open]'))) if (!d.classList.contains('as-page')) d.close();
    setView('queue');
    $('#queue-page').scrollTop = 0;
    await refresh();
    tick();
  };

  $('#queue-page-back').addEventListener('click', () => setView('home'));
  $('#rail-queue').addEventListener('click', () => app.openQueuePage());
}
