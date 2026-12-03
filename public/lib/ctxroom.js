// @ts-check
// How much context a node's memory leaves room for beside a model (the move window, home.js).
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/** Debian and the runner on a node, besides the model's file and its context (an estimate: about 1 GB and 0.8 GB). */
const NODE_BESIDES = 1.8 * 2 ** 30;
/**
 * How much context a PC with `ram` leaves room for, for a model of `bytes` whose context costs `kv` bytes per 1,000
 * tokens at f16 (read from its file): "about 55K tokens of context (about 100K with the q8_0 cache)". Capped at what the
 * model was trained for. '' when it cannot be worked out.
 */
function ctxRoomWords(bytes, kv, trained, ram) {
  if (!kv || !ram || !bytes) return '';
  const room = ram - bytes - NODE_BESIDES;
  if (room <= 0) return '';
  const k = n => (trained && n * 1000 >= trained ? `${Math.round(trained / 1000)}K (all it was trained for)` : `${Math.max(1, Math.floor(n))}K`);
  const f16 = room / kv;
  // Already all it was trained for at f16: the q8_0 cache adds nothing to say.
  const a = k(f16);
  const b = k(f16 * 2);
  return a === b ? `about ${a} tokens of context` : `about ${a} tokens of context (about ${b} with the q8_0 cache)`;
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { NODE_BESIDES, ctxRoomWords });
