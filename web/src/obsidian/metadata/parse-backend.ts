// Where notes get parsed: in a Web Worker when one can be started, otherwise in the page in slices.
// The cache only sees `ParseBackend`; a worker that cannot load or dies is replaced by the in-page
// backend, so the index always completes.
import type { WorkerRequest, WorkerResponse } from './index-worker';
import { parseNote, type ParseResult } from './parse-note';
import { Slicer } from './scheduling';

export interface ParseBackend {
  readonly kind: 'worker' | 'inline';
  /** Parses a batch; the results are in input order. Rejects only when the backend itself broke. */
  parse(texts: string[]): Promise<ParseResult[]>;
  /** Keeps at most `count` workers alive (no-op for the in-page backend). */
  shrink(count: number): void;
  dispose(): void;
}

/** Parses in the page, yielding between notes. A single very large note still runs in one piece. */
export class InlineParseBackend implements ParseBackend {
  readonly kind = 'inline';
  /** Longest stretch of parsing without a yield, in milliseconds. */
  longestSlice = 0;
  /** How often parsing gave the main thread back. */
  yields = 0;

  async parse(texts: string[]): Promise<ParseResult[]> {
    const slicer = new Slicer();
    const out: ParseResult[] = [];
    for (const text of texts) {
      out.push(parseNote(text));
      await slicer.pause();
    }
    slicer.stop();
    if (slicer.longest > this.longestSlice) this.longestSlice = slicer.longest;
    this.yields += slicer.yields;
    return out;
  }

  shrink(): void {}

  dispose(): void {}
}

/** The part of `Worker` this module uses; tests pass a stand-in. */
export interface WorkerLike {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror?: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown): void;
  terminate(): void;
}

export type WorkerFactory = () => WorkerLike;

interface Job {
  id: number;
  texts: string[];
  resolve(results: ParseResult[]): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout> | null;
}

interface Slot {
  worker: WorkerLike;
  job: Job | null;
}

/** A worker nobody has used for this long is let go; the next note starts a new one. */
const IDLE_TIMEOUT_MS = 60_000;
/** Base allowance for one batch plus a share per megabyte, before the worker counts as hung. */
const JOB_TIMEOUT_MS = 20_000;
const JOB_TIMEOUT_PER_MB_MS = 20_000;

export class WorkerTimeoutError extends Error {
  constructor() {
    super('index worker timed out');
    this.name = 'WorkerTimeoutError';
  }
}

/**
 * A small pool of index workers. One job per worker at a time; further jobs wait in line. A worker
 * that reports an error fails its job and every later one (`broken`), which makes the cache switch
 * to the in-page backend. A worker that exceeds the time allowance is terminated and replaced, and
 * only its job fails, with `WorkerTimeoutError`: the cache then retries that batch note by note.
 */
export class WorkerParseBackend implements ParseBackend {
  readonly kind = 'worker';
  broken: Error | null = null;
  private readonly slots: Slot[] = [];
  private readonly queue: Job[] = [];
  private nextId = 1;
  private limit: number;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly factory: WorkerFactory,
    size: number,
    /** Time allowance of one batch, before the share per megabyte is added. */
    private readonly timeoutMs: number = JOB_TIMEOUT_MS,
    private readonly idleMs: number = IDLE_TIMEOUT_MS,
  ) {
    this.limit = Math.max(1, size);
  }

  parse(texts: string[]): Promise<ParseResult[]> {
    if (this.broken) return Promise.reject(this.broken);
    if (texts.length === 0) return Promise.resolve([]);
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    return new Promise((resolve, reject) => {
      this.queue.push({ id: this.nextId++, texts, resolve, reject, timer: null });
      this.pump();
    });
  }

  shrink(count: number): void {
    this.limit = Math.max(1, count);
    for (let i = this.slots.length - 1; i >= 0 && this.slots.length > this.limit; i--) {
      const slot = this.slots[i]!;
      if (slot.job) continue;
      slot.worker.terminate();
      this.slots.splice(i, 1);
    }
  }

  dispose(): void {
    this.fail(new Error('index worker disposed'));
  }

  private pump(): void {
    while (this.queue.length > 0) {
      let slot = this.slots.find((candidate) => candidate.job === null);
      if (!slot) {
        if (this.slots.length >= this.limit) return;
        try {
          slot = this.spawn();
        } catch (error) {
          this.fail(error instanceof Error ? error : new Error(String(error)));
          return;
        }
      }
      const job = this.queue.shift()!;
      slot.job = job;
      let size = 0;
      for (const text of job.texts) size += text.length;
      const busy = slot;
      job.timer = setTimeout(() => this.onTimeout(busy), this.timeoutMs + (size / 1_000_000) * JOB_TIMEOUT_PER_MB_MS);
      const request: WorkerRequest = { id: job.id, texts: job.texts };
      try {
        slot.worker.postMessage(request);
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
        return;
      }
    }
  }

  private spawn(): Slot {
    const worker = this.factory();
    const slot: Slot = { worker, job: null };
    worker.onmessage = (event: MessageEvent) => {
      const response = event.data as WorkerResponse;
      const job = slot.job;
      if (!job || response.id !== job.id) return;
      this.release(slot);
      job.resolve(response.results);
      this.pump();
    };
    // Script failed to load or evaluate (for example the DOM entity decoder in a worker bundle),
    // or an uncaught error: the pool is unusable.
    worker.onerror = (event: ErrorEvent) => {
      event.preventDefault?.();
      this.fail(new Error(`index worker failed: ${event.message || 'error'}`));
    };
    worker.onmessageerror = () => this.fail(new Error('index worker sent an unreadable message'));
    this.slots.push(slot);
    return slot;
  }

  private release(slot: Slot): void {
    if (slot.job?.timer) clearTimeout(slot.job.timer);
    slot.job = null;
    if (this.slots.length > this.limit) {
      slot.worker.terminate();
      this.slots.splice(this.slots.indexOf(slot), 1);
    }
    // An idle parser holds a few megabytes: keep it while notes are being edited, not for ever.
    if (this.queue.length === 0 && this.slots.every((other) => other.job === null)) {
      if (this.idleTimer !== null) clearTimeout(this.idleTimer);
      this.idleTimer = setTimeout(() => {
        this.idleTimer = null;
        if (this.queue.length > 0 || this.slots.some((other) => other.job !== null)) return;
        for (const idle of this.slots.splice(0)) idle.worker.terminate();
      }, this.idleMs);
    }
  }

  private onTimeout(slot: Slot): void {
    const job = slot.job;
    if (!job) return;
    slot.worker.terminate();
    const index = this.slots.indexOf(slot);
    if (index !== -1) this.slots.splice(index, 1);
    job.reject(new WorkerTimeoutError());
    this.pump();
  }

  private fail(error: Error): void {
    if (!this.broken) this.broken = error;
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    for (const slot of this.slots.splice(0)) {
      if (slot.job?.timer) clearTimeout(slot.job.timer);
      slot.job?.reject(error);
      slot.worker.terminate();
    }
    for (const job of this.queue.splice(0)) job.reject(error);
  }
}

let workerFactory: WorkerFactory | null | undefined;

/**
 * Overrides how the index worker is started; `null` forces in-page parsing. For hosts that bundle
 * the worker themselves (the Playwright spec) and for tests.
 */
export function setIndexWorkerFactory(factory: WorkerFactory | null | undefined): void {
  workerFactory = factory;
}

function defaultWorkerFactory(): WorkerLike {
  // The `new Worker(new URL(…, import.meta.url))` form is what Vite recognises and bundles.
  return new Worker(new URL('./index-worker.ts', import.meta.url), { type: 'module', name: 'hakdoc-index' });
}

/** Workers to run during the first pass: one fewer than the cores, at most two. */
function poolSize(): number {
  const cores = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 2;
  return Math.min(2, Math.max(1, cores - 1));
}

/** The backend to index with: a worker pool where workers exist, the in-page parser otherwise. */
export function createParseBackend(): ParseBackend {
  if (workerFactory === null) return new InlineParseBackend();
  const factory = workerFactory ?? (typeof Worker === 'undefined' ? null : defaultWorkerFactory);
  return factory ? new WorkerParseBackend(factory, poolSize()) : new InlineParseBackend();
}
