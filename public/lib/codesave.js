// @ts-check
// Save under a code block in an answer (app.js, the Save window): what is sent to the server.
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/**
 * The body of POST /api/files/save for a code block saved as `name`: made if it is not there, and marked as written by
 * a model (fromAnswer), so a command that would run it asks first (src/server/work.ts).
 * @param {string} name
 * @param {string} code
 */
const codeSaveBody = (name, code) => ({ path: name.trim(), text: code, create: true, fromAnswer: true });

/**
 * An answer cut into its text and its code blocks, in order. A block runs from a ``` line (its language after the
 * marks) to the next ```; `done` once that closing mark has come (an answer still coming has none yet). `before` is the
 * text just above a block, where its file name is looked for. Words after a block, and any block after it, are kept:
 * a split on every ``` read the closing mark's line as the start of another block and lost the words after it.
 * @param {string} text
 * @returns {({ kind: 'text', text: string } | { kind: 'code', lang: string, code: string, done: boolean, before: string })[]}
 */
function codeParts(text) {
  /** @type {({ kind: 'text', text: string } | { kind: 'code', lang: string, code: string, done: boolean, before: string })[]} */
  const out = [];
  let rest = String(text ?? '');
  for (;;) {
    const open = rest.indexOf('```');
    if (open < 0) {
      out.push({ kind: 'text', text: rest });
      return out;
    }
    const before = rest.slice(0, open);
    out.push({ kind: 'text', text: before });
    const eol = rest.indexOf('\n', open + 3);
    if (eol < 0) {
      out.push({ kind: 'code', lang: rest.slice(open + 3), code: '', done: false, before });
      return out;
    }
    const lang = rest.slice(open + 3, eol);
    const close = rest.indexOf('```', eol + 1);
    if (close < 0) {
      out.push({ kind: 'code', lang, code: rest.slice(eol + 1), done: false, before });
      return out;
    }
    out.push({ kind: 'code', lang, code: rest.slice(eol + 1, close), done: true, before });
    // The closing mark's own line break goes with it, as the opening one's does.
    rest = rest.slice(close + 3).replace(/^\n/, '');
  }
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { codeSaveBody, codeParts });
