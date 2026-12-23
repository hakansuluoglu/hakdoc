import { afterEach, describe, expect, it } from 'vitest';
import { InlineParseBackend, WorkerParseBackend, WorkerTimeoutError, createParseBackend, setIndexWorkerFactory, type WorkerLike } from './parse-backend';
import { parseNote, type ParsedNote } from './parse-note';
import type { WorkerRequest } from './index-worker';

/** Stands in for a Web Worker: answers on a later task, like the real one. */
class FakeWorker implements WorkerLike {
  static started = 0;
  static terminated = 0;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  alive = true;

  constructor(private readonly mode: 'ok' | 'broken' | 'silent' | 'slow-on-big' = 'ok') {
    FakeWorker.started += 1;
    if (mode === 'broken') setTimeout(() => this.onerror?.({ message: 'document is not defined' } as ErrorEvent), 0);
  }

  postMessage(message: unknown): void {
    const { id, texts } = message as WorkerRequest;
    if (this.mode === 'broken' || this.mode === 'silent') return;
    if (this.mode === 'slow-on-big' && texts.some((text) => text.includes('BIG'))) return;
    setTimeout(() => {
      if (this.alive) this.onmessage?.({ data: { id, results: texts.map(parseNote) } } as MessageEvent);
    }, 1);
  }

  terminate(): void {
    this.alive = false;
    FakeWorker.terminated += 1;
  }
}

afterEach(() => {
  setIndexWorkerFactory(undefined);
  FakeWorker.started = 0;
  FakeWorker.terminated = 0;
});

describe('parse backends', () => {
  it('parses in the page, in order, with the hash of the text', async () => {
    const backend = new InlineParseBackend();
    const results = (await backend.parse(['# A', '[[B]]', ''])) as ParsedNote[];
    expect(results.map((result) => Object.keys(result.meta))).toEqual([['headings', 'sections', 'v'], ['links', 'sections', 'v'], ['v']]);
    expect(results[2]!.hash).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });

  it('uses no worker when the host has none', () => {
    setIndexWorkerFactory(null);
    expect(createParseBackend().kind).toBe('inline');
  });

  it('spreads batches over the pool and gives results in order', async () => {
    const backend = new WorkerParseBackend(() => new FakeWorker(), 2);
    const batches = await Promise.all([backend.parse(['# One']), backend.parse(['# Two', '# Three']), backend.parse(['# Four'])]);
    expect(FakeWorker.started).toBe(2);
    expect(batches.map((batch) => batch.map((result) => ((result as ParsedNote).meta.headings as Array<{ heading: string }>)[0]!.heading))).toEqual([
      ['One'],
      ['Two', 'Three'],
      ['Four'],
    ]);
    backend.shrink(1);
    expect(FakeWorker.terminated).toBe(1);
    expect(((await backend.parse(['# Five']))[0] as ParsedNote).hash).toHaveLength(64);
    backend.dispose();
  });

  it('fails every job when the worker script cannot run', async () => {
    const backend = new WorkerParseBackend(() => new FakeWorker('broken'), 2);
    const jobs = [backend.parse(['a']), backend.parse(['b']), backend.parse(['c'])];
    for (const job of jobs) await expect(job).rejects.toThrow(/document is not defined/);
    await expect(backend.parse(['d'])).rejects.toThrow(/index worker failed/);
  });

  it('fails every job when a worker cannot even be constructed', async () => {
    const backend = new WorkerParseBackend(() => {
      throw new Error('SecurityError');
    }, 1);
    await expect(backend.parse(['a'])).rejects.toThrow('SecurityError');
  });

  it('replaces a worker that hangs and fails only that job', async () => {
    const backend = new WorkerParseBackend(() => new FakeWorker('slow-on-big'), 1, 30);
    const hung = backend.parse(['BIG note']);
    const next = backend.parse(['# fine']);
    await expect(hung).rejects.toBeInstanceOf(WorkerTimeoutError);
    expect(((await next)[0] as ParsedNote).hash).toHaveLength(64);
    expect(FakeWorker.started).toBe(2);
    expect(FakeWorker.terminated).toBe(1);
    backend.dispose();
  });

  it('lets an idle worker go and starts a new one for the next note', async () => {
    const backend = new WorkerParseBackend(() => new FakeWorker(), 1, 1000, 20);
    await backend.parse(['a']);
    await backend.parse(['b']);
    expect([FakeWorker.started, FakeWorker.terminated]).toEqual([1, 0]);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect([FakeWorker.started, FakeWorker.terminated]).toEqual([1, 1]);
    expect(((await backend.parse(['# again']))[0] as ParsedNote).hash).toHaveLength(64);
    expect(FakeWorker.started).toBe(2);
    backend.dispose();
  });

  it('reports a note the parser throws on without losing the batch', () => {
    // Not a string: the parser throws; the neighbouring note is unaffected.
    const results = [parseNote(undefined as unknown as string), parseNote('ok')];
    expect('error' in results[0]!).toBe(true);
    expect('hash' in results[1]!).toBe(true);
  });
});
