// Snapshots of notes, kept in IndexedDB on this device (design/compat/vault-format.md §2.10):
// database `<appId>-backup`, version 1, one store `backups` with auto-increment keys and the
// non-unique indexes `path` and `ts`. A record is `{ path, ts, data }`.

export interface Snapshot {
  /** The record's key; later snapshots have larger ids. */
  id: number;
  path: string;
  /** When it was taken, in ms. */
  ts: number;
  /** The note's whole text. */
  data: string;
}

export interface SnapshotFile {
  path: string;
  count: number;
  /** When the newest snapshot of the file was taken. */
  latest: number;
}

const STORE = 'backups';

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
  });
}

export class SnapshotStore {
  private readonly name: string;
  private readonly factory: IDBFactory;
  private opening: Promise<IDBDatabase> | null = null;

  constructor(name: string, factory: IDBFactory = indexedDB) {
    this.name = name;
    this.factory = factory;
  }

  private open(): Promise<IDBDatabase> {
    if (!this.opening) {
      this.opening = new Promise<IDBDatabase>((resolve, reject) => {
        const req = this.factory.open(this.name, 1);
        req.onupgradeneeded = () => {
          const store = req.result.createObjectStore(STORE, { autoIncrement: true });
          store.createIndex('path', 'path', { unique: false });
          store.createIndex('ts', 'ts', { unique: false });
        };
        req.onsuccess = () => {
          // Another tab upgrading or deleting the database must not be blocked by this one.
          req.result.onversionchange = () => this.close();
          resolve(req.result);
        };
        req.onerror = () => reject(req.error ?? new Error('IndexedDB could not be opened'));
        req.onblocked = () => reject(new Error('IndexedDB is blocked by another tab'));
      });
      this.opening.catch(() => {
        this.opening = null;
      });
    }
    return this.opening;
  }

  close(): void {
    const opening = this.opening;
    this.opening = null;
    void opening?.then((db) => db.close()).catch(() => {});
  }

  async add(path: string, data: string, ts: number = Date.now()): Promise<number> {
    const db = await this.open();
    const tx = db.transaction(STORE, 'readwrite');
    const id = await request(tx.objectStore(STORE).add({ path, ts, data }));
    await done(tx);
    return Number(id);
  }

  /** The newest snapshot of a file, or `null`. */
  async latest(path: string): Promise<Snapshot | null> {
    const db = await this.open();
    const index = db.transaction(STORE, 'readonly').objectStore(STORE).index('path');
    // Within one path the index is ordered by key, and keys grow with time.
    const cursor = await request(index.openCursor(IDBKeyRange.only(path), 'prev'));
    if (!cursor) return null;
    const value = cursor.value as Omit<Snapshot, 'id'>;
    return { id: Number(cursor.primaryKey), path: value.path, ts: value.ts, data: value.data };
  }

  /** Every snapshot of a file, newest first. */
  async list(path: string): Promise<Snapshot[]> {
    const db = await this.open();
    const index = db.transaction(STORE, 'readonly').objectStore(STORE).index('path');
    const range = IDBKeyRange.only(path);
    const [values, keys] = await Promise.all([request(index.getAll(range)), request(index.getAllKeys(range))]);
    const snapshots = (values as Array<Omit<Snapshot, 'id'>>).map((value, i) => ({ id: Number(keys[i]), path: value.path, ts: value.ts, data: value.data }));
    return snapshots.sort((a, b) => b.ts - a.ts || b.id - a.id);
  }

  /** The files that have snapshots, the one saved last first. */
  async files(): Promise<SnapshotFile[]> {
    const db = await this.open();
    const index = db.transaction(STORE, 'readonly').objectStore(STORE).index('path');
    const paths: string[] = [];
    await new Promise<void>((resolve, reject) => {
      const req = index.openKeyCursor(null, 'nextunique');
      req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve();
        paths.push(String(cursor.key));
        cursor.continue();
      };
    });
    // One short transaction per file: a transaction ends as soon as it has nothing left to do, so
    // it cannot be carried across the awaits of this loop.
    const files: SnapshotFile[] = [];
    for (const path of paths) {
      const perFile = db.transaction(STORE, 'readonly').objectStore(STORE).index('path');
      const range = IDBKeyRange.only(path);
      const [count, cursor] = await Promise.all([request(perFile.count(range)), request(perFile.openCursor(range, 'prev'))]);
      if (cursor) files.push({ path, count, latest: (cursor.value as { ts: number }).ts });
    }
    return files.sort((a, b) => b.latest - a.latest || a.path.localeCompare(b.path));
  }

  /** Deletes the snapshots taken before `before` (ms); returns how many went. */
  async prune(before: number): Promise<number> {
    const db = await this.open();
    const tx = db.transaction(STORE, 'readwrite');
    const index = tx.objectStore(STORE).index('ts');
    let removed = 0;
    await new Promise<void>((resolve, reject) => {
      const req = index.openCursor(IDBKeyRange.upperBound(before, true));
      req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve();
        cursor.delete();
        removed += 1;
        cursor.continue();
      };
    });
    await done(tx);
    return removed;
  }

  /** The history follows a note that is renamed or moved. */
  async rename(from: string, to: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE, 'readwrite');
    const index = tx.objectStore(STORE).index('path');
    await new Promise<void>((resolve, reject) => {
      const req = index.openCursor(IDBKeyRange.only(from));
      req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve();
        cursor.update({ ...(cursor.value as object), path: to });
        cursor.continue();
      };
    });
    await done(tx);
  }

  async clear(): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).clear();
    await done(tx);
  }
}

export type Verdict = 'store' | 'same' | 'wait';

/**
 * What to do with a note's current text: store it when the newest snapshot is older than the
 * interval and differs; when a change arrives inside the interval the note waits for a later pass.
 */
export function judge(newest: { ts: number; data: string } | null, data: string, now: number, intervalMs: number): Verdict {
  if (!newest) return data === '' ? 'same' : 'store';
  if (newest.data === data) return 'same';
  return now - newest.ts >= intervalMs ? 'store' : 'wait';
}
