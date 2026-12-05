// @ts-check
// The answers being written now (chatview.js streams): finding one by its chat.
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/**
 * The answer being written for chat `id`: kept under the chat's own id, or, for a new chat, under its first key with
 * the id the server gave it as `liveId` (so opening that chat follows it once, not twice).
 * @template {{ liveId?: string }} S
 * @param {Map<string, S>} streams
 * @param {string} id
 * @returns {S | undefined}
 */
const streamIn = (streams, id) => streams.get(id) ?? (id ? [...streams.values()].find(s => s.liveId === id) : undefined);

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { streamIn });
