// @ts-check
// Where a hire's model lives on a Bootable USB stick (src/stickmodel.ts): three choices, on the hire's page (team.js)
// and in the stick's own window (pcs.js, More). A plain script for the page, which Node can import too: its names are
// put on globalThis at the end.
'use strict';

/** The three choices, in the same words as src/stickmodel.ts STICK_WORDS. */
const STICK_WORDS = {
  drive: 'Save model to USB drive',
  demand: 'Stream on demand when you start a chat',
  ram: 'Stream model, load to ram when pc is on',
};
const STICK_HELP = 'This PC is a USB stick: where this hire\'s model lives there.';

/**
 * @typedef {{ pc: string; pcName: string; model: string; choice: string; held: string; driveWhy: string; ram: string }} StickView
 */

/**
 * The choices for one hire whose model is on a stick (`hire.stick`, from /api/staff), as radio buttons. `save` is given
 * the choice picked. `list`: for the stick's window, where each hire is named with their model and the help line is
 * said once above. Null for a hire with no stick choice (their model is on another PC).
 * @param {{ id: string; name: string; stick?: StickView | null }} hire
 * @param {(choice: string) => unknown} save
 * @param {{ el: typeof el }} [page]
 * @param {boolean} [list]
 */
function stickChoices(hire, save, page, list = false) {
  const s = hire.stick;
  if (!s) return null;
  const ui = page ?? { el };
  const first = hire.name.split(/\s+/)[0];
  const model = s.model.replace(/\.gguf$/i, '');
  const now = s.held === 'drive' ? `on its drive now` : s.held === 'memory' ? 'in its RAM now' : 'not on it now';
  const rows = Object.entries(STICK_WORDS).map(([id, words]) => {
    const why = id === 'drive' && s.driveWhy && s.choice !== 'drive' ? s.driveWhy : '';
    const radio = ui.el('input', { type: 'radio', name: `stick-${hire.id}`, value: id, checked: s.choice === id, disabled: !!why, 'aria-label': `${first}: ${words}`, onchange: () => save(id) });
    return ui.el('label', { class: 'check stick-choice' }, radio, ui.el('span', { text: ` ${words}` }),
      why || (id === 'drive' && s.driveWhy) ? ui.el('span', { class: 'hint', text: ` (${why || s.driveWhy})` }) : null);
  });
  return ui.el('fieldset', { class: 'stick-choices' },
    ui.el('legend', { text: list ? `${hire.name}: ${model} (${now})` : `On "${s.pcName}": ${model} (${now})` }),
    list ? null : ui.el('p', { class: 'hint', text: STICK_HELP }),
    ...rows);
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { stickChoices, STICK_WORDS, STICK_HELP });
