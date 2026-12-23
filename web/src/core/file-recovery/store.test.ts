import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it } from 'vitest';
import { judge, SnapshotStore } from './store';

describe('snapshot store (vault-format §2.10)', () => {
  let factory: IDBFactory;
  let store: SnapshotStore;

  beforeEach(() => {
    factory = new IDBFactory();
    store = new SnapshotStore('feedface-backup', factory);
  });

  it('uses the observed database shape', async () => {
    await store.add('Note.md', 'text', 1000);
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = factory.open('feedface-backup');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    expect(db.version).toBe(1);
    expect(Array.from(db.objectStoreNames)).toEqual(['backups']);
    const backups = db.transaction('backups').objectStore('backups');
    expect(backups.autoIncrement).toBe(true);
    expect(backups.keyPath).toBeNull();
    expect(Array.from(backups.indexNames).sort()).toEqual(['path', 'ts']);
    const record = await new Promise<unknown>((resolve) => {
      const req = backups.get(1);
      req.onsuccess = () => resolve(req.result);
    });
    expect(record).toEqual({ path: 'Note.md', ts: 1000, data: 'text' });
    db.close();
  });

  it('returns the newest snapshot of a file and its history, newest first', async () => {
    expect(await store.latest('A.md')).toBeNull();
    await store.add('A.md', 'one', 1000);
    await store.add('B.md', 'other', 1500);
    await store.add('A.md', 'two', 2000);
    expect(await store.latest('A.md')).toMatchObject({ path: 'A.md', ts: 2000, data: 'two' });
    expect((await store.list('A.md')).map((snapshot) => snapshot.data)).toEqual(['two', 'one']);
    expect(await store.list('Missing.md')).toEqual([]);
  });

  it('lists the files that have snapshots, the one saved last first', async () => {
    await store.add('A.md', 'one', 1000);
    await store.add('B.md', 'other', 1500);
    await store.add('A.md', 'two', 2000);
    await store.add('C.md', 'c', 500);
    expect(await store.files()).toEqual([
      { path: 'A.md', count: 2, latest: 2000 },
      { path: 'B.md', count: 1, latest: 1500 },
      { path: 'C.md', count: 1, latest: 500 },
    ]);
  });

  it('prunes old snapshots, follows renames and can be cleared', async () => {
    await store.add('A.md', 'old', 1000);
    await store.add('A.md', 'new', 5000);
    await store.add('B.md', 'old too', 2000);
    expect(await store.prune(3000)).toBe(2);
    expect(await store.files()).toEqual([{ path: 'A.md', count: 1, latest: 5000 }]);
    await store.rename('A.md', 'Folder/Renamed.md');
    expect(await store.latest('A.md')).toBeNull();
    expect(await store.latest('Folder/Renamed.md')).toMatchObject({ data: 'new' });
    await store.clear();
    expect(await store.files()).toEqual([]);
  });

  it('keeps hundreds of snapshots apart by file', async () => {
    for (let i = 0; i < 300; i++) await store.add(`Note ${i % 30}.md`, `text ${i}`, 1000 + i);
    const files = await store.files();
    expect(files).toHaveLength(30);
    expect(files[0]).toEqual({ path: 'Note 29.md', count: 10, latest: 1299 });
    expect((await store.list('Note 7.md')).map((snapshot) => snapshot.data)[0]).toBe('text 277');
  });
});

describe('when a snapshot is taken (vault-format §2.10)', () => {
  const interval = 5 * 60_000;

  it('stores the first non-empty text of a file', () => {
    expect(judge(null, 'text', 0, interval)).toBe('store');
    expect(judge(null, '', 0, interval)).toBe('same');
  });

  it('skips text that equals the newest snapshot, whatever its age', () => {
    expect(judge({ ts: 0, data: 'text' }, 'text', 10 * interval, interval)).toBe('same');
  });

  it('waits while the newest snapshot is younger than the interval, then stores', () => {
    expect(judge({ ts: 1000, data: 'old' }, 'new', 1000 + interval - 1, interval)).toBe('wait');
    expect(judge({ ts: 1000, data: 'old' }, 'new', 1000 + interval, interval)).toBe('store');
  });
});
