// @ts-check
// An X at the top right of the windows that only had Close or Cancel at the foot. When one of them opens, the X is added
// (once); it presses that window's own Close or Cancel button, so whatever the button does still runs. Windows that
// already have a title-row X (.dlg-x) are left alone, and so are the ones that must not be dismissed (recovery codes, claims).
// A window a script fills (BUILT, or one of CLASSES) gets its X once its Close or Cancel is there, and again when its
// script fills it anew while open; the speed test so has none while a test runs, as it cannot be closed then.
'use strict';

(() => {
  const IDS = new Set(['sources', 'clips-dlg', 'node-share-dlg', 'voice-dlg', 'clip-viewer', 'viewer', 'report-dlg', 'person-chats', 'preview-big', 'notebook',
    'chat-find', 'snippets-dlg', 'chat-sent', 'chat-menu', 'files', 'applock-new', 'scan-dlg', 'impact-dlg', 'gpuc-dlg', 'node-pin',
    'new-chat', 'face-pick', 'project-new', 'log-add', 'prompt-save-dlg', 'code-save', 'send-to']);
  /** Filled by their scripts: Backup model, To Do, Test the graphics runner, This PC is a node, Recommended for this PC. */
  const BUILT = new Set(['backup-dlg', 'todo-dlg', 'runner-check-dlg', 'node-done', 'mp-rec-dlg']);
  /**
   * Made by their scripts with no id: Mute, Start from a picture, Employee of the month, Vending machine, Speed test,
   * Install onto a drive and its progress, Graphics card, Mint's progress, Delete this chat, the Arcade.
   */
  const CLASSES = ['mute-dlg', 'clip-picker', 'month-dlg', 'vend-dlg', 'speed-dlg', 'drive-dlg', 'drive-pop', 'gpu-dlg', 'usb-pop', 'del-dlg', 'arcade-box'];

  /** @param {HTMLDialogElement} dlg */
  const covered = dlg => IDS.has(dlg.id) || BUILT.has(dlg.id) || CLASSES.some(c => dlg.classList.contains(c));

  /** @param {HTMLDialogElement} dlg */
  function footButton(dlg) {
    const all = [...dlg.querySelectorAll('button')].filter(b => !b.classList.contains('dlg-x-auto'));
    const named = all.filter(b => /^(close|cancel)\b/i.test((b.textContent || '').trim()));
    return named[named.length - 1] || null;
  }

  /** @param {HTMLDialogElement} dlg */
  function addX(dlg) {
    if (!covered(dlg) || dlg.querySelector('.dlg-x, .dlg-x-auto, .board-x')) return;
    // Filled by a script: only once there is a Close or Cancel to press.
    if (!IDS.has(dlg.id) && !footButton(dlg)) return;
    // The page's one X (lib/closex.js), placed at the window's top right.
    const b = closeX(() => {
      const foot = footButton(dlg);
      if (foot) foot.click(); else dlg.close();
    });
    b.classList.add('dlg-x-auto');
    dlg.prepend(b);
  }

  /** The windows whose new contents are watched, so their X comes back after a script fills them again. */
  const watched = new WeakSet();
  /** @param {HTMLDialogElement} dlg */
  function opened(dlg) {
    if (!covered(dlg)) return;
    addX(dlg);
    if (watched.has(dlg)) return;
    watched.add(dlg);
    new MutationObserver(() => {
      if (dlg.open) addX(dlg);
    }).observe(dlg, { childList: true, subtree: true });
  }

  new MutationObserver(list => {
    for (const m of list) if (m.target instanceof HTMLDialogElement && m.target.open) opened(m.target);
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['open'], subtree: true });
  for (const d of document.querySelectorAll('dialog[open]')) opened(/** @type {HTMLDialogElement} */ (d));
})();
