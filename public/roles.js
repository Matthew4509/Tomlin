// @ts-check
// Global roles (Settings): a tile for each role that has text (Coder, Writer, Project manager, Agent), showing the
// exact text a model is given for it. Edit changes that role's default for every hire that uses the default; Reset
// puts back the text built into TOMLIN. The server keeps it (src/roles.ts, data/roles.json).
// Also the role lines of Hire staff and Edit staff (app.roleChoice): a tick "Include coder default", Preview (the exact
// text sent for the role) and Customise (the hire's own text: after the default, or in its place with the tick off).
// Uses app.js's helpers (el, api, $), team.js's roleIcon and mute.js's showSettingsPage.
// Strict, as the other page scripts: the functions in the block below stay in it (in a plain script they became
// globals, and its tile replaced the gallery's, so no picture showed).
'use strict';
{
  /** What the page shows: the server's list, the role being edited, the one asked about Reset, and what was said. */
  const ui = { view: /** @type {any} */ (null), editing: '', resetting: '', said: '', fault: '', busy: false };

  /** A line with only dashes stands between two example lines in the Examples box. */
  const EXAMPLES_GAP = '\n---\n';
  const examplesText = list => (list ?? []).join(EXAMPLES_GAP);
  const examplesOf = text => String(text).split(/^[ \t]*-{3,}[ \t]*$/m).map(x => x.trim()).filter(Boolean);

  /** The exact text a model is given, as it is: a box that keeps its line breaks. */
  const sentBox = text => el('pre', { class: 'roles-sent', tabindex: '0', text: text || 'Nothing is sent for this role.' });

  /** The text a model is given, and under a fold the text given in its place when the model saves files itself. */
  const sentView = p => /** @type {HTMLElement[]} */ ([
    sentBox(p.text),
    p.filesText ? el('details', { class: 'roles-files' },
      el('summary', { text: 'When their model can save files itself' }),
      el('p', { class: 'set-about', text: 'A model that saves files with its own tool is given this in place of the text above.' }),
      sentBox(p.filesText)) : null,
  ].filter(Boolean));

  async function load() {
    try {
      ui.view = await api('/api/roles');
      ui.fault = '';
    } catch (e) {
      ui.fault = `The roles could not be read: ${e.message}`;
    }
    draw();
  }

  async function send(body, said) {
    if (ui.busy) return;
    ui.busy = true;
    ui.fault = '';
    try {
      ui.view = await api('/api/roles', body);
      ui.said = said;
      // A Reset of another role leaves the form open on this one (its typing kept by draw).
      if (body.id === ui.editing) ui.editing = '';
      ui.resetting = '';
    } catch (e) {
      ui.fault = e.message;
    }
    ui.busy = false;
    draw();
  }

  const area = (id, label, value, rows, about) => el('label', { class: 'field' }, el('span', { text: label }),
    el('textarea', { id, rows, maxlength: ui.view.max, text: value }), about ? el('span', { class: 'set-about', text: about }) : null);

  /** The boxes of one role being edited: instructions and example lines, and for a role that has them the files texts. */
  function editForm(r) {
    const val = id => /** @type {HTMLTextAreaElement} */ (document.getElementById(id)).value;
    const files = r.text.filesPrompt !== undefined;
    const gap = `Lines that show how the role sounds: small models copy them. Put a line of three dashes (---) between two examples. Up to ${ui.view.maxExamples}; leave empty for none.`;
    return el('form', { class: 'roles-form', onsubmit: e => {
      e.preventDefault();
      send({ id: r.id, text: { prompt: val(`roles-prompt-${r.id}`), examples: examplesOf(val(`roles-examples-${r.id}`)),
        ...(files ? { filesPrompt: val(`roles-fprompt-${r.id}`), filesExamples: examplesOf(val(`roles-fexamples-${r.id}`)) } : {}) } }, `${r.name}: your text is the default now.`);
    } },
      area(`roles-prompt-${r.id}`, 'Instructions', r.text.prompt, 6, `Sent after "Your job: ${r.name.toLowerCase()}." to every hire that uses the default.`),
      area(`roles-examples-${r.id}`, 'Examples', examplesText(r.text.examples), 5, gap),
      files ? area(`roles-fprompt-${r.id}`, 'Instructions when their model can save files itself', r.text.filesPrompt, 6, 'Sent in place of the instructions above to a model that saves files with its own tool.') : null,
      files ? area(`roles-fexamples-${r.id}`, 'Examples when their model can save files itself', examplesText(r.text.filesExamples), 4, '') : null,
      el('div', { class: 'tile-acts' },
        el('button', { class: 'btn primary', type: 'submit', disabled: ui.busy, text: 'Save' }),
        el('button', { class: 'btn quiet', type: 'button', text: 'Cancel', onclick: () => { ui.editing = ''; ui.fault = ''; draw(); } })));
  }

  // Named roleTile, not tile: a function in a block of a plain page script still becomes a global, and images.js has a
  // tile of its own (the gallery's pictures), which this one replaced.
  function roleTile(r) {
    const editing = ui.editing === r.id;
    const asking = ui.resetting === r.id;
    return el('section', { class: 'set-card storage-tile roles-tile', 'aria-labelledby': `roles-tile-${r.id}` },
      el('h3', { id: `roles-tile-${r.id}` }, el('span', { class: 'role-icon', 'aria-hidden': 'true' }, roleIcon(r.id)), r.name),
      el('p', { class: 'set-about', text: r.hint }),
      el('p', { class: 'set-about', text: r.edited ? 'Your text. Reset puts back TOMLIN\'s own.' : 'Current Text' }),
      ...(editing ? [editForm(r)] : sentView(r.preview)),
      editing ? null : asking
        ? el('div', { class: 'tile-acts', role: 'group', 'aria-label': `Reset ${r.name}` },
          el('span', { class: 'set-about', text: `Put back TOMLIN's own text for ${r.name}? Your text is removed.` }),
          el('button', { class: 'btn', type: 'button', disabled: ui.busy, text: 'Reset', onclick: () => send({ id: r.id, reset: true }, `${r.name}: TOMLIN's own text is back.`) }),
          el('button', { class: 'btn quiet', type: 'button', text: 'Keep my text', onclick: () => { ui.resetting = ''; draw(); } }))
        : el('div', { class: 'tile-acts' },
          el('button', { class: 'btn', type: 'button', text: 'Edit', onclick: async () => {
            // Another role's form open with changes: asked first, as Edit here puts this one in its place.
            if (!(await leaveForm())) return;
            ui.editing = r.id; ui.resetting = ''; ui.said = ''; ui.fault = ''; draw(); document.getElementById(`roles-prompt-${r.id}`)?.focus();
          } }),
          el('button', { class: 'btn quiet', type: 'button', text: 'Reset', disabled: !r.edited, title: r.edited ? '' : 'This is TOMLIN\'s own text already.', onclick: () => { ui.resetting = r.id; ui.said = ''; draw(); } })));
  }

  /** The words in the boxes of the role being edited, by box id (empty when none is open). */
  function typedNow() {
    const out = new Map();
    if (!ui.editing) return out;
    for (const part of ['prompt', 'examples', 'fprompt', 'fexamples']) {
      const id = `roles-${part}-${ui.editing}`;
      const box = /** @type {HTMLTextAreaElement | null} */ (document.getElementById(id));
      if (box) out.set(id, box.value);
    }
    return out;
  }

  /** The role open in the form has words typed that differ from its saved text. */
  function formChanged() {
    const r = ui.view?.roles?.find(x => x.id === ui.editing);
    if (!r) return false;
    const saved = { prompt: r.text.prompt ?? '', examples: examplesText(r.text.examples), fprompt: r.text.filesPrompt ?? '', fexamples: examplesText(r.text.filesExamples) };
    // A box gives its line breaks as \n, whatever the text saved had.
    const same = (a, b) => String(a).replace(/\r\n?/g, '\n') === String(b).replace(/\r\n?/g, '\n');
    return [...typedNow()].some(([id, value]) => !same(value, saved[id.slice('roles-'.length, -(ui.editing.length + 1))]));
  }
  /** True when the open form can go: nothing changed in it, or Leave them pressed. */
  async function leaveForm() {
    if (!formChanged()) return true;
    const r = ui.view.roles.find(x => x.id === ui.editing);
    return askHere(/** @type {HTMLElement} */ (document.getElementById('roles-ask')), `Your changes to ${r.name} are not saved. Leave them?`, 'Leave them', 'Keep editing');
  }

  function draw() {
    const body = $('#roles-body');
    if (!ui.view) return void body.replaceChildren(ui.fault ? el('p', { class: 'fault', text: ui.fault }) : el('p', { class: 'hint', text: 'Reading the roles…' }));
    // A form still open over a redraw (a Save refused, the fault shown) keeps what was typed, not the text saved before.
    const typed = typedNow();
    body.replaceChildren(
      el('p', { class: 'set-lead', text: 'Each tile shows global defaults that can be changed here, additionally you can customise it per staff from their profile page' }),
      ui.fault ? el('p', { class: 'fault', text: ui.fault }) : '',
      el('p', { class: 'set-said', role: 'status', text: ui.said }),
      el('div', { id: 'roles-ask', hidden: true }),
      el('div', { class: `storage-tiles roles-tiles${ui.editing ? ' roles-editing' : ''}` }, ...ui.view.roles.map(roleTile)),
      el('p', { class: 'set-about roles-note', text: 'The Default role is the model by itself: no role text is sent, only today\'s date. Hires who draw or make video are given your words, not a role text.' }));
    for (const [id, value] of typed) {
      const box = /** @type {HTMLTextAreaElement | null} */ (document.getElementById(id));
      if (box) box.value = value;
    }
  }

  app.openRoles = () => {
    ui.editing = '';
    ui.resetting = '';
    ui.said = '';
    ui.fault = '';
    showSettingsPage('roles', '#settings-roles');
    draw();
    void load();
  };

  // ---- Hire staff and Edit staff: the tick, Preview and Customise ----

  /** Which of the two folds are open, by `key` (a hire's id, or 'hire'), so a redraw after a save keeps them open. */
  const openNow = new Map();

  /**
   * The role lines for one hire: "Include <role> default", Preview and Customise. Null for a role with no text.
   * `on` and `text` are what the hire has now. With `save` (Edit staff) a change is saved at once, the own text by its
   * Save button; without it (Hire staff) `change` is told each new choice, and the hire is made with it.
   * @param {{ key: string, role: any, on: boolean, text: string, change?: (next: { roleDefault: boolean, roleText: string }) => void, save?: (next: { roleDefault?: boolean, roleText?: string }) => Promise<unknown> }} o
   */
  app.roleChoice = ({ key, role, on, text, change, save }) => {
    if (!role?.text) return null;
    if (!openNow.has(key)) openNow.set(key, { custom: !!text, preview: false });
    const open = openNow.get(key);
    const word = role.name.toLowerCase();
    const now = { roleDefault: on, roleText: text };
    const tick = el('input', { type: 'checkbox', id: `role-default-${key}`, checked: on });
    const own = el('textarea', { id: `role-own-${key}`, rows: 4, maxlength: 4000, text });
    const shown = el('div', { class: 'role-preview', hidden: true });
    const said = el('span', { class: 'hint', role: 'status', text: open.said ?? '' });
    open.said = '';
    const customBox = el('div', { class: 'role-custom', hidden: !open.custom },
      el('label', { class: 'field' }, el('span', { text: `Your own text for this ${word}` }), own,
        el('span', { class: 'set-about', text: `Sent after the ${word} default. With the tick off, it is sent in place of the default.` })),
      save ? el('div', { class: 'tile-acts' }, el('button', { class: 'btn', type: 'button', text: 'Save', onclick: async () => {
        now.roleText = own.value;
        open.said = 'Saved.';
        await save({ roleText: own.value });
      } }), said) : null);
    const previewBtn = el('button', { class: 'btn quiet', type: 'button', text: 'Preview', 'aria-expanded': String(open.preview), 'aria-controls': `role-preview-${key}` });
    const customBtn = el('button', { class: 'btn quiet', type: 'button', text: 'Customise', 'aria-expanded': String(open.custom) });
    shown.id = `role-preview-${key}`;

    /** Asks the server for the exact text, with what the boxes hold now (saved or not). */
    async function preview() {
      shown.hidden = false;
      try {
        const p = await api('/api/roles/preview', { role: role.id, roleDefault: tick.checked, roleText: own.value });
        const unsaved = !!save && own.value.trim() !== (text ?? '').trim();
        shown.replaceChildren(
          el('p', { class: 'set-about', text: `This is all their model is given for the role${unsaved ? ', once your own text is saved' : ''}. What every hire is given comes with it: who they are, the standing rules and their notebook.` }),
          ...sentView(p));
      } catch (e) {
        shown.replaceChildren(el('p', { class: 'fault', text: `The preview could not be read: ${e.message}` }));
      }
    }
    previewBtn.addEventListener('click', () => {
      open.preview = !open.preview;
      previewBtn.setAttribute('aria-expanded', String(open.preview));
      if (open.preview) void preview();
      else shown.hidden = true;
    });
    customBtn.addEventListener('click', () => {
      open.custom = !open.custom;
      customBox.hidden = !open.custom;
      customBtn.setAttribute('aria-expanded', String(open.custom));
      if (open.custom) own.focus();
    });
    tick.addEventListener('change', () => {
      now.roleDefault = tick.checked;
      if (save) void save({ roleDefault: tick.checked });
      else change?.({ ...now });
      if (open.preview) void preview();
    });
    own.addEventListener('input', () => {
      if (save) return;
      now.roleText = own.value;
      change?.({ ...now });
    });
    // Hire staff: the preview follows the words once they stop being typed.
    own.addEventListener('change', () => { if (open.preview) void preview(); });
    if (open.preview) void preview();
    return el('div', { class: 'role-choice' },
      el('div', { class: 'role-choice-line' },
        el('label', { class: 'check' }, tick, el('span', { text: `Include ${word} default` })),
        previewBtn, customBtn),
      customBox, shown);
  };
  /** Forgets which folds were open for `key` (Hire staff, opened anew). */
  app.roleChoiceShut = key => void openNow.delete(key);
}
