// @ts-check
// A line said once: the same words again straight after are counted on the line already there (the chat's notes).
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/**
 * A line said at the end of `box` (the chat's notes): the same words again straight after are not added under it, the
 * line already there counts them ("(said 3 times)"), so a fault pressed or asked again never piles up line on line.
 * `make` builds the line from its words.
 */
function sayOnce(box, text, make) {
  const last = box.lastElementChild;
  if (last && last.dataset.said === text) {
    const n = (Number(last.dataset.times) || 1) + 1;
    last.dataset.times = String(n);
    last.textContent = `${text} (said ${n} times)`;
    return last;
  }
  const line = make(text);
  line.dataset.said = text;
  box.append(line);
  return line;
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { sayOnce });
