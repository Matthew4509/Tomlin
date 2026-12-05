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

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { codeSaveBody });
