// Runs the browser tests one spec file at a time. Each file gets its own server and its own
// throwaway copy of the fixture vault (playwright.config.ts starts them per invocation), so what
// one file leaves behind (installed plugins, settings, a saved layout) cannot fail another.
//   node tools/e2e/run-all.mjs                 every spec, both profiles
//   node tools/e2e/run-all.mjs core-files ui   only these
//   node tools/e2e/run-all.mjs -- --project phone
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const split = args.indexOf('--');
const wanted = split === -1 ? args : args.slice(0, split);
const passOn = split === -1 ? [] : args.slice(split + 1);
const all = fs.readdirSync(path.join(root, 'test/e2e')).filter((name) => name.endsWith('.spec.ts')).sort();
const specs = wanted.length ? all.filter((name) => wanted.some((want) => name.startsWith(want))) : all;
if (specs.length === 0) {
  console.error(`no spec matches ${wanted.join(', ')}`);
  process.exit(2);
}

const results = [];
for (const spec of specs) {
  const name = spec.replace(/\.spec\.ts$/, '');
  console.log(`\n=== ${spec}`);
  const started = Date.now();
  const run = spawnSync('npx', ['playwright', 'test', `e2e/${spec}`, `--output=test-results/e2e/${name}`, ...passOn], { cwd: root, stdio: 'inherit', env: process.env });
  results.push({ spec, status: run.status ?? 1, seconds: Math.round((Date.now() - started) / 1000) });
}

console.log('\n=== summary');
for (const result of results) console.log(`${result.status === 0 ? 'pass' : 'FAIL'}  ${result.spec}  (${result.seconds}s)`);
process.exit(results.some((result) => result.status !== 0) ? 1 : 0);
