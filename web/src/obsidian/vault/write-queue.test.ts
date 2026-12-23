import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { WriteQueue, fingerprint, openIdbQueueStore, sameBytes, toBytes } from './write-queue';

describe('WriteQueue', () => {
  it('keeps the base, the order and the attempts of a path when its content is replaced', async () => {
    const queue = new WriteQueue();
    await queue.put({ path: 'a.md', data: 'one', baseMtime: 10, mtime: 100 }, 'fp-one');
    await queue.put({ path: 'b.md', data: 'b', baseMtime: 0, mtime: 101 });
    const replaced = await queue.put({ path: 'a.md', data: 'two', baseMtime: 999, mtime: 100 });
    expect(replaced).toMatchObject({ data: 'two', baseMtime: 10, seq: 1, rev: 2, mtime: 101, attempted: ['fp-one'] });
    expect(queue.list().map((entry) => entry.path)).toEqual(['a.md', 'b.md']);
    expect(queue.pendingCount).toBe(2);
  });

  it('removes an entry only if it was not replaced since it was read', async () => {
    const queue = new WriteQueue();
    const first = await queue.put({ path: 'a.md', data: 'one', mtime: 1 });
    await queue.put({ path: 'a.md', data: 'two', mtime: 2 });
    expect(await queue.remove('a.md', first.rev)).toBe(false);
    expect(queue.get('a.md')?.data).toBe('two');
    expect(await queue.remove('a.md')).toBe(true);
    expect(queue.size).toBe(0);
  });

  it('parks failed entries and counts them apart', async () => {
    const queue = new WriteQueue();
    const entry = await queue.put({ path: 'a.md', data: 'one', mtime: 1 });
    await queue.fail('a.md', entry.rev, { code: 'EACCES', message: 'no' });
    expect(queue.pendingCount).toBe(0);
    expect(queue.failedCount).toBe(1);
    await queue.retry('a.md');
    expect(queue.pendingCount).toBe(1);
    expect(queue.get('a.md')?.error).toBeUndefined();
  });

  it('persists to IndexedDB and restores text and binary entries in order', async () => {
    const factory = new IDBFactory();
    const first = new WriteQueue();
    await first.attach(await openIdbQueueStore('queue-test', factory));
    await first.put({ path: 'note.md', data: 'çay ☕', baseMtime: 5, mtime: 50 });
    await first.put({ path: 'pic.bin', data: new Uint8Array([0, 255, 7]).buffer, baseMtime: 0, mtime: 51 });
    await first.put({ path: 'gone.md', data: 'x', mtime: 52 });
    await first.remove('gone.md');
    first.close();

    const second = new WriteQueue();
    let notified = 0;
    second.onChange(() => notified++);
    await second.attach(await openIdbQueueStore('queue-test', factory));
    expect(second.list().map((entry) => entry.path)).toEqual(['note.md', 'pic.bin']);
    expect(second.get('note.md')).toMatchObject({ data: 'çay ☕', baseMtime: 5, mtime: 50, state: 'pending' });
    expect([...new Uint8Array(second.get('pic.bin')!.data as ArrayBuffer)]).toEqual([0, 255, 7]);
    expect(notified).toBe(1);
    // New paths queue behind the restored ones.
    await second.put({ path: 'later.md', data: 'l', mtime: 60 });
    expect(second.list().map((entry) => entry.path)).toEqual(['note.md', 'pic.bin', 'later.md']);
    second.close();
  });

  it('writes entries queued before the store was attached through to it, keeping an older base', async () => {
    const factory = new IDBFactory();
    const earlier = new WriteQueue();
    await earlier.attach(await openIdbQueueStore('queue-merge', factory));
    await earlier.put({ path: 'a.md', data: 'from the last session', baseMtime: 7, mtime: 70 });
    earlier.close();

    const queue = new WriteQueue();
    await queue.put({ path: 'a.md', data: 'typed before the store opened', baseMtime: 70, mtime: 80 });
    await queue.attach(await openIdbQueueStore('queue-merge', factory));
    expect(queue.get('a.md')).toMatchObject({ data: 'typed before the store opened', baseMtime: 7 });
    queue.close();

    const check = new WriteQueue();
    await check.attach(await openIdbQueueStore('queue-merge', factory));
    expect(check.get('a.md')).toMatchObject({ data: 'typed before the store opened', baseMtime: 7 });
    check.close();
  });

  it('works in memory when IndexedDB is missing', async () => {
    expect(await openIdbQueueStore('none', undefined)).toBeNull();
    const queue = new WriteQueue();
    await queue.attach(null);
    await queue.put({ path: 'a.md', data: 'x', mtime: 1 });
    expect(queue.pendingCount).toBe(1);
  });
});

describe('content helpers', () => {
  it('fingerprints by content, not by representation', () => {
    expect(fingerprint('héllo')).toBe(fingerprint(new TextEncoder().encode('héllo')));
    expect(fingerprint('héllo')).toBe(fingerprint(new TextEncoder().encode('héllo').buffer as ArrayBuffer));
    expect(fingerprint('hello')).not.toBe(fingerprint('hellp'));
    expect(fingerprint('')).toBe(fingerprint(new Uint8Array()));
  });

  it('compares bytes', () => {
    expect(sameBytes(toBytes('abc'), toBytes('abc'))).toBe(true);
    expect(sameBytes(toBytes('abc'), toBytes('abd'))).toBe(false);
    expect(sameBytes(toBytes('abc'), toBytes('ab'))).toBe(false);
  });
});
