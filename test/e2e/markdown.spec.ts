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
        // Something is painted around the centre of the viewport. Several points, because a single
        // one can fall into the margin between two blocks, which belongs to the sizer.
        hit: (() => {
          const rect = scroller.getBoundingClientRect();
          return [-36, -18, 0, 18, 36].some((dy) => {
            const el = document.elementFromPoint(rect.left + 80, rect.top + rect.height / 2 + dy);
            return !!el && view.sizerEl.contains(el) && el !== view.sizerEl;
          });
        })(),
        firstAttached: view.sizerEl.querySelector(':scope > [class^="el-"]')!.textContent,
      };

      // Scroll on in small steps, as a wheel does: the section under the pointer must move by the
      // step and by nothing else while sections are attached and detached around it.
      let worstDrift = 0;
      for (let step = 0; step < 40; step++) {
        const rect = scroller.getBoundingClientRect();
        const section = (Array.from(view.sizerEl.querySelectorAll(':scope > [class^="el-"]')).find(
          (el: any) => el.getBoundingClientRect().top >= rect.top + rect.height / 2,
        ) ?? null) as HTMLElement | null;
        const before = section?.getBoundingClientRect().top ?? 0;
        scroller.scrollTop += 180;
        await frames(3);
        if (section && section.isConnected) {
          const after = section.getBoundingClientRect().top;
          worstDrift = Math.max(worstDrift, Math.abs(before - 180 - after));
        }
      }

      // At rest nothing is left to measure: a section that is measured again and again (a resize
      // notice taken for a change) would keep the view working on every frame.
      await frames(6);
      const unmeasuredAtRest = view.sections.filter((section: any) => section.rendered && !section.hidden && !section.measured).length;

      // To the very end; the total settles as the last sections take their measured place.
      for (let attempt = 0; attempt < 6; attempt++) {
        scroller.scrollTop = scroller.scrollHeight;
        await frames(10);
        if (Math.abs(scroller.scrollTop + scroller.clientHeight - scroller.scrollHeight) < 2) break;
      }
      const lastText = Array.from(view.sizerEl.querySelectorAll(':scope > [class^="el-"]')).pop()!.textContent;
      const atEnd = Math.abs(scroller.scrollTop + scroller.clientHeight - scroller.scrollHeight) < 2;

      // And back to the start.
      scroller.scrollTop = 0;
      await frames(10);
      const backAtTop = view.sizerEl.querySelector(':scope > [class^="el-"]')!.textContent;
      api.MarkdownPreviewRenderer.unregisterPostProcessor(probe);
      return { processed, middle, worstDrift, unmeasuredAtRest, lastText, atEnd, firstAtTop, backAtTop, pusherAtTop: view.pusherEl.style.marginBottom };
    });
    console.log('[markdown e2e] scrolling:', JSON.stringify(report));
    expect(errors).toEqual([]);
    expect(report.processed).toBe(0);
    expect(report.middle.pusher).toBeGreaterThan(1000);
    expect(report.middle.attached).toBeLessThan(200);
    expect(report.middle.hit, 'something is painted at the centre after a jump').toBe(true);
    expect(report.middle.firstAttached).not.toBe(report.firstAtTop);
    expect(report.worstDrift).toBeLessThanOrEqual(2);
    expect(report.unmeasuredAtRest).toBe(0);
    expect(report.lastText).toBe('End of note.');
    expect(report.atEnd, 'the end of the note can be reached').toBe(true);
    expect(report.backAtTop).toBe(report.firstAtTop);
    expect(report.pusherAtTop).toBe('0px');
  });

  test('renders whether the text arrives before the view is in the document, or while it is hidden', async ({ page }) => {
    const errors = await open(page);
    const report = await page.evaluate(async () => {
      const api = HakDocMarkdown;
      const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 150));
      const count = (view: any): number => view.sizerEl.querySelectorAll(':scope > [class^="el-"]').length;

      // set → attach
      const detached = api.openView('A.md', {}, { attach: false });
      detached.view.set('# Title\n\nText.', true);
      await settle();
      const beforeAttach = count(detached.view);
      document.getElementById('host')!.appendChild(detached.owner.contentEl);
      await detached.view.whenRendered();
      await settle();
      const afterAttach = count(detached.view);
      detached.owner.contentEl.remove();

      // hide → set → show
      const hidden = api.openView('B.md', {});
      hidden.view.hide();
      hidden.view.set('One.\n\nTwo.\n\nThree.', true);
      await settle();
      const whileHidden = count(hidden.view);
      hidden.view.show();
      await hidden.view.whenRendered();
      await settle();
      return { beforeAttach, afterAttach, whileHidden, afterShow: count(hidden.view), display: hidden.view.containerEl.style.display };
    });
    expect(errors).toEqual([]);
    expect(report).toEqual({ beforeAttach: 0, afterAttach: 2, whileHidden: 0, afterShow: 3, display: '' });
  });

  test('an edit rebuilds one section and leaves the scroll position and the other sections alone', async ({ page }) => {
    const errors = await open(page);
    const report = await page.evaluate(async () => {
      const api = HakDocMarkdown;
      const frames = (count: number): Promise<void> =>
        new Promise((resolve) => {
          const tick = (left: number): void => void (left <= 0 ? resolve() : requestAnimationFrame(() => tick(left - 1)));
          tick(count);
        });
      const { view } = api.openView('Long.md', { 'Target Note.md': '# Target' });
      const text: string = api.longNote(1200);
      let unloaded = 0;
      let loaded = 0;
      const processor = (el: HTMLElement, ctx: any): void => {
        const child = new api.MarkdownRenderChild(el);
        child.onload = () => void loaded++;
        child.onunload = () => void unloaded++;
        ctx.addChild(child);
      };
      api.MarkdownPreviewRenderer.registerPostProcessor(processor);
      view.set(text, true);
      await view.whenRendered();
      await frames(30);
      const scroller: HTMLElement = view.previewEl;
      scroller.scrollTop = Math.round(scroller.scrollHeight / 2);
      await frames(10);

      const rect = scroller.getBoundingClientRect();
      // The first section that starts inside the viewport.
      const under = Array.from(view.sizerEl.querySelectorAll(':scope > [class^="el-"]')).find(
        (el: any) => el.getBoundingClientRect().top >= rect.top,
      ) as HTMLElement;
      const topBefore = under.getBoundingClientRect().top;
      const scrollBefore = scroller.scrollTop;
      const sectionsBefore = view.sections.length;
      const loadedBefore = loaded;

      // Change one paragraph far above the viewport, and one line near the end.
      const edited = text.replace('Paragraph 7 with', 'Paragraph 7, now edited, with a longer text that wraps onto more lines than before, so its height changes, with').replace('End of note.', 'End of note, edited.');
      view.set(edited, false);
      await view.whenRendered();
      await frames(10);
      api.MarkdownPreviewRenderer.unregisterPostProcessor(processor);
      return {
        sameElement: under.isConnected,
        drift: Math.abs(under.getBoundingClientRect().top - topBefore),
        scrollMoved: Math.abs(scroller.scrollTop - scrollBefore),
        sections: view.sections.length - sectionsBefore,
        newChildren: loaded - loadedBefore,
        unloaded,
      };
    });
    console.log('[markdown e2e] edit:', JSON.stringify(report));
    expect(errors).toEqual([]);
    expect(report.sameElement).toBe(true);
    expect(report.drift).toBeLessThanOrEqual(2);
    expect(report.sections).toBe(0);
    // Two sections changed: two new children loaded, the two they replace unloaded, nothing else.
    expect(report.newChildren).toBe(2);
    expect(report.unloaded).toBe(2);
  });

  test('applyScroll goes to a source line and getScroll reports it back', async ({ page }) => {
    const errors = await open(page);
    const report = await page.evaluate(async () => {
      const api = HakDocMarkdown;
      const frames = (count: number): Promise<void> =>
        new Promise((resolve) => {
          const tick = (left: number): void => void (left <= 0 ? resolve() : requestAnimationFrame(() => tick(left - 1)));
          tick(count);
        });
      const { view } = api.openView('Long.md', { 'Target Note.md': '# Target' });
      const text: string = api.longNote(3000);
      const line = text.split('\n').findIndex((value) => value === '## Section 301');
      view.set(text, true);
      // Asked for before anything is rendered, as when a note is reopened where it was left.
      view.applyScroll(line);
      await view.whenRendered();
      await frames(60);
      const scroller: HTMLElement = view.previewEl;
      const rect = scroller.getBoundingClientRect();
      const heading = Array.from(view.sizerEl.querySelectorAll('h2')).find((el: any) => el.dataset.heading === 'Section 301') as HTMLElement | undefined;
      return {
        line,
        headingTop: heading ? Math.round(heading.getBoundingClientRect().top - rect.top) : null,
        scroll: view.getScroll(),
        state: view.getEphemeralState({}).scroll,
      };
    });
    console.log('[markdown e2e] applyScroll:', JSON.stringify(report));
    expect(errors).toEqual([]);
    expect(report.headingTop).not.toBeNull();
    // The heading of that line sits at the top of the viewport, within the padding and a margin.
    expect(report.headingTop!).toBeGreaterThanOrEqual(-4);
    expect(report.headingTop!).toBeLessThan(80);
    expect(Math.abs(report.scroll - report.line)).toBeLessThan(1.5);
    expect(report.state).toBe(report.scroll);
  });

  test('real clicks: a task box edits the source, a callout and a heading fold', async ({ page }) => {
    const errors = await open(page);
    await page.evaluate(async () => {
      const api = HakDocMarkdown;
      const opened = api.openView('Note.md', {});
      (window as any).opened = opened;
      opened.view.set('# Heading\n\nUnder the heading.\n\n# Next\n\n- [ ] open task\n- [x] done task\n\n> [!faq]- Folded callout\n> Hidden body.\n', true);
      await opened.view.whenRendered();
    });
    await page.locator('input.task-list-item-checkbox').first().click();
    await page.waitForFunction(() => (window as any).opened.owner.changes.length === 1);
    expect(await page.evaluate(() => (window as any).opened.owner.changes[0])).toContain('- [x] open task\n- [x] done task');
    await expect(page.locator('li.task-list-item.is-checked')).toHaveCount(2);

    const body = page.locator('.callout-content');
    await expect(body).toBeHidden();
    await page.locator('.callout-title').click();
    await expect(body).toBeVisible();
    await page.locator('.callout-title').focus();
    await page.keyboard.press('Enter');
    await expect(body).toBeHidden();

    await expect(page.getByText('Under the heading.')).toBeVisible();
    await page.locator('.el-h1 .heading-collapse-indicator').first().click();
    await expect(page.getByText('Under the heading.')).toHaveCount(0);
    await expect(page.locator('.el-h1.is-collapsed')).toHaveCount(1);
    await expect(page.getByText('open task')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('a plugin-style code-block processor and post-processor run in the reading view and in MarkdownRenderer.render', async ({ page }) => {
    const errors = await open(page);
    const report = await page.evaluate(async () => {
      const api = HakDocMarkdown;
      const fake = api.createFakeApp({ 'Note.md': '' });
      const log: string[] = [];
      // What Plugin.registerMarkdownCodeBlockProcessor does, with a child that renders on load.
      const block = api.MarkdownPreviewRenderer.createCodeBlockPostProcessor('dataview', (source: string, el: HTMLElement, ctx: any) => {
        const child = new api.MarkdownRenderChild(el);
        child.onload = () => {
          el.createEl('table', { cls: 'dataview table-view-table' }).createEl('td', { text: `rows for: ${source}` });
          log.push(`block:${ctx.sourcePath}:${ctx.getSectionInfo(el)?.lineStart ?? 'none'}`);
        };
        ctx.addChild(child);
      });
      api.MarkdownPreviewRenderer.registerPostProcessor(block);
      api.MarkdownPreviewRenderer.registerCodeBlockPostProcessor('dataview', () => {});
      const inline = (el: HTMLElement): void => {
        for (const code of Array.from(el.querySelectorAll('code'))) {
          if (code.textContent?.startsWith('= ')) code.replaceWith(createSpan({ cls: 'dataview-inline', text: 'inline result' }));
        }
      };
      api.MarkdownPreviewRenderer.registerPostProcessor(inline, -100);

      const text = 'Intro `= this.file.name`.\n\n```dataview\nTABLE file.name\n```\n';
      const opened = api.openView('Note.md', {});
      opened.view.set(text, true);
      await opened.view.whenRendered();
      const viewHtml = opened.view.sizerEl.querySelector('.el-pre')!.innerHTML;
      const viewInline = opened.view.sizerEl.querySelector('.dataview-inline')?.textContent;

      const target = document.body.createDiv({ cls: 'markdown-rendered' });
      const component = new api.Component();
      component.load();
      const promise = api.MarkdownRenderer.render(fake.app, text, target, 'Other.md', component);
      const synchronous = target.querySelector('.block-language-dataview table') !== null;
      await promise;
      return { log, viewHtml, viewInline, synchronous, renderInline: target.querySelector('.dataview-inline')?.textContent };
    });
    expect(errors).toEqual([]);
    expect(report.log).toEqual(['block:Note.md:2', 'block:Other.md:none']);
    expect(report.viewHtml).toBe('<div class="block-language-dataview"><table class="dataview table-view-table"><td>rows for: TABLE file.name</td></table></div>');
    expect(report.viewInline).toBe('inline result');
    expect(report.synchronous).toBe(true);
    expect(report.renderInline).toBe('inline result');
  });

  test('math is typeset, code is highlighted, and an image embed loads and is measured', async ({ page }) => {
    const errors = await open(page);
    const report = await page.evaluate(async () => {
      const api = HakDocMarkdown;
      const opened = api.openView('Note.md', { 'pixel.png': '' });
      opened.view.set('Inline $e^{i\\pi}+1=0$ here.\n\n$$\n\\int_0^1 x^2\\,dx\n$$\n\n```js\nconst answer = 42;\n```\n\n![[pixel.png|40x30]]\n', true);
      await opened.view.whenRendered();
      await new Promise((resolve) => setTimeout(resolve, 200));
      const image = opened.view.sizerEl.querySelector('.image-embed img') as HTMLImageElement;
      return {
        inline: opened.view.sizerEl.querySelector('span.math.math-inline.is-loaded > mjx-container.MathJax[jax="CHTML"]') !== null,
        block: opened.view.sizerEl.querySelector('.el-div > div.math.math-block.is-loaded > mjx-container[display="true"]') !== null,
        mathHasGlyphs: opened.view.sizerEl.querySelectorAll('mjx-container mjx-c').length > 5,
        tokens: Array.from(opened.view.sizerEl.querySelectorAll('pre.language-js > code.language-js.is-loaded .token')).map((el: any) => el.className),
        image: { src: image.getAttribute('src'), width: image.getAttribute('width'), height: image.getAttribute('height'), natural: image.naturalWidth, box: image.getBoundingClientRect().width },
      };
    });
    expect(errors).toEqual([]);
    expect(report.inline).toBe(true);
    expect(report.block).toBe(true);
    expect(report.mathHasGlyphs).toBe(true);
    expect(report.tokens).toContain('token keyword');
    expect(report.tokens).toContain('token number');
    expect(report.image).toEqual({ src: '/resource/pixel.png?1', width: '40', height: '30', natural: 1, box: 40 });
  });

  test('Mermaid draws a diagram, and markup in labels, math and links cannot run script', async ({ page }) => {
    const errors = await open(page);
    const report = await page.evaluate(async () => {
      const api = HakDocMarkdown;
      (window as any).__pwned = [];
      const opened = api.openView('Note.md', {});
      const text = [
        '```mermaid',
        'graph TD',
        '  A["<img src=x onerror=\'window.__pwned.push(1)\'>label"] --> B["<script>window.__pwned.push(2)</script>"]',
        '  click A "javascript:window.__pwned.push(3)"',
        '  click B href "javascript:window.__pwned.push(4)"',
        '```',
        '',
        '```mermaid',
        'graph TD',
        '  Good --> Fine',
        '```',
        '',
        '$\\href{javascript:window.__pwned.push(5)}{click}$ and $\\unicode{x3C}script\\unicode{x3E}$',
        '',
        '[[javascript:window.__pwned.push(6)]] [md](javascript:window.__pwned.push(7)) <a href="javascript:window.__pwned.push(8)">raw</a>',
        '',
        '<img src="x" onerror="window.__pwned.push(9)"><svg onload="window.__pwned.push(10)"></svg>',
        '',
        '> [!note" onmouseover="window.__pwned.push(11)] Title <img src=x onerror="window.__pwned.push(12)">',
        '> Body',
      ].join('\n');
      opened.view.set(text, true);
      await opened.view.whenRendered();
      await new Promise((resolve) => setTimeout(resolve, 500));

      // Activate everything that looks like a link; the page itself must not navigate away.
      document.addEventListener('click', (event) => event.preventDefault());
      for (const link of Array.from(document.querySelectorAll('.markdown-preview-view a')) as HTMLElement[]) {
        link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      const all = Array.from(document.querySelectorAll('.markdown-preview-view *'));
      return {
        pwned: (window as any).__pwned,
        diagrams: Array.from(document.querySelectorAll('.el-pre > .mermaid')).map((el) => el.querySelector('svg') !== null),
        goodLabels: Array.from(document.querySelectorAll('.el-pre > .mermaid')).pop()!.textContent,
        handlers: all.filter((el) => el.getAttributeNames().some((name) => name.toLowerCase().startsWith('on'))).length,
        scripts: document.querySelectorAll('.markdown-preview-view script').length,
        scriptUrls: all.filter((el) => ['href', 'xlink:href', 'src'].some((name) => /^\s*javascript:/i.test(el.getAttribute(name) ?? ''))).length,
        opened: opened.fake.opened.map((call: any) => call.linktext),
      };
    });
    console.log('[markdown e2e] payloads:', JSON.stringify(report));
    expect(errors).toEqual([]);
    expect(report.pwned).toEqual([]);
    expect(report.diagrams).toEqual([true, true]);
    expect(report.goodLabels).toContain('Good');
    expect(report.handlers).toBe(0);
    expect(report.scripts).toBe(0);
    expect(report.scriptUrls).toBe(0);
    // The wikilink is only ever link text for the workspace to resolve; it is never navigated to.
    expect(report.opened).toEqual(['javascript:window.__pwned.push(6)']);
  });

  test('a PDF embed shows its pages and honours #page and #height', async ({ page }) => {
    const errors = await open(page);
    const report = await page.evaluate(async () => {
      const api = HakDocMarkdown;
      const opened = api.openView('Note.md', { 'doc.pdf': '' });
      api.registerBuiltins(opened.fake.app);
      opened.view.set('![[doc.pdf#page=2&height=300]]\n', true);
      await opened.view.whenRendered();
      const host = opened.view.sizerEl.querySelector('.internal-embed.pdf-embed.is-loaded') as HTMLElement;
      const deadline = performance.now() + 15_000;
      while (performance.now() < deadline && host.querySelectorAll('.pdf-page canvas').length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const container = host.querySelector('.pdf-container') as HTMLElement;
      return {
        children: Array.from(host.children).map((el) => el.className),
        height: host.style.height,
        pages: host.querySelectorAll('.pdf-page').length,
        drawn: host.querySelectorAll('.pdf-page canvas').length,
        label: host.querySelector('.pdf-page-label')!.textContent,
        text: container.textContent,
      };
    });
    console.log('[markdown e2e] pdf:', JSON.stringify(report));
    expect(errors).toEqual([]);
    expect(report.children).toEqual(['pdf-toolbar', 'pdf-container']);
    expect(report.height).toBe('338px');
    expect(report.pages).toBe(3);
    expect(report.drawn).toBeGreaterThan(0);
    expect(report.label).toBe('Page 2 of 3');
  });

  test('a diagram cannot restyle the page through its stylesheet', async ({ page }) => {
    const errors = await open(page);
    const report = await page.evaluate(async () => {
      const api = HakDocMarkdown;
      const marker = document.body.createDiv({ cls: 'outside-marker', text: 'outside' });
      const before = { body: getComputedStyle(document.body).backgroundColor, marker: getComputedStyle(marker).display };
      const opened = api.openView('Note.md', {});
      const init = (css: string): string => `%%{init: {"themeCSS": ${JSON.stringify(css)}}}%%`;
      const text = [
        '```mermaid',
        init('body { background-color: rgb(255, 0, 0) !important; } .outside-marker { display: none !important; }'),
        'graph TD',
        '  A --> B',
        '```',
        '',
        '```mermaid',
        init('} body { background-color: rgb(255, 0, 0) !important; } .outside-marker { display: none !important; } .x {'),
        'graph TD',
        '  C --> D',
        '```',
        '',
        '```mermaid',
        init('@import url("/evil.css"); :root:has(svg) .outside-marker { display: none !important; } .node rect { stroke-width: 7px; }'),
        'graph TD',
        '  E --> F',
        '```',
      ].join('\n');
      opened.view.set(text, true);
      await opened.view.whenRendered();
      await new Promise((resolve) => setTimeout(resolve, 300));

      const diagrams = Array.from(document.querySelectorAll('.el-pre > .mermaid')) as HTMLElement[];
      const unscoped: string[] = [];
      for (const style of Array.from(document.querySelectorAll('.mermaid style')) as HTMLStyleElement[]) {
        const id = style.closest('svg')!.id;
        for (const rule of Array.from(style.sheet?.cssRules ?? [])) {
          if (rule instanceof CSSStyleRule && !rule.selectorText.split(',').every((selector) => selector.trim().startsWith(`#${id}`))) unscoped.push(rule.selectorText);
          if (!(rule instanceof CSSStyleRule) && !(rule instanceof CSSKeyframesRule) && !(rule instanceof CSSMediaRule)) unscoped.push(rule.cssText.slice(0, 40));
        }
      }
      const node = diagrams[0]!.querySelector('.node rect, .node polygon, .node path');
      return {
        drawn: diagrams.map((diagram) => diagram.querySelector('svg') !== null),
        styles: document.querySelectorAll('.mermaid style').length,
        // The library's own look survived: a node has the stroke its stylesheet gives it.
        styled: node ? getComputedStyle(node).strokeWidth : null,
        after: { body: getComputedStyle(document.body).backgroundColor, marker: getComputedStyle(marker).display },
        before,
        unscoped,
        direct: {
          kept: api.scopeDiagramCss('#d .a, #d .b { color: red } #d { fill: blue } @keyframes k { from { opacity: 0 } }', 'd'),
          dropped: api.scopeDiagramCss('body { color: red } #d, body { color: red } #dd .a { color: red } :root:has(#d) body { color: red } @import url(x.css); @font-face { font-family: x; src: url(x) }', 'd'),
          nested: api.scopeDiagramCss('#d { :root:has(&) body { color: red } }', 'd'),
          media: api.scopeDiagramCss('@media all { body { color: red } #d .a { color: blue } }', 'd'),
        },
      };
    });
    console.log('[markdown e2e] diagram styles:', JSON.stringify(report));
    expect(errors).toEqual([]);
    expect(report.after).toEqual(report.before);
    expect(report.unscoped).toEqual([]);
    // The bundled Mermaid styles through one shared stylesheet and custom properties on the diagram,
    // and has no per-diagram <style>; if a later version brings one back, `unscoped` above is what
    // holds it to its diagram. Either way the library's own look is there.
    expect(report.drawn).toEqual([true, true, true]);
    expect(report.styled).not.toBeNull();
    expect(report.direct.kept).toContain('#d .a, #d .b');
    expect(report.direct.kept).toContain('@keyframes k');
    expect(report.direct.dropped).toBe('');
    expect(report.direct.nested).toBe('');
    expect(report.direct.media).not.toContain('body');
    expect(report.direct.media).toContain('#d .a');
  });

  test('images far below the fold do not hold up "render complete"', async ({ page }) => {
    const errors = await open(page);
    const report = await page.evaluate(async () => {
      const api = HakDocMarkdown;
      const opened = api.openView('Note.md', { 'pixel.png': '' });
      const filler = Array.from({ length: 400 }, (_unused, index) => `Paragraph ${index}.`).join('\n\n');
      // An image that loads, one that fails, a raw one, an embed: all in sections that are detached.
      const text = `${filler}\n\n![ok](${location.origin}/resource/pixel.png)\n\n![broken](${location.origin}/resource/missing.png)\n\n<img src="pixel.png">\n\n![[pixel.png]]\n`;
      let unloaded = 0;
      const processor = (el: HTMLElement, ctx: any): void => {
        const child = new api.MarkdownRenderChild(el);
        child.onunload = () => void unloaded++;
        ctx.addChild(child);
      };
      api.MarkdownPreviewRenderer.registerPostProcessor(processor);
      const started = performance.now();
      opened.view.set(text, true);
      await opened.view.whenRendered();
      const firstMs = performance.now() - started;

      // "Render complete" is also when the children of replaced sections are unloaded.
      const edited = performance.now();
      opened.view.set(text.replace('Paragraph 3.', 'Paragraph three.'), false);
      await opened.view.whenRendered();
      const editMs = performance.now() - edited;
      api.MarkdownPreviewRenderer.unregisterPostProcessor(processor);
      const images = opened.view.sections.flatMap((section: any) => Array.from(section.el.querySelectorAll('img')) as HTMLImageElement[]);
      return { firstMs, editMs, unloaded, images: images.map((image: HTMLImageElement) => [image.isConnected, image.complete, image.naturalWidth]) };
    });
    console.log('[markdown e2e] images below the fold:', JSON.stringify(report));
    expect(errors).toEqual([]);
    expect(report.images).toHaveLength(4);
    // Well under the 10 s limit that an image which never answers would cost.
    expect(report.firstMs).toBeLessThan(5000);
    expect(report.editMs).toBeLessThan(3000);
    expect(report.unloaded).toBe(1);
  });
});
