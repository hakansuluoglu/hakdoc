// Writes that could not reach the server yet. One entry per path (the last content wins), kept in
// memory and mirrored to IndexedDB so that a reload, or the phone dropping the tab, does not lose an
// edit. The adapter decides when to send them; this module only stores them.

export type QueueState = 'pending' | 'failed';

export interface PendingWrite {
  /** Server path (no leading slash). */
  path: string;
  data: string | ArrayBuffer;
  /**
   * Modification time of the server version this content is based on, captured when the path was
   * first queued and never refreshed: flushing against a newer time would overwrite somebody else's
   * edit. `0` means "the file must not exist yet", `undefined` an unconditional write.
   */
  baseMtime?: number;
  /** When the edit was made; the server stamps the file with it, and the tree shows it meanwhile. */
  mtime: number;
  ctime?: number;
  /** When the path entered the queue. */
  queuedAt: number;
  /** Flush order: the order in which paths were first queued. */
  seq: number;
  /** Bumped on every replacement, so a flush that raced with a newer edit does not drop it. */
  rev: number;
  /**
   * The tab (adapter) that queued this content. The store is shared by every tab of the origin: a
   * row is only ever deleted by `owner` + `rev`, so one tab cannot drop content another tab has
   * replaced since, and a tab treats rows of other owners as a copy of the store, not as its own.
   */
  owner: string;
  state: QueueState;
  /** Why a `failed` entry could not be written. */
  error?: { code: string; message: string };
  /**
   * Fingerprints of earlier contents of this entry that may have reached the server: sent without
   * an answer coming back, or replaced here while another tab could still send the stored row. If
   * the server later holds exactly one of these, it holds our own earlier version.
   */
  attempted?: string[];
}

/** Where the queue is persisted. */
export interface QueueStore {
  load(): Promise<PendingWrite[]>;
  get(path: string): Promise<PendingWrite | undefined>;
  put(entry: PendingWrite): Promise<void>;
  /** Deletes the row for `path` only if it is still the one `owner` wrote at `rev`; tells whether it did. */
  deleteIf(path: string, owner: string, rev: number): Promise<boolean>;
  close(): void;
}

const STORE = 'writes';
const MAX_ATTEMPTS_KEPT = 32;

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

/** Opens (creating it on first use) the IndexedDB database that mirrors the queue; `null` when IndexedDB is unusable. */
export async function openIdbQueueStore(name: string, factory: IDBFactory | undefined = globalThis.indexedDB): Promise<QueueStore | null> {
  if (!factory) return null;
  let db: IDBDatabase;
  try {
    const open = factory.open(name, 1);
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains(STORE)) open.result.createObjectStore(STORE, { keyPath: 'path' });
    };
    db = await request(open);
  } catch (error) {
    // Private browsing modes and locked-down WebViews refuse IndexedDB: the queue then lives in memory only.
    console.warn('[hakdoc] offline write queue cannot be persisted', error);
    return null;
  }
  return {
    async load() {
      return (await request(db.transaction(STORE, 'readonly').objectStore(STORE).getAll())) as PendingWrite[];
    },
    async get(path) {
      return (await request(db.transaction(STORE, 'readonly').objectStore(STORE).get(path))) as PendingWrite | undefined;
    },
    async put(entry) {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(entry);
      // Resolved on commit, not on request success: only then has the edit survived a reload.
      await committed(tx);
    },
    async deleteIf(path, owner, rev) {
      // Read and delete in one transaction, so another tab cannot slip a newer row in between.
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      const done = committed(tx);
      const row = (await request(store.get(path))) as PendingWrite | undefined;
      const matches = row !== undefined && row.owner === owner && row.rev === rev;
      if (matches) store.delete(path);
      await done;
      return matches;
    },
    close() {
      db.close();
    },
  };
}

export interface QueuedInput {
  path: string;
  data: string | ArrayBuffer;
  baseMtime?: number;
  mtime: number;
  ctime?: number;
}

export class WriteQueue {
  /** Identifies this tab's entries in the shared store. */
  readonly owner: string;
  private readonly entries = new Map<string, PendingWrite>();
  private store: QueueStore | null = null;
  private nextSeq = 1;
  private readonly listeners = new Set<() => void>();

  constructor(owner: string = Math.random().toString(36).slice(2)) {
    this.owner = owner;
  }

  /** Number of writes still waiting to be sent. */
  get pendingCount(): number {
    let count = 0;
    for (const entry of this.entries.values()) if (entry.state === 'pending') count++;
    return count;
  }

  /** Number of writes the server refused for a reason that retrying will not cure. */
  get failedCount(): number {
    return this.entries.size - this.pendingCount;
  }

  get size(): number {
    return this.entries.size;
  }

  get(path: string): PendingWrite | undefined {
    return this.entries.get(path);
  }

  /** Entries in flush order. */
  list(): PendingWrite[] {
    return [...this.entries.values()].sort((a, b) => a.seq - b.seq);
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Connects the persistent store and merges what it holds. Entries queued in memory before this
   * call are newer than anything persisted for the same path and are written through.
   */
  async attach(store: QueueStore | null): Promise<void> {
    this.store = store;
    if (!store) return;
    let persisted: PendingWrite[] = [];
    try {
      persisted = await store.load();
    } catch (error) {
      console.error('[hakdoc] could not read the persisted write queue', error);
    }
    const inMemory = [...this.entries.values()];
    this.entries.clear();
    let seq = 1;
    for (const entry of persisted.sort((a, b) => a.seq - b.seq)) {
      this.entries.set(entry.path, { ...entry, seq: seq++ });
    }
    for (const entry of inMemory) {
      const older = this.entries.get(entry.path);
      const merged: PendingWrite = older
        ? {
            ...entry,
            baseMtime: older.baseMtime,
            queuedAt: older.queuedAt,
            seq: older.seq,
            rev: Math.max(older.rev, entry.rev) + 1,
            attempted: mergeAttempts(mergeAttempts(older.attempted, entry.attempted), [fingerprint(older.data)]),
          }
        : { ...entry, seq: seq++ };
      this.entries.set(merged.path, merged);
      await this.persist(merged);
    }
    this.nextSeq = seq;
    if (this.entries.size > 0) this.notify();
  }

  /**
   * Queues content for a path. A path that is already queued keeps its base, its place in the order
   * and its record of unanswered attempts; only the content and its time are replaced.
   */
  async put(input: QueuedInput, attempted?: string): Promise<PendingWrite> {
    const existing = this.entries.get(input.path);
    const entry: PendingWrite = existing
      ? {
          ...existing,
          data: input.data,
          mtime: input.mtime <= existing.mtime ? existing.mtime + 1 : input.mtime,
          rev: existing.rev + 1,
          owner: this.owner,
          state: 'pending',
          // The stored row held the old content until now, and another tab may be sending it.
          attempted: mergeAttempts(existing.attempted, [fingerprint(existing.data)]),
        }
      : {
          path: input.path,
          data: input.data,
          mtime: input.mtime,
          queuedAt: Date.now(),
          seq: this.nextSeq++,
          rev: 1,
          owner: this.owner,
          state: 'pending',
        };
    if (!existing && input.baseMtime !== undefined) entry.baseMtime = input.baseMtime;
    if (input.ctime !== undefined) entry.ctime = input.ctime;
    delete entry.error;
    if (attempted !== undefined) entry.attempted = mergeAttempts(entry.attempted, [attempted]);
    this.entries.set(entry.path, entry);
    await this.persist(entry);
    this.notify();
    return entry;
  }

  /** Records that `fingerprint` was sent for this path without an answer. */
  async noteAttempt(path: string, fingerprint: string): Promise<void> {
    const entry = this.entries.get(path);
    if (!entry || entry.attempted?.includes(fingerprint)) return;
    entry.attempted = mergeAttempts(entry.attempted, [fingerprint]);
    await this.persist(entry);
  }

  /** Removes an entry; with `rev`, only if it was not replaced since that revision was read. */
  async remove(path: string, rev?: number): Promise<boolean> {
    const entry = this.entries.get(path);
    if (!entry || (rev !== undefined && entry.rev !== rev)) return false;
    this.entries.delete(path);
    try {
      // Only the row this entry stands for: content another tab stored since stays.
      await this.store?.deleteIf(path, entry.owner, entry.rev);
    } catch (error) {
      console.error('[hakdoc] could not remove a persisted write', error);
    }
    this.notify();
    return true;
  }

  /**
   * Before sending an entry that another tab queued: bring it in line with the stored row. That tab
   * may have sent it already (row gone: nothing to do any more) or replaced it (send the newer
   * content). Entries of this tab are left alone; memory is the truth for them.
   */
  async syncWithStore(path: string): Promise<PendingWrite | undefined> {
    const entry = this.entries.get(path);
    if (!entry || entry.owner === this.owner || !this.store) return entry;
    let row: PendingWrite | undefined;
    try {
      row = await this.store.get(path);
    } catch {
      return entry;
    }
    if (row && row.owner === entry.owner && row.rev === entry.rev) return entry;
    if (!row) {
      this.entries.delete(path);
      this.notify();
      return undefined;
    }
    const refreshed: PendingWrite = { ...row, seq: entry.seq };
    this.entries.set(path, refreshed);
    this.notify();
    return refreshed;
  }

  /** Parks an entry the server refused; it stays stored until it is retried or discarded. */
  async fail(path: string, rev: number, error: { code: string; message: string }): Promise<void> {
    const entry = this.entries.get(path);
    if (!entry || entry.rev !== rev) return;
    entry.state = 'failed';
    entry.error = error;
    await this.persist(entry);
    this.notify();
  }

  /** Puts a failed entry back in line. */
  async retry(path: string): Promise<void> {
    const entry = this.entries.get(path);
    if (!entry || entry.state !== 'failed') return;
    entry.state = 'pending';
    delete entry.error;
    await this.persist(entry);
    this.notify();
  }

  close(): void {
    this.store?.close();
    this.store = null;
  }

  private async persist(entry: PendingWrite): Promise<void> {
    // A row another tab owns is that tab's to write: ours may be an outdated copy of it.
    if (entry.owner !== this.owner) return;
    try {
      await this.store?.put(entry);
    } catch (error) {
      // Quota or a dying database: the entry still lives in memory and is sent when possible.
      console.error('[hakdoc] could not persist a queued write', error);
    }
  }

  private notify(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

function mergeAttempts(a: string[] | undefined, b: string[] | undefined): string[] | undefined {
  if (!a?.length) return b?.length ? b.slice(-MAX_ATTEMPTS_KEPT) : undefined;
  if (!b?.length) return a;
  return [...new Set([...a, ...b])].slice(-MAX_ATTEMPTS_KEPT);
}

const encoder = new TextEncoder();

export function toBytes(data: string | ArrayBuffer | Uint8Array): Uint8Array {
  if (typeof data === 'string') return encoder.encode(data);
  return data instanceof Uint8Array ? data : new Uint8Array(data);
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * A 53-bit content fingerprint plus the length. `crypto.subtle` is not available on plain-http
 * origins, which is how the app is served on a tailnet, so this is computed by hand. It only ever
 * answers "is this our own earlier attempt?", where a chance match needs a foreign edit of the same
 * length with the same hash.
 */
export function fingerprint(data: string | ArrayBuffer | Uint8Array): string {
  const bytes = toBytes(data);
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i]!;
    h1 = Math.imul(h1 ^ byte, 2654435761);
    h2 = Math.imul(h2 ^ byte, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const hash = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return `${bytes.length}:${hash.toString(36)}`;
}
