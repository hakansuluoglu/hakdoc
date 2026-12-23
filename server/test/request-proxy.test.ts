import http from 'node:http';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isPrivateAddress } from '../http/request-proxy.ts';
import { startTestServer, type TestServer } from './helpers.ts';

let upstream: http.Server;
let upstreamPort: number;
/** A second upstream on another port, so another origin. */
let other: http.Server;
let otherPort: number;
let open: TestServer;
let locked: TestServer;

beforeAll(async () => {
  const handler: http.RequestListener = (req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      if (req.url === '/redirect') {
        res.writeHead(302, { location: '/echo' });
        res.end();
        return;
      }
      if (req.url === '/redirect-elsewhere') {
        res.writeHead(302, { location: `http://127.0.0.1:${otherPort}/echo` });
        res.end();
        return;
      }
      if (req.url === '/gzip') {
        res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' });
        res.end(zlib.gzipSync('compressed body'));
        return;
      }
      res.writeHead(req.url === '/teapot' ? 418 : 200, { 'content-type': 'application/json', 'x-upstream': 'yes' });
      res.end(
        JSON.stringify({
          method: req.method,
          url: req.url,
          auth: req.headers.authorization ?? null,
          cookie: req.headers.cookie ?? null,
          apiKey: req.headers['x-api-key'] ?? null,
          body: Buffer.concat(chunks).toString('utf8'),
        }),
      );
    });
  };
  upstream = http.createServer(handler);
  other = http.createServer(handler);
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
  upstreamPort = (upstream.address() as AddressInfo).port;
  otherPort = (other.address() as AddressInfo).port;
  open = await startTestServer({ proxyAllowHosts: [`127.0.0.1:${upstreamPort}`, `127.0.0.1:${otherPort}`] });
  locked = await startTestServer();
});

afterAll(async () => {
  await open.stop();
  await locked.stop();
  await new Promise((resolve) => upstream.close(resolve));
  await new Promise((resolve) => other.close(resolve));
});

async function proxied(t: TestServer, request: Record<string, unknown>) {
  const res = await t.call('POST', '/api/request', request);
  if (res.status !== 200) return { transport: res.status, error: await res.json() };
  const bytes = new Uint8Array(await res.arrayBuffer());
  const newline = bytes.indexOf(10);
  const meta = JSON.parse(new TextDecoder().decode(bytes.subarray(0, newline)));
  return { transport: 200, meta, body: new TextDecoder().decode(bytes.subarray(newline + 1)) };
}

describe('request proxy', () => {
  it('forwards method, headers and body and returns the upstream status and headers', async () => {
    const out = await proxied(open, {
      url: `http://127.0.0.1:${upstreamPort}/teapot`,
      method: 'POST',
      headers: { Authorization: 'Bearer abc', 'Content-Type': 'text/plain' },
      body: Buffer.from('hello').toString('base64'),
    });
    expect(out.meta.status).toBe(418);
    expect(out.meta.headers['x-upstream']).toBe('yes');
    expect(JSON.parse(out.body!)).toMatchObject({ method: 'POST', auth: 'Bearer abc', body: 'hello' });
  });

  it('follows redirects and decodes compressed bodies', async () => {
    const redirected = await proxied(open, { url: `http://127.0.0.1:${upstreamPort}/redirect` });
    expect(JSON.parse(redirected.body!).url).toBe('/echo');
    const gzip = await proxied(open, { url: `http://127.0.0.1:${upstreamPort}/gzip` });
    expect(gzip.body).toBe('compressed body');
    expect(gzip.meta.headers['content-encoding']).toBeUndefined();
  });

  it('keeps credentials on a same-origin redirect and drops them on a redirect to another origin', async () => {
    const headers = { Authorization: 'Bearer secret', Cookie: 'sid=1', 'X-Api-Key': 'k-123', Accept: 'application/json' };
    const same = await proxied(open, { url: `http://127.0.0.1:${upstreamPort}/redirect`, headers });
    expect(JSON.parse(same.body!)).toMatchObject({ url: '/echo', auth: 'Bearer secret', cookie: 'sid=1', apiKey: 'k-123' });
    const elsewhere = await proxied(open, { url: `http://127.0.0.1:${upstreamPort}/redirect-elsewhere`, headers });
    expect(JSON.parse(elsewhere.body!)).toMatchObject({ url: '/echo', auth: null, cookie: null, apiKey: null });
  });

  it('refuses private and loopback targets unless allow-listed', async () => {
    const out = await proxied(locked, { url: `http://127.0.0.1:${upstreamPort}/echo` });
    expect(out.transport).toBe(403);
    const byName = await proxied(locked, { url: `http://localhost:${upstreamPort}/echo` });
    expect(byName.transport).toBe(403);
    // The URL parser turns [::ffff:127.0.0.1] into [::ffff:7f00:1]; the connection still goes to loopback.
    const mapped = await proxied(locked, { url: `http://[::ffff:127.0.0.1]:${upstreamPort}/echo` });
    expect(mapped.transport).toBe(403);
  });

  it('rejects malformed and non-http urls', async () => {
    expect((await proxied(locked, { url: 'not a url' })).transport).toBe(400);
    expect((await proxied(locked, { url: 'file:///etc/passwd' })).transport).toBe(403);
  });
});

describe('isPrivateAddress', () => {
  it('classifies address ranges', () => {
    for (const address of ['127.0.0.1', '10.1.2.3', '192.168.1.31', '172.16.0.1', '172.31.255.255', '100.87.137.0', '169.254.1.1', '::1', 'fd7a:115c:a1e0::1', 'fe80::1', '::ffff:10.0.0.1']) {
      expect(isPrivateAddress(address), address).toBe(true);
    }
    // IPv4 inside IPv6: mapped (also in the hex form the URL parser writes), compatible, and NAT64.
    for (const address of ['::ffff:7f00:1', '::FFFF:C0A8:101', '0:0:0:0:0:ffff:ac11:1', '::ffff:6440:1', '::7f00:1', '::127.0.0.1', '64:ff9b::7f00:1', '64:ff9b::10.0.0.1', '::']) {
      expect(isPrivateAddress(address), address).toBe(true);
    }
    for (const address of ['::ffff:808:808', '::ffff:8.8.8.8', '64:ff9b::808:808']) {
      expect(isPrivateAddress(address), address).toBe(false);
    }
    for (const address of ['1.1.1.1', '8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111']) {
      expect(isPrivateAddress(address), address).toBe(false);
    }
  });
});
