// Screenshots of every gallery surface, plus the layout assertions the stylesheet is judged on.
//
// The spec bundles gallery.ts itself and serves it on a made-up origin through request
// interception, so it needs neither `npm run build` nor the HakDoc server.
//
//   npx playwright test -c test/visual/playwright.config.ts
//   GALLERY_ONLY=shell,menu GALLERY_THEME=dark npx playwright test -c test/visual/playwright.config.ts --project desktop
//
// Images: test-results/gallery/<project>/<theme>/<surface>.png (tall surfaces also <surface>.p2.png, ...),
// .../<project>/{rtl,w320}/<surface>.png and .../<project>/vars/<theme>/<surface>.png.
// `index.json` lists them, `issues.json` keeps the findings per pass.
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const ORIGIN = 'http://gallery.test';
const OUT = path.join(root, 'test-results/gallery');

const ONLY = (process.env.GALLERY_ONLY ?? '').split(',').map((id) => id.trim()).filter(Boolean);
const THEMES = (process.env.GALLERY_THEME ? [process.env.GALLERY_THEME] : ['dark', 'light']).filter((theme) => theme === 'dark' || theme === 'light');

const RTL_SURFACES = ['shell', 'reading-text', 'reading-lists', 'pane-files', 'menu', 'settings', 'modal'];
const VARS_SURFACES = ['shell', 'reading-text', 'settings', 'menu', 'modal', 'prompt-commands'];

// Elements a finger has to hit (phone project): each needs 44 px of height, its own or that of an
// enclosing element from the same list.
const TOUCH_TARGETS = [
  '.clickable-icon',
  'button',
  '.menu-item:not(.is-label)',
  '.suggestion-item',
  '.tree-item-self',
  '.vertical-tab-nav-item',
  '.mobile-navbar-action',
  '.mobile-toolbar-option',
  '.workspace-tab-header',
  '.checkbox-container',
  '.notice-cta',
  '.text-icon-button',
  'input[type="checkbox"]',
  '.search-input-clear-button',
  '.multi-select-pill-remove-button',
  '.embed-action',
  '.markdown-embed-link',
  '.copy-code-button',
];

// Surfaces whose content is taller than one viewport get extra viewport-sized images
// (`<surface>.p2.png`, ...) once the stylesheet gives them a scroll container. The first container
// of this list that is on screen and actually scrolls is paged.
const PAGED = /^(reading-|editor-|settings|forms$|modal-long$|stress$)/;
const PAGE_SCROLLERS = [
  '.modal-container .vertical-tab-content-container',
  '.modal-container .vertical-tab-content',
  '.modal-container .modal-content',
  '.modal-container .modal',
  '.workspace-leaf.mod-active .markdown-preview-view',
  '.workspace-leaf.mod-active .cm-scroller',
];
const MAX_EXTRA_PAGES = 3;

let bundle: { html: string; js: string; css: string; skeletons: string[] };

test.beforeAll(async () => {
  const result = await build({
    entryPoints: [path.join(here, 'gallery.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    target: ['chrome120', 'safari17'],
    outdir: 'out',
    metafile: true,
    loader: { '.css': 'css', '.woff': 'dataurl', '.woff2': 'dataurl', '.ttf': 'dataurl', '.otf': 'dataurl', '.svg': 'dataurl', '.png': 'dataurl' },
    logLevel: 'silent',
  });
  const text = (ext: string): string => result.outputFiles.find((file) => file.path.endsWith(ext))?.text ?? '';
  // Skeleton modules throw when called; none may end up in the page.
  const skeletons = Object.keys(result.metafile.inputs).filter((input) => {
    const file = path.resolve(root, input);
    return /\.ts$/.test(file) && fs.existsSync(file) && fs.readFileSync(file, 'utf8').startsWith('// @skeleton');
  });
  // The app stylesheet is a <link>, as in the app; CodeMirror inserts its <style> before it at run time.
  const html = fs
    .readFileSync(path.join(here, 'gallery.html'), 'utf8')
    .replace('</head>', '  <link rel="stylesheet" href="/gallery.css">\n  </head>')
    .replace(/<script[^>]*src="\.\/gallery\.ts"[^>]*><\/script>/, '<script src="/gallery.js"></script>');
  bundle = { html, js: text('.js'), css: text('.css'), skeletons };
});

async function serve(page: Page): Promise<void> {
  await page.route(`${ORIGIN}/**`, async (route) => {
    switch (new URL(route.request().url()).pathname) {
      case '/gallery.html':
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: bundle.html });
      case '/gallery.js':
        return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: bundle.js });
      case '/gallery.css':
        return route.fulfill({ contentType: 'text/css; charset=utf-8', body: bundle.css });
      default:
        return route.fulfill({ status: 404, body: '' });
    }
  });
}

interface Pass {
  /** Key in issues.json and directory under test-results/gallery/<project>/. */
  name: string;
  theme: string;
  query?: string;
  surfaces?: string[];
  viewport?: { width: number; height: number };
  /** Take the extra pages of tall surfaces. */
  pages?: boolean;
}

interface Checks {
  scrollWidth: number;
  viewportWidth: number;
  touch: string[];
  missingIcons: string[];
}

function listImages(dir: string, base = dir): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listImages(full, base);
    return entry.name.endsWith('.png') ? [path.relative(base, full).split(path.sep).join('/')] : [];
  });
}

// A failed test restarts the worker, so both files are rebuilt from what is on disk.
function writeReports(project: string, pass: string, issues: Record<string, string[]>): void {
  const dir = path.join(OUT, project);
  fs.mkdirSync(dir, { recursive: true });
  const files = listImages(dir).sort();
  fs.writeFileSync(path.join(dir, 'index.json'), `${JSON.stringify({ project, count: files.length, files }, null, 2)}\n`);
  const issuesFile = path.join(dir, 'issues.json');
  let all: Record<string, unknown> = {};
  try {
    all = JSON.parse(fs.readFileSync(issuesFile, 'utf8')) as Record<string, unknown>;
  } catch {
    // First pass of this project.
  }
  all[pass] = issues;
  fs.writeFileSync(issuesFile, `${JSON.stringify(all, null, 2)}\n`);
}

async function runPass(page: Page, testInfo: TestInfo, pass: Pass): Promise<void> {
  const project = testInfo.project.name;
  const phone = project === 'phone';
  const errors: string[] = [];
  let current = '(index)';
  page.on('pageerror', (error) => errors.push(`${current}: pageerror: ${String(error)}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${current}: console: ${message.text()}`);
  });
  await serve(page);
  // Before the first navigation: the platform module reads the phone/tablet profile when it loads.
  if (pass.viewport) await page.setViewportSize(pass.viewport);

  await page.goto(`${ORIGIN}/gallery.html`);
  const all = await page.evaluate(() => window.gallerySurfaces);
  const surfaces = all.filter((id) => (!pass.surfaces || pass.surfaces.includes(id)) && (ONLY.length === 0 || ONLY.includes(id)));
  test.skip(surfaces.length === 0, 'no surface of this pass is selected by GALLERY_ONLY');

  const overflow: string[] = [];
  const touch: string[] = [];
  const missingIcons = new Set<string>();
  const dir = path.join(OUT, project, pass.name);
  fs.mkdirSync(dir, { recursive: true });
  // Images of this pass from an earlier run (extra pages, renamed surfaces) must not linger.
  for (const surface of surfaces) {
    for (const name of fs.readdirSync(dir)) {
      if (name === `${surface}.png` || (name.startsWith(`${surface}.p`) && name.endsWith('.png'))) fs.rmSync(path.join(dir, name));
    }
  }

  for (const surface of surfaces) {
    await test.step(surface, async () => {
      current = surface;
      const safe = phone && !pass.viewport ? '&safe=1' : '';
      await page.goto(`${ORIGIN}/gallery.html?surface=${encodeURIComponent(surface)}&theme=${pass.theme}${safe}${pass.query ?? ''}`);
      const failure = await page.evaluate(() => window.galleryReady.then(() => '', (error: unknown) => String(error))).catch((error: unknown) => String(error));
      // The image first: a failing check must never cost it.
      await page.screenshot({ path: path.join(dir, `${surface}.png`), animations: 'disabled' });
      if (failure) errors.push(`${surface}: build failed: ${failure}`);
      const checks: Checks = await page.evaluate(
        ({ selectors, wantTouch }) => {
          const scrolling = document.scrollingElement ?? document.documentElement;
          const viewportWidth = Math.min(window.innerWidth, scrolling.clientWidth);
          const offenders: string[] = [];
          if (wantTouch) {
            const selector = selectors.join(',');
            const describe = (node: Element): string => `${node.localName}${Array.from(node.classList).slice(0, 3).map((name) => `.${name}`).join('')}`;
            const opacity = (node: Element): number => {
              let value = 1;
              for (let at: Element | null = node; at; at = at.parentElement) value *= Number(getComputedStyle(at).opacity);
              return value;
            };
            for (const node of Array.from(document.querySelectorAll(selector))) {
              const box = node.getBoundingClientRect();
              if (box.width === 0 || box.height === 0) continue;
              if (box.bottom <= 0 || box.right <= 0 || box.top >= window.innerHeight || box.left >= window.innerWidth) continue;
              if (getComputedStyle(node).visibility !== 'visible' || opacity(node) < 0.05) continue;
              // Really on screen: the point in its middle must belong to it, not to something above it.
              const x = (box.left + box.right) / 2;
              const y = (box.top + box.bottom) / 2;
              // A target cut by the edge of the screen is judged once it is scrolled into view, not now.
              if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) continue;
              const top = document.elementFromPoint(x, y);
              if (!top || !(node === top || node.contains(top))) continue;
              let tall = box.height >= 43.5;
              for (let at = node.parentElement; at && !tall; at = at.parentElement) {
                if (at.matches(selector) && at.getBoundingClientRect().height >= 43.5) tall = true;
              }
              // A small glyph may carry a larger tap area on a pseudo-element: 21px above and below its
              // middle must still land on it. A neighbour of the same kind counts (rows of a list tile).
              if (!tall) {
                tall = [-21, 21].every((dy) => {
                  const py = y + dy;
                  if (py < 0 || py >= window.innerHeight) return true;
                  const hit = document.elementFromPoint(x, py);
                  if (!hit) return true;
                  // Floating chrome over the surface (header groups, navigation pill) is not the target's fault.
                  const scope = node.closest('.view-content, .modal, .prompt, .menu, .popover, .suggestion-container, .workspace-drawer-inner');
                  if (scope && !scope.contains(hit)) return true;
                  return hit === node || node.contains(hit) || (hit.matches(selector) && hit.localName === node.localName);
                });
              }
              if (!tall) offenders.push(`${describe(node)} ${Math.round(box.width)}x${Math.round(box.height)}`);
            }
          }
          return { scrollWidth: scrolling.scrollWidth, viewportWidth, touch: offenders, missingIcons: window.galleryMissingIcons ?? [] };
        },
        { selectors: TOUCH_TARGETS, wantTouch: phone },
      );

      // Extra pages come last: the checks above describe the state `<surface>.png` shows.
      if (pass.pages && PAGED.test(surface)) {
        for (let pageNumber = 2; pageNumber <= MAX_EXTRA_PAGES + 1; pageNumber++) {
          const moved = await page.evaluate((selectors) => {
            for (const selector of selectors) {
              const scroller = document.querySelector<HTMLElement>(selector);
              if (!scroller || scroller.getClientRects().length === 0) continue;
              if (!/auto|scroll/.test(getComputedStyle(scroller).overflowY) || scroller.scrollHeight - scroller.clientHeight < 24) continue;
              const before = scroller.scrollTop;
              scroller.scrollTop = before + Math.round(scroller.clientHeight * 0.85);
              return scroller.scrollTop - before > 8;
            }
            return false;
          }, PAGE_SCROLLERS);
          if (!moved) break;
          await page.screenshot({ path: path.join(dir, `${surface}.p${pageNumber}.png`), animations: 'disabled' });
        }
      }

      if (checks.scrollWidth > checks.viewportWidth) overflow.push(`${surface}: scrollWidth ${checks.scrollWidth} > viewport ${checks.viewportWidth}`);
      for (const offender of checks.touch.slice(0, 15)) touch.push(`${surface}: ${offender}`);
      if (checks.touch.length > 15) touch.push(`${surface}: … and ${checks.touch.length - 15} more`);
      for (const id of checks.missingIcons) missingIcons.add(id);
    });
  }

  writeReports(project, pass.name, { errors, overflow, touch, missingIcons: [...missingIcons].sort() });

  // CSS-dependent: these two stay red until the stylesheet is complete.
  expect.soft(overflow, 'horizontal overflow: document.scrollingElement.scrollWidth must not exceed the viewport width').toEqual([]);
  expect.soft(touch, 'touch targets under 44px high (phone): surface: element WxH').toEqual([]);
  // Harness-dependent: these must always be green.
  expect.soft([...missingIcons].sort(), 'icon ids the icon module does not know').toEqual([]);
  expect(errors, 'page errors and console errors').toEqual([]);
}

test('harness: head order, CodeMirror theme classes, no skeleton modules', async ({ page }) => {
  expect(bundle.skeletons, 'modules marked // @skeleton in the bundle').toEqual([]);
  await serve(page);
  await page.goto(`${ORIGIN}/gallery.html?surface=shell&theme=dark&vars=1`);
  await page.evaluate(() => window.galleryReady);
  const facts = await page.evaluate(() => {
    const head = Array.from(document.head.children);
    const link = head.findIndex((node) => node.matches('link[rel="stylesheet"]'));
    const first = head[0] as HTMLElement | undefined;
    const editor = document.querySelector('.markdown-source-view .cm-editor');
    const scroller = document.querySelector('.markdown-source-view .cm-scroller');
    return {
      firstIsCodeMirrorStyle: first?.localName === 'style' && /\.cm-scroller/.test(first.textContent ?? ''),
      linkAfterFirst: link > 0,
      themeStyleAfterLink: head.findIndex((node) => node.localName === 'style' && /--accent-h/.test(node.textContent ?? '')) > link,
      generatedClasses: editor ? Array.from(editor.classList).filter((name) => !name.startsWith('cm-')).length : 0,
      // `display: flex !important` comes from CodeMirror's base theme, scoped by the generated class.
      scrollerDisplay: scroller ? getComputedStyle(scroller).display : '',
      bodyChildren: Array.from(document.body.children, (node) => (node.localName === 'script' ? 'script' : `.${node.classList[0] ?? node.localName}`)),
    };
  });
  expect(facts.firstIsCodeMirrorStyle).toBe(true);
  expect(facts.linkAfterFirst).toBe(true);
  expect(facts.themeStyleAfterLink).toBe(true);
  expect(facts.generatedClasses).toBeGreaterThan(0);
  expect(facts.scrollerDisplay).toBe('flex');
  expect(facts.bodyChildren.slice(0, 3)).toEqual(['script', '.titlebar', '.app-container']);
});

for (const theme of THEMES) {
  test(`surfaces, ${theme}`, async ({ page }, testInfo) => {
    await runPass(page, testInfo, { name: theme, theme, pages: true });
  });

  test(`theme variables re-declared, ${theme}`, async ({ page }, testInfo) => {
    await runPass(page, testInfo, { name: `vars/${theme}`, theme, query: '&vars=1', surfaces: VARS_SURFACES });
  });
}

if (THEMES.includes('dark')) {
  test('right-to-left, dark', async ({ page }, testInfo) => {
    await runPass(page, testInfo, { name: 'rtl', theme: 'dark', query: '&dir=rtl', surfaces: RTL_SURFACES });
  });

  test('320px wide, dark', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 'phone', 'phone project only');
    await runPass(page, testInfo, { name: 'w320', theme: 'dark', viewport: { width: 320, height: 568 } });
  });
}
