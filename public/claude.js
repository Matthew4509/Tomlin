// @ts-check
// Connect Claude (src/claude.ts): the prompt that makes Claude the project manager of this PC's network, to copy into
// Claude. It holds no PIN or setup code; the server writes it, so it always names this copy's own folder, version,
// handover and port. "Generate key" makes an app key for Claude (the Apps window lists it) and puts it in the prompt,
// this once: TOMLIN keeps no key, so the prompt shown the next time the window opens has none.
'use strict';

const claudeDlg = $('#claude-dlg');

/**
 * The line about the key: none yet, one made before (it cannot be shown again), or the one in the prompt now.
 * @param {{ made: string, last: string | null, paused: boolean, expired: boolean } | null} key
 * @param {boolean} fresh
 */
function claudeKeyLine(key, fresh) {
  const day = (/** @type {string} */ at) => new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  $('#claude-key-said').textContent = fresh
    ? 'A key for Claude is in the prompt below. Copy the prompt now: TOMLIN does not keep the key and cannot show it again. The key works only from this PC.'
    : key
      ? `A key for Claude was made on ${day(key.made)} (${key.expired ? 'it has ended' : key.paused ? 'paused in Apps' : key.last ? `last used ${day(key.last)}` : 'never used'}). TOMLIN cannot show it again, so the prompt below has no key. Generate key makes a new one and removes the old one.`
      : 'With a key, Claude can do only what the key is ticked for: see your PCs, models and staff, chat with staff, create and change staff, load or free a model, and download a model. Deleting is not ticked. Every call Claude makes is shown in Apps (Tools), and you can pause or remove the key there. The key works only from this PC.';
  $('#claude-key').textContent = key ? 'Generate a new key' : 'Generate key';
}

$('#claude-open').addEventListener('click', async () => {
  $('#claude-said').textContent = '';
  $('#claude-prompt').value = '';
  $('#claude-key-said').textContent = '';
  claudeDlg.showModal();
  try {
    const r = await api('/api/claude');
    $('#claude-prompt').value = r.prompt;
    claudeKeyLine(r.key, false);
  } catch (e) {
    $('#claude-said').textContent = e.message;
  }
});

// Generate key: this PC's app lock PIN is asked (as for any app key), then the prompt comes back with the key in it.
$('#claude-key').addEventListener('click', async () => {
  /** @type {string | null | undefined} */
  let appPin;
  $('#claude-said').textContent = '';
  for (;;) {
    try {
      const r = await api('/api/claude/key', appPin === undefined ? {} : { appPin });
      $('#claude-prompt').value = r.prompt;
      claudeKeyLine(r.key, true);
      $('#claude-said').textContent = 'The key is made. Copy the prompt and paste it into Claude.';
      return;
    } catch (e) {
      if (!e.data?.needPin) return void ($('#claude-said').textContent = e.message);
      appPin = await askAppPin(appPin === undefined ? '' : e.message, undefined, { about: 'Making an app key needs the PIN (or password) that opens TOMLIN, so an app can never give itself more.', button: 'Generate key' });
      if (appPin === null) return;
    }
  }
});
// The prompt with a key in it is not kept in the page once the window closes.
claudeDlg.addEventListener('close', () => {
  $('#claude-prompt').value = '';
});

$('#claude-copy').addEventListener('click', async () => {
  const ok = await app.copyText($('#claude-prompt').value);
  $('#claude-said').textContent = ok ? 'Copied: paste it into Claude.' : 'Could not copy here: select the text in the box and copy it with Ctrl+C.';
});
