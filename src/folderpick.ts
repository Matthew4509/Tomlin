// Select folder: Windows' own folder picker, opened by TOMLIN on this PC for its page (Model storage, Import models).
// Windows PowerShell shows the picker in a process of its own (no console window); the folder chosen comes back on its
// output, or nothing when Cancel was pressed. Only for a page open on this PC: the picker appears on this PC's screen.
import { execFile } from 'node:child_process';

/** What the picker says above its folders: for model files (Model storage, Import models) or for a chat (I5). */
export const PICK_MODELS = 'Pick the folder that holds your model files';
export const PICK_CHAT = 'Pick the folder this chat may work in: its file tools read and save files there';

/** The PowerShell that shows the picker, kept above other windows so it is not hidden behind the browser. */
export const pickScript = (what: string = PICK_MODELS): string => [
  "$ErrorActionPreference = 'Stop'",
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  'Add-Type -AssemblyName System.Windows.Forms',
  '$owner = New-Object System.Windows.Forms.Form',
  '$owner.TopMost = $true',
  '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
  `$d.Description = '${what.replace(/'/g, "''")}'`,
  // A chat may be given a new folder made in the picker; a models folder is one that holds models already.
  `$d.ShowNewFolderButton = $${what === PICK_MODELS ? 'false' : 'true'}`,
  "if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }",
].join('; ');

/** The models picker's script. */
export const PICK_SCRIPT = pickScript();

/** Tests put their own in: what the picker gave ('' for Cancel). `what`: the words above its folders. */
export const folderPicker = {
  pick: (what?: string): Promise<string> => new Promise((done, fail) => {
    if (process.platform !== 'win32') return fail(new Error('Select folder works on Windows only. Type the folder path instead.'));
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', pickScript(what)], { windowsHide: true, timeout: 10 * 60_000, encoding: 'utf8' }, (err, out) => {
      if (err) return fail(new Error(`The folder picker did not open (${String(err.message).split('\n')[0].slice(0, 160)}). Type the folder path instead.`));
      done(String(out).trim());
    });
  }),
};

/** A request from this PC itself (the picker shows on this PC's screen, so a page on a phone or another PC is refused). */
export const fromThisPc = (ip: string | undefined): boolean => ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
