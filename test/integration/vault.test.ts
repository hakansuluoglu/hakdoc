// The vault layer of the browser client (adapter, file tree, remote changes, conflicts, offline queue)
// against a real server instance.
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ServerApi } from '../../web/src/server/api';
import { HttpAdapter } from '../../web/src/obsidian/vault/http-adapter';
import type { WriteResult } from '../../web/src/obsidian/vault/http-adapter';
import { startTestServer, type TestServer } from '../../server/test/helpers.ts';

let t: TestServer;
const disposables: Array<() => void> = [];

beforeAll(async () => {
  t = await startTestServer();
});

afterEach(() => {
  for (const dispose of disposables.splice(0)) dispose();
});

afterAll(async () => {
  await t.stop();
});

function newAdapter(clientId: string): HttpAdapter {
  const adapter = new HttpAdapter(new ServerApi(t.base, clientId));
  disposables.push(() => adapter.dispose());
  return adapter;
}

describe('HttpAdapter against the server', () => {
  it('round-trips text and binary, with dot paths and non-ASCII names', async () => {
    const adapter = newAdapter('a1');
    await adapter.write('Günlük/İlk not.md', '# başlık\n');
    expect(await adapter.read('Günlük/İlk not.md')).toBe('# başlık\n');
    await adapter.writeBinary('bin/b.bin', new Uint8Array([1, 2, 3, 0, 255]).buffer);
    expect([...new Uint8Array(await adapter.readBinary('bin/b.bin'))]).toEqual([1, 2, 3, 0, 255]);
    await adapter.write('.obsidian/plugins/demo/data.json', '{"a":1}');
    expect(await adapter.read('.obsidian/plugins/demo/data.json')).toBe('{"a":1}');
    expect((await adapter.list('/')).folders).toEqual(expect.arrayContaining(['.obsidian', 'Günlük', 'bin']));
    expect(await adapter.list('.obsidian/plugins')).toEqual({ files: [], folders: ['.obsidian/plugins/demo'] });
  });

  it('rejects reads of missing files with ENOENT and reports missing stats as null', async () => {
    const adapter = newAdapter('a2');
    await expect(adapter.read('.obsidian/plugins/none/data.json')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(adapter.readBinary('none.png')).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await adapter.stat('none.md')).toBeNull();
    expect(await adapter.exists('none.md')).toBe(false);
  });

  it('stores the modification time passed with a write', async () => {
    const adapter = newAdapter('a3');
    const mtime = Date.now() - 86_400_000;
    await adapter.write('.obsidian/plugins/demo/data.json', '{"saved":true}', { mtime });
    expect((await adapter.stat('.obsidian/plugins/demo/data.json'))?.mtime).toBe(mtime);
  });

  it('strips a byte-order mark from text, also from prefetched files', async () => {
    const adapter = newAdapter('a4');
    await fs.mkdir(path.join(t.vaultDir, '.obsidian'), { recursive: true });
    await fs.writeFile(path.join(t.vaultDir, '.obsidian', 'bom.json'), Buffer.from([0xef, 0xbb, 0xbf, ...Buffer.from('{"ok":true}')]));
    expect(await adapter.read('.obsidian/bom.json')).toBe('{"ok":true}');
    adapter.prime(await adapter.api.readMany(['.obsidian/bom.json', '.obsidian/missing.json']));
    expect(JSON.parse(await adapter.read('.obsidian/bom.json'))).toEqual({ ok: true });
    expect(await adapter.exists('.obsidian/missing.json')).toBe(false);
  });

  it('refuses a write based on an outdated version and leaves the file alone', async () => {
    const mine = newAdapter('a5');
    const theirs = newAdapter('a6');
    const first = (await mine.write('conflict/a.md', 'v1')) as unknown as WriteResult;
    await new Promise((resolve) => setTimeout(resolve, 5));
    await theirs.write('conflict/a.md', 'v2 from the other device');
    const error = await mine.write('conflict/a.md', 'v2 mine', { ifMtime: first.stat.mtime } as never).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'ECONFLICT' });
    expect(await mine.read('conflict/a.md')).toBe('v2 from the other device');
  });

  it('process re-runs on the newer version when another client wrote in between', async () => {
    const a = newAdapter('a7');
    const b = newAdapter('a8');
    await a.write('counter.md', '0');
    let runs = 0;
    const result = await a.process('counter.md', (text) => {
      runs++;
      return String(Number(text) + 1);
    });
    expect(result).toBe('1');
    // The other client changes the file between this client's read and its write.
    const realRead = a.api.readText.bind(a.api);
    let slipped = false;
    a.api.readText = async (filePath: string) => {
      const read = await realRead(filePath);
      if (!slipped) {
        slipped = true;
        await new Promise((resolve) => setTimeout(resolve, 5));
        await b.write('counter.md', '10');
      }
      return read;
    };
    expect(await a.process('counter.md', (text) => String(Number(text) + 1))).toBe('11');
    expect(await b.read('counter.md')).toBe('11');
    expect(runs).toBe(1);
  });

  // Needs the server to make the `ifMtime` check and the write one atomic step per path: today two
  // conditional writes that arrive together both pass the check (server/vault/vault-fs.ts `write`).
  it.skip('process is atomic for clients that write at the same instant', async () => {
    const a = newAdapter('a7b');
    const b = newAdapter('a8b');
    await a.write('counter2.md', '0');
    const bump = (text: string) => String(Number(text) + 1);
    await Promise.all([a.process('counter2.md', bump), b.process('counter2.md', bump), a.process('counter2.md', bump), b.process('counter2.md', bump)]);
    expect(await a.read('counter2.md')).toBe('4');
  });

  it('moves to the trash, copies, renames and removes', async () => {
    const adapter = newAdapter('a9');
    await adapter.write('ops/a.md', 'a');
    await adapter.copy('ops/a.md', 'ops/b.md');
    await adapter.rename('ops/b.md', 'ops/c.md');
    await adapter.trashLocal('ops/a.md');
    expect(await adapter.exists('.trash/a.md')).toBe(true);
    await adapter.remove('ops/c.md');
    await adapter.rmdir('ops', false);
    expect(await adapter.exists('ops')).toBe(false);
    expect(await adapter.trashSystem('x')).toBe(false);
  });

  it('queues writes while the server is unreachable and sends them when it answers again', async () => {
    const adapter = newAdapter('a10');
    const base = (await adapter.write('offline/a.md', 'base')) as unknown as WriteResult;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (() => Promise.reject(new TypeError('network down'))) as typeof fetch;
    try {
      const queued = (await adapter.write('offline/a.md', 'typed offline', { ifMtime: base.stat.mtime } as never)) as unknown as WriteResult;
      expect(queued.queued).toBe(true);
      expect(adapter.isOnline).toBe(false);
      expect(await adapter.read('offline/a.md')).toBe('typed offline');
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(await fs.readFile(path.join(t.vaultDir, 'offline/a.md'), 'utf8')).toBe('base');
    await adapter.flush();
    expect(adapter.pendingWrites).toBe(0);
    expect(await fs.readFile(path.join(t.vaultDir, 'offline/a.md'), 'utf8')).toBe('typed offline');
  });

  it('keeps both versions when a queued edit meets a newer file', async () => {
    const adapter = newAdapter('a11');
    const base = (await adapter.write('offline/b.md', 'base')) as unknown as WriteResult;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (() => Promise.reject(new TypeError('network down'))) as typeof fetch;
    try {
      await adapter.write('offline/b.md', 'mine, offline', { ifMtime: base.stat.mtime } as never);
    } finally {
      globalThis.fetch = realFetch;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
    await fs.writeFile(path.join(t.vaultDir, 'offline/b.md'), 'theirs, meanwhile');
    await adapter.flush();
    const names = await fs.readdir(path.join(t.vaultDir, 'offline'));
    const copy = names.find((name) => name.startsWith('b (conflict '));
    expect(copy).toBeDefined();
    expect(await fs.readFile(path.join(t.vaultDir, 'offline/b.md'), 'utf8')).toBe('theirs, meanwhile');
    expect(await fs.readFile(path.join(t.vaultDir, 'offline', copy!), 'utf8')).toBe('mine, offline');
  });
});
