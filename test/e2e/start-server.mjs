// Starts the built server on a fresh copy of the fixture vault. Used by Playwright's webServer.
import { cp, mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const vault = await realpath(await mkdtemp(path.join(tmpdir(), 'hakdoc-e2e-vault-')));
await cp(path.join(root, 'test/fixtures/vault'), vault, { recursive: true });

process.env.HAKDOC_PORT = process.argv[2] ?? '14388';
process.env.HAKDOC_HOST = '127.0.0.1';
process.env.HAKDOC_VAULT = vault;
process.env.HAKDOC_DATA_DIR = await realpath(await mkdtemp(path.join(tmpdir(), 'hakdoc-e2e-data-')));
// Lets conformance tests reach a local stub of the plugin registry through the request proxy.
process.env.HAKDOC_PROXY_ALLOW ??= '127.0.0.1,localhost';
console.log(`[e2e] vault copy at ${vault}`);
await import(path.join(root, 'dist/server/index.mjs'));
