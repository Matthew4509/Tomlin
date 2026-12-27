// The network door for the RAM test and the kernel's memory errors (src/ramtest.ts, src/ramwatch.ts): a Linux node only,
// for a host link (never a guest). { action: 'state' } says the test as it is and what the kernel reported; 'start'
// { gb?, passes? } tests a bounded part of the free memory, never while this PC works; 'stop' ends it.
import { freemem, totalmem } from 'node:os';
import { testBytes } from '../../ramtest.ts';
import { ramWatchLineNow } from '../../ramwatch.ts';
import { hostLog } from '../../pclog.ts';
import { ramTester } from '../ramnode.ts';
import type { Door } from './door.ts';

export const ramTest: Door = async (c, n) => {
  const { res, body, guest } = c;
  const { workerJson } = n;
  const name = n.shareState.name;
  if (process.platform !== 'linux' || !n.usbStick) return workerJson(res, 404, { error: `"${name}" is not a Linux node: TOMLIN's RAM test is not on Windows (Windows Memory Diagnostic, mdsched, tests it there).`, windows: process.platform === 'win32' });
  if (guest) return workerJson(res, 403, { error: 'a guest pass does not test this PC\'s memory.' });
  const t = ramTester();
  if (!t) return workerJson(res, 404, { error: `"${name}" cannot run the RAM test.` });
  const action = typeof body.action === 'string' ? body.action : 'state';
  if (action === 'stop') {
    t.stop(`stopped from ${hostLog(c.who)}`);
    return workerJson(res, 200, { test: t.state() });
  }
  if (action === 'start') {
    const gb = typeof body.gb === 'number' ? body.gb : null;
    const bytes = testBytes({ available: freemem(), total: totalmem(), askedGb: gb });
    if (!bytes) return workerJson(res, 409, { error: `too little memory is free on "${name}" to test (free its memory first: More, Free its memory).` });
    const r = await t.start(bytes, typeof body.passes === 'number' ? body.passes : 1);
    if (!r.ok) return workerJson(res, 409, { error: r.error });
    return workerJson(res, 200, { test: r.view });
  }
  if (action !== 'state') return workerJson(res, 400, { error: 'no such RAM test action.' });
  const w = await ramWatchLineNow('asked from the admin PC');
  return workerJson(res, 200, { test: t.state(), watch: w?.text ?? '', watchWarn: w?.warn === true });
};
