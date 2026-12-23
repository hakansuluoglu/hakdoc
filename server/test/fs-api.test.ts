import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { startTestServer, type TestServer } from './helpers.ts';

let t: TestServer;

beforeAll(async () => {
  t = await startTestServer();
});

afterAll(async () => {
  await t.stop();
});

const q = (value: string) => encodeURIComponent(value);

describe('files', () => {
  it('writes, reads back and stats a file, creating parent folders', async () => {
    const put = await t.call('PUT', `/api/fs/file?path=${q('günlük/2026-12-23.md')}`, '# Merhaba\n');
    expect(put.status).toBe(200);
    const { stat } = await put.json();
    expect(stat).toMatchObject({ type: 'file', size: 10 });

    const get = await t.call('GET', `/api/fs/file?path=${q('günlük/2026-12-23.md')}`);
    expect(get.status).toBe(200);
    expect(await get.text()).toBe('# Merhaba\n');
    expect(get.headers.get('x-hakdoc-mtime')).toBe(String(stat.mtime));

    const statRes = await (await t.call('GET', `/api/fs/stat?path=${q('günlük')}`)).json();
    expect(statRes.stat.type).toBe('folder');
    const missing = await (await t.call('GET', `/api/fs/stat?path=nope.md`)).json();
    expect(missing.stat).toBeNull();
  });

  it('a read that races a write returns one whole version, never the start of the new one cut at the old length', async () => {
    const short = '{}\n';
    const long = `${JSON.stringify({ theme: 'obsidian', cssTheme: 'Minimal', enabledCssSnippets: ['reading-room'] }, null, 2)}\n`;
    await t.call('PUT', '/api/fs/file?path=race.json', short);
    let writing = true;
    const writer = (async () => {
      for (let i = 0; writing; i++) await t.call('PUT', '/api/fs/file?path=race.json', i % 2 ? short : long);
    })();
    const seen = new Set<string>();
    try {
      for (let i = 0; i < 300; i++) {
        const res = await t.call('GET', '/api/fs/file?path=race.json');
        const body = await res.text();
        expect([short, long]).toContain(body);
        expect(res.headers.get('x-hakdoc-size')).toBe(String(Buffer.byteLength(body)));
        seen.add(body);
      }
    } finally {
      writing = false;
      await writer;
    }
    expect(seen.size).toBe(2);
  });

  it('answers a conditional read with 304 and a range read with the slice', async () => {
    await t.call('PUT', '/api/fs/file?path=cond.md', '0123456789');
    const first = await t.call('GET', '/api/fs/file?path=cond.md');
    expect(first.headers.get('content-type')).toContain('text/markdown');
    const etag = first.headers.get('etag');
    expect(etag).toBeTruthy();
    const again = await t.call('GET', '/api/fs/file?path=cond.md', undefined, { 'If-None-Match': etag! });
    expect(again.status).toBe(304);
    const slice = await t.call('GET', '/api/fs/file?path=cond.md', undefined, { Range: 'bytes=2-5' });
    expect(slice.status).toBe(206);
    expect(await slice.text()).toBe('2345');
  });

  it('round-trips binary data unchanged', async () => {
    const bytes = new Uint8Array([0, 255, 1, 254, 13, 10, 0]);
    await t.call('PUT', '/api/fs/file?path=bin/blob.bin', bytes);
    const back = new Uint8Array(await (await t.call('GET', '/api/fs/file?path=bin/blob.bin')).arrayBuffer());
    expect([...back]).toEqual([...bytes]);
  });

  it('streams a file that grew past the whole-read limit after it was first looked at', async () => {
    const big = Buffer.alloc(17 * 1024 * 1024, 0x61);
    await fs.writeFile(path.join(t.vaultDir, 'grown.bin'), big);
    // The race: the path stat saw a small version, then the file was replaced by this large one.
    const stat = vi.spyOn(t.hakdoc.vault, 'stat').mockResolvedValueOnce({ type: 'file', ctime: 1, mtime: 1, size: 3 });
    const probe = await fs.open(path.join(t.vaultDir, 'grown.bin'), 'r');
    const readFile = vi.spyOn(Object.getPrototypeOf(probe) as fs.FileHandle, 'readFile');
    await probe.close();
    try {
      const res = await t.call('GET', '/api/fs/file?path=grown.bin');
      expect(res.status).toBe(200);
      expect((await res.arrayBuffer()).byteLength).toBe(big.length);
      expect(res.headers.get('x-hakdoc-size')).toBe(String(big.length));
      expect(readFile).not.toHaveBeenCalled();
    } finally {
      stat.mockRestore();
      readFile.mockRestore();
    }
  });

  it('honours the requested mtime', async () => {
    const res = await t.call('PUT', '/api/fs/file?path=dated.md&mtime=1700000000000', 'x');
    expect((await res.json()).stat.mtime).toBe(1700000000000);
  });

  it('rejects a write when the file changed since the client read it', async () => {
    const first = await (await t.call('PUT', '/api/fs/file?path=conflict.md', 'one')).json();
    await fs.writeFile(path.join(t.vaultDir, 'conflict.md'), 'changed elsewhere');
    await fs.utimes(path.join(t.vaultDir, 'conflict.md'), new Date(), new Date(first.stat.mtime + 5000));

    const stale = await t.call('PUT', `/api/fs/file?path=conflict.md&ifMtime=${first.stat.mtime}`, 'two');
    expect(stale.status).toBe(409);
    const body = await stale.json();
    expect(body.error.code).toBe('ECONFLICT');
    expect(await fs.readFile(path.join(t.vaultDir, 'conflict.md'), 'utf8')).toBe('changed elsewhere');

    const fresh = await t.call('PUT', `/api/fs/file?path=conflict.md&ifMtime=${body.error.details.stat.mtime}`, 'two');
    expect(fresh.status).toBe(200);
  });

  it('appends', async () => {
    await t.call('PUT', '/api/fs/file?path=log.md', 'a');
    await t.call('POST', '/api/fs/append?path=log.md', 'b');
    expect(await fs.readFile(path.join(t.vaultDir, 'log.md'), 'utf8')).toBe('ab');
  });

  it('reads many files in one call and reports missing ones as null', async () => {
    await t.call('PUT', '/api/fs/file?path=many/a.md', 'A');
    const res = await (await t.call('POST', '/api/fs/read-many', { paths: ['many/a.md', 'many/zzz.md'] })).json();
    expect(res.files['many/a.md'].data).toBe('A');
    expect(res.files['many/zzz.md']).toBeNull();
  });

  it('returns 404 for a missing file', async () => {
    const res = await t.call('GET', '/api/fs/file?path=missing.md');
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe('ENOENT');
  });
});

describe('listing', () => {
  it('tree hides dot entries, list shows them', async () => {
    await t.call('PUT', '/api/fs/file?path=.obsidian/app.json', '{}');
    await t.call('PUT', '/api/fs/file?path=notes/a.md', 'a');

    const tree = await (await t.call('GET', '/api/fs/tree')).json();
    const paths = tree.entries.map((entry: { path: string }) => entry.path);
    expect(paths).toContain('notes');
    expect(paths).toContain('notes/a.md');
    expect(paths.some((p: string) => p.startsWith('.obsidian'))).toBe(false);
    expect(paths.indexOf('notes')).toBeLessThan(paths.indexOf('notes/a.md'));

    const root = await (await t.call('GET', '/api/fs/list?path=')).json();
    expect(root.folders).toContain('.obsidian');
    const config = await (await t.call('GET', `/api/fs/list?path=.obsidian`)).json();
    expect(config.files).toEqual(['.obsidian/app.json']);
  });
});

describe('moving and deleting', () => {
  it('renames without overwriting', async () => {
    await t.call('PUT', '/api/fs/file?path=mv/a.md', 'a');
    await t.call('PUT', '/api/fs/file?path=mv/b.md', 'b');
    const clash = await t.call('POST', '/api/fs/rename', { from: 'mv/a.md', to: 'mv/b.md' });
    expect(clash.status).toBe(409);
    const ok = await t.call('POST', '/api/fs/rename', { from: 'mv/a.md', to: 'mv/sub/c.md' });
    expect(ok.status).toBe(200);
    expect(await fs.readFile(path.join(t.vaultDir, 'mv/sub/c.md'), 'utf8')).toBe('a');
  });

  it('refuses to move a folder into itself', async () => {
    await t.call('POST', '/api/fs/mkdir', { path: 'self/inner' });
    const res = await t.call('POST', '/api/fs/rename', { from: 'self', to: 'self/inner/self' });
    expect(res.status).toBe(400);
  });

  it('copies, removes files and folders', async () => {
    await t.call('PUT', '/api/fs/file?path=rm/a.md', 'a');
    expect((await t.call('POST', '/api/fs/copy', { from: 'rm/a.md', to: 'rm/b.md' })).status).toBe(200);
    expect((await t.call('POST', '/api/fs/remove', { path: 'rm/a.md' })).status).toBe(200);
    expect((await t.call('POST', '/api/fs/rmdir', { path: 'rm', recursive: false })).status).toBe(409);
    expect((await t.call('POST', '/api/fs/rmdir', { path: 'rm', recursive: true })).status).toBe(200);
    await expect(fs.stat(path.join(t.vaultDir, 'rm'))).rejects.toThrow();
  });

  it('moves deleted items to .trash without clobbering earlier ones', async () => {
    await t.call('PUT', '/api/fs/file?path=t1/note.md', 'first');
    await t.call('PUT', '/api/fs/file?path=t2/note.md', 'second');
    const a = await (await t.call('POST', '/api/fs/trash', { path: 't1/note.md' })).json();
    const b = await (await t.call('POST', '/api/fs/trash', { path: 't2/note.md' })).json();
    expect(a.trashedTo).toBe('.trash/note.md');
    expect(b.trashedTo).toBe('.trash/note 2.md');
    expect(await fs.readFile(path.join(t.vaultDir, '.trash/note 2.md'), 'utf8')).toBe('second');
  });
});

describe('confinement', () => {
  it('rejects paths that climb out of the vault', async () => {
    for (const bad of ['../outside.md', 'a/../../outside.md', '..\\outside.md']) {
      const res = await t.call('PUT', `/api/fs/file?path=${q(bad)}`, 'x');
      expect(res.status, bad).toBe(400);
    }
    // An absolute path is treated as vault-relative, never as a host path.
    const abs = await t.call('PUT', `/api/fs/file?path=${q('/etc/hakdoc-test')}`, 'x');
    expect(abs.status).toBe(200);
    expect(await fs.readFile(path.join(t.vaultDir, 'etc/hakdoc-test'), 'utf8')).toBe('x');
  });

  it('does not follow a symlink that leaves the vault', async () => {
    const outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hakdoc-outside-')));
    await fs.writeFile(path.join(outside, 'secret.txt'), 'secret');
    await fs.symlink(outside, path.join(t.vaultDir, 'escape'));

    expect((await t.call('GET', '/api/fs/file?path=escape/secret.txt')).status).toBe(403);
    expect((await t.call('PUT', '/api/fs/file?path=escape/new.txt', 'x')).status).toBe(403);
    await expect(fs.stat(path.join(outside, 'new.txt'))).rejects.toThrow();
    const tree = await (await t.call('GET', '/api/fs/tree')).json();
    expect(tree.entries.some((entry: { path: string }) => entry.path.startsWith('escape'))).toBe(false);
    await fs.rm(outside, { recursive: true, force: true });
  });
});

describe('request guard', () => {
  it('refuses state-changing calls without the client header', async () => {
    const res = await fetch(`${t.base}/api/fs/mkdir`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: 'forged' }),
    });
    expect(res.status).toBe(403);
    await expect(fs.stat(path.join(t.vaultDir, 'forged'))).rejects.toThrow();
  });

  it('refuses requests another site made from the browser', async () => {
    const crossSite = await t.call('GET', '/api/fs/tree', undefined, { 'sec-fetch-site': 'cross-site' });
    expect(crossSite.status).toBe(403);
    const foreignOrigin = await t.call('GET', '/api/fs/tree', undefined, { origin: 'https://evil.example' });
    expect(foreignOrigin.status).toBe(403);
    const sameOrigin = await t.call('GET', '/api/fs/tree', undefined, { origin: t.base, 'sec-fetch-site': 'same-origin' });
    expect(sameOrigin.status).toBe(200);
  });

  /** A request with a Host header of our choosing, which fetch does not allow. */
  function rawRequest(method: string, route: string, headers: Record<string, string>, body?: string): Promise<number> {
    return new Promise((resolve, reject) => {
      const request = http.request(`${t.base}${route}`, { method, headers, agent: false }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      request.on('error', reject);
      request.end(body);
    });
  }

  it('judges a DNS-rebinding page by its Host header, whatever X-Forwarded-Host it adds', async () => {
    const rebound = { host: 'evil.example:14296', 'sec-fetch-site': 'same-origin' };
    expect(await rawRequest('GET', '/api/fs/tree', rebound)).toBe(403);
    // A page script can set X-Forwarded-Host on its own same-origin fetch; it cannot set Host.
    expect(await rawRequest('GET', '/api/fs/tree', { ...rebound, 'x-forwarded-host': 'localhost' })).toBe(403);
    expect(await rawRequest('GET', '/api/fs/tree', { host: 'localhost', 'x-forwarded-host': 'evil.example' })).toBe(403);
  });

  it('serves a reverse proxy that keeps or rewrites Host and names the public host in X-Forwarded-Host', async () => {
    const publicName = 'hakdoc.tail1234.ts.net';
    const post = (host: string) =>
      rawRequest('POST', '/api/fs/mkdir', {
        host,
        'x-forwarded-host': publicName,
        origin: `https://${publicName}`,
        'sec-fetch-site': 'same-origin',
        'x-hakdoc-client': 'test-client',
        'content-type': 'application/json',
      }, JSON.stringify({ path: `proxied-${host.length}` }));
    expect(await post(publicName)).toBe(200);
    expect(await post(new URL(t.base).host)).toBe(200);
  });
});

describe('search', () => {
  it('finds content and file-name matches, case-insensitively', async () => {
    await t.call('PUT', '/api/fs/file?path=search/Alpha.md', 'first line\nThe Quick brown fox\n');
    await t.call('PUT', '/api/fs/file?path=search/quick-notes.md', 'nothing here');
    const res = await (await t.call('POST', '/api/fs/search', { query: 'quick' })).json();
    const byPath = Object.fromEntries(res.results.map((r: { path: string }) => [r.path, r]));
    expect(byPath['search/Alpha.md'].matches[0]).toMatchObject({ line: 1, col: 4 });
    expect(byPath['search/quick-notes.md'].nameMatch).toBe(true);
  });
});

describe('events', () => {
  it('pushes changes over the WebSocket, attributed to the client that made them', async () => {
    const ws = new WebSocket(`${t.base.replace('http', 'ws')}/api/events`);
    const messages: Array<Record<string, unknown>> = [];
    ws.on('message', (data) => messages.push(JSON.parse(String(data))));
    await new Promise((resolve) => ws.once('open', resolve));

    await t.call('PUT', '/api/fs/file?path=live/new.md', 'hi', { 'x-hakdoc-client': 'client-A' });
    await fs.writeFile(path.join(t.vaultDir, 'live', 'external.md'), 'from disk');

    const waitFor = async (predicate: (m: Record<string, unknown>) => boolean) => {
      for (let i = 0; i < 400; i++) {
        const hit = messages.find(predicate);
        if (hit) return hit;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`event not received; got ${JSON.stringify(messages)}`);
    };

    expect(messages[0]).toMatchObject({ type: 'hello' });
    const viaApi = await waitFor((m) => m.type === 'change' && m.path === 'live/new.md');
    expect(viaApi).toMatchObject({ event: 'create', origin: 'client-A' });
    const external = await waitFor((m) => m.type === 'change' && m.path === 'live/external.md');
    expect(external.event).toBe('create');
    expect(external.stat).toMatchObject({ type: 'file', size: 9 });
    ws.close();
  });

  it('answers an upgrade to any other path with 404 and closes the connection', async () => {
    const upgrade = (target: string) => {
      const socket = net.connect(Number(new URL(t.base).port), '127.0.0.1');
      return new Promise<{ reply: string; closed: boolean }>((resolve) => {
        let reply = '';
        const timer = setTimeout(() => {
          socket.destroy();
          resolve({ reply, closed: false });
        }, 2000);
        socket.on('data', (chunk) => (reply += String(chunk)));
        socket.on('close', () => {
          clearTimeout(timer);
          resolve({ reply, closed: true });
        });
        socket.on('error', () => undefined);
        socket.write(
          `GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
            'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n',
        );
        // Half-close, as a client that gives up does: the server must still let go of its end.
        socket.end();
      });
    };
    for (const target of ['/elsewhere', '//']) {
      const outcome = await upgrade(target);
      expect(outcome.reply, target).toMatch(/^HTTP\/1\.1 404 /);
      expect(outcome.closed, target).toBe(true);
    }
  });

  it('refuses a WebSocket whose Host is foreign, whatever X-Forwarded-Host says', async () => {
    const open = (headers: Record<string, string>) => {
      const ws = new WebSocket(`${t.base.replace('http', 'ws')}/api/events`, { headers });
      return new Promise<string>((resolve) => {
        ws.once('open', () => {
          ws.close();
          resolve('open');
        });
        ws.once('error', () => resolve('refused'));
      });
    };
    expect(await open({ host: 'evil.example:14296' })).toBe('refused');
    expect(await open({ host: 'evil.example:14296', 'x-forwarded-host': 'localhost' })).toBe('refused');
    expect(await open({ host: 'localhost' })).toBe('open');
  });

  it('refuses a WebSocket opened from another site', async () => {
    const ws = new WebSocket(`${t.base.replace('http', 'ws')}/api/events`, { origin: 'https://evil.example' });
    const outcome = await new Promise<string>((resolve) => {
      ws.once('open', () => resolve('open'));
      ws.once('error', () => resolve('refused'));
    });
    expect(outcome).toBe('refused');
  });
});

describe('write safety', () => {
  let t: TestServer;
  beforeAll(async () => {
    t = await startTestServer();
  });
  afterAll(async () => {
    await t.stop();
  });

  it('lets exactly one of several simultaneous conditional writes win', async () => {
    const base = (await (await t.call('PUT', '/api/fs/file?path=race.md', 'base')).json()).stat.mtime;
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) => t.call('PUT', `/api/fs/file?path=race.md&ifMtime=${base}`, `writer ${i}`)),
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses.filter((s) => s === 409)).toHaveLength(7);
  });

  it('moves the modification time forward on every write', async () => {
    let last = (await (await t.call('PUT', '/api/fs/file?path=tick.md', '0')).json()).stat.mtime;
    for (let i = 1; i <= 40; i++) {
      const next = (await (await t.call('PUT', '/api/fs/file?path=tick.md', String(i))).json()).stat.mtime;
      expect(next).toBeGreaterThan(last);
      last = next;
    }
  });

  it('refuses a conditional append whose base is stale', async () => {
    const first = (await (await t.call('PUT', '/api/fs/file?path=log.md', 'a')).json()).stat.mtime;
    expect((await t.call('POST', `/api/fs/append?path=log.md&ifMtime=${first}`, 'b')).status).toBe(200);
    // The same request again, as after a lost answer: it must not append twice.
    expect((await t.call('POST', `/api/fs/append?path=log.md&ifMtime=${first}`, 'b')).status).toBe(409);
    expect(await (await t.call('GET', '/api/fs/file?path=log.md')).text()).toBe('ab');
  });
});

describe('search first pass', () => {
  const lookup = async (terms: unknown): Promise<{ status: number; files: Record<string, number>; indexed: number }> => {
    const res = await t.call('POST', '/api/fs/search', { terms });
    const body = await res.json();
    return { status: res.status, files: Object.fromEntries(body.files ?? []), indexed: body.indexed };
  };

  it('reports which notes contain which terms, ignoring case and diacritics', async () => {
    await t.call('PUT', '/api/fs/file?path=pass/One.md', 'İstanbul is large.\nA quick fox.\n');
    await t.call('PUT', '/api/fs/file?path=pass/Two.md', 'Only the FOX lives here.');
    await t.call('PUT', '/api/fs/file?path=pass/istanbul.png', 'istanbul fox');
    const found = await lookup(['istanbul', 'fox', 'absent']);
    expect(found.status).toBe(200);
    expect(found.files['pass/One.md']).toBe(0b011);
    expect(found.files['pass/Two.md']).toBe(0b010);
    expect(found.files['pass/istanbul.png']).toBeUndefined();
    expect(found.indexed).toBeGreaterThanOrEqual(2);
  });

  it('follows writes, renames and deletions made through the API at once', async () => {
    await t.call('PUT', '/api/fs/file?path=pass/Live.md', 'zebra');
    expect((await lookup(['zebra'])).files['pass/Live.md']).toBe(1);
    await t.call('PUT', '/api/fs/file?path=pass/Live.md', 'giraffe');
    expect((await lookup(['zebra'])).files['pass/Live.md']).toBeUndefined();
    expect((await lookup(['giraffe'])).files['pass/Live.md']).toBe(1);
    await t.call('POST', '/api/fs/rename', { from: 'pass/Live.md', to: 'pass/Moved.md' });
    const moved = await lookup(['giraffe']);
    expect(moved.files['pass/Live.md']).toBeUndefined();
    expect(moved.files['pass/Moved.md']).toBe(1);
    await t.call('POST', '/api/fs/remove', { path: 'pass/Moved.md' });
    expect((await lookup(['giraffe'])).files['pass/Moved.md']).toBeUndefined();
  });

  it('rejects an empty or oversized term list', async () => {
    expect((await lookup([])).status).toBe(400);
    expect((await lookup([''])).status).toBe(400);
    expect((await lookup(Array.from({ length: 31 }, (_, index) => `t${index}`))).status).toBe(400);
  });
});
