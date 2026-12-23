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
import { build as viteBuild, loadConfigFromFile, mergeConfig, type Rollup } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'http://metadata-index.test';
const NOTE_COUNT = 2000;
const CPU_SLOWDOWN = 4;

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const HakDocMeta: any;

let pageJs = '';
let workerJs = '';
let workerDomJs = '';
let widgetsJs = '';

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
    // Never written; needed because the globals module imports a style sheet.
    outdir: 'out',
    logLevel: 'silent',
  });
  return result.outputFiles.find((file) => file.path.endsWith('.js'))!.text;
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
  widgetsJs = await bundle(
    [
      "export { installGlobals } from './web/src/obsidian/base/globals/index';",
      "export { createBuiltinWidgets } from './web/src/obsidian/metadata/property-widgets';",
    ].join('\n'),
    { globalName: 'HakDocWidgets' },
  );
  expect(workerJs).not.toContain('createElement("i")');
  expect(workerDomJs).toContain('createElement("i")');
});

// Two pages: one with the white space the styles owner is asked to set for the editable elements,
// one without any style. The stored value must be right in both; only the look differs (without
// `pre-wrap` a browser shows a run of spaces as one).
const widgetPage = (preWrap: boolean): string => `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">
<style>[contenteditable]{${preWrap ? 'white-space:pre-wrap;' : ''}min-height:1.5em;min-width:4em;outline:1px solid #888} .metadata-property-value{margin:12px;display:block}</style>
</head><body><button id="elsewhere">elsewhere</button><script src="/widgets.js"></script></body></html>`;

async function open(page: Page): Promise<void> {
  await page.context().route(`${ORIGIN}/**`, (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/page.js') return route.fulfill({ contentType: 'text/javascript', body: pageJs });
    if (pathname === '/worker.js') return route.fulfill({ contentType: 'text/javascript', body: workerJs });
    if (pathname === '/worker-dom.js') return route.fulfill({ contentType: 'text/javascript', body: workerDomJs });
    if (pathname === '/widgets.js') return route.fulfill({ contentType: 'text/javascript', body: widgetsJs });
    if (pathname === '/widgets') return route.fulfill({ contentType: 'text/html', body: widgetPage(true) });
    if (pathname === '/widgets-unstyled') return route.fulfill({ contentType: 'text/html', body: widgetPage(false) });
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

declare const HakDocWidgets: any;

test.describe('property widgets with real key presses', () => {
  /** Renders one widget into a value cell; what it reports goes to `window.changes`. */
  async function mount(page: Page, type: string, value: unknown): Promise<void> {
    await page.evaluate(
      ({ type, value }) => {
        const w = window as any;
        if (!w.widgets) {
          HakDocWidgets.installGlobals(window);
          w.widgets = HakDocWidgets.createBuiltinWidgets();
        }
        document.querySelectorAll('.metadata-property-value').forEach((el) => el.remove());
        w.changes = [];
        w.blurs = 0;
        const el = document.body.createDiv({ cls: 'metadata-property-value', attr: { 'data-property-type': type } });
        w.component = w.widgets[type].render(el, value, {
          key: 'prop',
          sourcePath: 'Note.md',
          onChange: (next: unknown) => w.changes.push(next),
          blur: () => (w.blurs += 1),
        });
      },
      { type, value },
    );
  }
  const changes = (page: Page): Promise<unknown[]> => page.evaluate(() => (window as any).changes);

  test.beforeEach(async ({ page }) => {
    await open(page);
    await page.goto(`${ORIGIN}/widgets`);
    await page.waitForFunction(() => typeof (window as any).HakDocWidgets === 'object');
  });

  test('text without any style sheet: the same values', async ({ page }) => {
    await page.goto(`${ORIGIN}/widgets-unstyled`);
    await page.waitForFunction(() => typeof (window as any).HakDocWidgets === 'object');
    await mount(page, 'text', '');
    await page.locator('.metadata-input-longtext').click();
    await page.keyboard.type('first');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('second  line ');
    await page.locator('#elsewhere').click();
    expect(await changes(page)).toEqual(['first\nsecond  line ']);

    await mount(page, 'multitext', []);
    await page.locator('.multi-select-input').click();
    await page.keyboard.type('two  spaces ');
    await page.keyboard.press('Enter');
    expect(await changes(page)).toEqual([['two  spaces']]);
  });

  test('text: Shift+Enter is a line break, spaces stay spaces, Enter commits', async ({ page, browserName }) => {
    await mount(page, 'text', '');
    const input = page.locator('.metadata-input-longtext');
    await input.click();
    await page.keyboard.type('first');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('second  line ');
    await page.locator('#elsewhere').click();
    expect(await changes(page)).toEqual(['first\nsecond  line ']);

    // The value comes back the same way it went in.
    await page.evaluate(() => (window as any).component.setValue('one\ntwo'));
    await input.click();
    await page.keyboard.press('End');
    // The end of the text: Safari on a Mac knows it only by the Mac's own key.
    await page.keyboard.press(browserName === 'webkit' ? 'Meta+ArrowDown' : 'Control+End');
    await page.keyboard.type('!');
    await page.keyboard.press('Enter');
    expect((await changes(page))[1]).toBe('one\ntwo!');
    expect(await page.evaluate(() => (window as any).blurs)).toBe(1);

    // Escape puts the committed value back.
    await input.click();
    await page.keyboard.type('zzz');
    await page.keyboard.press('Escape');
    await page.locator('#elsewhere').click();
    expect(await changes(page)).toHaveLength(2);
    expect(await input.innerText()).toBe('one\ntwo!');
  });

  test('text: pasted markup arrives as plain text', async ({ page }) => {
    await mount(page, 'text', '');
    await page.locator('.metadata-input-longtext').click();
    await page.evaluate(() => {
      const data = new DataTransfer();
      data.setData('text/html', '<b>bold</b> <i>text</i>');
      data.setData('text/plain', 'bold text');
      document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await page.locator('#elsewhere').click();
    expect(await changes(page)).toEqual(['bold text']);
    expect(await page.locator('.metadata-input-longtext b').count()).toBe(0);
  });

  test('list: Enter adds, Backspace walks back into the pills and removes', async ({ page }) => {
    await mount(page, 'multitext', ['kept']);
    const input = page.locator('.multi-select-input');
    await input.click();
    await page.keyboard.type('one');
    await page.keyboard.press('Enter');
    await page.keyboard.type('two words, with a comma');
    await page.keyboard.press('Enter');
    expect(await changes(page)).toEqual([
      ['kept', 'one'],
      ['kept', 'one', 'two words, with a comma'],
    ]);
    expect(await input.innerText()).toBe('');
    await expect(input).toBeFocused();

    await page.keyboard.press('Backspace');
    await expect(page.locator('.multi-select-pill').nth(2)).toBeFocused();
    await page.keyboard.press('Backspace');
    expect((await changes(page))[2]).toEqual(['kept', 'one']);
    await expect(page.locator('.multi-select-pill').nth(1)).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('.multi-select-pill').nth(0)).toBeFocused();
    await page.keyboard.press('Delete');
    expect((await changes(page))[3]).toEqual(['one']);

    await page.locator('.multi-select-pill-remove-button').click();
    expect((await changes(page))[4]).toEqual([]);
    await expect(input).toBeFocused();
  });

  test('tags: space and comma end a tag; leaving the field adds what was typed', async ({ page }) => {
    await mount(page, 'tags', []);
    await page.locator('.multi-select-input').click();
    await page.keyboard.type('#alpha beta,gamma/delta');
    await page.locator('#elsewhere').click();
    expect(await changes(page)).toEqual([['alpha'], ['alpha', 'beta'], ['alpha', 'beta', 'gamma/delta']]);
    expect(await page.locator('.multi-select-pill.is-invalid').count()).toBe(0);
  });

  test('number, checkbox and date report typed values', async ({ page }) => {
    await mount(page, 'number', null);
    await page.locator('input.metadata-input-number').click();
    await page.keyboard.type('12.5');
    await page.keyboard.press('Enter');
    expect(await changes(page)).toEqual([12.5]);

    await mount(page, 'checkbox', null);
    await page.locator('input.metadata-input-checkbox').click();
    expect(await changes(page)).toEqual([true]);
    await page.locator('input.metadata-input-checkbox').click();
    expect(await changes(page)).toEqual([true, false]);

    await mount(page, 'date', '2026-01-02');
    await page.locator('input.mod-date').fill('2026-03-04');
    await page.locator('#elsewhere').click();
    expect(await changes(page)).toEqual(['2026-03-04']);

    await mount(page, 'datetime', null);
    await page.locator('input.mod-datetime').fill('2026-03-04T05:06');
    await page.locator('#elsewhere').click();
    expect(await changes(page)).toEqual(['2026-03-04T05:06:00']);
  });
});

test.describe('the worker as Vite builds it', () => {
  // The line the app's Vite config needs (see the header of index-worker.ts): without it the
  // worker chunk gets the entity decoder that uses `document`, and cannot load.
  const alias = { 'decode-named-character-reference': path.join(root, 'node_modules/decode-named-character-reference/index.js') };

  async function buildWith(extra: Record<string, unknown>): Promise<Map<string, string>> {
    const loaded = await loadConfigFromFile({ command: 'build', mode: 'production' }, path.join(root, 'web/vite.config.ts'));
    const output = (await viteBuild(
      mergeConfig(mergeConfig(loaded!.config, extra), {
        configFile: false,
        logLevel: 'silent',
        build: { write: false, sourcemap: false, rollupOptions: { input: path.join(root, 'test/e2e/metadata-worker-entry.ts') } },
      }),
    )) as Rollup.RollupOutput | Rollup.RollupOutput[];
    const files = new Map<string, string>();
    for (const result of Array.isArray(output) ? output : [output]) {
      for (const item of result.output) files.set('/' + item.fileName, item.type === 'chunk' ? item.code : String(item.source));
    }
    return files;
  }

  async function parseInPage(page: Page, files: Map<string, string>): Promise<{ kind: string; results?: Array<{ hash?: string; meta?: { links?: unknown[] } }>; error?: string }> {
    const entry = [...files.keys()].find((name) => /metadata-worker-entry.*\.js$/.test(name))!;
    await page.context().route(`${ORIGIN}/**`, (route) => {
      const { pathname } = new URL(route.request().url());
      const body = files.get(pathname);
      if (body !== undefined) return route.fulfill({ contentType: 'text/javascript', body });
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body><script type="module" src="${entry}"></script></body></html>` });
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto(`${ORIGIN}/`);
    await page.waitForFunction(() => typeof (window as any).parseWithWorker === 'function');
    return page.evaluate(() => (window as any).parseWithWorker(['# Title\n\nA [[Link]] &amp; an entity.', '']));
  }

  test('with the alias the worker chunk loads and parses', async ({ page }) => {
    test.setTimeout(120_000);
    const files = await buildWith({ resolve: { alias } });
    const worker = [...files.keys()].find((name) => name.includes('index-worker'));
    expect(worker, 'Vite emitted a separate worker chunk').toBeDefined();
    expect(files.get(worker!)).not.toContain('document.createElement("i")');
    const result = await parseInPage(page, files);
    expect(result.error).toBeUndefined();
    expect(result.kind).toBe('worker');
    expect(result.results).toHaveLength(2);
    expect(result.results![0]!.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.results![0]!.meta!.links).toHaveLength(1);
  });

  test('without it the worker chunk cannot load, which the backend reports', async ({ page }) => {
    test.setTimeout(120_000);
    const files = await buildWith({});
    const worker = [...files.keys()].find((name) => name.includes('index-worker'));
    // Once web/vite.config.ts carries the alias itself this build has it too, and there is nothing left to show.
    test.skip(!files.get(worker!)!.includes('document.createElement("i")'), 'the Vite config already resolves the plain decoder');
    const result = await parseInPage(page, files);
    expect(result.kind).toBe('worker');
    expect(result.error).toContain('index worker failed');
  });
});
