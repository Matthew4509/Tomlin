// @ts-check
// Linking other PCs: the link helper and its lines, "Can other PCs reach this one?", finding a PC on the home network
// and typing its setup code, the linked PCs' cards, and opening Network, Add a PC, Cluster, Updates and This PC.
// A plain script of the one page: it shares home.js's names (homeUi, setView, keepFocus, ...) and runs after it, in the
// order index.html lists (home.js, nodes.js, linking.js, update.js, adminpc.js).
'use strict';

// ---- The link helper's lines (src/linkhelp.ts): a mark, the words, and the steps under a fault ----
const CHECK_MARK = { ok: '✓', bad: '✗', warn: '!', info: 'i' };
const CHECK_SAID = { ok: 'Fine: ', bad: 'Problem: ', warn: 'Worth a look: ', info: 'Note: ' };
function reachList(lines) {
  return el('ul', { class: 'check-list' }, ...lines.map(l => el('li', { class: `check-${l.state}` },
    el('span', { class: 'check-mark', 'aria-hidden': 'true', text: CHECK_MARK[l.state] ?? '' }),
    el('div', {}, el('span', { class: 'sr-only', text: CHECK_SAID[l.state] ?? '' }), el('span', { text: l.text }),
      l.steps?.length ? el('ol', { class: 'check-steps' }, ...l.steps.map(s => el('li', { text: s }))) : null))));
}

// ---- "Can other PCs reach this one?": this PC's own checklist (2.0.64), and the lines that fix its firewall ----
$('#node-fw-check').addEventListener('click', async () => {
  const line = $('#node-fw-line');
  const btn = $('#node-fw-check');
  btn.disabled = true;
  $('#node-fw-fix').hidden = true;
  $('#node-fw-type').hidden = true;
  $('#node-fw-list').replaceChildren();
  line.textContent = 'Checking (up to a minute)…';
  try {
    // Through api: a refused or failed check says why, not "nothing in the way" from an error's body.
    const r = await api('/api/share/reach');
    line.textContent = r.ok ? '✓ Nothing on this PC is in the way.' : '✗ Something on this PC is in the way:';
    $('#node-fw-list').replaceChildren(reachList(r.lines));
    if (r.typeThis) {
      $('#node-fw-addr').textContent = r.typeThis;
      $('#node-fw-type').hidden = false;
    }
    if (r.fix) {
      $('#node-fw-code').textContent = r.fix;
      $('#node-fw-code').dataset.run = r.run;
      $('#node-fw-fix').hidden = false;
    }
  } catch (e) {
    line.textContent = `Could not check: ${e.message}`;
  }
  btn.disabled = false;
});
$('#node-fw-addr-copy').addEventListener('click', async e => {
  const b = /** @type {HTMLButtonElement} */ (e.currentTarget);
  try {
    await navigator.clipboard.writeText($('#node-fw-addr').textContent);
    b.textContent = 'Copied';
  } catch {
    b.textContent = 'Select it and copy';
  }
  setTimeout(() => { b.textContent = 'Copy'; }, 2000);
});
$('#node-fw-copy').addEventListener('click', async () => {
  const b = $('#node-fw-copy');
  try {
    await navigator.clipboard.writeText($('#node-fw-code').dataset.run || $('#node-fw-code').textContent);
    b.textContent = 'Copied';
  } catch {
    b.textContent = 'Select it and copy';
  }
  setTimeout(() => { b.textContent = 'Copy'; }, 2000);
});

// ---- Linking another PC: find it on the home network, type its setup code ----

// STOCK_NAME (the names a PC has before anyone names it): public/lib/addsticks.js.
/**
 * Just linked: what do you call it? Its own name is offered, or (another linked PC has that name) the computer's own
 * name. Saved as the name this PC shows for it everywhere (its window's Name and photo), so two never share one.
 */
function askPcName(after, pc) {
  after.parentNode?.querySelector('.node-name-ask')?.remove();
  // A stock name ("USB node", "Worker PC") or one another PC has: its hardware's name is offered (src/pcmake.ts).
  const stock = !!pc.twin || STOCK_NAME.test(pc.name);
  const box = el('input', { type: 'text', maxlength: '40', autocomplete: 'off', value: stock ? pc.suggest || (pc.twin ? pc.computer || '' : pc.name) : pc.name, placeholder: 'for example Study PC, Z820', 'aria-label': 'Name for the PC just linked' });
  const said = el('span', { class: 'hint', 'aria-live': 'polite' });
  const form = el('form', { class: 'node-name-ask' },
    el('label', { class: 'field' }, el('span', { text: pc.twin ? `Another linked PC is called "${pc.twin}". What do you call this one?` : 'What do you call this PC?' }), box),
    el('div', { class: 'team-actions' }, el('button', { class: 'btn primary', type: 'submit', text: 'Save name' }), el('button', { class: 'btn quiet', type: 'button', text: pc.twin ? 'Later' : 'Keep its own name', onclick: () => form.remove() })),
    said);
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const name = box.value.trim();
    if (!name) return box.focus();
    try {
      await api('/api/pc/profile', { id: pc.id, name });
      await app.loadFaces?.();
      form.replaceWith(el('span', { class: 'hint ok', text: `✓ Shown as "${name}"` }));
      refreshPcs();
    } catch (err) {
      said.textContent = err.message;
    }
  });
  after.after(form);
  if (pc.twin) box.focus();
}

// addMySticks (Add my new sticks, on Settings, Manage): public/lib/addsticks.js.

/** Links a PC: true when linked; otherwise the fault is shown, and `needPin` says the PC asks for a link PIN. */
/**
 * Which code is typed, chosen by the person (never taken from the other PC): a setup code links this PC as that PC's
 * admin; a guest pass links it as a guest, kept so whatever that PC says (a PC that claimed "admin" would otherwise get
 * this PC's file, screen and command tools). Admin is picked first.
 */
function codeKindPick(name) {
  const radio = (value, text, checked) => el('label', { class: 'code-kind-opt' }, el('input', { type: 'radio', name, value, checked: checked ? true : null }), ` ${text}`);
  return el('fieldset', { class: 'code-kind' }, el('legend', { text: 'Whose PC is it?' }),
    radio('admin', 'My own PC (its setup code)', true),
    radio('guest', 'Someone else\'s PC (a guest pass they gave me)', false));
}
const pickedGuest = box => box.querySelector('input[type=radio]:checked')?.value === 'guest';

async function linkPc(url, code, pin, fault, needPin, adminKey = false, asGuest = false, heal = '') {
  fault.textContent = 'Linking…';
  try {
    // A PC started from a stick minted here (Bootable USB): this PC's admin key stands for its setup code. `heal`: the
    // linked PC its row offered to put back ("press Add to put it back as ..."), which Add takes over by its address
    // only when it is sent (src/jobrun/linking.ts).
    const r = await api('/api/remotes', adminKey ? { action: 'add', url, adminKey: true, ...(heal ? { heal } : {}) } : { action: 'add', url, code, pin, ...(asGuest ? { asGuest: true } : {}) });
    // The other PC told which code it was: its setup code links as its admin, a guest pass as a guest.
    const as = r?.linked?.role === 'guest' ? `${r.linked.claimed ? 'That PC said this one is its admin, but you said it is a guest pass: linked here as a guest all the same. ' : ''}Linked as a guest${r.linked.expires ? `, until ${new Date(r.linked.expires).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` : ''}. You can use the models its host picked for you; its owner can see what runs there.` : 'Linked as its admin.';
    // An old card of this PC (linked before under another id, not answering) was replaced: said.
    // A stick or installed PC on a box with a Windows card here: that card is kept, and said (Remove is on its card).
    const kept = r?.linked?.otherKind ?? [];
    const keptWords = kept.length ? `The old Windows card${kept.length === 1 ? '' : 's'} ${kept.map(c => `"${c.name}"`).join(' and ')} at the same address ${kept.length === 1 ? 'is' : 'are'} kept: remove ${kept.length === 1 ? 'it' : 'them'} under Network, Linked PCs, if Windows no longer runs on that PC.` : '';
    fault.textContent = [as, r?.linked?.tookOver, keptWords, r?.sameName].filter(Boolean).join(' ');
    // The next step, under the link line: Hire staff opens with this PC picked.
    fault.parentNode?.querySelector('.node-start')?.remove();
    if (r?.linked?.id) fault.after(el('button', { class: 'link node-start', type: 'button', text: 'Get started - add staff', title: 'Opens Hire staff with this PC picked: then choose one of its models', onclick: () => app.openHire?.({ pc: r.linked.id }) }));
    // A stick minted again that took over its PC keeps that PC's name: nothing to ask.
    if (r?.linked && !r.linked.healed) askPcName(fault, r.linked);
    if (r?.linked?.pull) void pullFromGuest(r.linked, fault);
    refreshOthers();
    refreshPcs();
    // The new link's id (truthy, as true was): the Guest fold makes its staff from it.
    return r?.linked?.id ?? true;
  } catch (e) {
    fault.textContent = e.message;
    if (e.data?.needPin || /link PIN, shown|A link PIN is 6 digits/.test(e.message)) needPin?.();
    // Nothing answered there: the link helper opens with the address, to test it from here (2.0.64).
    if (e.data?.help) openLinkHelp(String(url).replace(/^http:\/\//, ''));
    return false;
  }
}

/**
 * Just linked as a guest to a PC with a newer TOMLIN: two tiles under the link line, never a question box. From this
 * network: the same TOMLIN as that PC, its files checked against the release's signed list (greyed when it has none:
 * a guest network passes on only a signed release, deep audit SEC-01). From GitHub, recommended:
 * TOMLIN's maker's newest release, signed and checked; greyed when GitHub cannot be reached (no internet). Each says
 * which version it gives. Nothing starts until one is pressed.
 */
const PULL_NET_ICON = 'M12 18a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm-4.2-2.8 1.4 1.4a4 4 0 0 1 5.6 0l1.4-1.4a6 6 0 0 0-8.4 0zM5 12.4l1.4 1.4a8 8 0 0 1 11.2 0l1.4-1.4a10 10 0 0 0-14 0zM2.2 9.6l1.4 1.4a12 12 0 0 1 16.8 0l1.4-1.4a14 14 0 0 0-19.6 0z';
const PULL_GIT_ICON = 'M19.4 10A7 7 0 0 0 6.2 8.2 5 5 0 0 0 6.5 18H18a4 4 0 0 0 1.4-8zM12 17l-4-4h3V9h2v4h3l-4 4z';
async function pullFromGuest(pc, fault) {
  for (const old of fault.parentElement?.querySelectorAll('.pull-choice') ?? []) old.remove();
  const box = el('div', { class: 'pull-choice', role: 'group', 'aria-label': 'Update this PC' });
  fault.after(box);
  const said = el('p', { class: 'hint', role: 'status' });
  const tile = (o) => el('button', { class: `settings-tile pull-tile${o.best ? ' pull-best' : ''}`, type: 'button', disabled: o.off ? true : null, title: o.title, onclick: o.go },
    el('span', { class: 'settings-tile-icon' }, svgIcon(o.icon)),
    el('strong', { text: o.name }),
    el('span', { class: 'pull-version', text: o.version }),
    el('span', { class: 'hint', text: o.about }));
  const draw = git => {
    const gitOff = !git || git.error || !git.newer;
    const gitVersion = !git ? 'Asking GitHub…' : git.error ? 'GitHub cannot be reached' : git.newer ? `TOMLIN ${git.version}` : `TOMLIN ${git.version}: this PC has it`;
    box.replaceChildren(
      el('p', { class: 'pull-head', text: `This PC runs TOMLIN ${pc.mine ?? ''}`.trim() + `. A newer one can be installed:` }),
      el('div', { class: 'pull-tiles' },
        tile({ name: 'Update from GitHub (recommended)', icon: PULL_GIT_ICON, best: true, off: gitOff, version: gitVersion,
          about: git?.error ? 'No internet here, it seems: connect, then link again or use Check online (Manage updates).' : 'The newest release from TOMLIN\'s maker, signed and checked before it is installed.',
          title: git?.error ? git.error : 'Downloads the signed release, checks it, then asks before it installs',
          go: () => fromGit(git.version) }),
        // Only a release's signed list is taken from a network this PC is a guest on (deep audit SEC-01): greyed without one.
        tile({ name: 'Update from this network', icon: PULL_NET_ICON, off: !pc.pull.signed, version: `TOMLIN ${pc.pull.version}, the same as "${app.pcShown(pc.id, pc.name)}"`,
          about: pc.pull.signed
            ? `The files come from that PC, and each is checked against the list TOMLIN's maker signed for that release.${pc.pull.choose ? ' This PC is also the admin of your own PCs: they stay on their version.' : ''} Being on the same version as the network can avoid mismatches there.`
            : 'Not offered: that PC\'s TOMLIN carries no list signed by TOMLIN\'s maker (a release from before signed lists, or a copy run from its source), so its files cannot be checked. Update from GitHub instead.',
          title: pc.pull.signed ? 'Copies TOMLIN from that PC, checked against the signed list, then restarts here (about 30 seconds); the old version stays beside the new one' : 'A network this PC is a guest on can pass on only a signed release',
          go: fromNetwork })),
      el('div', { class: 'team-actions' }, el('button', { class: 'btn quiet', type: 'button', text: 'Not now', onclick: () => box.remove() })),
      said);
  };
  const fromNetwork = async () => {
    for (const b of box.querySelectorAll('button')) b.disabled = true;
    try {
      const r = await api('/api/network/pull', { pc: pc.id, guestOk: true });
      said.textContent = `Updating this PC from "${app.pcShown(pc.id, pc.name)}"…`;
      // Followed in the update window, which opens this page again once the new version answers.
      if (r?.transfer) app.openUpdate?.(r.transfer);
    } catch (e) {
      said.textContent = e.message;
      for (const b of box.querySelectorAll('button')) b.disabled = false;
    }
  };
  const fromGit = async version => {
    for (const b of box.querySelectorAll('button')) b.disabled = true;
    try {
      await api('/api/install/git-get', { version });
      box.remove();
      // Manage updates follows the download, checks its signature, and asks before it installs.
      await app.openUpdates?.();
      followGit();
    } catch (e) {
      said.textContent = e.message;
      draw(lastGit);
    }
  };
  let lastGit = null;
  draw(null);
  lastGit = await api('/api/install/git-check', {}).catch(e => ({ error: e.message }));
  if (box.isConnected) draw(lastGit);
}

/**
 * Asking the host for more time on a guest pass that expired there: a few plain words (200 characters at most), one
 * request at a time. What became of the last one: sent and waiting (kept here while that PC is off), denied with the
 * host's reason, or not taken at all.
 */
function passAskBox(f) {
  const said = el('p', { class: 'hint', role: 'status' });
  const ask = f.ask;
  if (ask?.state === 'waiting') said.textContent = ask.held ? 'Sent, waiting: that PC is not answering now, so the request is kept here and sent when it is back.' : 'Sent, waiting for the host to answer.';
  else if (ask?.state === 'denied') said.textContent = `The host said no${ask.reason ? `: "${ask.reason}"` : '.'}`;
  else if (ask?.state === 'blocked' || (!f.canAsk && !ask)) said.textContent = 'The host does not take requests from this PC.';
  if (!f.canAsk) return el('div', { class: 'pass-ask' }, said);
  const text = el('textarea', { rows: '2', maxlength: '200', 'aria-label': `Message to the host of ${f.name}`, placeholder: 'Hi, it is me: may I have a few more days?' });
  const field = el('label', { class: 'field' }, el('span', { text: 'Message to the host (200 characters at most)' }), text);
  const send = el('button', { class: 'btn primary', type: 'button', text: 'Ask the host' });
  send.addEventListener('click', async () => {
    if (!text.value.trim()) return void (said.textContent = 'Write a few words for the host first.');
    send.disabled = true;
    try {
      const r = await api('/api/remotes', { action: 'pass-ask', id: f.id, text: text.value });
      said.textContent = r.held ? 'Sent, waiting: that PC is not answering now, so the request is kept here and sent when it is back.' : 'Sent, waiting for the host to answer.';
      field.remove();
      send.remove();
    } catch (e) {
      said.textContent = e.message;
      send.disabled = false;
    }
  });
  return el('div', { class: 'pass-ask' }, field, el('div', { class: 'team-actions' }, send), said);
}

// ---- The link helper (2.0.64): tests the other PC from here and says what is in the way (src/linkhelp.ts) ----

/** Opens the helper, with the address carried over when one was typed or found. */
function openLinkHelp(address) {
  if (address && !$('#link-help-addr').value) $('#link-help-addr').value = address;
  if (homeUi.view !== 'addpc') app.openAddPc();
  $('#link-help').open = true;
}
$('#link-help-check').addEventListener('click', async () => {
  const btn = $('#link-help-check');
  const out = $('#link-help-out');
  btn.disabled = true;
  out.replaceChildren(el('p', { class: 'hint', role: 'status', text: 'Testing from here (up to half a minute)…' }));
  const on = /** @type {HTMLInputElement | null} */ (document.querySelector('input[name="link-help-on"]:checked'))?.value;
  try {
    const r = await api('/api/remotes', { action: 'diagnose', nodeOn: on === 'yes' ? true : on === 'no' ? false : null, address: $('#link-help-addr').value, name: $('#link-help-name').value, port: Number($('#node-scan-port').value) || 8741 });
    out.replaceChildren(
      el('p', { class: r.state === 'ok' ? 'hint ok' : 'fault-line', role: 'status', text: `${r.state === 'ok' ? '✓' : '✗'} ${r.title}` }),
      r.steps.length ? el('ol', { class: 'check-steps' }, ...r.steps.map(s => el('li', { text: s }))) : '',
      r.lines.length ? reachList(r.lines) : '');
    // Found and answering: its address goes to the link form, which only needs the setup code now.
    if (r.state === 'ok' && $('#link-help-addr').value && !$('#node-addr').value) $('#node-addr').value = $('#link-help-addr').value;
  } catch (e) {
    out.replaceChildren(el('p', { class: 'fault-line', role: 'alert', text: e.message }));
  }
  btn.disabled = false;
});

/**
 * Shown while the scan runs: a computer sending three waves out, one after another, every 2 seconds (style.css; still
 * when the person asked for less motion). The words beside it are the scan line's own.
 */
function scanBusy() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 42 24', width: '84', height: '48', focusable: 'false', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) svg.setAttribute(k, v);
  for (const [d, cls] of [[ICON_PC, ''], ['M27 9a4 4 0 0 1 0 6', 'wave wave-1'], ['M31 6a8 8 0 0 1 0 12', 'wave wave-2'], ['M35 3a12 12 0 0 1 0 18', 'wave wave-3']]) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    if (cls) p.setAttribute('class', cls);
    svg.append(p);
  }
  return el('div', { class: 'scan-busy', 'aria-hidden': 'true' }, svg);
}

/** The Add button of a found PC started from a stick minted here: "Add all" presses each through onclickAdd.
 *  @typedef {HTMLButtonElement & { onclickAdd: () => Promise<void> }} KeyAddButton */
$('#node-scan').addEventListener('click', async () => {
  const line = $('#node-scan-line');
  const box = $('#node-found');
  $('#node-scan').disabled = true;
  line.textContent = 'Looking for TOMLIN on your home network (a few seconds)…';
  /** @type {ParentNode} */ (line.parentNode).querySelector('.node-start')?.remove();
  box.replaceChildren(scanBusy());
  try {
    const { found, own = [] } = await api('/api/remotes', { action: 'scan', port: Number($('#node-scan-port').value) || 8741 });
    const ranges = [...new Set(own.map(n => n.address.replace(/\.\d+$/, '.1 to .254')))];
    const looked = ranges.length ? ` Looked at every address ${ranges.join(' and ')} (this PC is ${own.map(n => `${n.address} on ${n.via}`).join(', ')}).` : ' This PC has no home-network address, so there was nothing to search: check its Wi-Fi or cable.';
    line.textContent = found.length ? `Found ${found.length} PC${found.length > 1 ? 's' : ''} set as a node.${looked}`
      : `None found.${looked} On the other PC, press Check under "Can other PCs reach this one?": it names what is in the way there. The Link helper below tests it from here.`;
    if (!found.length) openLinkHelp();
    // PCs started from a stick minted with this PC's admin key (Bootable USB): added with no code, one by one or all.
    const mineNew = found.filter(f => f.mine && !(f.linked && !f.broken));
    const addAll = mineNew.length > 1 ? el('button', { class: 'btn primary', type: 'button', text: `Add all ${mineNew.length} made with your admin key`, onclick: async e => {
      e.currentTarget.disabled = true;
      for (const b of /** @type {KeyAddButton[]} */ ([...box.querySelectorAll('[data-key-add]')])) if (!b.disabled) await b.onclickAdd();
    } }) : null;
    const cardOf = f => {
      const code = el('input', { type: 'text', maxlength: '9', autocomplete: 'off', placeholder: 'ABCD-EFGH', required: '', 'data-setup-code': '', 'aria-label': `Setup code of ${f.name}, or a guest pass code` });
      // The link PIN box shows when that PC asks for one: at the scan, or when linking says so (turned on since).
      const pin = el('input', { type: 'text', inputmode: 'numeric', maxlength: '6', autocomplete: 'off', placeholder: '6 digits', 'aria-label': `Link PIN of ${f.name}` });
      const pinBox = el('label', { class: 'field', hidden: !f.pin }, el('span', { text: 'Its link PIN, only with its setup code (shown on that PC; never its app lock PIN). A guest pass needs none.' }), pin);
      // A guest pass code needs no PIN: the box is not required, and is left empty for one.
      pin.required = false;
      pin.required = !!f.pin;
      const fault = el('span', { class: 'hint', 'aria-live': 'polite' });
      const kind = codeKindPick(`code-kind-${f.url}`);
      const form = el('form', { class: 'node-link-form' },
        kind,
        el('label', { class: 'field' }, el('span', { text: 'Its setup code (to link as its admin) or a guest pass code' }), code),
        pinBox,
        el('button', { class: 'btn primary', type: 'submit', text: f.linked ? 'Link again' : 'Link' }));
      form.addEventListener('submit', async e => {
        e.preventDefault();
        // One link at a time: a double press does not send the code twice (its second answer wrote over the first's).
        const go = /** @type {HTMLButtonElement | null} */ (form.querySelector('button[type="submit"]'));
        if (go?.disabled) return;
        if (go) go.disabled = true;
        const ok = await linkPc(f.url, code.value, pinBox.hidden ? '' : pin.value, fault, () => { pinBox.hidden = false; pin.required = true; pin.focus(); }, false, pickedGuest(kind));
        if (go) go.disabled = false;
        if (ok) form.replaceWith(el('span', { class: 'hint ok', text: '✓ Linked' }));
      });
      // Linked before: the link may have broken since (the other PC removed it, or was set up again), so it can be linked
      // again. A saved link known not to work says so, with the setup code box open.
      if (f.linked && !f.broken && f.state !== 'new') form.hidden = true;
      // Too old for the encrypted link (updating it is the next step), or a linked PC found at a new address (Repair).
      if (f.old || f.moves) form.hidden = true;
      // A stick of this admin's not on this PC's list: no setup code links it (its words say Mint it again).
      if (f.gone) form.hidden = true;
      const repair = f.moves ? findAgainButton({ id: f.moves.id, name: app.pcShown(f.moves.id, f.moves.name), url: f.url, label: 'Repair' }, (words, bad) => { fault.textContent = words; fault.classList.toggle('ok', !bad); }, () => { refreshOthers(); refreshPcs(); }) : null;
      // Started from a stick minted with this PC's admin key: Add, no code; the code form stays for another admin's.
      /** @type {KeyAddButton | null} */
      let keyAdd = null;
      if (f.mine && !(f.linked && !f.broken)) {
        form.hidden = true;
        const add = /** @type {KeyAddButton} */ (el('button', { class: 'btn primary', type: 'button', text: 'Add', 'data-key-add': '' }));
        keyAdd = add;
        add.onclickAdd = async () => {
          add.disabled = true;
          const ok = await linkPc(f.url, '', '', fault, null, true, false, f.heals?.id ?? '');
          if (ok) add.replaceWith(el('span', { class: 'hint ok', text: '✓ Added' }));
          else add.disabled = false;
        };
        add.addEventListener('click', () => void add.onclickAdd());
      }
      // Installed on its own Debian with one of your install sticks (src/installkey.ts): it waits for your yes, one PC at
      // a time. Approve puts it on your list by its own key and links it at once with the admin key (no code).
      /** @type {HTMLElement | null} */
      let approve = null;
      if (f.install?.waiting) {
        form.hidden = true;
        const said = el('span', { class: 'hint', role: 'status' });
        const yes = el('button', { class: 'btn primary', type: 'button', text: 'Approve', 'data-key': `install-approve:${f.url}` });
        const no = el('button', { class: 'btn', type: 'button', text: 'Turn away' });
        yes.addEventListener('click', async () => {
          yes.disabled = no.disabled = true;
          try {
            const r = await api('/api/usb', { action: 'install-approve', pc: f.install.waiting });
            said.textContent = r.said;
            yes.remove();
            no.remove();
          } catch (err) {
            said.textContent = err.message;
            yes.disabled = no.disabled = false;
            return;
          }
          // Approved: added now, in the same press.
          if (await linkPc(f.url, '', '', fault, null, true)) said.replaceWith(el('span', { class: 'hint ok', text: '✓ Approved and added' }));
        });
        no.addEventListener('click', async () => {
          yes.disabled = no.disabled = true;
          const r = await api('/api/usb', { action: 'install-away', pc: f.install.waiting }).catch(err => ({ said: err.message, failed: true }));
          said.textContent = r.said;
          // Not turned away: both answers again.
          if (r.failed) yes.disabled = no.disabled = false;
        });
        approve = el('div', { class: 'row' }, yes, no, said);
      }
      const again = f.linked && !f.broken ? el('button', { class: 'link', type: 'button', text: 'Not working? Link it again', onclick: e => { form.hidden = false; e.target.remove(); code.focus(); } }) : null;
      // What this PC is there, in one line: its admin, a guest (until when), a guest whose pass expired, or nothing yet.
      return el('article', { class: 'node-card' },
        el('div', { class: 'node-head' }, el('span', { class: 'set-tile node-pic', 'aria-hidden': 'true' }, clusterIcon(ICON_PC, 22)), el('strong', { text: f.name }), el('span', { class: 'hint', text: f.url.replace('http://', '') })),
        f.old ? el('span', { class: 'hint', text: f.old })
          // Waiting for approval comes first: such a PC never needs its setup code, whatever card here has its old id.
          : f.install?.waiting ? el('span', { class: 'hint', text: `Installed from your stick "${f.install.stick || 'Install stick'}": press Approve to add it.` })
          : f.moves ? el('span', { class: 'hint', text: f.moves.text })
          : f.fix ? el('span', { class: 'hint', text: f.fix })
          : f.broken ? el('span', { class: 'hint', text: 'Linked before, but that link no longer works. Type its setup code (shown on that PC under Network) and press Link again.' })
          : f.install ? el('span', { class: 'hint', text: `Installed with an install stick, but not listed: ${f.install.why}.` })
          : el('span', { class: `hint${f.state === 'admin' || f.state === 'guest' ? ' ok' : ''}`, text: f.mine && !f.linked ? (f.heals?.text ?? `Made with your admin key${f.usb ? ' (a Bootable USB stick)' : ''}: press Add`) : f.stateText ?? (f.linked ? 'You are already connected (admin)' : 'Network found: enter the code') }),
        // Another system on the box of a linked PC (Windows and a Bootable USB stick at one address): said, beside its own line.
        f.shares ? el('span', { class: 'hint', text: f.shares.text }) : null,
        repair,
        keyAdd,
        approve,
        f.state === 'expired' ? passAskBox(f) : null,
        f.state === 'new' ? null : again,
        form,
        fault);
    };
    // Already connected and working: folded away under one line, so the PCs still to add are not lost among them, and
    // someone who cannot add a PC can see it is there already.
    const isDone = f => f.linked && !f.broken && f.state !== 'new' && f.state !== 'expired';
    const done = found.filter(isDone);
    const fold = done.length ? el('details', { class: 'node-done' },
      el('summary', {}, `${done.length} PC${done.length > 1 ? 's' : ''} found but ${done.length > 1 ? 'are' : 'is'} already connected, `, el('span', { class: 'link', text: 'view' })),
      el('div', { class: 'node-done-list' }, ...done.map(cardOf))) : null;
    box.replaceChildren(...(addAll ? [addAll] : []), ...found.filter(f => !isDone(f)).map(cardOf), ...(fold ? [fold] : []));
  } catch (e) {
    box.replaceChildren();
    line.textContent = e.message;
  }
  $('#node-scan').disabled = false;
});
$('#node-addr-form').addEventListener('submit', async e => {
  e.preventDefault();
  await linkPc($('#node-addr').value, $('#node-addr-code').value, $('#node-addr-pin').value, $('#node-scan-line'), () => $('#node-addr-pin').focus(), false, pickedGuest($('#node-addr-form')));
});

/** Other PCs (the rail, Home's set-up card, the Jobs window) open here. */
app.openPcs = async () => app.openAddPc();
/**
 * Add another PC (its own page: Settings, Network's Add another PC button, the end of Bootable USB): two tiles, Install
 * TOMLIN on another PC and Create a Linux USB, then Find other PCs (scan, type its address, the link helper).
 */
app.openAddPc = () => showSettingsPage('addpc', '#settings-addpc');
// The left panel's Guest fold links with a guest pass through the same steps (home.js drawGuest).
app.linkPc = linkPc;
$('#net-add-open').addEventListener('click', () => app.openAddPc());
$('#addpc-scan').addEventListener('click', () => $('#node-scan').click());
$('#addpc-usb').addEventListener('click', () => app.openUsb?.());
/** The Cluster page (Settings, the Cluster card above My PC, and Network's Cluster part). */
app.openCluster = () => {
  setView('cluster');
  // Not read yet (just started, the PCs still being asked): the page says so, never "No linked PC yet" (W1).
  drawCluster(homeUi.others, homeUi.cluster ?? { on: false, members: [] });
  refreshOthers();
};
for (const b of document.querySelectorAll('[data-cluster-open]')) b.addEventListener('click', () => app.openCluster());
/** Manage updates: a page of its own (Settings, and the My PC window's Update TOMLIN). */
app.openUpdateInstall = () => {
  setView('updates');
  drawInstall();
};

/**
 * Update this install inside Manage PC and updates (the My PC window): the Updates page's own section (Check for updates, Check
 * zip, the download bar, Update now) is moved into `host` while the window is open, so an update never leaves the window
 * and there is no page to lose. `updateInstallBack` puts it where it was (called when the window closes).
 */
/** @type {{ parent: ParentNode, next: ChildNode | null } | null} */
let updateHome = null;
/** The Updates section (#node-install), kept once found (P8-191). */
/** @type {HTMLElement | null} */
let updateSec = null;
/** The linked PCs whose "Lets this PC use" list is open: it stays open while the window draws again. */
const usesOpen = new Set();
/** The models ("pc|model") whose Configure settings are open. */
const cfgOpen = new Set();
app.updateInstallInto = async host => {
  // P8-191: the section as found the first time: a second draw of the window detaches it with the box it was in, and a
  // look-up in the page would then not find it.
  const sec = updateSec ?? $('#node-install');
  if (!sec) return;
  updateSec = sec;
  if (!updateHome) updateHome = { parent: /** @type {ParentNode} */ (sec.parentNode), next: sec.nextSibling };
  host.replaceChildren(sec);
  await drawInstall();
};
app.updateInstallBack = () => {
  const sec = updateSec ?? $('#node-install');
  if (!updateHome || !sec) return;
  updateHome.parent.insertBefore(sec, updateHome.next && updateHome.next.parentNode === updateHome.parent ? updateHome.next : null);
  updateHome = null;
};

// findAgainButton ("Find it on my network" and Repair, for a linked PC that is not answering): public/lib/findagain.js.
app.findAgainButton = findAgainButton;

/** What a linked PC is, from what it last reported: shown on hover of the (!) beside its name. */
function pcSpecs(p) {
  const total = bar => bar.segments.reduce((n, s) => n + s.bytes, 0);
  const lines = [
    p.memory?.ram?.bar ? `${NODE_GB(total(p.memory.ram.bar))} of RAM` : null,
    p.memory?.gpu ? `${p.memory.gpu.name}${p.memory.gpu.bar ? ` with ${NODE_GB(total(p.memory.gpu.bar))}` : ''}` : null,
    p.version ? `TOMLIN ${p.version}` : null,
  ].filter(Boolean);
  return lines.length ? lines : ['Nothing is known about this PC yet: it has not told this PC what it is.'];
}

/**
 * Remove linked PC `p` ({ id, name, ok }) from this PC's list, asked in `box` first: with staff on it, Release for now (they
 * go back on it when it is linked again) or Remove for good; with none, a plain yes. It works with that PC off: only
 * this PC's list changes, and that PC drops the link the next time it hears from this one. True when removed.
 * Used by the Network card's Remove and the PC window's More menu (pcs.js).
 */
async function removePc(p, box) {
  let done = false;
  try {
    const { hires } = await api('/api/remotes', { action: 'on-it', id: p.id });
    const again = 'To use it again you will need its setup code.';
    // Its standing jobs from this PC end with the link (deleted there, or paused on an older TOMLIN).
    const jobsEnd = 'Any standing jobs this PC set on it are deleted there, also on Release for now (paused instead on an older TOMLIN).';
    const off = p.ok === false ? ` It is off now: it will still think it is linked until it hears from this PC.` : '';
    // With hires on it there is something to keep or forget; with none, stopping is all there is.
    const choice = hires.length
      ? await askPick(box, `Stop using "${app.pcShown(p.id, p.name)}"? ${listNames(hires)} ${hires.length > 1 ? 'work' : 'works'} on it, and would move to their second model, or have none until you pick one. Release for now puts them back on it when you link it again; Remove for good does not. ${again} ${jobsEnd}${off}`, [{ label: 'Release for now', value: 'release' }, { label: 'Remove for good', value: 'good', danger: true }], 'Keep it linked')
      : (await askHere(box, `Stop using "${app.pcShown(p.id, p.name)}"? ${again} ${jobsEnd}${off}`, `Stop using ${app.pcShown(p.id, p.name)}`, 'Keep it linked')) && 'good';
    if (!choice) return false;
    const said = await api('/api/remotes', { action: 'remove', id: p.id, ...(choice === 'good' ? { forGood: true } : {}) });
    done = true;
    // What became of its standing jobs there (paused on an older TOMLIN, or it did not answer): said under the top bar,
    // which stays when the window that asked closes or the page is drawn again.
    if (said?.note) sayHere(barBox(), said.note);
  } catch (err) {
    sayHere(box, err.message);
  }
  refreshOthers();
  refreshPcs();
  return done;
}
app.removePc = removePc;

/** "Not seen since 4 Dec 2026" for a linked PC that is off and silent a week or more (`quiet`: its id to when it was last seen), else ''. */
function quietWords(p, quiet) {
  const at = !p.ok ? quiet?.get(p.id) : null;
  return at ? `Not seen since ${new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}` : '';
}

function drawOthers(pcs) {
  homeUi.others = pcs;
  // One box, one row (UI walk P1-1): the off system of a box whose other system answers now is in that one's card, not
  // a tile and a count of its own (public/lib/pcwords.js foldTwins).
  const boxes = foldTwins(pcs);
  // The grid of linked PCs (public/pcgrid.js), the same one as in Models on my other PCs.
  window.pcGrid?.draw($('#node-grid'), boxes.filter(p => p.role !== 'guest'), homeUi.transfers ?? [], { name: p => app.pcShown(p.id, p.name), computer: p => (homeUi.pcs ?? []).find(x => x.id === p.id)?.computer ?? '', onChanged: () => refreshOthers() });
  drawUpdateAll(pcs);
  app.drawNetMap?.();
  drawCluster(pcs, homeUi.cluster ?? { on: false, members: [] });
  // Not heard from for a week or more: perhaps an old card of a PC linked again under a new id. Said, with Remove.
  const quietLine = p => quietWords(p, homeUi.quiet) ? el('div', { class: 'node-update' },
    el('span', { class: 'hint', role: 'status', text: `${quietWords(p, homeUi.quiet)}. If this is an old card of a PC that is linked again, remove it.` }),
    el('button', { class: 'btn', type: 'button', text: 'Remove', 'data-key': `quiet-remove:${p.id}`, onclick: () => removePc(p, $('#node-others-ask')) })) : null;
  // Each linked PC is a small tile; its whole card (memory, models, Hire staff, Remove...) opens above the tiles on request.
  const pcCard = p => {
    const mem = p.ok && p.memory?.ram?.bar;
    const away = p.ok && p.away ? new Date(p.away).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : null;
    // A PC this one is a guest on says so, and when its pass ended (asked for more under Find PCs on my network).
    const guestEnd = p.role === 'guest' && p.passEnd ? (p.passEnd.state === 'expired' ? 'Guest: the pass ended. Ask the host for more time: press Find PCs on my network in Settings, Add another PC.' : 'Guest: that PC no longer lets this one in.') : null;
    const asGuest = p.role === 'guest' ? ` (guest${p.expires ? `, until ${new Date(p.expires).toLocaleDateString()}` : ''}${p.caps ? `; answers up to ${p.caps.answer} tokens, prompts up to ${p.caps.prompt} characters` : ''})` : '';
    const inLine = p.ok && p.line && (p.line.running || p.line.waiting) ? ` Line there: ${p.line.running} running, ${p.line.waiting} waiting.` : '';
    const state = guestEnd ?? (away ? `Logged off since ${away}: "I need to log off for now"` : p.ok ? `${p.backupsOnly ? 'Keeps backups' : p.model ? `On: ${p.model}` : p.loadWord || 'Asleep: no model loaded'}${asGuest}${inLine}${p.sameBoxAlso?.length ? `. Probably the same PC as ${p.sameBoxAlso.map(n => `"${n}"`).join(', ')} (off: another system on it)` : ''}` : p.sameBox ? `Off: ${p.error.replace(/^"[^"]*" is off: /, '')}` : p.answered ? `Not linked any more: ${p.error} Press Repair.` : p.relink ? `Not linked any more: ${p.error} Find it again above, then Link again.` : 'Off: not answering');
    const back = away ? el('button', { class: 'btn primary', type: 'button', text: 'Start it again', 'data-key': `back:${p.id}` }) : null;
    // Off: perhaps the router gave it another address (another PC may answer at its old one: not its other system, so
    // offered too). Found on the home network over its own link (src/findagain.ts).
    const findAgain = !p.ok && !p.relink && !p.sameBoxId && !guestEnd ? findAgainButton({ ...p, name: app.pcShown(p.id, p.name) }, msg => sayHere($('#node-others-ask'), msg), () => {
      refreshOthers();
      refreshPcs();
    }) : null;
    back?.addEventListener('click', async () => {
      back.disabled = true;
      const go = confirm => api('/api/remotes', { action: 'back', id: p.id, confirm });
      try {
        await go(false);
      } catch (e) {
        // Within the hour of the press it asks first; after the hour it just starts.
        const box = $('#node-others-ask');
        if (e.data?.needConfirm && (await askHere(box, e.message, 'Start it again', 'Leave it for now', false))) await go(true).catch(err => sayHere(box, err.message));
        else if (!e.data?.needConfirm) sayHere(box, e.message);
      }
      refreshOthers();
      refreshPcs();
    });
    // Backups only: a PC kept for backups (a storage box). Ticked, no staff work there and it is first for backups.
    const role = el('label', { class: 'node-role' }, el('input', { type: 'checkbox', checked: p.backupsOnly === true, 'data-key': `backups-only:${p.id}`, onchange: async e => {
      const on = e.target.checked;
      e.target.disabled = true;
      const box = $('#node-others-ask');
      const go = confirm => api('/api/remotes', { action: 'backups-only', id: p.id, on, confirm });
      try {
        await go(false);
        sayHere(box, on ? `"${app.pcShown(p.id, p.name)}" is now Backups only: it keeps backups (first in line for them) and does no other work.` : `"${app.pcShown(p.id, p.name)}" can take staff again: hire on its models, or move someone there.`);
      } catch (err) {
        if (err.data?.needConfirm && (await askHere(box, err.message, 'Make it Backups only', 'Leave it as it is', false))) await go(true).catch(x => sayHere(box, x.message));
        else if (!err.data?.needConfirm) sayHere(box, `Backups only was not changed: ${err.message}`);
      }
      refreshOthers();
      refreshPcs();
    } }), ' Backups only');
    role.title = 'Ticked: no staff, chats, jobs or pictures run on this PC, and no model is copied to it. It is first in line for project backups.';
    // Cluster and Max mode: that PC's own "Allow to be used as part of a cluster" tick is the permission; this tick only opts out.
    const lends = p.ok && p.allow?.lend === true;
    const borrow = el('label', { class: 'node-role' }, el('input', { type: 'checkbox', checked: p.noBorrow === true, disabled: p.backupsOnly === true, 'data-key': `no-borrow:${p.id}`, onchange: async e => {
      const off = e.target.checked;
      e.target.disabled = true;
      const box = $('#node-others-ask');
      try {
        await api('/api/remotes', { action: 'borrow-max', id: p.id, on: !off });
        sayHere(box, off ? `Models loaded on this PC no longer borrow from "${app.pcShown(p.id, p.name)}", even though it allows it.` : `Models too big for this PC alone borrow the card and RAM of "${app.pcShown(p.id, p.name)}" again, while it allows it.`);
      } catch (err) {
        sayHere(box, `Don't borrow from it was not changed: ${err.message}`);
      }
      refreshOthers();
    } }), " Don't borrow from it");
    borrow.title = 'Ticked: chat models loaded on this PC never use the card and RAM of that PC. Unticked (the usual): a model too big for this PC alone borrows them whenever that PC allows it.';
    // Unencrypted or encrypted is this PC's choice for the whole cluster or Max mode load (the Cluster page's Encrypted
    // links switch, or the card when Max mode starts), never per PC here: the card only says when a link is not sealed,
    // or that an older TOMLIN there keeps the cluster encrypted.
    const keeps = p.ok && p.inCluster && homeUi.cluster?.plain === true && p.plainOk !== true;
    const plainLine = !p.ok || (!p.plainNow && !keeps) ? null : el('span', { class: 'hint', role: 'status', text: p.plainNow ? 'Link: NOT encrypted now (this PC chose Not encrypted).' : `Link: sealed. "${app.pcShown(p.id, p.name)}" runs an older TOMLIN that cannot take an unencrypted link, so the whole cluster stays encrypted until it is updated.` });
    const lendLine = !p.ok || p.backupsOnly ? null : el('span', { class: 'hint', text: p.heldByCluster ? 'In the cluster, which is on: held for models too big for this PC. No staff, chats or pictures go to it until the cluster is switched off (Cluster, above).' : lends
      ? (p.noBorrow ? "Cluster: it allows this PC to borrow its card and RAM, but Don't borrow from it is ticked here." : 'Cluster: it allows this PC to borrow its card and RAM for models too big for this PC alone. Nothing to tick here.')
      : 'Cluster: not allowed there. To borrow its card and RAM, tick Allow to be used as part of a cluster on that PC (This PC, Sharing and cluster permissions).' });
    // The disk as a bar beside its memory and card; only an older TOMLIN that does not say its disk gets a line.
    const diskBar = (() => {
      if (!p.ok || !p.disk || !(p.disk.total > 0)) return null;
      const free = Math.min(p.disk.total, Math.max(0, p.disk.free)), used = p.disk.total - free;
      const box = memLine({ text: `Backup disk: ${diskWords(p.disk)}`, segments: [{ kind: 'other', label: 'Used', bytes: used, share: used / p.disk.total }, { kind: 'free', label: 'Free', bytes: free, share: free / p.disk.total }] }, 'Disk');
      return box;
    })();
    const disk = !p.ok || diskBar ? null : p.disk
      ? el('span', { class: 'node-disk', title: `Backup disk: ${diskWords(p.disk)}`, text: `Disk: ${diskUsed(p.disk)}` })
      : el('span', { class: 'node-disk hint', title: 'That PC runs an older TOMLIN: update it to see its free space here.', text: 'Disk: not reported' });
    return el('article', { class: `node-card${p.heldByCluster ? ' pc-held' : ''}` },
      el('div', { class: 'node-head' },
        el('span', { class: 'sdot', 'data-state': p.ok && !away ? (p.model ? 'on' : 'asleep') : 'off', 'aria-hidden': 'true' }),
        el('strong', { text: app.pcShown(p.id, p.name) }),
        // What tells two PCs of the same name apart: its address, and on hover of the (!) what it is (as on Models on my other PCs).
        el('span', { class: 'net-spec', tabindex: '0', role: 'img', 'aria-label': `About ${app.pcShown(p.id, p.name)}: ${pcSpecs(p).join(', ')}`, title: pcSpecs(p).join('\n'), text: '(!)' }),
        el('span', { class: 'hint', text: `· ${p.url.replace(/^https?:\/\//, '')}` })),
      el('span', { class: 'hint node-state', text: state }),
      quietLine(p),
      // Behind this PC (a lower version, or the same one with different files): "Update it" sends this PC's TOMLIN there
      // (it starts the new version by itself), or why not.
      // An update going there now (or coming here from it): said, with its steps screen, in place of Update it.
      p.updating ? el('div', { class: 'node-update' },
        el('span', { class: 'hint', role: 'status' }, el('span', { class: 'net-spin', 'aria-hidden': 'true' }), p.updating.kind === 'pull' ? `Updating this PC to ${p.updating.what} from it now.` : `Updating to ${p.updating.what} now.`),
        el('button', { class: 'btn', type: 'button', text: 'See progress', 'data-key': `updating:${p.id}`, onclick: () => app.showUpdate?.(p.updating.id) })) : null,
      // "Update once it's done" waits for this PC: said here with Stop, or its last words (it gave up) with Clear.
      p.updateLater && !p.updating ? el('div', { class: 'node-update' },
        el('span', { class: 'hint', role: 'status' }, p.updateLater.ended ? null : el('span', { class: 'net-spin', 'aria-hidden': 'true' }), p.updateLater.words),
        el('button', { class: 'btn', type: 'button', text: p.updateLater.ended ? 'Clear' : 'Stop', 'data-key': `update-later:${p.id}`, onclick: async e => {
          e.target.disabled = true;
          await api('/api/network/update-later-stop', { pc: p.id }).catch(err => sayHere($('#node-others-ask'), err.message));
          refreshOthers();
        } })) : null,
      p.ok && p.update && !p.updating ? el('div', { class: 'node-update' },
        el('span', { class: 'hint', text: `${pcVersionWords(p, true).line}.${p.update.why ? ` ${p.update.why.charAt(0).toUpperCase()}${p.update.why.slice(1)}.` : ''}` }),
        p.update.why ? null : el('button', { class: 'btn primary', type: 'button', text: pcVersionWords(p, true).button, 'data-key': `update:${p.id}`, onclick: async e => {
          e.target.disabled = true;
          try {
            const r = await updatePcWithPin(p);
            if (!r) {
              e.target.disabled = false;
              return;
            }
            app.openUpdate(r.transfer);
          } catch (err) {
            sayHere($('#node-others-ask'), err.message);
            e.target.disabled = false;
          }
        } })) : null,
      // Ahead of this PC (a newer version, or the same one with different files): "Update this PC from it" takes its
      // TOMLIN here (no PIN there: nothing changes on that PC), or why not.
      p.ok && p.pull && !p.updating ? el('div', { class: 'node-update' },
        el('span', { class: 'hint', text: `${pcVersionWords(p, false).line}.${p.pull.why ? ` ${p.pull.why.charAt(0).toUpperCase()}${p.pull.why.slice(1)}.` : ''}` }),
        p.pull.why ? null : el('button', { class: 'btn primary', type: 'button', text: pcVersionWords(p, false).button, 'data-key': `pull:${p.id}`, onclick: async e => {
          e.target.disabled = true;
          try {
            const r = await pullWithAsk(p);
            if (!r) {
              e.target.disabled = false;
              return;
            }
            app.openUpdate(r.transfer);
          } catch (err) {
            sayHere($('#node-others-ask'), err.message);
            e.target.disabled = false;
          }
        } })) : null,
      // Turn it off: one PC at a time, its owner's tick (on unless unticked) and its app lock PIN asked here.
      p.ok && p.can?.includes('power-off') ? el('div', { class: 'node-update' },
        canTurnOff(p) ? el('button', { class: 'btn', type: 'button', text: `Turn off "${app.pcShown(p.id, p.name)}"`, 'data-key': `poweroff:${p.id}`, title: 'Shuts that PC down. It asks for its app lock PIN, and stays off until someone switches it on again.', onclick: async e => {
          if (!confirm(`Turn off ${app.pcShown(p.id, p.name)}`)) return;
          e.target.disabled = true;
          try {
            const r = await powerOffWithPin(p);
            sayHere($('#node-others-ask'), r ? `${r.said}` : 'Not turned off (no PIN given).');
          } catch (err) {
            sayHere($('#node-others-ask'), err.message);
          }
          e.target.disabled = false;
          refreshPcs();
        } }) : el('span', { class: 'hint', text: p.allow?.off === true ? '' : `Turning it off from here is not allowed there: its owner ticks "Allow host to turn this PC off" (Network, sharing permissions).` })) : null,
      // Its clock more than 2 minutes from this PC's (src/clocksync.ts): said, with what happens next, and a button
      // when its owner chose Ask first for "clock outdate sync [auto]" (or Auto could not set it).
      p.ok && p.clock ? el('div', { class: 'node-update' },
        el('span', { class: 'hint clock-warn', role: 'status', text: `${p.clock.words} ${p.clock.next}` }),
        p.clock.button ? el('button', { class: 'btn', type: 'button', text: 'Set its clock to this PC\'s time', 'data-key': `clock:${p.id}`, onclick: async e => {
          e.target.disabled = true;
          try {
            const r = await api('/api/network/clock-set', { pc: p.id });
            sayHere($('#node-others-ask'), r.said);
          } catch (err) {
            sayHere($('#node-others-ask'), err.message);
          }
          e.target.disabled = false;
          refreshPcs();
        } }) : null) : null,
      // Memory, card and disk side by side (one column each, wrapping in a narrow window), not stacked.
      mem || diskBar ? el('div', { class: 'node-mem-grid' },
        mem ? memLine(p.memory.ram.bar, 'Memory (RAM)') : null,
        mem && p.memory.gpu ? memLine(p.memory.gpu.bar, `Graphics card (${p.memory.gpu.name.replace(/^NVIDIA\s+(GeForce\s+)?/i, '')})`) : null,
        diskBar) : null,
      el('div', { class: 'node-role-row' }, role, borrow, disk),
      lendLine,
      plainLine,
      permsPart(p),
      melodyPart(p),
      p.backupsOnly ? el('span', { class: 'hint', text: 'Keeps backups only: no staff, chats, jobs or pictures run here, and no model is copied to it. First in line for project backups.' }) : null,
      p.ok && !mem ? el('span', { class: 'hint', text: `Its memory is not reported: that PC runs TOMLIN ${p.version || 'older than 2.0.16'}. Update it to see its memory here.` }) : null,
      // The models it lets this PC use by name (hire staff on them here).
      // One model a line, chat models under Standard and picture models under Images.
      p.ok && !away && !p.backupsOnly ? (!p.can?.includes('models') ? el('span', { class: 'hint', text: 'Lets this PC use: only the model it has loaded (its TOMLIN is older: update it there to share models by name).' })
        : p.models?.length ? el('div', { class: 'node-uses' },
          // Folded: a PC with 70 models made the window too long to find anything below the list. Kept open across redraws.
          el('details', { open: usesOpen.has(p.id), ontoggle: (/** @type {Event} */ e) => { if (/** @type {HTMLDetailsElement} */ (e.target).open) usesOpen.add(p.id); else usesOpen.delete(p.id); } },
          el('summary', { class: 'hint', text: `Lets this PC use: ${p.models.length} model${p.models.length === 1 ? '' : 's'}${p.models.some(m => m.kind === 'image') ? ` (${p.models.filter(m => m.kind !== 'image').length} chat, ${p.models.filter(m => m.kind === 'image').length} pictures)` : ''}` }),
          ...[['Standard', p.models.filter(m => m.kind !== 'image')], ['Images', p.models.filter(m => m.kind === 'image')]].filter(([, list]) => list.length).map(([head, list]) => el('div', { class: 'node-uses-group' },
            el('h4', { text: head }),
            el('ul', {}, ...list.map(m => {
              const bit = m.busy ? (m.kind === 'image' ? 'busy: drawing for someone now' : 'busy: answering someone now') : m.loaded ? 'loaded' : '';
              if (m.kind === 'image') return el('li', {}, `${m.name}${bit ? ` (${bit})` : ''}`);
              // One line: the name, its writing speed here ("-" until measured), Speed test, and its settings behind
              // Configure settings (Find the fastest setup sets them itself; the picks change them by hand).
              const settings = [
                m.guessers?.length ? guessPick(p, m) : null,
                m.cache && p.can?.includes('cache-set') && p.allow?.tune ? cachePick(p, m) : null,
                p.can?.includes('tune') ? el('div', { class: 'guess-pick' }, app.finderButton(`remote:${p.id}:${m.id}`, { name: m.name, pcName: app.pcShown(p.id, p.name), link: true })) : null,
              ].filter(Boolean);
              const key = `${p.id}|${m.id}`;
              return el('li', { class: 'node-model-row' },
                el('span', { class: 'node-model-name', text: `${m.name}${bit ? ` (${bit})` : ''}` }),
                el('span', { class: 'node-model-speed', title: 'How fast it writes for this PC, as last measured', text: m.write > 0 ? `${m.write.toFixed(1)} t/s` : '-' }),
                app.speedLink(`remote:${p.id}:${m.id}`, msg => sayHere($('#node-others-ask'), msg), () => refreshOthers(), 'Speed test'),
                settings.length ? el('details', { class: 'node-model-cfg', open: cfgOpen.has(key), ontoggle: (/** @type {Event} */ e) => { if (/** @type {HTMLDetailsElement} */ (e.target).open) cfgOpen.add(key); else cfgOpen.delete(key); } },
                  el('summary', { text: 'Configure settings' }), ...settings) : null);
            }))))),
          p.models.some(m => m.guessers?.length) && !p.allow?.tune ? el('span', { class: 'hint', text: `To pick a Guessing model from here, "${app.pcShown(p.id, p.name)}" ticks "Allow host to test and change model run settings" there first (This PC, Sharing and cluster permissions).` }) : null,
          el('div', { class: 'team-actions' }, el('button', { class: 'btn', type: 'button', text: 'Hire staff on it', 'data-key': `hire:${p.id}`, title: `Opens Hire staff with ${app.pcShown(p.id, p.name)} picked: then choose one of its models`, onclick: () => app.openHire?.({ pc: p.id }) })))
        : el('span', { class: 'hint', text: 'Lets this PC use: no models yet, as that PC has none. Send one there from Models.' })) : null,
      // How fast its loaded model answers for this PC (its answers here are timed; Test speed runs the example prompt there).
      p.ok && p.model && !away && !p.backupsOnly ? el('span', { class: 'hint' }, p.speed?.expect ? `Speed: ${app.speedWords(p.speed.expect)} (${p.speed.basis === 'answers' ? `the average of ${p.speed.average.n} answer${p.speed.average.n === 1 ? "" : "s"}` : 'tested'}) · ` : 'Speed: not measured yet · ', app.speedLink(`remote:${p.id}`, msg => sayHere($('#node-others-ask'), msg), refreshOthers)) : null,
      // Lets go of the models it loaded for linked PCs now (not after its idle minutes), so another can load there. It never
      // cuts one answering or drawing, nor one its own owner loaded; it needs the owner's tick, and says why not in its words.
      // Offered by the same rule as in that PC's window (pcs.js freeOffered).
      el('div', { class: 'team-actions' }, back, findAgain, app.freeOffered?.({ answers: p.ok, away, backupsOnly: p.backupsOnly, can: p.can ?? [], loaded: p.model || p.image?.model || p.models?.some(m => m.loaded || m.busy) }) ? el('button', { class: 'btn', type: 'button', text: 'Free its memory', 'data-key': `free:${p.id}`, title: `Lets "${app.pcShown(p.id, p.name)}" unload the models it loaded for linked PCs, now, so another model can load there. One answering or drawing is left to finish.`, onclick: async e => {
        const box = $('#node-others-ask');
        e.target.disabled = true;
        try {
          sayHere(box, (await api('/api/network/free', { pc: p.id })).said);
        } catch (err) {
          sayHere(box, err.message);
        }
        e.target.disabled = false;
        refreshOthers();
      } }) : null, el('button', { class: 'link', type: 'button', text: 'Remove', onclick: () => removePc(p, $('#node-others-ask')) })));
  };
  homeUi.pcCard = pcCard;
  const stateOf = p => (p.ok && !p.away ? (p.model ? 'on' : 'asleep') : 'off');
  const wordOf = p => (quietWords(p, homeUi.quiet) || (!p.ok ? (p.seenAt ? `Off, last seen ${new Date(p.seenAt).toLocaleDateString([], { day: 'numeric', month: 'short' })}` : 'Off') : p.away ? 'Logged off' : p.backupsOnly ? 'On: backups' : p.model ? 'On' : p.loadWord ? 'Loading' : 'Asleep'));
  const tiny = p => {
    const ram = p.memory?.ram?.bar ? NODE_GB(p.memory.ram.bar.segments.reduce((n, x) => n + x.bytes, 0)) : null;
    const gpu = p.memory?.gpu?.name ? p.memory.gpu.name.replace(/^NVIDIA\s+(GeForce\s+)?/i, '') : null;
    return [ram, gpu].filter(Boolean).join(' · ');
  };
  const find = $('#pc-find');
  find.hidden = boxes.length < 6;
  const q = find.hidden ? '' : $('#node-pc-find').value.trim().toLowerCase();
  const want = find.hidden ? '' : $('#node-pc-status').value;
  // A search finds a box by its other system's name too (folded into it, so it has no tile of its own).
  const words = p => [p, ...pcs.filter(t => twinIdOf(t, pcs) === p.id)].map(x => `${app.pcShown(x.id, x.name)} ${x.name} ${x.url}`).join(' ').toLowerCase();
  const shown = boxes.filter(p => (!q || words(p).includes(q)) && (!want || stateOf(p) === want));
  keepFocus($('#node-others'), pcs.length ? (shown.length ? shown.map(p => el('button', { class: 'pc-tile', type: 'button', 'data-key': `tile:${p.id}`, title: `Open ${app.pcShown(p.id, p.name)}: memory, models, Hire staff, Remove`, onclick: () => openPcDetail(p.id) },
    el('span', { class: 'sdot', 'data-state': stateOf(p), 'aria-hidden': 'true' }),
    el('span', { class: 'pc-tile-name' }, el('strong', { text: app.pcShown(p.id, p.name) }), ' ', el('span', { class: 'hint', text: p.url.replace(/^https?:\/\//, '') })),
    el('span', { class: 'hint pc-tile-state', text: wordOf(p) }),
    tiny(p) ? el('span', { class: 'hint pc-tile-tiny', text: tiny(p) }) : null)) : [el('p', { class: 'hint', text: 'No linked PC matches.' })]) : [el('p', { class: 'hint', text: 'No other PCs linked yet.' })]);
  // An open card is drawn again from the newest answer (and closed when its PC is gone).
  const open = homeUi.pcOpen && pcs.find(p => p.id === homeUi.pcOpen);
  if (homeUi.pcOpen && !open) closePcDetail();
  else if (open) {
    $('#pc-detail-title').textContent = app.pcShown(open.id, open.name);
    // Its other system (off while this one runs) under it, with its own Remove: an old link of this PC can go from here.
    const twins = pcs.filter(p => p.id !== open.id && twinIdOf(p, pcs) === open.id);
    keepFocus($('#pc-detail-body'), [pcCard(open), ...twins.flatMap(t => [el('h4', { class: 'pc-twin-head', text: `Its other system: "${t.name}", off while this one runs` }), pcCard(t)])]);
  }
}
function openPcDetail(id) {
  homeUi.pcOpen = id;
  $('#pc-detail').hidden = false;
  drawOthers(homeUi.others ?? []);
  $('#pc-detail').scrollIntoView({ block: 'nearest' });
}
function closePcDetail() {
  homeUi.pcOpen = null;
  $('#pc-detail').hidden = true;
  $('#pc-detail-body').replaceChildren();
}
$('#pc-detail-close').addEventListener('click', closePcDetail);
$('#node-pc-find').addEventListener('input', () => drawOthers(homeUi.others ?? []));
$('#node-pc-status').addEventListener('change', () => drawOthers(homeUi.others ?? []));

/**
 * A linked PC's chat model: its Guessing model (a smaller model of the same family on that PC guesses the next few
 * words, the model checks them; the answer is its own). Picked here, kept in that PC's own settings; that PC says why
 * not when its owner has not ticked it.
 */
function guessPick(p, m) {
  const name = id => p.models.find(x => x.id === id)?.name ?? id;
  const sel = el('select', { 'data-key': `guess:${p.id}:${m.id}`, 'aria-label': `Guessing model for ${m.name} on ${app.pcShown(p.id, p.name)}`, title: "A smaller model of the same family on that PC guesses the next few words and this model checks them: the answer is this model's own, only the speed changes. It takes memory of its own there." },
    el('option', { value: '', text: 'None', selected: !m.draft }),
    ...m.guessers.map(id => el('option', { value: id, text: name(id), selected: id === m.draft })));
  sel.addEventListener('change', async () => {
    const box = $('#node-others-ask');
    sel.disabled = true;
    try {
      sayHere(box, (await api('/api/network/run-set', { pc: p.id, model: m.id, draft: sel.value })).said);
    } catch (err) {
      sel.value = m.guessers.includes(m.draft) ? m.draft : '';
      sayHere(box, err.message);
    }
    sel.disabled = false;
    refreshOthers();
  });
  return el('label', { class: 'guess-pick' }, 'Guessing model', sel);
}

/**
 * A linked PC's chat model: how it keeps its context there, the cache type and RAM or the card (kept in that PC's own
 * settings, behind its owner's tick). A long context on a small card can push the model's weights off the card: the
 * cache in RAM, or a smaller one, gives them back.
 */
function cachePick(p, m) {
  const box = $('#node-others-ask');
  const send = async (body, undo) => {
    sel.disabled = ram.disabled = true;
    try {
      sayHere(box, (await api('/api/network/run-set', { pc: p.id, model: m.id, ...body })).said);
    } catch (err) {
      undo();
      sayHere(box, err.message);
    }
    sel.disabled = ram.disabled = false;
    refreshOthers();
  };
  const sel = el('select', { 'data-key': `cache:${p.id}:${m.id}`, 'aria-label': `Memory for the context of ${m.name} on ${app.pcShown(p.id, p.name)}` },
    ...[['f16', 'Full size (f16)'], ['q8_0', 'Half (q8_0, almost no loss)'], ['q4_0', 'Quarter (q4_0, some loss)']].map(([v, t]) => el('option', { value: v, text: t, selected: v === m.cache })));
  sel.addEventListener('change', () => send({ cache: sel.value }, () => (sel.value = m.cache)));
  const ram = el('input', { type: 'checkbox', 'data-key': `kvram:${p.id}:${m.id}`, checked: m.kvRam === true });
  ram.addEventListener('change', () => send({ kvRam: ram.checked }, () => (ram.checked = m.kvRam === true)));
  return el('div', { class: 'guess-pick' },
    el('label', {}, 'Memory for the context', sel),
    el('label', { class: 'check', title: 'The context cache is kept in RAM there, not on its graphics card, so the card keeps its room for the model. Reading a long prompt can be slower.' }, ram, ' Keep the context in RAM'));
}

async function refreshNodes() {
  // One answer draws both pages: This PC (this PC as a node, its ticks) and Network (direct links, guest passes).
  if (homeUi.view !== 'nodes' && homeUi.view !== 'thispc') return;
  try {
    drawNodes(await api('/api/nodes'));
  } catch {
    // The top bar says when the server is not answering.
  }
}
async function refreshOthers() {
  if (homeUi.view !== 'nodes' && homeUi.view !== 'cluster') return;
  try {
    const [got, moving, quiet] = await Promise.all([api('/api/nodes/others'), api('/api/network/transfers').catch(() => null), api('/api/remotes', { action: 'quiet' }).catch(() => null)]);
    homeUi.cluster = got.cluster ?? homeUi.cluster;
    // The linked PCs silent for a week or more (src/jobrun/linking.ts quietNow): each card says since when, beside Remove.
    homeUi.quiet = new Map((quiet?.quiet ?? []).map(q => [q.id, q.since]));
    homeUi.transfers = moving?.transfers ?? [];
    drawOthers(got.pcs);
  } catch {
    // A read that failed (this PC stalled for a moment) keeps the list it had: an empty one said "No other PCs linked yet".
    drawOthers(homeUi.others ?? []);
  }
}

function openNodes() {
  setView('nodes');
  homeUi.drawn.models = homeUi.drawn.team = homeUi.drawn.paired = homeUi.drawn.passes = homeUi.drawn.passModels = homeUi.drawn.passSync = homeUi.drawn.passAsks = null;
  refreshNodes();
  refreshOthers();
}
/** Guest passes: a page of their own (Settings, and the Guest passes card on Network). */
function openGuests() {
  setView('guests');
  homeUi.drawn.passes = homeUi.drawn.passModels = homeUi.drawn.passSync = homeUi.drawn.passAsks = null;
  return refreshNodes();
}
app.openGuests = openGuests;
for (const b of document.querySelectorAll('[data-guests-open]')) b.addEventListener('click', () => openGuests());
/** This PC: the models on it, the same list as in this PC's window (under Settings). */
function openThisPc() {
  setView('thispc');
  homeUi.drawn.models = homeUi.drawn.team = homeUi.drawn.paired = homeUi.drawn.hostPins = null;
  const done = refreshNodes();
  app.pcModelsInto?.($('#node-models'), $('#node-models-ask'), $('#thispc-roles'));
  return done;
}
app.openThisPc = openThisPc;
/** This PC opened at a part (THISPC_PARTS): the role choice at the top, or the sharing and cluster permissions. */
async function thisPcAt(name) {
  await openThisPc();
  const at = $(THISPC_PARTS[name] ?? '#role-switch');
  at.scrollIntoView({ block: 'start' });
  /** @type {HTMLElement} */ (at.matches('input') ? at : at.querySelector('[role="radio"][tabindex="0"], input:not([hidden])') ?? at).focus?.({ preventScroll: true });
}
/**
 * Sharing and cluster permissions, opened from My PC's Permissions row and Manage PC and updates: the one set of ticks (on
 * This PC, one set of elements, one handler), opened at their place.
 */
// Its own name: mute.js loads later and gives app.openPermissions to the Permissions page (what a chat's model may do),
// so under that name these three buttons opened that page, not the ticks.
app.openSharePermissions = async () => {
  // Drawn from the server's answer first, so the ticks are found where they are now (not where the last draw left them).
  await openThisPc();
  const off = !!$('#node-allow').closest('[hidden]');
  // The ticks show only while this PC is a node: said under the role choice, which shows them.
  const why = $('#node-allow-why');
  why.hidden = !off;
  why.textContent = off ? 'The sharing and cluster permissions show once this PC is a node: pick Node above to set them.' : '';
  const at = off ? $('#role-switch') : $('#node-allow');
  at.scrollIntoView({ block: 'start' });
  /** @type {HTMLElement} */ (at.querySelector('[role="radio"][tabindex="0"], input') ?? at).focus({ preventScroll: true });
};
for (const b of document.querySelectorAll('[data-perms-open]')) b.addEventListener('click', () => app.openSharePermissions());
