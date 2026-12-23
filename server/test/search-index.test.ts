import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SearchIndex } from '../vault/search.ts';
import { VaultFs } from '../vault/vault-fs.ts';

// The size the search view is specified for: 5,000 notes.
const NOTES = 5000;
const WORDS = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet', 'kilo', 'lima', 'mike', 'november'];

let vaultDir = '';
let index: SearchIndex;

function body(n: number): string {
  const lines: string[] = [`# Note ${n}`, ''];
  for (let i = 0; i < 40; i++) lines.push(`${WORDS[(n + i) % WORDS.length]} ${WORDS[(n * 7 + i) % WORDS.length]} line ${i} of note ${n} with some more text to make it a sentence.`);
  if (n % 500 === 0) lines.push('The rare İstanbul needle is here.');
  return lines.join('\n');
}

beforeAll(async () => {
  vaultDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hakdoc-index-')));
  for (let folder = 0; folder < 50; folder++) await fs.mkdir(path.join(vaultDir, `Folder ${folder}`));
  const writes: Array<Promise<void>> = [];
  for (let n = 0; n < NOTES; n++) writes.push(fs.writeFile(path.join(vaultDir, `Folder ${n % 50}`, `Note ${n}.md`), body(n)));
  await Promise.all(writes);
  index = new SearchIndex(new VaultFs(vaultDir));
  // The first question reads the vault; it is asked once per server start.
  await index.lookup(['warm']);
}, 120_000);

afterAll(async () => {
  await fs.rm(vaultDir, { recursive: true, force: true });
});

describe('search index on a 5,000-note vault', () => {
  it('answers a word query from memory, far below a second', async () => {
    const started = performance.now();
    const found = await index.lookup(['istanbul', 'needle']);
    const elapsed = performance.now() - started;
    expect(found.indexed).toBe(NOTES);
    expect(found.files).toHaveLength(NOTES / 500);
    expect(found.files.every(([, mask]) => mask === 0b11)).toBe(true);
    expect(elapsed).toBeLessThan(400);
  });

  it('answers a word that is in every note just as well', async () => {
    const started = performance.now();
    const found = await index.lookup(['sentence', 'absent-word']);
    const elapsed = performance.now() - started;
    expect(found.files).toHaveLength(NOTES);
    expect(found.files.every(([, mask]) => mask === 0b01)).toBe(true);
    expect(elapsed).toBeLessThan(400);
  });

  it('picks up a change it was told about without reading the vault again', async () => {
    const target = path.join(vaultDir, 'Folder 3', 'Note 3.md');
    await fs.writeFile(target, 'only a platypus now');
    index.noteChange({ event: 'modify', path: 'Folder 3/Note 3.md', stat: { type: 'file' } });
    const started = performance.now();
    const found = await index.lookup(['platypus']);
    expect(found.files).toEqual([['Folder 3/Note 3.md', 1]]);
    expect(performance.now() - started).toBeLessThan(200);
  });
});
