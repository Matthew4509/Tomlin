// @ts-check
// A setup code as it is typed (the boxes marked data-setup-code; app.js shapes them on each key).
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/**
 * A setup code as it is typed, like a Windows key: capitals, and the dash comes by itself, so the fifth character is in
 * the second group. `deleting`: no dash is added back, or Backspace could never get past it.
 */
function shapeCode(text, deleting = false) {
  const c = text.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  return c.length > 4 || (c.length === 4 && !deleting) ? `${c.slice(0, 4)}-${c.slice(4)}` : c;
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { shapeCode });
