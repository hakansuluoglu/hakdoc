// Real-browser run of the Markdown rendering unit: what the jsdom unit tests cannot see (layout, the
// virtual display, scrolling, long tasks, Mermaid, real clicks).
//
// The app is not composed yet, so this spec builds the rendering modules itself (with the web Vite
// config, because the lazy loaders use Vite's glob and URL imports) around a fake app, and serves
// the result to an empty page on a made-up origin. It needs nothing from the HakDoc server.
import { expect, test, type Page } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'http://markdown-unit.test';

/* eslint-disable @typescript-eslint/no-explicit-any */
// Exists inside the page once the bundle ran.
declare const HakDocMarkdown: any;

const files = new Map<string, { body: string | Uint8Array; type: string }>();

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const result = await build({
    configFile: path.join(root, 'web/vite.config.ts'),
    logLevel: 'silent',
    build: {
      write: false,
      sourcemap: false,
      minify: false,
      modulePreload: false,
      rollupOptions: {
        input: path.join(root, 'test/e2e/markdown.harness.ts'),
        output: { entryFileNames: 'harness.js' },
      },
    },
  });
  const outputs = Array.isArray(result) ? result : [result];
  for (const output of outputs) {
    if (!('output' in output)) continue;
    for (const item of output.output) {
      const name = `/${item.fileName}`;
      if (item.type === 'chunk') files.set(name, { body: item.code, type: 'text/javascript' });
      else {
        const type = name.endsWith('.css') ? 'text/css' : name.endsWith('.mjs') || name.endsWith('.js') ? 'text/javascript' : name.endsWith('.woff') ? 'font/woff' : 'application/octet-stream';
        files.set(name, { body: item.source, type });
      }
    }
  }
  expect(files.has('/harness.js')).toBe(true);
});

// The scroller is styled by the styles owner in the app; here, the least that makes it scroll.
const PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  html, body { height: 100%; margin: 0; }
  #host { height: 100%; }
  .view-content { height: 100%; position: relative; }
  .markdown-reading-view { height: 100%; }
  .markdown-preview-view { height: 100%; overflow-y: auto; box-sizing: border-box; padding: 16px 24px; font: 16px/1.5 sans-serif; }
  .markdown-preview-sizer { padding-bottom: 120px; }
  li.is-collapsed > ul, li.is-collapsed > ol { display: none; }
  .svg-icon { width: 16px; height: 16px; }
  pre { overflow-x: auto; }
</style></head><body><div id="host"></div><script type="module" src="/harness.js"></script></body></html>`;

// A 1×1 transparent PNG.
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

/** A one-page PDF, small enough to write by hand; the cross-reference table is computed. */
function tinyPdf(pages: number): Buffer {
  const objects: string[] = [];
  const kids = Array.from({ length: pages }, (_unused, index) => `${3 + index * 2} 0 R`).join(' ');
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`);
  for (let index = 0; index < pages; index++) {
    const stream = `BT /F1 24 Tf 40 100 Td (Page ${index + 1}) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents ${4 + index * 2} 0 R /Resources << /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>`);
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  let body = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

async function open(page: Page): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  await page.route(`${ORIGIN}/**`, async (route) => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
    if (pathname.startsWith('/resource/')) {
      if (pathname.endsWith('.png')) return route.fulfill({ contentType: 'image/png', body: PIXEL });
      if (pathname.endsWith('.pdf')) return route.fulfill({ contentType: 'application/pdf', body: tinyPdf(3) });
      return route.fulfill({ status: 404, body: '' });
    }
    const file = files.get(pathname);
    if (!file) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ contentType: file.type, body: typeof file.body === 'string' ? file.body : Buffer.from(file.body) });
  });
  await page.goto(`${ORIGIN}/`);
  await page.waitForFunction(() => typeof (window as any).HakDocMarkdown === 'object');
  return errors;
}

test.describe('reading view in a real browser', () => {
  test('a 3,000-line note: no long task over 200 ms after first paint, most sections detached, all post-processed', async ({ page }) => {
    const errors = await open(page);
    const report = await page.evaluate(async () => {
      const api = HakDocMarkdown;
      const text: string = api.longNote(3000);
      const longTasks: Array<{ start: number; duration: number }> = [];
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) longTasks.push({ start: entry.startTime, duration: entry.duration });
      }).observe({ entryTypes: ['longtask'] });

      let processed = 0;
      let connected = 0;
      const probe = (el: HTMLElement): void => {
        processed++;
        if (el.isConnected) connected++;
      };
      api.MarkdownPreviewRenderer.registerPostProcessor(probe);

      const { view } = api.openView('Long.md', { 'Target Note.md': '# Target' });
      const parseStart = performance.now();
      api.parseMarkdown(text);
      const parseMs = performance.now() - parseStart;

      const setStart = performance.now();
      view.set(text, true);
      const setMs = performance.now() - setStart;

      // First paint of the visible sections: the frame after the first wrappers are attached.
      const firstPaint = await new Promise<number>((resolve) => {
        const tick = (): void => {
          if (view.sizerEl.querySelector('[class^="el-"]')) requestAnimationFrame(() => resolve(performance.now()));
          else requestAnimationFrame(tick);
        };
        tick();
      });
      await view.whenRendered();
      // Let the measuring passes and any trailing long-task entries arrive.
      await new Promise((resolve) => setTimeout(resolve, 500));
      const done = performance.now();

      const attached = view.sizerEl.querySelectorAll(':scope > [class^="el-"]').length;
      api.MarkdownPreviewRenderer.unregisterPostProcessor(probe);
      return {
        lines: text.split('\n').length,
        sections: view.sections.length,
        processed,
        connected,
        attached,
        parseMs,
        setMs,
        firstPaintAfterSet: firstPaint - setStart,
        renderMs: done - 500 - setStart,
        longAfterPaint: longTasks.filter((task) => task.start >= firstPaint).map((task) => Math.round(task.duration)),
        longBeforePaint: longTasks.filter((task) => task.start < firstPaint).map((task) => Math.round(task.duration)),
        minHeight: Number.parseFloat(view.sizerEl.style.minHeight),
        scrollHeight: view.previewEl.scrollHeight,
        unmeasured: view.sections.filter((section: any) => section.rendered && !section.measured).length,
      };
    });
    console.log('[markdown e2e] 3,000-line note:', JSON.stringify(report));
    expect(errors).toEqual([]);
    expect(report.lines).toBeGreaterThanOrEqual(3000);
    expect(report.sections).toBeGreaterThan(600);
    // Every section went through the post-processors exactly once, none of them attached at the time.
    expect(report.processed).toBe(report.sections);
    expect(report.connected).toBe(0);
    // Only the neighbourhood of the viewport is in the document.
    expect(report.attached).toBeGreaterThan(5);
    expect(report.attached).toBeLessThan(200);
    expect(report.unmeasured).toBe(0);
    expect(report.scrollHeight).toBeGreaterThan(20_000);
    expect(Math.max(0, ...report.longAfterPaint)).toBeLessThanOrEqual(200);
  });

  test('scrolling attaches what comes into view, keeps the position, and calls no post-processor again', async ({ page }) => {
    const errors = await open(page);
    const report = await page.evaluate(async () => {
      const api = HakDocMarkdown;
      const frames = (count: number): Promise<void> =>
        new Promise((resolve) => {
          const tick = (left: number): void => void (left <= 0 ? resolve() : requestAnimationFrame(() => tick(left - 1)));
          tick(count);
        });
      const { view } = api.openView('Long.md', { 'Target Note.md': '# Target' });
      view.set(api.longNote(3000), true);
      await view.whenRendered();
      await frames(40);

      let processed = 0;
      const probe = (): void => void processed++;
      api.MarkdownPreviewRenderer.registerPostProcessor(probe);

      const scroller: HTMLElement = view.previewEl;
      const firstAtTop = view.sizerEl.querySelector(':scope > [class^="el-"]')!.textContent;
      const total = scroller.scrollHeight;

      // Jump to the middle, as a scrollbar drag does.
      scroller.scrollTop = Math.round(total / 2);
      await frames(10);
      const middle = {
        pusher: Number.parseFloat(view.pusherEl.style.marginBottom),
        attached: view.sizerEl.querySelectorAll(':scope > [class^="el-"]').length,
        // Something is painted at the centre of the viewport.
        hit: (() => {
          const rect = scroller.getBoundingClientRect();
          const el = document.elementFromPoint(rect.left + 80, rect.top + rect.height / 2);
          return !!el && view.sizerEl.contains(el) && el !== view.sizerEl;
        })(),
        firstAttached: view.sizerEl.querySelector(':scope > [class^="el-"]')!.textContent,
      };

      // Scroll on in small steps, as a wheel does: the section under the pointer must move by the
      // step and by nothing else while sections are attached and detached around it.
      let worstDrift = 0;
      for (let step = 0; step < 40; step++) {
        const rect = scroller.getBoundingClientRect();
        const el = document.elementFromPoint(rect.left + 80, rect.top + rect.height / 2);
        const section = el?.closest('.markdown-preview-sizer > div') as HTMLElement | null;
        const before = section?.getBoundingClientRect().top ?? 0;
        scroller.scrollTop += 180;
        await frames(3);
        if (section && section.isConnected) {
          const after = section.getBoundingClientRect().top;
          worstDrift = Math.max(worstDrift, Math.abs(before - 180 - after));
        }
      }

      // To the very end.
      scroller.scrollTop = scroller.scrollHeight;
      await frames(10);
      scroller.scrollTop = scroller.scrollHeight;
      await frames(10);
      const lastText = Array.from(view.sizerEl.querySelectorAll(':scope > [class^="el-"]')).pop()!.textContent;
      const atEnd = Math.abs(scroller.scrollTop + scroller.clientHeight - scroller.scrollHeight) < 2;

      // And back to the start.
      scroller.scrollTop = 0;
      await frames(10);
      const backAtTop = view.sizerEl.querySelector(':scope > [class^="el-"]')!.textContent;
      api.MarkdownPreviewRenderer.unregisterPostProcessor(probe);
      return { processed, middle, worstDrift, lastText, atEnd, firstAtTop, backAtTop, pusherAtTop: view.pusherEl.style.marginBottom };
    });
    console.log('[markdown e2e] scrolling:', JSON.stringify(report));
    expect(errors).toEqual([]);
    expect(report.processed).toBe(0);
    expect(report.middle.pusher).toBeGreaterThan(1000);
    expect(report.middle.attached).toBeLessThan(200);
    expect(report.middle.hit).toBe(true);
    expect(report.middle.firstAttached).not.toBe(report.firstAtTop);
    expect(report.worstDrift).toBeLessThanOrEqual(2);
    expect(report.lastText).toBe('End of note.');
    expect(report.atEnd).toBe(true);
    expect(report.backAtTop).toBe(report.firstAtTop);
    expect(report.pusherAtTop).toBe('0px');
  });
});
