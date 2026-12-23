import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import { pipeline } from 'node:stream';
import express, { type Request, type Response, type Router } from 'express';

/**
 * Backs the plugin API's `requestUrl`: plugins expect HTTP requests that are not
 * subject to the browser's cross-origin rules, so the server makes them.
 *
 *   POST /api/request   { url, method?, headers?, body? (base64) }
 *   → 200, body = one JSON line `{ status, headers }` + "\n" + the upstream body bytes
 *
 * Because this server sits inside a home network, requests to private, loopback
 * and tailnet addresses are refused unless the host is explicitly allow-listed.
 */
export interface ProxyOptions {
  /** Hosts (`name` or `name:port`) that may be reached even though they are private, e.g. a local model server. */
  allowHosts: string[];
  timeoutMs?: number;
  maxRedirects?: number;
}

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'content-length',
]);

/** Header names that carry credentials: Authorization, Cookie, X-Api-Key, X-Auth-Token and the like. */
const CREDENTIAL_HEADER = /auth|cookie|key|token|secret|session/i;

const PRIVATE_V4: Array<[number, number]> = [
  [0x00000000, 8], // "this" network
  [0x0a000000, 8], // 10/8
  [0x64400000, 10], // 100.64/10 (carrier-grade NAT, used by tailnets)
  [0x7f000000, 8], // loopback
  [0xa9fe0000, 16], // link-local
  [0xac100000, 12], // 172.16/12
  [0xc0000000, 24], // 192.0.0/24
  [0xc0a80000, 16], // 192.168/16
  [0xc6120000, 15], // 198.18/15 benchmarking
  [0xe0000000, 4], // multicast
  [0xf0000000, 4], // reserved
];

function v4ToInt(address: string): number {
  return address.split('.').reduce((acc, part) => ((acc << 8) | Number(part)) >>> 0, 0);
}

/** The eight 16-bit groups of an address `net.isIPv6` accepts. */
function v6Groups(address: string): number[] {
  let text = address.toLowerCase().replace(/%.*$/, '');
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(text)?.[1];
  if (dotted) {
    const value = v4ToInt(dotted);
    text = `${text.slice(0, -dotted.length)}${(value >>> 16).toString(16)}:${(value & 0xffff).toString(16)}`;
  }
  const [head = '', tail] = text.split('::');
  const left = head === '' ? [] : head.split(':');
  const right = tail === undefined || tail === '' ? [] : tail.split(':');
  const fill = tail === undefined ? [] : new Array<string>(8 - left.length - right.length).fill('0');
  return [...left, ...fill, ...right].map((group) => parseInt(group, 16));
}

export function isPrivateAddress(address: string): boolean {
  if (net.isIPv4(address)) {
    const value = v4ToInt(address);
    return PRIVATE_V4.some(([base, bits]) => value >>> (32 - bits) === base >>> (32 - bits));
  }
  if (net.isIPv6(address)) {
    const lower = address.toLowerCase();
    // An IPv4 address carried in the low 32 bits is classified as that address. The URL parser
    // writes [::ffff:127.0.0.1] as [::ffff:7f00:1], and a connection to it still reaches 127.0.0.1.
    const groups = v6Groups(lower);
    const [g6 = 0, g7 = 0] = groups.slice(6);
    const embedded = `${g6 >>> 8}.${g6 & 0xff}.${g7 >>> 8}.${g7 & 0xff}`;
    const zeroPrefix = groups.slice(0, 5).every((group) => group === 0);
    if (zeroPrefix && groups[5] === 0xffff) return isPrivateAddress(embedded); // mapped ::ffff:0:0/96
    if (zeroPrefix && groups[5] === 0) return true; // ::/96: unspecified, loopback, IPv4-compatible
    if (groups[0] === 0x64 && groups[1] === 0xff9b && groups.slice(2, 6).every((group) => group === 0)) {
      return isPrivateAddress(embedded); // NAT64 64:ff9b::/96
    }
    return (
      lower === '::' ||
      lower === '::1' ||
      /^f[cd]/.test(lower) || // unique local fc00::/7
      /^fe[89ab]/.test(lower) || // link-local fe80::/10
      lower.startsWith('ff') // multicast
    );
  }
  return true; // Not an IP address at all: refuse.
}

export class ProxyRefused extends Error {}

function makeLookup(allowed: boolean): net.LookupFunction {
  return (hostname, options, callback) => {
    dns.lookup(hostname, { ...(options as dns.LookupOptions), all: true }, (error, addresses) => {
      if (error) return callback(error, '', 0);
      const list = addresses as dns.LookupAddress[];
      if (!allowed && list.some((entry) => isPrivateAddress(entry.address))) {
        return callback(new ProxyRefused(`requests to private address space are not allowed (${hostname})`), '', 0);
      }
      const first = list[0];
      if (!first) return callback(new Error(`no address for ${hostname}`), '', 0);
      if ((options as dns.LookupOptions).all) {
        (callback as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, list);
      } else {
        callback(null, first.address, first.family);
      }
    });
  };
}

function isAllowedHost(url: URL, allowHosts: string[]): boolean {
  const host = url.hostname.toLowerCase();
  const hostPort = `${host}:${url.port || (url.protocol === 'https:' ? '443' : '80')}`;
  return allowHosts.some((entry) => entry === host || entry === hostPort);
}

interface Upstream {
  status: number;
  headers: Record<string, string>;
  body: NodeJS.ReadableStream;
}

function requestOnce(
  url: URL,
  method: string,
  headers: Record<string, string>,
  body: Buffer | undefined,
  options: ProxyOptions,
): Promise<{ response: http.IncomingMessage }> {
  return new Promise((resolve, reject) => {
    const allowed = isAllowedHost(url, options.allowHosts);
    // A literal IP never goes through DNS, so check it here.
    const literal = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(literal) && !allowed && isPrivateAddress(literal)) {
      reject(new ProxyRefused(`requests to private address space are not allowed (${url.hostname})`));
      return;
    }
    const transport = url.protocol === 'https:' ? https : http;
    const request = transport.request(
      url,
      { method, headers, lookup: makeLookup(allowed), timeout: options.timeoutMs ?? 120_000 },
      (response) => resolve({ response }),
    );
    request.on('timeout', () => request.destroy(new Error('upstream request timed out')));
    request.on('error', reject);
    if (body && body.length > 0) request.write(body);
    request.end();
  });
}

async function fetchUpstream(
  target: URL,
  method: string,
  headers: Record<string, string>,
  body: Buffer | undefined,
  options: ProxyOptions,
): Promise<Upstream> {
  let url = target;
  let currentMethod = method;
  let currentBody = body;
  for (let hop = 0; hop <= (options.maxRedirects ?? 5); hop++) {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new ProxyRefused(`unsupported protocol ${url.protocol}`);
    }
    const { response } = await requestOnce(url, currentMethod, headers, currentBody, options);
    const status = response.statusCode ?? 0;
    const location = response.headers.location;
    if ([301, 302, 303, 307, 308].includes(status) && location) {
      response.resume();
      const next = new URL(location, url);
      if (next.origin !== url.origin) {
        // Like a browser, but wider: credentials a plugin meant for one service never follow a
        // redirect to another origin (another host, port, or a downgrade to http).
        for (const name of Object.keys(headers)) {
          if (CREDENTIAL_HEADER.test(name)) delete headers[name];
        }
      }
      url = next;
      if (status === 303 || ((status === 301 || status === 302) && currentMethod === 'POST')) {
        currentMethod = 'GET';
        currentBody = undefined;
        delete headers['content-type'];
      }
      continue;
    }
    const outHeaders: Record<string, string> = {};
    for (const [name, value] of Object.entries(response.headers)) {
      if (value === undefined) continue;
      outHeaders[name] = Array.isArray(value) ? value.join(', ') : value;
    }
    let stream: NodeJS.ReadableStream = response;
    const encoding = (response.headers['content-encoding'] ?? '').toLowerCase();
    const decoder =
      encoding === 'gzip' || encoding === 'x-gzip'
        ? zlib.createGunzip()
        : encoding === 'deflate'
          ? zlib.createInflate()
          : encoding === 'br'
            ? zlib.createBrotliDecompress()
            : null;
    if (decoder && currentMethod !== 'HEAD' && status !== 204 && status !== 304) {
      stream = pipeline(response, decoder, () => undefined);
      delete outHeaders['content-encoding'];
      delete outHeaders['content-length'];
    }
    return { status, headers: outHeaders, body: stream };
  }
  throw new Error('too many redirects');
}

export function requestProxyRoutes(options: ProxyOptions): Router {
  const router = express.Router();
  router.post('/', express.json({ limit: '64mb' }), (req: Request, res: Response) => {
    void handle(req, res, options);
  });
  return router;
}

async function handle(req: Request, res: Response, options: ProxyOptions): Promise<void> {
  let target: URL;
  try {
    target = new URL(String(req.body?.url));
  } catch {
    res.status(400).json({ error: { code: 'EINVAL', message: 'url is not valid' } });
    return;
  }
  const method = String(req.body?.method ?? 'GET').toUpperCase();
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries((req.body?.headers ?? {}) as Record<string, unknown>)) {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower) || typeof value !== 'string') continue;
    headers[lower] = value;
  }
  headers['accept-encoding'] ??= 'gzip, deflate, br';
  const body = typeof req.body?.body === 'string' ? Buffer.from(req.body.body, 'base64') : undefined;
  if (body) headers['content-length'] = String(body.length);

  try {
    const upstream = await fetchUpstream(target, method, headers, body, options);
    res.status(200);
    res.setHeader('Content-Type', 'application/vnd.hakdoc.proxied');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.write(JSON.stringify({ status: upstream.status, headers: upstream.headers }) + '\n');
    upstream.body.on('error', () => res.destroy());
    res.on('close', () => (upstream.body as NodeJS.ReadableStream & { destroy?: () => void }).destroy?.());
    upstream.body.pipe(res);
  } catch (error) {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const refused = error instanceof ProxyRefused;
    res.status(refused ? 403 : 502).json({
      error: { code: refused ? 'EACCES' : 'EUPSTREAM', message: (error as Error).message },
    });
  }
}
