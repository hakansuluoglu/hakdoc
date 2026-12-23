// Runs the conformance suite and then refreshes the generated part of the report, whatever the
// outcome of the run. Arguments are passed on to Playwright:
//   npm run conformance -- kanban --project phone
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const playwright = spawnSync('npx', ['playwright', 'test', '-c', 'test/conformance/playwright.config.ts', ...process.argv.slice(2)], { cwd: root, stdio: 'inherit' });
const partial = process.argv.length > 2;
// A partial run leaves the other scenarios' results as they were; the report says which run each came from.
const report = spawnSync(process.execPath, [path.join(root, 'tools/conformance/report.mjs'), ...(partial ? ['--partial'] : [])], { cwd: root, stdio: 'inherit' });
process.exit(playwright.status ?? report.status ?? 1);
