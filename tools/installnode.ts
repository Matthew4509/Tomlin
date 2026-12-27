// Run by the installer on a PC with Debian installed, from the install stick:
//   node tools/installnode.ts <the stick's tomlin/tomlin-node.json> <this PC's tomlin-node.json to write> [name]
// Writes this PC's own node config (src/installnode.ts): its own identity, the admin's public key, and the stick's
// voucher. Readable by root only (it holds this PC's private key). An existing one is kept: running it twice changes
// nothing, and a PC already approved keeps its identity.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { installedConfig } from '../src/installnode.ts';

const [from, to, name] = process.argv.slice(2);
if (!from || !to) {
  console.error('Usage: node tools/installnode.ts <stick tomlin-node.json> <PC tomlin-node.json> [name]');
  process.exit(2);
}
if (existsSync(to)) {
  console.log(`This PC has its node identity already (${to}): kept.`);
  process.exit(0);
}
let raw: unknown;
try {
  let text = readFileSync(from, 'utf8');
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  raw = JSON.parse(text);
} catch (e) {
  console.error(`Could not read ${from}: ${(e as Error).message}`);
  process.exit(1);
}
const got = installedConfig(raw, name || hostname());
if ('error' in got) {
  console.error(`Not installed: ${got.error}.`);
  process.exit(1);
}
writeFileSync(to, JSON.stringify(got, null, 2), { mode: 0o600 });
console.log(`This PC is "${got.name}", vouched for by its install stick. Approve it on "${got.admin}" (Settings, Add another PC, Find PCs on my network), then press Add.`);
