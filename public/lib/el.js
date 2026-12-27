// @ts-check
// el, which makes every element of the page (all the page scripts use it).
// A plain script for the page, which Node can import too (a test gives it a document of its own): its name is put on
// globalThis at the end.
'use strict';

/**
 * Makes an element: el('button', { class: 'btn', text: 'Go', onclick }, ...children).
 * @type {{
 *   <K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: ElAttrs, ...kids: ElKid[]): HTMLElementTagNameMap[K];
 *   (tag: string, attrs?: ElAttrs, ...kids: ElKid[]): HTMLElement;
 * }}
 */
const el = (/** @type {string} */ tag, /** @type {Record<string, any>} */ attrs = {}, /** @type {any[]} */ ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  // null, undefined and false are left out, so `cond && el(...)` never prints "false".
  for (const k of kids) if (k != null && k !== false) e.append(k);
  return e;
};

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { el });
