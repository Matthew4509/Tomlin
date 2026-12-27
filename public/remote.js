// @ts-check
// Settings, Allow remote connections: a remote connection is using this PC's models from outside the home. The page
// shows the switch and two tabs, TOMLIN OS and Tailscale. The Tailscale tab shares TOMLIN's remote door on the
// person's own Tailscale network for the phone app, with the same PIN or password. The TOMLIN OS tab shows what is needed
// and how to connect (with how to install TOMLIN OS for someone who does not have it yet), and the link to the person's
// own TOMLIN OS. Linking takes two codes: this PC's, shown here and typed
// into TOMLIN OS, and TOMLIN OS's, typed here. The owner also chooses what remote connection requires each time the
// TOMLIN OS app is opened: a PIN, a password, or neither. The server does the work (src/server/remote.ts); this page
// draws what it says and asks again every few seconds while it is open. Uses app.js's helpers (el, api, $) and
// mute.js's showSettingsPage.

const remoteBlank = () => ({ address: '', code: '', guard: 'pin', secret: '', secret2: '' });
const remoteUi = { view: /** @type {any} */ (null), timer: 0, said: '', busy: false, drawn: '', form: remoteBlank(), changing: false, removing: false, testing: false, lost: /** @type {any} */ (null), open: {}, tab: 'os' };

const remoteWhen = at => (at ? new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'never');
const remoteClock = at => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** A code as it is typed, shown in fours: ABCD-EFGH-JKMN-PQRS. */
const remoteCodeShown = v => v.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 16).replace(/(.{4})(?=.)/g, '$1-');

const REMOTE_GUARDS = [
  ['pin', 'PIN'],
  ['password', 'Password'],
  ['none', 'I\'m an idiot and refuse both, and understand the risks'],
];
const remoteGuardWords = g => (g === 'pin' ? 'a PIN' : g === 'password' ? 'a password' : 'nothing: anyone who gets into your TOMLIN OS account can use this PC\'s models');

async function remoteDo(body) {
  if (remoteUi.busy) return;
  remoteUi.busy = true;
  remoteUi.said = '';
  remoteDraw(true);
  try {
    remoteUi.view = await api('/api/remote', body);
    if (body.action === 'link' || body.action === 'guard') {
      remoteUi.form = remoteBlank();
      remoteUi.changing = false;
    }
  } catch (e) {
    remoteUi.said = e.message;
  }
  remoteUi.busy = false;
  remoteDraw(true);
}

async function remoteLoad() {
  try {
    remoteUi.view = await api('/api/remote');
    remoteUi.off = false;
  } catch (e) {
    // Not in this version (src/server/remote.ts REMOTE_READY): the page says why it is off and the other ways.
    if (e.data?.soon) remoteUi.off = true;
    else remoteUi.said = e.message;
  }
  remoteDraw();
  // Off for good here: nothing changes, so it is not asked again.
  if (remoteUi.off) return;
  clearTimeout(remoteUi.timer);
  if (homeUi.view === 'remote') remoteUi.timer = setTimeout(remoteLoad, 3000);
}

/** A text box that keeps what is typed across a redraw. */
function remoteBox(id, label, key, attrs = {}, shape = v => v) {
  const input = el('input', { id, type: 'text', autocomplete: 'off', spellcheck: 'false', ...attrs });
  input.value = remoteUi.form[key];
  input.addEventListener('input', () => {
    const v = shape(input.value);
    if (v !== input.value) input.value = v;
    remoteUi.form[key] = v;
  });
  return el('div', { class: 'remote-field' }, el('label', { for: id, text: label }), input);
}

/** The two ways in, as tabs: TOMLIN OS and Tailscale. */
function remoteTabs() {
  const tab = (id, words) => el('button', {
    class: `btn${remoteUi.tab === id ? ' primary' : ''}`, type: 'button', role: 'tab', id: `remote-tab-${id}`, 'aria-selected': String(remoteUi.tab === id), 'aria-controls': 'remote-panel', text: words,
    onclick: () => { remoteUi.tab = id; remoteUi.changing = false; remoteUi.removing = false; remoteUi.form = remoteBlank(); remoteUi.said = ''; remoteDraw(true); },
  });
  return el('div', { class: 'usb-row remote-tabs', role: 'tablist', 'aria-label': 'How to connect' }, tab('os', 'TOMLIN OS'), tab('ts', 'Tailscale'));
}

/** The Tailscale tab: Tailscale on this PC, the PIN, the switch that shares TOMLIN there, and the address with its QR code. */
function remoteTailscale(v) {
  const t = v.tailscale;
  const d = v.door;
  const status = el('div', { class: 'set-card usb-card' },
    el('p', { class: t.funnel || (d.on && d.shut) ? 'fault-line' : 'hint', 'aria-live': 'polite', text: t.said }),
    !t.installed ? el('p', {}, 'Install the free Tailscale app on this PC and on your phone, and sign in to the same account on both: ', el('a', { href: t.download, target: '_blank', rel: 'noopener noreferrer', text: 'Download Tailscale' }), '.') : null,
    d.error ? el('p', { class: 'fault-line', text: d.error }) : null);

  const how = el('ol', { class: 'remote-steps' },
    el('li', { text: 'Install Tailscale on this PC and on your phone, signed in to the same account. Your devices then reach each other privately, from anywhere.' }),
    el('li', { text: 'Choose a PIN or password below. The phone types it each time the app is opened.' }),
    el('li', { text: 'Switch "Share TOMLIN on my Tailscale network" on. Only your own devices can reach it, never the public internet.' }),
    el('li', { text: 'In the TOMLIN app on your phone, scan the QR code shown here, or type the address.' }));

  const f = remoteUi.form;
  const pin = remoteUi.changing || !v.pinSet
    ? el('form', { class: 'set-card usb-card remote-change', onsubmit: e => { e.preventDefault(); if (remoteSecretOk()) void remoteDo({ action: 'guard', guard: f.guard, secret: f.secret }); } },
      remoteGuardPick(remoteUi.busy, true),
      el('div', { class: 'usb-row' },
        el('button', { class: 'btn primary', type: 'submit', id: 'remote-save', disabled: remoteUi.busy, text: 'Save' }),
        v.pinSet ? el('button', { class: 'btn', type: 'button', id: 'remote-cancel', text: 'Cancel', onclick: () => { remoteUi.changing = false; remoteUi.form = remoteBlank(); remoteUi.said = ''; remoteDraw(true); } }) : null))
    : el('div', { class: 'set-card usb-card' },
      el('p', { class: v.guard === 'none' ? 'fault-line' : 'hint', text: v.guard === 'none' ? 'TOMLIN OS is set to ask for neither, so the phone cannot open TOMLIN: choose a PIN or password.' : `The phone app must type ${remoteGuardWords(v.guard)} each time it is opened.` }),
      v.pinLocked ? el('div', { class: 'remote-paused', role: 'alert' },
        el('p', { text: 'Remote use is paused: the wrong PIN or password was typed five times in a row.' }),
        el('button', { class: 'btn', type: 'button', id: 'remote-allow', disabled: remoteUi.busy, text: 'Allow again', onclick: () => remoteDo({ action: 'allow' }) })) : null,
      el('div', { class: 'usb-row' }, el('button', { class: 'btn', type: 'button', id: 'remote-change', disabled: remoteUi.busy, text: 'Change PIN or password', onclick: () => { remoteUi.changing = true; remoteUi.form = { ...remoteBlank(), guard: v.guard === 'password' ? 'password' : 'pin' }; remoteDraw(true); } })));

  const sw = el('input', { type: 'checkbox', role: 'switch', id: 'remote-door-on', 'aria-labelledby': 'remote-door-label', disabled: remoteUi.busy || !v.on || (!d.on && (!t.running || !v.pinSet || v.guard === 'none')) });
  sw.checked = d.on;
  sw.addEventListener('change', () => remoteDo({ action: 'door', on: sw.checked }));
  const share = el('div', { class: 'set-card' },
    el('div', { class: 'set-row' },
      el('span', { class: 'set-txt' }, el('b', { id: 'remote-door-label', text: 'Share TOMLIN on my Tailscale network' }),
        el('span', { class: 'set-about', text: !v.on ? 'Switch "Allow remote connections" on first.' : d.on ? (d.open ? (t.serving ? 'On. Your phone can open TOMLIN through Tailscale.' : 'On here, but Tailscale is not sharing it: switch this off and on again.') : `On, but shut: ${d.shut || d.error || 'waiting for Tailscale'}`) : 'Off. Nothing reaches TOMLIN through Tailscale.' })),
      el('span', { class: 'set-side' }, el('label', { class: 'set-sw' }, sw, el('i', { 'aria-hidden': 'true' })))));

  const where = d.on && t.serving && t.address
    ? el('div', { class: 'set-card usb-card remote-where' },
      el('p', {}, el('b', { text: 'Address: ' }), el('output', { id: 'remote-ts-address', text: t.address })),
      (() => { const q = el('div', { class: 'remote-qr', id: 'remote-qr' }); q.innerHTML = t.qr; return q; })(),
      el('p', { class: 'hint', text: d.lastWho ? `Last opened by ${d.lastWho}, ${remoteWhen(d.lastAt)}.` : 'Not opened from a phone yet.' }))
    : null;

  return el('section', { class: 'set-part', id: 'remote-panel', role: 'tabpanel', 'aria-labelledby': 'remote-tab-ts' },
    el('h3', { text: 'Phone access through Tailscale' }),
    status,
    el('h4', { class: 'remote-sub', text: 'How it works' }), how,
    el('h4', { class: 'remote-sub', text: 'PIN or password' }), pin,
    share, where,
    remoteUi.said ? el('p', { class: 'fault-line', role: 'alert', text: remoteUi.said }) : null);
}

const REMOTE_OS_RELEASE = 'https://github.com/Matthew4509/tomlinos/releases/latest';
const remoteLink = (href, text) => el('a', { id: 'remote-os-release', href, target: '_blank', rel: 'noopener noreferrer', text });

/** A fold that stays open or shut, as it was left, across a redraw. */
function remoteFold(id, attrs, words, ...body) {
  const d = el('details', attrs, el('summary', { id: `${id}-sum`, text: words }), ...body);
  d.open = remoteUi.open[id] === true;
  d.addEventListener('toggle', () => { remoteUi.open[id] = d.open; });
  return d;
}

/** What a remote connection needs and how to make one; shown until this PC is linked, then folded away. */
function remoteGuide(v) {
  const need = el('ul', { class: 'remote-steps' },
    el('li', {}, el('b', { text: 'This PC, left on, with TOMLIN running. ' }), 'A chat model must be loaded here to chat with it: nothing loads by itself.'),
    el('li', {}, el('b', { text: 'Your own TOMLIN OS. ' }), 'A private desktop in your browser, on your own web hosting, reached at an https address. You sign in to it from a laptop or phone wherever you are.'),
    el('li', {}, el('b', { text: 'Both apps open side by side, once. ' }), 'Linking takes a code from each, typed into the other.'),
    el('li', {}, el('b', { text: 'Nothing on your modem or router. ' }), 'This PC only calls out to your TOMLIN OS, the way a browser does, so no port is opened or forwarded.'));
  const install = remoteFold('remote-install', { class: 'usb-other remote-install' }, 'Don\'t have TOMLIN OS yet? How to install it',
    el('p', {}, 'TOMLIN OS goes on ordinary shared web hosting: an Apache or LiteSpeed server, PHP 8.2 or newer, and https on your domain. It needs no database.'),
    el('ol', { class: 'remote-steps' },
      el('li', {}, 'Download the release zip (the file named tomlinos-<version>.zip): ', remoteLink(REMOTE_OS_RELEASE, 'TOMLIN OS, latest release'), '.'),
      el('li', { text: 'In your hosting\'s file manager, upload the zip to the folder that contains public_html, and extract it there.' }),
      el('li', { text: 'Copy tomlinos/config.example.php to tomlinos/config.php and set \'allow_remote\' => true (only with https working).' }),
      el('li', { text: 'Visit your site. The first visit sets up the owner account and asks for the set-up code in tomlinos/data/accounts/SETUP-CODE.txt.' })),
    el('p', { class: 'hint', text: 'The page with the zip has the full steps, and what to do on other hosting panels.' }));
  const how = el('ol', { class: 'remote-steps' },
    el('li', { text: 'Switch "Allow remote connections" on, above. This PC then shows its code below.' }),
    el('li', { text: 'In TOMLIN OS, open "Tomlin - connect to local LLM network" from its menu and press Connect. It shows its address and its code.' }),
    el('li', { text: 'Type this PC\'s code into TOMLIN OS, and its address and code into the boxes below. Both apps need both codes; which is typed first does not matter.' }),
    el('li', { text: 'Choose what remote connection requires (a PIN, a password, or neither) and press Link.' }),
    el('li', { text: 'From then on, open that window in TOMLIN OS anywhere, type the PIN or password, and chat with the model loaded here.' }));
  const body = [
    el('h4', { class: 'remote-sub', text: 'What you need' }), need, install,
    el('h4', { class: 'remote-sub', text: 'How to connect' }), how,
  ];
  // Linked already: the guide is still there to read, folded so the link's own lines come first.
  return el('section', { class: 'set-part', 'aria-labelledby': 'remote-guide-title' },
    el('h3', { id: 'remote-guide-title', text: 'Remote connection through TOMLIN OS' }),
    v.link
      ? remoteFold('remote-guide', { class: 'set-card usb-card' }, 'What you need and how to connect', ...body)
      : el('div', { class: 'set-card usb-card' }, ...body));
}

/** "Remote connection requires": PIN, password or neither, with the boxes the choice needs. */
function remoteGuardPick(off, noNone = false) {
  const f = remoteUi.form;
  const picks = REMOTE_GUARDS.filter(([value]) => !noNone || value !== 'none').map(([value, words]) => {
    const radio = el('input', { type: 'radio', name: 'remote-guard', id: `remote-guard-${value}`, value, disabled: off });
    radio.checked = f.guard === value;
    radio.addEventListener('change', () => {
      f.guard = value;
      f.secret = '';
      f.secret2 = '';
      remoteDraw(true);
    });
    return el('label', { class: 'remote-pick', for: radio.id }, radio, el('span', { text: words }));
  });
  const pin = f.guard === 'pin';
  const boxes = f.guard === 'none'
    ? el('p', { class: 'fault-line', text: 'With neither, anyone who gets into your TOMLIN OS account, or the device it is open on, can use this PC\'s models and read their answers.' })
    : el('div', { class: 'usb-row' },
      remoteBox('remote-secret', pin ? 'PIN (6 to 12 digits)' : 'Password (8 or more characters)', 'secret', { type: 'password', autocomplete: 'new-password', maxlength: pin ? '12' : '64', inputmode: pin ? 'numeric' : null, disabled: off }, pin ? v => v.replace(/\D/g, '') : v => v),
      remoteBox('remote-secret2', 'The same again', 'secret2', { type: 'password', autocomplete: 'new-password', maxlength: pin ? '12' : '64', inputmode: pin ? 'numeric' : null, disabled: off }, pin ? v => v.replace(/\D/g, '') : v => v));
  return el('fieldset', { class: 'remote-guard' },
    el('legend', { text: 'Remote connection requires' }),
    el('div', { class: 'remote-picks' }, ...picks),
    el('p', { class: 'hint', text: 'TOMLIN OS and the phone app ask for it each time they are opened, and this PC checks it. One PIN or password for both tabs.' }),
    boxes);
}

/** What was typed twice is the same, or the words why not. */
function remoteSecretOk() {
  const f = remoteUi.form;
  if (f.guard === 'none' || f.secret === f.secret2) return true;
  remoteUi.said = f.guard === 'pin' ? 'The two PINs are not the same. Type them again.' : 'The two passwords are not the same. Type them again.';
  remoteDraw(true);
  return false;
}

/** What the last Test connection found, with what to look at when TOMLIN OS did not answer. */
function remoteCheckLines(v) {
  const c = v.check;
  if (!c) return null;
  return el('div', { class: 'remote-check', id: 'remote-check', 'aria-live': 'polite' },
    el('p', { class: c.ok ? 'hint' : 'fault-line', text: `${remoteClock(c.at)}: ${c.said}` }),
    c.advice ? el('p', { class: 'hint', text: c.advice }) : null);
}

function remoteTestButton(v, off, address) {
  return el('button', { class: 'btn', type: 'button', id: 'remote-test', disabled: off, text: remoteUi.busy && remoteUi.testing ? 'Testing…' : 'Test connection',
    onclick: () => { remoteUi.testing = true; void remoteDo({ action: 'test', address: address() }).finally(() => { remoteUi.testing = false; remoteDraw(true); }); } });
}

function remoteLinkForm(v) {
  const f = remoteUi.form;
  const off = !v.on || remoteUi.busy;
  const mine = v.homeCode
    ? el('div', { class: 'remote-mine' },
      el('span', { class: 'remote-field' }, el('span', { class: 'remote-label', id: 'remote-mine-label', text: 'This PC\'s code (type it into TOMLIN OS)' }),
        el('output', { class: 'remote-mine-code', 'aria-labelledby': 'remote-mine-label', text: v.homeCode.code })),
      el('span', { class: 'hint', text: `Works once, until ${remoteClock(v.homeCode.expires)}.` }),
      el('button', { class: 'btn', type: 'button', id: 'remote-newcode', disabled: off, text: 'New code', onclick: () => remoteDo({ action: 'newcode' }) }))
    : el('p', { class: 'hint', text: 'Switch "Allow remote connections" on to get this PC\'s code.' });
  return el('form', { class: 'set-card usb-card', onsubmit: e => { e.preventDefault(); if (remoteSecretOk()) void remoteDo({ action: 'link', address: f.address, code: f.code, guard: f.guard, secret: f.secret }); } },
    mine,
    remoteBox('remote-address', 'TOMLIN OS address', 'address', { placeholder: 'https://example.com', inputmode: 'url', disabled: off }),
    remoteBox('remote-code', 'Code from TOMLIN OS', 'code', { placeholder: 'XXXX-XXXX-XXXX-XXXX', maxlength: '19', class: 'remote-code', disabled: off }, remoteCodeShown),
    remoteGuardPick(off),
    el('div', { class: 'usb-row' },
      el('button', { class: 'btn primary', type: 'submit', id: 'remote-link-go', disabled: off, text: remoteUi.busy && !remoteUi.testing ? 'Linking…' : 'Link to TOMLIN OS' }),
      remoteTestButton(v, off, () => f.address)),
    el('p', { class: 'hint', text: 'Test connection asks the address above whether TOMLIN OS answers there. It needs no code, and counts as one of the 10 tries TOMLIN OS allows in 10 minutes.' }),
    remoteCheckLines(v));
}

function remoteLinked(v) {
  const l = v.link;
  const change = remoteUi.changing
    ? el('form', { class: 'remote-change', onsubmit: e => { e.preventDefault(); if (remoteSecretOk()) void remoteDo({ action: 'guard', guard: remoteUi.form.guard, secret: remoteUi.form.secret }); } },
      remoteGuardPick(remoteUi.busy),
      el('div', { class: 'usb-row' },
        el('button', { class: 'btn primary', type: 'submit', id: 'remote-save', disabled: remoteUi.busy, text: 'Save' }),
        el('button', { class: 'btn', type: 'button', id: 'remote-cancel', text: 'Cancel', onclick: () => { remoteUi.changing = false; remoteUi.form = remoteBlank(); remoteUi.said = ''; remoteDraw(true); } })))
    : el('div', { class: 'usb-row' },
      remoteTestButton(v, remoteUi.busy, () => ''),
      el('button', { class: 'btn', type: 'button', id: 'remote-change', disabled: remoteUi.busy, text: 'Change what it requires', onclick: () => { remoteUi.changing = true; remoteUi.form = { ...remoteBlank(), guard: v.guard }; remoteDraw(true); } }),
      el('button', { class: 'btn', type: 'button', id: 'remote-remove', disabled: remoteUi.busy, text: 'Remove link', onclick: () => { remoteUi.removing = true; remoteDraw(true); } }));
  // Asked on the page, not with the browser's own box: it stays through the page's redraws until a button is pressed.
  const sure = remoteUi.removing
    ? el('div', { class: 'page-ask', role: 'alert', id: 'remote-remove-ask' },
      el('span', { text: 'Remove the link to TOMLIN OS? It is broken at both ends. To link again you will need new codes.' }),
      el('button', { class: 'btn danger', type: 'button', id: 'remote-remove-yes', disabled: remoteUi.busy, text: 'Remove link', onclick: () => { remoteUi.removing = false; void remoteDo({ action: 'remove' }); } }),
      el('button', { class: 'btn quiet', type: 'button', id: 'remote-remove-no', text: 'Cancel', onclick: () => { remoteUi.removing = false; remoteDraw(true); } }))
    : null;
  return el('div', { class: 'set-card usb-card' },
    el('p', {}, el('b', { text: `Linked to ${l.webName}` }), ` at ${l.address}, since ${remoteWhen(l.made)}.`),
    el('p', { class: v.phase === 'trouble' ? 'fault-line' : 'hint', 'aria-live': 'polite', text: v.phase === 'connected' ? `Connected. TOMLIN OS last answered ${remoteWhen(v.lastOk)}.` : v.said }),
    // A failed test below says the same advice: it is shown once.
    v.advice && v.check?.ok !== false ? el('p', { class: 'hint', id: 'remote-advice', text: v.advice }) : null,
    remoteCheckLines(v),
    el('p', { class: v.guard === 'none' ? 'fault-line' : 'hint', text: `Remote connection requires ${remoteGuardWords(v.guard)}.` }),
    v.pinLocked
      ? el('div', { class: 'remote-paused', role: 'alert' },
        el('p', { text: `Remote use is paused: the wrong ${v.guard === 'password' ? 'password' : 'PIN'} was typed in TOMLIN OS five times in a row. If that was not you, change it, or remove the link.` }),
        el('div', { class: 'usb-row' }, el('button', { class: 'btn', type: 'button', id: 'remote-allow', disabled: remoteUi.busy, text: 'Allow again', onclick: () => remoteDo({ action: 'allow' }) })))
      : null,
    sure ?? change);
}

function remoteRecent(v) {
  if (!v.recent.length) return null;
  const doorWords = { hello: 'Said hello', unlock: 'Opened the app', lock: 'Closed the app', status: 'Looked at this PC', chat: 'Chat', stop: 'Stopped a chat', refused: 'A request that did not fit' };
  return el('section', { class: 'set-part', 'aria-labelledby': 'remote-recent-title' },
    el('h3', { id: 'remote-recent-title', text: 'Asked from TOMLIN OS lately' }),
    el('div', { class: 'set-card usb-card' },
      el('p', { class: 'hint', text: 'What was asked and when. What was said in a chat is not kept here.' }),
      el('ul', { class: 'remote-recent' }, ...v.recent.map(r => el('li', {}, `${remoteWhen(r.at)}: ${doorWords[r.door] ?? r.door}${r.ok ? '' : ' (refused or failed)'}`)))));
}

function remoteDraw(force = false) {
  const box = $('#remote-page');
  const v = remoteUi.view;
  if (!box) return;
  // The lead line above is the built feature's: shown only when it can be used.
  const lead = /** @type {HTMLElement | null} */ (document.querySelector('#remote-body > .set-lead'));
  if (lead) lead.hidden = !!remoteUi.off;
  if (remoteUi.off) return void (box.firstElementChild?.id !== 'remote-off' && box.replaceChildren(remoteOff()));
  if (!v) return void box.replaceChildren(el('p', { class: 'fault-line', text: remoteUi.said || 'Reading…' }));
  // The link went (removed at the other end) while Remove was being asked: there is nothing left to ask about.
  if (!v.link) remoteUi.removing = false;
  // Drawn again only when something changed, so typing is never interrupted by the page asking for news.
  const now = JSON.stringify([v, remoteUi.said, remoteUi.busy, remoteUi.changing, remoteUi.removing, remoteUi.tab]);
  if (!force && now === remoteUi.drawn) return;
  remoteUi.drawn = now;
  // Where the keyboard is, so it is there again after the redraw. Focus that was on a control greyed out while the
  // server was asked (remoteUi.lost) goes back to it once it can be pressed; focus moved off this page is left alone.
  const at = /** @type {HTMLInputElement | null} */ (document.activeElement);
  const active = at?.closest?.('#remote-page') ? at : null;
  if (at && at !== document.body && !active) remoteUi.lost = null;
  const keep = active?.id ? { id: active.id, start: active.selectionStart, end: active.selectionEnd } : remoteUi.lost;

  const sw = el('input', { type: 'checkbox', role: 'switch', id: 'remote-on', 'aria-labelledby': 'remote-on-label', disabled: remoteUi.busy });
  sw.checked = v.on;
  sw.addEventListener('change', () => remoteDo({ action: 'on', on: sw.checked }));
  const top = el('section', { class: 'set-part', 'aria-label': 'Allow remote connections' },
    el('div', { class: 'set-card' },
      el('div', { class: 'set-row' },
        el('span', { class: 'set-txt' }, el('b', { id: 'remote-on-label', text: 'Allow remote connections' }),
          el('span', { class: 'set-about', text: v.on ? `On. This PC shows as "${v.name}" in TOMLIN OS.` : 'Off. No remote connection: nothing is asked of TOMLIN OS, and nothing outside your home network can reach this PC.' })),
        el('span', { class: 'set-side' }, el('label', { class: 'set-sw' }, sw, el('i', { 'aria-hidden': 'true' }))))));

  const os = el('section', { class: 'set-part', id: 'remote-panel', role: 'tabpanel', 'aria-labelledby': 'remote-os-title' },
    el('h3', { id: 'remote-os-title', text: v.link ? 'Your link to TOMLIN OS' : 'Link this PC to your TOMLIN OS' }),
    v.note && !v.link ? el('p', { class: 'hint', text: v.note }) : null,
    v.link ? remoteLinked(v) : remoteLinkForm(v),
    remoteUi.said ? el('p', { class: 'fault-line', role: 'alert', text: remoteUi.said }) : null);

  if (remoteUi.tab === 'ts' && v.tailscale) box.replaceChildren(top, remoteTabs(), remoteTailscale(v));
  else box.replaceChildren(top, remoteTabs(), remoteGuide(v), os, remoteRecent(v) ?? '');
  if (keep) remoteFocus(keep);
}

/** Puts the keyboard back where it was before a redraw (`keep`: the control's id, and the selection in a text box). */
function remoteFocus(keep) {
  const again = /** @type {HTMLInputElement | null} */ (document.getElementById(keep.id));
  // Greyed out while the server is asked: it is tried again at the next draw.
  if (again?.disabled) return void (remoteUi.lost = keep);
  remoteUi.lost = null;
  // Gone from the page (a form opened or closed, the link made or removed): the nearest control takes the focus.
  const near = remoteUi.changing ? [`remote-guard-${remoteUi.form.guard}`] : remoteUi.removing ? ['remote-remove-no'] : ['remote-change', 'remote-address', `remote-tab-${remoteUi.tab}`, 'remote-on'];
  const to = again ?? near.map(id => /** @type {HTMLInputElement | null} */ (document.getElementById(id))).find(n => n && !n.disabled);
  if (!to) return;
  to.focus();
  if (to === again && keep.start != null) try { to.setSelectionRange(keep.start, keep.end); } catch { /* a box with no selection */ }
}

/** A titled card of the page that says remote connections are off: a heading and its lines. */
const remoteOffCard = (title, ...lines) => el('section', { class: 'set-part' }, el('h3', { class: 'remote-sub', text: title }), el('div', { class: 'set-card remote-off-card' }, ...lines));

/**
 * Remote connections are off in this version, and nothing in TOMLIN switches them on: why, and the ways a person who
 * can do the work may reach their PCs from away, each with what it asks of them.
 */
function remoteOff() {
  const base = `${location.origin}/app/v1`;
  const example = [
    '// Node 18 or newer, on this PC. TOMLIN_KEY: a key from Settings, API, ticked for Staff and Chat.',
    'const key = process.env.TOMLIN_KEY;',
    `const base = '${base}';`,
    "const ask = (path, body) => fetch(base + path, body ? { method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body) } : { headers: { authorization: `Bearer ${key}` } }).then(r => r.json());",
    '',
    "const { staff } = await ask('/staff');",
    "const { answer } = await ask('/chat', { staff: staff[0].id, message: 'Hello from my own app' });",
    'console.log(answer);',
  ].join('\n');
  const p = text => el('p', { class: 'hint', text });
  return el('div', { id: 'remote-off' },
    el('div', { class: 'set-card remote-off-warn', role: 'note' },
      el('b', { text: 'Off, and off for good by default.' }),
      el('p', { text: 'TOMLIN answers only this PC and the PCs you linked on your own network. Nothing on this page, or anywhere in TOMLIN, switches that off.' }),
      el('p', { text: 'An open connection lets anyone who finds it try your PIN, use your models and reach your files. If you cannot do one of the ways below yourself, you cannot cover the risks an open network brings: leave it off.' })),
    remoteOffCard('1. Build your own app on TOMLIN\'s API',
      p('Settings, API makes a key for a program on this PC. Your app runs here, talks to TOMLIN with that key, and is the only thing you open to the outside: you decide how it checks who is asking (a login) and how it is kept private on the way (HTTPS). TOMLIN still checks every call against the key\'s ticks, and the actions marked "asks" wait for Allow on this PC.'),
      el('pre', { class: 'remote-code', tabindex: '0', 'aria-label': 'Example app', text: example }),
      p('Settings, API, "Build an app that connects to TOMLIN" lists every call, with a prompt to copy for Claude, which writes the app with you.'),
      el('div', { class: 'set-line' }, app.setButton('Open Settings, API', () => app.openApps?.()))),
    remoteOffCard('2. Change TOMLIN\'s files, and TOMLIN OS\'s files',
      p('TOMLIN listens only on this PC and your home network, and refuses every other address. TOMLIN OS takes only the links it was told to expect. A connection from outside means changing both: where TOMLIN listens and which addresses it lets in (its server files), what TOMLIN OS accepts (its own files), and putting your own encryption and login in front of them.'),
      p('An update puts TOMLIN\'s files back as they ship, so the change is made again after each one. Only for someone who can read, change and test that code.')),
    remoteOffCard('3. Use Claude Code Remote Control',
      p('Run Claude Code on this PC and switch on its Remote Control: you then talk to Claude on this PC from the Claude app on your phone, or at claude.ai. Claude works here, on this PC, and can use TOMLIN for you through its API. No part of TOMLIN is opened to the internet.'),
      p('Your Claude account becomes the way in: keep it safe, with a strong password and two-step sign-in. Remote Control needs a Claude plan that has it.')),
    remoteOffCard('4. Let Claude set up your network',
      p('Ask Claude (Claude Code on this PC) to set up a private network between your own devices, such as a VPN (WireGuard or Tailscale). Claude can explain each step, do it with you, and say what each one opens before it does it. Your phone then joins your network as if it were at home.'),
      p('TOMLIN\'s own guards still decide what they let in: an address it does not count as your home network is refused, unless you also take way 2.')),
    p('The link to your own TOMLIN OS, and the Tailscale door, are built but stay switched off in this version.'));
}

app.openRemote = () => {
  showSettingsPage('remote', '#settings-remote');
  remoteDraw(true);
  void remoteLoad();
};
