// @ts-check
// A pane's fault box (the chat and picture panes, app.js drawPane): the fault, what it means, and a note under it.
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/**
 * Draws `text` (the fault), `detail` (under "What does this mean?") and `note` into `box`, or empties and hides it when
 * there is no fault. Asked every second: drawn again only when it changes, so an opened "What does this mean?" stays
 * open. The note is part of what is drawn, never added after it: added on each poll, it piled up once a second under a
 * failed load. `make` builds the parts (the page's el; a test passes its own).
 * @param {any} box
 * @param {string | null | undefined} text
 * @param {string | null | undefined} [detail]
 * @param {string | null | undefined} [note]
 * @param {(tag: string, attrs?: Record<string, unknown>, ...kids: any[]) => any} [make]
 */
function showFault(box, text, detail, note, make) {
  // The page's el by name (a script-level const of app.js, not on globalThis), read only when no `make` is given.
  const mk = make ?? el;
  // A fault is read out as it comes: the box is an alert from its first use (set before any fault is put in it, so the
  // first one is heard too), as the page's fault boxes are plain divs.
  if (box.getAttribute?.('role') !== 'alert') box.setAttribute?.('role', 'alert');
  if (!text) {
    box.hidden = true;
    box.dataset.sig = '';
    box.replaceChildren();
    return;
  }
  const sig = `${text}|${detail ?? ''}|${note ?? ''}`;
  if (!box.hidden && box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  box.hidden = false;
  box.replaceChildren(mk('span', { text }));
  if (detail) box.append(mk('details', {}, mk('summary', { text: 'What does this mean?' }), mk('pre', { text: detail })));
  if (note) box.append(mk('div', { text: note }));
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { showFault });
