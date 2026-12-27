// Makes build/tomlin-<version>.zip and its signature, build/tomlin-<version>.zip.sig: everything needed to run TOMLIN on
// another Windows PC (unzip, then double-click "Start TOMLIN.cmd"). The CPU model runners and the Windows parts of the
// picture tools are included; models, the data folder, git and other platforms' files are not. The graphics builds
// (Vulkan) are included when this PC has them. Every zip is signed with the release key (tools/sign.ts): a missing or
// different key stops the pack before anything is made, and a private key anywhere in what would ship stops it too.
// Of a part git tracks only the tracked files ship, and the public copy's disclosure pass on what was staged must find
// nothing (tools/packstage.ts, T9-12). A tracked file that ships with changes not committed stops the pack, and the
// commit it was made from is kept beside the zip (build/tomlin-<version>.commit.txt).
//   npm run pack                 (npm run pack -- --new-key: the release key is lost, make a new one)
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stagedMissing } from '../src/installer.ts';
import { repoOf } from '../src/release.ts';
import { appFiles, SHIPPED_PARTS, SKIP } from '../src/update.ts';
import { checkAppList, checkStickList, signAppList, signStickList, STICK_FILES, stickFiles } from '../src/stickupdate.ts';
import { carried, ensureKey, keyHits, nativeGaps, nextSteps, signZip } from './sign.ts';
import { buildSetupExe } from './setupexe.ts';
import { gitExe } from './backup-source.ts';
import { commitNote, disclosureStops, headOf, projectFolder, trackedParts, uncommittedShipped } from './packstage.ts';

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
// stick-files.json is made below, for the stage only. A part git tracks ships only its tracked files (a scratch file
// or an ignored folder left in tools\ never goes in); one git does not track (runners, node_modules) is copied whole.
let tracked: Map<string, string[]>;
try {
  tracked = trackedParts(ROOT, SHIPPED_PARTS, gitExe());
} catch (e) {
  console.error(`Pack stopped: git could not list the files it tracks here (${(e as Error).message.split('\n')[0]}). Pack from the git checkout.`);
  process.exit(1);
}
// The zip is made from the disk: a shipped file changed since the last commit would ship as it is now, under a commit
// that does not hold it. Commit it (or put it back) first.
const head = headOf(ROOT, gitExe());
const dirty = uncommittedShipped(ROOT, SHIPPED_PARTS.filter(p => tracked.has(p)), gitExe());
if (dirty.length) {
  console.error(`Pack stopped: ${dirty.length} file(s) that ship have changes not committed. Commit them (or put them back), then pack again:\n  ${dirty.slice(0, 40).join('\n  ')}${dirty.length > 40 ? `\n  ...and ${dirty.length - 40} more` : ''}`);
  process.exit(1);
}
console.log(`Packing commit ${head.commit.slice(0, 12)}${head.branch ? ` on ${head.branch}` : ''}: no shipped file has changes not committed.`);
const staged: string[] = [];
for (const p of SHIPPED_PARTS.filter(x => x !== STICK_FILES)) {
  const files = tracked.get(p);
  if (!files) {
    await cp(join(ROOT, p), join(stage, name, p), { recursive: true, filter: src => !SKIP.test(src.slice(ROOT.length)) });
    continue;
  }
  // A file deleted here but not yet in git's index is not shipped.
  for (const f of files) {
    if (SKIP.test(`/${f}`) || !existsSync(join(ROOT, ...f.split('/')))) continue;
    await mkdir(dirname(join(stage, name, ...f.split('/'))), { recursive: true });
    await cp(join(ROOT, ...f.split('/')), join(stage, name, ...f.split('/')));
    staged.push(f);
  }
}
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
// The whole app's file list, signed the same way and carried in the same file as `app` (deep audit SEC-01): a PC that is
// a guest on a network takes TOMLIN from there only by it, so a guest network can pass on only this release's files.
const appList = signAppList(key.pem, version, (await appFiles(join(stage, name))).filter(f => f.path !== STICK_FILES));
if (typeof checkAppList(appList, version, carried()) === 'string') {
  await rm(stage, { recursive: true, force: true });
  console.error(`Pack stopped: the app file list did not check out against the key src/release.ts carries.`);
  process.exit(1);
}
await writeFile(join(stage, name, STICK_FILES), `${JSON.stringify({ ...stickList, app: appList })}\n`);
console.log(`Signed the stick file list: ${stickList.files.length} files, and the app file list: ${appList.files.length} files.`);
// A private key (the release key above all) never ships: a .pem / .key / .p12 / .pfx file, or a key block in any file.
const keys = keyHits(join(stage, name));
if (keys.length) {
  await rm(stage, { recursive: true, force: true });
  console.error(`Pack stopped: a private key would ship in ${keys.length} file(s). Take it out, then pack again:\n  ${keys.join('\n  ')}`);
  process.exit(1);
}
// The public copy's disclosure pass on what was staged (this PC's details, the private list, other projects' names, AI
// trails, local paths) and GitHub's key shapes: any finding stops the pack, as it stops a publish.
const told = await disclosureStops(join(stage, name), projectFolder(ROOT, gitExe()), staged);
for (const n of told.notes) console.log(`  disclosure note: ${n}`);
if (told.stops.length) {
  await rm(stage, { recursive: true, force: true });
  console.error(`Pack stopped: ${told.stops.length} finding(s) in what would ship. Take each out (or add it to ACCEPTED in tools/publish-public.ts when it is meant to be public), then pack again:\n  ${told.stops.join('\n  ')}`);
  process.exit(1);
}
console.log(`Disclosure pass: ${told.read} files read, nothing found.`);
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
await writeFile(join(ROOT, 'build', `${name}.commit.txt`), commitNote({ name, commit: head.commit, branch: head.branch, at: new Date(), files: staged.length }));
console.log(`Kept the commit it was made from: build\\${name}.commit.txt (${head.commit.slice(0, 12)}).`);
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
