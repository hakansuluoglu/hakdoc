import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestServer, type TestServer } from './helpers.ts';

// The built client as the server delivers it: compressed for clients that accept it, the same
// bytes after decoding, the same caching policy, and a real 404 for a hashed file that is gone.

let server: TestServer;
let webDir: string;
const script = `export const text = ${JSON.stringify('lorem ipsum dolor sit amet '.repeat(400))};\n`;
const page = `<!doctype html><title>app</title>${'<p>app shell</p>'.repeat(120)}`;

interface Raw {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

/** A request without the transparent decoding `fetch` does. */
function raw(route: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const req = http.request(server.base + route, { method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
}

beforeAll(async () => {
  webDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hakdoc-web-')));
  await fs.mkdir(path.join(webDir, 'assets'));
  await fs.mkdir(path.join(webDir, 'icons'));
  await fs.writeFile(path.join(webDir, 'index.html'), page);
  await fs.writeFile(path.join(webDir, 'sw.js'), `// worker\n${'self.x = 1;\n'.repeat(200)}`);
  await fs.writeFile(path.join(webDir, 'assets', 'app-abc123.js'), script);
  await fs.writeFile(path.join(webDir, 'assets', 'tiny-abc123.js'), 'export {};\n');
  await fs.writeFile(path.join(webDir, 'icons', 'icon.png'), Buffer.alloc(4096, 7));
  server = await startTestServer({ webDir });
});

afterAll(async () => {
  await server.stop();
  await fs.rm(webDir, { recursive: true, force: true });
});

describe('compressed delivery of the web client', () => {
  it('sends a script with brotli when the client accepts it, and the bytes decode to the file', async () => {
    const res = await raw('/assets/app-abc123.js', { 'accept-encoding': 'gzip, deflate, br' });
    expect(res.status).toBe(200);
    expect(res.headers['content-encoding']).toBe('br');
    expect(res.headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect(res.headers.vary).toBe('Accept-Encoding');
    expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(Number(res.headers['content-length'])).toBe(res.body.length);
    expect(res.body.length).toBeLessThan(script.length / 4);
    expect(zlib.brotliDecompressSync(res.body).toString()).toBe(script);
  });

  it('falls back to gzip, and to the plain file for a client that accepts neither', async () => {
    const gz = await raw('/assets/app-abc123.js', { 'accept-encoding': 'gzip' });
    expect(gz.headers['content-encoding']).toBe('gzip');
    expect(zlib.gunzipSync(gz.body).toString()).toBe(script);
    const refused = await raw('/assets/app-abc123.js', { 'accept-encoding': 'br;q=0, identity' });
    expect(refused.headers['content-encoding']).toBeUndefined();
    expect(refused.body.toString()).toBe(script);
    const plain = await raw('/assets/app-abc123.js');
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.body.toString()).toBe(script);
  });

  it('compresses the page and the service worker, which must be revalidated every time', async () => {
    for (const route of ['/', '/index.html', '/sw.js']) {
      const res = await raw(route, { 'accept-encoding': 'br' });
      expect(res.headers['content-encoding'], route).toBe('br');
      expect(res.headers['cache-control'], route).toBe('no-cache');
    }
    expect(zlib.brotliDecompressSync((await raw('/', { 'accept-encoding': 'br' })).body).toString()).toBe(page);
  });

  it('answers a revalidation with 304', async () => {
    const first = await raw('/sw.js', { 'accept-encoding': 'br' });
    const etag = String(first.headers.etag);
    expect(etag).toMatch(/^W\/".+-br"$/);
    const again = await raw('/sw.js', { 'accept-encoding': 'br', 'if-none-match': etag });
    expect(again.status).toBe(304);
    expect(again.body.length).toBe(0);
  });

  it('notices a file that was replaced', async () => {
    const file = path.join(webDir, 'sw.js');
    const next = `// worker 2\n${'self.y = 2;\n'.repeat(300)}`;
    await fs.writeFile(file, next);
    await fs.utimes(file, new Date(), new Date(Date.now() + 5000));
    const res = await raw('/sw.js', { 'accept-encoding': 'br' });
    expect(zlib.brotliDecompressSync(res.body).toString()).toBe(next);
  });

  it('leaves small files, images and range requests to the plain handler', async () => {
    const tiny = await raw('/assets/tiny-abc123.js', { 'accept-encoding': 'br' });
    expect(tiny.headers['content-encoding']).toBeUndefined();
    expect(tiny.body.toString()).toBe('export {};\n');
    const image = await raw('/icons/icon.png', { 'accept-encoding': 'br' });
    expect(image.headers['content-encoding']).toBeUndefined();
    expect(image.body.length).toBe(4096);
    const range = await raw('/assets/app-abc123.js', { 'accept-encoding': 'br', range: 'bytes=0-9' });
    expect(range.status).toBe(206);
    expect(range.body.toString()).toBe(script.slice(0, 10));
  });

  it('answers HEAD without a body', async () => {
    const res = await raw('/assets/app-abc123.js', { 'accept-encoding': 'br' }, 'HEAD');
    expect(res.status).toBe(200);
    expect(res.headers['content-encoding']).toBe('br');
    expect(res.body.length).toBe(0);
  });

  it('does not reach outside the web folder', async () => {
    const res = await raw('/assets/..%2f..%2fpackage.json', { 'accept-encoding': 'br' });
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.body.toString()).not.toContain('"dependencies"');
  });
});

describe('paths that are not files', () => {
  it('serves the app for any page path and never for the API', async () => {
    const pageRes = await raw('/some/deep/link', { 'accept-encoding': 'identity' });
    expect(pageRes.status).toBe(200);
    expect(pageRes.body.toString()).toBe(page);
    expect((await raw('/api/nope')).status).toBe(404);
  });

  it('answers 404 for a hashed file that no longer exists, instead of the page', async () => {
    const res = await raw('/assets/app-old999.js', { 'accept-encoding': 'br' });
    expect(res.status).toBe(404);
    expect(res.body.toString()).not.toContain('<!doctype html>');
  });
});
