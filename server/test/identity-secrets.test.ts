import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startTestServer, type TestServer } from './helpers.ts';

let t: TestServer | undefined;
afterEach(async () => {
  await t?.stop();
  t = undefined;
});

describe('vault identity', () => {
  it('reports a stable app id and the vault name', async () => {
    t = await startTestServer({ vaultName: 'Notes' });
    const first = await (await t.call('GET', '/api/health')).json();
    expect(first.appId).toMatch(/^[0-9a-f]{16}$/);
    expect(first.vaultName).toBe('Notes');

    // A second server over the same folders reads the id back instead of minting a new one.
    const again = await startTestServer({ vaultDir: t.vaultDir, dataDir: t.hakdoc.config.dataDir });
    try {
      const second = await (await again.call('GET', '/api/health')).json();
      expect(second.appId).toBe(first.appId);
      expect(second.vaultName).toBe(path.basename(t.vaultDir));
    } finally {
      await again.stop();
    }
  });
});

describe('secrets', () => {
  it('stores, lists and deletes secrets outside the vault', async () => {
    t = await startTestServer();
    expect(await (await t.call('GET', '/api/secrets')).json()).toEqual({ secrets: {} });

    expect((await t.call('PUT', '/api/secrets/openai-key', { value: 'sk-test' })).status).toBe(200);
    expect((await t.call('PUT', '/api/secrets/other', { value: '' })).status).toBe(200);
    expect(await (await t.call('GET', '/api/secrets')).json()).toEqual({ secrets: { 'openai-key': 'sk-test', other: '' } });

    const file = path.join(t.hakdoc.config.dataDir, 'secrets.json');
    expect(JSON.parse(await fs.readFile(file, 'utf8'))).toEqual({ 'openai-key': 'sk-test', other: '' });
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    expect(await fs.readdir(t.vaultDir)).toEqual([]);

    expect((await t.call('DELETE', '/api/secrets/other')).status).toBe(200);
    expect(await (await t.call('GET', '/api/secrets')).json()).toEqual({ secrets: { 'openai-key': 'sk-test' } });
  });

  it('rejects bad ids and values', async () => {
    t = await startTestServer();
    expect((await t.call('PUT', '/api/secrets/Bad_Id', { value: 'x' })).status).toBe(400);
    expect((await t.call('PUT', '/api/secrets/ok', { value: 5 })).status).toBe(400);
    expect((await t.call('PUT', '/api/secrets/ok', { value: 'x'.repeat(17 * 1024) })).status).toBe(400);
  });

  it('refuses writes that do not come from the app', async () => {
    t = await startTestServer();
    const response = await fetch(`${t.base}/api/secrets/k`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ value: 'x' }),
    });
    expect(response.status).toBe(403);
    const read = await fetch(`${t.base}/api/secrets`, { headers: { Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' } });
    expect(read.status).toBe(403);
  });
});

describe('host names', () => {
  it('refuses a foreign host name (DNS rebinding) and serves an allowed one', async () => {
    t = await startTestServer({ allowedHosts: ['notes.example.org'] });
    const port = new URL(t.base).port;
    const ask = (host: string) =>
      new Promise<number>((resolve, reject) => {
        // fetch() forbids setting Host, so speak HTTP by hand.
        import('node:http').then(({ request }) => {
          const req = request({ host: '127.0.0.1', port, path: '/api/health', headers: { Host: host } }, (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          });
          req.on('error', reject);
          req.end();
        });
      });
    expect(await ask(`127.0.0.1:${port}`)).toBe(200);
    expect(await ask('naber.tail1234.ts.net:8443')).toBe(200);
    expect(await ask('notes.example.org')).toBe(200);
    expect(await ask(`attacker.example:${port}`)).toBe(403);
  });
});
