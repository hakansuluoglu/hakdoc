// Real-browser run of the metadata index: the parts the unit tests cannot see. Under vitest there
// is no Web Worker, IndexedDB is a stand-in, and nothing measures how long the main thread is
// held. Here a 2,000-note synthetic vault is indexed cold in Chrome, with the real worker, real
// IndexedDB and the CPU slowed down four times (roughly a mid-range phone), while the page records
// its long tasks and its event-loop lag; then the same vault is started warm.
//
// The cache is not wired into the app yet (the composition module is written at merge), so this
// spec bundles the modules itself, like globals.spec.ts, and loads them into an empty page on a
// made-up plain-http origin. That origin is not a secure context, which is how HakDoc is usually
// reached on the tailnet: `crypto.subtle` is missing there, and hashing has to work regardless.
import { expect, test, type Page } from '@playwright/test';
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'http://metadata-index.test';
const NOTE_COUNT = 2000;
const CPU_SLOWDOWN = 4;

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const HakDocMeta: any;

let pageJs = '';
let workerJs = '';
let workerDomJs = '';

async function bundle(contents: string, options: { globalName?: string; conditions?: string[] } = {}): Promise<string> {
  const result = await build({
    stdin: { contents, resolveDir: root, loader: 'ts' },
    bundle: true,
    write: false,
    format: 'iife',
    globalName: options.globalName,
    conditions: options.conditions,
    target: 'es2022',
    minify: true,
    logLevel: 'silent',
  });
  return result.outputFiles[0]!.text;
}

test.beforeAll(async () => {
  pageJs = await bundle(
    [
      "export { MetadataCache } from './web/src/obsidian/metadata/metadata-cache';",
      "export { setIndexWorkerFactory } from './web/src/obsidian/metadata/parse-backend';",
      "export { createFakeApp } from './web/src/obsidian/metadata/testing';",
      "export { syntheticVault } from './web/src/obsidian/metadata/synthetic-vault';",
    ].join('\n'),
    { globalName: 'HakDocMeta' },
  );
  const workerEntry = "import './web/src/obsidian/metadata/index-worker';";
  // The way the app must bundle it: the entity decoder's plain entry.
  workerJs = await bundle(workerEntry, { conditions: ['worker'] });
  // The way a bundler does it by default: the DOM decoder, which cannot load in a worker.
  workerDomJs = await bundle(workerEntry);
  expect(workerJs).not.toContain('createElement("i")');
  expect(workerDomJs).toContain('createElement("i")');
});

async function open(page: Page): Promise<void> {
  await page.context().route(`${ORIGIN}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/page.js') return route.fulfill({ contentType: 'text/javascript', body: pageJs });
    if (pathname === '/worker.js') return route.fulfill({ contentType: 'text/javascript', body: workerJs });
    if (pathname === '/worker-dom.js') return route.fulfill({ contentType: 'text/javascript', body: workerDomJs });
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><head></head><body><script src="/page.js"></script></body></html>' });
    return route.fulfill({ status: 404, body: '' });
  });
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => typeof (window as any).HakDocMeta === 'object');
}

async function slowDown(page: Page, rate: number): Promise<void> {
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate });
}

interface RunResult {
  backend: string;
  stats: { ms: number; cached: number; parsed: number; longestSliceMs: number; yields: number; backend: string };
  wallMs: number;
  longTasks: number[];
  maxLagMs: number;
  notes: number;
  links: number;
  unresolved: number;
  batches: number;
  reads: number;
  changed: number;
  resolve: number;
  resolved: number;
  progress: string[];
  sampleHash: string;
  subtle: boolean;
}

/** Fills a fake vault with the synthetic notes, indexes it and reports what the page went through meanwhile. */
function run(page: Page, options: { worker: string | null; appId: string; count: number }): Promise<RunResult> {
  return page.evaluate(async ({ worker, appId, count }) => {
    const { MetadataCache, setIndexWorkerFactory, createFakeApp, syntheticVault } = HakDocMeta;
    const notes = syntheticVault(count);
    const made = createFakeApp({ appId, readMany: true });
    // A little latency per request, as over a tailnet.
    made.vault.readDelay = 15;
    const cache = new MetadataCache(made.app);
    notes.forEach((note: { path: string; text: string }, index: number) => made.vault.add(note.path, note.text, 1_700_000_000_000 + index));
    for (let i = 0; i < 20; i++) made.vault.add(`Assets/Diagram ${i}.png`, '', 1_700_000_000_000);
    setIndexWorkerFactory(worker === null ? null : () => new Worker(worker));

    const counts = { changed: 0, resolve: 0, resolved: 0 };
    cache.on('changed', () => (counts.changed += 1));
    cache.on('resolve', () => (counts.resolve += 1));
    cache.on('resolved', () => (counts.resolved += 1));
    const progress: string[] = [];
    cache.on('index-progress', (state: { phase: string }) => {
      if (progress[progress.length - 1] !== state.phase) progress.push(state.phase);
    });

    // Let the set-up above settle before anything is measured.
    await new Promise((resolve) => setTimeout(resolve, 200));
    const longTasks: number[] = [];
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) longTasks.push(Math.round(entry.duration));
    });
    observer.observe({ type: 'longtask' });
    // Event-loop lag: how late a 0 ms timer fires. Finer than the 50 ms floor of long tasks.
    let maxLag = 0;
    let last = performance.now();
    let probing = true;
    const probe = (): void => {
      const time = performance.now();
      maxLag = Math.max(maxLag, time - last);
      last = time;
      if (probing) setTimeout(probe, 0);
    };
    setTimeout(probe, 0);

    const startedAt = performance.now();
    await cache.initialize();
    const wallMs = performance.now() - startedAt;
    // Long-task entries are delivered asynchronously.
    await new Promise((resolve) => setTimeout(resolve, 150));
    probing = false;
    observer.disconnect();
    await cache.flushPersisted();

    const resolvedLinks = cache.resolvedLinks as Record<string, Record<string, number>>;
    const unresolvedLinks = cache.unresolvedLinks as Record<string, Record<string, number>>;
    return {
      backend: cache.parseBackend?.kind ?? 'none',
      stats: cache.firstPassStats,
      wallMs,
      longTasks,
      maxLagMs: Math.round(maxLag),
      notes: Object.keys(resolvedLinks).length,
      links: Object.values(resolvedLinks).reduce((sum, links) => sum + Object.keys(links).length, 0),
      unresolved: Object.values(unresolvedLinks).reduce((sum, links) => sum + Object.keys(links).length, 0),
      batches: made.batches.length,
      reads: made.vault.reads.length,
      ...counts,
      progress,
      sampleHash: cache.getFileInfo(notes[0].path)?.hash ?? '',
      subtle: typeof crypto !== 'undefined' && crypto.subtle !== undefined,
    };
  }, options);
}

function report(title: string, result: RunResult): void {
  console.log(
    `[metadata e2e] ${title}: ${Math.round(result.wallMs)} ms wall, backend ${result.backend}, ` +
      `${result.stats.parsed} parsed + ${result.stats.cached} from cache, ${result.batches} read-many calls; ` +
      `long tasks (>50 ms): ${result.longTasks.length === 0 ? 'none' : result.longTasks.join(', ') + ' ms'}; ` +
      `worst event-loop lag ${result.maxLagMs} ms; longest own slice ${result.stats.longestSliceMs.toFixed(1)} ms`,
  );
}

test.describe('metadata index in a real browser', () => {
  test('cold index of 2,000 notes with the worker, then a warm start from IndexedDB, CPU slowed 4x', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const appId = `e2e${testInfo.project.name}${Date.now().toString(16)}`;
    await open(page);
    await slowDown(page, CPU_SLOWDOWN);

    const cold = await run(page, { worker: '/worker.js', appId, count: NOTE_COUNT });
    report(`cold, ${testInfo.project.name}, CPU x${CPU_SLOWDOWN}`, cold);
    expect(cold.subtle, 'the test origin must not be a secure context').toBe(false);
    expect(cold.sampleHash).toMatch(/^[0-9a-f]{64}$/);
    expect(cold.backend).toBe('worker');
    expect(cold.notes).toBe(NOTE_COUNT);
    expect(cold.links).toBeGreaterThan(5000);
    expect(cold.unresolved).toBeGreaterThan(100);
    expect([cold.changed, cold.resolve, cold.resolved]).toEqual([NOTE_COUNT, NOTE_COUNT, 1]);
    expect(cold.stats).toMatchObject({ parsed: NOTE_COUNT, cached: 0, backend: 'worker' });
    expect(cold.progress).toEqual(['cache', 'index', 'links', 'done']);
    expect(cold.reads).toBe(0);
    // The requirement: never hold the main thread for more than about 50 ms. A long task is by
    // definition one over 50 ms; none far beyond that is tolerated, and the lag probe agrees.
    expect(Math.max(0, ...cold.longTasks)).toBeLessThan(100);
    expect(cold.maxLagMs).toBeLessThan(100);

    // A new page load over the same origin: the same vault, nothing changed.
    await page.reload();
    await page.waitForFunction(() => typeof (window as any).HakDocMeta === 'object');
    const warm = await run(page, { worker: '/worker.js', appId, count: NOTE_COUNT });
    report(`warm, ${testInfo.project.name}, CPU x${CPU_SLOWDOWN}`, warm);
    expect(warm.stats).toMatchObject({ parsed: 0, cached: NOTE_COUNT });
    expect([warm.batches, warm.reads, warm.changed]).toEqual([0, 0, 0]);
    expect([warm.resolve, warm.resolved]).toEqual([NOTE_COUNT, 1]);
    expect([warm.notes, warm.links, warm.unresolved]).toEqual([cold.notes, cold.links, cold.unresolved]);
    expect(warm.sampleHash).toBe(cold.sampleHash);
    expect(Math.max(0, ...warm.longTasks)).toBeLessThan(100);
    expect(warm.maxLagMs).toBeLessThan(100);
    expect(warm.wallMs).toBeLessThan(cold.wallMs);
  });

  test('a worker bundle with the DOM entity decoder fails to load and the page takes over', async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    await open(page);
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'warning') errors.push(message.text());
    });
    const result = await run(page, { worker: '/worker-dom.js', appId: `e2edom${testInfo.project.name}${Date.now().toString(16)}`, count: 300 });
    report(`fallback, ${testInfo.project.name}`, result);
    expect(result.backend).toBe('inline');
    expect(result.notes).toBe(300);
    expect([result.changed, result.resolve, result.resolved]).toEqual([300, 300, 1]);
    expect(errors.join('\n')).toContain('index worker unavailable');
  });

  test('without any worker the page parses in slices', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    await open(page);
    await slowDown(page, CPU_SLOWDOWN);
    const result = await run(page, { worker: null, appId: `e2einline${testInfo.project.name}${Date.now().toString(16)}`, count: NOTE_COUNT });
    report(`cold without worker, ${testInfo.project.name}, CPU x${CPU_SLOWDOWN}`, result);
    expect(result.backend).toBe('inline');
    expect(result.notes).toBe(NOTE_COUNT);
    // In the page one slice is 10 ms plus the note that was being parsed when it ran out; the
    // long notes of this vault (about 15 kB) decide the worst case.
    expect(result.maxLagMs).toBeLessThan(250);
  });
});
