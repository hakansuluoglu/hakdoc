import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import type { RequestHandler } from 'express';

// Compressed delivery of the built web client. The app's scripts and stylesheet are text: sent as
// they are they weigh about 2.6 MB, compressed about a third of that, which is most of the wait
// on a first start (or after an update) over a slow link. Each file is compressed once, on its
// first request, and kept in memory: the build's file names carry a content hash, so a compressed
// copy stays valid for as long as the file's size and time do.
//
// Mounted in front of `express.static`; everything this does not handle falls through to it.

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

const TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
};

/** Smaller files gain nothing worth a header. */
const MIN_BYTES = 1024;
/** Source maps are large and only read by developer tools; they are not worth memory. */
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_CACHE_BYTES = 96 * 1024 * 1024;

type Encoding = 'br' | 'gzip';

interface Entry {
  mtimeMs: number;
  size: number;
  body: Promise<Buffer>;
  bytes: number;
}

export interface CompressedStaticOptions {
  /** Sets the caching policy of a response, as the plain static handler does. */
  setHeaders?: (res: Parameters<RequestHandler>[1], filePath: string) => void;
}

function chooseEncoding(header: string | string[] | undefined): Encoding | null {
  const accepted = String(header ?? '')
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter((part) => !/;\s*q=0(\.0+)?\s*$/.test(part))
    .map((part) => part.split(';')[0]);
  if (accepted.includes('br')) return 'br';
  if (accepted.includes('gzip')) return 'gzip';
  return null;
}

/** Serves compressible files under `root` with `Content-Encoding: br` or `gzip` when the client accepts it. */
export function compressedStatic(root: string, options: CompressedStaticOptions = {}): RequestHandler {
  const base = path.resolve(root);
  const cache = new Map<string, Entry>();
  let cachedBytes = 0;

  const compress = (file: string, encoding: Encoding, size: number): Promise<Buffer> =>
    fs.promises.readFile(file).then((data) =>
      encoding === 'br'
        ? brotli(data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: size } })
        : gzip(data, { level: 7 }),
    );

  return (req, res, next) => {
    if ((req.method !== 'GET' && req.method !== 'HEAD') || req.headers.range) return next();
    const encoding = chooseEncoding(req.headers['accept-encoding']);
    if (!encoding) return next();
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch {
      return next();
    }
    if (pathname.endsWith('/')) pathname += 'index.html';
    const type = TYPES[path.extname(pathname).toLowerCase()];
    if (!type || pathname.includes('\0')) return next();
    const file = path.join(base, pathname);
    // Dot files and anything outside the folder are the static handler's to refuse.
    if (!file.startsWith(base + path.sep) || pathname.split('/').some((part) => part.startsWith('.'))) return next();

    void (async () => {
      let stat: fs.Stats;
      try {
        stat = await fs.promises.stat(file);
      } catch {
        return next();
      }
      if (!stat.isFile() || stat.size < MIN_BYTES || stat.size > MAX_FILE_BYTES) return next();

      const etag = `W/"${stat.size.toString(16)}-${Math.round(stat.mtimeMs).toString(16)}-${encoding}"`;
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('ETag', etag);
      res.setHeader('Last-Modified', stat.mtime.toUTCString());
      options.setHeaders?.(res, file);
      if (req.headers['if-none-match'] === etag) {
        res.status(304).end();
        return;
      }

      const key = `${encoding}:${file}`;
      let entry = cache.get(key);
      if (!entry || entry.mtimeMs !== stat.mtimeMs || entry.size !== stat.size) {
        if (entry) cachedBytes -= entry.bytes;
        const created: Entry = { mtimeMs: stat.mtimeMs, size: stat.size, body: compress(file, encoding, stat.size), bytes: 0 };
        entry = created;
        cache.set(key, created);
        created.body.then(
          (body) => {
            created.bytes = body.length;
            cachedBytes += body.length;
            // Oldest first; a server that has served every on-demand chunk stays bounded.
            for (const [oldKey, old] of cache) {
              if (cachedBytes <= MAX_CACHE_BYTES) break;
              if (old === created) continue;
              cache.delete(oldKey);
              cachedBytes -= old.bytes;
            }
          },
          () => {
            if (cache.get(key) === created) cache.delete(key);
          },
        );
      }
      let body: Buffer;
      try {
        body = await entry.body;
      } catch {
        return next();
      }
      res.setHeader('Content-Type', type);
      res.setHeader('Content-Encoding', encoding);
      res.setHeader('Content-Length', String(body.length));
      res.status(200).end(req.method === 'HEAD' ? undefined : body);
    })();
  };
}
