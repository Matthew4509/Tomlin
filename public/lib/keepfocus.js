// @ts-check
// keepFocus, which redraws a list every few seconds without losing the keyboard's place (home.js and the pages after it).
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/** Replaces a list's rows, keeping the keyboard on the same row (the list is redrawn every few seconds). */
// A list asked every few seconds is drawn again only when what is on screen would change: a redraw in the middle of a
// click loses the click, and a tooltip being read disappears. Compared with the live list, so anything changed in
// place since (a button disabled while it works) is drawn fresh.
/**
 * Puts `kids` in `box` and keeps the keyboard focus where it was. A part not drawn now is null. `doc` is the page's
 * document unless one is given.
 * @param {Element} box
 * @param {(Element | null | undefined | false)[]} kids
 * @param {{ activeElement: Element | null }} [doc]
 */
function keepFocus(box, kids, doc) {
  // The page's document by name, read only when no `doc` is given.
  const page = doc ?? document;
  // A part that is not drawn now is null (a note that only shows sometimes): left out, never read.
  const shown = kids.filter(Boolean);
  if (shown.length && shown.every(k => k.outerHTML) && box.innerHTML === shown.map(k => k.outerHTML).join('')) return;
  const key = /** @type {HTMLElement | null | undefined} */ (page.activeElement?.closest?.('[data-key]'))?.dataset.key;
  const inside = box.contains(page.activeElement);
  box.replaceChildren(...shown);
  if (inside && key) /** @type {HTMLElement | null} */ (box.querySelector(`[data-key="${CSS.escape(key)}"]`))?.focus();
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { keepFocus });
