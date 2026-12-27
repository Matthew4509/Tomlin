// Test switches: TOMLIN_* and BRIDGE_* environment names with _TEST_ or _FAKE_ in them make a part play a stand-in
// (a plain vault, a test curl, a made-up reading). One left set by accident would quietly change every later run, so the
// Bridge names every one that is set: once in the log at its start, and on its About page.
'use strict';

/** The names of the test switches set in env, sorted. */
function testSwitches(env = process.env) {
  return Object.keys(env).filter(k => /^(TOMLIN|BRIDGE)_/i.test(k) && /_(TEST|FAKE)_/i.test(k) && env[k] !== undefined && env[k] !== '').sort();
}

/** The one warning line, or '' when none is set. */
function switchesWarning(env = process.env) {
  const on = testSwitches(env);
  return on.length ? 'Test switches are set, so parts of the Bridge use stand-ins: ' + on.join(', ') + '. Remove them from the environment unless you are testing.' : '';
}

module.exports = { testSwitches, switchesWarning };
