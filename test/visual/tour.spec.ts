// A scripted tour of the REAL app: the built bundle, a real server, a throwaway vault.
//
//   npm run build
//   npx playwright test -c test/visual/tour.config.ts            (TOUR_ONLY=settings,menu narrows it)
//
// It visits every surface a user meets, the way a user gets there (clicks on the desktop project,
// taps on the phone project), and writes one screenshot per surface to
//   test-results/tour/<project>/<variant>/<nn>-<surface>.png
// with variants `dark`, `light` and, when the public Minimal theme is available on this machine,
// `minimal` (the theme is installed into the throwaway vault and never enters the repository).
// Next to the images it writes `report.json`: steps that could not be reached, page errors, and the
// results of the checks that a picture cannot show (scroll containers, overflow, touch targets,
// field sizes on the phone).
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, '../../test-results/tour');
const MINIMAL_CSS = path.resolve(HERE, '../../../../.research/themes/Minimal/theme.css');
const ONLY = (process.env.TOUR_ONLY ?? '').split(',').map((s) => s.trim()).filter(Boolean);

const NOTE = 'Garden/Roof garden log.md';
const PLAN = 'Garden/Watering plan.md';
const LONG = 'Garden/A deliberately long file name that has to be cut off somewhere in the sidebar, revision 14 (final, really final).md';

/* eslint-disable @typescript-eslint/no-explicit-any */
type AppWindow = Window & { app: any; Notice: any };

interface Report {
  project: string;
  variant: string;
  shots: string[];
  unreached: string[];
  errors: string[];
  checks: Record<string, unknown>;
}

// ---------------------------------------------------------------------------------------------
// A stand-in for the two public registries, so the tour never leaves the machine.
// ---------------------------------------------------------------------------------------------

const PLUGINS = [
  ['dataview', 'Dataview', 'Michael Brenan', 'Complex data views for the data-obsessed.', 3_912_044],
  ['obsidian-tasks-plugin', 'Tasks', 'Clare Macrae and Ilyas Landikov', 'Track tasks across your vault. Supports due dates, recurring tasks, done dates, sub-set of checklist items, and filtering.', 3_105_870],
  ['templater-obsidian', 'Templater', 'SilentVoid', 'Create and use templates.', 3_874_221],
  ['calendar', 'Calendar', 'Liam Cain', 'Calendar view of your daily notes.', 2_410_113],
  ['obsidian-kanban', 'Kanban', 'mgmeyers', 'Create markdown-backed Kanban boards.', 2_051_640],
  ['obsidian-style-settings', 'Style Settings', 'mgmeyers', 'Offers controls for adjusting theme, plugin, and snippet CSS variables.', 1_820_005],
  ['copilot', 'Copilot', 'Logan Yang', 'A ChatGPT Copilot in the sidebar.', 911_340],
  ['a-plugin-with-a-rather-long-identifier', 'A plugin with a rather long display name that has to wrap or be cut somewhere', 'An author whose name is also unusually long for a card', 'A description long enough to need three lines in the list: it explains at length what the plugin does, for whom, and why one might want it.', 1204],
].map(([id, name, author, description, downloads]) => ({ id, name, author, description, repo: `tour/${id}`, downloads }));

const THEMES = [
  ['Minimal', 'kepano', ['dark', 'light']],
  ['Things', 'colineckert', ['dark', 'light']],
  ['Blue Topaz', 'WhyI', ['dark', 'light']],
  ['A theme with a long name for the card', 'somebody', ['dark']],
].map(([name, author, modes]) => ({ name, author, repo: `tour/theme-${String(name).toLowerCase().replace(/\W+/g, '-')}`, screenshot: 'cover.svg', modes }));

const README = `# About this plugin

A stand-in README for the tour, with the things a real one has.

## Features

- Lists with **bold** and \`code\`
- A [link](https://example.org) and an image-free layout

\`\`\`js
const answer = 42;
\`\`\`

| Option | Default |
| --- | --- |
| Enabled | yes |

> [!tip] Callouts work in a README too.
`;

const COVER = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200"><rect width="320" height="200" fill="#1c2233"/><rect x="0" y="0" width="84" height="200" fill="#141928"/><rect x="104" y="28" width="150" height="14" rx="4" fill="#e6e8ef"/><rect x="104" y="58" width="190" height="8" rx="4" fill="#8a90a0"/><rect x="104" y="74" width="170" height="8" rx="4" fill="#8a90a0"/><rect x="104" y="90" width="120" height="8" rx="4" fill="#f69431"/></svg>`;

async function stubRegistry(context: BrowserContext): Promise<void> {
  // The tour never leaves the machine: pictures the browser would fetch from a registry are answered
  // here, everything else that is not the app's own server is refused.
  await context.route(
    (url) => url.hostname !== '127.0.0.1' && url.protocol.startsWith('http'),
    (route) => (route.request().url().endsWith('/cover.svg') ? route.fulfill({ contentType: 'image/svg+xml', body: COVER }) : route.abort()),
  );
  await context.route('**/api/request', async (route) => {
    let url = '';
    try {
      url = String((route.request().postDataJSON() as { url?: string }).url ?? '');
    } catch {
      /* not JSON: answered as not found below */
    }
    const reply = (status: number, type: string, body: string): Promise<void> =>
      route.fulfill({
        status: 200,
        contentType: 'application/vnd.hakdoc.proxied',
        body: `${JSON.stringify({ status, headers: { 'content-type': type } })}\n${body}`,
      });
    const json = (value: unknown): Promise<void> => reply(200, 'application/json', JSON.stringify(value));
    if (url.endsWith('/community-plugins.json')) return json(PLUGINS.map(({ downloads: _downloads, ...entry }) => entry));
    if (url.endsWith('/community-plugin-stats.json')) return json(Object.fromEntries(PLUGINS.map((p) => [p.id, { downloads: p.downloads, updated: Date.UTC(2026, 10, 2) }])));
    if (url.endsWith('/community-css-themes.json')) return json(THEMES);
    if (url.endsWith('/README.md')) return reply(200, 'text/plain; charset=utf-8', README);
    if (url.endsWith('/cover.svg')) return reply(200, 'image/svg+xml', COVER);
    if (url.endsWith('/manifest.json')) {
      const plugin = PLUGINS.find((p) => url.includes(`/tour/${p.id}/`));
      if (plugin) return json({ id: plugin.id, name: plugin.name, version: '1.4.2', minAppVersion: '1.0.0', description: plugin.description, author: plugin.author, authorUrl: 'https://example.org' });
      const theme = THEMES.find((t) => url.includes(`/${t.repo}/`));
      if (theme) return json({ name: theme.name, version: '2.1.0', minAppVersion: '1.0.0', author: theme.author });
    }
    return reply(404, 'text/plain', 'not found');
  });
}

// ---------------------------------------------------------------------------------------------
// The guide
// ---------------------------------------------------------------------------------------------

class Tour {
  readonly report: Report;
  readonly dir: string;
  private current = '';

  constructor(
    readonly page: Page,
    readonly project: string,
    readonly variant: string,
  ) {
    this.dir = path.join(OUT, project, variant);
    fs.rmSync(this.dir, { recursive: true, force: true });
    fs.mkdirSync(this.dir, { recursive: true });
    this.report = { project, variant, shots: [], unreached: [], errors: [], checks: {} };
    page.on('pageerror', (error) => this.report.errors.push(`${this.current}: pageerror: ${error.message}`));
    page.on('console', (message) => {
      if (message.type() === 'error') this.report.errors.push(`${this.current}: console: ${message.text()}`);
    });
  }

  get phone(): boolean {
    return this.project === 'phone';
  }

  /** One surface. A step that cannot be reached is recorded and the tour goes on. */
  async step(id: string, run: () => Promise<void>): Promise<void> {
    if (ONLY.length && !ONLY.some((want) => id.includes(want))) return;
    this.current = id;
    try {
      await run();
    } catch (error) {
      this.report.unreached.push(`${id}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
      await this.page.screenshot({ path: path.join(this.dir, `${id}.UNREACHED.png`) }).catch(() => {});
    }
    await this.calm();
  }

  async shot(name: string): Promise<void> {
    await this.page.waitForTimeout(250);
    await this.page.screenshot({ path: path.join(this.dir, `${name}.png`), animations: 'disabled' });
    this.report.shots.push(`${name}.png`);
  }

  /** Writes the class tree under `selector`, for reading the real DOM next to its picture. */
  async dom(name: string, selector: string): Promise<void> {
    const text = await this.page.evaluate((sel) => {
      const lines: string[] = [];
      const walk = (el: Element, depth: number): void => {
        const style = el.getAttribute('style');
        const attrs = ['data-type', 'data-mode', 'type', 'role', 'aria-label'].map((a) => (el.hasAttribute(a) ? `[${a}=${el.getAttribute(a)}]` : '')).join('');
        lines.push(`${'  '.repeat(depth)}${el.localName}${[...el.classList].map((c) => `.${c}`).join('')}${attrs}${style ? ` {${style}}` : ''}`);
        if (depth > 16 || el.matches('svg, .cm-line, .markdown-preview-sizer > div > *')) return;
        for (const child of Array.from(el.children)) walk(child, depth + 1);
      };
      document.querySelectorAll(sel).forEach((el) => walk(el, 0));
      return lines.join('\n');
    }, selector);
    fs.mkdirSync(path.join(OUT, this.project, 'dom'), { recursive: true });
    fs.writeFileSync(path.join(OUT, this.project, 'dom', `${name}.txt`), text);
  }

  /** A click on the desktop, a tap on the phone. */
  async press(target: Locator): Promise<void> {
    await target.first().waitFor({ state: 'visible', timeout: 5000 });
    if (this.phone) await target.first().tap();
    else await target.first().click();
  }

  app<T>(run: (app: any, arg: any) => T | Promise<T>, arg?: unknown): Promise<T> {
    return this.page.evaluate(([source, value]) => new Function('app', 'arg', `return (${source})(app, arg);`)((window as unknown as AppWindow).app, value), [run.toString(), arg] as const) as Promise<T>;
  }

  async ready(): Promise<void> {
    await this.page.waitForFunction(() => (window as unknown as AppWindow).app?.workspace?.layoutReady === true && !document.querySelector('.app-splash, #hakdoc-splash'), undefined, { timeout: 30_000 });
    await this.page.waitForTimeout(400);
  }

  /** Closes whatever is open on top of the workspace. */
  async calm(): Promise<void> {
    for (let i = 0; i < 4; i++) {
      const open = await this.page.locator('.modal-container, .menu, .suggestion-container, .mobile-tab-switcher').count();
      if (!open) break;
      await this.page.keyboard.press('Escape');
      await this.page.waitForTimeout(150);
    }
    await this.page.evaluate(() => document.querySelectorAll('.modal-container, .menu, .suggestion-bg, .suggestion-container, .notice-container, .tooltip, .popover').forEach((el) => el.remove()));
    await this.page.mouse.move(2, 2).catch(() => {});
  }

  /** One empty tab, drawers as a fresh start would have them. */
  async reset(): Promise<void> {
    await this.calm();
    await this.app(async (app) => {
      const leaves: any[] = [];
      app.workspace.iterateRootLeaves((leaf: any) => leaves.push(leaf));
      const keep = app.workspace.getLeaf('tab');
      for (const leaf of leaves) if (leaf !== keep) leaf.detach();
      await keep.setViewState({ type: 'empty', state: {} });
      app.workspace.setActiveLeaf(keep, { focus: true });
      app.workspace.rightSplit?.collapse?.();
      if (document.body.classList.contains('is-phone')) app.workspace.leftSplit?.collapse?.();
      else app.workspace.leftSplit?.expand?.();
    });
    await this.page.waitForTimeout(300);
  }

  async open(file: string, mode: 'preview' | 'live' | 'source', fresh = false): Promise<void> {
    await this.app(
      async (app, arg) => {
        const leaf = arg.fresh ? app.workspace.getLeaf('tab') : app.workspace.getLeaf(false);
        const tfile = app.vault.getAbstractFileByPath(arg.file);
        if (!tfile) throw new Error(`no such note: ${arg.file}`);
        await leaf.openFile(tfile, { state: { mode: arg.mode === 'preview' ? 'preview' : 'source', source: arg.mode === 'source' } });
        app.workspace.setActiveLeaf(leaf, { focus: false });
      },
      { file, mode, fresh },
    );
    await this.page.waitForTimeout(700);
  }

  /** Screenshots a scroll container page by page, so a long surface is seen at reading size. */
  async pages(name: string, selector: string, max: number): Promise<void> {
    const scroller = this.page.locator(selector).first();
    await scroller.evaluate((el) => el.scrollTo(0, 0));
    await this.shot(`${name}-1`);
    for (let page = 2; page <= max; page++) {
      const moved = await scroller.evaluate((el) => {
        const before = el.scrollTop;
        el.scrollBy(0, Math.round(el.clientHeight * 0.86));
        // The editor pads its end so the last line can be scrolled up; a page of that padding shows nothing.
        const last = el.querySelector('.cm-content')?.lastElementChild ?? el.lastElementChild;
        const more = !last || last.getBoundingClientRect().bottom > el.getBoundingClientRect().top + 40;
        return el.scrollTop > before + 2 && more;
      });
      if (!moved) break;
      await this.shot(`${name}-${page}`);
    }
    await scroller.evaluate((el) => el.scrollTo(0, 0));
  }

  finish(): void {
    fs.writeFileSync(path.join(this.dir, 'report.json'), JSON.stringify(this.report, null, 2));
  }
}

// ---------------------------------------------------------------------------------------------
// Checks a picture cannot show
// ---------------------------------------------------------------------------------------------

/** No sideways scroll, and on the phone: tap targets of 44 px and fields of 16 px (iOS zooms below that). */
async function measure(tour: Tour, id: string): Promise<void> {
  const result = await tour.page.evaluate((phone) => {
    const scrolling = document.scrollingElement ?? document.documentElement;
    const out: { overflow: number; documentScrolls: boolean; small: string[]; fields: string[] } = {
      overflow: Math.max(0, scrolling.scrollWidth - Math.min(window.innerWidth, scrolling.clientWidth)),
      documentScrolls: scrolling.scrollHeight > window.innerHeight + 1,
      small: [],
      fields: [],
    };
    if (!phone) return out;
    const describe = (el: Element): string => `${el.localName}${[...el.classList].slice(0, 3).map((c) => `.${c}`).join('')}`;
    const onScreen = (el: Element): DOMRect | null => {
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0 || box.bottom <= 0 || box.top >= window.innerHeight || box.right <= 0 || box.left >= window.innerWidth) return null;
      const x = Math.min(Math.max((box.left + box.right) / 2, 0), window.innerWidth - 1);
      const y = Math.min(Math.max((box.top + box.bottom) / 2, 0), window.innerHeight - 1);
      const top = document.elementFromPoint(x, y);
      return top && (top === el || el.contains(top)) ? box : null;
    };
    const targets = '.clickable-icon, button, .menu-item:not(.is-label), .suggestion-item, .tree-item-self, .vertical-tab-nav-item, .mobile-navbar-action, .mobile-toolbar-option, .checkbox-container, .notice-cta, .text-icon-button, .community-item, .setting-hotkey-icon, .multi-select-pill-remove-button, input[type="checkbox"]';
    for (const el of Array.from(document.querySelectorAll(targets))) {
      const box = onScreen(el);
      if (!box || box.height >= 43.5) continue;
      if (el.closest(targets.split(', ').filter((s) => !el.matches(s)).join(', '))?.getBoundingClientRect().height! >= 43.5) continue;
      const x = (box.left + box.right) / 2;
      const y = (box.top + box.bottom) / 2;
      const scope = el.closest('.view-content, .modal, .prompt, .menu, .popover, .suggestion-container, .workspace-drawer-inner');
      const reaches = [-21, 21].every((dy) => {
        const py = y + dy;
        if (py < 0 || py >= window.innerHeight) return true;
        const hit = document.elementFromPoint(x, py);
        if (!hit || (scope && !scope.contains(hit))) return true;
        return hit === el || el.contains(hit) || hit.localName === el.localName;
      });
      if (!reaches) out.small.push(`${describe(el)} ${Math.round(box.width)}x${Math.round(box.height)}`);
    }
    for (const el of Array.from(document.querySelectorAll('input:not([type="checkbox"]):not([type="range"]):not([type="color"]), textarea, select, [contenteditable="true"]'))) {
      if (!onScreen(el)) continue;
      const size = Number.parseFloat(getComputedStyle(el).fontSize);
      if (size < 16) out.fields.push(`${describe(el)} ${size}px`);
    }
    out.small = [...new Set(out.small)].slice(0, 12);
    out.fields = [...new Set(out.fields)].slice(0, 12);
    return out;
  }, tour.phone);
  tour.report.checks[id] = result;
}

// ---------------------------------------------------------------------------------------------
// The tour
// ---------------------------------------------------------------------------------------------

const VARIANTS = ['dark', 'light', 'minimal'] as const;

for (const variant of VARIANTS) {
  test.describe(variant, () => {
    test.use({ colorScheme: variant === 'light' ? 'light' : 'dark' });

    test(`tour, ${variant}`, async ({ page, context }, testInfo) => {
      test.skip(variant === 'minimal' && !fs.existsSync(MINIMAL_CSS), 'the Minimal theme is not available on this machine');
      const tour = new Tour(page, testInfo.project.name, variant);
      await stubRegistry(context);

      // -- Before the app -----------------------------------------------------------------------
      await tour.step('01-splash', async () => {
        const first = await context.newPage();
        // Hold the bundle back so the page stays on what index.html alone paints.
        await first.route('**/assets/*.js', async (route) => {
          await new Promise((resolve) => setTimeout(resolve, 2500));
          await route.continue().catch(() => {});
        });
        await first.goto('/', { waitUntil: 'commit' });
        await first.waitForSelector('#hakdoc-splash', { timeout: 5000 });
        await first.waitForTimeout(300);
        await first.screenshot({ path: path.join(tour.dir, '01-splash.png') });
        tour.report.shots.push('01-splash.png');
        await first.close();
      });

      await tour.step('02-start-failed', async () => {
        const broken = await context.newPage();
        await broken.route('**/api/health', (route) => route.abort());
        await broken.goto('/');
        await broken.waitForSelector('.app-splash.mod-error', { timeout: 20_000 });
        await broken.waitForTimeout(400);
        await broken.screenshot({ path: path.join(tour.dir, '02-start-failed.png') });
        tour.report.shots.push('02-start-failed.png');
        await broken.close();
      });

      // -- The app ------------------------------------------------------------------------------
      await page.goto('/');
      await tour.ready();

      // The vault holds a community plugin and this browser has never been asked: the question comes first.
      await tour.step('03-trust-dialog', async () => {
        await page.waitForSelector('.modal.mod-trust-folder', { timeout: 5000 });
        await page.waitForTimeout(300);
        await page.screenshot({ path: path.join(tour.dir, '03-trust-dialog.png'), animations: 'disabled' });
        tour.report.shots.push('03-trust-dialog.png');
        if (variant === 'dark') await tour.dom('trust-dialog', '.modal-container');
        await measure(tour, '03-trust-dialog');
        await tour.press(page.locator('.modal.mod-trust-folder button.mod-cta'));
        await page.waitForTimeout(1200);
      });
      if (ONLY.length && !ONLY.some((want) => '03-trust-dialog'.includes(want))) {
        // A narrowed run still needs the answer given, or plugins and themes stay off.
        const accept = page.locator('.modal.mod-trust-folder button.mod-cta');
        if (await accept.count()) await accept.first().click();
        await page.waitForTimeout(800);
      }
      if (variant === 'minimal') {
        const css = fs.readFileSync(MINIMAL_CSS, 'utf8');
        await tour.app(
          async (app, text) => {
            await app.vault.adapter.mkdir(`${app.vault.configDir}/themes/Minimal`).catch(() => {});
            await app.vault.adapter.write(`${app.vault.configDir}/themes/Minimal/theme.css`, text);
            await app.vault.adapter.write(`${app.vault.configDir}/themes/Minimal/manifest.json`, JSON.stringify({ name: 'Minimal', version: '0.0.0', minAppVersion: '0.16.0' }));
            await app.customCss.readThemes();
            app.customCss.setTheme('Minimal');
            await app.customCss.loadTheme?.();
          },
          css,
        );
        await page.waitForTimeout(800);
      } else {
        // One server serves every variant: a theme left active by an earlier one must not colour this one.
        await tour.app((app) => {
          if (app.vault.getConfig('cssTheme')) app.customCss.setTheme('');
        });
        await page.waitForTimeout(300);
      }
      await tour.reset();

      await tour.step('04-empty-tab', async () => {
        await tour.shot('04-empty-tab');
        if (variant === 'dark') await tour.dom('shell', '.app-container');
        await measure(tour, '04-empty-tab');
      });

      await tour.step('04-reading', async () => {
        await tour.open(NOTE, 'preview');
        await tour.pages('04-reading', '.workspace-leaf.mod-active .markdown-preview-view', 9);
        await measure(tour, '04-reading');
        const scroll = await page.evaluate(() => {
          const view = document.querySelector('.workspace-leaf.mod-active .markdown-preview-view') as HTMLElement;
          return { viewScrolls: view.scrollHeight > view.clientHeight + 1, overflowY: getComputedStyle(view).overflowY, bounded: view.clientHeight <= window.innerHeight };
        });
        tour.report.checks['reading-view-scroll-container'] = scroll;
        if (variant === 'dark') await tour.dom('reading', '.workspace-leaf.mod-active .workspace-leaf-content');
        if (variant === 'dark') await tour.dom('embeds', '.workspace-leaf.mod-active .markdown-preview-view .internal-embed');
      });

      await tour.step('05-live-preview', async () => {
        await tour.open(NOTE, 'live');
        await tour.pages('05-live-preview', '.workspace-leaf.mod-active .cm-scroller', 9);
        await measure(tour, '05-live-preview');
        if (variant === 'dark') await tour.dom('editor', '.workspace-leaf.mod-active .markdown-source-view');
      });

      await tour.step('06-live-preview-caret', async () => {
        // The caret in a line reveals its source; a selection shows the selection colour.
        await tour.open(NOTE, 'live');
        // Through the editor itself: far lines are not in the DOM until they are scrolled to.
        await tour.app((app) => {
          const editor = app.workspace.getLeaf(false).view.editor;
          const line = editor.getValue().split('\n').findIndex((text: string) => text.startsWith('Plain text with'));
          editor.focus();
          editor.setSelection({ line, ch: 16 }, { line: line + 2, ch: 12 });
          editor.scrollIntoView({ from: { line, ch: 0 }, to: { line: line + 2, ch: 0 } }, true);
        });
        await page.waitForTimeout(500);
        await tour.shot('06-live-preview-caret');
        await measure(tour, '06-live-preview-caret');
      });

      await tour.step('07-source', async () => {
        await tour.app((app) => app.vault.setConfig('showLineNumber', true));
        await tour.open(NOTE, 'source');
        await tour.pages('07-source', '.workspace-leaf.mod-active .cm-scroller', 3);
        await tour.app((app) => app.vault.setConfig('showLineNumber', false));
      });

      await tour.step('08-suggest-link', async () => {
        await tour.open(PLAN, 'live');
        const content = page.locator('.workspace-leaf.mod-active .cm-content');
        await tour.press(content);
        await page.keyboard.press('ControlOrMeta+End');
        await page.keyboard.type('\n[[Ro');
        await page.waitForSelector('.suggestion-container', { timeout: 4000 });
        await tour.shot('08-suggest-link');
        if (variant === 'dark') await tour.dom('suggest', '.suggestion-container');
        await measure(tour, '08-suggest-link');
        await page.keyboard.press('Escape');
        for (let i = 0; i < 5; i++) await page.keyboard.press('Backspace');
      });

      await tour.step('09-properties-editing', async () => {
        await tour.open(NOTE, 'live');
        const value = page.locator('.workspace-leaf.mod-active .metadata-property[data-property-key="authors"] .multi-select-input').first();
        await tour.press(value);
        await page.keyboard.type('Ça');
        await page.waitForTimeout(400);
        await tour.shot('09-properties-editing');
        if (variant === 'dark') await tour.dom('properties', '.workspace-leaf.mod-active .metadata-container');
        await measure(tour, '09-properties-editing');
        await page.keyboard.press('Escape');
        for (let i = 0; i < 2; i++) await page.keyboard.press('Backspace');
      });

      await tour.step('10-tabs', async () => {
        await tour.reset();
        await tour.open(NOTE, 'preview');
        await tour.open(PLAN, 'preview', true);
        await tour.open(LONG, 'preview', true);
        await tour.open('Welcome.md', 'preview', true);
        await tour.app((app) => {
          const leaves: any[] = [];
          app.workspace.iterateRootLeaves((leaf: any) => leaves.push(leaf));
          leaves[1]?.setPinned(true);
          app.workspace.setActiveLeaf(leaves[0], { focus: true });
        });
        await tour.shot('10-tabs');
        await measure(tour, '10-tabs');
      });

      await tour.step('11-splits', async () => {
        if (tour.phone) return;
        await tour.app(async (app) => {
          const right = app.workspace.getLeaf('split', 'vertical');
          await right.openFile(app.vault.getAbstractFileByPath('Garden/Watering plan.md'), { state: { mode: 'preview' } });
          const below = app.workspace.createLeafBySplit(right, 'horizontal');
          await below.setViewState({ type: 'empty', state: {} });
          app.workspace.setActiveLeaf(right, { focus: true });
        });
        await page.waitForTimeout(600);
        await tour.shot('11-splits');
        const handle = page.locator('.workspace-split.mod-root > .workspace-split > hr.workspace-leaf-resize-handle, .workspace-split.mod-root > .workspace-tabs ~ * > hr.workspace-leaf-resize-handle').first();
        if (await handle.count()) {
          await handle.hover({ force: true });
          await tour.shot('11-splits-handle-hover');
        }
      });

      await tour.step('12-drawers', async () => {
        await tour.reset();
        await tour.open(NOTE, 'preview');
        if (tour.phone) {
          await tour.press(page.locator('.workspace-leaf.mod-active .view-header .sidebar-toggle-button.mod-left'));
          await page.waitForTimeout(500);
          await tour.shot('12-drawer-left');
          await measure(tour, '12-drawer-left');
          // A tap outside closes it: the scrim must be the thing that takes the tap.
          const scrim = page.locator('.workspace-drawer-backdrop');
          const box = await scrim.boundingBox();
          if (box) await page.touchscreen.tap(box.x + box.width - 12, box.y + box.height / 2);
          await page.waitForTimeout(400);
          tour.report.checks['phone-drawer-closes-on-scrim-tap'] = !(await page.locator('.workspace-drawer.mod-left').isVisible());
        } else {
          await tour.shot('12-drawer-left');
          await tour.press(page.locator('.workspace-tab-header-container .sidebar-toggle-button.mod-right'));
          await page.waitForTimeout(500);
          await tour.shot('12-drawer-both');
          await measure(tour, '12-drawer-both');
          // The pane picker exists once a drawer holds panes (they arrive with the core plugins).
          const picker = page.locator('.workspace-drawer.mod-left .workspace-drawer-tab-select');
          if (await picker.isVisible().catch(() => false)) {
            await tour.press(picker);
            await page.waitForTimeout(300);
            await tour.shot('12-drawer-picker');
            await tour.press(picker);
          }
          // Unpinned: the drawer floats over the note with a scrim.
          await tour.press(page.locator('.workspace-drawer.mod-left .workspace-drawer-header-icon.mod-pin'));
          await page.waitForTimeout(500);
          await tour.shot('12-drawer-left-floating');
          await tour.press(page.locator('.workspace-drawer.mod-left .workspace-drawer-header-icon.mod-pin'));
          await page.waitForTimeout(300);
          await tour.press(page.locator('.workspace-tab-header-container .sidebar-toggle-button.mod-left'));
          await page.waitForTimeout(400);
          await tour.press(page.locator('.workspace-tab-header-container .sidebar-toggle-button.mod-right'));
          await page.waitForTimeout(400);
          await tour.shot('12-drawer-none');
        }
      });

      await tour.step('13-menu-more-options', async () => {
        await tour.reset();
        await tour.open(NOTE, 'preview');
        await tour.press(page.locator('.workspace-leaf.mod-active .view-actions .view-action[aria-label="More options"]'));
        await page.waitForSelector('.menu', { timeout: 4000 });
        await tour.shot('13-menu-more-options');
        if (variant === 'dark') await tour.dom('menu', '.menu, .suggestion-bg');
        await measure(tour, '13-menu-more-options');
        const position = await page.evaluate(() => getComputedStyle(document.querySelector('.menu') as Element).position);
        tour.report.checks['menu-position'] = position;
      });

      await tour.step('14-menu-tab', async () => {
        if (tour.phone) return;
        await page.locator('.mod-root .workspace-tab-header.is-active').first().click({ button: 'right' });
        await page.waitForSelector('.menu', { timeout: 4000 });
        const submenu = page.locator('.menu .menu-item.has-submenu').first();
        if (await submenu.count()) await submenu.hover();
        await page.waitForTimeout(400);
        await tour.shot('14-menu-tab');
      });

      await tour.step('15-menu-editor', async () => {
        await tour.open(NOTE, 'live');
        const line = page.locator('.workspace-leaf.mod-active .cm-content .cm-line', { hasText: 'Plain text with' }).first();
        if (tour.phone) {
          await line.tap();
          await tour.app((app) => app.commands.executeCommandById('editor:context-menu'));
        } else {
          await line.click({ button: 'right' });
        }
        await page.waitForSelector('.menu', { timeout: 4000 });
        await tour.shot('15-menu-editor');
        await measure(tour, '15-menu-editor');
      });

      await tour.step('16-mobile-toolbar', async () => {
        if (!tour.phone) return;
        await tour.open(PLAN, 'live');
        await tour.press(page.locator('.workspace-leaf.mod-active .cm-content'));
        await page.waitForTimeout(500);
        await tour.shot('16-mobile-toolbar');
        if (variant === 'dark') await tour.dom('mobile-toolbar', '.mobile-toolbar');
        await measure(tour, '16-mobile-toolbar');
      });

      await tour.step('17-tab-switcher', async () => {
        if (!tour.phone) return;
        await tour.reset();
        await tour.open(NOTE, 'preview');
        await tour.open(PLAN, 'preview', true);
        await tour.open(LONG, 'preview', true);
        await tour.app((app) => app.workspace.getLeaf('tab'));
        await page.waitForTimeout(300);
        await tour.press(page.locator('.mobile-navbar-action-tabs .clickable-icon'));
        await page.waitForSelector('.mobile-tab-switcher', { timeout: 4000 });
        await page.waitForTimeout(400);
        await tour.shot('17-tab-switcher');
        if (variant === 'dark') await tour.dom('tab-switcher', '.mobile-tab-switcher');
        await measure(tour, '17-tab-switcher');
      });

      await tour.step('18-tooltip', async () => {
        if (tour.phone) return;
        await tour.reset();
        await tour.open(NOTE, 'preview');
        // The first action that shows: the shell adds one (the sync indicator) that only the phone layout displays.
        await page.locator('.workspace-leaf.mod-active .view-actions .view-action:visible').first().hover();
        await page.waitForSelector('.tooltip', { timeout: 4000 });
        await tour.shot('18-tooltip');
        if (variant === 'dark') await tour.dom('tooltip', '.tooltip');
      });

      await tour.step('19-notices', async () => {
        await tour.reset();
        await tour.open(NOTE, 'preview');
        await page.evaluate(() => {
          const Notice = (window as unknown as AppWindow).Notice;
          new Notice('Saved.', 0);
          new Notice('A longer notice that wraps over several lines. The balcony boxes were replanted on Tuesday, and the basil already looks happier than last year.', 0);
          const fragment = document.createDocumentFragment();
          fragment.append('The file changed on the server while you were editing it.');
          const withButtons = new Notice(fragment, 0);
          withButtons.addButton?.('Reload', () => {});
          withButtons.addButton?.('Keep mine', () => {});
        });
        await page.waitForTimeout(400);
        await tour.shot('19-notices');
        if (variant === 'dark') await tour.dom('notices', '.notice-container');
        await measure(tour, '19-notices');
      });

      // -- Settings -----------------------------------------------------------------------------
      await tour.step('20-settings', async () => {
        await tour.reset();
        await tour.open(NOTE, 'preview');
        if (tour.phone) {
          await tour.press(page.locator('.workspace-leaf.mod-active .view-header .sidebar-toggle-button.mod-left'));
          await page.waitForTimeout(400);
        }
        await tour.press(page.locator('.workspace-drawer.mod-left .workspace-drawer-header-icon.mod-settings'));
        await page.waitForSelector('.modal.mod-settings', { timeout: 5000 });
        await page.waitForTimeout(400);
        if (variant === 'dark') await tour.dom('settings', '.modal-container');
        const ids = await page.evaluate(() => Array.from(document.querySelectorAll('.modal.mod-settings .vertical-tab-nav-item')).map((el) => el.getAttribute('data-setting-id') ?? ''));
        if (tour.phone) {
          await tour.shot('20-settings-list');
          await measure(tour, '20-settings-list');
        }
        for (const id of ids) {
          if (!id) continue;
          await tour.press(page.locator(`.modal.mod-settings .vertical-tab-nav-item[data-setting-id="${id}"]`));
          await page.waitForTimeout(500);
          await tour.pages(`20-settings-${id}`, '.modal.mod-settings .vertical-tab-content-container', 4);
          await measure(tour, `20-settings-${id}`);
          if (variant === 'dark') await tour.dom(`settings-${id}`, '.modal.mod-settings .vertical-tab-content');
          if (tour.phone) {
            await tour.press(page.locator('.modal.mod-settings .modal-setting-back-button'));
            await page.waitForTimeout(300);
          }
        }
        // Search across tabs.
        const search = page.locator('.modal.mod-settings .setting-search-container input').first();
        if (await search.isVisible().catch(() => false)) {
          await tour.press(search);
          await page.keyboard.type('font');
          await page.waitForTimeout(500);
          await tour.shot('20-settings-search');
          if (variant === 'dark') await tour.dom('settings-search', '.modal.mod-settings .vertical-tabs-container');
          await page.keyboard.press('ControlOrMeta+a');
          await page.keyboard.type('zzzz');
          await page.waitForTimeout(400);
          await tour.shot('20-settings-search-empty');
        }
      });

      await tour.step('21-plugin-browser', async () => {
        await tour.reset();
        await tour.app((app) => app.commands.executeCommandById('app:browse-community-plugins'));
        await page.waitForSelector('.modal.mod-community-modal .community-item', { timeout: 8000 });
        await page.waitForTimeout(400);
        await tour.shot('21-plugin-browser');
        if (variant === 'dark') await tour.dom('plugin-browser', '.modal-container');
        await measure(tour, '21-plugin-browser');
        await tour.press(page.locator('.modal.mod-community-modal .community-item').nth(1));
        await page.waitForSelector('.community-modal-readme h1, .community-modal-readme h2', { timeout: 8000 });
        await page.waitForTimeout(400);
        await tour.shot('21-plugin-browser-details');
        if (variant === 'dark') await tour.dom('plugin-browser-details', '.modal-container .community-modal-details');
        await measure(tour, '21-plugin-browser-details');
      });

      await tour.step('22-theme-browser', async () => {
        await tour.reset();
        await tour.app((app) => app.setting.open());
        await tour.app((app) => app.setting.openTabById('appearance'));
        await page.waitForTimeout(400);
        const manage = page.locator('.modal.mod-settings button', { hasText: /Manage|Browse/ }).first();
        await tour.press(manage);
        await page.waitForSelector('.modal.mod-community-modal .community-item', { timeout: 8000 });
        await page.waitForTimeout(600);
        await tour.shot('22-theme-browser');
        if (variant === 'dark') await tour.dom('theme-browser', '.modal-container .modal.mod-community-modal');
        await measure(tour, '22-theme-browser');
      });

      await tour.step('23-plugin-settings', async () => {
        await tour.reset();
        await tour.app((app) => app.setting.open());
        await page.waitForSelector('.modal.mod-settings', { timeout: 5000 });
        await tour.press(page.locator('.modal.mod-settings .vertical-tab-nav-item[data-setting-id="tour-sample"]'));
        await page.waitForTimeout(500);
        await tour.pages('23-plugin-settings', '.modal.mod-settings .vertical-tab-content-container', 2);
        if (variant === 'dark') await tour.dom('plugin-settings', '.modal.mod-settings .vertical-tab-content');
        await measure(tour, '23-plugin-settings');
      });

      await tour.step('24-confirm', async () => {
        await tour.reset();
        await tour.app((app) => app.setting.open());
        await tour.app((app) => app.setting.openTabById('community-plugins'));
        await page.waitForTimeout(500);
        await tour.shot('24-installed-plugins');
        if (variant === 'dark') await tour.dom('installed-plugins', '.modal.mod-settings .vertical-tab-content');
        await tour.press(page.locator('.modal.mod-settings [aria-label*="Uninstall"], .modal.mod-settings [aria-label*="Delete"]'));
        await page.waitForSelector('.modal-container:last-of-type .modal-button-container', { timeout: 4000 });
        await page.waitForTimeout(300);
        await tour.shot('24-confirm');
        if (variant === 'dark') await tour.dom('confirm', '.modal-container:last-of-type');
        await measure(tour, '24-confirm');
        await page.keyboard.press('Escape');
      });

      await tour.step('25-navbar-menu', async () => {
        if (!tour.phone) return;
        await tour.reset();
        await tour.open(NOTE, 'preview');
        await tour.press(page.locator('.mobile-navbar-action-menu .clickable-icon'));
        await page.waitForSelector('.menu', { timeout: 4000 });
        await tour.shot('25-navbar-menu');
        await measure(tour, '25-navbar-menu');
      });

      if (variant === 'minimal') await tour.app((app) => app.customCss.setTheme('')).catch(() => {});
      tour.finish();
      // The tour itself only fails on what makes its evidence worthless.
      if (!ONLY.length) expect(tour.report.shots.length, 'screenshots written').toBeGreaterThan(40);
      if (!ONLY.length) expect(tour.report.unreached, 'surfaces the tour could not reach').toEqual([]);
      expect(tour.report.errors, 'page errors and console errors').toEqual([]);
    });
  });
}
