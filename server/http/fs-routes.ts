import fs from 'node:fs/promises';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { VaultError, type VaultErrorCode } from '../vault/paths.ts';
import { toStat, type VaultFs, type WriteOptions } from '../vault/vault-fs.ts';
import type { VaultWatcher } from '../vault/watcher.ts';
import { MAX_LOOKUP_TERMS, SearchIndex, searchVault } from '../vault/search.ts';
import { clientIdOf } from './security.ts';

const STATUS: Record<VaultErrorCode, number> = {
  EINVAL: 400,
  ENOENT: 404,
  EEXIST: 409,
  EISDIR: 409,
  ENOTDIR: 409,
  ENOTEMPTY: 409,
  EACCES: 403,
  ECONFLICT: 409,
  ETOOBIG: 413,
};

const MAX_FILE_BYTES = '512mb';
/**
 * A file up to this size is answered from one open handle: its bytes and the size and times that
 * describe them then belong to the same version of the file. Larger files and range requests are
 * streamed.
 */
const WHOLE_READ_MAX_BYTES = 16 * 1024 * 1024;

type Handler = (req: Request, res: Response) => Promise<void>;

function route(handler: Handler) {
  return (req: Request, res: Response, next: NextFunction) => {
    handler(req, res).catch(next);
  };
}

function optionalNumber(value: unknown, name: string): number | undefined {
  if (value === undefined || value === '') return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) throw new VaultError('EINVAL', `${name} must be a number`);
  return parsed;
}

function writeOptions(req: Request): WriteOptions {
  return {
    mtime: optionalNumber(req.query.mtime, 'mtime'),
    ctime: optionalNumber(req.query.ctime, 'ctime'),
    ifMtime: optionalNumber(req.query.ifMtime, 'ifMtime'),
  };
}

function bodyBuffer(req: Request): Buffer {
  return Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
}

/**
 * The app probes for files that often do not exist (a plugin's data.json, the themes folder), and a
 * browser prints every 404 as an error in the console. With `quiet=1` a missing entry is answered
 * with an empty 204 and a marker header instead; the client turns that back into `ENOENT`.
 */
function answerQuietlyMissing(req: Request, res: Response, error: unknown): boolean {
  if (req.query.quiet !== '1' || !(error instanceof VaultError) || error.code !== 'ENOENT') return false;
  res.setHeader('X-Hakdoc-Missing', '1');
  res.setHeader('Cache-Control', 'no-store');
  res.status(204).end();
  return true;
}

export function fsRoutes(vault: VaultFs, watcher: VaultWatcher): Router {
  const router = express.Router();
  const json = express.json({ limit: '4mb' });
  const raw = express.raw({ type: () => true, limit: MAX_FILE_BYTES });

  // The search view's first pass answers from memory. The watcher keeps it current for changes
  // made behind the server's back; a change made through this API is noted the moment it is done,
  // so a search right after a save never sees the old text.
  const searchIndex = new SearchIndex(vault);
  watcher.on('change', (change) => searchIndex.noteChange(change));
  // Read the notes once the server is up, off any request: the first search is then as quick as the rest.
  watcher.once('ready', () => void searchIndex.warm());
  router.use((req, res, next) => {
    if (req.method !== 'GET' && req.path !== '/search' && req.path !== '/read-many') {
      res.on('finish', () => {
        if (res.statusCode >= 400) return;
        const path = req.query.path;
        if ((req.path === '/file' || req.path === '/append') && typeof path === 'string') searchIndex.noteChange({ event: 'modify', path, stat: { type: 'file' } });
        else searchIndex.invalidate();
      });
    }
    next();
  });

  router.get('/tree', route(async (_req, res) => {
    res.json({ entries: await vault.tree() });
  }));

  router.get('/list', route(async (req, res) => {
    try {
      res.json(await vault.list(req.query.path ?? ''));
    } catch (error) {
      if (!answerQuietlyMissing(req, res, error)) throw error;
    }
  }));

  router.get('/stat', route(async (req, res) => {
    res.json({ stat: await vault.stat(req.query.path ?? '') });
  }));

  // File bytes. Served with Range support so audio, video and PDFs can seek.
  router.get('/file', route(async (req, res) => {
    const { vaultPath, absolute } = await vault.resolver.resolve(req.query.path);
    const stat = await vault.stat(vaultPath);
    if (!stat) {
      const missing = new VaultError('ENOENT', `no such file: ${vaultPath}`);
      if (answerQuietlyMissing(req, res, missing)) return;
      throw missing;
    }
    if (stat.type !== 'file') throw new VaultError('EISDIR', `is a folder: ${vaultPath}`);
    res.setHeader('Cache-Control', 'no-cache');
    // Vault files are data, never pages: stop the browser from running them as documents.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src 'self'");
    let described = stat;
    if (!req.headers.range && stat.size <= WHOLE_READ_MAX_BYTES) {
      // Stat-then-stream can pair the size of one version with the bytes of the next when a write
      // (an atomic replace) lands in between: the reader then got the first bytes of the new file,
      // cut at the old length. Reading through one handle cannot mix versions.
      let handle: fs.FileHandle;
      try {
        handle = await fs.open(absolute, 'r');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        const missing = new VaultError('ENOENT', `no such file: ${vaultPath}`);
        if (answerQuietlyMissing(req, res, missing)) return;
        throw missing;
      }
      let current;
      let data: Buffer | null = null;
      try {
        current = toStat(await handle.stat());
        // Replaced by a larger file since the stat above: streamed below like any large file, not
        // read whole into memory (readFile reads as much as this stat reports).
        if (current.size <= WHOLE_READ_MAX_BYTES) data = await handle.readFile();
      } finally {
        await handle.close();
      }
      if (data !== null) {
        res.setHeader('X-Hakdoc-Mtime', String(current.mtime));
        res.setHeader('X-Hakdoc-Ctime', String(current.ctime));
        res.setHeader('X-Hakdoc-Size', String(data.length));
        res.setHeader('ETag', `W/"${data.length.toString(16)}-${current.mtime.toString(16)}"`);
        res.setHeader('Last-Modified', new Date(current.mtime).toUTCString());
        res.setHeader('Accept-Ranges', 'bytes');
        res.type(path.extname(absolute) || 'application/octet-stream');
        // The validator is exact (size and time of the bytes just read), so a match needs no body.
        const etag = res.getHeader('ETag');
        const known = String(req.headers['if-none-match'] ?? '').split(',').map((value) => value.trim());
        if (known.includes(String(etag)) || known.includes('*')) {
          res.status(304).end();
          return;
        }
        res.setHeader('Content-Length', String(data.length));
        res.end(data);
        return;
      }
      described = current;
    }
    res.setHeader('X-Hakdoc-Mtime', String(described.mtime));
    res.setHeader('X-Hakdoc-Ctime', String(described.ctime));
    res.setHeader('X-Hakdoc-Size', String(described.size));
    await new Promise<void>((resolve, reject) => {
      res.sendFile(absolute, { dotfiles: 'allow' }, (error) => (error ? reject(error) : resolve()));
    });
  }));

  router.put('/file', raw, route(async (req, res) => {
    const { vaultPath } = await vault.resolver.resolve(req.query.path);
    watcher.expect(vaultPath, clientIdOf(req));
    res.json({ stat: await vault.write(vaultPath, bodyBuffer(req), writeOptions(req)) });
  }));

  router.post('/append', raw, route(async (req, res) => {
    const { vaultPath } = await vault.resolver.resolve(req.query.path);
    watcher.expect(vaultPath, clientIdOf(req));
    res.json({ stat: await vault.append(vaultPath, bodyBuffer(req), writeOptions(req)) });
  }));

  router.post('/read-many', json, route(async (req, res) => {
    const paths: unknown = req.body?.paths;
    if (!Array.isArray(paths)) throw new VaultError('EINVAL', 'paths must be an array');
    res.json({ files: await vault.readMany(paths) });
  }));

  router.post('/mkdir', json, route(async (req, res) => {
    const { vaultPath } = await vault.resolver.resolve(req.body?.path);
    watcher.expect(vaultPath, clientIdOf(req));
    res.json({ stat: await vault.mkdir(vaultPath) });
  }));

  router.post('/rename', json, route(async (req, res) => {
    const from = await vault.resolver.resolve(req.body?.from);
    const to = await vault.resolver.resolve(req.body?.to);
    watcher.expect(from.vaultPath, clientIdOf(req));
    watcher.expect(to.vaultPath, clientIdOf(req));
    res.json({ stat: await vault.rename(from.vaultPath, to.vaultPath) });
  }));

  router.post('/copy', json, route(async (req, res) => {
    const to = await vault.resolver.resolve(req.body?.to);
    watcher.expect(to.vaultPath, clientIdOf(req));
    res.json({ stat: await vault.copy(req.body?.from, to.vaultPath) });
  }));

  router.post('/remove', json, route(async (req, res) => {
    const { vaultPath } = await vault.resolver.resolve(req.body?.path);
    watcher.expect(vaultPath, clientIdOf(req));
    await vault.remove(vaultPath);
    res.json({ ok: true });
  }));

  router.post('/rmdir', json, route(async (req, res) => {
    const { vaultPath } = await vault.resolver.resolve(req.body?.path);
    watcher.expect(vaultPath, clientIdOf(req));
    await vault.rmdir(vaultPath, req.body?.recursive === true);
    res.json({ ok: true });
  }));

  router.post('/trash', json, route(async (req, res) => {
    const { vaultPath } = await vault.resolver.resolve(req.body?.path);
    watcher.expect(vaultPath, clientIdOf(req));
    res.json({ trashedTo: await vault.trash(vaultPath) });
  }));

  router.post('/search', json, route(async (req, res) => {
    // `{ terms }`: which notes contain which of these texts (the search view's first pass).
    const terms: unknown = req.body?.terms;
    if (terms !== undefined) {
      if (!Array.isArray(terms) || terms.length === 0 || terms.length > MAX_LOOKUP_TERMS || !terms.every((term) => typeof term === 'string' && term !== '')) {
        throw new VaultError('EINVAL', `terms must be 1 to ${MAX_LOOKUP_TERMS} non-empty strings`);
      }
      res.json(await searchIndex.lookup(terms as string[]));
      return;
    }
    const query: unknown = req.body?.query;
    if (typeof query !== 'string' || query === '') throw new VaultError('EINVAL', 'query must be a non-empty string');
    res.json(
      await searchVault(vault, query, {
        caseSensitive: req.body?.caseSensitive === true,
        limit: optionalNumber(req.body?.limit, 'limit'),
      }),
    );
  }));

  return router;
}

/** Express error handler: vault errors become structured JSON, everything else a 500. */
export function apiErrorHandler(error: unknown, _req: Request, res: Response, _next: NextFunction): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (error instanceof VaultError) {
    res.status(STATUS[error.code]).json({ error: { code: error.code, message: error.message, details: error.details } });
    return;
  }
  const status = (error as { status?: number; statusCode?: number }).status ?? (error as { statusCode?: number }).statusCode;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    const code = status === 404 ? 'ENOENT' : status === 413 ? 'ETOOBIG' : 'EINVAL';
    res.status(status).json({ error: { code, message: (error as Error).message } });
    return;
  }
  console.error('[hakdoc] unhandled error', error);
  res.status(500).json({ error: { code: 'EIO', message: 'internal error' } });
}
