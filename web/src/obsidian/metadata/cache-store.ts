// Persistence of the metadata cache (design/compat/vault-format.md §4): IndexedDB database
// `<appId>-cache` with two stores, both with out-of-line keys and no indexes:
//   `file`      vault path  -> { mtime, size, hash }
//   `metadata`  hash        -> compact CachedMetadata
// The cache is disposable. Every failure here (no IndexedDB, a blocked or failed open, a failed
// transaction) degrades to "nothing persisted": the index is then rebuilt on the next start.
import type { CompactMetadata } from './compact';
import type { FileCacheEntry } from './internal';
import { PARSER_REVISION } from './parse-note';
import { Slicer } from './scheduling';

const FILE_STORE = 'file';
const METADATA_STORE = 'metadata';

/** Layout of the two stores. Changing it, or the parser's output, drops what was persisted. */
const SCHEMA_REVISION = 1;
export const CACHE_DB_VERSION = SCHEMA_REVISION * 1000 + PARSER_REVISION;

/**
 * Records per read request. A result is deserialised on the main thread in one piece, so the page
 * size bounds that time: file records are three small fields, metadata records a few kilobytes.
 */
const FILE_READ_PAGE = 500;
const METADATA_READ_PAGE = 40;
/** Operations per write transaction. */
const WRITE_PAGE = 100;
/** How long queued writes may wait before they are flushed. */
const FLUSH_DELAY_MS = 400;
/** An open request that neither succeeds nor fails (another tab holds an old version) is given up on. */
const OPEN_TIMEOUT_MS = 4000;

export interface PersistedCache {
  files: Map<string, FileCacheEntry>;
  metadata: Map<string, CompactMetadata>;
}

type Op = { store: string; key: string; value: unknown | undefined };

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function openDatabase(factory: IDBFactory, name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('IndexedDB open timed out'));
    }, OPEN_TIMEOUT_MS);
    const finish = (run: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      run();
    };
    let req: IDBOpenDBRequest;
    try {
      req = factory.open(name, CACHE_DB_VERSION);
    } catch (error) {
      finish(() => reject(error as Error));
      return;
    }
    req.onupgradeneeded = () => {
      // Any version change means "start over": the cache is disposable.
      const db = req.result;
      for (const store of Array.from(db.objectStoreNames)) db.deleteObjectStore(store);
      db.createObjectStore(FILE_STORE);
      db.createObjectStore(METADATA_STORE);
    };
    req.onsuccess = () => {
      const db = req.result;
      if (settled) {
        db.close();
        return;
      }
      // Another tab running a newer build wants to upgrade: let it.
      db.onversionchange = () => db.close();
      finish(() => resolve(db));
    };
    req.onerror = () => finish(() => reject(req.error ?? new Error('IndexedDB open failed')));
  });
}

function deleteDatabase(factory: IDBFactory, name: string): Promise<void> {
  return new Promise((resolve) => {
    let req: IDBOpenDBRequest;
    try {
      req = factory.deleteDatabase(name);
    } catch {
      resolve();
      return;
    }
    req.onsuccess = () => resolve();
    req.onerror = () => resolve();
    req.onblocked = () => resolve();
  });
}

export class CacheStore {
  /** Writes waiting for the next flush; the last operation per store and key wins. */
  private readonly pending = new Map<string, Op>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private flushing: Promise<void> | null = null;
  private dead = false;

  private constructor(private readonly db: IDBDatabase) {}

  /**
   * Opens (creating or upgrading) the database. Resolves to `null` when persistence is not
   * available; never rejects. A database written by a newer build (version error) is deleted and
   * recreated once.
   */
  static async open(name: string, factory: IDBFactory | null | undefined = globalThis.indexedDB): Promise<CacheStore | null> {
    if (!factory) return null;
    try {
      return new CacheStore(await openDatabase(factory, name));
    } catch (first) {
      if ((first as { name?: string } | null)?.name !== 'VersionError') return null;
      try {
        await deleteDatabase(factory, name);
        return new CacheStore(await openDatabase(factory, name));
      } catch {
        return null;
      }
    }
  }

  /** Reads both stores page by page, yielding between pages. Returns empty maps on failure. */
  async load(slicer: Slicer = new Slicer()): Promise<PersistedCache> {
    const out: PersistedCache = { files: new Map(), metadata: new Map() };
    try {
      await this.readStore(FILE_STORE, FILE_READ_PAGE, out.files as Map<string, unknown>, slicer);
      await this.readStore(METADATA_STORE, METADATA_READ_PAGE, out.metadata as Map<string, unknown>, slicer);
    } catch (error) {
      console.warn('[metadata] could not read the persisted cache; rebuilding it', error);
      out.files.clear();
      out.metadata.clear();
    }
    return out;
  }

  private async readStore(name: string, page: number, into: Map<string, unknown>, slicer: Slicer): Promise<void> {
    let after: string | undefined;
    for (;;) {
      slicer.stop();
      const store = this.db.transaction(name, 'readonly').objectStore(name);
      const range = after === undefined ? undefined : IDBKeyRange.lowerBound(after, true);
      // Both requests run in the same transaction, so they see the same records.
      const [keys, values] = await Promise.all([
        request(store.getAllKeys(range, page)),
        request(store.getAll(range, page)),
      ]);
      slicer.restart();
      for (let i = 0; i < keys.length; i++) into.set(keys[i] as string, values[i]);
      if (keys.length < page) return;
      after = keys[keys.length - 1] as string;
      await slicer.yield();
    }
  }

  putFile(path: string, entry: FileCacheEntry): void {
    this.enqueue(FILE_STORE, path, { mtime: entry.mtime, size: entry.size, hash: entry.hash });
  }

  deleteFile(path: string): void {
    this.enqueue(FILE_STORE, path, undefined);
  }

  putMetadata(hash: string, metadata: CompactMetadata): void {
    this.enqueue(METADATA_STORE, hash, metadata);
  }

  deleteMetadata(hash: string): void {
    this.enqueue(METADATA_STORE, hash, undefined);
  }

  private enqueue(store: string, key: string, value: unknown | undefined): void {
    if (this.dead) return;
    const id = store + '\n' + key;
    // Re-inserted so the map keeps the order of the latest operations.
    this.pending.delete(id);
    this.pending.set(id, { store, key, value });
    if (this.timer === null) this.timer = setTimeout(() => void this.flush(), FLUSH_DELAY_MS);
  }

  /** Writes everything queued so far, in small transactions. Never rejects. */
  flush(): Promise<void> {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const previous = this.flushing ?? Promise.resolve();
    const run = previous.then(() => this.drain());
    this.flushing = run;
    void run.then(() => {
      if (this.flushing === run) this.flushing = null;
    });
    return run;
  }

  private async drain(): Promise<void> {
    while (this.pending.size > 0 && !this.dead) {
      const batch: Op[] = [];
      for (const [id, op] of this.pending) {
        batch.push(op);
        this.pending.delete(id);
        if (batch.length >= WRITE_PAGE) break;
      }
      try {
        await this.write(batch);
      } catch (error) {
        // Quota, a closed connection after a version change, private mode: stop persisting.
        console.warn('[metadata] could not write the persisted cache; continuing without it', error);
        this.dead = true;
        this.pending.clear();
        return;
      }
      // Serialising a page of records is main-thread work: let other tasks in between pages.
      if (this.pending.size > 0) await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  private write(batch: Op[]): Promise<void> {
    return new Promise((resolve, reject) => {
      const tx = this.db.transaction([FILE_STORE, METADATA_STORE], 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
      for (const op of batch) {
        const store = tx.objectStore(op.store);
        if (op.value === undefined) store.delete(op.key);
        else store.put(op.value, op.key);
      }
    });
  }

  close(): void {
    this.dead = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.pending.clear();
    this.db.close();
  }
}
