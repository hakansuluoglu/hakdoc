import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { extractMetadata } from '@shared/markdown/metadata.ts';
import { CACHE_DB_VERSION, CacheStore } from './cache-store';
import { MetadataCache } from './metadata-cache';
import { InlineParseBackend } from './parse-backend';
import { hashText } from './sha256';
import { createFakeApp, settled, type FakeVault } from './testing';

let counter = 0;
const freshId = (): string => `persist${(counter += 1).toString(16).padStart(9, '0')}`;

/** A session: a new app and cache over a new vault object, as after a page load. */
function session(appId: string, fill: (vault: FakeVault) => void, options: { readMany?: boolean } = {}) {
  const made = createFakeApp({ appId, ...options });
  const cache = new MetadataCache(made.app);
  cache.parseBackend = new InlineParseBackend();
  fill(made.vault);
  const events: string[] = [];
  cache.on('changed', (file) => events.push(`changed ${file.path}`));
  cache.on('resolve', (file) => events.push(`resolve ${file.path}`));
  cache.on('resolved', () => events.push('resolved'));
  return { ...made, cache, events };
}

function dump(appId: string): Promise<{ file: Record<string, unknown>; metadata: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(`${appId}-cache`);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const out = { file: {} as Record<string, unknown>, metadata: {} as Record<string, unknown> };
      const tx = db.transaction(['file', 'metadata'], 'readonly');
      for (const name of ['file', 'metadata'] as const) {
        const store = tx.objectStore(name);
        const keys = store.getAllKeys();
        const values = store.getAll();
        values.onsuccess = () => keys.result.forEach((key, index) => (out[name][key as string] = values.result[index]));
      }
      tx.oncomplete = () => {
        db.close();
        resolve(out);
      };
    };
  });
}

const NOTES: Array<[path: string, text: string, mtime: number]> = [
  ['Home.md', '---\naliases: [Start]\n---\n# Home\n[[Alpha]] and [[Missing]] ![[pic.png]] #tag\n\n- [ ] task ^t1\n', 100],
  ['Notes/Alpha.md', '# Alpha\n\nBack to [[Home#Home]].[^1]\n\n[^1]: note\n', 200],
  ['Notes/Copy of Alpha.md', '# Alpha\n\nBack to [[Home#Home]].[^1]\n\n[^1]: note\n', 300],
  ['Empty.md', '', 400],
];

function fill(vault: FakeVault): void {
  for (const [path, text, mtime] of NOTES) vault.add(path, text, mtime);
  vault.add('pic.png', 'png', 500);
}

describe('persisted cache', () => {
  it('stores path → {mtime, size, hash} and hash → compact metadata, sharing identical contents', async () => {
    const appId = freshId();
    const first = session(appId, fill);
    await first.cache.initialize();
    await first.cache.flushPersisted();

    const db = await dump(appId);
    expect(Object.keys(db.file).sort()).toEqual(NOTES.map(([path]) => path).sort());
    const alpha = hashText(NOTES[1]![1]);
    expect(db.file['Notes/Alpha.md']).toEqual({ mtime: 200, size: NOTES[1]![1].length, hash: alpha });
    expect(db.file['Notes/Copy of Alpha.md']).toEqual({ mtime: 300, size: NOTES[2]![1].length, hash: alpha });
    // Four notes, three distinct contents.
    expect(Object.keys(db.metadata)).toHaveLength(3);
    const record = db.metadata[alpha] as Record<string, unknown>;
    expect(record.v).toBe(1);
    expect((record.headings as Array<Record<string, unknown>>)[0]).toEqual({ pos: [0, 0, 0, 0, 7, 7], heading: 'Alpha', level: 1 });
    expect(JSON.stringify(record)).not.toContain('position');
    expect(first.cache.getCache('Notes/Alpha.md')).toBe(first.cache.getCache('Notes/Copy of Alpha.md'));
  });

  it('a warm start reads no file, fires no changed, and answers exactly as the cold start did', async () => {
    const appId = freshId();
    const cold = session(appId, fill);
    await cold.cache.initialize();
    await cold.cache.flushPersisted();
    expect(cold.vault.reads.sort()).toEqual(NOTES.map(([path]) => path).sort());

    const warm = session(appId, fill);
    await warm.cache.initialize();

    expect(warm.vault.reads).toEqual([]);
    expect(warm.events.filter((line) => line.startsWith('changed'))).toEqual([]);
    // Links are resolved for every note all the same, and `resolved` closes the pass.
    expect(warm.events.filter((line) => line.startsWith('resolve ')).sort()).toEqual(NOTES.map(([path]) => `resolve ${path}`).sort());
    expect(warm.events[warm.events.length - 1]).toBe('resolved');
    expect(warm.cache.initialized).toBe(true);
    expect(warm.cache.indexProgress).toEqual({ phase: 'done', done: 4, total: 4, cached: 4 });
    expect(warm.cache.firstPassStats).toMatchObject({ cached: 4, parsed: 0 });

    for (const [path, text] of NOTES) {
      expect(warm.cache.getCache(path), path).toEqual(extractMetadata(text));
      expect(warm.cache.getCache(path), path).toEqual(cold.cache.getCache(path));
    }
    expect(warm.cache.resolvedLinks).toEqual(cold.cache.resolvedLinks);
    expect(warm.cache.unresolvedLinks).toEqual(cold.cache.unresolvedLinks);
    expect(warm.cache.fileCache).toEqual(cold.cache.fileCache);
    expect(warm.cache.getCache('Notes/Alpha.md')).toBe(warm.cache.getCache('Notes/Copy of Alpha.md'));
  });

  it('re-parses only what changed while the app was closed, and forgets what is gone', async () => {
    const appId = freshId();
    const cold = session(appId, fill);
    await cold.cache.initialize();
    await cold.cache.flushPersisted();
    const goneHash = hashText(NOTES[0]![1]);

    const next = session(appId, (vault) => {
      // Home.md was deleted; Alpha has new content and a new mtime; one note is new.
      vault.add('Notes/Alpha.md', '# Alpha two\n[[Empty]]', 250);
      vault.add('Notes/Copy of Alpha.md', NOTES[2]![1], 300);
      vault.add('Empty.md', '', 400);
      vault.add('New.md', '[[Alpha]]', 600);
    });
    await next.cache.initialize();
    expect(next.vault.reads.sort()).toEqual(['New.md', 'Notes/Alpha.md']);
    expect(next.events.filter((line) => line.startsWith('changed')).sort()).toEqual(['changed New.md', 'changed Notes/Alpha.md']);
    expect(next.cache.indexProgress).toEqual({ phase: 'done', done: 4, total: 4, cached: 2 });
    expect(next.cache.getCache('Notes/Alpha.md')?.headings?.[0]?.heading).toBe('Alpha two');
    expect(next.cache.getCache('Home.md')).toBeNull();

    await next.cache.flushPersisted();
    const db = await dump(appId);
    expect(Object.keys(db.file).sort()).toEqual(['Empty.md', 'New.md', 'Notes/Alpha.md', 'Notes/Copy of Alpha.md']);
    // The deleted note's metadata record went with it; the copy still holds the shared one.
    expect(db.metadata[goneHash]).toBeUndefined();
    expect(db.metadata[hashText(NOTES[2]![1])]).toBeDefined();
    expect(Object.keys(db.metadata)).toHaveLength(4);
  });

  it('same mtime but another size is stale', async () => {
    const appId = freshId();
    const cold = session(appId, (vault) => vault.add('A.md', 'one', 100));
    await cold.cache.initialize();
    await cold.cache.flushPersisted();
    const next = session(appId, (vault) => vault.add('A.md', 'one and more', 100));
    await next.cache.initialize();
    expect(next.vault.reads).toEqual(['A.md']);
  });

  it('keeps the stores current after the first pass: modify, rename, delete', async () => {
    const appId = freshId();
    const live = session(appId, fill);
    await live.cache.initialize();
    live.vault.change('Empty.md', 'no longer empty');
    live.vault.move('Notes/Alpha.md', 'Alpha.md');
    live.vault.remove('Home.md');
    await settled(live.cache);
    await live.cache.flushPersisted();

    const db = await dump(appId);
    expect(Object.keys(db.file).sort()).toEqual(['Alpha.md', 'Empty.md', 'Notes/Copy of Alpha.md']);
    expect((db.file['Empty.md'] as { hash: string }).hash).toBe(hashText('no longer empty'));
    expect(Object.keys(db.metadata).sort()).toEqual([hashText('no longer empty'), hashText(NOTES[1]![1])].sort());

    // And the next start adopts all of it.
    const next = session(appId, (vault) => {
      for (const [path, record] of Object.entries(db.file)) {
        const text = path === 'Empty.md' ? 'no longer empty' : NOTES[1]![1];
        vault.add(path, text, (record as { mtime: number }).mtime);
      }
    });
    await next.cache.initialize();
    expect(next.vault.reads).toEqual([]);
  });

  it('drops records written by another parser revision', async () => {
    const appId = freshId();
    // A database left behind by an older build: lower version, different stores.
    await new Promise<void>((resolve, reject) => {
      const open = indexedDB.open(`${appId}-cache`, CACHE_DB_VERSION - 1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore('file').put({ mtime: 100, size: 3, hash: hashText('one') }, 'A.md');
        open.result.createObjectStore('metadata').put({ v: 1, tags: [{ pos: [0, 0, 0, 0, 1, 1], tag: '#stale' }] }, hashText('one'));
        open.result.createObjectStore('legacy');
      };
      open.onsuccess = () => {
        open.result.close();
        resolve();
      };
      open.onerror = () => reject(open.error);
    });
    const next = session(appId, (vault) => vault.add('A.md', 'one', 100));
    await next.cache.initialize();
    expect(next.vault.reads).toEqual(['A.md']);
    expect(next.cache.getCache('A.md')?.tags).toBeUndefined();
  });

  it('recreates a database that a newer build wrote', async () => {
    const appId = freshId();
    await new Promise<void>((resolve) => {
      const open = indexedDB.open(`${appId}-cache`, CACHE_DB_VERSION + 5);
      open.onupgradeneeded = () => open.result.createObjectStore('other');
      open.onsuccess = () => {
        open.result.close();
        resolve();
      };
    });
    const store = await CacheStore.open(`${appId}-cache`);
    expect(store).not.toBeNull();
    store!.putFile('A.md', { mtime: 1, size: 1, hash: 'h' });
    await store!.flush();
    expect((await store!.load()).files.get('A.md')).toEqual({ mtime: 1, size: 1, hash: 'h' });
    store!.close();
  });

  it('works without IndexedDB, and when it breaks', async () => {
    expect(await CacheStore.open('x-cache', null)).toBeNull();
    const broken = { open: () => { throw new Error('SecurityError'); } } as unknown as IDBFactory;
    expect(await CacheStore.open('x-cache', broken)).toBeNull();

    const original = globalThis.indexedDB;
    vi.stubGlobal('indexedDB', broken);
    try {
      const made = session(freshId(), fill);
      await made.cache.initialize();
      expect(made.cache.initialized).toBe(true);
      expect(Object.keys(made.cache.resolvedLinks)).toHaveLength(4);
      made.vault.change('Empty.md', '[[Home]]');
      await settled(made.cache);
      expect(made.cache.resolvedLinks['Empty.md']).toEqual({ 'Home.md': 1 });
    } finally {
      vi.stubGlobal('indexedDB', original);
    }
  });

  it('reads the stores in pages', async () => {
    const appId = freshId();
    const store = (await CacheStore.open(`${appId}-cache`))!;
    for (let i = 0; i < 450; i++) {
      store.putFile(`n/${i}.md`, { mtime: i, size: i, hash: `h${i}` });
      store.putMetadata(`h${i}`, { v: 1 });
    }
    store.deleteFile('n/7.md');
    store.putFile('n/8.md', { mtime: 0, size: 0, hash: 'changed' });
    await store.flush();
    const loaded = await store.load();
    expect(loaded.files.size).toBe(449);
    expect(loaded.metadata.size).toBe(450);
    expect(loaded.files.get('n/8.md')?.hash).toBe('changed');
    expect(loaded.files.has('n/7.md')).toBe(false);
    store.close();
  });
});
