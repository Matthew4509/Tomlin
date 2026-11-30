// Mint's rules (2.2.5): no cluster or unencrypted-links ticks at Mint, since every stick may do both from the start and
// its admin changes either later over the link; a Mint that finishes well is said in a pop-up.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STICK_ALLOW } from '../src/usbnode.ts';

const page = readFileSync(new URL('../public/usb.js', import.meta.url), 'utf8');
const server = readFileSync(new URL('../src/server/usb.ts', import.meta.url), 'utf8');

test('Mint asks neither about a cluster nor about unencrypted links: every stick may do both', () => {
  assert.doesNotMatch(page, /usb-lend|usb-plain/);
  assert.equal(STICK_ALLOW.lend, true);
  assert.match(server, /const allow = cleanAllow\(\{ \.\.\.STICK_ALLOW \}\);/);
  assert.match(server, /plainLinks: true, version: VERSION/);
});

test('a Mint that finishes well says so in a pop-up, once, and a stopped one does not', () => {
  assert.ok(page.includes("if (!mint.error) alert('Usb has been updated\\nit is now ready to be used');"));
  assert.match(page, /if \(mint && !mint\.done\) usbUi\.minting = true;/);
});
