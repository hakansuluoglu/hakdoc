// Runs the conformance suite and then refreshes the generated part of the report, whatever the
// outcome of the run. Arguments are passed on to Playwright:
//   npm run conformance -- kanban --project phone
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const resultsDir = path.join(root, 'test-results/conformance');
const args = process.argv.slice(2);
const partial = args.length > 0;
const run = new Date().toISOString();

// A full run starts from nothing, so a scenario that is skipped this time cannot show an old result.
if (!partial && fs.existsSync(resultsDir)) {
  for (const name of fs.readdirSync(resultsDir)) if (name.endsWith('.json')) fs.rmSync(path.join(resultsDir, name));
}
const playwright = spawnSync('npx', ['playwright', 'test', '-c', 'test/conformance/playwright.config.ts', ...args], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, HAKDOC_CONFORMANCE_RUN: run },
});
// After a partial run only the scenarios that ran are rewritten in the report; the others keep the
// tables of the run they came from.
const report = spawnSync(process.execPath, [path.join(root, 'tools/conformance/report.mjs'), '--run', run, ...(partial ? ['--partial'] : [])], { cwd: root, stdio: 'inherit' });
process.exit(playwright.status ?? report.status ?? 1);
