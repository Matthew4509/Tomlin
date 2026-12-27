// @ts-check
// helpWords, an Ask Help answer as the page shows it: the little Markdown a small model writes (**bold**, *italics*,
// `code`, numbered and bulleted lists, paragraphs) made into elements. Safe by how it is built: every word goes in as
// text, never as HTML, so anything the model writes in angle brackets is shown as it is and runs nothing.
// A plain script for the page, which Node can import too: its name is put on globalThis at the end.
'use strict';

/**
 * One line's words, with **bold**, *italics* and `code` made into elements, the rest as text.
 * @param {string} line
 * @returns {(Node | string)[]}
 */
const helpInline = line => {
  /** @type {(Node | string)[]} */
  const out = [];
  // Italics need no letter or digit on the outer side of either star, so "5*3 and 4*2" stays as it is.
  const re = /\*\*([^*]+?)\*\*|`([^`]+)`|(?<![\p{L}\p{N}_])\*([^*\s](?:[^*]*?[^*\s])?)\*(?![\p{L}\p{N}_])/gu;
  let at = 0;
  for (const m of line.matchAll(re)) {
    if (m.index > at) out.push(line.slice(at, m.index));
    const e = document.createElement(m[1] != null ? 'strong' : m[2] != null ? 'code' : 'em');
    e.textContent = m[1] ?? m[2] ?? m[3] ?? '';
    out.push(e);
    at = m.index + m[0].length;
  }
  if (at < line.length) out.push(line.slice(at));
  return out;
};

/**
 * The whole answer as a <div>: paragraphs, numbered lists (1. or 1)) and bulleted lists (-, * or •).
 * @param {string} text
 * @returns {HTMLDivElement}
 */
const helpWords = text => {
  const box = document.createElement('div');
  /** @type {HTMLElement | null} */
  let list = null;
  /** @type {HTMLElement | null} */
  let para = null;
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trimEnd();
    const num = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    const dot = num ? null : /^\s*[-*•]\s+(.*)$/.exec(line);
    if (num || dot) {
      const tag = num ? 'ol' : 'ul';
      if (!list || list.tagName.toLowerCase() !== tag) {
        list = document.createElement(tag);
        box.append(list);
      }
      const li = document.createElement('li');
      li.append(...helpInline((num ?? dot)?.[1] ?? ''));
      list.append(li);
      para = null;
    } else if (!line.trim()) {
      list = null;
      para = null;
    } else {
      list = null;
      if (para) para.append(document.createElement('br'));
      else {
        para = document.createElement('p');
        box.append(para);
      }
      para.append(...helpInline(line.trim()));
    }
  }
  return box;
};

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { helpWords, helpInline });
