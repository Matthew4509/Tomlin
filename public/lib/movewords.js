// @ts-check
// The move window's words (home.js, Put staff on another PC): why a model cannot go to that PC one way or the other.
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/** A reason as a sentence: a capital first, a full stop last (unless it ends in one). @param {string} x */
const moveCap = x => `${x.charAt(0).toUpperCase()}${x.slice(1)}${/[.!?]$/.test(x) ? '' : '.'}`;

/**
 * Why a model file of `bytes` cannot get to that PC each way ('' when it can). "drive" (Copy file): onto its drive, kept
 * across power-off. "memory" (Stream on demand): into its memory, nothing written to its drive. `net` is what that PC
 * said (null: it said nothing), `spare` what is kept free, `sizeOf` the page's gb.
 * @param {{ free?: number | null; stream?: string; memFree?: number | null } | null | undefined} net
 * @param {number} bytes
 * @param {number} spare
 * @param {string} pcName
 * @param {(n: number) => string} [sizeOf]
 * @returns {{ drive: string; memory: string }}
 */
function moveWays(net, bytes, spare, pcName, sizeOf) {
  // The page's gb by name (a script-level const of app.js), read only when no `sizeOf` is given.
  const size = sizeOf ?? gb;
  return {
    drive: net?.free != null && bytes + spare > net.free ? `Not enough room: its drive has ${size(net.free)} free, and ${size(bytes)} is needed with ${size(spare)} kept free.` : '',
    memory: net?.stream ? moveCap(net.stream) : !net ? `${pcName} did not say whether it can.` : net.memFree != null && bytes + spare > net.memFree ? `Not enough memory: the model is ${size(bytes)}, and ${size(net.memFree)} is free for models there with ${size(spare)} kept free. Free a model there first.` : '',
  };
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { moveCap, moveWays });
