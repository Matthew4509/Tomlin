// Makes build/tomlin-<version>.zip and its signature, build/tomlin-<version>.zip.sig: everything needed to run TOMLIN on
// another Windows PC (unzip, then double-click "Start TOMLIN.cmd"). The CPU model runners and the Windows parts of the
// picture tools are included; models, the data folder, git and other platforms' files are not. The graphics builds
// (Vulkan) are included when this PC has them. Every zip is signed with the release key (tools/sign.ts): a missing or
// different key stops the pack before anything is made, and a private key anywhere in what would ship stops it too.
//   npm run pack                 (npm run pack -- --new-key: the release key is lost, make a new one)
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stagedMissing } from '../src/installer.ts';
import { repoOf } from '../src/release.ts';
import { SHIPPED_PARTS, SKIP } from '../src/update.ts';
import { checkStickList, signStickList, STICK_FILES, stickFiles } from '../src/stickupdate.ts';
import { carried, ensureKey, keyHits, nativeGaps, nextSteps, signZip } from './sign.ts';
import { buildSetupExe } from './setupexe.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version as string;
const name = `tomlin-${version}`;
const stage = join(ROOT, 'build', 'stage');
const zip = join(ROOT, 'build', `${name}.zip`);
// What a copy of the app is: the same list an update pushed to a node carries (src/update.ts).
// The release carries its own Node.js (the installer and TOMLIN.exe use it): npm run fetch -- node puts it there.
if (!existsSync(join(ROOT, 'runtime', 'node', 'node.exe')) || !existsSync(join(ROOT, 'runtime', 'node', 'LICENSE'))) {
  console.error('runtime/node/node.exe or its LICENSE is missing: run  npm run fetch -- node  first.');
  process.exit(1);
}
// Both CPU chat runners ship: b11284 for every model, b12977 for the ones only it reads (Qwen 4) on a PC with no card.
for (const id of ['llama-cpu', 'llama-cpu2']) {
  if (!existsSync(join(ROOT, 'runtime', id, 'llama-server.exe'))) {
    console.error(`runtime/${id}/llama-server.exe is missing: run  npm run fetch -- ${id}  first.`);
    process.exit(1);
  }
}
// The release key first: with a new one (--new-key), src/release.ts carries its public half before it is copied in.
const key = ensureKey({ newKey: process.argv.includes('--new-key') });
if ('error' in key) {
  console.error(`Pack stopped: ${key.error}`);
  process.exit(1);
}
if (key.said) console.log(key.said);
await rm(stage, { recursive: true, force: true });
await rm(zip, { force: true });
await rm(`${zip}.sig`, { force: true });
// stick-files.json is made below, for the stage only.
for (const p of SHIPPED_PARTS.filter(x => x !== STICK_FILES)) await cp(join(ROOT, p), join(stage, name, p), { recursive: true, filter: src => !SKIP.test(src.slice(ROOT.length)) });
for (const d of ['models/chat', 'models/image/loras']) await mkdir(join(stage, name, ...d.split('/')), { recursive: true });
// The Windows builds of sharp and onnxruntime landed (npm install --include=optional puts them there).
const gaps = nativeGaps(join(stage, name));
if (gaps.length) {
  await rm(stage, { recursive: true, force: true });
  console.error(`Pack stopped: the zip would miss ${gaps.length} Windows part(s) of the picture tools. Run  npm install --include=optional  then pack again:\n  ${gaps.join('\n  ')}`);
  process.exit(1);
}
// The file list a Bootable USB stick is updated by (src/stickupdate.ts): what Mint would copy from this release, signed
// with the release key, so a stick takes from its admin PC only files TOMLIN's maker signed.
const stickList = signStickList(key.pem, version, await stickFiles(join(stage, name)));
// Checked against the key src/release.ts holds on disk now (a --new-key pack has just written it there).
if (typeof checkStickList(stickList, version, carried()) === 'string') {
  await rm(stage, { recursive: true, force: true });
  console.error(`Pack stopped: the stick file list did not check out against the key src/release.ts carries.`);
  process.exit(1);
}
await writeFile(join(stage, name, STICK_FILES), `${JSON.stringify(stickList)}\n`);
console.log(`Signed the stick file list: ${stickList.files.length} files.`);
// A private key (the release key above all) never ships: a .pem / .key / .p12 / .pfx file, or a key block in any file.
const keys = keyHits(join(stage, name));
if (keys.length) {
  await rm(stage, { recursive: true, force: true });
  console.error(`Pack stopped: a private key would ship in ${keys.length} file(s). Take it out, then pack again:\n  ${keys.join('\n  ')}`);
  process.exit(1);
}
// Every key file a copy cannot start without (src/installer.ts KEY_FILES) is in what was staged: a launcher or runner
// left out by PARTS or SKIP stops the pack here, not on the PC it is installed on.
const missing = stagedMissing(join(stage, name));
if (missing) {
  await rm(stage, { recursive: true, force: true });
  console.error(missing);
  process.exit(1);
}
// Windows' own tar makes zip files; named by full path because Git's tar reads "C:\..." as a remote machine.
const tar = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
execFileSync(tar, ['-a', '-c', '-f', zip, '-C', stage, name], { stdio: 'inherit' });
await rm(stage, { recursive: true, force: true });
console.log(`Made ${zip}`);
try {
  console.log(signZip(zip, version, key.pem));
} catch (e) {
  await rm(`${zip}.sig`, { force: true });
  console.error(`The zip was made but NOT signed: ${(e as Error).message}.`);
  process.exit(1);
}
// The one-file installer: the setup window with this zip inside it.
const setupExe = join(ROOT, 'build', `TOMLIN-Setup-${version}.exe`);
if (process.platform === 'win32') {
  await rm(setupExe, { force: true });
  try {
    const size = await buildSetupExe(zip, setupExe);
    console.log(`Made ${setupExe} (${(size / 1048576).toFixed(0)} MB): the one file to hand out for a new install.`);
  } catch (e) {
    // A failed installer stops the pack (exit 1), so a release step that follows does not go on without it (outside audit S2, 17 Dec 2026).
    console.error(`The one-file installer was NOT made: ${(e as Error).message}. The zip and its .sig are fine; pack again once that is put right.`);
    process.exit(1);
  }
}
console.log(nextSteps(version, repoOf(pkg.repository)));
