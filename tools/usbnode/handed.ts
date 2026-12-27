// Run by tools/usbnode/start.sh as root, from the stick's own (minted) copy, before it runs the start files a copy sent
// from the admin PC carries (unread-areas audit ST1: the plain user tomlin-node can write those copies, so a file
// planted there would otherwise run as root at the next start).
//   node tools/usbnode/handed.ts <folder> <copy name>
// <folder> holds root's own copies of the start files and the copy's stick-files.json (kept by src/update.ts when the
// copy came). Exit 0 and no words when that list is the release-signed stick list of the copy's version and each start
// file is the list's tools/usbnode/<name> byte for byte; else exit 1 and the reason. A copy older than the stick's
// own (minted) TOMLIN is refused even when signed: an older release's start files gave root's folders back to the
// plain user, so planting one would undo this check.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RELEASE_KEY } from '../../src/release.ts';
import { checkStickList, STICK_FILES } from '../../src/stickupdate.ts';
import { newer } from '../../src/update.ts';

/** The version of the copy this file is in: on a stick, the minted one (root's, the plain user cannot change it). */
export function ownVersion(): string {
  try {
    const v = (JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'package.json'), 'utf8')) as { version?: unknown }).version;
    return typeof v === 'string' ? v : '';
  } catch {
    return '';
  }
}

/** Why the start files in `dir` may not run as root, or '' when they are the release's as signed. */
export function handedWhy(dir: string, copy: string, key: string = RELEASE_KEY, minted: string = ownVersion()): string {
  const m = /^tomlin-(\d{1,4}(?:\.\d{1,6}){1,3})(?: \(\d{1,2}\))?$/.exec(copy);
  if (!m) return `"${copy}" is not the name of a copy sent to this stick`;
  if (!minted) return 'the version of the stick\'s own TOMLIN could not be read, so no copy sent to it is trusted';
  if (newer(minted, m[1])) return `${copy} is older than the stick's own TOMLIN ${minted}: an older copy's start files are not run as root`;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(join(dir, STICK_FILES), 'utf8'));
  } catch {
    return `${copy} has no signed list of its files (it came from an older TOMLIN, or the list is damaged)`;
  }
  const list = checkStickList(raw, m[1], key);
  if (typeof list === 'string') return list;
  const signed = new Map(list.files.map(f => [f.path, f.sha]));
  const names = readdirSync(dir).filter(n => n !== STICK_FILES);
  if (!names.includes('start.sh')) return `${copy} carries no start.sh`;
  for (const n of names) {
    const want = signed.get(`tools/usbnode/${n}`);
    const got = createHash('sha256').update(readFileSync(join(dir, n))).digest('hex');
    if (want !== got) return `${n} in ${copy} is not the release's as signed`;
  }
  return '';
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const why = handedWhy(process.argv[2] ?? '', process.argv[3] ?? '');
  if (why) {
    console.log(why);
    process.exitCode = 1;
  }
}
