// @ts-check
// closeX, the one close X of the page: top right of every page, panel and window, so they all look and act the same
// (style.css .dlg-x). A button: it is reached with Tab and pressed with Enter or Space; its name is "Close".
// Made with el (lib/el.js, loaded before it). A plain script for the page, which Node can import too: its name is put on globalThis at the end.
'use strict';

/**
 * The X button: `onClose` runs when it is pressed. `label` is its name for a screen reader and its tooltip.
 * @param {(e: MouseEvent) => void} onClose
 * @param {string} [label]
 * @returns {HTMLButtonElement}
 */
const closeX = (onClose, label = 'Close') =>
  /** @type {HTMLButtonElement} */ (el('button', { class: 'btn quiet dlg-x', type: 'button', title: label, 'aria-label': label, text: '✕', onclick: onClose }));

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { closeX });
