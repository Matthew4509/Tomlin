// @ts-check
// Find the fastest setup (src/server/finder.ts): one window for a chat model on this PC or on a linked PC. First what the
// test would try and how long it takes (Quick or Full; other context sizes only when ticked), then each try as it is
// timed, with Stop, then the list with the recommended one selected, "more info" on each, and Go with this config (or
// Undo). Nothing changes until Go with this config. Opened from This PC's model rows, a linked PC's card, Edit staff and
// after a hire. Uses app.js's helpers ($, el, api, app).
'use strict';

const finder = { t: /** @type {any} */ (null), size: 'quick', contexts: new Set(), preview: /** @type {any} */ (null), poll: 0, open: false, seenJob: '', seenAt: 0, pv: 0, screen: '', starting: false, triesOpen: false,
  /** The offer box whose Download confirm is open ('guesser' or 'smaller'): kept open when the choice is drawn again. */
  confirming: '' };

/** A hire's or a row's model as the finder takes it: this PC's model id, or "remote:<pc>:<model>". */
function finderTarget(ref) {
  const m = /^remote:([0-9a-f]{8}):(.+)$/.exec(String(ref ?? ''));
  if (m) return { pc: m[1], model: m[2] };
  return ref && !String(ref).startsWith('remote:') ? { pc: 'here', model: String(ref) } : null;
}

/** One step, here or on the linked PC (that PC runs its own test; only ids and sizes cross). */
function finderAsk(action, b = {}, target = finder.t) {
  const t = target;
  if (t.pc !== 'here') return api('/api/network/tune', { pc: t.pc, action, model: t.model, ...b });
  if (action === 'preview') return api(`/api/speed/find?model=${encodeURIComponent(t.model)}&size=${b.size}&contexts=${(b.contexts ?? []).join(',')}${b.offers === false ? '&offers=0' : ''}`);
  if (action === 'state') return api('/api/speed/find/state');
  return api(`/api/speed/find/${action}`, { model: t.model, ...b });
}

/** A model's name without the split-file part ("-00001-of-00002"). */
const shortName = n => String(n).replace(/-\d{5}-of-\d{5}(\.gguf)?$/i, '');
const fGB = n => `${(Math.round((n / 2 ** 30) * 10) / 10).toFixed(1)} GB`;
const fNum = n => (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10);
/** The PC the test runs on, always named: this PC, else the linked PC's name (from the opener, the server, or the left panel). */
const fPcName = () => (finder.t.pc === 'here' ? 'This PC' : finder.t.pcName || app.pcLabel?.(finder.t.pc) || (typeof team !== 'undefined' ? team.data?.pcs?.find(p => p.id === finder.t.pc)?.name : '') || 'the linked PC');
const fWhere = () => (finder.t.pc === 'here' ? 'this PC' : fPcName() === 'the linked PC' ? 'the linked PC' : `"${fPcName()}"`);
/** "3 minutes", "40 seconds" for the time left. */
const fLeft = sec => (sec < 90 ? `${Math.max(10, Math.round(sec / 10) * 10)} seconds` : `${Math.round(sec / 60)} minutes`);

function finderBox() {
  return $('#finder-dlg');
}

function finderFrame(...kids) {
  finder.screen = 'other';
  // Redrawn every 2 s while a test runs: the window keeps where it was scrolled to.
  const box = finderBox();
  const top = box.scrollTop;
  // And the keyboard stays on the same button (Stop, the X, the fold) by its data-key.
  keepPlace(box, () => box.replaceChildren(el('div', { class: 'help-body finder' },
    // The title with an X at the top right (closing never stops a running test).
    el('div', { class: 'dlg-top' }, el('h2', { id: 'finder-title', text: `Optimize ${shortName(finder.t.name || finder.t.model)} on ${fWhere()}` }),
      el('button', { class: 'btn quiet dlg-x', type: 'button', 'data-key': 'finder-x', text: '✕', title: 'Close (a running test keeps running)', 'aria-label': 'Close', onclick: () => finderBox().close() })),
    ...kids)));
  box.scrollTop = top;
}

/** A small (!) that opens its words on hover or focus: the long explanations are kept, out of the way. */
const fBang = words => el('span', { class: 'net-spec', tabindex: '0', role: 'img', 'aria-label': words, title: words, text: '(!)' });

/** What the PC the test runs on is, from what it last told this PC (RAM, card, its memory). */
function finderSpecs() {
  const d = typeof team !== 'undefined' ? team.data : null;
  const m = finder.t.pc === 'here' ? d?.here : d?.pcs?.find(p => p.id === finder.t.pc);
  const g = n => `${(n / 2 ** 30).toFixed(n >= 10 * 2 ** 30 ? 0 : 1)} GB`;
  return [m?.ram ? `${g(m.ram)} of RAM` : null, m?.gpu ? String(m.gpu) : null, m?.vram ? `${g(m.vram)} of card memory` : null].filter(Boolean).join(' · ');
}

async function finderPreview(quiet = false) {
  const mine = ++finder.pv;
  if (!quiet) {
    // Nothing runs yet: this only reads the PC and the model; the choice comes next.
    const box = el('p', { class: 'hint', role: 'status', text: `Checking ${fPcName() === 'This PC' ? 'this PC' : fWhere()} and ${shortName(finder.t.name || finder.t.model)}, please wait. Nothing is tested yet; you choose Quick or Full next.` });
    finderFrame(box, el('progress', { class: 'finder-bar', 'aria-label': 'Checking' }));
  }
  const fail = e => {
    if (mine !== finder.pv || !finder.open) return;
    finderFrame(el('p', { class: 'fault', role: 'alert', text: e.message }), el('div', { class: 'team-actions' }, el('button', { class: 'btn', type: 'button', text: 'Close', onclick: () => finderBox().close() })));
  };
  // A test already running for this model on this PC: straight to watching it, whatever the preview would say (and a
  // busy PC can be slow to answer the preview).
  try {
    const st = (await finderAsk('state')).job;
    if (mine !== finder.pv || !finder.open) return;
    if (st && (!st.run || st.run.state === 'running')) return finderWatch();
  } catch {
    // Not answering yet: the preview below says why.
  }
  let p;
  try {
    // The choice first, without the downloads on offer (those look the model up online and are the slow part).
    p = await finderAsk('preview', { size: finder.size, contexts: [...finder.contexts], offers: false });
  } catch (e) {
    return fail(e);
  }
  if (mine !== finder.pv || !finder.open) return;
  finderChoice(p);
  if (p.offers !== false || p.running) return;
  try {
    const q = await finderAsk('preview', { size: finder.size, contexts: [...finder.contexts] });
    // Only while the choice is still showing and Start has not been pressed.
    if (mine === finder.pv && finder.open && finder.screen === 'choice' && !finder.starting) finderChoice(q);
  } catch {
    // The downloads on offer are optional: the choice stays as it is.
  }
}

/** The choice: Quick or Full, what it will try, the downloads on offer, Start the test. */
function finderChoice(p) {
  finder.preview = p;
  if (p.pcName) finder.t.pcName = p.pcName;
  finder.t.name = p.name;
  // A test already running there: show it instead.
  if (p.running) return finderWatch();
  const sizeRow = (v, label) => el('label', { class: 'check' }, el('input', { type: 'radio', name: 'finder-size', 'data-key': `finder-size-${v}`, value: v, checked: finder.size === v, onchange: () => { finder.size = v; finderPreview(true); } }), ` ${label}: about ${p.minutes[v]} minute${p.minutes[v] === 1 ? '' : 's'}`);
  const ctxs = el('details', { class: 'finder-ctx', open: finder.contexts.size > 0 },
    el('summary', { text: `Also test other context sizes (your choice; it keeps ${p.ctx.toLocaleString()} tokens unless you pick another)` }),
    el('div', { class: 'finder-ctx-list' }, ...p.contexts.map(n => el('label', { class: 'check' }, el('input', { type: 'checkbox', 'data-key': `finder-ctx-${n}`, checked: finder.contexts.has(n), onchange: e => { if (e.target.checked) finder.contexts.add(n); else finder.contexts.delete(n); finderPreview(true); } }), ` ${n.toLocaleString()}`))));
  const start = el('button', { class: 'btn primary', type: 'button', 'data-key': 'finder-start', text: 'Start the test', onclick: () => finderStart(start) });
  finderFrame(
    el('p', {}, `Times ${p.name} a few ways with the same example prompts, then recommends one. `, fBang(`TOMLIN starts this model a few different ways and times each one with the same example prompts. Nothing changes until you press Go with this config. While it runs, chats on ${fWhere()} wait.${finder.t.ask ? ' If you skip, it keeps the settings it has now; you can run the test later from Edit staff.' : ''}`)),
    el('div', { class: 'finder-sizes', role: 'radiogroup', 'aria-label': 'How long' }, sizeRow('quick', 'Quick'), sizeRow('full', 'Full')),
    // Y5: the model is on a hard disk (said by the PC that runs the test; '' or missing when not, or not known).
    p.hdd ? el('p', { class: 'hint pc-slow-disk', text: p.hdd }) : null,
    el('details', { class: 'finder-tries' },
      el('summary', { text: `What it will try (${p.rows.length} setup${p.rows.length === 1 ? '' : 's'}${p.left.length ? `; ${p.left.length} more left out` : ''})` }),
      el('ol', { class: 'finder-plan' }, ...p.rows.map(r => el('li', {}, el('strong', { text: r.name }), r.tight ? ' (leaves little on the card)' : '', el('span', { class: 'hint', text: ` ${r.why}` })))),
      p.left.length ? el('p', { class: 'hint', text: 'Left out:' }) : null,
      p.left.length ? el('ul', { class: 'finder-plan' }, ...p.left.map(l => el('li', {}, el('strong', { text: l.name || l.id || 'Another setup' }), l.why ? el('span', { class: 'hint', text: `: ${l.why}` }) : null))) : null,
      p.card ? el('p', { class: 'hint', text: 'The list may change a little once the model is loaded as it is now (what it really holds on the card is read first).' }) : null),
    p.smaller ? finderSmaller(p.smaller) : null,
    p.guesser ? finderGuesser(p.guesser) : null,
    p.drop ? finderDrop(p.drop) : null,
    p.contexts.length ? ctxs : null,
    p.last ? el('p', { class: 'hint' }, `Last test: ${new Date(p.last.at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}. `, el('button', { class: 'link', type: 'button', text: 'Show its results', onclick: () => finderResults(p.last.run, p.undo) })) : null,
    el('p', { class: 'hint fault-line', id: 'finder-say', role: 'status' }),
    el('div', { class: 'team-actions' }, start, el('button', { class: 'btn finder-right', type: 'button', text: finder.t.ask ? 'Skip, open chat' : 'Close', onclick: () => finderBox().close() })));
  finder.screen = 'choice';
}

/**
 * A guessing model to download (src/server/guesserget.ts): offered when the model has none on that PC. Its Download
 * button says the size; nothing is downloaded before it is pressed. The test then tries the model with it guessing.
 */
function finderGuesser(x) {
  const box = el('section', { class: 'finder-smaller', 'aria-labelledby': 'finder-guesser-title' });
  const say = el('p', { class: 'hint', role: 'status' });
  const about = [
    el('h3', { id: 'finder-guesser-title', text: x.name }),
    el('p', { text: `${x.file} guesses the next few words, and ${finder.t.name} checks them all at once: when the guesses are right it writes faster, with the same words.` }),
    el('p', { class: 'hint', text: 'How much faster depends on the model and the PC: the test measures it. If it is not faster, the test offers to delete it again.' }),
  ];
  const offer = () => {
    if (finder.confirming === 'guesser') finder.confirming = '';
    box.replaceChildren(...about, el('div', { class: 'team-actions' }, el('button', { class: 'btn', type: 'button', text: `Download… (${fGB(x.bytes)})`, onclick: confirm })), say);
  };
  function confirm() {
    finder.confirming = 'guesser';
    const go = el('button', { class: 'btn primary', type: 'button', text: `Download (${fGB(x.bytes)})`, onclick: async () => {
      go.disabled = true;
      try {
        say.textContent = (await finderAsk('guesser', { yes: true, repo: x.repo, rev: x.rev, name: x.file, bytes: x.bytes })).said;
        go.remove();
        finder.confirming = '';
      } catch (e) {
        say.textContent = e.message;
        go.disabled = false;
      }
    } });
    box.replaceChildren(...about,
      el('ul', { class: 'finder-info' },
        el('li', {}, el('span', { class: 'hint', text: 'File: ' }), x.file),
        el('li', {}, el('span', { class: 'hint', text: 'From: ' }), `${x.repo} on Hugging Face${x.licence ? ` (licence: ${x.licence})` : ''}`),
        el('li', {}, el('span', { class: 'hint', text: 'Download size: ' }), fGB(x.bytes)),
        el('li', {}, el('span', { class: 'hint', text: 'Downloads to: ' }), fWhere()),
        el('li', {}, 'No hire changes. Once it is here, start the test: the rows with a guessing model use it.')),
      el('div', { class: 'team-actions' }, go, el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: offer })),
      say);
    go.focus();
  }
  // A redraw of the choice (offers came, Quick or Full picked) keeps an open Download confirm open.
  if (finder.confirming === 'guesser') confirm();
  else offer();
  return box;
}

/**
 * The guessing model the test downloaded did not make the model faster in the last test: delete it again (this PC), or
 * keep it. On a linked PC it is deleted from Network, Free up space (that PC's app lock PIN is asked there).
 */
function finderDrop(x) {
  const box = el('section', { class: 'finder-smaller', 'aria-labelledby': 'finder-drop-title' });
  const say = el('p', { class: 'hint', role: 'status' });
  const act = async (drop, btn) => {
    btn.disabled = true;
    try {
      say.textContent = (await finderAsk('guesser-drop', { id: x.id, drop })).said;
      box.querySelectorAll('button').forEach(b => b.remove());
    } catch (e) {
      say.textContent = e.message;
      btn.disabled = false;
    }
  };
  const del = el('button', { class: 'btn', type: 'button', text: `Delete it (${fGB(x.bytes)})`, onclick: () => act(true, del) });
  const keepIt = el('button', { class: 'btn', type: 'button', text: 'Keep it', onclick: () => act(false, keepIt) });
  box.append(
    el('h3', { id: 'finder-drop-title', text: 'The guessing model did not help' }),
    el('p', { text: `${x.name} was downloaded for this test, and it did not make ${finder.t.name} faster.` }),
    finder.t.pc === 'here' ? el('div', { class: 'team-actions' }, del, keepIt)
      : el('div', { class: 'team-actions' }, el('p', { class: 'hint', text: `To delete it, open Network, ${fWhere()}, Free up space.` }), keepIt),
    say);
  return box;
}

/**
 * Same model, smaller file, fits the card (src/server/smaller.ts): offered beside the tries, never run by the test. Its
 * Download button says the size; nothing is downloaded before it is pressed, and the file in use is kept.
 */
function finderSmaller(x) {
  const box = el('section', { class: 'finder-smaller', 'aria-labelledby': 'finder-smaller-title' });
  const say = el('p', { class: 'hint', role: 'status' });
  const about = [
    el('h3', { id: 'finder-smaller-title', text: x.name }),
    el('p', { text: `${x.file}: ${x.bits} bits a weight instead of ${x.bitsNow}, so it sits wholly on the card with ${x.leftGb} GB left free.` }),
    el('p', { class: 'hint', text: `About ${fNum(x.expect)} tokens a second writing by the sums (${fNum(x.now)} now). Fewer bits can make answers a little weaker: test it before your staff use it.` }),
  ];
  const testIt = () => app.openFinder(finder.t.pc === 'here' ? x.have : `remote:${finder.t.pc}:${x.have}`, { name: x.file, pcName: finder.t.pcName });
  const offer = () => {
    if (finder.confirming === 'smaller') finder.confirming = '';
    box.replaceChildren(...about, x.have
    ? el('div', { class: 'team-actions' }, el('p', { class: 'hint', text: `It is on ${fWhere()} already.` }), el('button', { class: 'btn', type: 'button', text: 'Find the fastest setup for it', onclick: testIt }))
    : el('div', { class: 'team-actions' }, el('button', { class: 'btn', type: 'button', text: `Download… (${fGB(x.bytes)})`, onclick: confirm })), say);
  };
  function confirm() {
    finder.confirming = 'smaller';
    const go = el('button', { class: 'btn primary', type: 'button', text: `Download (${fGB(x.bytes)})`, onclick: async () => {
      go.disabled = true;
      try {
        say.textContent = (await finderAsk('smaller', { yes: true, repo: x.repo, rev: x.rev, name: x.file, bytes: x.bytes, size: finder.size })).said;
        go.remove();
        finder.confirming = '';
      } catch (e) {
        say.textContent = e.message;
        go.disabled = false;
      }
    } });
    box.replaceChildren(...about,
      el('ul', { class: 'finder-info' },
        el('li', {}, el('span', { class: 'hint', text: 'File: ' }), x.file),
        el('li', {}, el('span', { class: 'hint', text: 'From: ' }), `${x.repo} on Hugging Face${x.licence ? ` (licence: ${x.licence})` : ''}`),
        el('li', {}, el('span', { class: 'hint', text: 'Download size: ' }), fGB(x.bytes)),
        el('li', {}, el('span', { class: 'hint', text: 'Downloads to: ' }), fWhere()),
        el('li', {}, 'The file you use now is kept, and no hire changes. Once it is here, test it with Find the fastest setup, then give it to a hire in Edit staff if you like it.')),
      el('div', { class: 'team-actions' }, go, el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: offer })),
      say);
    go.focus();
  }
  // A redraw of the choice (offers came, Quick or Full picked) keeps an open Download confirm open.
  if (finder.confirming === 'smaller') confirm();
  else offer();
  return box;
}

async function finderStart(btn) {
  btn.disabled = true;
  finder.starting = true;
  $('#finder-say').textContent = `Starting the test on ${fPcName() === 'This PC' ? 'this PC' : fWhere()}…`;
  try {
    await finderAsk('start', { size: finder.size, contexts: [...finder.contexts] });
    finderWatch();
  } catch (e) {
    $('#finder-say').textContent = e.message;
    btn.disabled = false;
    finder.starting = false;
  }
}

const STATE_MARK = { done: '✓', failed: '✗', running: '…', waiting: '·', 'not tried': '–' };

/** While it runs: each row as it is timed, what it is doing now, and Stop. */
async function finderWatch() {
  clearTimeout(finder.poll);
  if (!finder.open) return;
  /** @type {any} */
  let job = null;
  try {
    job = (await finderAsk('state')).job;
  } catch (e) {
    // A linked PC that does not answer for a moment (busy loading, restarting) does not end the watch: it asks again.
    finderFrame(el('p', { class: 'fault', role: 'alert', text: `Lost touch with ${fWhere()} for a moment (${e.message}). A test there carries on; asking again…` }), el('div', { class: 'team-actions' }, el('button', { class: 'btn', type: 'button', text: 'Close', onclick: () => finderBox().close() })));
    finder.poll = setTimeout(finderWatch, 4000);
    return;
  }
  if (job && job.model !== finder.t.model) {
    finderFrame(el('p', { text: `A speed test of ${job.name} is running on ${fWhere()} now. Wait for it, then try again.` }), el('div', { class: 'team-actions' }, el('button', { class: 'btn', type: 'button', text: 'Close', onclick: () => finderBox().close() })));
    return;
  }
  if (!job) {
    finderFrame(el('p', { text: `No speed test is running on ${fWhere()} now.` }), el('div', { class: 'team-actions' }, el('button', { class: 'btn', type: 'button', text: 'Close', onclick: () => finderBox().close() })));
    return;
  }
  const run = job.run;
  // "now" empties only once the model is put back and the pick is made: before that, best and why are not filled in yet.
  if (run && run.state !== 'running' && !run.now) return finderResults(run, null);
  const rows = run?.rows ?? [];
  // How far it is: the rows timed (or failed) of those that will be tried; the time left from the pace so far, or from
  // the plan's minutes before the first one is timed.
  const planned = rows.filter(r => r.state !== 'not tried');
  const finished = planned.filter(r => r.state === 'done' || r.state === 'failed').length;
  const total = Math.max(planned.length, 1);
  const mins = finder.preview?.minutes?.[finder.size];
  if (finder.seenJob !== job.started) { finder.seenJob = job.started; finder.seenAt = Date.now(); }
  let elapsed = Date.now() - Date.parse(job.started);
  if (!(elapsed >= 0 && elapsed < 12 * 3600e3)) elapsed = Date.now() - finder.seenAt;
  const leftSec = finished > 0 ? (elapsed / 1000 / finished) * (total - finished) : mins ? mins * 60 * (1 - finished / total) : null;
  const left = leftSec === null ? 'working out time…' : leftSec < 15 ? 'a few seconds left' : `about ${fLeft(leftSec)} left`;
  const trying = planned.find(r => r.state === 'running') ?? planned.find(r => r.state === 'waiting');
  const step = trying ? `Testing ${Math.min(planned.indexOf(trying) + 1, total)} of ${total}: ${trying.name || 'a setup'}` : `Getting ready on ${fPcName()}`;
  const who = finder.t.who;
  const specs = finderSpecs();
  finderFrame(
    el('div', { class: 'finder-card' },
      who ? app.avatar?.(who, (finder.t.staff || '?').slice(0, 2).toUpperCase()) : null,
      el('div', { class: 'finder-card-text' },
        who && finder.t.staff ? el('strong', { text: finder.t.staff }) : null,
        el('span', { text: finder.preview?.name || finder.t.model }),
        el('span', { class: 'hint', text: `${fPcName()}${specs ? ` · ${specs}` : ''}` }))),
    el('progress', { class: 'finder-bar', max: total, value: finished, 'aria-label': 'Test progress' }),
    el('p', { role: 'status' }, el('strong', { text: step }), el('span', { class: 'hint', text: ` · ${left}` })),
    el('p', { class: 'hint', text: run?.now || `Starting on ${fPcName()}…` }),
    // Redrawn every 2 s: it stays open (or shut) as the person left it.
    el('details', { class: 'finder-tries', open: !!finder.triesOpen, ontoggle: e => { finder.triesOpen = e.currentTarget.open; } }, el('summary', { 'data-key': 'finder-tries', text: `Each setup (${finished} of ${total} timed)` }),
      el('ol', { class: 'finder-rows' }, ...rows.map(r => el('li', { class: `finder-row is-${r.state.replace(' ', '-')}` },
        el('span', { class: 'finder-mark', 'aria-hidden': 'true', text: STATE_MARK[r.state] ?? '' }),
        el('strong', { text: r.name || 'A setup' }),
        el('span', { class: 'hint', text: r.state === 'done' ? ` ${fNum(fPace(r))} tok/s${r.onDisk ? ' (uneven: see more info)' : ''}` : r.state === 'failed' ? ` failed: ${r.why}` : r.state === 'not tried' ? ` ${r.why}` : r.state === 'running' ? ' being timed now' : '' }))))),
    el('p', { class: 'hint', text: 'You can close this window; the test keeps running. Open Optimize again to watch it.' }),
    el('div', { class: 'team-actions' },
      el('button', { class: 'btn', type: 'button', 'data-key': 'finder-stop', text: 'Stop', onclick: async e => {
        e.target.disabled = true;
        await finderAsk('stop').catch(() => undefined);
      } })));
  finder.poll = setTimeout(finderWatch, 2000);
}

/**
 * A row's headline speed (Y3): the middle of its prompts (src/speedfinder.ts paceOf: write, copy, code, chat), which
 * rows are ranked by; the write prompt for a run saved before there was one.
 */
const fPace = r => r.pace ?? r.write;

/** Y3: the words for a row whose prompts split far apart (src/speedfinder.ts onDiskSpread). */
const SPREAD_WORDS = 'its prompts wrote at very different speeds: parts of the model may still be read from the disk while it answers (a model mapped from a hard disk), or another program was using the processor or card during the test';

/** One row's more info: every figure, the setup in plain words, and why it was or was not recommended. */
function finderInfo(r, run) {
  const line = (k, v) => (v === null || v === undefined || v === '' ? null : el('li', {}, el('span', { class: 'hint', text: `${k}: ` }), String(v)));
  return el('ul', { class: 'finder-info' },
    line('Speed', fPace(r) ? `${fNum(fPace(r))} tokens a second (the middle of writing, copying, code and chat: what the setups are ranked by)` : null),
    line('Warning', r.onDisk ? SPREAD_WORDS : null),
    line('Writing', r.write ? `${fNum(r.write)} tokens a second (the middle of ${r.state === 'done' ? 'two or three runs' : 'its runs'})` : null),
    line('Reading', r.read ? `${fNum(r.read)} tokens a second` : null),
    line('Copying (the second prompt\'s answer)', r.copy ? `${fNum(r.copy)} tokens a second` : null),
    line('Writing code (the third prompt)', r.code ? `${fNum(r.code)} tokens a second` : null),
    line('Writing as a chat asks (streamed, with file tools)', r.chat ? `${fNum(r.chat)} tokens a second` : null),
    line('First word after', r.firstWord ? `${r.firstWord} s` : null),
    line('Loaded in', r.loadSeconds ? `${r.loadSeconds} s${r.slowLoad ? ' (read from disk: its figure may be low)' : ''}` : null),
    line('On the card', r.cardBytes ? fGB(r.cardBytes) : null),
    line('In RAM', r.ramBytes ? fGB(r.ramBytes) : null),
    line('Borrowed from RAM by the card', r.borrowed ? fGB(r.borrowed) : null),
    line('Card memory left free', r.cardFree !== null && r.cardFree !== undefined ? fGB(r.cardFree) : null),
    line('Guesses kept', r.accepted !== null && r.accepted !== undefined ? `${Math.round(r.accepted * 100)}%` : null),
    line('Same words as without the trick', r.sameWords === null || r.sameWords === undefined ? null : r.sameWords ? 'yes' : 'no'),
    line('Why it was tried', r.why && r.state === 'done' ? null : r.why),
    line('Recommended', run.best === r.id ? 'yes' : run.why?.[r.id] ? `no: ${run.why[r.id]}` : r.state === 'done' ? `no: ${slowerThan(r, run)}` : null));
}

/** Why a timed row was not picked when no fault was found: slower than the one recommended (or the fastest). */
function slowerThan(r, run) {
  const best = run.rows.find(x => x.id === run.best && x.state === 'done');
  // One decimal: rounded whole, 13.6 against 14.3 read "14 against 14".
  const one = n => (Math.round(n * 10) / 10).toFixed(1);
  return fPace(best ?? {}) ? `slower (${one(fPace(r))} against ${one(fPace(best))} tok/s for the recommended one)` : 'another was faster';
}

/** How a timed row's writing speed compares with the fastest timed row: the fastest, within 30% of it, or further behind. */
function speedBand(r, run) {
  if (r.state !== 'done' || !fPace(r)) return r.state === 'failed' ? 'slow' : '';
  const top = Math.max(...run.rows.filter(x => x.state === 'done' && fPace(x)).map(fPace));
  return fPace(r) >= top ? 'fastest' : fPace(r) >= top * 0.7 ? 'near' : 'slow';
}

/**
 * After Go with this config: DONE, what was set, and (opened for a hire) their card as their page shows it: name, role,
 * model, the PC they are on and its state, New chat, Edit staff and Memory, then their recent chats, each with Resume
 * chat. Any of those closes this window and the ones behind it (Edit staff, a PC's window), so what was picked is on
 * screen. Opened for a model alone: DONE and Close.
 */
function finderDone(said) {
  const who = finder.t.who ?? '';
  const got = who.startsWith('staff:') ? app.personInfo?.(who.slice(6)) : null;
  const done = el('p', { class: 'finder-done', role: 'status' }, el('strong', { text: 'DONE' }));
  const what = said ? el('p', { class: 'hint finder-done-said', text: said }) : null;
  const close = el('button', { class: got ? 'btn' : 'btn primary', type: 'button', text: 'Close', onclick: () => finderBox().close() });
  if (!got) {
    finderFrame(done, what, el('div', { class: 'team-actions' }, close));
    return void close.focus();
  }
  const { s, info } = got;
  const leave = () => { for (const d of /** @type {NodeListOf<HTMLDialogElement>} */ (document.querySelectorAll('dialog[open]'))) d.close(); };
  const fault = el('div', { class: 'fault', role: 'alert', hidden: true });
  const start = el('button', { class: 'btn primary', type: 'button', text: 'New chat', onclick: async () => {
    fault.hidden = true;
    start.disabled = true;
    try {
      const turn = app.openTurn?.();
      const r = await api('/api/chats/new', { who, plain: plainWho() });
      leave();
      await showOpened(r, turn);
    } catch (err) {
      fault.textContent = `No new chat was started: ${err.message}`;
      fault.hidden = false;
      start.disabled = false;
    }
  } });
  const list = el('ul', { class: 'person-chats-list' });
  const rows = () => personChatRows(list, who, s.name, { preview: () => false, open: async id => { leave(); await openChat(id); } }).draw(5);
  finderFrame(done, what,
    el('div', { class: 'person-page-head finder-person' },
      el('span', { class: 'person-page-face' }, app.avatar ? app.avatar(who, s.name.slice(0, 2).toUpperCase()) : ''),
      el('div', { class: 'person-page-who' },
        el('div', { class: 'person-page-name' }, el('h3', { text: s.name }), info.role ? el('p', { class: 'person-page-role', text: info.role }) : null),
        el('p', { class: 'person-page-model', text: info.model && !/^no model/i.test(info.model) ? `Model: ${info.model}` : 'No model given' }),
        el('p', { class: 'person-page-where' }, el('span', { text: info.pc }), info.word ? el('span', { class: 'person-page-word', 'data-activity': info.activity, text: info.word }) : null)),
      el('div', { class: 'person-page-acts' }, start,
        app.editStaff ? el('button', { class: 'btn', type: 'button', text: 'Edit staff', onclick: () => { leave(); app.editStaff(s.id); } }) : null,
        app.openMemory ? el('button', { class: 'btn', type: 'button', text: 'Memory', onclick: () => { leave(); app.openMemory(who, { back: 'chat' }); } }) : null)),
    fault,
    el('div', { class: 'finder-recent' }, el('div', { class: 'person-chats-head' }, el('h3', { text: 'Recent chats' })), list),
    el('div', { class: 'team-actions' }, close));
  // Drawn at once from the chats already here, then again once they are read fresh (while this screen is still up).
  rows();
  start.focus();
  loadChats().then(() => { if (list.isConnected) rows(); }).catch(() => undefined);
}

/** The results: the recommended row selected, more info on each, Go with this config, Undo. */
function finderResults(run, undo) {
  clearTimeout(finder.poll);
  let picked = run.best ?? run.rows.find(r => r.state === 'done')?.id ?? null;
  const say = el('p', { class: 'hint', id: 'finder-say', role: 'status', text: run.said || '' });
  const go = el('button', { class: 'btn primary', type: 'button', text: 'Go with this config', onclick: async () => {
    // After a hire (ask), the chat with them opens once this window closes (team.js afterHire): Go ends here.
    if (picked === 'a') {
      if (finder.t.ask) return finderBox().close();
      return finderDone('That is the setup it has now: nothing to change.');
    }
    go.disabled = true;
    try {
      const said = (await finderAsk('apply', { row: picked })).said;
      if (finder.t.ask) return finderBox().close();
      return finderDone(said);
    } catch (e) {
      say.textContent = e.message;
    }
    go.disabled = false;
  } });
  const back = undo ? el('button', { class: 'btn', type: 'button', text: 'Undo: back to the setup from before', onclick: async () => {
    try {
      say.textContent = (await finderAsk('undo')).said;
      /** @type {HTMLButtonElement} */ (back).remove();
    } catch (e) {
      say.textContent = e.message;
    }
  } }) : null;
  finderFrame(
    el('p', { role: 'status', text: run.state === 'stopped' ? 'Stopped: the rows done so far are below, and the model was put back as it was.' : run.state === 'failed' ? 'The test stopped part way. The model was put back as it was.' : run.keep ? 'Keep what you have: nothing tried was clearly faster.' : !run.best ? 'Done. Nothing passed every check, so nothing is recommended: the reasons are on each row below.' : `Done. Recommended: ${run.rows.find(r => r.id === run.best)?.name || 'the one marked below'}. It is selected below.` }),
    run.best || run.rows[0]?.state === 'done' ? null : el('p', { class: 'hint', text: run.rows[0]?.state === 'failed' ? (run.said || 'Your saved setup did not load now, and no other setup passed every check.') : 'Nothing is recommended: what it has now was not measured, so there is nothing to compare with.' }),
    run.drift ? el('p', { class: 'hint fault-line', text: 'The PC\'s speed changed during the test (something else was running?): the figures are less certain.' }) : null,
    // The check (src/finderrun.ts CheckRun): the recommended setup started again the way a chat starts it.
    run.check?.said ? el('p', { class: `hint${run.check.verdict === 'short' ? ' fault-line' : ''}`, text: run.check.said }) : null,
    el('div', { class: 'finder-results', role: 'radiogroup', 'aria-label': 'Setups' }, ...run.rows.map(r => {
      const mark = run.best === r.id ? '★ recommended' : r.state === 'failed' ? '✗ failed' : r.tight ? '⚠ tight' : '';
      const radio = el('input', { type: 'radio', name: 'finder-pick', value: r.id, checked: r.id === picked, disabled: r.state !== 'done', onchange: () => { picked = r.id; } });
      const more = el('details', { class: 'finder-more' }, el('summary', { text: 'more info' }), finderInfo(r, run));
      const band = speedBand(r, run);
      return el('div', { class: `finder-result${run.best === r.id ? ' is-best' : ''}${band ? ` is-${band}` : ''}` },
        el('label', { class: 'check' }, radio, ' ', el('strong', { text: r.name })),
        el('span', { class: 'finder-fig', text: r.state === 'done' ? `${fNum(fPace(r))} tok/s${r.write ? ` · writing ${fNum(r.write)}` : ''}${r.code ? ` · code ${fNum(r.code)}` : ''}${r.chat ? ` · chat ${fNum(r.chat)}` : ''}${r.copy ? ` · copying ${fNum(r.copy)}` : ''}${r.onDisk ? ' · ⚠ uneven across prompts' : ''}` : r.state === 'failed' ? `failed: ${r.why}` : r.why }),
        mark ? el('span', { class: 'finder-tag', text: mark }) : null,
        more);
    })),
    say,
    el('div', { class: 'team-actions' }, picked ? go : null, back, el('button', { class: 'btn', type: 'button', text: 'Test again', onclick: () => finderPreview() }), el('button', { class: 'btn', type: 'button', text: 'Close', onclick: () => finderBox().close() })));
}

/**
 * Opens the window for a model: `ref` is this PC's model id or "remote:<pc>:<model>". `ask`: after a hire, worded as a
 * question (Skip keeps the settings it has). Resolves when the window closes.
 */
app.openFinder = (ref, o = {}) => /** @type {Promise<void>} */ (new Promise(done => {
  const t = finderTarget(ref);
  if (!t) return done();
  finder.t = { ...t, name: o.name ?? '', pcName: o.pcName ?? '', ask: o.ask === true, who: o.who ?? '', staff: o.who ? o.name ?? '' : '' };
  finder.size = 'quick';
  finder.contexts = new Set();
  finder.confirming = '';
  finder.open = true;
  const box = finderBox();
  box.onclose = () => {
    finder.open = false;
    clearTimeout(finder.poll);
    done();
  };
  box.showModal();
  finderPreview();
}));

/** A "Find the fastest setup" button for a chat model (null when there is none: a picture model, or a PC's loaded one). */
app.finderButton = (ref, o = {}) => (finderTarget(ref) ? el('button', { class: o.link ? 'link' : 'btn', type: 'button', text: 'Find the fastest setup', title: 'Starts this model a few different ways, times each, and recommends the fastest (about 5 to 25 minutes; nothing changes until you choose)', onclick: () => app.openFinder(ref, o) }) : null);

/**
 * After a hire on a chat model: the Quick test's minutes when it has never been through the test, for the "X is hired"
 * window (team.js) to offer it; null when it was tested, is being tested, or that PC cannot run it (an older TOMLIN, or
 * its owner has not ticked it). Nothing runs from here.
 */
app.finderOffer = async ref => {
  const t = finderTarget(ref);
  if (!t) return null;
  finder.t = { ...t, name: '', pcName: '', ask: true };
  try {
    const p = await finderAsk('preview', { size: 'quick' });
    return p.last || p.found || p.running ? null : { minutes: p.minutes?.quick ?? null };
  } catch {
    return null;
  }
};


// ---- A test running somewhere, shown outside this window (a PC's window, its staff, a chat with one of them) ----

/** What was last read of each PC's speed test: pc id ('here' for this PC) -> { job, at }. */
const testSeen = new Map();
/** When this PC first saw each running job (the linked PC's clock may differ): job start text -> ms. */
const testFirst = new Map();

const withinTime = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('no answer in time')), ms))]);

/** A job as the words need it: which try of how many, the time gone and the time left (null while it cannot say). */
function testSummary(job, pc) {
  if (!job || (job.run && job.run.state !== 'running')) return null;
  const rows = (job.run?.rows ?? []).filter(r => r.state !== 'not tried');
  const total = Math.max(rows.length, 1);
  const finished = rows.filter(r => r.state === 'done' || r.state === 'failed').length;
  const trying = rows.find(r => r.state === 'running') ?? rows.find(r => r.state === 'waiting');
  if (!testFirst.has(job.started)) testFirst.set(job.started, Date.now());
  let elapsedSec = (Date.now() - Date.parse(job.started)) / 1000;
  if (!(elapsedSec >= 0 && elapsedSec < 12 * 3600)) elapsedSec = (Date.now() - testFirst.get(job.started)) / 1000;
  const leftSec = finished > 0 ? (elapsedSec / finished) * (total - finished) : null;
  const staff = (typeof team !== 'undefined' ? team.data?.staff ?? [] : []).find(m => {
    const t = finderTarget(m.model);
    return t && t.pc === pc && t.model === job.model;
  });
  return { running: true, pc, model: job.model, name: shortName(job.name ?? job.model), hire: staff?.name ?? '', staffId: staff?.id ?? '', step: trying ? Math.min(rows.indexOf(trying) + 1, total) : 0, total, elapsedSec, leftSec, now: job.run?.now ?? '' };
}

const testMinutes = sec => (sec < 90 ? 'under 2 minutes' : `${Math.round(sec / 60)} minutes`);

/** Reads the PC's speed test state now (this PC's, or a linked PC's through the relay) and keeps it. Never throws. */
/** Each PC's read still out: a new one is never sent while it is (W2: reads that piled up held every connection). */
const testAsking = new Map();
async function testPoll(pc) {
  try {
    let ask = testAsking.get(pc);
    if (!ask) {
      ask = finderAsk('state', {}, { pc, model: '' }).then(r => {
        testSeen.set(pc, { job: r.job ?? null, at: Date.now() });
      }).catch(() => undefined).finally(() => testAsking.delete(pc));
      testAsking.set(pc, ask);
    }
    await withinTime(ask, 8000);
  } catch {
    // A PC that does not answer keeps what was last read.
  }
  return testSummary(testSeen.get(pc)?.job, pc);
}
app.speedTestPoll = testPoll;

/**
 * The test running now for a hire ("staff:<id>"), a model ("remote:<pc>:<model>" or a model id of this PC), as last read
 * by a box below; null when none. {running, step, total, elapsedSec, leftSec, name, hire, pc, model}.
 */
app.speedTestFor = ref => {
  const who = String(ref ?? '');
  const m = who.startsWith('staff:') ? (typeof team !== 'undefined' ? team.data?.staff ?? [] : []).find(x => x.id === who.slice(6)) : null;
  const t = finderTarget(m ? m.model : who);
  if (!t) return null;
  const s = testSummary(testSeen.get(t.pc)?.job, t.pc);
  return s && s.model === t.model ? s : null;
};

/** The words for a running test: "Testing 3 of 8, 6 min elapsed, about 9 min left". */
const testWords = s => `${s.step ? `Testing ${s.step} of ${s.total}` : 'Getting ready'}, ${testMinutes(s.elapsedSec)} elapsed, ${s.leftSec === null ? 'working out time left…' : `about ${testMinutes(s.leftSec)} left`}`;

/**
 * A notice that watches a PC's speed test (asks every 5 seconds while it is on the page). Hidden when none runs (or,
 * with `o.model`, when it is another model's). `o.chat`: the chat's words, for the message box to be greyed while it
 * shows. `o.onState(summary | null)` is told after each reading. Has Open (the Optimize window) and Cancel test (puts
 * the model back as it was). Returns the element; it stops asking once it is off the page.
 */
app.speedTestBox = (pc, o = {}) => {
  const words = el('span', { role: 'status' });
  const bar = el('progress', { class: 'finder-bar', 'aria-label': 'Speed test progress' });
  const fault = el('span', { class: 'hint fault-line', role: 'alert' });
  const cancel = el('button', { class: 'btn', type: 'button', text: 'Cancel test', onclick: async () => {
    cancel.disabled = true;
    fault.textContent = '';
    try {
      await finderAsk('stop', {}, { pc, model: '' });
      words.textContent = 'Stopping the test and putting the model back…';
    } catch (e) {
      fault.textContent = `Not stopped: ${e.message}`;
      cancel.disabled = false;
    }
  } });
  const open = el('button', { class: 'btn', type: 'button', text: 'Open', onclick: () => {
    const s = testSummary(testSeen.get(pc)?.job, pc);
    if (s) app.openFinder(pc === 'here' ? s.model : `remote:${pc}:${s.model}`, { pcName: o.pcName ?? '', name: s.name });
  } });
  const box = el('div', { class: 'speedtest-box', hidden: true }, words, bar, el('span', { class: 'team-actions' }, open, cancel), fault);
  const paint = s => {
    const mine = s && (!o.model || s.model === o.model);
    box.hidden = !mine;
    if (mine) {
      cancel.disabled = false;
      bar.max = s.total;
      bar.value = Math.max(0, s.step - 1);
      words.textContent = o.chat ? `A speed test is running on this model (${s.leftSec === null ? 'working out the time left' : `about ${testMinutes(s.leftSec)} left`}). You can send again when it ends.`
        : `Speed test running: ${s.name}${s.hire ? ` for ${s.hire}` : ''}. ${testWords(s)}.`;
    }
    o.onState?.(mine ? s : null);
  };
  const tick = async () => {
    if (!box.isConnected) return void clearInterval(timer);
    paint(await testPoll(pc));
  };
  const timer = setInterval(tick, 5000);
  setTimeout(tick, 0);
  return box;
};

/**
 * The chat page: while the model of the hire being chatted with is under a speed test, the message box is greyed and a
 * notice above it says so, with Open and Cancel test. Watches which chat is open (app.chatWho) every 3 seconds; asks the
 * PC only while that chat's hire is on a PC (the notice does the asking).
 */
const chatTest = { who: '', box: /** @type {HTMLElement | null} */ (null) };
setInterval(() => {
  const form = document.getElementById('chat-form');
  const who = String(typeof app.chatWho === 'function' ? app.chatWho() ?? '' : '');
  if (!form || who === chatTest.who) return;
  chatTest.who = who;
  chatTest.box?.remove();
  chatTest.box = null;
  const m = who.startsWith('staff:') && typeof team !== 'undefined' ? (team.data?.staff ?? []).find(x => x.id === who.slice(6)) : null;
  const t = m ? finderTarget(m.model) : null;
  const send = /** @type {HTMLButtonElement | null} */ (form.querySelector('button[type="submit"]'));
  const input = /** @type {HTMLTextAreaElement | null} */ (document.getElementById('chat-input'));
  // While a speed test holds the model the box stays open: a message typed now waits in the chat's queue (chatview.js) and
  // is sent when the test ends, so nothing is greyed out; the notice above the box says why it waits.
  const lock = busy => {
    if (input) input.disabled = false;
    if (send) send.disabled = false;
    form.classList.toggle('test-waits', busy);
    if (!busy) app.chatQueueKick?.();
  };
  lock(false);
  if (!t || !app.speedTestBox) return;
  const box = app.speedTestBox(t.pc, { model: t.model, chat: true, onState: s => lock(!!s) });
  chatTest.box = box;
  form.before(box);
}, 3000);
