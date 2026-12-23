import fs from 'node:fs/promises';
import path from 'node:path';
import express, { Router } from 'express';
import { VaultError } from '../vault/paths.ts';

/** Ids follow the plugin API's rule: lower-case letters, digits and dashes. */
const SECRET_ID = /^[a-z0-9][a-z0-9-]{0,127}$/;
const MAX_SECRET_LENGTH = 16 * 1024;

/**
 * Backing store for `app.secretStorage`: plugin credentials (API keys) that must not sit in the vault,
 * where sync tools and the agent could read them. One JSON file, owner-readable only, written atomically.
 * Anyone who can reach the API can read these, the same trust boundary as the vault itself.
 */
export class SecretStore {
  private readonly file: string;
  private cache: Record<string, string> | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(dataDir: string) {
    this.file = path.join(dataDir, 'secrets.json');
  }

  async all(): Promise<Record<string, string>> {
    if (this.cache) return this.cache;
    let secrets: Record<string, string> = {};
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(this.file, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        for (const [id, value] of Object.entries(parsed)) {
          if (SECRET_ID.test(id) && typeof value === 'string') secrets[id] = value;
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      secrets = {};
    }
    this.cache = secrets;
    return secrets;
  }

  async set(id: string, value: string): Promise<void> {
    const secrets = await this.all();
    secrets[id] = value;
    await this.persist();
  }

  async delete(id: string): Promise<void> {
    const secrets = await this.all();
    delete secrets[id];
    await this.persist();
  }

  private persist(): Promise<void> {
    // Serialised so two quick writes cannot interleave their temp files.
    this.writing = this.writing.then(async () => {
      const temp = `${this.file}.${process.pid}.tmp`;
      await fs.writeFile(temp, JSON.stringify(this.cache ?? {}, null, 2), { mode: 0o600 });
      await fs.rename(temp, this.file);
    });
    return this.writing;
  }
}

function secretId(raw: string): string {
  if (!SECRET_ID.test(raw)) throw new VaultError('EINVAL', 'secret id must be lower-case letters, digits and dashes');
  return raw;
}

export function secretRoutes(store: SecretStore): Router {
  const router = Router();
  router.use(express.json({ limit: '64kb' }));

  router.get('/', async (_req, res, next) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ secrets: await store.all() });
    } catch (error) {
      next(error);
    }
  });

  router.put('/:id', async (req, res, next) => {
    try {
      const id = secretId(req.params.id);
      const value: unknown = req.body?.value;
      if (typeof value !== 'string' || value.length > MAX_SECRET_LENGTH) {
        throw new VaultError('EINVAL', 'secret value must be a string of at most 16 KiB');
      }
      await store.set(id, value);
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  router.delete('/:id', async (req, res, next) => {
    try {
      await store.delete(secretId(req.params.id));
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
