// @ts-check
// Fix now, for a download on this PC that stopped because a file of its name is already where it would go and is not
// it (src/download.ts FileClash, kept on the line as `clash`): a card with both files side by side and the choices.
// - Another model with the same file name: Delete mine and download (asks once, on the card: it cannot be undone),
//   Keep mine (the download leaves the list), Show in folder.
// - The same file, damaged: Delete and download again, Show in folder.
// Opened from the downloads window and the Models page (app.fixClash). Uses app.js's helpers ($, el, api, app).
'use strict';

const clashDlg = $('#clash-dlg');
const clashGB = n => (n >= 2 ** 30 ? `${(n / 2 ** 30).toFixed(2)} GB` : `${Math.max(1, Math.round(n / 2 ** 20))} MB`);
const clashWhen = iso => (iso ? new Date(iso).toLocaleString([], { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

/** Opens the card for download `id` of this PC's downloads list. */
app.fixClash = async id => {
  /** @type {{ asked: boolean, said: string, fault: boolean, busy: boolean, look: any }} */
  const s = { asked: false, said: '', fault: false, busy: false, look: null };
  try {
    s.look = await api('/api/download-queue/clash', { id, act: 'look' });
  } catch (e) {
    s.said = e.message;
    s.fault = true;
  }
  const act = async what => {
    s.busy = true;
    draw();
    try {
      const r = await api('/api/download-queue/clash', { id, act: what });
      s.said = r.said ?? '';
      s.fault = false;
      if (what !== 'show') {
        app.refreshDownloads?.();
        app.refreshModelsPage?.();
        s.look = null;
      }
    } catch (e) {
      s.said = e.message;
      s.fault = true;
    }
    s.asked = false;
    s.busy = false;
    draw();
  };
  function draw() {
    const l = s.look;
    const damaged = l?.kind === 'damaged';
    const close = el('button', { class: 'btn quiet dlg-x', type: 'button', title: 'Close', 'aria-label': 'Close', text: '✕', onclick: () => clashDlg.close() });
    const top = el('div', { class: 'dlg-top' }, el('h2', { id: 'clash-title', text: damaged ? 'This file is damaged' : 'Same name, different file' }), close);
    const line = s.said ? el('p', { class: s.fault ? 'fault-line' : 'hint', role: s.fault ? 'alert' : 'status', text: s.said }) : null;
    if (!l) return clashDlg.replaceChildren(el('div', { class: 'help-body' }, top, line, el('div', { class: 'team-actions' }, el('button', { class: 'btn', type: 'button', text: 'Close', onclick: () => clashDlg.close() }))));
    const have = l.have;
    const intro = damaged
      ? `${l.file} is on this PC at the right size, but its bytes do not match the check Hugging Face gives for it, so it cannot be trusted.`
      : `${l.name} wants to save ${l.file}, and a different file of that name is already in ${l.folder}. TOMLIN never writes over it on its own.`;
    const row = (what, size, extra) => el('tr', {}, el('th', { scope: 'row', text: what }), el('td', { text: size }), el('td', { text: extra }));
    const table = el('table', { class: 'clash-table' },
      el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: '' }), el('th', { scope: 'col', text: 'Size' }), el('th', { scope: 'col', text: 'Details' }))),
      el('tbody', {},
        row('On this PC', have ? clashGB(have.bytes) : 'not there now', have ? [clashWhen(have.at) ? `saved ${clashWhen(have.at)}` : '', have.model ? `part of ${have.model.replace(/(-\d{5}-of-\d{5})?\.gguf$/i, '')}` : ''].filter(Boolean).join(' · ') : ''),
        row('The download', clashGB(l.want.bytes), `from ${l.want.repo}`)));
    const delWords = damaged ? 'Delete and download again' : 'Delete mine and download';
    const acts = s.asked
      ? el('div', { class: 'team-actions', role: 'alert' },
        el('span', { text: `This deletes ${l.file}${have ? ` (${clashGB(have.bytes)})` : ''} from this PC. It cannot be undone.` }),
        el('button', { class: 'btn danger', type: 'button', text: 'Delete', disabled: s.busy, onclick: () => act('delete') }),
        el('button', { class: 'btn quiet', type: 'button', text: 'Cancel', disabled: s.busy, onclick: () => { s.asked = false; draw(); } }))
      : el('div', { class: 'team-actions' },
        el('button', { class: 'btn primary', type: 'button', text: delWords, disabled: s.busy, title: 'Deletes the file on this PC, then the download carries on.', onclick: () => { s.asked = true; draw(); } }),
        damaged ? null : el('button', { class: 'btn', type: 'button', text: 'Keep mine', disabled: s.busy, title: 'Leaves the file as it is and takes this download out of the list.', onclick: () => act('keep') }),
        el('button', { class: 'btn quiet', type: 'button', text: 'Show in folder', disabled: s.busy, title: 'Opens the folder in File Explorer on this PC.', onclick: () => act('show') }));
    clashDlg.replaceChildren(el('div', { class: 'help-body' }, top, el('p', { text: intro }), table, acts, line));
  }
  draw();
  if (!clashDlg.open) clashDlg.showModal();
};
