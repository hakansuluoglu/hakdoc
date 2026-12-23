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
    console.log(`[search index] two rare words over ${NOTES} notes: ${elapsed.toFixed(1)} ms`);
    // Generous on purpose: the machine running the suite is shared. The log line has the real figure.
    expect(elapsed).toBeLessThan(1000);
  });

  it('answers a word that is in every note just as well', async () => {
    const started = performance.now();
    const found = await index.lookup(['sentence', 'absent-word']);
    const elapsed = performance.now() - started;
    expect(found.files).toHaveLength(NOTES);
    expect(found.files.every(([, mask]) => mask === 0b01)).toBe(true);
    console.log(`[search index] a word in every note: ${elapsed.toFixed(1)} ms`);
    expect(elapsed).toBeLessThan(1000);
  });

  it('notices a change nobody reported, without making a question wait for the comparison', async () => {
    const eager = new SearchIndex(new VaultFs(vaultDir), { resyncAfterMs: 0 });
    await eager.lookup(['warm']);
    await eager.settled();
    await fs.writeFile(path.join(vaultDir, 'Folder 9', 'Unannounced.md'), 'a quokka appears');
    // Answered from what is in memory: the comparison with the disk only starts here.
    const started = performance.now();
    expect((await eager.lookup(['quokka'])).files).toEqual([]);
    const answered = performance.now() - started;
    await eager.settled();
    expect((await eager.lookup(['quokka'])).files).toEqual([['Folder 9/Unannounced.md', 1]]);
    await eager.settled();
    console.log(`[search index] answer while a comparison with the disk runs: ${answered.toFixed(1)} ms`);
  });

  it('names the notes it does not cover, so the client reads them instead of ruling them out', async () => {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hakdoc-index-skip-')));
    try {
      const big = `a zebra\n${'x'.repeat(2 * 1024 * 1024)}`;
      await fs.writeFile(path.join(dir, 'Small.md'), 'a zebra');
      await fs.writeFile(path.join(dir, 'Big.md'), big);
      await fs.writeFile(path.join(dir, 'Locked.md'), 'a zebra behind a lock');
      await fs.chmod(path.join(dir, 'Locked.md'), 0o000);
      const own = new SearchIndex(new VaultFs(dir));
      const first = await own.lookup(['zebra']);
      expect(first.files).toEqual([['Small.md', 1]]);
      expect([...first.skipped].sort()).toEqual(['Big.md', 'Locked.md']);

      // A note that grows past the limit leaves the index and joins the list; one that shrinks comes back.
      await fs.writeFile(path.join(dir, 'Small.md'), big);
      own.noteChange({ event: 'modify', path: 'Small.md', stat: { type: 'file' } });
      await fs.writeFile(path.join(dir, 'Big.md'), 'a zebra, smaller now');
      own.noteChange({ event: 'modify', path: 'Big.md', stat: { type: 'file' } });
      await fs.chmod(path.join(dir, 'Locked.md'), 0o644);
      own.noteChange({ event: 'modify', path: 'Locked.md', stat: { type: 'file' } });
      const second = await own.lookup(['zebra']);
      expect([...second.files].sort()).toEqual([['Big.md', 1], ['Locked.md', 1]]);
      expect(second.skipped).toEqual(['Small.md']);

      // A note that is gone is not named either, whether the change was reported or found by a walk.
      await fs.rm(path.join(dir, 'Small.md'));
      own.noteChange({ event: 'delete', path: 'Small.md' });
      expect((await own.lookup(['zebra'])).skipped).toEqual([]);
      await fs.writeFile(path.join(dir, 'Huge.md'), big);
      own.invalidate();
      expect((await own.lookup(['zebra'])).skipped).toEqual(['Huge.md']);
      await fs.rm(path.join(dir, 'Huge.md'));
      own.invalidate();
      expect((await own.lookup(['zebra'])).skipped).toEqual([]);
    } finally {
      await fs.chmod(path.join(dir, 'Locked.md'), 0o644).catch(() => undefined);
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('picks up a change it was told about without reading the vault again', async () => {
    const target = path.join(vaultDir, 'Folder 3', 'Note 3.md');
    await fs.writeFile(target, 'only a platypus now');
    index.noteChange({ event: 'modify', path: 'Folder 3/Note 3.md', stat: { type: 'file' } });
    const started = performance.now();
    const found = await index.lookup(['platypus']);
    expect(found.files).toEqual([['Folder 3/Note 3.md', 1]]);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('lets the server answer other requests while it scans the vault', async () => {
    // Nothing left to read from the disk: what is measured below is the scan alone.
    await index.lookup(['warm']);
    await index.settled();
    let done = false;
    let turns = 0;
    const tick = (): void => {
      if (done) return;
      turns++;
      setImmediate(tick);
    };
    const answer = index.lookup(['absent-one', 'absent-two', 'absent-three']).finally(() => {
      done = true;
    });
    setImmediate(tick);
    expect((await answer).files).toEqual([]);
    // Each turn of the event loop is a moment a save, a file read or a websocket message is served in.
    expect(turns).toBeGreaterThan(1);
  });
});
