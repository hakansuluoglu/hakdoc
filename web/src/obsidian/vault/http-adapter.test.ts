import { afterEach, describe, expect, it } from 'vitest';
import { Platform } from '../base/platform';
import { CapacitorAdapter, FileSystemAdapter } from './adapters';
import { HttpAdapter, conflictPathFor } from './http-adapter';
import type { AdapterSyncEvent, WriteResult } from './http-adapter';
import { FakeServer, MemoryQueueStore, settle } from './testing';

const adapters: HttpAdapter[] = [];

function setup(files: Record<string, string> = {}) {
  const server = new FakeServer(files);
  const { api } = server.client('tab-1');
  const adapter = new HttpAdapter(api);
  adapters.push(adapter);
  const events: AdapterSyncEvent[] = [];
  adapter.onSync((event) => events.push(event));
  return { server, adapter, events };
}

afterEach(() => {
  for (const adapter of adapters.splice(0)) adapter.dispose();
});

describe('HttpAdapter: reading', () => {
  it('rejects a read of a missing file with code ENOENT', async () => {
    const { adapter } = setup();
    await expect(adapter.read('.obsidian/plugins/x/data.json')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(adapter.readBinary('nope.png')).rejects.toMatchObject({ code: 'ENOENT' });
    const error = await adapter.read('nope.md').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("ENOENT: no such file or directory, open 'nope.md'");
  });

  it('reads text without a byte-order mark and binary untouched', async () => {
    const { adapter, server } = setup();
    server.put('bom.md', new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69]));
    expect(await adapter.read('bom.md')).toBe('hi');
    expect([...new Uint8Array(await adapter.readBinary('bom.md'))]).toEqual([0xef, 0xbb, 0xbf, 0x68, 0x69]);
  });

  it('stats files, folders, the root and missing paths', async () => {
    const { adapter, server } = setup({ 'Notes/a.md': 'abc' });
    expect(await adapter.stat('Notes/a.md')).toEqual({ type: 'file', ctime: expect.any(Number), mtime: server.mtime('Notes/a.md'), size: 3 });
    expect((await adapter.stat('Notes'))?.type).toBe('folder');
    expect((await adapter.stat('/'))?.type).toBe('folder');
    expect(await adapter.stat('missing.md')).toBeNull();
  });

  it('lists full paths, dot entries included', async () => {
    const { adapter } = setup({ 'a.md': '', '.obsidian/app.json': '{}', 'Notes/b.md': '', 'Notes/.hidden.md': '' });
    expect(await adapter.list('/')).toEqual({ files: ['a.md'], folders: ['.obsidian', 'Notes'] });
    expect(await adapter.list('Notes')).toEqual({ files: ['Notes/.hidden.md', 'Notes/b.md'], folders: [] });
    await expect(adapter.list('Nope')).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('answers exists, and exact-case exists on a case-folding server', async () => {
    const { adapter, server } = setup({ 'Home.md': '' });
    expect(await adapter.exists('Home.md')).toBe(true);
    expect(await adapter.exists('Home.md', true)).toBe(true);
    expect(await adapter.exists('missing.md')).toBe(false);
    // A server on a case-insensitive file system finds the file under any spelling.
    server.nodes.set('home.md', server.nodes.get('Home.md')!);
    const listed = (await adapter.list('/')).files;
    expect(listed).toContain('Home.md');
    server.nodes.delete('home.md');
    const stat = adapter.api.stat.bind(adapter.api);
    adapter.api.stat = async (path: string) => stat(path === 'home.md' ? 'Home.md' : path);
    expect(await adapter.exists('home.md')).toBe(true);
    expect(await adapter.exists('home.md', true)).toBe(false);
  });

  it('builds resource paths from the platform prefix', () => {
    const { adapter } = setup();
    expect(adapter.getResourcePath('Attachments/my pic.png')).toBe(`${Platform.resourcePathPrefix}Attachments%2Fmy%20pic.png`);
    expect(adapter.getResourcePath('a.png').startsWith(Platform.resourcePathPrefix)).toBe(true);
  });

  it('is neither of the exported native adapters and has string identity fields', async () => {
    const { adapter } = setup();
    expect(adapter instanceof FileSystemAdapter).toBe(false);
    expect(adapter instanceof CapacitorAdapter).toBe(false);
    expect(typeof adapter.basePath).toBe('string');
    expect(typeof adapter.fs.uri).toBe('string');
    adapter.basePath = 'My Vault';
    expect(adapter.getName()).toBe('My Vault');
    expect(await adapter.trashSystem('a.md')).toBe(false);
  });
});

describe('HttpAdapter: prefetched files', () => {
  it('answers the first read without a request, then asks the server', async () => {
    const { adapter, server } = setup({ '.obsidian/app.json': '{"a":1}' });
    adapter.prime({ '.obsidian/app.json': { data: '{"primed":true}', mtime: 5, size: 15 }, '.obsidian/appearance.json': null });
    expect(await adapter.read('.obsidian/app.json')).toBe('{"primed":true}');
    expect(server.calls).toEqual([]);
    expect(await adapter.read('.obsidian/app.json')).toBe('{"a":1}');
    expect(server.calls).toEqual(['read .obsidian/app.json']);
  });

  it('treats a null entry as a known-missing file', async () => {
    const { adapter, server } = setup();
    adapter.prime({ 'x.json': null, 'y.json': null });
    expect(await adapter.exists('x.json')).toBe(false);
    await expect(adapter.read('y.json')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(server.calls).toEqual([]);
  });

  it('strips the byte-order mark the bulk read keeps', async () => {
    const { adapter } = setup();
    adapter.prime({ '.obsidian/app.json': { data: '﻿{"tabSize":2}', mtime: 5, size: 16 } });
    expect(JSON.parse(await adapter.read('.obsidian/app.json'))).toEqual({ tabSize: 2 });
  });

  it('drops an entry when a change to the path is reported or the path is written', async () => {
    const { adapter, server } = setup({ 'a.json': 'server-a', 'b.json': 'server-b' });
    adapter.prime({ 'a.json': { data: 'old-a', mtime: 1, size: 5 }, 'b.json': { data: 'old-b', mtime: 1, size: 5 } });
    adapter.noteChange('a.json');
    expect(await adapter.read('a.json')).toBe('server-a');
    await adapter.write('b.json', 'mine');
    expect(await adapter.read('b.json')).toBe('mine');
    expect(server.text('b.json')).toBe('mine');
  });

  it('always asks the server for stat', async () => {
    const { adapter, server } = setup({ 'a.json': 'x' });
    adapter.prime({ 'a.json': { data: 'x', mtime: 1, size: 1 } });
    expect((await adapter.stat('a.json'))?.mtime).toBe(server.mtime('a.json'));
    expect(server.calls).toEqual(['stat a.json']);
  });
});

describe('HttpAdapter: writing', () => {
  it('stores the modification time it is given and reports the same number', async () => {
    const { adapter, server } = setup();
    await adapter.write('.obsidian/plugins/p/data.json', '{}', { mtime: 1_750_000_000_123 });
    expect((await adapter.stat('.obsidian/plugins/p/data.json'))?.mtime).toBe(1_750_000_000_123);
    expect(server.mtime('.obsidian/plugins/p/data.json')).toBe(1_750_000_000_123);
  });

  it('resolves writes with the resulting stat for the vault', async () => {
    const { adapter, server } = setup();
    const result = (await adapter.write('a.md', 'hello')) as unknown as WriteResult;
    expect(result).toEqual({ stat: { type: 'file', ctime: expect.any(Number), mtime: server.mtime('a.md'), size: 5 }, queued: false });
  });

  it('writes binary, appends, copies, renames, removes and makes folders', async () => {
    const { adapter, server } = setup();
    await adapter.writeBinary('b.bin', new Uint8Array([1, 2, 3]).buffer);
    await adapter.appendBinary('b.bin', new Uint8Array([4]).buffer);
    expect([...new Uint8Array(await adapter.readBinary('b.bin'))]).toEqual([1, 2, 3, 4]);
    await adapter.write('log.md', 'one');
    await adapter.append('log.md', '\ntwo');
    expect(await adapter.read('log.md')).toBe('one\ntwo');
    await adapter.mkdir('Deep/Er');
    await adapter.copy('log.md', 'Deep/Er/copy.md');
    await adapter.rename('log.md', 'Deep/moved.md');
    await adapter.remove('b.bin');
    expect(server.paths()).toEqual(['Deep', 'Deep/Er', 'Deep/Er/copy.md', 'Deep/moved.md']);
    await expect(adapter.rename('Deep/moved.md', 'Deep/Er/copy.md')).rejects.toMatchObject({ code: 'EEXIST' });
    await adapter.rmdir('Deep', true);
    expect(server.paths()).toEqual([]);
  });

  it('moves a file to the local trash', async () => {
    const { adapter, server } = setup({ 'Notes/a.md': 'x' });
    await adapter.trashLocal('Notes/a.md');
    expect(server.text('Notes/a.md')).toBeNull();
    expect(server.text('.trash/a.md')).toBe('x');
  });

  it('refuses a write whose precondition does not hold and carries the current stat', async () => {
    const { adapter, server } = setup({ 'a.md': 'v1' });
    const stale = server.mtime('a.md');
    server.put('a.md', 'v2');
    const error = await adapter.write('a.md', 'mine', { ifMtime: stale } as never).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'ECONFLICT', details: { stat: { mtime: server.mtime('a.md') } } });
    expect(server.text('a.md')).toBe('v2');
  });

  it('process re-runs the callback when the file changed between read and write', async () => {
    const { adapter, server } = setup({ 'count.md': '1' });
    let runs = 0;
    const result = await adapter.process('count.md', (text) => {
      runs++;
      // Another client slips in a write the first time through.
      if (runs === 1) server.put('count.md', '10');
      return String(Number(text) + 1);
    });
    expect(result).toBe('11');
    expect(runs).toBe(2);
    expect(server.text('count.md')).toBe('11');
  });

  it('moves the modification time on when a new version got the millisecond of the one it replaced', async () => {
    const { adapter, server } = setup({ 'a.md': 'v1' });
    const base = server.mtime('a.md');
    const write = adapter.api.write.bind(adapter.api);
    let first = true;
    adapter.api.write = async (path, data, options = {}) => {
      // The server's clock did not tick between the two versions.
      const stamped = first ? { ...options, mtime: base } : options;
      first = false;
      return write(path, data, stamped);
    };
    const result = (await adapter.write('a.md', 'v2', { ifMtime: base } as never)) as unknown as WriteResult;
    expect(result.stat.mtime).toBe(base + 1);
    expect(server.mtime('a.md')).toBe(base + 1);
    expect(server.text('a.md')).toBe('v2');
    // A client that still holds the old version is refused now.
    await expect(adapter.write('a.md', 'stale', { ifMtime: base } as never)).rejects.toMatchObject({ code: 'ECONFLICT' });
  });

  it('sends writes to one path in call order', async () => {
    const { adapter, server } = setup();
    const writes = ['a', 'b', 'c', 'd'].map((text) => adapter.write('seq.md', text));
    await Promise.all(writes);
    expect(server.text('seq.md')).toBe('d');
    expect(server.calls.filter((call) => call === 'write seq.md')).toHaveLength(4);
  });
});

describe('HttpAdapter: offline queue', () => {
  it('queues a write the server cannot receive, answers reads from it and sends it later', async () => {
    const { adapter, server, events } = setup({ 'a.md': 'server' });
    const base = server.mtime('a.md');
    server.offline = true;
    const result = (await adapter.write('a.md', 'offline edit', { ifMtime: base } as never)) as unknown as WriteResult;
    expect(result.queued).toBe(true);
    expect(adapter.isOnline).toBe(false);
    expect(adapter.pendingWrites).toBe(1);
    expect(await adapter.read('a.md')).toBe('offline edit');
    expect((await adapter.stat('a.md'))?.size).toBe(12);
    expect(await adapter.exists('a.md')).toBe(true);
    expect(server.text('a.md')).toBe('server');

    server.offline = false;
    await adapter.flush();
    expect(server.text('a.md')).toBe('offline edit');
    expect(adapter.pendingWrites).toBe(0);
    expect(adapter.isOnline).toBe(true);
    // The file carries the time the edit was made, so the tree's provisional stat stays right.
    expect(server.mtime('a.md')).toBe(result.stat.mtime);
    expect(events.map((event) => event.type)).toEqual(['online', 'queue', 'online', 'queue', 'flushed']);
  });

  it('keeps one entry per path: the last content wins and the base stays the first one', async () => {
    const { adapter, server } = setup({ 'a.md': 'v0' });
    const base = server.mtime('a.md');
    server.offline = true;
    const first = (await adapter.write('a.md', 'v1', { ifMtime: base } as never)) as unknown as WriteResult;
    const second = (await adapter.write('a.md', 'v2', { ifMtime: first.stat.mtime } as never)) as unknown as WriteResult;
    expect(second.stat.mtime).toBeGreaterThan(first.stat.mtime);
    expect(adapter.pendingWrites).toBe(1);
    expect(adapter.queue.get('a.md')).toMatchObject({ data: 'v2', baseMtime: base });
    server.offline = false;
    await adapter.flush();
    expect(server.text('a.md')).toBe('v2');
    expect(server.paths()).toEqual(['a.md']);
  });

  it('refuses to replace a queued write with content that was not based on it', async () => {
    const { adapter, server } = setup({ 'a.md': 'v0' });
    const base = server.mtime('a.md');
    server.offline = true;
    await adapter.write('a.md', 'v1', { ifMtime: base } as never);
    await expect(adapter.write('a.md', 'stale', { ifMtime: base } as never)).rejects.toMatchObject({ code: 'ECONFLICT' });
    expect(adapter.queue.get('a.md')?.data).toBe('v1');
  });

  it('flushes paths in the order they were queued', async () => {
    const { adapter, server } = setup();
    server.offline = true;
    await adapter.write('one.md', '1');
    await adapter.write('two.md', '2');
    await adapter.write('one.md', '1b');
    await adapter.write('three.md', '3');
    server.offline = false;
    server.calls.length = 0;
    await adapter.flush();
    expect(server.calls).toEqual(['write one.md', 'write two.md', 'write three.md']);
    expect(server.text('one.md')).toBe('1b');
  });

  it('saves a queued edit as a conflict copy when the server version changed meanwhile', async () => {
    const { adapter, server, events } = setup({ 'Notes/a.md': 'base' });
    const base = server.mtime('Notes/a.md');
    server.offline = true;
    const queued = (await adapter.write('Notes/a.md', 'my offline edit', { ifMtime: base } as never)) as unknown as WriteResult;
    server.put('Notes/a.md', 'their edit');
    server.offline = false;
    await adapter.flush();

    const copy = conflictPathFor('Notes/a.md', queued.stat.mtime);
    expect(server.text('Notes/a.md')).toBe('their edit');
    expect(server.text(copy)).toBe('my offline edit');
    expect(copy).toMatch(/^Notes\/a \(conflict \d{4}-\d\d-\d\d \d\d-\d\d-\d\d\)\.md$/);
    expect(adapter.pendingWrites).toBe(0);
    expect(events.find((event) => event.type === 'conflict')).toMatchObject({ path: 'Notes/a.md', conflictPath: copy });
    expect(await adapter.read('Notes/a.md')).toBe('their edit');
  });

  it('does not report a conflict when its own write landed and only the answer was lost', async () => {
    const { adapter, server, events } = setup({ 'a.md': 'base' });
    const base = server.mtime('a.md');
    server.loseResponses = 1;
    const result = (await adapter.write('a.md', 'edit', { ifMtime: base } as never)) as unknown as WriteResult;
    expect(result.queued).toBe(true);
    expect(server.text('a.md')).toBe('edit');
    await adapter.flush();
    expect(adapter.pendingWrites).toBe(0);
    expect(server.paths()).toEqual(['a.md']);
    expect(events.some((event) => event.type === 'conflict')).toBe(false);
  });

  it('overwrites its own earlier attempt after a lost answer followed by more editing', async () => {
    const { adapter, server, events } = setup({ 'a.md': 'base' });
    const base = server.mtime('a.md');
    server.loseResponses = 1;
    const first = (await adapter.write('a.md', 'edit 1', { ifMtime: base } as never)) as unknown as WriteResult;
    server.offline = true;
    await adapter.write('a.md', 'edit 2', { ifMtime: first.stat.mtime } as never);
    server.offline = false;
    await adapter.flush();
    expect(server.text('a.md')).toBe('edit 2');
    expect(server.paths()).toEqual(['a.md']);
    expect(events.some((event) => event.type === 'conflict')).toBe(false);
  });

  it('still makes a conflict copy when a foreign edit followed its own lost write', async () => {
    const { adapter, server } = setup({ 'a.md': 'base' });
    const base = server.mtime('a.md');
    server.loseResponses = 1;
    const first = (await adapter.write('a.md', 'edit 1', { ifMtime: base } as never)) as unknown as WriteResult;
    server.offline = true;
    await adapter.write('a.md', 'edit 2', { ifMtime: first.stat.mtime } as never);
    server.put('a.md', 'somebody else');
    server.offline = false;
    await adapter.flush();
    expect(server.text('a.md')).toBe('somebody else');
    expect(server.paths()).toHaveLength(2);
    expect(server.text(server.paths().find((path) => path.includes('conflict'))!)).toBe('edit 2');
  });

  it('brings a file back when it was deleted on the server while an edit of it was queued', async () => {
    const { adapter, server } = setup({ 'a.md': 'base' });
    const base = server.mtime('a.md');
    server.offline = true;
    await adapter.write('a.md', 'kept edit', { ifMtime: base } as never);
    server.nodes.delete('a.md');
    server.offline = false;
    await adapter.flush();
    expect(server.text('a.md')).toBe('kept edit');
  });

  it('queues a file created offline and makes a conflict copy if the name was taken meanwhile', async () => {
    const { adapter, server } = setup();
    server.offline = true;
    await adapter.write('New.md', 'mine', { ifMtime: 0 } as never);
    expect((await adapter.list('/').catch(() => null))).toBeNull();
    server.put('New.md', 'theirs');
    server.offline = false;
    expect((await adapter.list('/')).files).toContain('New.md');
    await adapter.flush();
    expect(server.text('New.md')).toBe('theirs');
    expect(server.paths().filter((path) => path.includes('conflict'))).toHaveLength(1);
  });

  it('survives a reload: a second adapter on the same store sends what the first one queued', async () => {
    const server = new FakeServer({ 'a.md': 'base' });
    const store = new MemoryQueueStore();
    const first = new HttpAdapter(server.client('tab-1').api);
    adapters.push(first);
    await first.openQueue('ignored', store);
    server.offline = true;
    await first.write('a.md', 'typed on the train', { ifMtime: server.mtime('a.md') } as never);
    await first.write('.obsidian/plugins/p/data.json', '{"x":1}');
    expect(store.rows.size).toBe(2);
    first.dispose();

    // Still offline after the reload: reads see the queued content.
    const second = new HttpAdapter(server.client('tab-2').api);
    adapters.push(second);
    await second.openQueue('ignored', store);
    await settle();
    expect(second.pendingWrites).toBe(2);
    expect(await second.read('a.md')).toBe('typed on the train');
    expect(await second.read('.obsidian/plugins/p/data.json')).toBe('{"x":1}');

    server.offline = false;
    await second.flush();
    expect(server.text('a.md')).toBe('typed on the train');
    expect(server.text('.obsidian/plugins/p/data.json')).toBe('{"x":1}');
    expect(store.rows.size).toBe(0);
  });

  it('appends to queued content, and refuses an append it cannot queue', async () => {
    const { adapter, server } = setup({ 'log.md': 'a', 'other.md': 'x' });
    server.offline = true;
    await adapter.write('log.md', 'a+b', { ifMtime: server.mtime('log.md') } as never);
    await adapter.append('log.md', '+c');
    expect(await adapter.read('log.md')).toBe('a+b+c');
    await expect(adapter.append('other.md', 'y')).rejects.toMatchObject({ code: 'EOFFLINE' });
    server.offline = false;
    await adapter.flush();
    expect(server.text('log.md')).toBe('a+b+c');
    expect(server.text('other.md')).toBe('x');
  });

  it('parks a write the server refuses for good and keeps its content', async () => {
    const { adapter, server, events } = setup();
    server.offline = true;
    await adapter.write('Folder', 'this path becomes a folder');
    server.offline = false;
    server.put('Folder/child.md', '');
    await adapter.flush();
    expect(adapter.queue.get('Folder')).toMatchObject({ state: 'failed', error: { code: 'EISDIR' }, data: 'this path becomes a folder' });
    expect(adapter.pendingWrites).toBe(0);
    expect(adapter.queue.failedCount).toBe(1);
    expect(events.find((event) => event.type === 'failed')).toMatchObject({ path: 'Folder' });
  });

  it('refuses structural changes while offline and a rename of a file with an unsent edit', async () => {
    const { adapter, server } = setup({ 'a.md': 'base' });
    server.offline = true;
    await expect(adapter.mkdir('New')).rejects.toMatchObject({ code: 'EOFFLINE' });
    await expect(adapter.rename('a.md', 'b.md')).rejects.toMatchObject({ code: 'EOFFLINE' });
    await adapter.write('a.md', 'edit', { ifMtime: server.mtime('a.md') } as never);
    await expect(adapter.rename('a.md', 'b.md')).rejects.toMatchObject({ code: 'EOFFLINE' });
    await expect(adapter.trashLocal('a.md')).rejects.toMatchObject({ code: 'EOFFLINE' });
    expect(adapter.queue.get('a.md')?.data).toBe('edit');
  });

  it('sends a queued edit before renaming the file once the server is back', async () => {
    const { adapter, server } = setup({ 'a.md': 'base' });
    server.offline = true;
    await adapter.write('a.md', 'edit', { ifMtime: server.mtime('a.md') } as never);
    server.offline = false;
    await adapter.rename('a.md', 'b.md');
    expect(server.text('b.md')).toBe('edit');
    expect(adapter.pendingWrites).toBe(0);
  });

  it('retries on its own after the connection comes back', async () => {
    const { adapter, server } = setup({ 'a.md': 'base' });
    server.offline = true;
    await adapter.write('a.md', 'edit', { ifMtime: server.mtime('a.md') } as never);
    server.offline = false;
    // Any answered request shows the server is back and starts the flush.
    await adapter.stat('unrelated.md');
    await settle();
    expect(server.text('a.md')).toBe('edit');
    expect(adapter.pendingWrites).toBe(0);
  });
});
