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
 * @param {{ free?: number | null; stream?: string; streamImage?: string; videoWhy?: string; memFree?: number | null } | null | undefined} net
 * @param {number} bytes
 * @param {number} spare
 * @param {string} pcName
 * @param {(n: number) => string} [sizeOf]
 * @param {string} [kind] 'chat' (the default), 'image' (a picture model: every file of it is held in memory, and the PC's TOMLIN must know it) or 'video' (never streamed)
 * @returns {{ drive: string; memory: string }}
 */
function moveWays(net, bytes, spare, pcName, sizeOf, kind = 'chat') {
  // The page's gb by name (a script-level const of app.js), read only when no `sizeOf` is given.
  const size = sizeOf ?? gb;
  return {
    drive: net?.free != null && bytes + spare > net.free ? `Not enough room: its drive has ${size(net.free)} free, and ${size(bytes)} is needed with ${size(spare)} kept free.` : '',
    memory: kind === 'video' ? "Video can't be streamed to a USB node: making a video needs room on its drive to write the file." : net?.stream ? moveCap(net.stream) : kind === 'image' && net?.streamImage ? moveCap(net.streamImage) : !net ? `${pcName} did not say whether it can.` : net.memFree != null && bytes + spare > net.memFree ? `Not enough memory: the model is ${size(bytes)}, and ${size(net.memFree)} is free for models there with ${size(spare)} kept free. Free a model there first.` : '',
  };
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { moveCap, moveWays });
