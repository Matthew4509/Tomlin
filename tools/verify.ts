// One "is this copy sound?" command (S5): the syntax check, both type checks, the lint, then every test (the app's and
// the Bridge's), stopping at the first that fails. Every step runs on the Node that runs this file (process.execPath),
// so run it with TOMLIN's own Node 24 where another Node is on the PATH:
//   "runtime\node\node.exe" tools/verify.ts        or        npm run verify
// The pre-push hook in tools/hooks runs it (see the README's maker section for how to turn the hook on).
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const tsc = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
const STEPS: [string, string[]][] = [
  ['Syntax check', ['tools/check-syntax.ts']],
  ['Type check (server)', [tsc, '-p', 'tsconfig.json']],
  ['Type check (page)', [tsc, '-p', 'tsconfig.page.json']],
  ['Lint', ['tools/lint.ts']],
  ['Tests', ['--test', 'test/*.test.ts', 'test/bridge/*.test.js']],
];

for (const [name, args] of STEPS) {
  console.log(`\n== ${name}`);
  const started = Date.now();
  const r = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit' });
  const took = Math.round((Date.now() - started) / 1000);
  if (r.status !== 0) {
    console.error(`\nVerify stopped: ${name} failed (${r.error ? r.error.message : `exit ${r.status}`}, ${took} s).`);
    process.exit(1);
  }
  console.log(`== ${name}: passed (${took} s)`);
}
console.log(`\nVerify passed on Node ${process.version}.`);
