// @ts-check
// The permission switches, Manual or Auto for each kind (app.js app.permissionRows; the card a chat shows when it asks).
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/**
 * The permission switches, Manual or Auto for each kind, and the wait between pages on a site: saved as they change.
 * Used in Settings and on the card a chat shows when it asks. `onChange(perms)` is told after each save. `page` is the
 * page's own app, el and api unless a test gives its own.
 * @param {(perms: any) => void} [onChange]
 * @param {any} [page]
 */
function permissionRows(onChange, page) {
  // The page's names (app.js and lib/el.js), read only when no `page` is given.
  const p = page ?? { app, el, api };
  const now = () => ({ files: 'ask', web: 'ask', webDelay: true, ...(p.app.models?.settings?.permissions ?? {}) });
  const said = p.el('span', { class: 'hint', role: 'status' });
  const save = async change => {
    try {
      // Only what changed: the server keeps the rest as saved, so a second window never puts back what this one showed.
      const s = await p.api('/api/settings', { permissions: change });
      if (p.app.models?.settings) p.app.models.settings.permissions = s.permissions;
      said.textContent = 'Saved.';
      onChange?.(s.permissions);
    } catch (error) {
      said.textContent = `Not saved: ${error.message}`;
    }
  };
  const rows = p.app.PERMISSION_KINDS.map(k => {
    const box = p.el('input', { type: 'checkbox', role: 'switch', checked: now()[k.kind] === 'auto', 'aria-label': `${k.name}: Auto` });
    const state = p.el('span', { class: 'perm-state', text: box.checked ? 'Auto' : 'Manual' });
    box.addEventListener('change', () => {
      state.textContent = box.checked ? 'Auto' : 'Manual';
      save({ [k.kind]: box.checked ? 'auto' : 'ask' });
    });
    return p.el('label', { class: 'perm-row', title: k.what }, p.el('span', { class: 'perm-name', text: k.name }), p.el('span', { class: 'perm-switch' }, box, p.el('span', { class: 'perm-knob' })), state, p.el('span', { class: 'hint', text: k.what }));
  });
  const delay = p.el('input', { type: 'checkbox', checked: now().webDelay !== false });
  delay.addEventListener('change', () => save({ webDelay: delay.checked }));
  return p.el('div', { class: 'perm-rows' }, ...rows, p.el('label', { class: 'check' }, delay, ' Wait 1-5 seconds (at random) between pages on the same site, so the site does not ban this PC'), said);
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { permissionRows });
