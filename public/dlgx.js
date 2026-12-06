// @ts-check
// An X at the top right of the windows that only had Close or Cancel at the foot. When one of them opens, the X is added
// (once); it presses that window's own Close or Cancel button, so whatever the button does still runs. Windows that
// already have a title-row X (.dlg-x) are left alone, and so are the ones that must not be dismissed (recovery codes, claims).
'use strict';

(() => {
  const IDS = new Set(['sources', 'clips-dlg', 'voice-dlg', 'clip-viewer', 'viewer', 'report-dlg', 'person-chats', 'preview-big', 'notebook',
    'chat-find', 'snippets-dlg', 'chat-sent', 'chat-menu', 'team', 'files', 'hire-dlg', 'applock-new', 'scan-dlg', 'impact-dlg', 'node-pin',
    'new-chat', 'face-pick', 'project-new', 'log-add', 'prompt-save-dlg', 'code-save', 'send-to']);

  /** @param {HTMLDialogElement} dlg */
  function footButton(dlg) {
    const all = [...dlg.querySelectorAll('button')].filter(b => !b.classList.contains('dlg-x-auto'));
    const named = all.filter(b => /^(close|cancel)\b/i.test((b.textContent || '').trim()));
    return named[named.length - 1] || null;
  }

  /** @param {HTMLDialogElement} dlg */
  function addX(dlg) {
    if (!IDS.has(dlg.id) || dlg.querySelector('.dlg-x, .dlg-x-auto, .board-x')) return;
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn quiet dlg-x dlg-x-auto';
    b.title = 'Close';
    b.setAttribute('aria-label', 'Close');
    b.textContent = '✕';
    b.addEventListener('click', () => {
      const foot = footButton(dlg);
      if (foot) foot.click(); else dlg.close();
    });
    dlg.prepend(b);
  }

  new MutationObserver(list => {
    for (const m of list) if (m.target instanceof HTMLDialogElement && m.target.open) addX(m.target);
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['open'], subtree: true });
  for (const d of document.querySelectorAll('dialog[open]')) addX(/** @type {HTMLDialogElement} */ (d));
})();
