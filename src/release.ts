// Updates from git (This PC: models and updates, Update this install, Check for updates): the newest GitHub Release of TOMLIN's repo
// (package.json `repository`) carries tomlin-<version>.zip and its signature beside it, tomlin-<version>.zip.sig, made
// by npm run pack with the release key (tools/sign.ts). That key never ships: TOMLIN carries only its public half,
// below, and a downloaded zip whose signature does not match it is never opened. A zip picked by hand (Update via zip) is
// checked too, with its .sig picked beside it; a missing or failing one is a warning the person may override (Install
// anyway), so an offline PC can still be updated from a copy. Plain parts here, tested in test/release.test.ts; the
// server's doors are in src/server/selfupdate.ts.
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { isVersion } from './update.ts';

/** The release key's public half (Ed25519, SPKI, base64). */
export const RELEASE_KEY = 'MCowBQYDK2VwAyEAAtaiE1qxqj+7KXlKW98yF5F8i2+L2ZYoOGy3DwUdtnU=';
const keyOf = (spki: string) => createPublicKey({ key: Buffer.from(spki, 'base64'), format: 'der', type: 'spki' });

/**
 * "owner/name" of the GitHub repo in package.json's `repository` ("https://github.com/owner/name.git", or the object
 * npm writes), or in TOMLIN_RELEASE_REPO; null when it names no GitHub repo.
 */
export function repoOf(raw: unknown): string | null {
  const url = String((raw as { url?: unknown })?.url ?? raw ?? '').trim();
  const m = /^(?:git\+)?(?:https:\/\/github\.com\/|github:)?([A-Za-z0-9-]{1,39}\/[\w.-]{1,100}?)(?:\.git)?\/?$/.exec(url);
  return m ? m[1] : null;
}

/** What is signed: the version and the zip's SHA-256, so a signature fits one zip of one version only. */
export const signedText = (version: string, sha256: string) => `TOMLIN release ${version}\nsha256 ${sha256}\n`;

/** The public half (SPKI, base64) of a private key in PEM. */
export const publicOf = (privatePem: string) => createPublicKey(createPrivateKey(privatePem)).export({ type: 'spki', format: 'der' }).toString('base64');

/** The .sig file beside a release zip. `key` names the public half it was made with (so a new key can be told apart). */
export interface ReleaseSig { version: string; sha256: string; key?: string; signature: string }

export function signRelease(privatePem: string, version: string, sha256: string): ReleaseSig {
  const signature = sign(null, Buffer.from(signedText(version, sha256)), createPrivateKey(privatePem)).toString('base64');
  return { version, sha256, key: publicOf(privatePem), signature };
}

function verifies(spki: string, version: string, sha256: string, signature: string): boolean {
  try {
    return verify(null, Buffer.from(signedText(version, sha256.toLowerCase())), keyOf(spki), Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}

/**
 * Why a signature does not pass, each with a code the page uses ('' when it passes):
 *   none     no signature came with it               format   it is not a signature file TOMLIN makes
 *   version  it is for another version               changed  the zip is not the one that was signed
 *   newkey   whole, but made with a key this TOMLIN does not carry: anyone can make one, so it counts for no more than bad
 *   bad      it does not check out with any key it names
 */
export type SigCode = '' | 'none' | 'format' | 'version' | 'changed' | 'newkey' | 'bad';

export function zipCheck(raw: unknown, version: string, sha256: string, key: string = RELEASE_KEY): { code: SigCode; why: string } {
  if (raw == null) return { code: 'none', why: 'no signature came with it' };
  const s = (typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  if (typeof s.signature !== 'string' || typeof s.sha256 !== 'string' || typeof s.version !== 'string') return { code: 'format', why: 'its signature file is not one TOMLIN makes' };
  if (s.version !== version) return { code: 'version', why: `its signature is for TOMLIN ${s.version.slice(0, 20)}, not ${version}` };
  if (s.sha256.toLowerCase() !== sha256.toLowerCase()) return { code: 'changed', why: 'the zip that came is not the one that was signed (it was changed, or cut short)' };
  if (verifies(key, version, sha256, s.signature)) return { code: '', why: '' };
  if (typeof s.key === 'string' && s.key !== key && verifies(s.key, version, sha256, s.signature)) return { code: 'newkey', why: 'it is signed with a key this TOMLIN does not know, not the TOMLIN release key' };
  return { code: 'bad', why: 'its signature was not made with the TOMLIN release key, so it was not opened' };
}

/** Why a downloaded zip may not be opened ('' when it may). */
export const sigWhy = (raw: unknown, version: string, sha256: string, key: string = RELEASE_KEY) => zipCheck(raw, version, sha256, key).why;

/**
 * The .sig picked with a zip, as the page sends it (header x-tomlin-sig: the file's text in base64): parsed, null when
 * none came, or 'bad' when it is not JSON (it then checks as `format`).
 */
export function sigOf(header: unknown): unknown {
  if (typeof header !== 'string' || !header) return null;
  try {
    return JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
  } catch {
    return 'bad';
  }
}

/** What the person is told about a signature that does not pass, for a zip picked by hand (Update via zip). */
/**
 * Whether a checked zip may be installed (Update now), and if not why: a download from GitHub never without its
 * signature; a hand-picked zip whose signature failed only with Install anyway; and, while an app lock is set, Install
 * anyway only with the app lock PIN (or password) typed with it: a program on this PC could otherwise press it.
 * `pinCheck` is the app lock's own check (src/server/locks.ts appPinCheck: wrong tries count there). Null: it may.
 */
export async function installRefusal(o: { code: SigCode; source: 'file' | 'git'; anyway: unknown; lockOn: boolean; pin: unknown; pinCheck: (pin: unknown) => Promise<{ ok: true } | { status: number; error: string }> }): Promise<{ status: number; error: string; needPin?: true } | null> {
  if (!o.code) return null;
  if (o.source !== 'file') return { status: 409, error: 'A download from GitHub is never installed without its signature.' };
  if (o.anyway !== true) return { status: 409, error: `This zip is not signed by TOMLIN's maker: ${WARN[o.code]} Press Install anyway only if you trust where it came from.` };
  if (!o.lockOn) return null;
  const ok = await o.pinCheck(o.pin);
  if ('ok' in ok) return null;
  return { status: ok.status, error: ok.status === 403 ? 'A zip that is not signed by TOMLIN\'s maker is installed only with the app lock PIN (or password) typed with Install anyway. Nothing was changed.' : ok.error, needPin: true };
}

export const WARN: Record<Exclude<SigCode, ''>, string> = {
  none: 'There is no signature with it (tomlin-<version>.zip.sig, picked together with the zip).',
  format: 'The signature picked with it is not one TOMLIN\'s maker makes.',
  version: 'The signature picked with it is for another version.',
  changed: 'The zip was changed after it was signed (or the download was cut short).',
  newkey: 'It is signed with a key this TOMLIN does not know, not TOMLIN\'s release key. Anyone can make such a key, so it says nothing about who made the zip.',
  bad: 'Its signature was not made with TOMLIN\'s release key.',
};

/** The newest release, as Check for updates shows it. */
export interface Latest {
  version: string;
  tag: string;
  published: string;
  /** The release's own words, first lines only. */
  notes: string;
  zip: { name: string; url: string; bytes: number };
  sig: { url: string };
}

/** Only GitHub's own download addresses are followed (a release's assets live there); a test's stand-in names its own. */
const fromBase = (url: unknown, base: string) => typeof url === 'string' && url.startsWith(base) && url.length < 600;

/** Check for updates's answer when the repo has no release at all (GitHub's 404 for releases/latest): what to do instead. */
export const noRelease = (repo: string, version: string): string =>
  `There is no release of TOMLIN on GitHub yet (github.com/${repo}). This PC runs ${version}. To update by hand: Update via zip with a tomlin-<version>.zip and its .zip.sig copied from another PC, or unzip that zip and run its Install TOMLIN.cmd.`;

/**
 * A line of the release notes as plain words, as the page shows them: the marks GitHub turns into headings, lists,
 * quotes, bold, code and links are taken off ("## What is new" reads "What is new").
 */
export const plainLine = (line: string): string =>
  line.trim().replace(/^(#{1,6}\s+|[-*+]\s+|>\s*|\d{1,3}\.\s+)/, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*\*|__|`/g, '').trim();

/**
 * Why a download stopped, in plain words. Node.js says only "terminated" or "fetch failed" when the connection is cut
 * part way, which tells a person nothing.
 */
export function stoppedWhy(e: unknown): string {
  const err = (e ?? {}) as { name?: unknown; message?: unknown; code?: unknown; cause?: { code?: unknown } };
  const message = String(err.message ?? '').replace(/\.$/, '');
  const code = String(err.code ?? err.cause?.code ?? '');
  if (code === 'ENOSPC') return 'the disk is full';
  if (err.name === 'TimeoutError') return 'it took more than 30 minutes';
  if (message === 'terminated' || message === 'fetch failed' || /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|ENOTFOUND|EAI_AGAIN|UND_ERR_\w+)$/.test(code)) return 'the connection was cut part way (the internet dropped, or GitHub stopped sending)';
  return message || 'no reason was given';
}

/**
 * GitHub's answer for the newest release -> what to download, or why there is nothing to take: no version in its tag
 * ("v2.0.56" or "2.0.56"), or the zip or its .sig not attached.
 */
export function latestOf(raw: unknown, base = 'https://github.com/'): Latest | string {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const tag = String(r.tag_name ?? '');
  const version = tag.replace(/^v/i, '');
  if (!isVersion(version)) return `the newest release on GitHub (${tag || 'no tag'}) does not name a TOMLIN version`;
  const assets = Array.isArray(r.assets) ? (r.assets as Record<string, unknown>[]) : [];
  const name = `tomlin-${version}.zip`;
  const zip = assets.find(a => a.name === name);
  const sig = assets.find(a => a.name === `${name}.sig`);
  if (!zip || !fromBase(zip.browser_download_url, base)) return `TOMLIN ${version} is on GitHub, but its ${name} is not attached to the release yet`;
  if (!sig || !fromBase(sig.browser_download_url, base)) return `TOMLIN ${version} is on GitHub, but its signature (${name}.sig) is not attached, so it cannot be checked`;
  const notes = String(r.body ?? '').replace(/\r/g, '').split('\n').map(plainLine).filter(Boolean).slice(0, 4).join(' ').slice(0, 400);
  return { version, tag, published: String(r.published_at ?? ''), notes, zip: { name, url: String(zip.browser_download_url), bytes: Math.max(0, Number(zip.size) || 0) }, sig: { url: String(sig.browser_download_url) } };
}
