import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { VaultError, type VaultErrorCode } from '../vault/paths.ts';
import type { VaultFs, WriteOptions } from '../vault/vault-fs.ts';
import type { VaultWatcher } from '../vault/watcher.ts';
import { searchVault } from '../vault/search.ts';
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

export function fsRoutes(vault: VaultFs, watcher: VaultWatcher): Router {
  const router = express.Router();
  const json = express.json({ limit: '4mb' });
  const raw = express.raw({ type: () => true, limit: MAX_FILE_BYTES });

  router.get('/tree', route(async (_req, res) => {
    res.json({ entries: await vault.tree() });
  }));

  router.get('/list', route(async (req, res) => {
    res.json(await vault.list(req.query.path ?? ''));
  }));

  router.get('/stat', route(async (req, res) => {
    res.json({ stat: await vault.stat(req.query.path ?? '') });
  }));

  // File bytes. Served with Range support so audio, video and PDFs can seek.
  router.get('/file', route(async (req, res) => {
    const { vaultPath, absolute } = await vault.resolver.resolve(req.query.path);
    const stat = await vault.stat(vaultPath);
    if (!stat) throw new VaultError('ENOENT', `no such file: ${vaultPath}`);
    if (stat.type !== 'file') throw new VaultError('EISDIR', `is a folder: ${vaultPath}`);
    res.setHeader('X-Hakdoc-Mtime', String(stat.mtime));
    res.setHeader('X-Hakdoc-Ctime', String(stat.ctime));
    res.setHeader('X-Hakdoc-Size', String(stat.size));
    res.setHeader('Cache-Control', 'no-cache');
    // Vault files are data, never pages: stop the browser from running them as documents.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src 'self'");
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
