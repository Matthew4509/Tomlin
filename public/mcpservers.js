// @ts-check
// Settings, MCP servers (future work AB2, phase 2): programs on this PC that offer tools to a chat's model, such as
// Blender's add-on server. Each server is a row: its program, arguments (one per line), environment lines and working
// folder, On or Off, Test (starts it, lists its tools, stops it) and a tick per tool. A value whose name looks like a
// key is never shown again once saved. Adding, changing or removing a server asks for the app lock PIN when TOMLIN has
// one. The server does the work (src/server/mcp.ts). Uses app.js's helpers (el, api, $, app.set*) and mute.js's
// showSettingsPage.

const mcpUi = { view: /** @type {any} */ (null), linked: /** @type {any} */ (null), said: '', open: /** @type {Record<string, boolean>} */ ({}), busy: /** @type {Record<string, boolean>} */ ({}),
  /** The Add a server form while it is being filled in: kept over a redraw (the linked PCs answering, a Test), so typing or a Fill in is not wiped. */
  addBox: /** @type {HTMLElement | null} */ (null),
  /** Whether the New server row was left open (null: as the page starts it). */
  addOpen: /** @type {boolean | null} */ (null),
  /** Each server's Change form while it is open, by id, kept over a redraw as the Add form is. */
  edits: /** @type {Record<string, HTMLElement>} */ ({}) };

const mcpWhen = at => (at ? new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');
/**
 * A server on a linked PC, as "Blender on Z820": its PC as every page names it (app.pcLabel) by the id the server sends
 * (/api/mcp/linked `pc`), else the name the server sent. Never app.pcLabel(undefined), which is this PC's name (UI walk round 2, P1-A),
 * nor app.pcLabel of a PC Home has not read yet, which is "A linked PC".
 */
const farServerName = s => `${s.name} on ${s.pc && app.pcLabel && typeof homeUi === 'object' && (homeUi.pcs ?? []).some(x => x.id === s.pc) ? app.pcLabel(s.pc) : s.pcName}`;

/**
 * A call that may need the app lock PIN: asked once, then sent again with it.
 * @param {Record<string, unknown>} body
 * @param {string} button
 * @returns {Promise<any>}
 */
async function mcpDo(body, button) {
  /** @type {string | null | undefined} */
  let appPin;
  for (;;) {
    try {
      return await api('/api/mcp', appPin === undefined ? body : { ...body, appPin });
    } catch (e) {
      if (!e.data?.needPin) throw e;
      appPin = await askAppPin(appPin === undefined ? '' : e.message, undefined, { about: 'Adding, changing or removing an MCP server needs the PIN (or password) that opens TOMLIN: it decides what program starts on this PC.', button });
      if (appPin === null) return null;
    }
  }
}

/** What a server's row says about it, in one line. */
function mcpAbout(s) {
  const prog = [s.command, ...s.args].join(' ');
  const shown = s.tools.filter(t => t.shown).length;
  const tools = s.tools.length ? `${shown} of ${s.tools.length} tools offered` : 'not tested yet';
  const last = s.tested ? (s.tested.ok ? `tested ${mcpWhen(s.tested.at)}, it worked` : `tested ${mcpWhen(s.tested.at)}, it failed`) : '';
  return [prog.length > 70 ? `${prog.slice(0, 67)}...` : prog, tools, last, s.on ? '' : 'Off'].filter(Boolean).join(' · ');
}

/** One environment line in the form: a name and its value (a kept key shows only that it is kept). */
function mcpEnvRow(list, line) {
  const name = el('input', { type: 'text', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Environment line name', placeholder: 'NAME', size: 28, value: line.name ?? '', title: line.name ?? '' });
  const value = el('input', { type: 'text', spellcheck: 'false', autocomplete: 'off', 'aria-label': 'Environment line value', size: 28, value: line.secret ? '' : line.value ?? '', placeholder: line.secret && line.hasValue ? 'Kept: type a new value to change it' : 'value' });
  const row = /** @type {HTMLDivElement & { line?: () => any }} */ (el('div', { class: 'set-line' }, name, value, app.setButton('Remove', () => row.remove())));
  row.line = () => {
    const n = name.value.trim();
    if (!n) return null;
    // A kept key left blank stays as it is (the page never had it to send back).
    if (line.secret && line.hasValue && value.value === '' && n === line.name) return { name: n, keep: true };
    // Renamed with the box left blank: the kept value is only on the server, under the old name, so it is asked to move
    // it (src/mcp/servers.ts cleanServer refuses a name that does not look like a key, where it would show in clear).
    if (line.secret && line.hasValue && value.value === '') return { name: n, keep: true, was: line.name };
    return { name: n, value: value.value };
  };
  list.append(row);
  return row;
}

/** The form for a server: `s` is the saved one, or null for a new one (`fill` sets its first values). */
function mcpForm(s, fill = null) {
  const start = s ?? fill ?? { name: '', command: '', args: [], env: [], cwd: '' };
  const said = el('span', { class: 'set-note', role: 'status' });
  const name = el('input', { type: 'text', 'aria-label': 'Server name', maxlength: 40, size: 24, value: start.name, placeholder: 'Blender' });
  const command = el('input', { type: 'text', spellcheck: 'false', 'aria-label': 'Program', size: 40, value: start.command, placeholder: 'uvx, or the full path of a .exe' });
  const args = el('textarea', { rows: 3, spellcheck: 'false', 'aria-label': 'Arguments, one per line', cols: 40 });
  args.value = start.args.join('\n');
  const cwd = el('input', { type: 'text', spellcheck: 'false', 'aria-label': 'Working folder', size: 40, value: start.cwd, placeholder: 'Left empty: TOMLIN\'s own folder' });
  const envList = el('div', { class: 'mcp-env' });
  for (const line of start.env) mcpEnvRow(envList, line);
  const lines = () => [...envList.children].map(r => /** @type {any} */ (r).line?.()).filter(Boolean);
  const save = async () => {
    said.textContent = 'Saving...';
    try {
      const server = { name: name.value, command: command.value, args: args.value, env: lines(), cwd: cwd.value, ...(s ? {} : { on: true }) };
      const v = await mcpDo({ action: 'save', ...(s ? { id: s.id } : {}), server }, s ? 'Save' : 'Add');
      if (!v) { said.textContent = 'Not saved.'; return; }
      mcpUi.view = v;
      if (!s) {
        const made = v.servers.find(x => x.name.toLowerCase() === name.value.trim().toLowerCase());
        if (made) mcpUi.open[made.id] = true;
        mcpUi.said = `${name.value.trim()} was added. Press Test to see its tools.`;
        mcpUi.addBox = null;
      } else {
        mcpUi.said = `${s.name} was saved.`;
        delete mcpUi.edits[s.id];
      }
      mcpDraw();
    } catch (error) {
      said.textContent = `Not saved: ${error.message}`;
    }
  };
  const field = (label, input, note = '') => el('label', { class: 'mcp-field' }, el('b', { text: label }), input, note ? el('span', { class: 'set-note', text: note }) : null);
  return el('div', { class: 'mcp-form' },
    field('Name', name),
    field('Program', command, 'Started with no shell. A batch file (.cmd, .bat) cannot be used, except npx and npm.'),
    field('Arguments', args, 'One per line, as they are: no quotes needed.'),
    el('div', { class: 'mcp-field' }, el('b', { text: 'Environment lines' }), envList,
      el('div', { class: 'set-line' }, app.setButton('Add a line', () => mcpEnvRow(envList, { name: '', value: '' }).querySelector('input')?.focus())),
      el('span', { class: 'set-note', text: 'For this server only. TOMLIN\'s own keys are never passed on. A value whose name has KEY, TOKEN, SECRET or PASSWORD in it is not shown again after it is saved, and it never leaves this PC.' })),
    field('Working folder', cwd),
    el('div', { class: 'set-line' }, app.setButton(s ? 'Save' : 'Add server', save, { main: true }), said));
}

/** The tools a Test found, each with its tick and the server's own hints. */
function mcpTools(s) {
  if (!s.tools.length) return el('p', { class: 'set-note', text: s.tested?.ok ? 'It has no tools.' : 'Press Test to see its tools.' });
  const list = el('ul', { class: 'mcp-tools' });
  for (const t of s.tools) {
    const hints = [t.readOnly ? 'only looks' : '', t.code ? 'runs code: asked on a card every time' : t.changes ? (t.noCard ? 'can change things: runs without a card when MCP tools is Allowed' : 'can change things: asked on a card every time') : '', t.destructive ? 'can remove things (the server says)' : '', t.openWorld ? 'reaches outside this PC' : '', !t.shown && t.offWhy ? `started unticked: ${t.offWhy}` : ''].filter(Boolean).join(', ');
    // A tool that changes things but runs no code may be let run without a card at Allowed: the PIN, as it is not seen.
    const free = t.changes && !t.code ? el('input', { type: 'checkbox', checked: t.noCard, 'data-key': `mcp-nocard|${s.id}|${t.name}`, 'aria-label': `Let ${t.name} run without a card` }) : null;
    free?.addEventListener('change', async () => {
      try {
        const v = await mcpDo({ action: 'nocard', id: s.id, tool: t.name, on: free.checked }, 'Allow');
        if (!v) { free.checked = !free.checked; return; }
        mcpUi.view = v;
        mcpUi.open[s.id] = true;
        mcpDraw();
      } catch (error) {
        free.checked = !free.checked;
        mcpUi.said = `Not changed: ${error.message}`;
        mcpDraw();
      }
    });
    const box = el('input', { type: 'checkbox', checked: t.shown, 'data-key': `mcp-tool|${s.id}|${t.name}`, 'aria-label': `Offer ${t.name}` });
    box.addEventListener('change', async () => {
      try {
        mcpUi.view = await api('/api/mcp', { action: 'tool', id: s.id, tool: t.name, shown: box.checked });
        mcpUi.open[s.id] = true;
        mcpDraw();
      } catch (error) {
        box.checked = !box.checked;
        mcpUi.said = `Not changed: ${error.message}`;
        mcpDraw();
      }
    });
    list.append(el('li', {}, el('label', { class: 'check' }, box, el('b', { text: t.name }), t.title && t.title !== t.name ? ` (${t.title})` : ''),
      t.description ? el('span', { class: 'set-note', text: t.description.length > 300 ? `${t.description.slice(0, 297)}...` : t.description }) : null,
      hints ? el('span', { class: 'set-note', text: hints }) : null,
      free ? el('label', { class: 'check' }, free, ' Runs without a card when MCP tools is Allowed') : null));
  }
  return el('div', {}, el('p', { class: 'set-note', text: 'Ticked tools are offered to a chat\'s model. Small models do better with fewer: untick what a chat will not need. Tools that reach outside this PC start unticked.' }), list);
}

/** What the last Test said. */
function mcpTested(s) {
  const t = s.tested;
  if (!t) return null;
  if (t.ok) return el('p', { class: 'set-note', text: `Last test ${mcpWhen(t.at)}: it worked in ${t.seconds} s (${t.server || 'no name given'}${t.version ? ` ${t.version}` : ''}, MCP ${t.protocol}).` });
  return el('div', {}, el('p', { class: 'set-note', text: `Last test ${mcpWhen(t.at)} failed:` }), el('pre', { class: 'mcp-fault', text: t.error ?? '' }));
}

/** One server's row: On/Off on the right; folded under it its form, Test, Remove and its tools. */
function mcpRow(s) {
  const test = app.setButton(mcpUi.busy[s.id] ? 'Testing...' : 'Test', async () => {
    mcpUi.busy[s.id] = true;
    mcpUi.open[s.id] = true;
    mcpDraw();
    try {
      mcpUi.view = await api('/api/mcp', { action: 'test', id: s.id });
      const t = mcpUi.view.servers.find(x => x.id === s.id)?.tested;
      mcpUi.said = t?.ok ? `${s.name} worked.` : `${s.name} did not start: see its row.`;
    } catch (error) {
      mcpUi.said = `Not tested: ${error.message}`;
    }
    delete mcpUi.busy[s.id];
    mcpDraw();
  });
  test.disabled = !!mcpUi.busy[s.id];
  test.dataset.key = `mcp-test|${s.id}`;
  const remove = app.setButton('Remove server', async () => {
    if (!confirm(`Remove ${s.name}? Its program stays on this PC; only TOMLIN's setup for it goes.`)) return;
    try {
      const v = await mcpDo({ action: 'remove', id: s.id }, 'Remove');
      if (!v) return;
      mcpUi.view = v;
      mcpUi.said = `${s.name} was removed.`;
      mcpDraw();
    } catch (error) {
      mcpUi.said = `Not removed: ${error.message}`;
      mcpDraw();
    }
  }, { danger: true });
  remove.dataset.key = `mcp-remove|${s.id}`;
  const sw = app.setSwitch(s.on, `${s.name} on`, async on => {
    try {
      mcpUi.view = await api('/api/mcp', { action: 'on', id: s.id, on });
      mcpDraw();
    } catch (error) {
      sw.box.checked = !on;
      mcpUi.said = `Not changed: ${error.message}`;
      mcpDraw();
    }
  });
  // Offered to linked PCs: their chats may start this program here (the PIN to turn it on, as for adding a server).
  const offer = app.setSwitch(s.linked, `Offer ${s.name} to linked PCs`, async on => {
    try {
      const v = await mcpDo({ action: 'linked', id: s.id, on }, 'Offer');
      if (!v) { offer.box.checked = !on; return; }
      mcpUi.view = v;
      mcpUi.said = on ? `${s.name} is offered to your linked PCs: their staff can be given it in Edit staff.` : `${s.name} is no longer offered to linked PCs.`;
      mcpUi.open[s.id] = true;
      mcpDraw();
    } catch (error) {
      offer.box.checked = !on;
      mcpUi.said = `Not changed: ${error.message}`;
      mcpDraw();
    }
  });
  sw.box.dataset.key = `mcp-on|${s.id}`;
  offer.box.dataset.key = `mcp-offer|${s.id}`;
  const row = app.setRow({ icon: 'run', name: s.name, about: mcpAbout(s), side: sw, open: !!mcpUi.open[s.id], inside: [
    el('div', { class: 'set-line' }, test, remove),
    el('label', { class: 'tone-line' }, el('span', { text: 'Offer to linked PCs' }), offer),
    el('p', { class: 'set-note', text: 'Their chats can then use its ticked tools, run on this PC. Every call that can change things or runs code is asked on a card on the PC that asks; each call is noted in this PC\'s log.' }),
    mcpTested(s),
    mcpTools(s),
    mcpEdit(s),
  ] });
  row.addEventListener('toggle', () => { mcpUi.open[s.id] = /** @type {HTMLDetailsElement} */ (row).open; });
  return row;
}

/** A server's Change form, folded: the same form (and what was typed in it) after a redraw while it is open. */
function mcpEdit(s) {
  const kept = mcpUi.edits[s.id];
  const box = kept ?? el('details', { class: 'hint' }, el('summary', { text: 'Change its program, arguments or environment' }), mcpForm(s));
  if (!kept) box.addEventListener('toggle', () => {
    if (/** @type {HTMLDetailsElement} */ (box).open) mcpUi.edits[s.id] = box;
    else delete mcpUi.edits[s.id];
  });
  return box;
}

/** Draws the page from what the server said last. */
function mcpDraw() {
  const box = $('#mcp-page');
  if (!box) return;
  const v = mcpUi.view;
  if (!v) { box.replaceChildren(el('p', { class: 'set-note', text: mcpUi.said || 'Loading...' })); return; }
  // Typing in a kept form when the page redraws: the keyboard stays in that box.
  const typing = /** @type {HTMLElement | null} */ (document.activeElement);
  const keptForms = [mcpUi.addBox, ...Object.values(mcpUi.edits)].filter(Boolean);
  const refocus = typing && keptForms.some(f => f?.contains(typing)) ? typing : null;
  // A switch, Test or a tool's tick pressed: the keyboard goes to its new copy (by its data-key).
  const pressed = !refocus && typing && box.contains(typing) ? typing.dataset?.key ?? '' : '';
  const rows = v.servers.map(mcpRow);
  const blender = { name: 'Blender', command: 'uvx', args: ['mcp-for-blender'], env: [{ name: 'BLENDER_MCP_SAFE_MODE', value: '1' }, { name: 'DISABLE_TELEMETRY', value: 'true' }, { name: 'BLENDERMCP_NO_UPDATE_CHECK', value: '1' }], cwd: '' };
  // The form is made again only when it is not being filled in (none yet, or a server was just added from it).
  if (!mcpUi.addBox) {
    mcpUi.addBox = el('div', {});
    mcpUi.addBox.replaceChildren(mcpForm(null, null));
  }
  const addBox = mcpUi.addBox;
  /** @type {HTMLElement | null} */
  let addRow = null;
  const showAdd = fill => addBox.replaceChildren(mcpForm(null, fill));
  const far = mcpUi.linked;
  const farErrors = f => f.pcs.filter(p => p.error && !app.pcIsTwin?.(p.id));
  const farRows = !far ? [el('p', { class: 'set-note', text: 'Asking your linked PCs...' })]
    : [...far.servers.map(s => app.setRow({ icon: 'run', name: farServerName(s), about: `${s.tools.length} tools offered. Give it to a staff member in Edit staff` })),
      // Each PC as every page names it (app.pcLabel); the off system of a box whose other system answers is that PC, not a row (UI walk P1-1).
      ...farErrors(far).map(p => app.setRow({ name: app.pcLabel?.(p.id) ?? p.name, about: `Not read: ${p.error}` })),
      // A PC that answered with none offered is said too: with only the off PCs listed, an on PC was simply missing.
      ...far.pcs.filter(p => !p.error && !p.count && !app.pcIsTwin?.(p.id)).map(p => app.setRow({ name: app.pcLabel?.(p.id) ?? p.name, about: 'None offered' }))];
  box.replaceChildren(
    app.setPart('Servers', rows.length ? app.setCard(...rows) : el('p', { class: 'set-note', text: 'None yet.' })),
    app.setPart('On linked PCs', far && (far.servers.length || farErrors(far).length) ? app.setCard(...farRows) : el('p', { class: 'set-note', text: far ? 'None offered. A server is offered from the PC it runs on: its Settings, MCP servers, Offer to linked PCs.' : 'Asking your linked PCs...' })),
    app.setPart('Add a server', app.setCard(addRow = app.setRow({ icon: 'run', name: 'New server', about: v.lockOn ? 'Adding one asks for the PIN that opens TOMLIN' : 'Give its program and arguments, then Test it', open: mcpUi.addOpen ?? !rows.length, inside: [
      el('div', { class: 'set-line' }, app.setButton('Fill in for Blender (mcp-for-blender)', () => showAdd(blender)), el('span', { class: 'set-note', text: 'Needs Blender with the mcp-for-blender add-on running, and uv installed. Safe mode keeps its scripts from files, the network and other programs; the other two lines turn off its usage record and its daily update check.' })),
      addBox,
    ] }))),
    app.setPart('Pictures', el('div', { class: 'set-line' }, app.setButton('Open pictures folder', mcpOpenPictures),
      el('span', { class: 'set-note', text: 'Pictures a tool sent that were not put in a chat\'s folder (Files not allowed there, the message only asked to read, or the answer had read text from outside), one folder a chat. They are kept, also when the chat is deleted: TOMLIN never clears them on its own.' }))),
    el('p', { class: 'set-said', role: 'status', text: mcpUi.said }));
  addRow?.addEventListener('toggle', () => { mcpUi.addOpen = /** @type {HTMLDetailsElement} */ (addRow).open; });
  if (refocus?.isConnected) refocus.focus();
  else if (pressed) /** @type {HTMLElement | null} */ (box.querySelector(`[data-key="${CSS.escape(pressed)}"]`))?.focus();
}

/** TOMLIN's own folder for the pictures MCP tools sent, in File Explorer. */
async function mcpOpenPictures() {
  try {
    await api('/api/mcp', { action: 'pictures' });
    mcpUi.said = '';
  } catch (error) {
    mcpUi.said = error.message;
  }
  mcpDraw();
}

async function mcpLoad() {
  try {
    mcpUi.view = await api('/api/mcp');
  } catch (error) {
    mcpUi.view = null;
    mcpUi.said = `Could not read the MCP servers: ${error.message}`;
  }
  mcpDraw();
  // The linked PCs are asked after: a slow one never holds up this PC's own list.
  mcpUi.linked = null;
  mcpUi.linked = await api('/api/mcp/linked').catch(() => ({ servers: [], pcs: [] }));
  mcpDraw();
}

app.openMcp = () => {
  mcpUi.said = '';
  mcpUi.addBox = null;
  mcpUi.addOpen = null;
  mcpUi.edits = {};
  showSettingsPage('mcp', '#settings-mcp');
  mcpDraw();
  void mcpLoad();
};
