// @ts-check
// "Find it on my network" (linking.js's list of linked PCs, and the PC window of pcs.js): the button and what it does.
// A plain script for the page, which Node can import too: its names are put on globalThis at the end.
'use strict';

/**
 * "Find it on my network", for a linked PC that is not answering: the home network is scanned and the PC is asked over
 * its own link at each TOMLIN found, so only that PC can be taken; its new address is saved (src/findagain.ts). `say`
 * shows the outcome; `done` redraws. Also on the PC window (pcs.js). `page` is the page's own el and api unless a test
 * gives its own. `p.url`: where Find PCs on my network found it by its own id, tried first.
 * @param {{ id: string; name: string; answered?: boolean; url?: string; label?: string }} p
 * @param {(words: string, fault: boolean) => void} say
 * @param {(id: string) => void} [done]
 * @param {{ el: typeof el; api: (path: string, body?: any) => Promise<any> }} [page]
 */
function findAgainButton(p, say, done, page) {
  // The page's names (lib/el.js and app.js), read only when no `page` is given.
  const ui = page ?? { el, api };
  // It answered but no longer knows this PC (a Bootable USB stick minted again has a new identity): the same search,
  // called Repair. A stick this PC minted is linked again with the admin key; any other PC says to link it again.
  const label = p.label ?? (p.answered ? 'Repair' : 'Find it on my network');
  const b = ui.el('button', { class: 'btn primary', type: 'button', text: label, 'data-key': `find-again:${p.id}`, title: p.answered
    ? `"${p.name}" answers but no longer knows this PC. If it was started from a stick you minted here (minted again, or started again with its links gone), Repair links it again with this PC's admin key: no setup code, and its staff stay on it.`
    : `Looks for "${p.name}" on your home network, in case the router gave it another address, and connects to it again there. No setup code is needed: only that PC can answer on its link.` });
  b.addEventListener('click', async () => {
    b.disabled = true;
    b.textContent = 'Looking…';
    say(`Looking for "${p.name}" on your home network. This takes a few seconds.`, false);
    // Repaired: the stick is linked again under a new PC id, so what is redrawn is that one, not the id gone now.
    let now = p.id;
    try {
      const r = await ui.api('/api/remotes', { action: 'find-again', id: p.id, ...(p.url ? { url: p.url } : {}) });
      say(r.note ?? `"${p.name}" was found.`, false);
      if (r.repaired && typeof r.linked?.id === 'string') now = r.linked.id;
    } catch (err) {
      say(err.message, true);
    }
    b.disabled = false;
    b.textContent = label;
    done?.(now);
  });
  return b;
}

if (typeof globalThis !== 'undefined') Object.assign(globalThis, { findAgainButton });
