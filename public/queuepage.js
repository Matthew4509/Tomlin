// @ts-check
// The Queue page (index.html #queue-page): reached from the left menu under Planner. One column per PC (this PC first,
// linked PCs that are on, then the ones that are off), each with the work lined up for it, what runs now on top: who
// does it, the task and the project. A project's items are spread over the PCs of their doers (lib/queuecols.js).
// Read only: Stop, Cancel and the arrows stay in Home's Queue panel. Read again every 4 s while the page shows.
// Uses app.js's helpers ($, el, api, app), home.js's setView and homeUi, and lib/plannerstages.js.
// Everything here sits in one block: page scripts share one global scope, so no name of this file can clash.
'use strict';
{
  const qp = { timer: 0 };
  const time = n => (n < 60 ? `${n} s` : n < 3600 ? `${Math.floor(n / 60)} min` : `${Math.floor(n / 3600)} h ${Math.floor((n % 3600) / 60)} min`);

  function say(text, bad = false) {
    const s = $('#queue-page-said');
    s.textContent = text ?? '';
    s.classList.toggle('bad', !!text && bad);
  }

  async function read() {
    const [q, s, setup] = await Promise.all([api('/api/queue'), api('/api/staff').catch(() => null), api('/api/jobs/setup').catch(() => null)]);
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
    return { paused: !!q.paused, ...queueColumns(items, jobs, staff, pcs) };
  }

  const card = c => el('li', { class: `qp-card st-${c.state}`, 'data-key': c.key },
    el('span', { class: 'qp-who', text: c.who }),
    el('span', { class: 'qp-task', text: c.task }),
    c.project ? el('span', { class: 'qp-sub', text: c.project }) : '',
    el('span', { class: 'qp-sub', text: c.state === 'running'
      ? [c.note && c.note !== 'Running now' ? c.note : 'Running now', c.seconds != null ? `for ${time(c.seconds)}` : '', c.eta != null ? `about ${time(c.eta)} left` : ''].filter(Boolean).join(' · ')
      : c.note }));

  function draw(d) {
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

  async function refresh() {
    try {
      draw(await read());
      say('');
    } catch (e) {
      say(e.message, true);
    }
  }

  function tick() {
    clearTimeout(qp.timer);
    qp.timer = setTimeout(async () => {
      if (homeUi.view !== 'queue') return;
      await refresh();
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
