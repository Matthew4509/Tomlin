// @ts-check
// keepFocus and keepPlace, which redraw a list or window every few seconds without losing the keyboard's place or the words typed.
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
  if (inside && key) /** @type {HTMLElement | null} */ (box.querySelector(`[data-key="${CSS.escape(key)}"]`))?.focus({ preventScroll: true });
}

/**
 * Runs `draw`, which builds the inside of `box` again (a window or list asked again every few seconds), and puts the
 * keyboard back where it was: on the new element with the same data-key (or id) as the one that had focus, with the
 * words typed in it and the caret where they were. Nothing is done when focus was outside `box`, when the focused
 * element has neither a data-key nor an id, or when `draw` kept the element itself. `doc` is the page's document
 * unless one is given.
 * @param {Element} box
 * @param {() => void} draw
 * @param {{ activeElement: Element | null }} [doc]
 */
function keepPlace(box, draw, doc) {
  const page = doc ?? document;
  const had = /** @type {HTMLInputElement | null} */ (page.activeElement);
  const inside = !!had && had !== box && box.contains(had);
  const key = inside ? had?.dataset?.key ?? '' : '';
  const id = inside && !key ? had?.id ?? '' : '';
  // Words typed in a box that had focus: its new copy is drawn from the data, which does not have them yet.
  const typed = inside && had && (had.tagName === 'INPUT' || had.tagName === 'TEXTAREA') ? { value: had.value, from: had.selectionStart, to: had.selectionEnd } : null;
  draw();
  if (!inside || (!key && !id) || (had && box.contains(had))) return;
  const back = /** @type {HTMLInputElement | null} */ (box.querySelector(key ? `[data-key="${CSS.escape(key)}"]` : `#${CSS.escape(id)}`));
  if (!back || back.disabled) return;
  if (typed && back.tagName === had?.tagName && !back.readOnly) {
    back.value = typed.value;
    try { back.setSelectionRange(typed.from, typed.to); } catch { /* a box with no caret (a number box) */ }
  }
  // The page stays where it is: a plain focus() scrolls the box into view at every redraw (a download redraws each second).
  back.focus({ preventScroll: true });
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { keepFocus, keepPlace });
