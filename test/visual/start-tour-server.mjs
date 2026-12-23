// Starts the built server for the tour on a throwaway vault: the fixture vault plus the tour's own
// notes (tour-vault.mjs), under a name a person would give a vault.
import { cp, mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import files from './tour-vault.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const base = await realpath(await mkdtemp(path.join(tmpdir(), 'hakdoc-tour-')));
const vault = path.join(base, 'Field notes');
await cp(path.join(root, 'test/fixtures/vault'), vault, { recursive: true });
for (const [name, text] of Object.entries(files)) {
  const target = path.join(vault, name);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, text);
}

process.env.HAKDOC_PORT = process.argv[2] ?? '14708';
process.env.HAKDOC_HOST = '127.0.0.1';
process.env.HAKDOC_VAULT = vault;
process.env.HAKDOC_DATA_DIR = path.join(base, 'data');
await mkdir(process.env.HAKDOC_DATA_DIR, { recursive: true });
console.log(`[tour] vault copy at ${vault}`);
await import(path.join(root, 'dist/server/index.mjs'));
