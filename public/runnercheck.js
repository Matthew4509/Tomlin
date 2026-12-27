// @ts-check
// The first-run runner test (src/server/runnercheck.ts) and the ask to install a runner Max mode needs. One dialog:
// offered once a session when a card runner and a chat model are here and nothing is recorded for this card (Start the
// test, or Skip with its warning always in view), then each runner as it is tried, then the result. Models, Model runners
// opens it again. The same dialog asks, with the size and where it comes from, before a runner is installed on this PC or
// sent to a linked PC for Max mode; nothing is installed before that button is pressed. Uses app.js's helpers ($, el, api, app).
'use strict';

const rcheck = { timer: 0, poll: 0, offered: false, asked: new Set(), manual: false, chatShown: false, chatted: false };

const rcBox = () => $('#runner-check-dlg');
const rcGB = n => `${(Math.round((n / 2 ** 30) * 10) / 10).toFixed(1)} GB`;
const rcSaved = {
  get: key => {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set: key => {
    try {
      sessionStorage.setItem(key, '1');
    } catch {
      // not kept: the dialog may come again
    }
  },
};
const RC_WORDS = { waiting: 'Waiting', trying: 'Trying now', passed: 'Passed', failed: 'Failed', 'not needed': 'Not needed (one already passed)', 'not tried': 'Not tried' };

function rcFrame(...kids) {
  rcFrameTitled('Test the graphics runner', ...kids);
}

/** The same window with its own heading (while a test runs, and after). */
function rcFrameTitled(title, ...kids) {
  rcBox().replaceChildren(el('div', { class: 'help-body finder' }, el('h2', { id: 'rcheck-title', text: title }), ...kids));
}

function rcClose() {
  clearTimeout(rcheck.timer);
  if (rcBox().open) rcBox().close();
}

/** The window closes (Close, X or Escape): a test model kept loaded for Start chat goes, unless a chat was started on it. */
function rcClosed() {
  clearTimeout(rcheck.timer);
  if (rcheck.chatShown && !rcheck.chatted) void api('/api/runner-check/release', {}).catch(() => undefined);
  rcheck.chatShown = false;
  rcheck.chatted = false;
}

/** The runners in the order they are tried, each with how it went. */
function rcRows(rows) {
  return el('ol', { class: 'finder-rows' }, ...rows.map(r => el('li', { class: `finder-row${r.state === 'passed' ? ' is-done' : r.state === 'failed' ? ' is-failed' : ''}` },
    el('span', { class: 'finder-mark', 'aria-hidden': 'true', text: r.state === 'passed' ? '✓' : r.state === 'failed' ? '✗' : r.state === 'trying' ? '…' : '' }),
    el('strong', { text: r.name }),
    el('span', { class: 'hint', text: ` ${RC_WORDS[r.state] ?? r.state}${r.why ? `: ${r.why}` : ''}${r.state === 'passed' && r.write ? ` (${Math.round(r.write * 10) / 10} words a second)` : ''}` }))));
}

/**
 * No chat model fits the card: Help's own file for this PC (src/helpoffer.ts), one download for the test, Help and a
 * first chat, with the other sizes folded under it; Import models for a file you have already; Open Models to search
 * and download any other. While a download runs the window looks again every 5 s, and opens the test once a model is here.
 */
function rcStarter(o) {
  const say = el('p', { class: 'hint', role: 'status' });
  const get = f => {
    const b = el('button', { class: f === o.pick ? 'btn primary' : 'btn', type: 'button', text: `Download ${f.name} (${rcGB(f.bytes)})` });
    b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        await api('/api/chatmodels/get', { repo: f.repo, rev: f.rev, name: f.name });
        app.refreshDownloads?.();
        say.textContent = 'Downloading from Hugging Face. You can follow it on the Models page; this window opens the test once it is here.';
        const look = async () => {
          if (!rcBox().open) return;
          const now = await api('/api/runner-check').catch(() => null);
          if (now && !now.cannot) return void rcIntro(rcheck.manual);
          rcheck.timer = setTimeout(look, 5000);
        };
        clearTimeout(rcheck.timer);
        rcheck.timer = setTimeout(look, 5000);
      } catch (e) {
        say.textContent = e.message;
        b.disabled = false;
      }
    });
    return b;
  };
  return el('div', { class: 'rc-starter' },
    el('p', { text: `${o.note} ${o.why}` }),
    o.fitsTest ? null : el('p', { class: 'hint', text: `This file is a little big for the test on this graphics card: it still answers for Help and a first chat. For the test, any smaller chat model works.` }),
    el('div', { class: 'team-actions' }, get(o.pick),
      el('button', { class: 'btn', type: 'button', text: 'Import models', title: 'A .gguf you downloaded yourself, or models from LM Studio or another program: Settings, Models, Import models', onclick: () => { rcClose(); app.openModels?.('import'); } }),
      el('button', { class: 'btn', type: 'button', text: 'Open Models', title: 'Search Hugging Face for any other model on the Models page', onclick: () => { rcClose(); app.openModels?.(); } })),
    o.others?.length ? el('details', { class: 'help-other-sizes' }, el('summary', { text: 'Other sizes' }), ...o.others.map(get)) : null,
    say);
}

async function rcIntro(manual) {
  rcheck.manual = manual;
  let v;
  try {
    v = await api('/api/runner-check');
  } catch (e) {
    rcFrame(el('p', { class: 'fault-line', text: e.message }), el('div', { class: 'team-actions' }, el('button', { class: 'btn', type: 'button', text: 'Close', onclick: rcClose })));
    return;
  }
  if (v.job?.state === 'running') return rcWatch();
  const say = el('p', { class: 'hint fault-line', role: 'status' });
  if (v.cannot) {
    rcFrame(el('p', { text: v.cannot }), v.starter ? rcStarter(v.starter) : null, v.last ? rcLast(v.last) : null, el('div', { class: 'team-actions' }, el('button', { class: 'btn', type: 'button', text: 'Close', onclick: rcClose })));
    return;
  }
  const start = el('button', { class: 'btn primary', type: 'button', text: 'Start the test', onclick: async () => {
    start.disabled = true;
    try {
      await api('/api/runner-check/start', {});
      rcWatch();
    } catch (e) {
      say.textContent = e.message;
      start.disabled = false;
    }
  } });
  const skip = manual
    ? el('button', { class: 'btn', type: 'button', text: 'Close', onclick: rcClose })
    : el('button', { class: 'btn', type: 'button', text: 'Skip', title: 'Skip the test. Read the warning above first.', onclick: async () => {
      skip.disabled = true;
      try {
        await api('/api/runner-check/skip', {});
      } catch (e) {
        say.textContent = e.message;
      }
      rcClose();
    } });
  rcFrame(
    el('p', { text: v.explain }),
    el('p', { class: 'hint', text: 'It will try, in this order:' }),
    el('ol', { class: 'finder-plan' }, ...v.plan.map(p => el('li', {}, el('strong', { text: p.name })))),
    v.why ? el('p', { text: v.why }) : null,
    // The warning is always on screen beside the buttons, not in a tooltip.
    el('p', { class: 'rcheck-warn', id: 'rcheck-warn' }, el('strong', { text: 'Before you skip: ' }), v.skipWarning),
    v.last && manual ? rcLast(v.last) : null,
    say,
    el('div', { class: 'team-actions' }, start, skip));
  // Opened by itself (4 s after the page loads): a key pressed as it appears must not start or skip the test. Both wait
  // a second to be read; then the keyboard is on Start.
  if (manual) return start.focus();
  start.disabled = true;
  skip.disabled = true;
  setTimeout(() => {
    start.disabled = false;
    skip.disabled = false;
    if (rcBox().open && !rcBox().contains(document.activeElement)) start.focus();
  }, RC_READ_MS);
}

/** How long the buttons of a window that opened by itself wait before they can be pressed. */
const RC_READ_MS = 1000;

/** The last test's results, for the Models page's button. */
function rcLast(last) {
  return el('div', {},
    el('h3', { text: `Last test: ${new Date(last.at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}${last.state === 'skipped' ? ' (skipped)' : ''}` }),
    last.results.length
      ? el('ul', { class: 'finder-plan' }, ...last.results.map(r => el('li', {}, el('strong', { text: r.name }), el('span', { class: 'hint', text: `: ${r.state === 'passed' ? 'passed' : `failed, ${r.why}`}${last.keep === r.pin ? ' (kept)' : ''}` }))))
      : el('p', { class: 'hint', text: 'No runner was tried.' }));
}

async function rcWatch() {
  clearTimeout(rcheck.timer);
  let v;
  try {
    v = await api('/api/runner-check');
  } catch {
    rcheck.timer = setTimeout(rcWatch, 3000);
    return;
  }
  const j = v.job;
  if (!j) return rcIntro(rcheck.manual);
  const running = j.state === 'running';
  const stop = el('button', { class: 'btn', type: 'button', text: 'Stop', onclick: async () => {
    stop.disabled = true;
    await api('/api/runner-check/stop', {}).catch(() => undefined);
  } });
  const say = el('p', { class: 'hint fault-line', role: 'status' });
  // A pass: Start chat talks to the test model, loaded already (the button waits while the PC is put back as it was).
  const chat = !running && j.chat ? el('button', { class: 'btn primary', type: 'button', text: 'Start chat', disabled: !!j.now, title: j.now ? 'Wait a moment: the PC is being put back as it was.' : null, onclick: e => rcStartChat(/** @type {HTMLButtonElement} */ (e.currentTarget), say) }) : null;
  rcheck.chatShown = !!chat;
  const close = el('button', { class: `btn${chat ? '' : ' primary'}`, type: 'button', text: 'Close', onclick: rcClose });
  rcFrameTitled(running ? 'Testing the graphics runner' : 'Graphics runner test done',
    el('p', { class: 'hint', text: `Using ${j.model}${j.by !== 'this PC' ? `, asked by "${j.by}"` : ''}` }),
    el('p', { role: 'status', text: running ? j.now || 'Working…' : j.said }),
    rcRows(j.rows),
    say,
    el('div', { class: 'team-actions' }, ...(running ? [stop] : chat ? [chat, close] : [close])));
  if (running || j.now) rcheck.timer = setTimeout(rcWatch, 1500);
}

/**
 * Start chat: someone on the team already on the test model with the Default role, or a new hire for it (named by the
 * model's family and size, "Qwen 0.8B"), hired through Hire staff's own route; then a new chat with them, and the window closes.
 */
async function rcStartChat(b, say) {
  b.disabled = true;
  clearTimeout(rcheck.timer);
  say.textContent = '';
  try {
    const pick = await api('/api/runner-check/chat', {});
    rcheck.chatted = true;
    let who = pick.who;
    if (!who) {
      const d = await api('/api/staff', { action: 'hire', ...pick.hire });
      if (typeof team !== 'undefined') team.data = d;
      app.nobodyToTalkTo = false;
      who = `staff:${d.hired}`;
    }
    const turn = app.openTurn();
    const r = await api('/api/chats/new', { who, plain: plainWho() });
    rcClose();
    await app.showOpened(r, turn);
    setView('chat');
    // The rest of the page catches up (left panel, faces, Hire staff), as after a hire.
    await app.loadChats?.();
    await app.loadFaces?.();
    await app.hireRedraw?.();
  } catch (e) {
    say.textContent = `No chat was started: ${e.message}`;
    b.disabled = false;
  }
}

app.openRunnerCheck = () => {
  rcBox().onclose = rcClosed;
  if (!rcBox().open) rcBox().showModal();
  rcIntro(true);
};

// ---- Asking before a runner is installed for Max mode ----

function rcAskInstall(m) {
  const say = el('p', { class: 'hint', role: 'status' });
  const rows = m.needs.map(n => {
    const cuda = n.device === 'cuda';
    const where = n.host ? 'this PC' : `"${n.name}"`;
    const label = `Install on ${n.host ? 'this PC' : n.name}`;
    // Only a CUDA runner can be sent to a linked PC; any other it downloads itself (Models there).
    const act = !n.host && !cuda
      ? el('span', { class: 'hint', text: `Open Models on "${n.name}" and download the ${n.runner} runner there.` })
      : el('button', { class: 'btn primary', type: 'button', text: label, onclick: async e => {
        const go = e.currentTarget;
        go.disabled = true;
        go.textContent = 'Starting…';
        try {
          if (n.host) await api('/api/runtimes/get', { id: n.pin });
          else await api('/api/network/runner', { pc: n.id, id: n.pin });
          say.textContent = `Installing ${n.runner} on ${where}. ${n.host ? 'Models, Model runners shows how far it is' : 'Network shows how far it is'}. Load the model again when it is done, and the other PCs will lend.`;
          if (!n.host) app.openNet?.();
        } catch (err) {
          say.textContent = err.message;
          go.disabled = false;
          go.textContent = label;
        }
      } });
    return el('li', {},
      el('strong', { text: `${n.runner} on ${where}` }),
      el('span', { class: 'hint', text: ` ${n.bytes ? rcGB(n.bytes) : ''}. ${n.host ? `Downloaded here from ${n.source || 'the llama.cpp release on GitHub'}, each file checked by SHA-256 before it is unpacked.` : cuda ? 'Sent from this PC over your home network. That PC checks every file against the build its own TOMLIN names before it unpacks it.' : ''} ` }),
      act);
  });
  rcFrame(
    el('p', { text: `Borrowing from linked PCs (Cluster, or a chat's Max mode) needs the same llama.cpp build (${m.build}) on every PC that takes part, and ${m.needs.length === 1 ? 'one runner is' : 'some runners are'} not installed yet. Nothing is installed until you press the button.` }),
    el('ul', { class: 'finder-plan' }, ...rows),
    say,
    el('div', { class: 'team-actions' }, el('button', { class: 'btn', type: 'button', text: 'Not now', onclick: rcClose })));
  // It opens by itself: the keyboard starts on Not now, and the Install buttons wait a second to be read.
  const installs = /** @type {HTMLButtonElement[]} */ ([...rcBox().querySelectorAll('.finder-plan button')]);
  for (const b of installs) b.disabled = true;
  /** @type {HTMLElement | null} */ (rcBox().querySelector('.team-actions button'))?.focus();
  setTimeout(() => { for (const b of installs) if (b.textContent !== 'Starting…') b.disabled = false; }, RC_READ_MS);
}

// ---- Offers ----

async function rcPoll() {
  clearTimeout(rcheck.poll);
  try {
    if (!document.hidden && !document.querySelector('dialog[open]')) {
      const m = await api('/api/runner-match');
      const key = `runnerMatch:${m.build}:${m.needs.map(n => `${n.id ?? 'here'}/${n.pin}`).join(',')}`;
      if (m.needs.length && !rcheck.asked.has(key) && !rcSaved.get(key)) {
        rcheck.asked.add(key);
        rcSaved.set(key);
        rcBox().onclose = () => undefined;
        rcBox().showModal();
        rcAskInstall(m);
      } else if (!rcheck.offered) {
        const v = await api('/api/runner-check');
        if (v.due && !rcSaved.get('runnerCheckOffered')) {
          rcheck.offered = true;
          rcSaved.set('runnerCheckOffered');
          rcBox().onclose = rcClosed;
          rcBox().showModal();
          rcIntro(false);
        }
      }
    }
  } catch {
    // the server is busy or restarting: asked again
  }
  rcheck.poll = setTimeout(rcPoll, 5000);
}
rcheck.poll = setTimeout(rcPoll, 4000);
