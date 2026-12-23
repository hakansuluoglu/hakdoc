// The browser client's server module, exercised against a real server instance.
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApiError, ServerApi } from '../../web/src/server/api';
import { ServerEvents, type VaultChangeEvent } from '../../web/src/server/events';
import { startTestServer, type TestServer } from '../../server/test/helpers.ts';

let t: TestServer;
let api: ServerApi;
let upstream: http.Server;
let upstreamUrl: string;

beforeAll(async () => {
  upstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      res.writeHead(201, { 'content-type': 'application/octet-stream', 'x-echo-method': req.method ?? '' });
      res.end(Buffer.concat(chunks));
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const port = (upstream.address() as AddressInfo).port;
  upstreamUrl = `http://127.0.0.1:${port}/`;
  t = await startTestServer({ proxyAllowHosts: [`127.0.0.1:${port}`] });
  api = new ServerApi(t.base, 'tab-1');
});

afterAll(async () => {
  await t.stop();
  await new Promise((resolve) => upstream.close(resolve));
});

describe('ServerApi', () => {
  it('writes and reads text and binary', async () => {
    const stat = await api.write('notes/İlk not.md', '# başlık\n');
    expect(stat.type).toBe('file');
    const text = await api.readText('notes/İlk not.md');
    expect(text.data).toBe('# başlık\n');
    expect(text.mtime).toBe(stat.mtime);

    const bytes = new Uint8Array([1, 2, 3, 0, 255]);
    await api.write('notes/b.bin', bytes);
    expect([...new Uint8Array((await api.readBinary('notes/b.bin')).data)]).toEqual([...bytes]);
  });

  it('lists, stats and reads many', async () => {
    await api.write('many/a.md', 'A');
    await api.write('many/b.md', 'B');
    expect((await api.tree()).map((entry) => entry.path)).toEqual(expect.arrayContaining(['many', 'many/a.md', 'many/b.md']));
    expect(await api.list('many')).toEqual({ files: ['many/a.md', 'many/b.md'], folders: [] });
    expect(await api.stat('many/none.md')).toBeNull();
    const many = await api.readMany(['many/a.md', 'many/none.md']);
    expect(many['many/a.md']?.data).toBe('A');
    expect(many['many/none.md']).toBeNull();
  });

  it('surfaces server errors as ApiError with the server code', async () => {
    await expect(api.readText('does/not/exist.md')).rejects.toMatchObject({ name: 'ApiError', code: 'ENOENT', status: 404 });
    const stat = await api.write('conflict.md', 'v1');
    const error = await api.write('conflict.md', 'v2', { ifMtime: stat.mtime + 1 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('ECONFLICT');
    expect((error as ApiError).details).toMatchObject({ stat: { mtime: stat.mtime } });
  });

  it('reports an unreachable server as EOFFLINE', async () => {
    const dead = new ServerApi('http://127.0.0.1:9');
    await expect(dead.tree()).rejects.toMatchObject({ code: 'EOFFLINE' });
  });

  it('moves, copies, trashes and removes', async () => {
    await api.write('ops/a.md', 'a');
    await api.rename('ops/a.md', 'ops/b.md');
    await api.copy('ops/b.md', 'ops/c.md');
    expect(await api.trash('ops/b.md')).toBe('.trash/b.md');
    await api.remove('ops/c.md');
    await api.mkdir('ops/deep/er');
    await api.rmdir('ops', true);
    expect(await api.stat('ops')).toBeNull();
  });

  it('searches', async () => {
    await api.write('find/me.md', 'needle in a haystack');
    const { results } = await api.search('NEEDLE');
    expect(results.map((result) => result.path)).toContain('find/me.md');
  });

  it('proxies an HTTP request with a binary body', async () => {
    const body = new Uint8Array([0, 10, 13, 255, 10]);
    const response = await api.request({ url: upstreamUrl, method: 'POST', body });
    expect(response.status).toBe(201);
    expect(response.headers['x-echo-method']).toBe('POST');
    expect([...new Uint8Array(response.arrayBuffer)]).toEqual([...body]);
  });
});

describe('ServerEvents', () => {
  it('delivers changes and reconnects after the socket drops', async () => {
    const events = new ServerEvents(api.eventsUrl());
    const changes: VaultChangeEvent[] = [];
    const opens: boolean[] = [];
    events.on('change', (change) => changes.push(change));
    events.on('open', ({ reconnected }) => opens.push(reconnected));
    events.start();

    const until = async (predicate: () => boolean, label: string) => {
      for (let i = 0; i < 800; i++) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(`timed out waiting for ${label}`);
    };

    await until(() => opens.length === 1, 'first open');
    await api.write('events/mine.md', 'x');
    await until(() => changes.some((c) => c.path === 'events/mine.md'), 'own change');
    expect(changes.find((c) => c.path === 'events/mine.md')?.origin).toBe('tab-1');

    // Drop every socket from the server side; the client must come back by itself.
    t.hakdoc.events.disconnectAll();
    await until(() => opens.length === 2, 'reconnect');
    expect(opens).toEqual([false, true]);

    await fs.writeFile(path.join(t.vaultDir, 'events', 'outside.md'), 'y');
    await until(() => changes.some((c) => c.path === 'events/outside.md'), 'change after reconnect');
    expect(changes.find((c) => c.path === 'events/outside.md')?.origin).toBeUndefined();
    events.stop();
  });
});
