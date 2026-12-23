// Starts the built server on a vault folder the conformance harness prepared.
// Usage: node tools/conformance/start-server.mjs <port> <vault dir> <data dir>
// The harness spawns one server per scenario so that every plugin gets a fresh vault.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const [port, vault, dataDir] = process.argv.slice(2);
if (!port || !vault || !dataDir) {
  console.error('usage: start-server.mjs <port> <vault dir> <data dir>');
  process.exit(2);
}

process.env.HAKDOC_PORT = port;
process.env.HAKDOC_HOST = '127.0.0.1';
process.env.HAKDOC_VAULT = vault;
process.env.HAKDOC_DATA_DIR = dataDir;
// Nothing in a conformance run may reach a model or any other outside service.
delete process.env.ANTHROPIC_API_KEY;
delete process.env.HAKDOC_PROXY_ALLOW;
await import(path.join(root, 'dist/server/index.mjs'));
