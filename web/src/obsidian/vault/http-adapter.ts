// `app.vault.adapter`: the plugin API's `DataAdapter` over the HakDoc server. It sees every path,
// dot paths included, and it is deliberately neither a `FileSystemAdapter` nor a `CapacitorAdapter`
// (plugin-loader §7.4).
//
// Besides translating calls it owns the two things that keep edits safe on a flaky connection:
// - writes that cannot reach the server are queued per path (write-queue.ts), answered from the
//   queue on read, and sent in order once the server answers again;
// - a queued write is only ever sent against the version it was based on. When that version is
//   gone, the content is saved next to the file as a conflict copy instead of replacing it.
import type * as O from 'obsidian';
import { ApiError } from '../../server/api';
import type { ServerApi, Stat } from '../../server/api';
import { Platform } from '../base/platform';
import { AdapterFailure, CONFLICT_CODE, OFFLINE_CODE, conflictStat, fsError, isConflict, isNotFound, isOffline, toAdapterError } from './errors';
import type * as I from './internal';
import { fileName, isHiddenPath, isWithin, parentPath, stripBom, toServerPath } from './paths';
import { WriteQueue, fingerprint, openIdbQueueStore, sameBytes, toBytes } from './write-queue';
import type { PendingWrite, QueueStore } from './write-queue';

/** What `write`, `writeBinary`, `append` and `appendBinary` resolve with (the typings say `void`). */
export interface WriteResult {
  /** The file's state after the write; for a queued write, the state the tree should show meanwhile. */
  stat: Stat;
  /** True when the content is waiting in the offline queue instead of being on the server. */
  queued: boolean;
}

/** `DataWriteOptions` plus the precondition the server supports. */
export interface AdapterWriteOptions extends O.DataWriteOptions {
  /** Refuse (`ECONFLICT`) unless the file's modification time is this; `0` = the file must not exist. */
  ifMtime?: number;
}

export type AdapterSyncEvent =
  | { type: 'online'; online: boolean }
  /** The number of queued writes changed. */
  | { type: 'queue' }
  /** A queued write reached the server. */
  | { type: 'flushed'; path: string; stat: Stat }
  /** A queued write was based on a version that is gone; its content went to `conflictPath`, `path` keeps the server's version. */
  | { type: 'conflict'; path: string; conflictPath: string; stat: Stat; conflictStat: Stat }
  /** The server refused a queued write for good; the entry stays in the queue. */
  | { type: 'failed'; path: string; error: { code: string; message: string } };

type FlushOutcome = 'done' | 'offline' | 'later';

const RETRY_BASE_MS = 2_000;
const RETRY_MAX_MS = 30_000;
/** How long a write may go unanswered before it is treated as lost, plus time for its size at a slow uplink. */
const WRITE_DEADLINE_MS = 15_000;
const SLOW_UPLINK_BYTES_PER_MS = 25;
const CONFLICT_RETRIES = 4;
/** Codes that will not go away by sending the same request again. */
const PERMANENT_CODES = new Set(['EINVAL', 'EACCES', 'EISDIR', 'ENOTDIR', 'ENOTEMPTY', 'EEXIST', 'ETOOBIG']);

const decoder = new TextDecoder();

function textOf(data: string | ArrayBuffer): string {
  return typeof data === 'string' ? data : stripBom(decoder.decode(data));
}

function bufferOf(data: string | ArrayBuffer): ArrayBuffer {
  if (typeof data !== 'string') return data.slice(0);
  const bytes = toBytes(data);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function pendingStat(entry: PendingWrite): Stat {
  return { type: 'file', ctime: entry.ctime ?? entry.queuedAt, mtime: entry.mtime, size: toBytes(entry.data).length };
}

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

/** `Folder/Note (conflict 2026-12-23 14-05-09).md`; `attempt` > 1 appends a counter. */
export function conflictPathFor(path: string, when: number, attempt: number = 1): string {
  const date = new Date(when);
  const stamp = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
  const name = fileName(path);
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  const folder = parentPath(path);
  const suffix = attempt > 1 ? ` ${attempt}` : '';
  return `${folder === '/' ? '' : folder + '/'}${stem} (conflict ${stamp}${suffix})${ext}`;
}

export class HttpAdapter implements O.DataAdapter, I.HttpAdapter, I.HttpAdapterBoot {
  /** Any stable string; the vault sets it to the vault name (seams Decision 18). */
  basePath: string;
  fs: { uri: string };
  api: ServerApi;
  /** The offline write queue. */
  queue: WriteQueue;
  /** False from the first request the server did not answer until the next one it does. */
  isOnline: boolean;
  /** See `WRITE_DEADLINE_MS`; tests shorten it. */
  writeDeadlineMs: number;

  private primed: Map<string, { data: string; mtime: number; size: number } | null>;
  private chains: Map<string, Promise<void>>;
  private listeners: Set<(event: AdapterSyncEvent) => void>;
  private flushing: Promise<void> | null;
  private flushRequested: boolean;
  private retryTimer: ReturnType<typeof setTimeout> | null;
  private retryAttempts: number;
  private disposed: boolean;
  private queueOpened: boolean;
  private persistRequested: boolean;

  constructor(api: ServerApi) {
    this.api = api;
    this.basePath = '';
    this.fs = { uri: typeof location === 'undefined' ? '' : location.origin };
    this.queue = new WriteQueue(api.clientId);
    this.isOnline = true;
    this.writeDeadlineMs = WRITE_DEADLINE_MS;
    this.primed = new Map();
    this.chains = new Map();
    this.listeners = new Set();
    this.flushing = null;
    this.flushRequested = false;
    this.retryTimer = null;
    this.retryAttempts = 0;
    this.disposed = false;
    this.queueOpened = false;
    this.persistRequested = false;
    this.queue.onChange(() => this.emit({ type: 'queue' }));
  }

  // -------------------------------------------------------------------------------------------
  // Boot and wiring (not part of the plugin API)
  // -------------------------------------------------------------------------------------------

  prime(files: I.PrefetchedFiles): void {
    for (const [path, file] of Object.entries(files)) {
      // The bulk read keeps a byte-order mark that the single-file read strips.
      this.primed.set(toServerPath(path), file ? { ...file, data: stripBom(file.data) } : null);
    }
  }

  /**
   * Loads the writes a previous page left behind and starts sending them. `store` is for tests; by
   * default the queue lives in the IndexedDB database `name`.
   */
  async openQueue(name: string, store?: QueueStore | null): Promise<void> {
    // Once per adapter: a second call must not swap the store under queued entries.
    if (this.queueOpened) return;
    this.queueOpened = true;
    await this.queue.attach(store === undefined ? await openIdbQueueStore(name) : store);
    if (this.queue.pendingCount > 0) void this.flush();
  }

  /** Number of writes waiting for the server. */
  get pendingWrites(): number {
    return this.queue.pendingCount;
  }

  /** Subscribes to connection and queue changes; returns the function that unsubscribes. */
  onSync(listener: (event: AdapterSyncEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The server reported a change to `path`: a prefetched copy of it is stale now. */
  noteChange(path: string): void {
    this.primed.delete(toServerPath(path));
  }

  /** Tells the adapter what another channel (the event socket) learnt about the connection. */
  setOnline(online: boolean): void {
    if (this.isOnline === online) return;
    this.isOnline = online;
    this.emit({ type: 'online', online });
    if (online) void this.flush();
    else this.scheduleRetry();
  }

  /** Asks the server something cheap to find out whether it answers; never rejects. */
  async probe(): Promise<boolean> {
    try {
      await this.call(() => this.api.stat(''));
    } catch {
      // `call` has recorded the outcome.
    }
    return this.isOnline;
  }

  /** Stops timers and closes the queue's database. */
  dispose(): void {
    this.disposed = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.queue.close();
  }

  // -------------------------------------------------------------------------------------------
  // DataAdapter: reading
  // -------------------------------------------------------------------------------------------

  getName(): string {
    return this.basePath;
  }

  async exists(normalizedPath: string, sensitive?: boolean): Promise<boolean> {
    const path = toServerPath(normalizedPath);
    if (this.queue.get(path)) return true;
    if (this.primed.has(path)) {
      const file = this.primed.get(path);
      this.primed.delete(path);
      return file !== null;
    }
    const stat = await this.statRemote(path, 'stat');
    if (!stat) return false;
    if (!sensitive || path === '') return true;
    // The server's file system may fold case (a Mac), so an exact-case answer needs the real names.
    const listing = await this.call(() => this.api.list(toServerPath(parentPath(path)))).catch((error: unknown) => {
      throw toAdapterError(error, 'scandir', path);
    });
    return listing.files.includes(path) || listing.folders.includes(path);
  }

  async stat(normalizedPath: string): Promise<O.Stat | null> {
    const path = toServerPath(normalizedPath);
    const pending = this.queue.get(path);
    if (pending) return pendingStat(pending);
    return this.statRemote(path, 'stat');
  }

  async list(normalizedPath: string): Promise<O.ListedFiles> {
    const path = toServerPath(normalizedPath);
    let listing: O.ListedFiles;
    try {
      listing = await this.call(() => this.api.list(path));
    } catch (error) {
      throw toAdapterError(error, 'scandir', path);
    }
    // Files that exist only in the offline queue so far.
    for (const entry of this.queue.list()) {
      if (toServerPath(parentPath(entry.path)) === path && !listing.files.includes(entry.path)) listing.files.push(entry.path);
    }
    return listing;
  }

  async read(normalizedPath: string): Promise<string> {
    return (await this.readWithStat(normalizedPath, true)).data;
  }

  async readBinary(normalizedPath: string): Promise<ArrayBuffer> {
    return (await this.readBinaryWithStat(normalizedPath)).data;
  }

  /** `read` plus the state of the version that was read. `usePrimed` lets a prefetched copy answer (its `ctime` is then 0). */
  async readWithStat(normalizedPath: string, usePrimed: boolean = false): Promise<{ data: string; stat: Stat; queued: boolean }> {
    const path = toServerPath(normalizedPath);
    const pending = this.queue.get(path);
    if (pending) return { data: textOf(pending.data), stat: pendingStat(pending), queued: true };
    if (usePrimed && this.primed.has(path)) {
      const file = this.primed.get(path);
      this.primed.delete(path);
      if (!file) throw fsError('ENOENT', 'open', path);
      return { data: file.data, stat: { type: 'file', ctime: 0, mtime: file.mtime, size: file.size }, queued: false };
    }
    try {
      const result = await this.call(() => this.api.readText(path));
      // TextDecoder drops a byte-order mark; this also covers transports that do not.
      return { data: stripBom(result.data), stat: { type: 'file', ctime: result.ctime, mtime: result.mtime, size: result.size }, queued: false };
    } catch (error) {
      throw toAdapterError(error, 'open', path);
    }
  }

  async readBinaryWithStat(normalizedPath: string): Promise<{ data: ArrayBuffer; stat: Stat; queued: boolean }> {
    const path = toServerPath(normalizedPath);
    const pending = this.queue.get(path);
    if (pending) return { data: bufferOf(pending.data), stat: pendingStat(pending), queued: true };
    try {
      const result = await this.call(() => this.api.readBinary(path));
      return { data: result.data, stat: { type: 'file', ctime: result.ctime, mtime: result.mtime, size: result.size }, queued: false };
    } catch (error) {
      throw toAdapterError(error, 'open', path);
    }
  }

  getResourcePath(normalizedPath: string): string {
    return Platform.resourcePathPrefix + encodeURIComponent(toServerPath(normalizedPath));
  }

  // -------------------------------------------------------------------------------------------
  // DataAdapter: writing
  // -------------------------------------------------------------------------------------------

  // The four write methods resolve with a `WriteResult` although the typings say `void`: the vault
  // needs the resulting stat, and a plugin that wraps one of them passes the value through untouched.

  write(normalizedPath: string, data: string, options?: O.DataWriteOptions): Promise<void> {
    const path = toServerPath(normalizedPath);
    return this.serial([path], () => this.writeLocked(path, data, options)) as Promise<unknown> as Promise<void>;
  }

  writeBinary(normalizedPath: string, data: ArrayBuffer, options?: O.DataWriteOptions): Promise<void> {
    const path = toServerPath(normalizedPath);
    return this.serial([path], () => this.writeLocked(path, data, options)) as Promise<unknown> as Promise<void>;
  }

  append(normalizedPath: string, data: string, options?: O.DataWriteOptions): Promise<void> {
    const path = toServerPath(normalizedPath);
    return this.serial([path], () => this.appendLocked(path, data, options)) as Promise<unknown> as Promise<void>;
  }

  appendBinary(normalizedPath: string, data: ArrayBuffer, options?: O.DataWriteOptions): Promise<void> {
    const path = toServerPath(normalizedPath);
    return this.serial([path], () => this.appendLocked(path, data, options)) as Promise<unknown> as Promise<void>;
  }

  process(normalizedPath: string, fn: (data: string) => string, options?: O.DataWriteOptions): Promise<string> {
    const path = toServerPath(normalizedPath);
    return this.serial([path], async () => {
      for (let attempt = 0; ; attempt++) {
        const current = await this.readWithStat(path);
        const next = fn(current.data);
        try {
          await this.writeLocked(path, next, { ...options, ifMtime: current.stat.mtime });
          return next;
        } catch (error) {
          // Somebody wrote between our read and our write: run the callback again on their version.
          if (!isConflict(error) || attempt >= CONFLICT_RETRIES) throw error;
        }
      }
    });
  }

  async mkdir(normalizedPath: string): Promise<void> {
    const path = toServerPath(normalizedPath);
    try {
      await this.call(() => this.api.mkdir(path));
    } catch (error) {
      throw toAdapterError(error, 'mkdir', path);
    }
  }

  /** There is no operating-system bin behind a server: the caller falls back to the vault's `.trash/`. */
  async trashSystem(_normalizedPath: string): Promise<boolean> {
    return false;
  }

  trashLocal(normalizedPath: string): Promise<void> {
    const path = toServerPath(normalizedPath);
    return this.serial([path], async () => {
      // The trashed copy is the recoverable one, so it must hold the latest edits.
      await this.settle(path);
      try {
        await this.call(() => this.api.trash(path));
      } catch (error) {
        throw toAdapterError(error, 'rename', path);
      }
    });
  }

  rmdir(normalizedPath: string, recursive: boolean): Promise<void> {
    const path = toServerPath(normalizedPath);
    return this.serial([path], async () => {
      try {
        await this.call(() => this.api.rmdir(path, recursive));
      } catch (error) {
        // Already gone on the server: edits queued for files in it must not bring them back.
        if (recursive && isNotFound(error)) await this.discardWithin(path);
        throw toAdapterError(error, 'rmdir', path);
      }
      if (recursive) await this.discardWithin(path);
    });
  }

  remove(normalizedPath: string): Promise<void> {
    const path = toServerPath(normalizedPath);
    return this.serial([path], async () => {
      const pending = this.queue.get(path);
      try {
        await this.call(() => this.api.remove(path));
      } catch (error) {
        // A file that was created offline may never have reached the server: dropping the queued
        // write is the whole deletion then.
        const onlyQueued = pending?.baseMtime === 0 && (isOffline(error) || isNotFound(error));
        if (!onlyQueued) throw toAdapterError(error, 'unlink', path);
      }
      if (pending) await this.queue.remove(path);
    });
  }

  rename(normalizedPath: string, normalizedNewPath: string): Promise<void> {
    const from = toServerPath(normalizedPath);
    const to = toServerPath(normalizedNewPath);
    return this.serial([from, to], async () => {
      await this.settle(from);
      try {
        return await this.call(() => this.api.rename(from, to));
      } catch (error) {
        throw toAdapterError(error, 'rename', from);
      }
    }) as Promise<unknown> as Promise<void>;
  }

  copy(normalizedPath: string, normalizedNewPath: string): Promise<void> {
    const from = toServerPath(normalizedPath);
    const to = toServerPath(normalizedNewPath);
    return this.serial([from, to], async () => {
      await this.settle(from);
      try {
        return await this.call(() => this.api.copy(from, to));
      } catch (error) {
        throw toAdapterError(error, 'copyfile', from);
      }
    }) as Promise<unknown> as Promise<void>;
  }

  // -------------------------------------------------------------------------------------------
  // The offline queue
  // -------------------------------------------------------------------------------------------

  /**
   * Sends the queued writes in the order their paths were queued. Stops at the first one the server
   * does not answer; safe to call at any time and from several places at once.
   */
  flush(): Promise<void> {
    if (this.flushing) {
      // The running pass may already be beyond the entry this caller cares about, or may have
      // given up on a connection that is back by now: have it go round once more.
      this.flushRequested = true;
      return this.flushing;
    }
    const run = (async () => {
      try {
        do {
          this.flushRequested = false;
          await this.flushPass();
        } while (this.flushRequested && !this.disposed);
      } catch (error) {
        console.error('[hakdoc] flushing the write queue failed', error);
      } finally {
        // Cleared here, in the same step that decided not to go round again: a caller arriving
        // later starts a new flush instead of being handed one that is already over.
        this.flushing = null;
        this.scheduleRetry();
      }
    })();
    this.flushing = run;
    return run;
  }

  private async flushPass(): Promise<void> {
    for (const snapshot of this.queue.list()) {
      if (this.disposed) return;
      if (snapshot.state !== 'pending') continue;
      const outcome = await this.serial([snapshot.path], () => this.flushOne(snapshot.path));
      if (outcome === 'offline') return;
      if (outcome === 'done') this.retryAttempts = 0;
    }
  }

  /** Puts a write the server refused back in line and tries again. */
  async retryFailed(path: string): Promise<void> {
    await this.queue.retry(toServerPath(path));
    await this.flush();
  }

  /** Throws away a queued write. The content is gone afterwards: only for an explicit user decision. */
  async discardQueued(path: string): Promise<void> {
    await this.queue.remove(toServerPath(path));
  }

  /** What is waiting in the queue, in sending order, without the contents. */
  queuedWrites(): I.QueuedWriteInfo[] {
    return this.queue.list().map((entry) => ({
      path: entry.path,
      state: entry.state,
      queuedAt: entry.queuedAt,
      mtime: entry.mtime,
      size: toBytes(entry.data).length,
      ...(entry.error ? { error: entry.error } : {}),
    }));
  }

  private async flushOne(path: string): Promise<FlushOutcome> {
    // Another tab may have queued this entry, and may have sent or replaced it since.
    const entry = await this.queue.syncWithStore(path);
    if (!entry || entry.state !== 'pending') return 'done';
    const unconditional = entry.baseMtime === undefined;
    let base = entry.baseMtime;
    for (let attempt = 0; attempt <= CONFLICT_RETRIES; attempt++) {
      try {
        if (unconditional) {
          // "Replace whatever is there" is still sent against the version that is there now: an
          // attempt that stalls and arrives late is then refused instead of undoing a newer one.
          base = (await this.call(() => this.api.stat(path)))?.mtime ?? 0;
        }
        const size = toBytes(entry.data).length;
        const stat = await this.call(() => this.withDeadline(this.api.write(path, entry.data, { mtime: entry.mtime, ctime: entry.ctime, ifMtime: base }), size));
        await this.queue.remove(path, entry.rev);
        this.primed.delete(path);
        this.emit({ type: 'flushed', path, stat });
        return 'done';
      } catch (error) {
        if (isOffline(error)) {
          // The request may have been applied without the answer reaching us.
          await this.queue.noteAttempt(path, fingerprint(entry.data));
          return 'offline';
        }
        if (!isConflict(error)) {
          const code = (error as { code?: string }).code ?? 'EIO';
          if (!PERMANENT_CODES.has(code)) return 'later';
          const failure = { code, message: error instanceof Error ? error.message : String(error) };
          await this.queue.fail(path, entry.rev, failure);
          this.emit({ type: 'failed', path, error: failure });
          return 'done';
        }
        // Changed between our look and our write: look again.
        if (unconditional) continue;
        const outcome = await this.resolveFlushConflict(entry, conflictStat(error));
        if (typeof outcome === 'number') {
          base = outcome;
          continue;
        }
        return outcome;
      }
    }
    return 'later';
  }

  /**
   * The server no longer holds the version a queued write was based on. Returns a new base to retry
   * with when overwriting is provably harmless, otherwise settles the entry without losing either side.
   */
  private async resolveFlushConflict(entry: PendingWrite, current: Stat | null | undefined): Promise<FlushOutcome | number> {
    const path = entry.path;
    // The file was deleted while we held an edit of it: the edit wins and the file comes back.
    if (current === null) return 0;
    let server: { data: ArrayBuffer; mtime: number; ctime: number; size: number };
    try {
      server = await this.call(() => this.api.readBinary(path));
    } catch (error) {
      if (isOffline(error)) return 'offline';
      if (isNotFound(error)) return 0;
      return 'later';
    }
    const serverBytes = new Uint8Array(server.data);
    const serverStat: Stat = { type: 'file', ctime: server.ctime, mtime: server.mtime, size: server.size };
    if (sameBytes(serverBytes, toBytes(entry.data))) {
      // Our own write did land; only its answer was lost.
      await this.queue.remove(path, entry.rev);
      this.emit({ type: 'flushed', path, stat: serverStat });
      return 'done';
    }
    // The server holds an earlier attempt of ours, so nobody else's edit is replaced.
    if (entry.attempted?.includes(fingerprint(serverBytes))) return server.mtime;
    // Files of the config folder are settings, written whole by whoever saved last; a "conflict
    // copy" of app.json or of a plugin's data.json would help nobody.
    if (isHiddenPath(path)) return server.mtime;

    for (let n = 1; n <= 20; n++) {
      const conflictPath = conflictPathFor(path, entry.mtime, n);
      try {
        const copyStat = await this.call(() => this.api.write(conflictPath, entry.data, { mtime: entry.mtime, ifMtime: 0 }));
        await this.queue.remove(path, entry.rev);
        this.emit({ type: 'conflict', path, conflictPath, stat: serverStat, conflictStat: copyStat });
        return 'done';
      } catch (error) {
        if (isOffline(error)) return 'offline';
        if (!isConflict(error)) return 'later';
        // A file of that name exists. If it already holds this content, an earlier attempt wrote it.
        const existing = await this.call(() => this.api.readBinary(conflictPath)).catch(() => null);
        if (existing && sameBytes(new Uint8Array(existing.data), toBytes(entry.data))) {
          await this.queue.remove(path, entry.rev);
          const copyStat: Stat = { type: 'file', ctime: existing.ctime, mtime: existing.mtime, size: existing.size };
          this.emit({ type: 'conflict', path, conflictPath, stat: serverStat, conflictStat: copyStat });
          return 'done';
        }
      }
    }
    return 'later';
  }

  /** Makes sure nothing is queued for `path` or below it; throws `EOFFLINE` when that cannot be achieved now. */
  private async settle(path: string): Promise<void> {
    for (const entry of this.queue.list()) {
      if (!isWithin(entry.path, path)) continue;
      // The caller holds the lock on `path` itself; entries below it are other paths.
      const outcome = entry.path === path ? await this.flushOne(path) : await this.serial([entry.path], () => this.flushOne(entry.path));
      if (outcome !== 'done' || this.queue.get(entry.path)) {
        throw new AdapterFailure(OFFLINE_CODE, `${OFFLINE_CODE}: a queued edit of '${entry.path}' could not be sent yet`, entry.path);
      }
    }
  }

  private async discardWithin(folder: string): Promise<void> {
    for (const entry of this.queue.list()) {
      if (isWithin(entry.path, folder)) await this.queue.remove(entry.path);
    }
  }

  /** Unsent edits now live in IndexedDB: ask the browser not to evict this origin's storage under pressure. */
  private requestPersistentStorage(): void {
    if (this.persistRequested) return;
    this.persistRequested = true;
    try {
      const storage = typeof navigator === 'undefined' ? undefined : navigator.storage;
      void storage?.persist?.().catch(() => undefined);
    } catch {
      // Not available here (plain http on some browsers, tests): nothing to ask.
    }
  }

  private scheduleRetry(): void {
    if (this.retryTimer || this.disposed || this.queue.pendingCount === 0) return;
    const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** this.retryAttempts);
    this.retryAttempts++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.flush();
    }, delay);
    // Under Node (tests) a pending retry must not keep the process alive.
    (this.retryTimer as { unref?: () => void }).unref?.();
  }

  // -------------------------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------------------------

  private async writeLocked(path: string, data: string | ArrayBuffer, options?: AdapterWriteOptions): Promise<WriteResult> {
    if (path === '') throw fsError('EISDIR', 'open', path);
    const pending = this.queue.get(path);
    if (pending) return this.replaceQueued(pending, data, options);
    try {
      let stat = await this.call(() => {
        const request = this.api.write(path, data, { mtime: options?.mtime, ctime: options?.ctime, ifMtime: options?.ifMtime });
        // A write tied to a base version may be given up on: if it still arrives after a newer
        // one, its precondition refuses it. An unconditional one could not be stopped that way.
        return options?.ifMtime === undefined ? request : this.withDeadline(request, toBytes(data).length);
      });
      this.primed.delete(path);
      if (options?.ifMtime && options.mtime === undefined && stat.mtime === options.ifMtime) {
        // The new version got the very millisecond of the one it replaced. The precondition compares
        // modification times, so to everyone else the file would look unchanged: move it on by one.
        stat = await this.api.write(path, data, { mtime: stat.mtime + 1, ctime: options.ctime, ifMtime: stat.mtime }).catch(() => stat);
      }
      return { stat, queued: false };
    } catch (error) {
      if (!isOffline(error)) throw toAdapterError(error, 'open', path);
      // The request may have been applied without its answer arriving; the fingerprint lets the
      // flush recognise that version as our own.
      const entry = await this.queue.put(
        { path, data: typeof data === 'string' ? data : data.slice(0), baseMtime: options?.ifMtime, mtime: options?.mtime ?? Date.now(), ctime: options?.ctime },
        fingerprint(data),
      );
      this.primed.delete(path);
      this.scheduleRetry();
      this.requestPersistentStorage();
      return { stat: pendingStat(entry), queued: true };
    }
  }

  /** A write to a path that already has a queued write replaces its content and keeps its base. */
  private async replaceQueued(pending: PendingWrite, data: string | ArrayBuffer, options?: AdapterWriteOptions): Promise<WriteResult> {
    if (options?.ifMtime !== undefined && options.ifMtime !== pending.mtime) {
      // The caller's content is not based on the queued version it would replace.
      throw new AdapterFailure(CONFLICT_CODE, `${CONFLICT_CODE}: file changed since it was read, open '${pending.path}'`, pending.path, {
        stat: pendingStat(pending),
      });
    }
    const entry = await this.queue.put({
      path: pending.path,
      data: typeof data === 'string' ? data : data.slice(0),
      mtime: options?.mtime ?? Date.now(),
      ctime: options?.ctime ?? pending.ctime,
    });
    // Not awaited: the caller's content is safe in the queue, and the flush takes this path's lock.
    void this.flush();
    return { stat: pendingStat(entry), queued: true };
  }

  private async appendLocked(path: string, data: string | ArrayBuffer, options?: AdapterWriteOptions): Promise<WriteResult> {
    const pending = this.queue.get(path);
    if (pending) {
      // Appending to queued content is just more queued content.
      const merged =
        typeof pending.data === 'string' && typeof data === 'string'
          ? pending.data + data
          : (() => {
              const head = toBytes(pending.data);
              const tail = toBytes(data);
              const out = new Uint8Array(head.length + tail.length);
              out.set(head, 0);
              out.set(tail, head.length);
              return out.buffer as ArrayBuffer;
            })();
      return this.replaceQueued(pending, merged, { mtime: options?.mtime, ctime: options?.ctime });
    }
    try {
      // Not queued when offline: without the file's content an append cannot become a full write,
      // and replaying it blindly could apply it twice. The caller sees `EOFFLINE`.
      const stat = await this.call(() => this.api.append(path, data, { mtime: options?.mtime, ctime: options?.ctime }));
      this.primed.delete(path);
      return { stat, queued: false };
    } catch (error) {
      throw toAdapterError(error, 'open', path);
    }
  }

  /**
   * Gives up on a request that goes unanswered: on a phone a connection often stalls instead of
   * failing. The caller treats that like any lost answer (the content is queued and sent again),
   * so a save never hangs with the edit only in memory.
   */
  private withDeadline<T>(request: Promise<T>, bytes: number): Promise<T> {
    const limit = this.writeDeadlineMs + Math.ceil(bytes / SLOW_UPLINK_BYTES_PER_MS);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new ApiError('EOFFLINE', 'server unreachable: no answer in time', 0)), limit);
      request.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  private async statRemote(path: string, operation: string): Promise<Stat | null> {
    try {
      return await this.call(() => this.api.stat(path));
    } catch (error) {
      throw toAdapterError(error, operation, path);
    }
  }

  /** Runs a server call and records whether the server answered at all. */
  private async call<T>(fn: () => Promise<T>): Promise<T> {
    try {
      const result = await fn();
      this.setOnline(true);
      return result;
    } catch (error) {
      // An error response is still an answer; only a failed transport means "offline".
      this.setOnline(!isOffline(error));
      throw error;
    }
  }

  /**
   * Runs `task` after every earlier task on the same paths has settled, so two writes to one file
   * reach the server in call order and a flush never interleaves with a new write.
   */
  private serial<T>(paths: string[], task: () => Promise<T>): Promise<T> {
    const keys = [...new Set(paths)];
    const before = keys.map((key) => this.chains.get(key));
    const run = Promise.all(before).then(task);
    const settled = run.then(
      () => undefined,
      () => undefined,
    );
    for (const key of keys) this.chains.set(key, settled);
    void settled.then(() => {
      for (const key of keys) if (this.chains.get(key) === settled) this.chains.delete(key);
    });
    return run;
  }

  private emit(event: AdapterSyncEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (error) {
        console.error('[hakdoc] sync listener failed', error);
      }
    }
  }
}

